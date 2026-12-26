import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'

export const PROBE_RANGE_END = 4095
export const MAX_RETRY_AFTER_MS = 120_000
export const WRITE_COALESCE_BYTES = 256 * 1024
export const WRITE_COALESCE_MS = 20
export const MAX_SHORT_EOFS = 8
export const MAX_THROTTLE_SLICE_MS = 50
export const DISK_PATIENCE_MS = 500
export const DISK_RECOVER_MS = 10_000
export const DISK_STALLED_MS = 500

export interface ParsedContentRange {
  start: number
  end: number
  /** null when the server sent `*`. */
  total: number | null
}

export interface FileVersion {
  etag: string | null
  /** True when the server originally returned a weak validator (`W/...`). */
  etagWeak?: boolean
  lastModified: string | null
  /** 0 = unknown. */
  totalBytes: number
  headSha256?: string
  etagPerRange?: boolean
}

export type VersionCheck =
  | { kind: 'same' }
  | { kind: 'size'; detail: string }
  | { kind: 'validators'; detail: string }

export type RangeValidationResult =
  | { ok: true; start: number; end: number | null; total: number | null }
  | { ok: false; error: string }

export function isWeakEtag(raw: string | null | undefined): boolean {
  return !!raw && /^\s*W\//i.test(raw)
}

/**
 * Drop validator formatting that varies between servers/nodes for identical bytes:
 * weak marker (`W/`), outer quotes, and compression suffixes (`-gzip`, `-br`, `-deflate`, `-zstd`).
 */
