import { promises as fs, existsSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ChunkVisual,
  DownloadTask,
  LaneHealth,
  LaneStreamTelemetry,
  LaneTelemetry,
  NetworkLane,
  SegmentState,
  Settings,
  TaskLaneStatus,
  VpnStatus
} from '@shared/types'
import {
  bindingModeForLane,
  currentProxy,
  fetchFromLane,
  isProxyAuthError,
  proxiedFetch
} from '../proxy'
import { getAdapterDnsServers, resolveDefaultQuotaLaneId, resolveEffectiveLanes } from '../network'
import { detectVpnStatus } from '../vpnDetector'
import { LaneQuotaLedger, normalizeQuotaPeriod } from '../laneQuota'
import { describeFetchError, isLaneOffPeak } from '@shared/network'
import { markSparse } from '../sparseFile'
import { AutoConcurrencyController } from './autoConcurrency'
import { FairShareLaneBalancer } from './laneScheduler'
import {
  LaneScopedError,
  TaskFatalError,
  isAuthOrMissingStatus,
  syncHandle,
  writeAll
} from './httpErrors'
import {
  ByteBudget,
  DiskWatch,
  LaneRateLimiter,
  MAX_RETRY_AFTER_MS,
  MAX_SHORT_EOFS,
  PROBE_RANGE_END,
  WRITE_COALESCE_BYTES,
  WRITE_COALESCE_MS,
  buildIfRangeHeader,
  compareFileVersion,
  isWeakEtag,
  normalizeEtag,
  parseContentLength,
  parseContentRange,
  parseRetryAfterMs,
  sanitizeRedirectHeaders,
  sha256Hex,
  validatePartialResponse,
  writeFileAtomic,
  type FileVersion
} from './httpValidation'
import { HttpScheduler, type DownloadChunk, type PersistedChunk } from './httpScheduler'
import { pulseSyncValidatorsMatch } from '@shared/pulseSync'
import {
  GlobalThrottle,
  ensureDir,
  extFromMime,
  fileSize,
  guessNameFromUrl,
  moveSafe,
  parseContentDisposition,
  releaseReservedPath,
  safeJsonParse,
  sanitizeFileName,
  sleep,
  uniquePath
} from '../util'

export interface EngineHost {
  settings(): Settings
  patch(task: DownloadTask, patch: Partial<DownloadTask>): void
  toast(level: 'info' | 'success' | 'error', message: string): void
  throttle: GlobalThrottle
  /** Optional persistent per-lane data quota ledger shared across all downloads. */
  laneQuota?: LaneQuotaLedger
  /** Optional test/integration seam for injecting custom NetworkLanes. */
  resolveLanes?: (
    settings: Settings,
    opts?: { targetUrl?: string }
  ) => Promise<{ lanes: NetworkLane[]; vpnStatus: VpnStatus }>
  /** Optional test/integration seam for out-of-band internet reachability checks. */
  probeInternet?: (lane: NetworkLane) => Promise<{ ok: boolean; latencyMs?: number; target?: string; error?: string }>
  /** Optional seam for checking whether a direct lane may access `targetUrl` under VPN policy. */
  checkDirectRoute?: (targetUrl: string) => Promise<boolean>
}

export interface TaskHandle {
  task: DownloadTask
  signal: AbortSignal
  patch: (patch: Partial<DownloadTask>) => void
  toast: (level: 'info' | 'success' | 'error', message: string) => void
}

export interface ProbeOutput {
  url: string
  finalUrl: string
  fileName: string
  size: number
  resumable: boolean
  contentType?: string
  etag?: string
  etagWeak?: boolean
  lastModified?: string
  headSha256?: string
  etagPerRange?: boolean
  headers: Record<string, string>
}

interface HttpMetaV1 {
  version: 1
  finalUrl: string
  size: number
  etag?: string
  etagWeak?: boolean
  lastModified?: string
  contentType?: string
  headSha256?: string
  etagPerRange?: boolean
  resumable: boolean
  segments: SegmentState[]
  downloaded: number
  savedAt: number
}

interface HttpMetaV2 {
  version: 2
  finalUrl: string
  size: number
  etag?: string
  etagWeak?: boolean
  lastModified?: string
  contentType?: string
  headSha256?: string
  etagPerRange?: boolean
  resumable: boolean
  chunks: PersistedChunk[]
  downloaded: number
  savedAt: number
}

type AnyHttpMeta = HttpMetaV1 | HttpMetaV2

const META_SUFFIX = '.pulse-meta'
const PART_SUFFIX = '.pulse-part'
const MAX_RETRIES = 5
const MAX_REDIRECTS = 10
const STALL_TIMEOUT_MS = 30_000
const SILENT_STREAM_TIMEOUT_MS = 8_000
const CRAWL_MIN_STREAMS = 3
const CRAWL_RATIO = 0.2
const CRAWL_MIN_AGE_MS = 6_000
const CRAWL_HOLD_MS = 5_000
const MAX_CRAWL_REFRESHES = 2
const SPEED_HISTORY_SECONDS = 60
const IDLE_POLL_MS = 120
const EXPIRED_STATUSES = [401, 403, 404, 410]
const LINK_EXPIRED_PREFIX = 'LINK_EXPIRED:'
const PROXY_AUTH_PREFIX = 'PROXY_AUTH:'
const RANGE_INVALID_PREFIX = 'RANGE_INVALID:'
const SILENT_REFRESH_ERR = 'SILENT_REFRESH'
const CRAWL_REFRESH_ERR = 'CRAWL_REFRESH'
const WAKE_REFRESH_ERR = 'WAKE_REFRESH'
const HOTPLUG_REFRESH_ERR = 'HOTPLUG_REFRESH'
const LINK_DOWN_REFRESH_ERR = 'LINK_DOWN_REFRESH'
const SUSPECT_REPROBE_MS = 4_000
const SUSPECT_REPROBE_MAX_MS = 15_000
const ALL_OFFLINE_GRACE_MS = 60_000
const SUSPECT_TRIGGER_PATTERN = /ETIMEDOUT|Timeout|timed out|stalled|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EADDRNOTAVAIL|ECONNRESET|EAI_AGAIN|ENOTFOUND/i

function medianOf(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function isHtmlMime(contentType?: string | null): boolean {
  return !!contentType && /\btext\/html\b/i.test(contentType)
}

function originOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin
  } catch {
    return rawUrl
  }
}

function parseTotalFromHeaders(res: Response): number {
  const parsed = parseContentRange(res.headers.get('content-range'))
  if (parsed && parsed.total !== null && parsed.total > 0) return parsed.total
  if (res.status === 200) {
    const len = parseContentLength(res.headers.get('content-length'))
    if (len !== null && len > 0) return len
  }
  return 0
}

async function readHeadSample(res: Response, maxBytes: number): Promise<Buffer> {
  if (!res.body || maxBytes <= 0) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value?.byteLength) continue
      const take = Math.min(value.byteLength, maxBytes - total)
      chunks.push(Buffer.from(value.buffer, value.byteOffset, take))
      total += take
      if (take < value.byteLength) break
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return total > 0 ? Buffer.concat(chunks, total) : Buffer.alloc(0)
}

/**
 * Follow redirects manually so cross-origin hops automatically strip sensitive headers
 * (`Authorization`, `Cookie`, `Proxy-Authorization`), enforce optional per-hop VPN checks
 * BEFORE dispatching, and return the true `finalUrl`.
 */
async function fetchWithSafeRedirects(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  send: (targetUrl: string, reqHeaders: Record<string, string>, sig: AbortSignal) => Promise<Response>,
  beforeHop?: (targetUrl: string) => Promise<void>
): Promise<{ res: Response; finalUrl: string }> {
  let currentUrl = url
  let currentHeaders = { ...headers }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // Allow strictly http/https so a malicious redirect can never downgrade to file:/ftp:/data:.
    let parsedCur: URL
    try {
      parsedCur = new URL(currentUrl)
    } catch {
      throw new Error(`Invalid URL: ${currentUrl}`)
    }
    if (parsedCur.protocol !== 'http:' && parsedCur.protocol !== 'https:') {
      throw new Error(`Blocked unsupported redirect protocol: ${parsedCur.protocol}`)
    }
    if (beforeHop) await beforeHop(currentUrl)
    const res = await send(currentUrl, currentHeaders, signal)
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      await res.body?.cancel().catch(() => undefined)
      if (!location) {
        return { res, finalUrl: currentUrl }
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error('Too many redirects')
      }
      const nextUrl = new URL(location, currentUrl).toString()
      const parsedNext = new URL(nextUrl)
      if (parsedNext.protocol !== 'http:' && parsedNext.protocol !== 'https:') {
        throw new Error(`Blocked unsupported redirect protocol: ${parsedNext.protocol}`)
      }
      currentHeaders = sanitizeRedirectHeaders(currentUrl, nextUrl, currentHeaders)
      currentUrl = nextUrl
      continue
    }
    return { res, finalUrl: res.url || currentUrl }
  }

  throw new Error('Too many redirects')
}

interface LaneRuntimeState {
  lane: NetworkLane
  present: boolean
  health: LaneHealth
  taskStatus: TaskLaneStatus
  resolvedUrl?: string
  probed: boolean
  probeFailures: number
  busyRetries: number
  hadRateLimit: boolean
  retries: number
  lastError?: string
  lastErrorStatus?: number
  vpnBlocked?: boolean
  cooldownByOrigin: Map<string, number>
  /** True when zero-payload suspect/recovery probe confirmed no internet on this link. */
  downByProbe: boolean
  suspectProbeInFlight: boolean
  nextProbeAt: number
  downProbeFailures: number
  /** Exponential moving average speed in bytes/sec. */
  ewmaSpeedBps: number
  samples: Array<{ bytes: number; time: number }>
  bytesTotal: number
}

interface StreamRuntimeState {
  streamId: number
  laneId: string
  chunk: DownloadChunk
  kind: 'primary' | 'split'
  controller: AbortController
  startedAt: number
  bytesDelivered: number
  lastByteAt: number
  paused: boolean
  lowSince: number
  samples: Array<{ bytes: number; time: number }>
  ewmaSpeedBps: number
  exited: Promise<void>
  markExited: () => void
}

function quotaIdOf(lane: NetworkLane): string {
  return lane.quotaTargetId || lane.id
}

function quotaViewOf(
  lane: NetworkLane
): Pick<
  NetworkLane,
  | 'id'
  | 'quotaLimitBytes'
  | 'quotaPeriod'
  | 'quotaResetDay'
  | 'quotaOffPeakEnabled'
  | 'quotaOffPeakStart'
  | 'quotaOffPeakEnd'
> {
  return {
    id: quotaIdOf(lane),
    quotaLimitBytes: lane.quotaLimitBytes,
    quotaPeriod: lane.quotaPeriod,
    quotaResetDay: lane.quotaResetDay,
    quotaOffPeakEnabled: lane.quotaOffPeakEnabled,
    quotaOffPeakStart: lane.quotaOffPeakStart,
    quotaOffPeakEnd: lane.quotaOffPeakEnd
  }
}

function makeDefaultLane(quotaTarget?: Partial<NetworkLane> & { id: string }): NetworkLane {
  const proxy = currentProxy()
  return {
    id: 'default',
    kind: proxy ? 'proxy' : 'direct',
    transport: proxy ? 'unknown' : 'physical',
    label: proxy ? 'Proxy' : 'Default',
    enabled: true,
    metered: quotaTarget?.metered ?? false,
    maxSpeedBps: 0,
    maxBytesPerTask: 0,
    ...(quotaTarget
      ? {
          quotaTargetId: quotaTarget.id,
          quotaLimitBytes: quotaTarget.quotaLimitBytes,
          quotaPeriod: quotaTarget.quotaPeriod,
          quotaResetDay: quotaTarget.quotaResetDay,
          quotaOffPeakEnabled: quotaTarget.quotaOffPeakEnabled,
          quotaOffPeakStart: quotaTarget.quotaOffPeakStart,
          quotaOffPeakEnd: quotaTarget.quotaOffPeakEnd
        }
      : {})
  }
}

export class HttpEngine {
  private host: EngineHost
  /** Shared across ALL concurrent downloads so lane speed caps and phone heat never multiply by N. */
  private readonly sharedRateLimiter = new LaneRateLimiter()
  private readonly sharedLaneBalancer = new FairShareLaneBalancer()
  private engineBalancerTimer: NodeJS.Timeout | null = null
  private lastBalancerTickAt = 0
  private activeDownloads = new Map<
    string,
    {
      taskId: string
      lanes: Set<string>
      wake: () => void
      sampleBalancer: (now: number) => Array<{
        laneId: string
        rateBps: number
        activeBusyStreams: number
        isPhone: boolean
        userCapBps: number
        eligible: boolean
      }>
      reconcile: (
        nextLanes: NetworkLane[],
        opts?: {
          multiNetworkEnabled?: boolean
          vpnBlockedBypass?: boolean
          defaultQuotaLane?: NetworkLane
        }
      ) => void
      activeResolvedUrls: () => string[]
    }
  >()

  constructor(host: EngineHost) {
    this.host = host
  }

  private runSharedBalancerTick(): void {
    if (this.activeDownloads.size === 0) {
      if (this.engineBalancerTimer) {
        clearInterval(this.engineBalancerTimer)
        this.engineBalancerTimer = null
      }
      return
    }
    const now = Date.now()
    const dtMs = this.lastBalancerTickAt > 0 ? Math.min(5_000, Math.max(100, now - this.lastBalancerTickAt)) : 1_000
    this.lastBalancerTickAt = now
    const byLane = new Map<
      string,
      {
        laneId: string
        rateBps: number
        activeBusyStreams: number
        isPhone: boolean
        userCapBps: number
        eligible: boolean
      }
    >()
    for (const entry of this.activeDownloads.values()) {
      for (const s of entry.sampleBalancer(now)) {
        const prev = byLane.get(s.laneId)
        if (!prev) {
          byLane.set(s.laneId, { ...s })
        } else {
          prev.rateBps += s.rateBps
          prev.activeBusyStreams += s.activeBusyStreams
          prev.isPhone = prev.isPhone || s.isPhone
          prev.userCapBps =
            prev.userCapBps > 0 && s.userCapBps > 0
              ? Math.min(prev.userCapBps, s.userCapBps)
              : prev.userCapBps || s.userCapBps
          prev.eligible = prev.eligible || s.eligible
        }
      }
    }
    const curSettings = this.host.settings()
    this.sharedLaneBalancer.tick([...byLane.values()], dtMs, {
      phoneCooling: curSettings.phoneCooling === true,
      coolMbps: curSettings.phoneCoolMbps || 20
    })
  }

  private ensureEngineBalancerTimer(): void {
    if (this.engineBalancerTimer) return
    this.lastBalancerTickAt = Date.now()
    this.engineBalancerTimer = setInterval(() => this.runSharedBalancerTick(), 1_000)
  }

  private concurrentDownloadsOn(laneId: string): number {
    let count = 0
    for (const entry of this.activeDownloads.values()) {
      if (entry.lanes.has(laneId)) count++
    }
    return Math.max(1, count)
  }

  /** Reset timers and wake backed-off lanes across all active HTTP downloads (e.g. after sleep/wake). */
  wakeAllActive(): void {
    for (const entry of this.activeDownloads.values()) {
      entry.wake()
    }
  }

  /** Live hot-plug reconciliation across all active HTTP downloads (add/remove/DHCP swap/VPN change). */
  reconcileAllActive(
    nextLanes: NetworkLane[],
    opts?: {
      multiNetworkEnabled?: boolean
      vpnBlockedBypass?: boolean
      defaultQuotaLane?: NetworkLane
    }
  ): void {
    for (const entry of this.activeDownloads.values()) {
      entry.reconcile(nextLanes, opts)
    }
  }

  /** Reconcile lanes for one specific task (e.g. split-tunnel destination routing under respect-vpn). */
  reconcileTask(
    taskId: string,
    nextLanes: NetworkLane[],
    opts?: {
      multiNetworkEnabled?: boolean
      vpnBlockedBypass?: boolean
      defaultQuotaLane?: NetworkLane
    }
  ): void {
    for (const entry of this.activeDownloads.values()) {
      if (entry.taskId === taskId) entry.reconcile(nextLanes, opts)
    }
  }

  /** Active redirect target URLs for a running HTTP download (used by split-tunnel reconciliation). */
  getActiveResolvedUrls(taskId: string): string[] {
    const urls = new Set<string>()
    for (const entry of this.activeDownloads.values()) {
      if (entry.taskId !== taskId) continue
      for (const u of entry.activeResolvedUrls()) {
        if (u) urls.add(u)
      }
    }
    return [...urls]
  }

  private async checkDirectHopAllowed(lane: NetworkLane | null, targetUrl: string): Promise<void> {
    if (!lane || lane.kind !== 'direct' || lane.id === 'default') return
    const policy = this.host.settings().vpnMultiNetworkPolicy
    if (policy === 'allow-direct-bypass') return
    if (this.host.checkDirectRoute) {
      const ok = await this.host.checkDirectRoute(targetUrl)
      if (!ok) {
        throw new LaneScopedError('vpn-blocked', 'Redirect blocked by VPN routing policy')
      }
      return
    }
    const vpn = await detectVpnStatus(policy, { targetUrl })
    if (vpn.blocksDirectBypass) {
      throw new LaneScopedError('vpn-blocked', 'Redirect blocked by VPN routing policy')
    }
  }

  private beforeHopForLane(lane: NetworkLane | null): ((targetUrl: string) => Promise<void>) | undefined {
    if (!lane || lane.kind !== 'direct' || lane.id === 'default') return undefined
    return (targetUrl) => this.checkDirectHopAllowed(lane, targetUrl)
  }

  private baseHeaders(task: DownloadTask): Record<string, string> {
    const settings = this.host.settings()
    const headers: Record<string, string> = {
      'User-Agent': settings.userAgent,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept-Encoding': 'identity'
    }
    try {
      const origin = new URL(task.url).origin
      if (origin && origin !== 'null') headers.Referer = `${origin}/`
    } catch {
      /* ignore */
    }
    return { ...headers, ...(task.headers || {}) }
  }