export function normalizeEtag(etag: string): string {
  return etag
    .trim()
    .replace(/^W\//i, '')
    .replace(/^"(.*)"$/, '$1')
    .replace(/[-;](gzip|br|deflate|zstd)$/i, '')
}

/** Build an RFC 9110 `If-Range` header only when we have a reliable validator. */
export function buildIfRangeHeader(version: FileVersion): string | undefined {
  if (version.etag && !version.etagWeak && !version.etagPerRange) {
    return `"${normalizeEtag(version.etag)}"`
  }
  if (version.lastModified) {
    return version.lastModified
  }
  return undefined
}

/**
 * Strip sensitive credentials (`Authorization`, `Cookie`, `Proxy-Authorization`)
 * when following a redirect across origins.
 */
export function sanitizeRedirectHeaders(
  fromUrl: string,
  toUrl: string,
  headers: Record<string, string>
): Record<string, string> {
  try {
    const from = new URL(fromUrl)
    const to = new URL(toUrl)
    if (from.origin === to.origin) return { ...headers }
  } catch {
    /* strip defensively if URL parsing fails */
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase()
    if (
      lower === 'authorization' ||
      lower === 'cookie' ||
      lower === 'proxy-authorization' ||
      lower === 'x-api-key' ||
      lower === 'x-auth-token'
    ) {
      continue
    }
    if (lower === 'referer') {
      try {
        out[k] = `${new URL(v).origin}/`
      } catch {
        /* drop malformed referer across origins */
      }
      continue
    }
    out[k] = v
  }
  return out
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function parseContentRange(value: string | null | undefined): ParsedContentRange | null {
  if (!value) return null
  const match = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(value)
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null
  if (match[3] === '*') return { start, end, total: null }
  const total = Number(match[3])
  if (!Number.isSafeInteger(total) || total < 0 || end >= total) return null
  return { start, end, total }
}

export function parseContentLength(value: string | null | undefined): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}

/**
 * Validate a response for a requested byte range [expectedStart, expectedEnd] (inclusive).
 * Mirrors Gopeed's strict Content-Range checks while keeping Plexo's tolerance for
 * Cloudflare-fronted hosts that report the file end in Content-Range while setting
 * Content-Length to the exact requested slice length.
 */
export function validatePartialResponse(params: {
  status: number
  contentRange: string | null | undefined
  contentLength: string | null | undefined
  expectedStart: number
  expectedEnd: number
  expectedTotal: number
}): RangeValidationResult {
  const { status, contentRange, contentLength, expectedStart, expectedEnd, expectedTotal } = params
  const expectedLength = expectedEnd - expectedStart + 1
  const declaredLength = parseContentLength(contentLength)

  if (status === 206) {
    const parsed = parseContentRange(contentRange)
    if (!parsed) {
      return { ok: false, error: 'Server returned 206 without a valid Content-Range header' }
    }
    if (parsed.total === null) {
      return { ok: false, error: 'Server returned 206 with an unknown total size (*)' }
    }
    if (parsed.start !== expectedStart) {
      return {
        ok: false,
        error: `Server returned wrong range start: expected ${expectedStart}, got ${parsed.start}`
      }
    }
    if (expectedTotal > 0 && parsed.total !== expectedTotal) {
      return {
        ok: false,
        error: `Server returned wrong total size: expected ${expectedTotal}, got ${parsed.total}`
      }
    }
    const cloudflareExactLength = parsed.end > expectedEnd && declaredLength === expectedLength
    if (parsed.end !== expectedEnd && !cloudflareExactLength) {
      return {
        ok: false,
        error: `Server returned wrong range end: expected ${expectedEnd}, got ${parsed.end}`
      }
    }
    if (declaredLength !== null && declaredLength !== expectedLength) {
      return {
        ok: false,
        error: `Content-Length mismatch: expected ${expectedLength}, got ${declaredLength}`
      }
    }
    return { ok: true, start: parsed.start, end: expectedEnd, total: parsed.total }
  }

  if (status === 200) {
    if (expectedStart > 0) {
      return { ok: false, error: 'Server ignored Range header and returned 200' }
    }
    if (expectedTotal > 0 && expectedEnd < expectedTotal - 1) {
      return { ok: false, error: 'Server ignored Range header and returned 200 for partial segment' }
    }
    if (expectedTotal > 0 && declaredLength !== null && declaredLength !== expectedTotal) {
      return {
        ok: false,
        error: `Content-Length mismatch for full response: expected ${expectedTotal}, got ${declaredLength}`
      }
    }
    return { ok: true, start: 0, end: null, total: declaredLength }
  }

  return { ok: false, error: `Unexpected HTTP status ${status} for range request` }
}

/**
 * Compare a response's file version against accepted versions.
 * - 'size': definitive mismatch (different byte length cannot be identical bytes).
 * - 'validators': ETag/Last-Modified differs (hint only; load balancers may label identical bytes differently).
 */
export function compareFileVersion(accepted: FileVersion[], seen: FileVersion): VersionCheck {
  const expectedSize = accepted[0]?.totalBytes ?? 0
  if (expectedSize > 0 && seen.totalBytes > 0 && seen.totalBytes !== expectedSize) {
    return {
      kind: 'size',
      detail: `size changed from ${expectedSize} to ${seen.totalBytes} bytes`
    }
  }

  const normalizedSeenEtag = seen.etag ? normalizeEtag(seen.etag) : ''
  const etags = accepted.flatMap((v) =>
    v.etag && !v.etagPerRange ? [normalizeEtag(v.etag)] : []
  )
  if (normalizedSeenEtag && etags.length > 0 && !accepted.some((v) => v.etagPerRange)) {
    return etags.includes(normalizedSeenEtag)
      ? { kind: 'same' }
      : { kind: 'validators', detail: `ETag changed to ${seen.etag}` }
  }

  const dates = accepted.flatMap((v) => (v.lastModified ? [v.lastModified] : []))
  if (seen.lastModified && dates.length > 0 && !dates.includes(seen.lastModified)) {
    return { kind: 'validators', detail: `Last-Modified changed to ${seen.lastModified}` }
  }

  return { kind: 'same' }
}

/** Parse RFC 9110 Retry-After (seconds or HTTP-date), capped at MAX_RETRY_AFTER_MS. */
export function parseRetryAfterMs(
  value: string | null | undefined,
  now = Date.now(),
  maxMs = MAX_RETRY_AFTER_MS
): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) {
    return Math.min(maxMs, Number(trimmed) * 1000)
  }
  const at = Date.parse(trimmed)
  if (Number.isNaN(at)) return null
  return Math.min(maxMs, Math.max(0, at - now))
}

/**
 * Per-task metered byte reservation ledger.
 * Reserves bytes BEFORE dispatching a chunk so concurrent workers cannot overshoot maxBytesPerTask.
 */
export class ByteBudget {
  private committed = new Map<string, number>()
  private reserved = new Map<string, number>()

  /** Seed already-committed bytes (e.g. from persisted .pulse-meta on resume). */
  seed(laneId: string, bytes: number): void {
    if (bytes > 0) this.committed.set(laneId, bytes)
  }

  used(laneId: string): number {
    return (this.committed.get(laneId) ?? 0)
  }

  inFlight(laneId: string): number {
    return this.reserved.get(laneId) ?? 0
  }

  remaining(laneId: string, limit: number): number {
    if (limit <= 0) return Infinity
    return Math.max(0, limit - this.used(laneId) - this.inFlight(laneId))
  }

  reserve(laneId: string, limit: number, wanted: number): number {
    if (limit <= 0) return wanted
    const grant = Math.min(wanted, this.remaining(laneId, limit))
    if (grant <= 0) return 0
    this.reserved.set(laneId, this.inFlight(laneId) + grant)
    return grant
  }