  private sendForLane(
    lane: NetworkLane | null
  ): (targetUrl: string, headers: Record<string, string>, signal: AbortSignal) => Promise<Response> {
    if (!lane || lane.id === 'default') {
      return (targetUrl, headers, signal) =>
        proxiedFetch(targetUrl, { headers, signal, redirect: 'manual' })
    }
    return (targetUrl, headers, signal) =>
      fetchFromLane(targetUrl, { headers, signal, redirect: 'manual' }, lane)
  }

  private async etagIsPerRange(
    url: string,
    headers: Record<string, string>,
    firstNormalizedEtag: string,
    signal: AbortSignal,
    send: (u: string, h: Record<string, string>, s: AbortSignal) => Promise<Response>,
    beforeHop?: (targetUrl: string) => Promise<void>
  ): Promise<boolean> {
    const sliceLen = PROBE_RANGE_END + 1
    const readTag = async (range: string): Promise<string | null> => {
      const { res } = await fetchWithSafeRedirects(
        url,
        { ...headers, Range: range },
        signal,
        send,
        beforeHop
      )
      try {
        return res.status === 206 ? res.headers.get('etag') : null
      } finally {
        await res.body?.cancel().catch(() => undefined)
      }
    }
    try {
      const [aRes, nRes] = await Promise.allSettled([
        readTag(`bytes=0-${PROBE_RANGE_END}`),
        readTag(`bytes=${sliceLen}-${sliceLen * 2 - 1}`)
      ])
      if (aRes.status !== 'fulfilled' || nRes.status !== 'fulfilled' || !aRes.value || !nRes.value) {
        return false
      }
      const aNorm = normalizeEtag(aRes.value)
      const nNorm = normalizeEtag(nRes.value)
      return aNorm === firstNormalizedEtag && nNorm !== '' && nNorm !== firstNormalizedEtag
    } catch {
      return false
    }
  }

  async probe(
    url: string,
    headers: Record<string, string> = {},
    userAgent?: string,
    lane: NetworkLane | null = null,
    opts?: { skipEtagPerRange?: boolean; signal?: AbortSignal }
  ): Promise<ProbeOutput> {
    const settings = this.host.settings()
    const controller = new AbortController()
    const relayExternalAbort = (): void => controller.abort(opts?.signal?.reason)
    if (opts?.signal?.aborted) {
      controller.abort(opts.signal.reason)
    } else if (opts?.signal) {
      opts.signal.addEventListener('abort', relayExternalAbort, { once: true })
    }
    const timeout = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS)
    const reqHeaders: Record<string, string> = {
      'User-Agent': userAgent || settings.userAgent,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      ...headers
    }
    const send = this.sendForLane(lane)
    const beforeHop = this.beforeHopForLane(lane)
    try {
      let { res, finalUrl } = await fetchWithSafeRedirects(
        url,
        { ...reqHeaders, Range: `bytes=0-${PROBE_RANGE_END}` },
        controller.signal,
        send,
        beforeHop
      )
      // Some servers refuse any Range request with 403 while serving the full URL (Plexo #131).
      if (res.status === 403) {
        await res.body?.cancel().catch(() => undefined)
        const retry = await fetchWithSafeRedirects(url, reqHeaders, controller.signal, send, beforeHop)
        res = retry.res
        finalUrl = retry.finalUrl
      }
      const rawContentRange = res.headers.get('content-range')
      const isEmptyFile =
        res.status === 416 && /^\s*bytes\s+\*\/0\s*$/i.test(rawContentRange || '')
      if (!res.ok && !isEmptyFile) {
        await res.body?.cancel().catch(() => undefined)
        const err = new Error(`HTTP ${res.status} ${res.statusText}`) as Error & {
          retryAfterMs?: number
        }
        if (res.status === 429 || res.status === 503) {
          const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'))
          if (retryAfter !== null) err.retryAfterMs = retryAfter
        }
        throw err
      }
      const size = isEmptyFile ? 0 : parseTotalFromHeaders(res)
      const parsedRange = parseContentRange(rawContentRange)
      const declaredLength = parseContentLength(res.headers.get('content-length'))
      const servesOnlyProbe =
        parsedRange !== null &&
        parsedRange.start === 0 &&
        (parsedRange.end <= PROBE_RANGE_END || declaredLength === PROBE_RANGE_END + 1)
      const rawEncoding = (res.headers.get('content-encoding') || '').trim().toLowerCase()
      const compressedResponse = !!rawEncoding && rawEncoding !== 'identity'
      const resumable = !isEmptyFile && !compressedResponse && res.status === 206 && servesOnlyProbe
      const contentType = res.headers.get('content-type') || undefined
      let fileName =
        parseContentDisposition(res.headers.get('content-disposition')) || guessNameFromUrl(finalUrl)
      if (!/\.[a-z0-9]{2,6}$/i.test(fileName)) {
        const ext = extFromMime(contentType)
        if (ext) fileName += ext
      }
      fileName = sanitizeFileName(fileName)
      const outHeaders: Record<string, string> = {}
      res.headers.forEach((value, key) => {
        if (['content-length', 'content-type', 'content-disposition'].includes(key)) {
          outHeaders[key] = value
        }
      })
      const rawEtag = res.headers.get('etag') || undefined
      const etagWeak = isWeakEtag(rawEtag)
      const etag = rawEtag ? normalizeEtag(rawEtag) : undefined
      let headSha256: string | undefined
      if (resumable) {
        const sample = await readHeadSample(res, PROBE_RANGE_END + 1).catch(() => Buffer.alloc(0))
        if (sample.length > 0) headSha256 = sha256Hex(sample)
      } else {
        try {
          await res.body?.cancel()
        } catch {
          /* ignore */
        }
      }
      const etagPerRange =
        !opts?.skipEtagPerRange && resumable && etag && size > 2 * (PROBE_RANGE_END + 1)
          ? await this.etagIsPerRange(
              finalUrl,
              sanitizeRedirectHeaders(url, finalUrl, reqHeaders),
              etag,
              controller.signal,
              send,
              beforeHop
            )
          : undefined
      return {
        url,
        finalUrl,
        fileName,
        size,
        resumable,
        contentType,
        etag: etagPerRange ? undefined : etag,
        etagWeak: etagPerRange ? undefined : etagWeak || undefined,
        lastModified: res.headers.get('last-modified') || undefined,
        headSha256,
        etagPerRange,
        headers: outHeaders
      }
    } catch (err) {
      if (isProxyAuthError(err)) {
        throw new Error(`${PROXY_AUTH_PREFIX}Proxy authentication failed (HTTP 407)`)
      }
      throw err
    } finally {
      clearTimeout(timeout)
      opts?.signal?.removeEventListener('abort', relayExternalAbort)
    }
  }

  /**
   * Point an existing partial download at a fresh URL. Preserves v2 chunk metadata (and migrates
   * v1 segments) cleanly when the remote file size and range support still match.
   */
  async resumeWithUrl(
    task: DownloadTask,
    url: string
  ): Promise<{ ok: boolean; restarted?: boolean; error?: string; size?: number }> {
    let probe: ProbeOutput | null = null
    let lastProbeErr: unknown = null
    const settings = this.host.settings()
    const resolveLanes =
      this.host.resolveLanes ?? ((s: Settings, o?: { targetUrl?: string }) => resolveEffectiveLanes(s, o))
    const { lanes: resolvedLanes, vpnStatus } = await resolveLanes(settings, { targetUrl: url }).catch(
      () => ({ lanes: [] as NetworkLane[], vpnStatus: undefined })
    )
    if (settings.multiNetwork && resolvedLanes.length === 0 && !vpnStatus?.blocksDirectBypass) {
      return {
        ok: false,
        error: 'All network lanes are disabled. Enable at least one adapter or proxy lane.'
      }
    }
    const eligibleLanes = this.host.laneQuota
      ? resolvedLanes.filter(
          (lane) => !((lane.quotaLimitBytes ?? 0) > 0 && this.host.laneQuota!.isReached(lane))
        )
      : resolvedLanes
    const candidates: Array<NetworkLane | null> = eligibleLanes.length > 0 ? eligibleLanes : [null]
    if (resolvedLanes.length > 0 && eligibleLanes.length === 0) {
      return {
        ok: false,
        error: 'Data quota reached on all enabled lanes before download finished.'
      }
    }
    const probeHeaders = this.baseHeaders({ ...task, url })
    for (const lane of candidates) {
      try {
        probe = await this.probe(url, probeHeaders, settings.userAgent, lane)
        break
      } catch (err) {
        lastProbeErr = err
      }
    }
    if (!probe) {
      return {
        ok: false,
        error: `Could not reach the new link: ${describeFetchError(lastProbeErr)}`
      }
    }

    let restarted = false
    let kept = false
    const finalPath = task.filePath
    if (finalPath) {
      const metaPath = `${finalPath}${META_SUFFIX}`
      const partPath = `${finalPath}${PART_SUFFIX}`
      if (existsSync(metaPath) && existsSync(partPath)) {
        const raw = await fs.readFile(metaPath, 'utf8').catch(() => '')
        const meta = safeJsonParse<AnyHttpMeta | null>(raw, null)
        if (meta && (meta.version === 1 || meta.version === 2)) {
          const sizeChanged = meta.size > 0 && probe.size > 0 && meta.size !== probe.size
          const rangesLost = task.downloaded > 0 && probe.size > 0 && !probe.resumable
          if (
            task.syncNeedsFreshLink &&
            !sizeChanged &&
            !rangesLost &&
            !pulseSyncValidatorsMatch(meta, probe)
          ) {
            return {
              ok: false,
              error: 'That link serves a different version of the file. Add a fresh link for the same file.'
            }
          }
          if (sizeChanged || rangesLost) {
            await fs.unlink(partPath).catch(() => undefined)
            await fs.unlink(metaPath).catch(() => undefined)
            restarted = task.downloaded > 0
          } else {
            const scheduler =
              meta.version === 2
                ? HttpScheduler.fromPersisted(meta.chunks)
                : HttpScheduler.fromLegacySegments(meta.segments)
            const doneBytes = scheduler.totalDownloaded()
            // Never overwrite sidecar validators onto existing partial bytes unless the new URL
            // proves the exact same file identity (strong matching ETag + same size + matching headSha256).
            if (doneBytes > 0) {
              const sameStrongTag =
                !!meta.etag &&
                !!probe.etag &&
                !meta.etagWeak &&
                !isWeakEtag(meta.etag) &&
                !probe.etagWeak &&
                !meta.etagPerRange &&
                !probe.etagPerRange &&
                normalizeEtag(meta.etag) === normalizeEtag(probe.etag)
              const headMatches =
                !meta.headSha256 || !probe.headSha256 || meta.headSha256 === probe.headSha256
              if (!probe.resumable || probe.size !== meta.size || !sameStrongTag || !headMatches) {
                return {
                  ok: false,
                  error: 'Cannot verify replacement URL matches existing partial download; restart required.'
                }
              }
            }
            const nextMeta: HttpMetaV2 = {
              version: 2,
              finalUrl: probe.finalUrl,
              size: meta.size || probe.size,
              etag: probe.etag,
              etagWeak: probe.etagWeak,
              lastModified: probe.lastModified,
              contentType: probe.contentType,
              headSha256: probe.headSha256,
              etagPerRange: probe.etagPerRange,
              resumable: probe.resumable,
              chunks: !probe.resumable && task.downloaded === 0 ? [] : scheduler.toPersisted(),
              downloaded: !probe.resumable && task.downloaded === 0 ? 0 : scheduler.totalDownloaded(),
              savedAt: Date.now()
            }
            try {
              await writeFileAtomic(metaPath, JSON.stringify(nextMeta))
              kept = true
            } catch (writeErr) {
              return {
                ok: false,
                error: `Could not save resume metadata: ${(writeErr as Error).message}`
              }
            }
          }
        }
      }
    }
    if (!kept && !restarted) restarted = task.downloaded > 0
    return { ok: true, restarted, size: probe.size }
  }

  /**
   * Verify up to 3 offsets (start, middle, end) of already-downloaded bytes against a lane
   * validating each response's `Content-Range` and `Content-Length`. Fails closed on `'unknown'`.
   */
  private async verifyDiskSample(
    handleFs: FileHandle,
    baseOriginUrl: string,
    url: string,
    baseHeaders: Record<string, string>,
    laneState: LaneRuntimeState,
    expectedTotal: number,
    samples: ReadonlyArray<{ offset: number; length: number }>,
    signal: AbortSignal
  ): Promise<'same' | 'different' | 'unknown'> {
    if (samples.length === 0) return 'unknown'
    let verifiedCount = 0
    for (const { offset, length } of samples) {
      const sampleLen = Math.min(length, PROBE_RANGE_END + 1)
      if (sampleLen <= 0) continue
      try {
        const local = Buffer.alloc(sampleLen)
        const { bytesRead } = await handleFs.read(local, 0, sampleLen, offset)
        if (bytesRead <= 0) return 'unknown'
        const end = offset + bytesRead - 1
        const reqHeaders = sanitizeRedirectHeaders(
          baseOriginUrl,
          url,
          { ...baseHeaders, Range: `bytes=${offset}-${end}` }
        )
        const { res } = await fetchWithSafeRedirects(
          url,
          reqHeaders,
          signal,
          this.sendForLane(laneState.lane),
          this.beforeHopForLane(laneState.lane)
        )
        const rangeCheck = validatePartialResponse({
          status: res.status,
          contentRange: res.headers.get('content-range'),
          contentLength: res.headers.get('content-length'),
          expectedStart: offset,
          expectedEnd: end,
          expectedTotal
        })
        if (!rangeCheck.ok) {
          await res.body?.cancel().catch(() => undefined)
          return 'unknown'
        }
        const remote = await readHeadSample(res, bytesRead)
        if (remote.length !== bytesRead) return 'unknown'
        if (!remote.equals(local.subarray(0, bytesRead))) return 'different'
        verifiedCount++
      } catch {
        return 'unknown'
      }
    }
    return verifiedCount > 0 ? 'same' : 'unknown'
  }

  async start(
    handle: TaskHandle,
    resume: boolean,
    restartDepth = 0,
    internalOpts?: { forceSingleChunk?: boolean }
  ): Promise<void> {
    const task = handle.task
    const initialSettings = this.host.settings()
    await ensureDir(task.dir)

    if (!task.fileName) task.fileName = guessNameFromUrl(task.url)
    let fileName = sanitizeFileName(task.fileName)

    let finalPath = task.filePath || join(task.dir, fileName)
    let metaPath = `${finalPath}${META_SUFFIX}`
    let partPath = `${finalPath}${PART_SUFFIX}`

    const setFinalPath = (next: string): void => {
      finalPath = next
      metaPath = `${next}${META_SUFFIX}`
      partPath = `${next}${PART_SUFFIX}`
    }

    const canResume = resume && !!task.filePath
    if (canResume && existsSync(finalPath) && !existsSync(partPath)) {
      const size = await fileSize(finalPath)
      handle.patch({
        status: 'completed',
        downloaded: size,
        size: size || task.size,
        connections: 0,
        speed: 0,
        eta: 0,
        completedAt: Date.now(),
        filePath: finalPath,
        fileName
      })
      return
    }

    const resolveLanes =
      this.host.resolveLanes ?? ((s: Settings, o?: { targetUrl?: string }) => resolveEffectiveLanes(s, o))
    const { lanes: resolvedLanes, vpnStatus } = await resolveLanes(initialSettings, { targetUrl: task.url })
    // Never silently fall back to the OS default route (which could be a phone tether!) when
    // Multi-Network is enabled, VPN is NOT blocking direct bypass, and every lane is disabled.
    if (initialSettings.multiNetwork && resolvedLanes.length === 0 && !vpnStatus?.blocksDirectBypass) {
      handle.patch({
        status: 'error',
        error: 'All network lanes are disabled. Enable at least one adapter or proxy lane in Multi-Network settings.',
        connections: 0,
        speed: 0,
        eta: 0
      })
      return
    }
    const resolveFallbackDefault = async (): Promise<NetworkLane> => {
      if (this.host.resolveLanes) return makeDefaultLane()
      const quotaId = await resolveDefaultQuotaLaneId(this.host.settings().networkLanes || [])
      if (!quotaId) return makeDefaultLane()
      const matched = (this.host.settings().networkLanes || []).find((l) => l.id === quotaId)
      return makeDefaultLane(matched ? { ...matched, id: quotaId } : { id: quotaId })
    }
    const initialFallbackLane = resolvedLanes.length === 0 ? await resolveFallbackDefault() : undefined
    const activeLanes: NetworkLane[] =
      resolvedLanes.length > 0 ? resolvedLanes : [initialFallbackLane!]
    let showLaneTelemetry =
      initialSettings.multiNetwork ||
      resolvedLanes.length > 1 ||
      resolvedLanes.some((l) => l.kind === 'proxy') ||
      (resolvedLanes.length === 1 && resolvedLanes[0].id !== 'default')

    let loadedMeta: HttpMetaV2 | null = null
    let scheduler: HttpScheduler | null = null

    if (canResume && existsSync(metaPath) && existsSync(partPath)) {
      const raw = await fs.readFile(metaPath, 'utf8').catch(() => '')
      const parsed = safeJsonParse<AnyHttpMeta | null>(raw, null)
      if (parsed && parsed.size > 0 && parsed.resumable) {
        if (parsed.version === 2 && parsed.chunks?.length) {
          loadedMeta = parsed
          scheduler = HttpScheduler.fromPersisted(parsed.chunks)
        } else if (parsed.version === 1 && parsed.segments?.length) {
          scheduler = HttpScheduler.fromLegacySegments(parsed.segments)
          loadedMeta = {
            version: 2,
            finalUrl: parsed.finalUrl,
            size: parsed.size,
            etag: parsed.etag,
            etagWeak: parsed.etagWeak,
            lastModified: parsed.lastModified,
            contentType: parsed.contentType,
            headSha256: parsed.headSha256,
            etagPerRange: parsed.etagPerRange,
            resumable: parsed.resumable,
            chunks: scheduler.toPersisted(),
            downloaded: scheduler.totalDownloaded(),
            savedAt: parsed.savedAt
          }
        }
      }
    }

    if (task.syncImported && loadedMeta && scheduler && scheduler.totalDownloaded() > 0) {
      // Revalidate imported Pulse Sync partial data through eligible lanes before splicing bytes.
      const syncCandidates = this.host.laneQuota
        ? activeLanes.filter(
            (lane) => !((lane.quotaLimitBytes ?? 0) > 0 && this.host.laneQuota!.isReached(quotaViewOf(lane)))
          )
        : activeLanes
      let syncProbe: ProbeOutput | null = null
      let lastSyncErr: unknown = null
      let blocked: string | null = null
      if (syncCandidates.length === 0) {
        blocked = 'Data quota reached on all enabled lanes before verifying the transferred download.'
      } else {
        for (const candidate of syncCandidates) {
          if (handle.signal.aborted) return
          try {
            syncProbe = await this.probe(task.url, task.headers, this.host.settings().userAgent, candidate, {
              signal: handle.signal
            })
            break
          } catch (err) {
            if (handle.signal.aborted) return
            lastSyncErr = err
          }
        }
        if (!syncProbe) {
          blocked = `The download link could not be reached (${describeFetchError(lastSyncErr)}). Add a fresh link to continue without losing the transferred progress.`
        }
      }
      if (syncProbe) {
        if (syncProbe.size > 0 && syncProbe.size !== loadedMeta.size) {
          blocked =
            'The file on the server changed size. Add a fresh link for the same file to continue safely.'
        } else if (!syncProbe.resumable) {
          blocked =
            'This link no longer supports resume (Range requests). Add a fresh link to continue without losing the transferred progress.'
        } else if (!pulseSyncValidatorsMatch(loadedMeta, syncProbe)) {
          blocked =
            'The file on the server changed. Add a fresh link for the same file to continue safely.'
        } else {
          loadedMeta.finalUrl = syncProbe.finalUrl
          loadedMeta.etag = syncProbe.etag || loadedMeta.etag
          loadedMeta.etagWeak = syncProbe.etagWeak
          loadedMeta.lastModified = syncProbe.lastModified || loadedMeta.lastModified
          loadedMeta.resumable = syncProbe.resumable
        }
      }
      if (blocked) {
        handle.patch({
          status: 'paused',
          error: blocked,
          linkExpired: true,
          syncNeedsFreshLink: true,
          connections: 0,
          speed: 0,
          eta: 0,
          filePath: finalPath,
          fileName,
          size: loadedMeta.size,
          downloaded: scheduler.totalDownloaded(),
          segments: scheduler.chunks.map((c) => ({
            start: c.start,
            end: c.end + 1,
            position: c.start + c.downloaded
          }))
        })
        return
      }
      handle.patch({ syncImported: false })
    }

    let initialProbeLane: NetworkLane | null = null
    if (!loadedMeta) {
      if (!task.filePath) {
        const target = await uniquePath(task.dir, fileName)
        setFinalPath(target)
        fileName = target.split(/[\\/]/).pop() as string
      }
      handle.patch({ status: 'connecting', filePath: finalPath, fileName, error: undefined })

      const probeCandidates = this.host.laneQuota
        ? activeLanes.filter(
            (lane) => !((lane.quotaLimitBytes ?? 0) > 0 && this.host.laneQuota!.isReached(quotaViewOf(lane)))
          )
        : activeLanes
      if (probeCandidates.length === 0) {
        releaseReservedPath(finalPath)
        handle.patch({
          status: 'error',
          error: 'Data quota reached on all enabled lanes before download finished.',
          connections: 0,
          speed: 0,
          eta: 0
        })
        return
      }

      let probe: ProbeOutput | null = null
      let lastProbeErr: unknown = null
      for (const candidate of probeCandidates) {
        if (handle.signal.aborted) {
          releaseReservedPath(finalPath)
          handle.patch({ status: 'paused', speed: 0, eta: 0, connections: 0 })
          return
        }
        try {
          probe = await this.probe(task.url, task.headers, this.host.settings().userAgent, candidate, {
            signal: handle.signal
          })
          initialProbeLane = candidate
          break
        } catch (err) {
          lastProbeErr = err
          const msg = (err as Error).message || ''
          // If only one lane exists or every lane fails, surface the error below.
          if (msg.startsWith(PROXY_AUTH_PREFIX) && probeCandidates.length === 1) break
        }
      }
      if (handle.signal.aborted) {
        releaseReservedPath(finalPath)
        handle.patch({ status: 'paused', speed: 0, eta: 0, connections: 0 })
        return
      }
      if (!probe) {
        releaseReservedPath(finalPath)
        const message = lastProbeErr ? describeFetchError(lastProbeErr) : 'Could not reach the server'
        const isProxyAuth = message.startsWith(PROXY_AUTH_PREFIX)
        const displayError = isProxyAuth
          ? 'Proxy authentication failed (HTTP 407). Check your proxy credentials.'
          : `Could not reach the server: ${message}`
        handle.patch({
          status: 'error',
          error: displayError,
          linkExpired:
            !isProxyAuth && (/HTTP (401|403|404|410)\b/.test(message) || task.linkExpired),
          connections: 0,
          speed: 0,
          eta: 0
        })
        return
      }
      if (!canResume && (!task.fileName || task.fileName === guessNameFromUrl(task.url))) {
        const nice = sanitizeFileName(probe.fileName)
        if (nice && nice !== fileName) {
          const prevPath = finalPath
          const target = await uniquePath(task.dir, nice)
          releaseReservedPath(prevPath)
          setFinalPath(target)
          fileName = target.split(/[\\/]/).pop() as string
        }
      }
      loadedMeta = {
        version: 2,
        finalUrl: probe.finalUrl,
        size: probe.size,
        etag: probe.etag,
        etagWeak: probe.etagWeak,
        lastModified: probe.lastModified,
        contentType: probe.contentType,
        headSha256: probe.headSha256,
        etagPerRange: probe.etagPerRange,
        resumable: probe.resumable,
        chunks: [],
        downloaded: 0,
        savedAt: Date.now()
      }
      handle.patch({
        size: probe.size,
        resumable: probe.resumable,
        filePath: finalPath,
        fileName
      })
    }

    if (internalOpts?.forceSingleChunk) {
      loadedMeta.resumable = false
      loadedMeta.chunks = []
      loadedMeta.downloaded = 0
      scheduler = null
    }

    if (loadedMeta.size <= 0 || !loadedMeta.resumable) {
      if (loadedMeta.size <= 0) {
        try {
          await this.streamUnknownSize(handle, finalPath, loadedMeta.finalUrl, activeLanes, initialFallbackLane)
        } finally {
          releaseReservedPath(finalPath)
        }
        return
      }
      // Non-resumable known-size file: ALWAYS lock to one indivisible chunk [0, size-1]
      // with zero splitting/stealing so every response from byte 0 writes at offset 0.
      scheduler = HttpScheduler.forSingleChunk(loadedMeta.size)
    }

    const requestedConnections = loadedMeta.resumable
      ? Math.max(1, task.maxConnections || initialSettings.connections)
      : 1
    const autoOn = initialSettings.autoConcurrency !== false && loadedMeta.resumable
    const workerCount = loadedMeta.resumable
      ? Math.min(
          32,
          autoOn && activeLanes.length > 1
            ? Math.max(requestedConnections, activeLanes.length * 4)
            : Math.max(requestedConnections, activeLanes.length)
        )
      : 1

    if (!scheduler) {
      scheduler = HttpScheduler.forFileSize(loadedMeta.size, workerCount)
    }

    const partExists = existsSync(partPath)
    let handleFs: FileHandle | null = null
    try {
      handleFs = partExists ? await fs.open(partPath, 'r+') : await fs.open(partPath, 'w+')
      if (!partExists && loadedMeta.size > 0) {
        // Windows NTFS sparse staging prevents synchronous zero-filling of multi-GB gaps.
        await markSparse(partPath)
        await handleFs.truncate(loadedMeta.size)
      }
      const stat = await handleFs.stat()
      // Never silently zero-fill a truncated `.pulse-part` behind saved chunk progress.
      if (partExists && scheduler.chunks.some((c) => c.downloaded > 0 && c.start + c.downloaded > stat.size)) {
        throw new Error('Partial file is shorter than its saved progress; restart required.')
      }
      if (loadedMeta.size > 0 && stat.size < loadedMeta.size) await handleFs.truncate(loadedMeta.size)
    } catch (err) {
      await handleFs?.close().catch(() => undefined)
      releaseReservedPath(finalPath)
      handle.patch({
        status: 'error',
        error: `Cannot write file: ${(err as Error).message}`,
        connections: 0,
        speed: 0,
        eta: 0
      })
      return
    }
    const openFile = handleFs

    const state: HttpMetaV2 = {
      ...loadedMeta,
      chunks: scheduler.toPersisted(),
      downloaded: scheduler.totalDownloaded(),
      savedAt: Date.now()
    }

    const acceptedVersions: FileVersion[] = [
      {
        etag: state.etag ?? null,
        etagWeak: state.etagWeak,
        lastModified: state.lastModified ?? null,
        totalBytes: state.size,
        headSha256: state.headSha256,
        etagPerRange: state.etagPerRange
      }
    ]
    const expectedHtml = isHtmlMime(state.contentType)
    const byteBudget = new ByteBudget()
    // Seed committed per-lane usage from persisted metadata so maxBytesPerTask persists across Pause/Resume.
    for (const [laneId, bytes] of scheduler.bytesByLane()) {
      byteBudget.seed(laneId, bytes)
    }
    const laneQuota = this.host.laneQuota
    const hasQuotaLimit = (lane: NetworkLane): boolean => (lane.quotaLimitBytes ?? 0) > 0
    const remainingQuota = (lane: NetworkLane): number =>
      laneQuota && hasQuotaLimit(lane) ? laneQuota.remaining(quotaViewOf(lane)) : Infinity
    const isQuotaReached = (lane: NetworkLane): boolean =>
      laneQuota && hasQuotaLimit(lane) ? laneQuota.isReached(quotaViewOf(lane)) : false
    const laneEffectiveRemaining = (lane: NetworkLane): number => {
      const taskRem =
        lane.metered && lane.maxBytesPerTask > 0
          ? byteBudget.remaining(lane.id, lane.maxBytesPerTask)
          : Infinity
      return Math.min(taskRem, remainingQuota(lane))
    }
    const rateLimiter = this.sharedRateLimiter
    const diskWatch = new DiskWatch()
    const autoConcurrency = new AutoConcurrencyController()
    const laneBalancer = this.sharedLaneBalancer
    const autoCfg = {
      enabled: initialSettings.autoConcurrency !== false && loadedMeta.resumable,
      userMaxConnections: requestedConnections,
      concurrentDownloadsOn: (laneId: string) => this.concurrentDownloadsOn(laneId)
    }
    const baseReqHeaders = this.baseHeaders(task)

    const laneStates = new Map<string, LaneRuntimeState>()
    const activeStreamMap = new Map<number, StreamRuntimeState>()
    const speedHistoryByLane: Record<string, number[]> = {}
    const activeWorkerPromises = new Set<Promise<void>>()
    const suspectProbePromises = new Set<Promise<void>>()
    let nextWorkerId = 0
    let finalizing = false
    let fileClosed = false
    let allOfflineSince = 0

    const presentCount = (): number => {
      let n = 0
      for (const ls of laneStates.values()) if (ls.present) n++
      return n
    }
    const nonBannedPresentCount = (): number => {
      let n = 0
      for (const ls of laneStates.values()) {
        if (ls.present && ls.taskStatus !== 'banned-for-task') n++
      }
      return n
    }
    const abortLaneTraffic = (laneId: string, reason: string): void => {
      for (const st of activeStreamMap.values()) {
        if (st.laneId === laneId) {
          st.controller.abort(new Error(reason))
        }
      }
    }

    for (const lane of activeLanes) {
      const preProbed = initialProbeLane?.id === lane.id && !canResume
      laneStates.set(lane.id, {
        lane: { ...lane },
        present: true,
        health: preProbed ? 'healthy' : 'probing',
        taskStatus: 'eligible',
        resolvedUrl: preProbed ? state.finalUrl : undefined,
        probed: preProbed,
        probeFailures: 0,
        busyRetries: 0,
        hadRateLimit: false,
        retries: 0,
        cooldownByOrigin: new Map(),
        downByProbe: false,
        suspectProbeInFlight: false,
        nextProbeAt: 0,
        downProbeFailures: 0,
        ewmaSpeedBps: 0,
        samples: [],
        bytesTotal: scheduler.bytesByLane().get(lane.id) ?? 0
      })
      speedHistoryByLane[lane.id] = []
    }

    const activeDownloadKey = `${task.id}:${Date.now()}:${Math.random()}`
    const activeEntry = {
      taskId: task.id,
      lanes: new Set(activeLanes.map((l) => l.id)),
      wake: (): void => {
        const now = Date.now()
        autoConcurrency.onResume(now)
        laneBalancer.onResume()
        allOfflineSince = 0
        for (const ls of laneStates.values()) {
          if (!ls.present) continue
          ls.cooldownByOrigin.clear()
          ls.downByProbe = false
          ls.downProbeFailures = 0
          ls.nextProbeAt = 0
          if (ls.health === 'cooldown' || ls.health === 'degraded' || ls.health === 'offline') {
            if (ls.taskStatus !== 'banned-for-task') ls.health = 'healthy'
          }
        }
        for (const st of activeStreamMap.values()) {
          st.lastByteAt = now
          st.lowSince = 0
          st.controller.abort(new Error(WAKE_REFRESH_ERR))
        }
      },
      sampleBalancer: (now: number) => {
        if (finalizing || taskAbort.signal.aborted || scheduler!.isComplete()) return []
        return [...laneStates.values()].map((ls) => {
          let busyStreams = 0
          for (const st of activeStreamMap.values()) {
            if (st.laneId === ls.lane.id && (st.bytesDelivered === 0 || now - st.lastByteAt < 2_000)) {
              busyStreams++
            }
          }
          const origin = originOf(ls.resolvedUrl || state.finalUrl)
          const eligible =
            ls.present &&
            !ls.downByProbe &&
            ls.taskStatus !== 'banned-for-task' &&
            (ls.cooldownByOrigin.get(origin) ?? 0) <= now
          return {
            laneId: ls.lane.id,
            rateBps: ls.present && (activeWorkersByLane.get(ls.lane.id) ?? 0) > 0 ? ls.ewmaSpeedBps : 0,
            activeBusyStreams: busyStreams,
            isPhone: ls.lane.phone === true,
            userCapBps: ls.lane.maxSpeedBps,
            eligible
          }
        })
      },
      reconcile: (
        _nextLanes: NetworkLane[],
        _opts?: {
          multiNetworkEnabled?: boolean
          vpnBlockedBypass?: boolean
          defaultQuotaLane?: NetworkLane
        }
      ): void => undefined,
      activeResolvedUrls: (): string[] => {
        const urls = new Set<string>()
        if (state.finalUrl) urls.add(state.finalUrl)
        for (const ls of laneStates.values()) {
          if (ls.present && ls.resolvedUrl) urls.add(ls.resolvedUrl)
        }
        return [...urls]
      }
    }
    this.activeDownloads.set(activeDownloadKey, activeEntry)
    this.ensureEngineBalancerTimer()

    const recordLaneSample = (ls: LaneRuntimeState, bytes: number, now: number): void => {
      if (ls.present && ls.taskStatus !== 'banned-for-task' && ls.health === 'offline') {
        ls.health = 'healthy'
        ls.lastError = undefined
      }
      ls.samples.push({ bytes, time: now })
      const cutoff = now - 3000
      while (ls.samples.length > 0 && ls.samples[0].time < cutoff) {
        ls.samples.shift()
      }
      if (ls.samples.length === 0) return
      const sum = ls.samples.reduce((acc, s) => acc + s.bytes, 0)
      const spanSec = Math.max(0.5, (now - ls.samples[0].time) / 1000)
      const instant = sum / spanSec
      ls.ewmaSpeedBps = ls.ewmaSpeedBps > 0 ? ls.ewmaSpeedBps * 0.6 + instant * 0.4 : instant
    }

    const recordStreamSample = (st: StreamRuntimeState, bytes: number, now: number): void => {
      st.bytesDelivered += bytes
      st.lastByteAt = now
      st.samples.push({ bytes, time: now })
      const cutoff = now - 3000
      while (st.samples.length > 0 && st.samples[0].time < cutoff) {
        st.samples.shift()
      }
      if (st.samples.length === 0) return
      const sum = st.samples.reduce((acc, s) => acc + s.bytes, 0)
      const spanSec = Math.max(0.5, (now - st.samples[0].time) / 1000)
      const instant = sum / spanSec
      st.ewmaSpeedBps = st.ewmaSpeedBps > 0 ? st.ewmaSpeedBps * 0.6 + instant * 0.4 : instant
    }

    const activeWorkersByLane = new Map<string, number>()
    const laneProbeInFlight = new Map<string, Promise<boolean>>()

    const buildTelemetry = (now: number): LaneTelemetry[] => {
      const totalBytes = Math.max(0, scheduler!.totalDownloaded())
      const out: LaneTelemetry[] = []
      for (const ls of laneStates.values()) {
        const activeChunks = activeWorkersByLane.get(ls.lane.id) ?? 0
        const maxCooldown = Math.max(0, ...ls.cooldownByOrigin.values())
        const health: LaneHealth =
          !ls.present || ls.downByProbe || ls.taskStatus === 'banned-for-task'
            ? 'offline'
            : maxCooldown > now
              ? 'cooldown'
              : ls.health
        const laneBytes = scheduler!.bytesByLane().get(ls.lane.id) ?? ls.bytesTotal
        const streams: LaneStreamTelemetry[] = []
        for (const st of activeStreamMap.values()) {
          if (st.laneId !== ls.lane.id) continue
          streams.push({
            streamId: st.streamId,
            chunkId: st.chunk.id,
            kind: st.kind,
            speedBps: Math.round(st.ewmaSpeedBps),
            bytesDelivered: st.bytesDelivered,
            retries: ls.retries
          })
        }
        const curSettings = this.host.settings()
        const taskLimitReached =
          ls.lane.metered &&
          ls.lane.maxBytesPerTask > 0 &&
          byteBudget.remaining(ls.lane.id, ls.lane.maxBytesPerTask) <= 0
        const standby =
          ls.present &&
          !ls.downByProbe &&
          !ls.vpnBlocked &&
          ls.taskStatus === 'eligible' &&
          activeChunks === 0 &&
          !isQuotaReached(ls.lane) &&
          !taskLimitReached &&
          maxCooldown <= now &&
          !scheduler!.isComplete() &&
          (ls.lane.phone === true || ls.lane.metered)
        out.push({
          laneId: ls.lane.id,
          ...(ls.lane.quotaTargetId ? { quotaTargetId: ls.lane.quotaTargetId } : {}),
          label: ls.lane.label,
          kind: ls.lane.kind,
          transport: ls.lane.transport,
          health,
          taskStatus: ls.taskStatus,
          bindingMode: bindingModeForLane(ls.lane, curSettings.networkBindingMode),
          speedBps: activeChunks > 0 ? Math.round(ls.ewmaSpeedBps) : 0,
          bytesDownloaded: laneBytes,
          sharePercent: totalBytes > 0 ? Math.round((laneBytes / totalBytes) * 100) : 0,
          activeChunks,
          autoTarget: autoConcurrency.targetForLane(
            ls.lane.id,
            ls.lane.metered || hasQuotaLimit(ls.lane),
            autoCfg,
            now
          ),
          retries: ls.retries,
          metered: ls.lane.metered,
          meteredUsed: ls.lane.metered ? byteBudget.used(ls.lane.id) : undefined,
          meteredLimit:
            ls.lane.metered && ls.lane.maxBytesPerTask > 0 ? ls.lane.maxBytesPerTask : undefined,
          isPhone: ls.lane.phone || undefined,
          cooling: laneBalancer.isCooling(ls.lane.id) || undefined,
          coolMbps: laneBalancer.isCooling(ls.lane.id) ? curSettings.phoneCoolMbps || 20 : undefined,
          weight: showLaneTelemetry ? +laneBalancer.weightOf(ls.lane.id).toFixed(2) : undefined,
          adapterKind: ls.lane.adapterKind,
          description: ls.lane.description,
          ssid: ls.lane.ssid,
          modelName: ls.lane.modelName,
          quotaUsed: laneQuota
            ? laneQuota.used(
                quotaIdOf(ls.lane),
                normalizeQuotaPeriod(ls.lane.quotaPeriod),
                now,
                ls.lane.quotaResetDay ?? 1
              )
            : undefined,
          quotaLimit: hasQuotaLimit(ls.lane) ? ls.lane.quotaLimitBytes : undefined,
          quotaPeriod: normalizeQuotaPeriod(ls.lane.quotaPeriod),
          quotaReached: isQuotaReached(ls.lane) || undefined,
          disconnected: !ls.present && !ls.vpnBlocked ? true : undefined,
          noInternet: (ls.present && ls.downByProbe) || undefined,
          vpnBlocked: ls.vpnBlocked || undefined,
          taskLimitReached: taskLimitReached || undefined,
          standby: standby || undefined,
          cooldownUntil: maxCooldown > now ? maxCooldown : undefined,
          lastError: ls.lastError,
          streams: streams.length > 0 ? streams : undefined
        })
      }
      return out
    }

    let lastEmit = 0
    let lastSave = 0
    let lastHistoryAt = 0
    let persistQueue: Promise<void> = Promise.resolve()
    const taskAbort = new AbortController()
    const relayTaskAbort = (): void => taskAbort.abort()
    if (handle.signal.aborted) taskAbort.abort()
    else handle.signal.addEventListener('abort', relayTaskAbort, { once: true })

    const recompute = (): void => {
      state.chunks = scheduler!.toPersisted()
      state.downloaded = scheduler!.totalDownloaded()
    }

    const persist = (): Promise<boolean> => {
      let ok = false
      persistQueue = persistQueue.then(async () => {
        // Sync data blocks to disk BEFORE atomically writing metadata so power loss
        // can never commit progress pointing at unwritten zero-filled file blocks.
        // If syncing the data file fails, skip writing meta so progress never advances past synced data.
        recompute()
        state.savedAt = Date.now()
        const snapshot = JSON.stringify(state)
        if (!fileClosed) {
          try {
            await syncHandle(openFile)
          } catch (syncErr) {
            console.warn('[http] fsync skipped metadata save:', (syncErr as Error).message)
            ok = false
            return
          }
        }
        try {
          await writeFileAtomic(metaPath, snapshot)
          ok = true
        } catch (writeErr) {
          console.warn('[http] metadata save failed:', (writeErr as Error).message)
          ok = false
        }
      })
      return persistQueue.then(() => ok)
    }

    const sampleDiskWatch = (now: number): boolean => {
      let writing = 0
      let waiting = 0
      for (const c of scheduler!.chunks) {
        if (c.state === 'active') {
          writing++
          if (c.writeWaiting) waiting++
        }
      }
      diskWatch.sample(now, writing, waiting)
      return diskWatch.isBehind(now)
    }

    const cloneSpeedHistory = (): Record<string, number[]> | undefined => {
      if (!showLaneTelemetry) return undefined
      const copy: Record<string, number[]> = {}
      for (const [k, v] of Object.entries(speedHistoryByLane)) {
        copy[k] = v.slice(-SPEED_HISTORY_SECONDS)
      }
      return copy
    }

    const tick = (force = false): void => {
      const now = Date.now()
      const diskLimited = sampleDiskWatch(now)
      const shouldEnterDownloading =
        !finalizing &&
        !taskAbort.signal.aborted &&
        task.status === 'connecting' &&
        !scheduler!.isComplete() &&
        (scheduler!.totalDownloaded() > 0 || [...activeStreamMap.values()].some((s) => s.bytesDelivered > 0))
      if (force || shouldEnterDownloading || now - lastEmit >= 160) {
        lastEmit = now
        recompute()
        handle.patch({
          ...(shouldEnterDownloading ? { status: 'downloading' as const } : {}),
          downloaded: state.downloaded,
          size: state.size,
          connections: scheduler!.activeCount(),
          segments: scheduler!.toLegacySegments(),
          networkCount: showLaneTelemetry
            ? [...laneStates.values()].filter((ls) => ls.present && ls.taskStatus !== 'banned-for-task').length
            : undefined,
          lanes: showLaneTelemetry ? buildTelemetry(now) : undefined,
          speedHistoryByLane: cloneSpeedHistory(),
          chunkMap: showLaneTelemetry ? scheduler!.buildChunkVisuals(96) : undefined,
          diskLimited: diskLimited || undefined
        })
      }
      if (now - lastSave > 2500) {
        lastSave = now
        void persist()
      }
    }

    const runProbeCheck = (lane: NetworkLane): Promise<{ ok: boolean; latencyMs?: number; target?: string; error?: string }> => {
      return this.host.probeInternet!(lane)
    }

    const launchInternetProbe = (ls: LaneRuntimeState, isRecovery: boolean): void => {
      // Production downloads never send background internet-check pings; a lane's offline badge
      // is driven directly by OS link state and real download stalls/errors.
      if (!this.host.probeInternet) return
      if (finalizing || taskAbort.signal.aborted) return
      if (ls.lane.kind !== 'direct' || ls.lane.id === 'default' || !ls.present) return
      if (ls.suspectProbeInFlight) return
      ls.suspectProbeInFlight = true
      const targetLane = { ...ls.lane }
      const job = (async (): Promise<void> => {
        try {
          const res = await runProbeCheck(targetLane)
          if (finalizing || taskAbort.signal.aborted || !ls.present) return
          // Ignore stale probe results if the adapter swapped IP while the probe was in flight.
          if (
            ls.lane.localAddress !== targetLane.localAddress ||
            ls.lane.interfaceIndex !== targetLane.interfaceIndex
          ) {
            return
          }
          if (res.ok) {
            if (isRecovery) {
              ls.downByProbe = false
              ls.downProbeFailures = 0
              ls.nextProbeAt = 0
              ls.cooldownByOrigin.clear()
              ls.health = ls.taskStatus === 'banned-for-task' ? 'offline' : 'healthy'
              ls.lastError = undefined
              allOfflineSince = 0
              laneBalancer.resetLane(ls.lane.id)
            } else {
              // Passing suspect probe doubles the wait (up to 2 min) so phone radios rest.
              laneBalancer.recordSuspectResult(ls.lane.id, true)
            }
            tick(true)
            return
          }
          if (!isRecovery && laneBalancer.busyCarrying(ls.lane.id)) {
            // Link is still moving real traffic: do not sideline on a saturated probe timeout.
            return
          }
          laneBalancer.recordSuspectResult(ls.lane.id, false)
          ls.downByProbe = true
          ls.health = 'offline'
          ls.downProbeFailures++
          const backoff = ls.downProbeFailures >= 15 ? SUSPECT_REPROBE_MAX_MS : SUSPECT_REPROBE_MS
          ls.nextProbeAt = Date.now() + backoff
          ls.lastError = res.error || 'No internet on this adapter'
          abortLaneTraffic(ls.lane.id, LINK_DOWN_REFRESH_ERR)
          tick(true)
        } catch {
          if (isRecovery && ls.present && !finalizing && !taskAbort.signal.aborted) {
            ls.downProbeFailures++
            ls.nextProbeAt =
              Date.now() + (ls.downProbeFailures >= 15 ? SUSPECT_REPROBE_MAX_MS : SUSPECT_REPROBE_MS)
          }
        } finally {
          ls.suspectProbeInFlight = false
        }
      })().finally(() => {
        suspectProbePromises.delete(job)
      })
      suspectProbePromises.add(job)
    }

    const maybeTriggerSuspectProbe = (ls: LaneRuntimeState, now: number): void => {
      if (!this.host.probeInternet) return
      if (finalizing || taskAbort.signal.aborted) return
      if (ls.lane.kind !== 'direct' || ls.lane.id === 'default' || !ls.present) return
      if (ls.downByProbe || ls.suspectProbeInFlight) return
      if (laneBalancer.busyCarrying(ls.lane.id)) return
      if (!laneBalancer.shouldSuspectProbe(ls.lane.id, now)) return
      launchInternetProbe(ls, false)
    }

    const runMonitorTick = (): void => {
      if (finalizing || taskAbort.signal.aborted || scheduler!.isComplete()) return
      const now = Date.now()
      const curSettings = this.host.settings()
      const diskBehind = sampleDiskWatch(now)

      if (now - lastHistoryAt >= 900) {
        lastHistoryAt = now
        for (const ls of laneStates.values()) {
          const active = ls.present ? (activeWorkersByLane.get(ls.lane.id) ?? 0) : 0
          const val = active > 0 ? Math.round(ls.ewmaSpeedBps) : 0
          const arr = (speedHistoryByLane[ls.lane.id] ??= [])
          arr.push(val)
          if (arr.length > SPEED_HISTORY_SECONDS) arr.shift()
        }
      }

      const hasWaitingWork = scheduler!.hasQueuedChunks()
      // Shared balancer tick runs once at HttpEngine level so N concurrent downloads
      // sum lane throughput and advance phone thermal heat at real wall-clock speed.

      for (const ls of laneStates.values()) {
        // Only run background recovery probes when a host explicitly injects a custom probe hook.
        if (this.host.probeInternet && ls.present && ls.downByProbe && !ls.suspectProbeInFlight && now >= ls.nextProbeAt) {
          launchInternetProbe(ls, true)
        }
        if (!ls.present || ls.downByProbe) continue

        const laneStreams: StreamRuntimeState[] = []
        let receivingCount = 0
        for (const st of activeStreamMap.values()) {
          if (st.laneId !== ls.lane.id) continue
          laneStreams.push(st)
          if (st.bytesDelivered > 0 && now - st.lastByteAt < SILENT_STREAM_TIMEOUT_MS) {
            receivingCount++
          }
        }

        autoConcurrency.evaluate({
          laneId: ls.lane.id,
          metered: ls.lane.metered || hasQuotaLimit(ls.lane),
          activeStreams: laneStreams.length,
          streamsReceivingBytes: receivingCount,
          hasWaitingWork,
          diskBehind,
          cfg: autoCfg,
          now
        })

        // Silent-stream detector: abort a 0-byte stalled stream while a sibling on the SAME lane delivers.
        if (receivingCount > 0 && loadedMeta.resumable) {
          for (const st of laneStreams) {
            if (
              !st.paused &&
              st.bytesDelivered === 0 &&
              now - st.startedAt >= SILENT_STREAM_TIMEOUT_MS
            ) {
              autoConcurrency.recordPressure(
                ls.lane.id,
                ls.lane.metered || hasQuotaLimit(ls.lane),
                autoCfg,
                'silent',
                now
              )
              maybeTriggerSuspectProbe(ls, now)
              st.controller.abort(new Error(SILENT_REFRESH_ERR))
            }
          }
        }

        // Crawling-stream detector: compare ONLY against the median of this stream's OWN lane.
        // Never applied to metered or quota-limited lanes.
        if (!ls.lane.metered && !hasQuotaLimit(ls.lane) && loadedMeta.resumable && laneStreams.length >= CRAWL_MIN_STREAMS) {
          const matureSpeeds = laneStreams
            .filter((st) => !st.paused && now - st.startedAt >= CRAWL_MIN_AGE_MS && st.ewmaSpeedBps > 0)
            .map((st) => st.ewmaSpeedBps)
          if (matureSpeeds.length >= CRAWL_MIN_STREAMS) {
            const med = medianOf(matureSpeeds)
            for (const st of laneStreams) {
              if (
                st.paused ||
                now - st.startedAt < CRAWL_MIN_AGE_MS ||
                (st.chunk.crawlRefreshes ?? 0) >= MAX_CRAWL_REFRESHES
              ) {
                st.lowSince = 0
                continue
              }
              if (st.ewmaSpeedBps < med * CRAWL_RATIO) {
                if (st.lowSince === 0) st.lowSince = now
                else if (now - st.lowSince >= CRAWL_HOLD_MS) {
                  st.chunk.crawlRefreshes = (st.chunk.crawlRefreshes ?? 0) + 1
                  st.lowSince = 0
                  st.controller.abort(new Error(CRAWL_REFRESH_ERR))
                }
              } else {
                st.lowSince = 0
              }
            }
          }
        }
      }

      tick(true)
    }

    const monitorTimer = setInterval(runMonitorTick, 1_000)

    // Initial UI patch
    tick(true)

    const ensureLaneProbed = (ls: LaneRuntimeState): Promise<boolean> => {
      if (ls.probed) return Promise.resolve(ls.taskStatus !== 'banned-for-task')
      const existing = laneProbeInFlight.get(ls.lane.id)
      if (existing) return existing

      // Snapshot every routing field so a live reconcile() during probe discards stale results.
      const snapDns = (): string =>
        (
          (ls.lane.interfaceName && getAdapterDnsServers(ls.lane.interfaceName)) ||
          getAdapterDnsServers(ls.lane.id) ||
          []
        ).join(',')
      const snap = {
        id: ls.lane.id,
        kind: ls.lane.kind,
        interfaceName: ls.lane.interfaceName,
        interfaceIndex: ls.lane.interfaceIndex,
        localAddress: ls.lane.localAddress,
        ipv6Address: ls.lane.ipv6Address,
        proxyUrl: ls.lane.proxyUrl,
        family: ls.lane.family,
        dnsServers: snapDns(),
        bindingMode: this.host.settings().networkBindingMode
      }
      const isSnapCurrent = (): boolean =>
        ls.present &&
        ls.lane.id === snap.id &&
        ls.lane.kind === snap.kind &&
        ls.lane.interfaceName === snap.interfaceName &&
        ls.lane.interfaceIndex === snap.interfaceIndex &&
        ls.lane.localAddress === snap.localAddress &&
        ls.lane.ipv6Address === snap.ipv6Address &&
        ls.lane.proxyUrl === snap.proxyUrl &&
        ls.lane.family === snap.family &&
        snapDns() === snap.dnsServers &&
        this.host.settings().networkBindingMode === snap.bindingMode

      const p = (async (): Promise<boolean> => {
        ls.health = 'probing'
        const candidates =
          state.finalUrl && state.finalUrl !== task.url
            ? [state.finalUrl, task.url]
            : [state.finalUrl || task.url]

        for (let i = 0; i < candidates.length; i++) {
          if (taskAbort.signal.aborted || !isSnapCurrent()) return false
          const candidateUrl = candidates[i]
          try {
            const probed = await this.probe(
              candidateUrl,
              sanitizeRedirectHeaders(task.url, candidateUrl, task.headers || {}),
              this.host.settings().userAgent,
              ls.lane,
              { skipEtagPerRange: true, signal: taskAbort.signal }
            )
            if (taskAbort.signal.aborted || !isSnapCurrent()) return false
            // Validate remote file matches the task's accepted version.
            if (state.size > 0 && probed.size > 0 && probed.size !== state.size) {
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              ls.lastError = `Size mismatch (${probed.size} vs ${state.size})`
              ls.probed = true
              return false
            }
            if (!expectedHtml && isHtmlMime(probed.contentType)) {
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              ls.lastError = 'Returned HTML instead of file data'
              ls.probed = true
              return false
            }
            if (
              state.headSha256 &&
              probed.headSha256 &&
              state.headSha256 !== probed.headSha256
            ) {
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              ls.lastError = 'First 4 KiB hash mismatch'
              ls.probed = true
              return false
            }
            if (state.resumable && !probed.resumable) {
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              ls.lastError = 'Lane does not support byte ranges'
              ls.probed = true
              return false
            }
            // Reject any conflicting validator (strong OR weak ETag or Last-Modified):
            // sampling a few 4 KiB windows cannot prove equality of unsampled prefix bytes.
            const probedVersion: FileVersion = {
              etag: probed.etag ?? null,
              etagWeak: probed.etagWeak,
              lastModified: probed.lastModified ?? null,
              totalBytes: probed.size
            }
            const probeVerCheck = compareFileVersion(acceptedVersions, probedVersion)
            if (probeVerCheck.kind === 'validators') {
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              ls.lastError = `File version differs on this lane (${probeVerCheck.detail})`
              ls.probed = true
              return false
            }
            ls.resolvedUrl = probed.finalUrl
            ls.health = 'healthy'
            ls.taskStatus = 'eligible'
            ls.lastError = undefined
            ls.probed = true
            return true
          } catch (err) {
            if (taskAbort.signal.aborted || !isSnapCurrent()) return false
            if (err instanceof LaneScopedError && err.reason === 'vpn-blocked') {
              ls.vpnBlocked = true
              ls.health = 'offline'
              ls.lastError = err.message
              ls.probed = false
              return false
            }
            const msg = describeFetchError(err)
            if (msg.startsWith(PROXY_AUTH_PREFIX)) {
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              ls.lastError = 'HTTP 407 Proxy Authentication Required'
              ls.probed = true
              return false
            }
            if (/^HTTP (429|503)\b/.test(msg)) {
              // Rate-limited preflight is transient: cool down this lane/origin without burning probeFailures.
              const retryAfterMs = (err as { retryAfterMs?: number })?.retryAfterMs
              ls.retries++
              ls.busyRetries++
              ls.hadRateLimit = true
              autoConcurrency.recordPressure(
                ls.lane.id,
                ls.lane.metered || hasQuotaLimit(ls.lane),
                autoCfg,
                'refusal'
              )
              const waitMs =
                retryAfterMs ?? Math.min(MAX_RETRY_AFTER_MS, 5_000 * Math.max(1, ls.busyRetries))
              ls.health = 'cooldown'
              ls.lastError = `HTTP ${msg.slice(5, 8)} (cooldown ${Math.ceil(waitMs / 1000)}s)`
              ls.cooldownByOrigin.set(originOf(candidateUrl), Date.now() + waitMs)
              ls.probed = false
              return false
            }
            if (/^HTTP (401|403|404|410)\b/.test(msg) && i + 1 < candidates.length) {
              // Smart redirect fallback: retry original URL once on this lane.
              continue
            }
            if (/^HTTP (401|403|404|410)\b/.test(msg)) {
              const statusNum = Number(msg.slice(5, 8))
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              ls.lastError = msg
              ls.lastErrorStatus = Number.isFinite(statusNum) ? statusNum : undefined
              ls.probed = true
              return false
            }
            ls.health = 'degraded'
            ls.lastError = msg
            ls.probeFailures++
            if (ls.probeFailures >= MAX_RETRIES) {
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              ls.probed = true
            } else {
              ls.probed = false
            }
            return false
          }
        }
        ls.taskStatus = 'banned-for-task'
        ls.health = 'offline'
        ls.probed = true
        return false
      })().finally(() => laneProbeInFlight.delete(ls.lane.id))

      laneProbeInFlight.set(ls.lane.id, p)
      return p
    }

    const pickEligibleLane = (
      preferredLaneId: string | undefined,
      now: number
    ): { ls: LaneRuntimeState | null; waitMs: number; fatalReason?: string } => {
      const present = [...laneStates.values()].filter((ls) => ls.present)
      if (present.length === 0) {
        if (allOfflineSince === 0) allOfflineSince = now
        if (now - allOfflineSince < ALL_OFFLINE_GRACE_MS) {
          return { ls: null, waitMs: 1_000 }
        }
        return { ls: null, waitMs: 0, fatalReason: 'No usable network adapter remained connected.' }
      }

      const nonBanned = present.filter((ls) => ls.taskStatus !== 'banned-for-task')
      if (nonBanned.length === 0) {
        allOfflineSince = 0
        return { ls: null, waitMs: 0 }
      }

      const requiredBudget = state.resumable ? 1 : Math.max(1, state.size)
      const hasBudget = (ls: LaneRuntimeState): boolean =>
        laneEffectiveRemaining(ls.lane) >= requiredBudget

      const withBudget = nonBanned.filter(hasBudget)
      if (withBudget.length === 0) {
        allOfflineSince = 0
        if (!state.resumable && nonBanned.length > 0) {
          return {
            ls: null,
            waitMs: 0,
            fatalReason: 'No lane has sufficient budget for the complete non-resumable file.'
          }
        }
        return { ls: null, waitMs: 0 }
      }

      const isReady = (ls: LaneRuntimeState): boolean => {
        if (!ls.present || ls.downByProbe) return false
        const origin = originOf(ls.resolvedUrl || state.finalUrl)
        return (ls.cooldownByOrigin.get(origin) ?? 0) <= now
      }
      const hasCapacity = (ls: LaneRuntimeState): boolean => {
        const protectChunk = ls.lane.metered || hasQuotaLimit(ls.lane)
        const target = autoConcurrency.targetForLane(ls.lane.id, protectChunk, autoCfg, now)
        return (activeWorkersByLane.get(ls.lane.id) ?? 0) < target
      }

      const preferred = preferredLaneId
        ? withBudget.find((ls) => ls.lane.id === preferredLaneId && isReady(ls) && hasCapacity(ls))
        : undefined
      // Honor net-merge phone standby even on the preferred slot: keep initial/single flows off
      // a phone hotspot when faster non-phone links have room.
      const ready = withBudget.filter((ls) => isReady(ls) && hasCapacity(ls))
      if (ready.length > 0) {
        allOfflineSince = 0
        const anyNonPhone = ready.some((ls) => !ls.lane.phone)
        if (preferred && !(preferred.lane.phone && anyNonPhone)) {
          return { ls: preferred, waitMs: 0 }
        }
        const picked = laneBalancer.pickLane(
          ready.map((ls) => ({
            id: ls.lane.id,
            activeBusy: activeWorkersByLane.get(ls.lane.id) ?? 0,
            isPhone: ls.lane.phone === true,
            ls
          }))
        )
        if (picked) return { ls: picked.ls, waitMs: 0 }
      }

      // If at least one lane is ready & active (simply at its current concurrency target),
      // wait briefly instead of treating the task as dead.
      if (withBudget.some((ls) => isReady(ls))) {
        allOfflineSince = 0
        return { ls: null, waitMs: IDLE_POLL_MS }
      }

      // If every remaining lane was sidelined by a zero-payload probe, wait for the 4s recovery probes.
      if (withBudget.some((ls) => ls.downByProbe)) {
        if (allOfflineSince === 0) allOfflineSince = now
        if (now - allOfflineSince < ALL_OFFLINE_GRACE_MS) {
          return { ls: null, waitMs: 1_000 }
        }
        return { ls: null, waitMs: 0, fatalReason: 'No network adapter has internet access.' }
      }

      // All usable lanes are in cooldown; wait for the earliest cooldown to expire.
      allOfflineSince = 0
      let earliest = Infinity
      for (const ls of withBudget) {
        const origin = originOf(ls.resolvedUrl || state.finalUrl)
        const until = ls.cooldownByOrigin.get(origin) ?? 0
        if (until > now && until < earliest) earliest = until
      }
      return { ls: null, waitMs: Number.isFinite(earliest) ? Math.max(50, earliest - now) : 0 }
    }

    const runWorker = async (workerIndex: number): Promise<void> => {
      let consecutiveFailures = 0

      while (!taskAbort.signal.aborted && !scheduler!.isComplete()) {
        const now = Date.now()
        const liveList = [...laneStates.values()].filter((s) => s.present)
        const preferredLaneId =
          liveList.length > 0 ? liveList[workerIndex % liveList.length].lane.id : undefined
        const { ls, waitMs, fatalReason } = pickEligibleLane(preferredLaneId, now)
        if (!ls) {
          if (waitMs > 0) {
            await sleep(Math.min(waitMs, MAX_RETRY_AFTER_MS), taskAbort.signal)
            continue
          }
          // No eligible lanes remain.
          if (scheduler!.hasPendingWork() && scheduler!.activeCount() === 0) {
            if (fatalReason) throw new Error(fatalReason)
            const firstErr = [...laneStates.values()].find((s) => s.lastError)?.lastError
            if (firstErr && /407/.test(firstErr)) {
              throw new Error(`${PROXY_AUTH_PREFIX}Proxy authentication failed (HTTP 407)`)
            }
            const anyQuotaExhausted = [...laneStates.values()].some(
              (s) => s.present && isQuotaReached(s.lane)
            )
            const allExhausted = [...laneStates.values()].every(
              (s) =>
                !s.present ||
                s.taskStatus === 'banned-for-task' ||
                laneEffectiveRemaining(s.lane) <= 0
            )
            if (anyQuotaExhausted && allExhausted) {
              throw new Error('Data quota reached on all enabled lanes before download finished.')
            }
            const anyBudgetExhausted = [...laneStates.values()].some(
              (s) =>
                s.present &&
                s.lane.metered &&
                s.lane.maxBytesPerTask > 0 &&
                byteBudget.remaining(s.lane.id, s.lane.maxBytesPerTask) <= 0
            )
            if (anyBudgetExhausted && allExhausted) {
              throw new TaskFatalError(
                'metered-reached',
                'Metered byte limit reached on all enabled lanes before download finished.'
              )
            }
            // Only report link-expired when a lane actually saw HTTP 401/403/404/410.
            // Never disguise unreachable hosts, DNS errors, or timeouts as HTTP 403.
            const expiredLane = [...laneStates.values()].find((s) =>
              isAuthOrMissingStatus(s.lastErrorStatus)
            )
            if (expiredLane?.lastErrorStatus) {
              throw new TaskFatalError(
                'link-expired',
                `${LINK_EXPIRED_PREFIX}${expiredLane.lastErrorStatus}`,
                { status: expiredLane.lastErrorStatus }
              )
            }
            if (firstErr && /quota/i.test(firstErr)) {
              throw new TaskFatalError('quota-reached', firstErr)
            }
            throw new TaskFatalError(
              'unreachable',
              firstErr ? `Could not reach the server: ${firstErr}` : 'Could not reach the server.'
            )
          }
          await sleep(IDLE_POLL_MS, taskAbort.signal)
          continue
        }

        // Independent per-lane pre-flight probe (when multi-lane, hot-plugged, or resuming)
        if (!ls.probed && (laneStates.size > 1 || presentCount() > 1 || canResume)) {
          const ok = await ensureLaneProbed(ls)
          if (!ok) {
            if (taskAbort.signal.aborted) return
            if (ls.taskStatus !== 'banned-for-task' && ls.present) {
              maybeTriggerSuspectProbe(ls, Date.now())
              await sleep(1000, taskAbort.signal)
            }
            continue
          }
        } else if (!ls.probed) {
          ls.probed = true
          ls.resolvedUrl = state.finalUrl
          ls.health = 'healthy'
        }
        if (!ls.present || ls.downByProbe) continue

        const otherLaneIdle = [...laneStates.values()].some(
          (other) =>
            other.present &&
            !other.downByProbe &&
            other.lane.id !== ls.lane.id &&
            other.taskStatus !== 'banned-for-task' &&
            (activeWorkersByLane.get(other.lane.id) ?? 0) === 0
        )
        const laneQuotaLimited = hasQuotaLimit(ls.lane)
        const protectChunk = ls.lane.metered || laneQuotaLimited
        const remainingBudget = laneEffectiveRemaining(ls.lane)

        const laneTarget = autoConcurrency.targetForLane(ls.lane.id, protectChunk, autoCfg, Date.now())
        if ((activeWorkersByLane.get(ls.lane.id) ?? 0) >= laneTarget) {
          await sleep(IDLE_POLL_MS, taskAbort.signal)
          continue
        }

        const work = scheduler!.pickWork({
          laneId: ls.lane.id,
          streamId: workerIndex,
          laneMetered: protectChunk,
          laneSpeedBps: ls.ewmaSpeedBps,
          remainingBudget,
          otherLaneIdle,
          diskBehind: diskWatch.isBehind(Date.now()),
          speedOfLane: (id) => laneStates.get(id)?.ewmaSpeedBps ?? 0,
          now: Date.now()
        })

        if (!work) {
          if (!scheduler!.hasPendingWork()) break
          await sleep(IDLE_POLL_MS, taskAbort.signal)
          continue
        }

        const chunk: DownloadChunk = work.chunk
        let wantedBytes = work.rangeEnd - work.rangeStart + 1
        // Pin the lane snapshot for all reserve/settle calls in this run so reconcile() replacing
        // ls.lane mid-run (e.g. changing quotaTargetId) can never leak a reservation on the old target.
        const runLane = ls.lane
        // Reserve per-task metered bytes AND persistent quota bytes BEFORE sending the HTTP request.
        const hasTaskLimit = runLane.metered && runLane.maxBytesPerTask > 0
        let reserved = hasTaskLimit
          ? byteBudget.reserve(runLane.id, runLane.maxBytesPerTask, wantedBytes)
          : 0
        if (hasTaskLimit && (reserved <= 0 || (!state.resumable && reserved < wantedBytes))) {
          if (reserved > 0) {
            byteBudget.settle(runLane.id, reserved, 0)
            reserved = 0
          }
          scheduler!.releaseChunk(chunk)
          if (!state.resumable && hasTaskLimit) {
            ls.health = 'degraded'
            ls.lastError = 'Metered byte limit too small for non-resumable file.'
          }
          await sleep(IDLE_POLL_MS, taskAbort.signal)
          continue
        }
        let runOffPeak = isLaneOffPeak(runLane, Date.now())
        let quotaReserved =
          laneQuota && laneQuotaLimited && !runOffPeak
            ? laneQuota.reserve(quotaViewOf(runLane), wantedBytes)
            : 0
        if (
          laneQuota &&
          laneQuotaLimited &&
          !runOffPeak &&
          (quotaReserved <= 0 || (!state.resumable && quotaReserved < wantedBytes))
        ) {
          if (quotaReserved > 0) laneQuota.settle(quotaIdOf(runLane), quotaReserved, 0)
          if (reserved > 0) byteBudget.settle(runLane.id, reserved, 0)
          scheduler!.releaseChunk(chunk)
          if (!state.resumable && quotaReserved < wantedBytes) {
            ls.health = 'degraded'
            ls.lastError = 'Data quota too small for non-resumable file.'
          }
          await sleep(IDLE_POLL_MS, taskAbort.signal)
          continue
        }
        // If another concurrent download grabbed part of the shared budget/quota between pickWork()
        // and reserve(), shrink this resumable chunk cleanly so Range only fetches allowed bytes,
        // and refund any excess reservation on the other limiter immediately.
        if (state.resumable) {
          let allowed = wantedBytes
          if (hasTaskLimit && reserved > 0) allowed = Math.min(allowed, reserved)
          if (laneQuota && laneQuotaLimited && quotaReserved > 0) allowed = Math.min(allowed, quotaReserved)
          if (allowed < wantedBytes) {
            scheduler!.trimActiveChunk(chunk, allowed)
            if (hasTaskLimit && reserved > allowed) {
              byteBudget.settle(runLane.id, reserved - allowed, 0)
              reserved = allowed
            }
            if (laneQuota && laneQuotaLimited && !runOffPeak && quotaReserved > allowed) {
              laneQuota.settle(quotaIdOf(runLane), quotaReserved - allowed, 0)
              quotaReserved = allowed
            }
            wantedBytes = allowed
          }
        }

        // Snapshot requested range (ABDM `part.copy()` pattern) so dynamic work-stealing
        // shrinking `chunk.end` never breaks header validation!
        const initialStart = work.rangeStart
        const origin = originOf(ls.resolvedUrl || state.finalUrl)

        activeWorkersByLane.set(ls.lane.id, (activeWorkersByLane.get(ls.lane.id) ?? 0) + 1)
        ls.taskStatus = 'active'

        let committedThisRun = 0
        let deliveredThisRun = 0
        let quotaSettledWire = 0
        let shortEofs = 0

        const runController = new AbortController()
        const relayRun = (): void => runController.abort()
        taskAbort.signal.addEventListener('abort', relayRun, { once: true })

        let markExited!: () => void
        const exited = new Promise<void>((resolve) => {
          markExited = resolve
        })
        const streamState: StreamRuntimeState = {
          streamId: workerIndex,
          laneId: ls.lane.id,
          chunk,
          kind: work.stolen ? 'split' : 'primary',
          controller: runController,
          startedAt: Date.now(),
          bytesDelivered: 0,
          lastByteAt: Date.now(),
          paused: false,
          lowSince: 0,
          samples: [],
          ewmaSpeedBps: 0,
          exited,
          markExited
        }
        activeStreamMap.set(workerIndex, streamState)

        let stallTimer: NodeJS.Timeout | null = null
        let watchdogPaused = false
        const clearStall = (): void => {
          if (stallTimer) {
            clearTimeout(stallTimer)
            stallTimer = null
          }
        }
        const armStall = (): void => {
          clearStall()
          if (watchdogPaused || runController.signal.aborted) return
          stallTimer = setTimeout(() => {
            runController.abort(new Error('Connection stalled: no data received'))
          }, STALL_TIMEOUT_MS)
        }
        const pauseWatchdog = (): void => {
          watchdogPaused = true
          streamState.paused = true
          clearStall()
        }
        const resumeWatchdog = (): void => {
          watchdogPaused = false
          streamState.paused = false
          armStall()
        }

        try {
          let pendingChunks: Buffer[] = []
          let pendingBytes = 0
          let lastFlushAt = Date.now()

          const flushWrites = async (): Promise<void> => {
            if (pendingBytes === 0) return
            const batch =
              pendingChunks.length === 1
                ? pendingChunks[0]
                : Buffer.concat(pendingChunks, pendingBytes)
            pendingChunks = []
            pendingBytes = 0
            lastFlushAt = Date.now()

            const writePos = chunk.start + chunk.downloaded
            const maxAllowed = Math.max(0, chunk.end - writePos + 1)
            const toWrite = batch.length <= maxAllowed ? batch : batch.subarray(0, maxAllowed)
            if (toWrite.length === 0) {
              scheduler!.setPending(chunk, 0)
              return
            }

            scheduler!.setWriteWaiting(chunk, true)
            pauseWatchdog()
            try {
              await writeAll(openFile, toWrite, writePos)
              diskWatch.landed(Date.now())
              const gained = scheduler!.commitBytes(chunk, runLane.id, toWrite.length)
              committedThisRun += gained
              ls.bytesTotal += gained
              if (state.resumable && gained > 0) consecutiveFailures = 0
              const flushNow = Date.now()
              // Split off-peak vs billed accounting immediately on 02:00 / 07:00 transitions,
              // releasing any peak reservation on peak->off-peak and reserving remaining bytes on off-peak->peak.
              if (laneQuota && runLane.quotaOffPeakEnabled) {
                const curOffPeak = isLaneOffPeak(runLane, flushNow)
                if (curOffPeak !== runOffPeak) {
                  const delta = Math.max(0, deliveredThisRun - quotaSettledWire)
                  laneQuota.settle(
                    quotaIdOf(runLane),
                    quotaReserved,
                    delta,
                    flushNow,
                    runLane.quotaResetDay ?? 1,
                    runOffPeak
                  )
                  quotaSettledWire += delta
                  quotaReserved = 0
                  runOffPeak = curOffPeak
                  if (!runOffPeak && laneQuotaLimited) {
                    const remNeeded = Math.max(0, wantedBytes - deliveredThisRun)
                    if (remNeeded > 0) {
                      quotaReserved = laneQuota.reserve(quotaViewOf(runLane), remNeeded, flushNow)
                    }
                  }
                }
              }
              recordLaneSample(ls, gained, flushNow)
              tick()
            } finally {
              scheduler!.setWriteWaiting(chunk, false)
              resumeWatchdog()
            }
          }

          while (chunk.start + chunk.downloaded <= chunk.end) {
            if (taskAbort.signal.aborted) break
            const currentTarget = ls.resolvedUrl || state.finalUrl
            const currentOrigin = originOf(currentTarget)
            const ranged = state.resumable
            const reqStart = chunk.start + chunk.downloaded
            const reqEnd = chunk.end
            const reqHeaders: Record<string, string> = sanitizeRedirectHeaders(
              task.url,
              currentTarget,
              baseReqHeaders
            )
            if (ranged) {
              reqHeaders.Range = `bytes=${reqStart}-${reqEnd}`
              if (reqStart > 0 && acceptedVersions.length === 1) {
                const ifRange = buildIfRangeHeader(acceptedVersions[0])
                if (ifRange) reqHeaders['If-Range'] = ifRange
              }
            }

            armStall()
            const { res, finalUrl: hopUrl } = await fetchWithSafeRedirects(
              currentTarget,
              reqHeaders,
              runController.signal,
              this.sendForLane(ls.lane),
              this.beforeHopForLane(ls.lane)
            )
            clearStall()

            if (hopUrl && hopUrl !== ls.resolvedUrl) {
              ls.resolvedUrl = hopUrl
            }

            if (res.status === 416) {
              await res.body?.cancel().catch(() => undefined)
              throw new LaneScopedError('range-changed', 'HTTP 416 Range Not Satisfiable', {
                status: 416
              })
            }

            if (res.status === 429 || res.status === 503) {
              const waitMs =
                parseRetryAfterMs(res.headers.get('retry-after')) ??
                Math.min(MAX_RETRY_AFTER_MS, 5_000 * Math.max(1, ls.busyRetries + 1))
              await res.body?.cancel().catch(() => undefined)
              ls.retries++
              ls.busyRetries++
              ls.hadRateLimit = true
              autoConcurrency.recordPressure(
                ls.lane.id,
                ls.lane.metered || hasQuotaLimit(ls.lane),
                autoCfg,
                'refusal'
              )
              ls.health = 'cooldown'
              ls.lastError = `HTTP ${res.status} (cooldown ${Math.ceil(waitMs / 1000)}s)`
              ls.lastErrorStatus = res.status
              if (ls.busyRetries > MAX_RETRIES * 2) {
                ls.taskStatus = 'banned-for-task'
                ls.health = 'offline'
                ls.lastError = `HTTP ${res.status}: rate limit persisted`
                if (nonBannedPresentCount() === 0) {
                  throw new Error(`HTTP ${res.status}: rate limit persisted`)
                }
                break
              }
              ls.cooldownByOrigin.set(currentOrigin, Date.now() + waitMs)
              break
            }

            if (EXPIRED_STATUSES.includes(res.status)) {
              await res.body?.cancel().catch(() => undefined)
              if (res.status === 403) {
                autoConcurrency.recordPressure(
                ls.lane.id,
                ls.lane.metered || hasQuotaLimit(ls.lane),
                autoCfg,
                'refusal'
              )
              }
              throw new LaneScopedError('auth-or-missing', `HTTP ${res.status}`, {
                status: res.status
              })
            }

            if (!res.ok) {
              await res.body?.cancel().catch(() => undefined)
              ls.retries++
              ls.lastError = `HTTP ${res.status} ${res.statusText}`
              ls.lastErrorStatus = res.status
              if (res.status >= 500 && ls.retries <= MAX_RETRIES) {
                await sleep(Math.min(5_000, 350 * Math.pow(2, ls.retries)), taskAbort.signal)
                continue
              }
              throw new LaneScopedError('network', `HTTP ${res.status} ${res.statusText}`, {
                status: res.status
              })
            }

            if (!expectedHtml && isHtmlMime(res.headers.get('content-type'))) {
              await res.body?.cancel().catch(() => undefined)
              throw new LaneScopedError(
                'html-response',
                'Server returned HTML instead of file data'
              )
            }

            // Validate remote version (ETag / Last-Modified / size)
            const parsedCR = parseContentRange(res.headers.get('content-range'))
            const rawRespEtag = res.headers.get('etag')
            const seenVersion: FileVersion = {
              etag: rawRespEtag ? normalizeEtag(rawRespEtag) : null,
              etagWeak: isWeakEtag(rawRespEtag),
              lastModified: res.headers.get('last-modified'),
              totalBytes:
                parsedCR?.total ??
                (res.status === 200 ? (parseContentLength(res.headers.get('content-length')) ?? 0) : 0)
            }
            const verCheck = compareFileVersion(acceptedVersions, seenVersion)
            if (verCheck.kind === 'size') {
              await res.body?.cancel().catch(() => undefined)
              throw new LaneScopedError(
                'size-mismatch',
                `Size mismatch (${seenVersion.totalBytes} vs ${state.size})`
              )
            }
            if (verCheck.kind === 'validators') {
              // Fail closed on any conflicting validator (strong OR weak ETag or Last-Modified):
              // sampling a few 4 KiB windows cannot prove unsampled already-downloaded bytes match.
              await res.body?.cancel().catch(() => undefined)
              throw new LaneScopedError(
                'version-mismatch',
                `File version differs on this lane (${verCheck.detail})`
              )
            }

            if (ranged) {
              const rawEncoding = (res.headers.get('content-encoding') || '').trim().toLowerCase()
              if (rawEncoding && rawEncoding !== 'identity') {
                await res.body?.cancel().catch(() => undefined)
                throw new LaneScopedError(
                  'range-invalid',
                  `Server returned compressed (${rawEncoding}) response for byte range`
                )
              }
              const validation = validatePartialResponse({
                status: res.status,
                contentRange: res.headers.get('content-range'),
                contentLength: res.headers.get('content-length'),
                expectedStart: reqStart,
                expectedEnd: reqEnd,
                expectedTotal: state.size
              })
              if (!validation.ok) {
                await res.body?.cancel().catch(() => undefined)
                // Some servers honor the small `0-4095` probe with 206, then answer 200 to larger
                // chunk requests (including full-file `bytes=0-<size-1>`). Trigger a clean single-chunk
                // restart whenever a ranged request gets 200 instead of failing permanently.
                if (res.status === 200) {
                  throw new LaneScopedError('range-unsupported', 'Server returned full body instead of byte range', {
                    status: 200
                  })
                }
                throw new LaneScopedError('range-invalid', validation.error || 'Invalid byte range response')
              }
            }

            if (!res.body) throw new Error('Empty response body')
            ls.health = 'healthy'
            ls.busyRetries = 0
            ls.lastError = undefined

            const reader = res.body.getReader()
            let readBytesThisResp = 0
            let cutBySteal = false
            try {
              while (true) {
                if (taskAbort.signal.aborted || runController.signal.aborted) {
                  await reader.cancel().catch(() => undefined)
                  break
                }
                armStall()
                const { done, value } = await reader.read()
                clearStall()
                if (done) break
                if (!value?.byteLength) continue

                const currentChunkEnd = chunk.end
                const remainCurrent = currentChunkEnd - (chunk.start + chunk.downloaded + pendingBytes) + 1
                if (remainCurrent <= 0) {
                  await reader.cancel().catch(() => undefined)
                  if (currentChunkEnd < reqEnd) {
                    cutBySteal = true
                    break
                  }
                  throw new LaneScopedError('range-invalid', 'Server sent more data than requested range')
                }

                const take = Math.min(value.byteLength, remainCurrent)
                // Hard wire cap for per-task metered byte budget AND persistent quota reservations.
                // Throw recoverable 'metered-blocked' / 'quota-blocked' (never permanent ban).
                if (reserved > 0 && deliveredThisRun + take > reserved) {
                  await reader.cancel().catch(() => undefined)
                  throw new LaneScopedError('metered-blocked', 'Metered byte limit reached on this lane.')
                }
                const chunkNow = Date.now()
                const curOffPeakNow = isLaneOffPeak(runLane, chunkNow)
                // Handle off-peak <-> peak transitions immediately before buffering more bytes
                // so a 07:00 transition can never overshoot quota by up to WRITE_COALESCE_BYTES.
                if (laneQuota && runLane.quotaOffPeakEnabled && curOffPeakNow !== runOffPeak) {
                  await flushWrites()
                  if (curOffPeakNow !== runOffPeak) {
                    const delta = Math.max(0, deliveredThisRun - quotaSettledWire)
                    laneQuota.settle(
                      quotaIdOf(runLane),
                      quotaReserved,
                      delta,
                      chunkNow,
                      runLane.quotaResetDay ?? 1,
                      runOffPeak
                    )
                    quotaSettledWire += delta
                    quotaReserved = 0
                    runOffPeak = curOffPeakNow
                    if (!runOffPeak && laneQuotaLimited) {
                      const remNeeded = Math.max(0, wantedBytes - deliveredThisRun)
                      if (remNeeded > 0) {
                        quotaReserved = laneQuota.reserve(quotaViewOf(runLane), remNeeded, chunkNow)
                      }
                    }
                  }
                }
                if (laneQuota && quotaReserved > 0 && !curOffPeakNow && deliveredThisRun - quotaSettledWire + take > quotaReserved) {
                  await reader.cancel().catch(() => undefined)
                  throw new LaneScopedError('quota-blocked', 'Data quota reached on this lane.')
                }
                if (
                  laneQuota &&
                  laneQuotaLimited &&
                  quotaReserved === 0 &&
                  !curOffPeakNow &&
                  laneQuota.isReached(quotaViewOf(runLane), chunkNow)
                ) {
                  await reader.cancel().catch(() => undefined)
                  throw new LaneScopedError('quota-blocked', 'Data quota reached on this lane.')
                }
                const buf = Buffer.from(value.buffer, value.byteOffset, take)
                pendingChunks.push(buf)
                pendingBytes += take
                deliveredThisRun += take
                readBytesThisResp += take
                recordStreamSample(streamState, take, Date.now())
                scheduler!.setPending(chunk, pendingBytes)

                // Exact work-steal boundary: stop immediately instead of waiting for another packet.
                const hitStolenBoundary =
                  chunk.end < reqEnd && chunk.start + chunk.downloaded + pendingBytes >= chunk.end + 1
                if (
                  pendingBytes >= WRITE_COALESCE_BYTES ||
                  Date.now() - lastFlushAt >= WRITE_COALESCE_MS ||
                  hitStolenBoundary
                ) {
                  await flushWrites()
                }
                if (hitStolenBoundary) {
                  await reader.cancel().catch(() => undefined)
                  cutBySteal = true
                  break
                }

                // Per-lane rate limiter (respects live user cap AND active phone cool-down cap) + global throttle
                const curSettings = this.host.settings()
                const effectiveLaneCap = laneBalancer.effectiveCapBps(
                  ls.lane.id,
                  curSettings.phoneCooling === true,
                  curSettings.phoneCoolMbps || 20,
                  ls.lane.maxSpeedBps
                )
                await rateLimiter.consume(
                  ls.lane.id,
                  effectiveLaneCap,
                  take,
                  runController.signal,
                  { onPause: pauseWatchdog, onResume: resumeWatchdog }
                )
                pauseWatchdog()
                try {
                  await this.host.throttle.consume(take, runController.signal)
                } finally {
                  resumeWatchdog()
                }

                if (take < value.byteLength) {
                  await reader.cancel().catch(() => undefined)
                  if (chunk.end < reqEnd) {
                    cutBySteal = true
                    break
                  }
                  throw new LaneScopedError('range-invalid', 'Server sent more data than requested range')
                }
              }
            } finally {
              // Surface disk flush errors (e.g. ENOSPC) ahead of network errors so they are never retried as network blips.
              try {
                await flushWrites()
              } finally {
                await reader.cancel().catch(() => undefined)
                try {
                  reader.releaseLock()
                } catch {
                  /* ignore */
                }
              }
            }

            if (taskAbort.signal.aborted || cutBySteal) break

            if (chunk.start + chunk.downloaded <= chunk.end) {
              // Non-resumable responses always restart from byte 0; never append byte 0 at a non-zero offset.
              if (!state.resumable) {
                shortEofs++
                if (shortEofs > MAX_RETRIES) {
                  throw new Error('Server closed non-resumable download before completion')
                }
                // Settle the dropped attempt's wire bytes against BOTH ByteBudget and LaneQuotaLedger
                // before re-reserving a fresh full-file budget so prior attempts are never dropped.
                // Settle both ledgers and zero per-attempt counters BEFORE re-reserving or throwing,
                // so finally() can never double-charge attempt #1 when a non-resumable retry aborts.
                if (hasTaskLimit) {
                  byteBudget.settle(runLane.id, reserved, Math.min(reserved, deliveredThisRun))
                  reserved = 0
                }
                // Always settle attempt-1 wire bytes (even on unlimited lanes) before resetting counters.
                if (laneQuota && (quotaReserved > 0 || deliveredThisRun > quotaSettledWire)) {
                  const retryNow = Date.now()
                  const retryDelta = Math.max(0, deliveredThisRun - quotaSettledWire)
                  laneQuota.settle(
                    quotaIdOf(runLane),
                    quotaReserved,
                    retryDelta,
                    retryNow,
                    runLane.quotaResetDay ?? 1,
                    runOffPeak
                  )
                  quotaReserved = 0
                  quotaSettledWire = 0
                }
                chunk.downloaded = 0
                chunk.bytesByLane = {}
                committedThisRun = 0
                deliveredThisRun = 0
                if (hasTaskLimit) {
                  reserved = byteBudget.reserve(runLane.id, runLane.maxBytesPerTask, wantedBytes)
                  if (reserved < wantedBytes) {
                    if (reserved > 0) {
                      byteBudget.settle(runLane.id, reserved, 0)
                      reserved = 0
                    }
                    throw new LaneScopedError('metered-blocked', 'Metered byte limit too small for non-resumable retry.')
                  }
                }
                if (laneQuota && laneQuotaLimited) {
                  const retryNow = Date.now()
                  runOffPeak = isLaneOffPeak(runLane, retryNow)
                  quotaReserved = !runOffPeak ? laneQuota.reserve(quotaViewOf(runLane), wantedBytes, retryNow) : 0
                  if (!runOffPeak && quotaReserved < wantedBytes) {
                    if (quotaReserved > 0) {
                      laneQuota.settle(quotaIdOf(runLane), quotaReserved, 0)
                      quotaReserved = 0
                    }
                    if (reserved > 0) {
                      byteBudget.settle(runLane.id, reserved, 0)
                      reserved = 0
                    }
                    throw new LaneScopedError('quota-blocked', 'Data quota too small for non-resumable retry.')
                  }
                }
                await sleep(Math.min(2000, 300 * shortEofs), taskAbort.signal)
                continue
              }
              // Premature EOF before chunk finished: guard against infinite 1-byte EOF loops.
              shortEofs++
              if (shortEofs > MAX_SHORT_EOFS) {
                throw new Error(
                  `Server repeatedly closed stream early after ${shortEofs} attempts`
                )
              }
              if (readBytesThisResp === 0) {
                throw new Error(`Short response body (${chunk.start + chunk.downloaded - initialStart} bytes received)`)
              }
              await sleep(Math.min(2000, 150 * shortEofs), taskAbort.signal)
              continue
            }
            break
          }
        } catch (err) {
          if (taskAbort.signal.aborted) break
          const abortReasonMsg = (runController.signal.reason as Error | undefined)?.message || ''
          const rawMsg =
            runController.signal.aborted && abortReasonMsg
              ? abortReasonMsg
              : (err as Error).message || 'network error'
          const message =
            rawMsg === 'fetch failed' || rawMsg === 'This operation was aborted'
              ? describeFetchError(err)
              : rawMsg
          if (
            message === WAKE_REFRESH_ERR ||
            abortReasonMsg === WAKE_REFRESH_ERR ||
            message === HOTPLUG_REFRESH_ERR ||
            abortReasonMsg === HOTPLUG_REFRESH_ERR ||
            message === LINK_DOWN_REFRESH_ERR ||
            abortReasonMsg === LINK_DOWN_REFRESH_ERR
          ) {
            continue
          }
          if (
            message === SILENT_REFRESH_ERR ||
            message === CRAWL_REFRESH_ERR ||
            abortReasonMsg === SILENT_REFRESH_ERR ||
            abortReasonMsg === CRAWL_REFRESH_ERR
          ) {
            ls.retries++
            continue
          }
          if (err instanceof LaneScopedError) {
            ls.lastError = err.message
            ls.lastErrorStatus = err.status
            // Temporary quota/metered boundaries and VPN redirect blocks are recoverable and
            // must NEVER permanently mark a lane 'banned-for-task'.
            if (err.reason === 'quota-blocked' || err.reason === 'metered-blocked') {
              ls.health = 'degraded'
              continue
            }
            if (err.reason === 'vpn-blocked') {
              ls.vpnBlocked = true
              ls.health = 'offline'
              const hasOtherNonVpn = [...laneStates.values()].some(
                (other) =>
                  other.lane.id !== ls.lane.id &&
                  other.present &&
                  !other.vpnBlocked &&
                  other.taskStatus !== 'banned-for-task'
              )
              if (hasOtherNonVpn) continue
              throw new TaskFatalError('offline', err.message)
            }
            const hasOtherUsableLane = [...laneStates.values()].some(
              (other) =>
                other.lane.id !== ls.lane.id &&
                other.present &&
                other.taskStatus !== 'banned-for-task'
            )
            // Always ban only the offending lane when at least one other usable lane exists.
            // Never let a single mirror with a different ETag, 416, 404, 410, bad size, or
            // HTML response wipe a healthy download running on other lanes!
            if (hasOtherUsableLane) {
              ls.taskStatus = 'banned-for-task'
              ls.health = 'offline'
              continue
            }
            if (err.reason === 'auth-or-missing' && err.status) {
              throw new TaskFatalError('link-expired', `${LINK_EXPIRED_PREFIX}${err.status}`, {
                status: err.status
              })
            }
            if (err.reason === 'range-unsupported') {
              throw new TaskFatalError('range-unsupported', 'RANGE_UNSUPPORTED')
            }
            if (
              err.reason === 'range-changed' ||
              err.reason === 'size-mismatch' ||
              err.reason === 'version-mismatch'
            ) {
              throw new TaskFatalError('range-changed', 'RANGE_CHANGED')
            }
            if (err.reason === 'range-invalid' || err.reason === 'html-response') {
              throw new TaskFatalError('range-invalid', `${RANGE_INVALID_PREFIX}${err.message}`)
            }
            if (err.reason === 'proxy-auth') {
              throw new TaskFatalError('proxy-auth', `${PROXY_AUTH_PREFIX}${err.message}`)
            }
            throw err
          }
          if (isProxyAuthError(err)) {
            ls.taskStatus = 'banned-for-task'
            ls.health = 'offline'
            ls.lastError = 'HTTP 407 Proxy Authentication Required'
            ls.lastErrorStatus = 407
            if (nonBannedPresentCount() === 0) {
              throw new Error(`${PROXY_AUTH_PREFIX}Proxy authentication failed (HTTP 407)`)
            }
          } else {
            const errCode = (err as NodeJS.ErrnoException)?.code || ''
            if (
              err instanceof TaskFatalError ||
              errCode === 'ENOSPC' ||
              errCode === 'EROFS' ||
              errCode === 'EIO' ||
              /^Short write at offset/.test(message) ||
              message === 'RANGE_CHANGED' ||
              message === 'RANGE_UNSUPPORTED' ||
              message.startsWith(LINK_EXPIRED_PREFIX) ||
              message.startsWith(PROXY_AUTH_PREFIX) ||
              message.startsWith(RANGE_INVALID_PREFIX)
            ) {
              throw err
            }
            // Mark the lane offline immediately from the real download failure (zero background pings).
            if (SUSPECT_TRIGGER_PATTERN.test(message)) {
              if (this.host.probeInternet) maybeTriggerSuspectProbe(ls, Date.now())
              else if (ls.taskStatus !== 'banned-for-task') {
                ls.health = 'offline'
                ls.lastError = message
                tick(true)
              }
            }
            ls.retries++
            ls.lastError = message
            consecutiveFailures++
            if (consecutiveFailures > MAX_RETRIES) {
              if (presentCount() > 1) {
                ls.health = 'offline'
                ls.cooldownByOrigin.set(origin, Date.now() + 10_000)
                consecutiveFailures = 0
                tick(true)
              } else {
                throw new Error(`Connection ${workerIndex + 1} failed: ${message}`)
              }
            } else {
              await sleep(Math.min(5_000, 350 * Math.pow(2, consecutiveFailures)), taskAbort.signal)
            }
          }
        } finally {
          clearStall()
          taskAbort.signal.removeEventListener('abort', relayRun)
          activeStreamMap.delete(workerIndex)
          // Charge per-task metered budget AND persistent quota/usage ledger against actual wire bytes received.
          const billedBytes = Math.max(committedThisRun, deliveredThisRun)
          if (reserved > 0) {
            byteBudget.settle(runLane.id, reserved, Math.min(reserved, billedBytes))
          }
          if (laneQuota) {
            const remWire = Math.max(0, billedBytes - quotaSettledWire)
            const finalCharge =
              quotaReserved > 0 && !runOffPeak ? Math.min(quotaReserved, remWire) : remWire
            laneQuota.settle(
              quotaIdOf(runLane),
              quotaReserved,
              finalCharge,
              Date.now(),
              runLane.quotaResetDay ?? 1,
              runOffPeak
            )
          }
          const nextCount = Math.max(0, (activeWorkersByLane.get(ls.lane.id) ?? 1) - 1)
          activeWorkersByLane.set(ls.lane.id, nextCount)
          if (ls.taskStatus !== 'banned-for-task') {
            ls.taskStatus = scheduler!.isComplete()
              ? 'completed'
              : nextCount > 0
                ? 'active'
                : 'eligible'
          }
          if (!state.resumable && chunk.downloaded < chunk.end - chunk.start + 1) {
            chunk.downloaded = 0
            chunk.bytesByLane = {}
          }
          const abortReason = (runController.signal.reason as Error | undefined)?.message || ''
          scheduler!.releaseChunk(chunk, {
            deliveredNothing:
              deliveredThisRun === 0 &&
              abortReason !== WAKE_REFRESH_ERR &&
              abortReason !== HOTPLUG_REFRESH_ERR &&
              abortReason !== LINK_DOWN_REFRESH_ERR,
            laneId: ls.lane.id
          })
          streamState.markExited()
          tick()
        }
      }
    }

    let firstError: unknown = null
    const spawnWorker = (): void => {
      if (finalizing || taskAbort.signal.aborted || activeWorkerPromises.size >= 32) return
      const id = nextWorkerId++
      const p = runWorker(id)
        .catch((err) => {
          if (firstError === null) firstError = err
          taskAbort.abort()
        })
        .finally(() => {
          activeWorkerPromises.delete(p)
        })
      activeWorkerPromises.add(p)
    }

    activeEntry.reconcile = (
      nextLanes: NetworkLane[],
      opts?: {
        multiNetworkEnabled?: boolean
        vpnBlockedBypass?: boolean
        defaultQuotaLane?: NetworkLane
      }
    ): void => {
      if (finalizing || taskAbort.signal.aborted || scheduler!.isComplete()) return
      // Keep default single-lane downloads untouched when multi-network stays disabled.
      if (
        opts?.multiNetworkEnabled !== false &&
        nextLanes.length === 0 &&
        laneStates.size === 1 &&
        laneStates.has('default')
      ) {
        return
      }
      // Fall back to the OS default/VPN tunnel lane ONLY when Multi-Network was turned off
      // or VPN actively blocked direct bypass. If the user manually disabled every lane with
      // no VPN block, keep effectiveNext empty so traffic cannot leak onto a metered link.
      const fallbackLane = opts?.defaultQuotaLane ?? initialFallbackLane ?? makeDefaultLane()
      const effectiveNext =
        opts?.multiNetworkEnabled === false || (nextLanes.length === 0 && opts?.vpnBlockedBypass === true)
          ? [fallbackLane]
          : nextLanes
      const nextById = new Map(effectiveNext.map((l) => [l.id, l]))
      const existingHistoryLen = Math.max(
        0,
        ...Object.values(speedHistoryByLane).map((arr) => arr.length)
      )
      let newlyAddedIdle = 0

      for (const ls of laneStates.values()) {
        const next = nextById.get(ls.lane.id)
        if (!next) {
          if (ls.present) {
            ls.present = false
            ls.downByProbe = false
            ls.vpnBlocked = opts?.vpnBlockedBypass === true && ls.lane.kind === 'direct'
            ls.health = 'offline'
            ls.lastError = ls.vpnBlocked ? 'Blocked by VPN routing policy' : 'Adapter disconnected'
            abortLaneTraffic(ls.lane.id, HOTPLUG_REFRESH_ERR)
          }
          continue
        }
        const addressChanged =
          ls.lane.localAddress !== next.localAddress ||
          ls.lane.ipv6Address !== next.ipv6Address ||
          ls.lane.interfaceIndex !== next.interfaceIndex ||
          ls.lane.proxyUrl !== next.proxyUrl ||
          ls.lane.family !== next.family
        const reconnected = !ls.present
        const quotaCutNow =
          hasQuotaLimit(next) &&
          isQuotaReached(next) &&
          (activeWorkersByLane.get(ls.lane.id) ?? 0) > 0
        ls.lane = { ...next }
        if (quotaCutNow && !reconnected && !addressChanged) {
          abortLaneTraffic(ls.lane.id, HOTPLUG_REFRESH_ERR)
        }
        if (reconnected || addressChanged) {
          ls.present = true
          ls.downByProbe = false
          ls.vpnBlocked = false
          ls.nextProbeAt = 0
          ls.downProbeFailures = 0
          ls.probeFailures = 0
          ls.hadRateLimit = false
          ls.cooldownByOrigin.clear()
          ls.lastError = undefined
          ls.probed = false
          ls.health = 'probing'
          // A fresh IP or proxy URL deserves a clean probe even if the old IP was 403-banned.
          if (addressChanged || ls.taskStatus !== 'banned-for-task') {
            ls.taskStatus = (activeWorkersByLane.get(ls.lane.id) ?? 0) > 0 ? 'active' : 'eligible'
          }
          laneBalancer.resetLane(ls.lane.id)
          abortLaneTraffic(ls.lane.id, HOTPLUG_REFRESH_ERR)
          if ((activeWorkersByLane.get(ls.lane.id) ?? 0) === 0) newlyAddedIdle++
        }
      }

      for (const next of effectiveNext) {
        if (laneStates.has(next.id)) continue
        newlyAddedIdle++
        laneStates.set(next.id, {
          lane: { ...next },
          present: true,
          health: 'probing',
          taskStatus: 'eligible',
          probed: false,
          probeFailures: 0,
          busyRetries: 0,
          hadRateLimit: false,
          retries: 0,
          cooldownByOrigin: new Map(),
          downByProbe: false,
          suspectProbeInFlight: false,
          nextProbeAt: 0,
          downProbeFailures: 0,
          ewmaSpeedBps: 0,
          samples: [],
          bytesTotal: scheduler!.bytesByLane().get(next.id) ?? 0
        })
        speedHistoryByLane[next.id] = new Array<number>(existingHistoryLen).fill(0)
      }

      activeEntry.lanes = new Set([...laneStates.values()].filter((s) => s.present).map((s) => s.lane.id))
      if (
        laneStates.size > 1 ||
        [...laneStates.values()].some((s) => s.lane.kind === 'proxy')
      ) {
        showLaneTelemetry = true
      }

      const liveCount = presentCount()
      if (liveCount > 0) allOfflineSince = 0
      if (loadedMeta.resumable && liveCount > 0) {
        const baseDesired =
          autoOn && liveCount > 1
            ? Math.max(requestedConnections, liveCount * 4)
            : Math.max(requestedConnections, liveCount)
        const hotplugBoostCap = requestedConnections + Math.max(0, liveCount - 1)
        const desiredWorkers = Math.min(
          32,
          newlyAddedIdle > 0
            ? Math.max(baseDesired, Math.min(hotplugBoostCap, activeWorkerPromises.size + newlyAddedIdle))
            : baseDesired
        )
        while (activeWorkerPromises.size < desiredWorkers) {
          spawnWorker()
        }
      }
      tick(true)
    }

    try {
      for (let i = 0; i < workerCount; i++) spawnWorker()
      while (activeWorkerPromises.size > 0) {
        await Promise.allSettled([...activeWorkerPromises])
      }
      finalizing = true
      if (suspectProbePromises.size > 0) await Promise.allSettled([...suspectProbePromises])
      clearInterval(monitorTimer)

      if (!handle.signal.aborted && firstError === null) {
        await syncHandle(openFile)
      }
      await persist()
      fileClosed = true
      await openFile.close().catch(() => undefined)

      if (handle.signal.aborted) throw new DOMException('Aborted', 'AbortError')
      if (firstError !== null) throw firstError

      const finalSize = await fileSize(partPath)
      if (state.size > 0 && finalSize !== state.size) {
        throw new Error(`Incomplete file (${finalSize} of ${state.size} bytes)`)
      }
      if (!scheduler.isComplete()) {
        throw new Error('Download ended with incomplete chunks')
      }
      await moveSafe(partPath, finalPath)
      await fs.unlink(metaPath).catch(() => undefined)
      for (const ls of laneStates.values()) {
        if (ls.taskStatus !== 'banned-for-task') ls.taskStatus = 'completed'
      }
      handle.patch({
        status: 'completed',
        downloaded: state.size || finalSize,
        size: state.size || finalSize,
        completedAt: Date.now(),
        filePath: finalPath,
        fileName: finalPath.split(/[\\/]/).pop() as string,
        segments: scheduler.toLegacySegments(),
        lanes: showLaneTelemetry ? buildTelemetry(Date.now()) : undefined,
        speedHistoryByLane: cloneSpeedHistory(),
        chunkMap: showLaneTelemetry ? scheduler.buildChunkVisuals(96) : undefined,
        diskLimited: undefined,
        connections: 0,
        speed: 0,
        eta: 0
      })
    } catch (err) {
      if (handle.signal.aborted || (err as Error).name === 'AbortError') {
        handle.patch({
          status: 'paused',
          downloaded: scheduler.totalDownloaded(),
          segments: scheduler.toLegacySegments(),
          lanes: showLaneTelemetry ? buildTelemetry(Date.now()) : undefined,
          speedHistoryByLane: cloneSpeedHistory(),
          chunkMap: showLaneTelemetry ? scheduler.buildChunkVisuals(96) : undefined,
          diskLimited: undefined,
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
      const message = (err as Error).message || 'Download failed'
      if (message.startsWith(PROXY_AUTH_PREFIX)) {
        handle.patch({
          status: 'error',
          error: 'Proxy authentication failed (HTTP 407). Check your proxy credentials.',
          downloaded: scheduler.totalDownloaded(),
          segments: scheduler.toLegacySegments(),
          lanes: showLaneTelemetry ? buildTelemetry(Date.now()) : undefined,
          speedHistoryByLane: cloneSpeedHistory(),
          chunkMap: showLaneTelemetry ? scheduler.buildChunkVisuals(96) : undefined,
          diskLimited: undefined,
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
      if (message.startsWith(RANGE_INVALID_PREFIX)) {
        handle.patch({
          status: 'error',
          error: message.slice(RANGE_INVALID_PREFIX.length),
          downloaded: scheduler.totalDownloaded(),
          segments: scheduler.toLegacySegments(),
          lanes: showLaneTelemetry ? buildTelemetry(Date.now()) : undefined,
          speedHistoryByLane: cloneSpeedHistory(),
          chunkMap: showLaneTelemetry ? scheduler.buildChunkVisuals(96) : undefined,
          diskLimited: undefined,
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
      if (message.startsWith(LINK_EXPIRED_PREFIX)) {
        const status = message.slice(LINK_EXPIRED_PREFIX.length)
        handle.patch({
          status: 'error',
          error: `HTTP ${status}: the download link may have expired.`,
          linkExpired: true,
          downloaded: scheduler.totalDownloaded(),
          segments: scheduler.toLegacySegments(),
          lanes: showLaneTelemetry ? buildTelemetry(Date.now()) : undefined,
          speedHistoryByLane: cloneSpeedHistory(),
          chunkMap: showLaneTelemetry ? scheduler.buildChunkVisuals(96) : undefined,
          diskLimited: undefined,
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
      if (message === 'RANGE_UNSUPPORTED' || message === 'RANGE_CHANGED') {
        await fs.unlink(partPath).catch(() => undefined)
        await fs.unlink(metaPath).catch(() => undefined)
        releaseReservedPath(finalPath)
        if (restartDepth >= 1) {
          handle.patch({
            status: 'error',
            error:
              message === 'RANGE_CHANGED'
                ? 'The file kept changing on the server. Try again later.'
                : 'The server stopped honoring byte ranges.',
            lanes: showLaneTelemetry ? buildTelemetry(Date.now()) : undefined,
            diskLimited: undefined,
            speed: 0,
            eta: 0,
            connections: 0
          })
          return
        }
        if (message === 'RANGE_CHANGED') {
          handle.toast('info', 'The file changed on the server. Restarting the download.')
        }
        // Close handle and remove this attempt from activeDownloads BEFORE recursive restart
        // so concurrentDownloadsOn() never double-counts and Windows never holds .pulse-part locked.
        if (!fileClosed) {
          fileClosed = true
          await openFile.close().catch(() => undefined)
        }
        this.activeDownloads.delete(activeDownloadKey)
        releaseReservedPath(finalPath)
        await this.start(
          { ...handle, task: { ...task, filePath: undefined } },
          false,
          restartDepth + 1,
          message === 'RANGE_UNSUPPORTED' ? { forceSingleChunk: true } : undefined
        )
        return
      }
      handle.patch({
        status: 'error',
        error: message,
        downloaded: scheduler.totalDownloaded(),
        segments: scheduler.toLegacySegments(),
        lanes: showLaneTelemetry ? buildTelemetry(Date.now()) : undefined,
        speedHistoryByLane: cloneSpeedHistory(),
        chunkMap: showLaneTelemetry ? scheduler.buildChunkVisuals(96) : undefined,
        diskLimited: undefined,
        speed: 0,
        eta: 0,
        connections: 0
      })
    } finally {
      finalizing = true
      clearInterval(monitorTimer)
      if (!fileClosed) {
        fileClosed = true
        await openFile.close().catch(() => undefined)
      }
      this.activeDownloads.delete(activeDownloadKey)
      if (this.activeDownloads.size === 0 && this.engineBalancerTimer) {
        clearInterval(this.engineBalancerTimer)
        this.engineBalancerTimer = null
        this.lastBalancerTickAt = 0
      }
      handle.signal.removeEventListener('abort', relayTaskAbort)
      releaseReservedPath(finalPath)
    }
  }

  /**
   * Fallback for servers that do not report a content length.
   * Registered in `activeDownloads` so live VPN switching, hot-plug disconnects,
   * phone thermal cool-down, persistent quotas, and per-task metered caps all apply.
   */
  private async streamUnknownSize(
    handle: TaskHandle,
    finalPath: string,
    finalUrl: string,
    lanes: readonly NetworkLane[],
    fallbackLane?: NetworkLane
  ): Promise<void> {
    const task = handle.task
    const partPath = `${finalPath}${PART_SUFFIX}`
    const metaPath = `${finalPath}${META_SUFFIX}`
    const baseHeaders = this.baseHeaders(task)
    const rateLimiter = this.sharedRateLimiter
    const laneQuota = this.host.laneQuota
    const byteBudget = new ByteBudget()
    const orderLanes = (list: readonly NetworkLane[]): NetworkLane[] =>
      [...list].sort((a, b) => {
        const score = (l: NetworkLane): number => (l.metered ? 2 : 0) + (l.phone ? 1 : 0)
        return score(a) - score(b)
      })
    let liveLanes: NetworkLane[] = orderLanes(lanes.length > 0 ? lanes : [fallbackLane ?? makeDefaultLane()])
    let downloaded = 0
    let lastError: unknown = null
    let currentController: AbortController | null = null
    let currentLaneSnapshot: NetworkLane | null = null
    let currentRateBps = 0
    let currentLaneActive = false
    let reconciled = false
    const failedIds = new Set<string>()
    const quotaBlockedIds = new Set<string>()
    let currentResolvedUrl = finalUrl
    const activeDownloadKey = `${task.id}:unknown:${Date.now()}:${Math.random()}`

    const activeEntry = {
      taskId: task.id,
      lanes: new Set(liveLanes.map((l) => l.id)),
      wake: (): void => {
        failedIds.clear()
        quotaBlockedIds.clear()
        currentController?.abort(new Error(WAKE_REFRESH_ERR))
      },
      activeResolvedUrls: (): string[] => (currentResolvedUrl ? [currentResolvedUrl] : []),
      sampleBalancer: (_now: number) => {
        if (!currentLaneSnapshot) return []
        const laneObj = liveLanes.find((l) => l.id === currentLaneSnapshot!.id) ?? currentLaneSnapshot
        return [
          {
            laneId: laneObj.id,
            rateBps: currentLaneActive ? currentRateBps : 0,
            activeBusyStreams: currentLaneActive ? 1 : 0,
            isPhone: laneObj.phone === true,
            userCapBps: laneObj.maxSpeedBps,
            eligible: true
          }
        ]
      },
      reconcile: (
        nextLanes: NetworkLane[],
        opts?: {
          multiNetworkEnabled?: boolean
          vpnBlockedBypass?: boolean
          defaultQuotaLane?: NetworkLane
        }
      ): void => {
        const fb = opts?.defaultQuotaLane ?? fallbackLane ?? makeDefaultLane()
        const effectiveNext =
          opts?.multiNetworkEnabled === false || (nextLanes.length === 0 && opts?.vpnBlockedBypass === true)
            ? [fb]
            : nextLanes
        liveLanes = orderLanes(effectiveNext)
        activeEntry.lanes = new Set(liveLanes.map((l) => l.id))
        for (const next of liveLanes) {
          if (!quotaBlockedIds.has(next.id)) continue
          const nextHasQuota = (next.quotaLimitBytes ?? 0) > 0
          const quotaOk = !laneQuota || !nextHasQuota || !laneQuota.isReached(quotaViewOf(next))
          const taskOk = !(next.metered && next.maxBytesPerTask > 0) || byteBudget.remaining(next.id, next.maxBytesPerTask) > 0
          if (quotaOk && taskOk) quotaBlockedIds.delete(next.id)
        }
        const curPrev = currentLaneSnapshot
        const curNext = curPrev ? liveLanes.find((l) => l.id === curPrev.id) : undefined
        const removedOrChanged =
          curPrev !== null &&
          (!curNext ||
            curPrev.localAddress !== curNext.localAddress ||
            curPrev.ipv6Address !== curNext.ipv6Address ||
            curPrev.interfaceIndex !== curNext.interfaceIndex ||
            curPrev.proxyUrl !== curNext.proxyUrl ||
            curPrev.family !== curNext.family)
        if (
          removedOrChanged ||
          (opts?.vpnBlockedBypass === true && curPrev?.kind === 'direct' && curPrev.id !== 'default')
        ) {
          reconciled = true
          currentController?.abort(new Error(HOTPLUG_REFRESH_ERR))
        }
      }
    }
    this.activeDownloads.set(activeDownloadKey, activeEntry)
    this.ensureEngineBalancerTimer()

    try {
      while (!handle.signal.aborted) {
        reconciled = false
        const candidates = liveLanes.filter((l) => !failedIds.has(l.id) && !quotaBlockedIds.has(l.id))
        if (candidates.length === 0) break
        const lane = candidates[0]
        const qView = quotaViewOf(lane)
        const hasQuota = (lane.quotaLimitBytes ?? 0) > 0
        const hasTaskLimit = lane.metered && lane.maxBytesPerTask > 0
        if (laneQuota && hasQuota && laneQuota.isReached(qView)) {
          quotaBlockedIds.add(lane.id)
          lastError = new Error('Data quota reached on all enabled lanes before download finished.')
          continue
        }
        if (hasTaskLimit && byteBudget.remaining(lane.id, lane.maxBytesPerTask) <= 0) {
          quotaBlockedIds.add(lane.id)
          lastError = new Error('Metered byte limit reached on all enabled lanes before download finished.')
          continue
        }

        // ALWAYS reset downloaded per attempt because streamUnknownSize opens partPath with 'w+'.
        downloaded = 0
        const controller = new AbortController()
        currentController = controller
        currentLaneSnapshot = { ...lane }
        currentLaneActive = true
        currentRateBps = 0
        const relay = (): void => controller.abort()
        handle.signal.addEventListener('abort', relay, { once: true })
        let stallTimer: NodeJS.Timeout | null = null
        let watchdogPaused = false
        const clearStall = (): void => {
          if (stallTimer) {
            clearTimeout(stallTimer)
            stallTimer = null
          }
        }
        const armStall = (): void => {
          clearStall()
          if (watchdogPaused || controller.signal.aborted) return
          stallTimer = setTimeout(() => {
            controller.abort(new Error('Connection stalled: no data received'))
          }, STALL_TIMEOUT_MS)
        }
        const pauseWatchdog = (): void => {
          watchdogPaused = true
          clearStall()
        }
        const resumeWatchdog = (): void => {
          watchdogPaused = false
          armStall()
        }
        let fsHandle: FileHandle | null = null
        let bytesThisAttempt = 0
        let quotaSettledThisAttempt = 0
        let quotaReservedThisAttempt = 0
        let budgetReservedThisAttempt = 0
        let runOffPeak = isLaneOffPeak(lane, Date.now())
        const speedSamples: Array<{ bytes: number; time: number }> = []
        let limitReason: 'quota' | 'task-limit' | null = null
        try {
          armStall()
          const { res, finalUrl: resolvedFinalUrl } = await fetchWithSafeRedirects(
            finalUrl,
            sanitizeRedirectHeaders(task.url, finalUrl, baseHeaders),
            controller.signal,
            this.sendForLane(lane),
            this.beforeHopForLane(lane)
          )
          if (resolvedFinalUrl) currentResolvedUrl = resolvedFinalUrl
          clearStall()
          if (!res.ok) {
            await res.body?.cancel().catch(() => undefined)
            throw new Error(`HTTP ${res.status} ${res.statusText}`)
          }
          if (!res.body) throw new Error('Empty response body')
          fsHandle = await fs.open(partPath, 'w+')
          handle.patch({
            status: 'downloading',
            connections: 1,
            filePath: finalPath,
            linkExpired: false
          })
          const reader = res.body.getReader()
          let pendingChunks: Buffer[] = []
          let pendingBytes = 0
          let lastFlushAt = Date.now()
          let lastEmit = 0

          const buildUnknownLaneTelemetry = (
            completed: boolean,
            speedBps: number
          ): LaneTelemetry[] | undefined => {
            if (lane.id === 'default' && !this.host.settings().multiNetwork) return undefined
            return [
              {
                laneId: lane.id,
                ...(lane.quotaTargetId ? { quotaTargetId: lane.quotaTargetId } : {}),
                label: lane.label,
                kind: lane.kind,
                transport: lane.transport,
                health: completed ? 'healthy' : currentLaneActive ? 'healthy' : 'offline',
                taskStatus: completed ? 'completed' : 'active',
                bindingMode: bindingModeForLane(lane, this.host.settings().networkBindingMode),
                speedBps: completed ? 0 : Math.round(speedBps),
                bytesDownloaded: downloaded,
                sharePercent: downloaded > 0 ? 100 : 0,
                activeChunks: completed ? 0 : 1,
                retries: 0,
                metered: lane.metered,
                isPhone: lane.phone || undefined,
                adapterKind: lane.adapterKind,
                description: lane.description,
                ssid: lane.ssid,
                modelName: lane.modelName
              }
            ]
          }

          const flush = async (): Promise<void> => {
            if (pendingBytes === 0 || !fsHandle) return
            const batch =
              pendingChunks.length === 1
                ? pendingChunks[0]
                : Buffer.concat(pendingChunks, pendingBytes)
            pendingChunks = []
            pendingBytes = 0
            lastFlushAt = Date.now()
            pauseWatchdog()
            try {
              await writeAll(fsHandle, batch, downloaded)
            } finally {
              resumeWatchdog()
            }
            downloaded += batch.length
            bytesThisAttempt += batch.length
            const now = Date.now()
            if (now - lastEmit > 160) {
              lastEmit = now
              handle.patch({
                downloaded,
                size: 0,
                lanes: buildUnknownLaneTelemetry(false, currentRateBps)
              })
            }
          }

          let sawEof = false
          try {
            while (true) {
              if (handle.signal.aborted || controller.signal.aborted) {
                await reader.cancel().catch(() => undefined)
                break
              }
              armStall()
              const { done, value } = await reader.read()
              clearStall()
              if (done) {
                sawEof = true
                break
              }
              if (!value?.byteLength) continue

              // Atomically reserve BOTH per-task metered ByteBudget and persistent LaneQuotaLedger
              // per chunk so unknown-size streams can never overshoot either cap.
              let take = value.byteLength
              if (hasTaskLimit) {
                const bGrant = byteBudget.reserve(lane.id, lane.maxBytesPerTask, take)
                if (bGrant <= 0) {
                  limitReason = 'task-limit'
                  await reader.cancel().catch(() => undefined)
                  break
                }
                budgetReservedThisAttempt += bGrant
                if (bGrant < take) {
                  take = bGrant
                  limitReason = 'task-limit'
                }
              }
              const now = Date.now()
              const liveLaneForPeak =
                liveLanes.find((l) => l.id === lane.id && quotaIdOf(l) === quotaIdOf(lane)) ?? lane
              const liveQView = quotaViewOf(liveLaneForPeak)
              const liveHasQuota = (liveLaneForPeak.quotaLimitBytes ?? 0) > 0
              const curOffPeak = isLaneOffPeak(liveLaneForPeak, now)
              if (curOffPeak !== runOffPeak) {
                if (pendingBytes > 0) await flush()
                const delta = Math.max(0, bytesThisAttempt - quotaSettledThisAttempt)
                laneQuota?.settle(
                  quotaIdOf(liveLaneForPeak),
                  quotaReservedThisAttempt,
                  delta,
                  now,
                  liveLaneForPeak.quotaResetDay ?? 1,
                  runOffPeak
                )
                quotaSettledThisAttempt += delta
                quotaReservedThisAttempt = 0
                runOffPeak = curOffPeak
              }
              if (laneQuota && liveHasQuota && !runOffPeak) {
                const granted = laneQuota.reserve(liveQView, take, now)
                if (granted <= 0) {
                  limitReason = 'quota'
                  if (hasTaskLimit && budgetReservedThisAttempt > 0) {
                    // Refund the unused chunk portion reserved in this iteration.
                    byteBudget.settle(lane.id, take, 0)
                    budgetReservedThisAttempt -= take
                  }
                  await reader.cancel().catch(() => undefined)
                  break
                }
                quotaReservedThisAttempt += granted
                if (granted < take) {
                  if (hasTaskLimit) {
                    const excess = take - granted
                    byteBudget.settle(lane.id, excess, 0)
                    budgetReservedThisAttempt -= excess
                  }
                  take = granted
                  limitReason = 'quota'
                }
              }
              speedSamples.push({ bytes: take, time: now })
              const cutoff = now - 3000
              while (speedSamples.length > 0 && speedSamples[0].time < cutoff) speedSamples.shift()
              const sum = speedSamples.reduce((acc, s) => acc + s.bytes, 0)
              const spanSec = Math.max(0.5, (now - speedSamples[0].time) / 1000)
              const inst = sum / spanSec
              currentRateBps = currentRateBps > 0 ? currentRateBps * 0.6 + inst * 0.4 : inst

              pendingChunks.push(Buffer.from(value.buffer, value.byteOffset, take))
              pendingBytes += take
              if (
                pendingBytes >= WRITE_COALESCE_BYTES ||
                Date.now() - lastFlushAt >= WRITE_COALESCE_MS ||
                limitReason !== null
              ) {
                await flush()
              }
              if (limitReason !== null) {
                await reader.cancel().catch(() => undefined)
                break
              }
              const curSettings = this.host.settings()
              const liveLane = liveLanes.find((l) => l.id === lane.id) ?? lane
              const effectiveLaneCap = this.sharedLaneBalancer.effectiveCapBps(
                lane.id,
                curSettings.phoneCooling === true,
                curSettings.phoneCoolMbps || 20,
                liveLane.maxSpeedBps
              )
              await rateLimiter.consume(lane.id, effectiveLaneCap, take, controller.signal, {
                onPause: pauseWatchdog,
                onResume: resumeWatchdog
              })
              pauseWatchdog()
              try {
                await this.host.throttle.consume(take, controller.signal)
              } finally {
                resumeWatchdog()
              }
            }
          } finally {
            clearStall()
            await reader.cancel().catch(() => undefined)
            try {
              reader.releaseLock()
            } catch {
              /* ignore */
            }
            // Surface disk flush errors (e.g. ENOSPC) instead of masking them behind stream aborts.
            await flush()
          }

          // Never let wake / hot-plug / stall abort landing between reads or during writeAll
          // fall through to finalizing a truncated file as completed.
          if (!handle.signal.aborted) {
            if (reconciled) throw new Error(HOTPLUG_REFRESH_ERR)
            if (limitReason === null && controller.signal.aborted) {
              throw controller.signal.reason || new Error('Stream aborted before EOF')
            }
          }
          if (limitReason !== null) {
            throw new Error(
              limitReason === 'task-limit'
                ? 'Metered byte limit reached on all enabled lanes before download finished.'
                : 'Data quota reached on all enabled lanes before download finished.'
            )
          }
          if (!handle.signal.aborted && !sawEof) {
            throw new Error('Stream ended without EOF')
          }
          if (!handle.signal.aborted) {
            await syncHandle(fsHandle)
          }
          await fsHandle.close()
          fsHandle = null
          if (budgetReservedThisAttempt > 0) {
            byteBudget.settle(lane.id, budgetReservedThisAttempt, Math.min(budgetReservedThisAttempt, bytesThisAttempt))
            budgetReservedThisAttempt = 0
          }
          if (bytesThisAttempt > quotaSettledThisAttempt || quotaReservedThisAttempt > 0) {
            laneQuota?.settle(
              quotaIdOf(lane),
              quotaReservedThisAttempt,
              Math.max(0, bytesThisAttempt - quotaSettledThisAttempt),
              Date.now(),
              lane.quotaResetDay ?? 1,
              runOffPeak
            )
            bytesThisAttempt = 0
            quotaSettledThisAttempt = 0
            quotaReservedThisAttempt = 0
          }
          if (handle.signal.aborted) {
            handle.patch({ status: 'paused', downloaded, speed: 0, eta: 0, connections: 0 })
            return
          }
          await moveSafe(partPath, finalPath)
          await fs.unlink(metaPath).catch(() => undefined)
          handle.patch({
            status: 'completed',
            downloaded,
            size: downloaded,
            completedAt: Date.now(),
            connections: 0,
            speed: 0,
            eta: 0,
            filePath: finalPath,
            fileName: finalPath.split(/[\\/]/).pop() as string,
            lanes: buildUnknownLaneTelemetry(true, 0),
            resumable: false
          })
          return
        } catch (err) {
          clearStall()
          await fsHandle?.close().catch(() => undefined)
          if (budgetReservedThisAttempt > 0) {
            byteBudget.settle(lane.id, budgetReservedThisAttempt, Math.min(budgetReservedThisAttempt, bytesThisAttempt))
            budgetReservedThisAttempt = 0
          }
          if (bytesThisAttempt > quotaSettledThisAttempt || quotaReservedThisAttempt > 0) {
            laneQuota?.settle(
              quotaIdOf(lane),
              quotaReservedThisAttempt,
              Math.max(0, bytesThisAttempt - quotaSettledThisAttempt),
              Date.now(),
              lane.quotaResetDay ?? 1,
              runOffPeak
            )
            bytesThisAttempt = 0
            quotaSettledThisAttempt = 0
            quotaReservedThisAttempt = 0
          }
          if (handle.signal.aborted) {
            handle.patch({ status: 'paused', downloaded, speed: 0, eta: 0, connections: 0 })
            return
          }
          const abortReasonMsg = (controller.signal.reason as Error | undefined)?.message || ''
          if (
            abortReasonMsg === HOTPLUG_REFRESH_ERR ||
            (err as Error).message === HOTPLUG_REFRESH_ERR ||
            abortReasonMsg === WAKE_REFRESH_ERR
          ) {
            downloaded = 0
            continue
          }
          if (err instanceof LaneScopedError && err.reason === 'vpn-blocked') {
            lastError = err
            failedIds.add(lane.id)
            downloaded = 0
            continue
          }
          lastError = err
          if (limitReason !== null) quotaBlockedIds.add(lane.id)
          else failedIds.add(lane.id)
          // Never retry another lane on disk errors (ENOSPC / EROFS / EIO / short write).
          const errCode = (err as NodeJS.ErrnoException)?.code || ''
          if (
            errCode === 'ENOSPC' ||
            errCode === 'EROFS' ||
            errCode === 'EIO' ||
            /^Short write at offset/.test((err as Error)?.message || '')
          ) {
            break
          }
          downloaded = 0
        } finally {
          clearStall()
          currentLaneActive = false
          currentController = null
          handle.signal.removeEventListener('abort', relay)
        }
      }

      if (handle.signal.aborted) {
        handle.patch({ status: 'paused', downloaded, speed: 0, eta: 0, connections: 0 })
        return
      }
      await fs.unlink(partPath).catch(() => undefined)
      const isProxyAuth = isProxyAuthError(lastError)
      const message = isProxyAuth
        ? 'Proxy authentication failed (HTTP 407). Check your proxy credentials.'
        : describeFetchError(lastError)
      handle.patch({
        status: 'error',
        error: message,
        linkExpired: !isProxyAuth && (/HTTP (401|403|404|410)\b/.test(message) || task.linkExpired),
        downloaded,
        speed: 0,
        eta: 0,
        connections: 0
      })
    } finally {
      this.activeDownloads.delete(activeDownloadKey)
      if (this.activeDownloads.size === 0 && this.engineBalancerTimer) {
        clearInterval(this.engineBalancerTimer)
        this.engineBalancerTimer = null
        this.lastBalancerTickAt = 0
      }
    }
  }
}