  settle(laneId: string, reservedBytes: number, actualBytes: number): void {
    if (reservedBytes > 0) {
      const nextRes = Math.max(0, this.inFlight(laneId) - reservedBytes)
      if (nextRes > 0) this.reserved.set(laneId, nextRes)
      else this.reserved.delete(laneId)
    }
    if (actualBytes > 0) {
      this.committed.set(laneId, this.used(laneId) + actualBytes)
    }
  }

  release(laneId: string, reservedBytes: number): void {
    this.settle(laneId, reservedBytes, 0)
  }
}

/**
 * Per-lane Token Bucket rate limiter modeled on Plexo's limits.ts.
 * Caps each sleep slice at MAX_THROTTLE_SLICE_MS so undici bodyTimeout never trips on throttled streams.
 */
export class LaneRateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>()

  takeWaitMs(laneId: string, rateBps: number, bytes: number, now = Date.now()): number {
    if (rateBps <= 0 || bytes <= 0) return 0
    let bucket = this.buckets.get(laneId)
    if (!bucket) {
      bucket = { tokens: rateBps, at: now }
      this.buckets.set(laneId, bucket)
    }
    const elapsedSec = Math.max(0, (now - bucket.at) / 1000)
    bucket.tokens = Math.min(rateBps, bucket.tokens + elapsedSec * rateBps)
    bucket.at = now
    bucket.tokens -= bytes
    if (bucket.tokens >= 0) return 0
    return ((-bucket.tokens) / rateBps) * 1000
  }

  async consume(
    laneId: string,
    rateBps: number,
    bytes: number,
    signal: AbortSignal,
    hooks?: { onPause?: () => void; onResume?: () => void }
  ): Promise<void> {
    if (rateBps <= 0 || bytes <= 0) return
    let waitMs = this.takeWaitMs(laneId, rateBps, bytes)
    if (waitMs <= 0) return
    hooks?.onPause?.()
    try {
      while (waitMs > 0 && !signal.aborted) {
        const slice = Math.min(MAX_THROTTLE_SLICE_MS, waitMs)
        await new Promise<void>((resolve) => {
          const onAbort = (): void => {
            clearTimeout(timer)
            resolve()
          }
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort)
            resolve()
          }, slice)
          signal.addEventListener('abort', onAbort, { once: true })
        })
        waitMs -= slice
      }
    } finally {
      hooks?.onResume?.()
    }
  }
}

export type DiskReading = 'behind' | 'keeping-up' | 'unknown'

/**
 * Tracks whether disk writes are holding back the download (ported from Plexo's DiskWatch).
 * Prevents work-stealing from thrashing HDD/NTFS drives when the disk itself is the bottleneck.
 */
export class DiskWatch {
  reading: DiskReading = 'unknown'
  since = 0
  private landedAt = 0

  landed(now = Date.now()): void {
    this.landedAt = now
  }

  sample(now: number, writingWorkers: number, waitingWorkers: number): void {
    const next: DiskReading =
      writingWorkers === 0
        ? 'unknown'
        : waitingWorkers * 2 <= writingWorkers
          ? 'keeping-up'
          : now - this.landedAt < DISK_STALLED_MS
            ? 'behind'
            : 'unknown'
    if (next === this.reading) return
    this.reading = next
    this.since = now
  }

  isBehind(now = Date.now()): boolean {
    return this.reading === 'behind' && now - this.since >= DISK_PATIENCE_MS
  }

  reset(): void {
    this.reading = 'unknown'
    this.since = 0
  }
}

let tmpCounter = 0

/** Atomically write a UTF-8 file via temp file + fsync + rename in the same directory with Windows retry. */
export async function writeFileAtomic(filePath: string, data: string): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${++tmpCounter}.tmp`
  let fh: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    fh = await fs.open(tmpPath, 'w')
    const buf = Buffer.from(data, 'utf8')
    let written = 0
    while (written < buf.length) {
      const { bytesWritten } = await fh.write(buf, written, buf.length - written, written)
      if (!Number.isFinite(bytesWritten) || bytesWritten <= 0) {
        throw new Error(`Short atomic metadata write: ${written}/${buf.length}`)
      }
      written += bytesWritten
    }
    await fh.sync().catch((err) => {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'EINVAL' || code === 'ENOTSUP' || code === 'EOPNOTSUPP') return
      throw err
    })
    await fh.close()
    fh = null
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmpPath, filePath)
        return
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        // Windows can return EPERM/EBUSY/EACCES during concurrent rename or AV scanning.
        if (attempt < 4 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
          await new Promise((r) => setTimeout(r, 15 * (attempt + 1)))
          continue
        }
        throw err
      }
    }
  } catch (err) {
    await fh?.close().catch(() => undefined)
    await fs.unlink(tmpPath).catch(() => undefined)
    throw err
  }
}
