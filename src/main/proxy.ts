import { lookup as dnsLookup, Resolver } from 'node:dns'
import { isIP, type Socket } from 'node:net'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'
import {
  Agent,
  Dispatcher,
  Pool,
  ProxyAgent,
  Socks5ProxyAgent,
  buildConnector,
  errors as undiciErrors,
  fetch as undiciFetch
} from 'undici'
import { parseProxy, type ProxyConfig } from '@shared/proxy'
import { isLoopbackHost, parseIpv4Bytes, parseIpv6Hextets } from '@shared/network'
import type {
  LaneEffectiveBinding,
  NetworkBindingMode,
  NetworkLane
} from '@shared/types'
import {
  findDeviceByAddress,
  getBindingCapabilitySync,
  openBoundSocket,
  probeDeviceBinding
} from './deviceBinding'

/**
 * All application HTTP traffic goes through this module.
 * - Direct lanes and non-loopback proxy lanes (HTTP/HTTPS CONNECT AND SOCKS5/SOCKS5H)
 *   get isolated dispatchers wired to `deviceBinding.ts` (strict OS interface binding with
 *   graceful `localAddress` fallback).
 * - Loopback proxies (`127.0.0.1` / `::1`) never bind a physical NIC.
 * - Direct connections use RFC 8305 Happy Eyeballs staggering (250ms) with per-lane
 *   `lastGoodRoute` memory and a 5s DNS timeout so broken IPv6/routes never stall reconnects.
 * - Dispatcher signatures include `bindingMode`, `interfaceName`, `interfaceIndex`,
 *   `localAddress`, `family`, and `proxyUrl`, so any change destroys stale keep-alive pools.
 */

const CONNECT_TIMEOUT_MS = 15_000
const DNS_TIMEOUT_MS = 5_000
const HAPPY_EYEBALLS_DELAY_MS = 250

let activeProxy: ProxyConfig | null = null
let activeUrl = ''
let activeAgent: ProxyAgent | null = null
let activeBindingMode: NetworkBindingMode = 'strict'

const adapterAgents = new Map<string, Agent>()
const laneDispatchers = new Map<string, { baseId: string; signature: string; dispatcher: Dispatcher }>()
/** Remembers last working resolved IP per `${laneId}|${host}:${port}` (RFC 8305 cache). */
const lastGoodRoute = new Map<string, { address: string; family: 4 | 6; at: number }>()
const ROUTE_CACHE_TTL_MS = 10 * 60_000
const MAX_ROUTE_CACHE_ENTRIES = 512

export function cacheGoodRoute(cacheKey: string, address: string, family: 4 | 6): void {
  const now = Date.now()
  if (lastGoodRoute.size >= MAX_ROUTE_CACHE_ENTRIES && !lastGoodRoute.has(cacheKey)) {
    for (const [k, v] of lastGoodRoute) {
      if (now < v.at || now - v.at >= ROUTE_CACHE_TTL_MS) lastGoodRoute.delete(k)
    }
    while (lastGoodRoute.size >= MAX_ROUTE_CACHE_ENTRIES) {
      const oldest = lastGoodRoute.keys().next().value
      if (!oldest) break
      lastGoodRoute.delete(oldest)
    }
  }
  lastGoodRoute.set(cacheKey, { address, family, at: now })
}

export function setNetworkBindingMode(mode: NetworkBindingMode): void {
  if (activeBindingMode === mode) return
  activeBindingMode = mode
  const entries = [...laneDispatchers.values()]
  laneDispatchers.clear()
  const adapters = [...adapterAgents.values()]
  adapterAgents.clear()
  for (const entry of entries) {
    void entry.dispatcher.destroy().catch(() => undefined)
  }
  for (const agent of adapters) {
    void agent.destroy().catch(() => undefined)
  }
}

export function getNetworkBindingMode(): NetworkBindingMode {
  return activeBindingMode
}

export function clearRouteMemory(): void {
  lastGoodRoute.clear()
  clearAdapterDnsCache()
}

export function bindingModeForLane(
  lane: NetworkLane,
  bindingMode: NetworkBindingMode = activeBindingMode
): LaneEffectiveBinding {
  const cap = getBindingCapabilitySync()
  if (lane.kind === 'proxy') {
    if (lane.proxyUrl) {
      const parsed = parseProxy(lane.proxyUrl)
      if (parsed.ok && parsed.proxy && !isLoopbackHost(parsed.proxy.host)) {
        const hasTarget = isLaneBindingRequested(lane)
        if (hasTarget && bindingMode === 'strict' && cap.supported) return 'os-bound'
        if (hasTarget && lane.localAddress) return 'source-ip'
      }
    }
    return 'proxy-tunnel'
  }
  const hasTarget = isLaneBindingRequested(lane)
  if (!hasTarget) return 'default'
  if (bindingMode === 'strict' && cap.supported) return 'os-bound'
  return 'source-ip'
}

interface LookupEntry {
  address: string
  family: 4 | 6
}

let adapterDnsLookup: ((idOrDevice: string) => string[] | undefined) | null = null
const adapterDnsCache = new Map<string, { entries: LookupEntry[]; expiresAt: number }>()
const ADAPTER_DNS_CACHE_TTL_MS = 60_000
const MAX_ADAPTER_DNS_CACHE = 512

/** Optional callback registered by network.ts to avoid circular imports for adapter DNS servers. */
export function setAdapterDnsResolver(fn: (idOrDevice: string) => string[] | undefined): void {
  adapterDnsLookup = fn
}

export function clearAdapterDnsCache(): void {
  adapterDnsCache.clear()
}

const DNS_ZONE_RE = /^[A-Za-z0-9._-]+$/

function isUsableAdapterDnsServer(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('[') || trimmed.includes(']')) return false
  const pctIdx = trimmed.indexOf('%')
  const ipPart = pctIdx === -1 ? trimmed : trimmed.slice(0, pctIdx)
  const zone = pctIdx === -1 ? undefined : trimmed.slice(pctIdx + 1)
  if (pctIdx !== -1 && (!zone || !DNS_ZONE_RE.test(zone))) return false

  const v4 = parseIpv4Bytes(ipPart)
  if (v4) {
    if (zone) return false
    return !(v4[0] === 0 && v4[1] === 0 && v4[2] === 0 && v4[3] === 0)
  }
  const v6 = parseIpv6Hextets(ipPart)
  if (!v6) return false
  if (v6.every((h) => h === 0)) return false
  // Reject deprecated site-local IPv6 DNS placeholders (fec0::/10, e.g. Windows fec0:0:0:ffff::1%1).
  if ((v6[0] & 0xffc0) === 0xfec0) return false
  // Link-local IPv6 DNS (fe80::/10) requires a preserved interface scope zone.
  if ((v6[0] & 0xffc0) === 0xfe80 && !zone) return false
  return true
}

function isLaneBindingRequested(lane?: Pick<NetworkLane, 'interfaceName' | 'interfaceIndex' | 'localAddress' | 'ipv6Address'>): boolean {
  return Boolean(lane?.interfaceName || lane?.interfaceIndex || lane?.localAddress || lane?.ipv6Address)
}

async function resolveWithAdapterDns(
  hostname: string,
  servers: readonly string[],
  preferredFamily?: 4 | 6,
  localIpv4?: string,
  localIpv6?: string
): Promise<LookupEntry[] | null> {
  const v4 = localIpv4 && isIP(localIpv4) === 4 ? localIpv4 : undefined
  const v6 = localIpv6 && isIP(localIpv6) === 6 ? localIpv6 : undefined
  // Only query DNS servers whose own address family has a matching local source address when binding.
  const valid = servers.filter((srv) => {
    if (!isUsableAdapterDnsServer(srv)) return false
    if (!v4 && !v6) return true
    const bare = srv.split('%')[0]
    return isIP(bare) === 4 ? Boolean(v4) : Boolean(v6)
  })
  if (valid.length === 0) return null
  const localAddrs = [
    ...(v4 ? [v4] : []),
    ...(v6 ? [v6] : [])
  ]
  const cacheKey = `${valid.join(',')}|${localAddrs.join(',')}|${preferredFamily || 0}|${hostname}`
  const cached = adapterDnsCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.entries
  }

  const resolver = new Resolver({ timeout: Math.min(2500, DNS_TIMEOUT_MS), tries: 1 })
  try {
    resolver.setServers(valid)
    // Node's resolver.setLocalAddress requires a string IPv4 as arg 1; passing '0.0.0.0' lets
    // IPv6-only adapters bind their IPv6 source address without throwing ERR_INVALID_ARG_TYPE.
    if ((v4 || v6) && typeof resolver.setLocalAddress === 'function') {
      if (v6) resolver.setLocalAddress(v4 || '0.0.0.0', v6)
      else resolver.setLocalAddress(v4!)
    }
  } catch {
    return null
  }
  const wantV4 = !preferredFamily || preferredFamily === 4
  const wantV6 = !preferredFamily || preferredFamily === 6
  const tasks: Promise<LookupEntry[]>[] = []
  if (wantV4) {
    tasks.push(
      new Promise<LookupEntry[]>((res) => {
        resolver.resolve4(hostname, (err, addrs) =>
          res(err || !addrs ? [] : addrs.map((address) => ({ address, family: 4 as const })))
        )
      })
    )
  }
  if (wantV6) {
    tasks.push(
      new Promise<LookupEntry[]>((res) => {
        resolver.resolve6(hostname, (err, addrs) =>
          res(err || !addrs ? [] : addrs.map((address) => ({ address, family: 6 as const })))
        )
      })
    )
  }
  let timeoutId: NodeJS.Timeout | undefined
  try {
    const groups = await Promise.race([
      Promise.all(tasks),
      new Promise<LookupEntry[][]>((res) => {
        timeoutId = setTimeout(() => {
          resolver.cancel()
          res([])
        }, DNS_TIMEOUT_MS)
      })
    ])
    const combined = groups.flat()
    if (combined.length > 0) {
      if (adapterDnsCache.size >= MAX_ADAPTER_DNS_CACHE) {
        const oldest = adapterDnsCache.keys().next().value
        if (oldest) adapterDnsCache.delete(oldest)
      }
      adapterDnsCache.set(cacheKey, { entries: combined, expiresAt: Date.now() + ADAPTER_DNS_CACHE_TTL_MS })
      return combined
    }
    return null
  } catch {
    return null
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

export async function resolveWithTimeout(
  hostname: string,
  preferredFamily?: 4 | 6,
  dnsServers?: readonly string[],
  localIpv4?: string,
  localIpv6?: string,
  mode: NetworkBindingMode = activeBindingMode,
  strictBound = false
): Promise<LookupEntry[]> {
  const ipVer = isIP(hostname)
  if (ipVer === 4 || ipVer === 6) {
    return [{ address: hostname, family: ipVer }]
  }

  // Strict mode never falls back silently to the global OS resolver on any bound lane
  // (including interfaceName-only or interfaceIndex-only lanes on any platform).
  if (mode === 'strict' && (strictBound || localIpv4 || localIpv6)) {
    if (!dnsServers || dnsServers.length === 0) {
      throw new Error(`LANE_DNS_UNAVAILABLE: Per-adapter DNS servers unavailable for ${hostname} (strict mode blocked system resolver fallback)`)
    }
    const adapterHits = await resolveWithAdapterDns(
      hostname,
      dnsServers,
      preferredFamily,
      localIpv4,
      localIpv6
    )
    if (adapterHits && adapterHits.length > 0) return adapterHits
    throw new Error(`LANE_DNS_UNAVAILABLE: Adapter DNS lookup failed for ${hostname} (strict mode blocked system fallback)`)
  }

  // In non-strict (source-ip) mode, still prefer the adapter's own DHCP DNS servers when known.
  if (dnsServers && dnsServers.length > 0) {
    const adapterHits = await resolveWithAdapterDns(
      hostname,
      dnsServers,
      preferredFamily,
      localIpv4,
      localIpv6
    )
    if (adapterHits && adapterHits.length > 0) return adapterHits
  }

  return new Promise<LookupEntry[]>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`DNS lookup timed out for ${hostname}`))
    }, DNS_TIMEOUT_MS)

    dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) {
        reject(err)
        return
      }
      let filtered = addresses
        .filter((a) => a.family === 4 || a.family === 6)
        .map((a) => ({ address: a.address, family: a.family as 4 | 6 }))

      if (preferredFamily) {
        const exact = filtered.filter((a) => a.family === preferredFamily)
        if (exact.length > 0) filtered = exact
      }
      if (filtered.length === 0) {
        reject(new Error(`No usable IP address found for ${hostname}`))
        return
      }
      resolve(filtered)
    })
  })
}

/** Order addresses per RFC 8305: lastGoodRoute first, then interleave families. */
function orderCandidates(cacheKey: string, candidates: LookupEntry[]): LookupEntry[] {
  const cached = lastGoodRoute.get(cacheKey)
  const now = Date.now()
  const validCached =
    cached && now >= cached.at && now - cached.at < ROUTE_CACHE_TTL_MS ? cached.address : null

  const v6 = candidates.filter((c) => c.family === 6)
  const v4 = candidates.filter((c) => c.family === 4)
  const interleaved: LookupEntry[] = []
  const maxLen = Math.max(v6.length, v4.length)
  for (let i = 0; i < maxLen; i++) {
    if (i < v6.length) interleaved.push(v6[i])
    if (i < v4.length) interleaved.push(v4[i])
  }

  if (!validCached) return interleaved
  const idx = interleaved.findIndex((c) => c.address === validCached)
  if (idx <= 0) return interleaved
  return [interleaved[idx], ...interleaved.slice(0, idx), ...interleaved.slice(idx + 1)]
}

export function getCachedGoodRoute(cacheKey: string): { address: string; family: 4 | 6; at: number } | undefined {
  return lastGoodRoute.get(cacheKey)
}

export function evictBadRoute(cacheKey: string, address: string): void {
  if (lastGoodRoute.get(cacheKey)?.address === address) {
    lastGoodRoute.delete(cacheKey)
  }
}

const RETRIABLE_TLS_TRANSPORT_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETRESET',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'PULSE_TLS_PREMATURE_CLOSE'
])

/**
 * Only allow TLS candidate failover on transport/timeout failures.
 * Certificate, trust, hostname, and TLS alert errors must fail immediately so a MITM
 * presenting a bad cert can never force silent failover to another address.
 */
export function isRetriableTlsTransportError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const code = (err as { code?: unknown }).code
  return typeof code === 'string' && RETRIABLE_TLS_TRANSPORT_CODES.has(code)
}

function localAddressForFamily(
  fam: 4 | 6,
  localAddress?: string,
  ipv6Address?: string
): string | undefined {
  if (fam === 6) {
    if (ipv6Address && isIP(ipv6Address) === 6) return ipv6Address
    if (localAddress && isIP(localAddress) === 6) return localAddress
    return undefined
  }
  if (localAddress && isIP(localAddress) === 4) return localAddress
  return undefined
}

async function resolveOrderedCandidates(params: {
  cacheKey: string
  hostname: string
  device?: string
  interfaceIndex?: number
  localAddress?: string
  ipv6Address?: string
  preferredFamily?: 4 | 6
  dnsServers?: readonly string[]
  mode: NetworkBindingMode
}): Promise<LookupEntry[]> {
  const localV4 = params.localAddress && isIP(params.localAddress) === 4 ? params.localAddress : undefined
  const localV6 =
    params.ipv6Address && isIP(params.ipv6Address) === 6
      ? params.ipv6Address
      : params.localAddress && isIP(params.localAddress) === 6
        ? params.localAddress
        : undefined
  const raw = await resolveWithTimeout(
    params.hostname,
    params.preferredFamily,
    params.dnsServers,
    localV4,
    localV6,
    params.mode,
    Boolean(params.device || params.interfaceIndex || params.localAddress || params.ipv6Address)
  )
  // In source-ip mode, refuse to dial a family without a matching localAddress so traffic
  // can never silently escape unbound over the OS default interface.
  const filteredRaw =
    params.mode === 'source-ip' && (params.localAddress || params.ipv6Address)
      ? raw.filter((c) => !!localAddressForFamily(c.family, params.localAddress, params.ipv6Address))
      : raw
  if (filteredRaw.length === 0) {
    throw new Error(
      `No bound ${params.preferredFamily === 6 ? 'IPv6' : 'matching-family'} source address on adapter for ${params.hostname}`
    )
  }
  return orderCandidates(params.cacheKey, filteredRaw)
}

/**
 * Race TCP candidates using Happy Eyeballs (250ms stagger) through `openBoundSocket`.
 * Destroys all losing sockets immediately on first connect. For HTTPS callers passing
 * `deferRouteCache: true`, route caching is deferred until TLS handshake succeeds.
 */
function raceTcpCandidates(params: {
  cacheKey: string
  hostname: string
  port: number
  candidates: readonly LookupEntry[]
  device?: string
  interfaceIndex?: number
  localAddress?: string
  ipv6Address?: string
  mode: NetworkBindingMode
  timeoutMs: number
  deferRouteCache?: boolean
}): Promise<{ socket: Socket; address: string; family: 4 | 6 }> {
  const { candidates } = params
  return new Promise((resolve, reject) => {
    let won = false
    let failedCount = 0
    let lastError: Error = new Error(`Failed to connect to ${params.hostname}:${params.port}`)
    const pending = new Set<Socket>()
    const launched = new Set<number>()
    const timers: NodeJS.Timeout[] = []

    const overallTimer = setTimeout(() => {
      if (won) return
      won = true
      cleanup()
      reject(new Error(`Connect timeout (${params.timeoutMs}ms) to ${params.hostname}:${params.port}`))
    }, params.timeoutMs)

    const cleanup = (winner?: Socket): void => {
      clearTimeout(overallTimer)
      for (const t of timers) clearTimeout(t)
      for (const sock of pending) {
        if (sock !== winner) sock.destroy()
      }
      pending.clear()
    }

    const launchNextUnlaunched = (): void => {
      for (let i = 0; i < candidates.length; i++) {
        if (!launched.has(i)) {
          launch(i)
          return
        }
      }
    }

    const launch = (index: number): void => {
      if (won || index >= candidates.length || launched.has(index)) return
      launched.add(index)
      const candidate = candidates[index]
      let socket: Socket
      try {
        const opened = openBoundSocket({
          host: candidate.address,
          port: params.port,
          device: params.device,
          interfaceIndex: params.interfaceIndex,
          localAddress: localAddressForFamily(candidate.family, params.localAddress, params.ipv6Address),
          family: candidate.family,
          mode: params.mode,
          timeout: params.timeoutMs
        })
        socket = opened.socket
      } catch (err) {
        lastError = err as Error
        failedCount++
        if (failedCount >= candidates.length && !won) {
          won = true
          cleanup()
          reject(lastError)
        } else {
          launchNextUnlaunched()
        }
        return
      }

      pending.add(socket)
      const onError = (err: Error): void => {
        if (won) return
        lastError = err
        pending.delete(socket)
        socket.destroy()
        failedCount++
        if (failedCount >= candidates.length) {
          won = true
          cleanup()
          reject(lastError)
        } else if (pending.size === 0) {
          launchNextUnlaunched()
        }
      }
      const onConnect = (): void => {
        if (won) {
          socket.destroy()
          return
        }
        won = true
        socket.removeListener('error', onError)
        cleanup(socket)
        if (!params.deferRouteCache && !isLoopbackHost(candidate.address)) {
          cacheGoodRoute(params.cacheKey, candidate.address, candidate.family)
        }
        resolve({ socket, address: candidate.address, family: candidate.family })
      }
      socket.once('error', onError)
      socket.once('connect', onConnect)

      if (index + 1 < candidates.length) {
        timers.push(setTimeout(() => launch(index + 1), HAPPY_EYEBALLS_DELAY_MS))
      }
    }

    launch(0)
  })
}

/**
 * Connect across resolved candidates within a single shared timeout budget.
 * For HTTPS, retries remaining candidates only on allowlisted TLS transport/timeout
 * failures (never on certificate, hostname, or trust errors).
 */
export async function connectCandidatesWithTlsFallback(params: {
  cacheKey: string
  candidates: readonly LookupEntry[]
  timeoutMs: number
  isHttps: boolean
  connectTcp: (
    remainingCandidates: readonly LookupEntry[],
    remainingMs: number
  ) => Promise<{ socket: Socket; address: string; family: 4 | 6 }>
  tlsUpgrade: (socket: Socket, address: string, timeoutMs: number) => Promise<TLSSocket>
}): Promise<{ socket: Socket | TLSSocket; address: string; family: 4 | 6 }> {
  const deadline = Date.now() + Math.max(1, params.timeoutMs)
  const excluded = new Set<string>()
  let lastError: unknown

  while (true) {
    const remainingCandidates = params.candidates.filter((c) => !excluded.has(c.address))
    if (remainingCandidates.length === 0) {
      throw lastError instanceof Error ? lastError : new Error('No reachable connection candidates')
    }
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      throw lastError instanceof Error
        ? lastError
        : Object.assign(new Error(`Connect timeout (${params.timeoutMs}ms)`), { code: 'ETIMEDOUT' })
    }

    const { socket, address, family } = await params.connectTcp(remainingCandidates, remainingMs)
    if (!params.isHttps) {
      return { socket, address, family }
    }

    const leftAfterThis = new Set(
      remainingCandidates.filter((c) => c.address !== address).map((c) => c.address)
    ).size
    const tlsRemaining = Math.max(1, deadline - Date.now())
    const perAttemptMs =
      leftAfterThis > 0
        ? Math.max(
            1,
            Math.min(
              tlsRemaining,
              Math.max(
                Math.min(2500, Math.floor(tlsRemaining / 2)),
                Math.floor(tlsRemaining / (leftAfterThis + 1))
              )
            )
          )
        : tlsRemaining

    try {
      const tlsSock = await params.tlsUpgrade(socket, address, perAttemptMs)
      if (!isLoopbackHost(address)) {
        cacheGoodRoute(params.cacheKey, address, family)
      }
      return { socket: tlsSock, address, family }
    } catch (tlsErr) {
      if (!socket.destroyed) socket.destroy()
      evictBadRoute(params.cacheKey, address)
      lastError = tlsErr
      const canRetry =
        isRetriableTlsTransportError(tlsErr) &&
        leftAfterThis > 0 &&
        Date.now() < deadline
      if (!canRetry) throw tlsErr
      excluded.add(address)
    }
  }
}

function upgradeTls(
  rawSocket: Socket,
  hostOrServername: string | undefined,
  timeoutMs: number
): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    if (rawSocket.destroyed) {
      reject(
        Object.assign(new Error(`TLS socket destroyed before handshake for ${hostOrServername || 'host'}`), {
          code: 'ECONNRESET'
        })
      )
      return
    }
    let done = false
    const cleanHost = hostOrServername ? hostOrServername.replace(/^\[|\]$/g, '') : undefined
    const isIpLiteral = !!cleanHost && isIP(cleanHost) !== 0
    // Pass `host` for IP literals while omitting `servername` (RFC 6066 forbids IP in SNI)
    // so Node's checkServerIdentity validates IP Subject Alternative Names properly.
    let tlsSock: TLSSocket
    try {
      tlsSock = tlsConnect({
        socket: rawSocket,
        ...(cleanHost ? { host: cleanHost } : {}),
        servername: cleanHost && !isIpLiteral ? cleanHost : undefined,
        ALPNProtocols: ['http/1.1']
      })
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }
    const timer = setTimeout(() => {
      if (done) return
      done = true
      tlsSock.destroy()
      reject(
        Object.assign(new Error(`TLS handshake timed out for ${hostOrServername || 'host'}`), {
          code: 'ERR_TLS_HANDSHAKE_TIMEOUT'
        })
      )
    }, timeoutMs)

    const onError = (err: Error): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      tlsSock.removeListener('close', onClose)
      tlsSock.destroy()
      reject(err)
    }
    const onClose = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      tlsSock.removeListener('error', onError)
      tlsSock.removeListener('secureConnect', onSecure)
      reject(
        Object.assign(new Error(`TLS handshake closed prematurely for ${hostOrServername || 'host'}`), {
          code: 'PULSE_TLS_PREMATURE_CLOSE'
        })
      )
    }
    const onSecure = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      tlsSock.removeListener('error', onError)
      tlsSock.removeListener('close', onClose)
      resolve(tlsSock)
    }

    tlsSock.once('error', onError)
    tlsSock.once('close', onClose)
    tlsSock.once('secureConnect', onSecure)
  })
}

/** Build an `undici` connector bound strictly to a lane's interface (when non-loopback). */
export function makeLaneConnector(target: {
  cacheId: string
  device?: string
  interfaceIndex?: number
  localAddress?: string
  ipv6Address?: string
  family?: 4 | 6
  mode: NetworkBindingMode
}): buildConnector.connector {
  const defaultConnector = buildConnector({ timeout: CONNECT_TIMEOUT_MS, allowH2: false })
  return (options, callback) => {
    const rawHost = (options.hostname || options.host || '').replace(/^\[|\]$/g, '')
    const port = Number(options.port) || (options.protocol === 'https:' ? 443 : 80)

    // Reuse an already-established tunneled socket via undici's default TLS upgrade.
    if (options.httpSocket || isLoopbackHost(rawHost)) {
      defaultConnector(options, callback)
      return
    }

    const family: 4 | 6 | undefined =
      target.family && !(target.ipv6Address && target.localAddress)
        ? target.family
        : target.localAddress && !target.ipv6Address && (isIP(target.localAddress) === 4 || isIP(target.localAddress) === 6)
          ? (isIP(target.localAddress) as 4 | 6)
          : undefined
    const cacheKey = `${target.cacheId}|${rawHost}:${port}`
    const isHttps = options.protocol === 'https:'

    const servername = options.servername || rawHost
    void probeDeviceBinding()
      .then(() => {
        // Resolve inside the promise chain so ambiguous IP ownership invokes callback(err, null)
        // instead of throwing synchronously out of the undici connector.
        const device =
          target.device || (target.localAddress ? findDeviceByAddress(target.localAddress) : undefined)
        const dnsServers =
          (adapterDnsLookup &&
            ((device && adapterDnsLookup(device)) || adapterDnsLookup(target.cacheId))) ||
          undefined
        return resolveOrderedCandidates({
          cacheKey,
          hostname: rawHost,
          device,
          interfaceIndex: target.interfaceIndex,
          localAddress: target.localAddress,
          ipv6Address: target.ipv6Address,
          preferredFamily: family,
          dnsServers,
          mode: target.mode
        }).then((candidates) => ({ candidates, device }))
      })
      .then(({ candidates, device }) =>
        connectCandidatesWithTlsFallback({
          cacheKey,
          candidates,
          timeoutMs: CONNECT_TIMEOUT_MS,
          isHttps,
          connectTcp: (remainingCandidates, remainingMs) =>
            raceTcpCandidates({
              cacheKey,
              hostname: rawHost,
              port,
              candidates: remainingCandidates,
              device,
              interfaceIndex: target.interfaceIndex,
              localAddress: target.localAddress,
              ipv6Address: target.ipv6Address,
              mode: target.mode,
              timeoutMs: remainingMs,
              deferRouteCache: isHttps
            }),
          tlsUpgrade: (socket, _address, attemptTimeoutMs) =>
            upgradeTls(socket, servername, attemptTimeoutMs)
        })
      )
      .then(({ socket }) => {
        callback(null, socket)
      })
      .catch((err: unknown) => {
        callback(err instanceof Error ? err : new Error(String(err)), null)
      })
  }
}

/**
 * Bound HTTP/HTTPS proxy dispatcher that preserves RFC 9110 semantics:
 * - Plain `http://` targets use absolute-form (`GET http://host/path`) through an OS-bound Pool,
 *   so proxies rejecting `CONNECT :80` work cleanly AND traffic stays pinned to the adapter.
 * - `https://` targets use `ProxyAgent` (`proxyTunnel: false`) with an OS-bound `clientFactory` Pool
 *   for `CONNECT :443` tunneling.
 */
export class BoundHttpProxyDispatcher extends Dispatcher {
  private readonly httpPool: Pool
  private readonly tunnelAgent: ProxyAgent
  private readonly proxyAuthHeader?: string
  private readonly proxyServername?: string

  constructor(config: ProxyConfig, proxyConnector: buildConnector.connector) {
    super()
    const parsed = new URL(config.url)
    if (parsed.username || parsed.password) {
      const user = decodeURIComponent(parsed.username)
      const pass = decodeURIComponent(parsed.password)
      this.proxyAuthHeader = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`
    }
    const rawProxyHost = parsed.hostname.replace(/^\[|\]$/g, '')
    this.proxyServername =
      parsed.protocol === 'https:' && isIP(rawProxyHost) === 0 ? rawProxyHost : undefined

    this.httpPool = new Pool(parsed.origin, {
      connect: proxyConnector,
      connections: 32,
      keepAliveTimeout: 10_000,
      keepAliveMaxTimeout: 60_000
    })

    this.tunnelAgent = new ProxyAgent({
      uri: config.url,
      proxyTunnel: false,
      connectTimeout: CONNECT_TIMEOUT_MS,
      requestTls: { allowH2: false, timeout: CONNECT_TIMEOUT_MS },
      clientFactory: (proxyUrl, opts) =>
        new Pool(proxyUrl, {
          ...(opts as Pool.Options),
          connect: proxyConnector,
          connections: 32,
          keepAliveTimeout: 10_000,
          keepAliveMaxTimeout: 60_000
        })
    })
  }

  private rewriteHeaders(
    origin: string,
    headers: Dispatcher.DispatchOptions['headers']
  ): string[] {
    const out: string[] = []
    let hasHost = false
    if (Array.isArray(headers)) {
      for (let i = 0; i < headers.length; i += 2) {
        const key = String(headers[i])
        const lower = key.toLowerCase()
        if (lower === 'proxy-authorization' || lower === 'host') continue
        out.push(key, String(headers[i + 1]))
      }
    } else if (headers && typeof headers === 'object') {
      for (const [key, val] of Object.entries(headers)) {
        if (val === undefined) continue
        const lower = key.toLowerCase()
        if (lower === 'proxy-authorization' || lower === 'host') continue
        if (Array.isArray(val)) {
          for (const v of val) out.push(key, String(v))
        } else {
          out.push(key, String(val))
        }
      }
    }
    if (this.proxyAuthHeader) out.push('proxy-authorization', this.proxyAuthHeader)
    if (!hasHost) {
      out.push('host', new URL(origin).host)
      hasHost = true
    }
    return out
  }

  override dispatch(
    opts: Dispatcher.DispatchOptions,
    handler: Dispatcher.DispatchHandler
  ): boolean {
    const origin = String(opts.origin || '')
    const isHttpTarget = origin.toLowerCase().startsWith('http://')
    if (!isHttpTarget) {
      return this.tunnelAgent.dispatch(opts, handler)
    }

    // Explicit delegating handler preserves receiver identity (including ES #private fields)
    // and relies on undici's controller.abort(authErr) to fire onResponseError exactly once.
    const wrappedHandler: Dispatcher.DispatchHandler = {
      onRequestStart:
        typeof handler.onRequestStart === 'function'
          ? (controller, context) => handler.onRequestStart!.call(handler, controller, context)
          : undefined,
      onRequestUpgrade:
        typeof handler.onRequestUpgrade === 'function'
          ? (controller, statusCode, headers, socket) =>
              handler.onRequestUpgrade!.call(handler, controller, statusCode, headers, socket)
          : undefined,
      onResponseStart:
        typeof handler.onResponseStart === 'function'
          ? (controller, statusCode, rawHeaders, statusMessage) => {
              if (statusCode === 407) {
                const authErr = new undiciErrors.InvalidArgumentError('Proxy Authentication Required (407)')
                controller.abort(authErr)
                return
              }
              handler.onResponseStart!.call(handler, controller, statusCode, rawHeaders, statusMessage)
            }
          : (controller, statusCode) => {
              if (statusCode === 407) {
                const authErr = new undiciErrors.InvalidArgumentError('Proxy Authentication Required (407)')
                controller.abort(authErr)
              }
            },
      onResponseData:
        typeof handler.onResponseData === 'function'
          ? (controller, chunk) => handler.onResponseData!.call(handler, controller, chunk)
          : undefined,
      onResponseEnd:
        typeof handler.onResponseEnd === 'function'
          ? (controller, trailers) => handler.onResponseEnd!.call(handler, controller, trailers)
          : undefined,
      onResponseError:
        typeof handler.onResponseError === 'function'
          ? (controller, error) => handler.onResponseError!.call(handler, controller, error)
          : undefined,
      onResponseStarted:
        typeof handler.onResponseStarted === 'function'
          ? () => handler.onResponseStarted!.call(handler)
          : undefined,
      onBodySent:
        typeof handler.onBodySent === 'function'
          ? (chunk) => handler.onBodySent!.call(handler, chunk)
          : undefined,
      onRequestSent:
        typeof handler.onRequestSent === 'function'
          ? () => handler.onRequestSent!.call(handler)
          : undefined
    }

    const rawPath = opts.path || '/'
    if (/^https?:\/\//i.test(rawPath)) {
      const pathOrigin = new URL(rawPath).origin
      const targetOrigin = new URL(origin).origin
      if (pathOrigin !== targetOrigin) {
        throw new undiciErrors.InvalidArgumentError('Proxy request path origin does not match target origin')
      }
    }
    const rewritten: Dispatcher.DispatchOptions = {
      ...opts,
      path: /^https?:\/\//i.test(rawPath) ? rawPath : `${origin}${rawPath}`,
      headers: this.rewriteHeaders(origin, opts.headers),
      ...(this.proxyServername ? { servername: this.proxyServername } : {})
    }
    return this.httpPool.dispatch(rewritten, wrappedHandler)
  }

  override close(): Promise<void>
  override close(callback: () => void): void
  override close(callback?: () => void): Promise<void> | void {
    const p = Promise.all([this.httpPool.close(), this.tunnelAgent.close()]).then(() => undefined)
    if (callback) {
      void p.then(callback, callback)
      return
    }
    return p
  }

  override destroy(): Promise<void>
  override destroy(err: Error | null): Promise<void>
  override destroy(callback: () => void): void
  override destroy(err: Error | null, callback: () => void): void
  override destroy(
    errOrCb?: Error | null | (() => void),
    maybeCb?: () => void
  ): Promise<void> | void {
    const err = typeof errOrCb === 'function' ? null : (errOrCb ?? null)
    const cb = typeof errOrCb === 'function' ? errOrCb : maybeCb
    const p = Promise.all([this.httpPool.destroy(err), this.tunnelAgent.destroy(err)]).then(
      () => undefined
    )
    if (cb) {
      void p.then(cb, cb)
      return
    }
    return p
  }
}

function buildProxyDispatcher(
  config: ProxyConfig,
  lane?: NetworkLane,
  bindingMode: NetworkBindingMode = activeBindingMode
): Dispatcher {
  const isSocks = config.scheme === 'socks5' || config.scheme === 'socks5h'
  // undici Socks5ProxyAgent sends ATYP=0x03 (DOMAIN) for hostnames (remote DNS).
  const uri =
    config.scheme === 'socks5h' ? config.url.replace(/^socks5h:/i, 'socks5:') : config.url

  const isLoopback = isLoopbackHost(config.host)
  const shouldBind = !isLoopback && isLaneBindingRequested(lane)

  const proxyConnector = shouldBind
    ? makeLaneConnector({
        cacheId: lane?.id || 'proxy',
        device: lane?.interfaceName,
        interfaceIndex: lane?.interfaceIndex,
        localAddress: lane?.localAddress,
        ipv6Address: lane?.ipv6Address,
        family: lane?.family,
        mode: bindingMode
      })
    : undefined

  if (isSocks) {
    return new Socks5ProxyAgent(uri, {
      connectTimeout: CONNECT_TIMEOUT_MS,
      ...(proxyConnector ? { connect: proxyConnector } : {}),
      requestTls: { allowH2: false, timeout: CONNECT_TIMEOUT_MS }
    })
  }

  if (proxyConnector) {
    return new BoundHttpProxyDispatcher(config, proxyConnector)
  }

  return new ProxyAgent({
    uri,
    proxyTunnel: false,
    connectTimeout: CONNECT_TIMEOUT_MS,
    requestTls: { allowH2: false, timeout: CONNECT_TIMEOUT_MS }
  })
}

function buildDirectAgent(target: {
  cacheId: string
  device?: string
  interfaceIndex?: number
  localAddress?: string
  ipv6Address?: string
  family?: 4 | 6
  mode?: NetworkBindingMode
}): Agent {
  const connector = makeLaneConnector({
    ...target,
    mode: target.mode ?? activeBindingMode
  })
  return new Agent({
    connect: connector,
    connections: 64,
    keepAliveTimeout: 10_000,
    keepAliveMaxTimeout: 60_000
  })
}

export function configureProxy(value: string): ProxyConfig | null {
  const parsed = parseProxy(value)
  const next = parsed.ok ? parsed.proxy : null
  const nextUrl = next?.url ?? ''
  if (nextUrl === activeUrl) return activeProxy

  const previous = activeAgent
  activeProxy = next
  activeUrl = nextUrl
  activeAgent = null
  if (previous) void previous.destroy().catch(() => undefined)
  return activeProxy
}

/**
 * undici intercepts HTTP 407 before returning a Response:
 * - HTTP proxy mode throws InvalidArgumentError('Proxy Authentication Required (407)')
 * - HTTPS CONNECT tunneling throws RequestAbortedError('Proxy response (407) !== 200 when HTTP Tunneling')
 * Walk err.cause as well because undiciFetch wraps dispatcher errors in TypeError('fetch failed').
 */
export function isProxyAuthError(err: unknown): boolean {
  let current: unknown = err
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const message = (current as { message?: unknown }).message
    if (typeof message === 'string') {
      if (
        message.includes('Proxy Authentication Required (407)') ||
        /Proxy response \(407\)/i.test(message)
      ) {
        return true
      }
    }
    current = (current as { cause?: unknown }).cause
  }
  return false
}

export function currentProxy(): ProxyConfig | null {
  return activeProxy
}

function dispatcher(): Dispatcher {
  if (!activeProxy) throw new Error('No proxy is configured.')
  if (!activeAgent) {
    activeAgent = buildProxyDispatcher(activeProxy) as ProxyAgent
  }
  return activeAgent
}

export async function proxiedFetch(
  input: string | URL,
  init: RequestInit = {}
): Promise<Response> {
  if (!activeProxy) return fetch(input, init)
  const response = await undiciFetch(input, {
    ...(init as Record<string, unknown>),
    dispatcher: dispatcher()
  } as Parameters<typeof undiciFetch>[1])
  return response as unknown as Response
}

function adapterAgent(localAddress: string): Agent {
  let agent = adapterAgents.get(localAddress)
  if (!agent) {
    const ipVer = isIP(localAddress)
    agent = buildDirectAgent({
      cacheId: `adapter:${localAddress}`,
      device: findDeviceByAddress(localAddress),
      localAddress,
      family: ipVer === 4 || ipVer === 6 ? ipVer : undefined
    })
    adapterAgents.set(localAddress, agent)
  }
  return agent
}

export async function destroyAdapterAgent(localAddress: string): Promise<void> {
  const agent = adapterAgents.get(localAddress)
  if (!agent) return
  adapterAgents.delete(localAddress)
  await agent.destroy().catch(() => undefined)
}

function laneSignature(lane: NetworkLane, bindingMode: NetworkBindingMode = activeBindingMode): string {
  return JSON.stringify({
    kind: lane.kind,
    proxyUrl: lane.proxyUrl || '',
    interfaceName: lane.interfaceName || '',
    interfaceIndex: lane.interfaceIndex || 0,
    localAddress: lane.localAddress || '',
    ipv6Address: lane.ipv6Address || '',
    family: lane.family || 0,
    bindingMode
  })
}

function createLaneDispatcher(
  lane: NetworkLane,
  mode: NetworkBindingMode,
  cacheId: string
): Dispatcher {
  if (lane.kind === 'proxy') {
    const parsed = parseProxy(lane.proxyUrl)
    if (!parsed.ok || !parsed.proxy) {
      throw new Error(`Invalid proxy URL for lane "${lane.label}"`)
    }
    return buildProxyDispatcher(parsed.proxy, lane, mode)
  }
  return buildDirectAgent({
    cacheId,
    device: lane.interfaceName,
    interfaceIndex: lane.interfaceIndex,
    localAddress: lane.localAddress,
    ipv6Address: lane.ipv6Address,
    family: lane.family,
    mode
  })
}

/** Create an isolated one-shot dispatcher (e.g. for Test Lanes) without touching live pools. */
export function createEphemeralLaneDispatcher(
  lane: NetworkLane,
  bindingModeOverride?: NetworkBindingMode
): Dispatcher {
  const mode = bindingModeOverride ?? activeBindingMode
  return createLaneDispatcher(lane, mode, `ephemeral:${lane.id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`)
}

export function getLaneDispatcherSignature(laneId: string): string | undefined {
  return laneDispatchers.get(laneId)?.signature
}

function getLaneDispatcher(lane: NetworkLane, bindingMode?: NetworkBindingMode): Dispatcher {
  const mode = bindingMode ?? activeBindingMode
  const sig = laneSignature(lane, mode)
  const key = bindingMode && bindingMode !== activeBindingMode ? `${lane.id}@${mode}` : lane.id
  const existing = laneDispatchers.get(key)
  if (existing && existing.signature === sig) {
    return existing.dispatcher
  }
  if (existing) {
    laneDispatchers.delete(key)
    void existing.dispatcher.destroy().catch(() => undefined)
  }

  const created = createLaneDispatcher(lane, mode, key)
  laneDispatchers.set(key, { baseId: lane.id, signature: sig, dispatcher: created })
  return created
}

export async function destroyLaneDispatcher(laneId: string): Promise<void> {
  const toDestroy: Promise<void>[] = []
  for (const [key, entry] of laneDispatchers) {
    if (entry.baseId === laneId || key === laneId) {
      laneDispatchers.delete(key)
      toDestroy.push(entry.dispatcher.destroy().catch(() => undefined))
    }
  }
  if (toDestroy.length) await Promise.allSettled(toDestroy)
}

/** Destroy every cached lane dispatcher and route entry (used on OS sleep/wake). */
export async function resetAllLanePools(): Promise<void> {
  clearRouteMemory()
  const entries = [...laneDispatchers.values()]
  laneDispatchers.clear()
  const adapters = [...adapterAgents.values()]
  adapterAgents.clear()
  await Promise.allSettled([...entries.map((e) => e.dispatcher.destroy()), ...adapters.map((a) => a.destroy())])
}

/** Destroy every lane dispatcher (direct OR proxy) whose bound localAddress, ipv6Address, or interfaceIndex no longer matches current OS state. */
export async function syncLaneDispatchers(
  activeAddressesById: ReadonlyMap<string, string | undefined>,
  activeIndexesById?: ReadonlyMap<string, number | undefined>,
  activeIpv6ById?: ReadonlyMap<string, string | undefined>
): Promise<void> {
  const activeValues = new Set([...activeAddressesById.values()].filter(Boolean) as string[])
  const toDestroy: Promise<void>[] = []
  for (const [key, entry] of laneDispatchers) {
    try {
      const parsed = JSON.parse(entry.signature) as {
        kind: string
        proxyUrl?: string
        interfaceName?: string
        localAddress?: string
        ipv6Address?: string
        interfaceIndex?: number
      }
      if (!parsed.localAddress && !parsed.ipv6Address && !parsed.interfaceIndex) continue
      // Match stable lane IDs strictly: never let a different device reuse a vanished `usb:` serial's dispatcher.
      const lookupKey = (): string | undefined => {
        if (parsed.kind === 'proxy') {
          if (parsed.interfaceName) return parsed.interfaceName
          if (activeAddressesById.has(entry.baseId)) return entry.baseId
          return undefined
        }
        if (activeAddressesById.has(entry.baseId)) return entry.baseId
        if (!entry.baseId.startsWith('usb:') && parsed.interfaceName && activeAddressesById.has(parsed.interfaceName)) {
          return parsed.interfaceName
        }
        return undefined
      }
      const matchId = lookupKey()
      const current = matchId ? activeAddressesById.get(matchId) : undefined
      const currentV6 = matchId ? activeIpv6ById?.get(matchId) : undefined
      const currentIdx = matchId ? activeIndexesById?.get(matchId) : undefined
      const idxChanged =
        activeIndexesById !== undefined &&
        !!parsed.interfaceIndex &&
        (!currentIdx || parsed.interfaceIndex !== currentIdx)
      const v6Changed =
        activeIpv6ById !== undefined &&
        (parsed.ipv6Address || '') !== (currentV6 || '')
      const proxyAddrOnlyStillActive =
        parsed.kind === 'proxy' &&
        !parsed.interfaceName &&
        !parsed.interfaceIndex &&
        !!parsed.localAddress &&
        activeValues.has(parsed.localAddress)
      if (
        (!proxyAddrOnlyStillActive && !current) ||
        (current && parsed.localAddress && current !== parsed.localAddress) ||
        idxChanged ||
        v6Changed
      ) {
        laneDispatchers.delete(key)
        clearAdapterDnsCache()
        for (const rk of [...lastGoodRoute.keys()]) {
          if (rk.startsWith(`${key}|`)) lastGoodRoute.delete(rk)
        }
        toDestroy.push(entry.dispatcher.destroy().catch(() => undefined))
      }
    } catch {
      /* ignore */
    }
  }
  for (const [addr, agent] of adapterAgents) {
    if (!activeValues.has(addr)) {
      adapterAgents.delete(addr)
      for (const rk of [...lastGoodRoute.keys()]) {
        if (rk.startsWith(`adapter:${addr}|`)) lastGoodRoute.delete(rk)
      }
      toDestroy.push(agent.destroy().catch(() => undefined))
    }
  }
  if (toDestroy.length) await Promise.allSettled(toDestroy)
}

/** Fetch a request through an explicit caller-owned Dispatcher (e.g. ephemeral Test Lanes probe). */
export async function fetchWithDispatcher(
  input: string | URL,
  init: RequestInit,
  dispatcher: Dispatcher
): Promise<Response> {
  const response = await undiciFetch(input, {
    ...(init as Record<string, unknown>),
    dispatcher
  } as Parameters<typeof undiciFetch>[1])
  return response as unknown as Response
}

/** Fetch a request strictly through an explicit NetworkLane's isolated dispatcher. */
export async function fetchFromLane(
  input: string | URL,
  init: RequestInit,
  lane: NetworkLane,
  bindingModeOverride?: NetworkBindingMode
): Promise<Response> {
  return fetchWithDispatcher(input, init, getLaneDispatcher(lane, bindingModeOverride))
}

/**
 * Legacy helper: fetch a segment through a specific local IPv4/IPv6 address.
 * A global proxy wins when called directly without explicit NetworkLanes.
 */
export async function fetchFromAdapter(
  input: string | URL,
  init: RequestInit,
  localAddress: string
): Promise<Response> {
  if (activeProxy) return proxiedFetch(input, init)
  const response = await undiciFetch(input, {
    ...(init as Record<string, unknown>),
    dispatcher: adapterAgent(localAddress)
  } as Parameters<typeof undiciFetch>[1])
  return response as unknown as Response
}

export async function disposeProxy(): Promise<void> {
  clearRouteMemory()
  const previous = activeAgent
  activeProxy = null
  activeUrl = ''
  activeAgent = null
  if (previous) await previous.destroy().catch(() => undefined)
  const agents = [...adapterAgents.values()]
  adapterAgents.clear()
  const lanes = [...laneDispatchers.values()].map((e) => e.dispatcher)
  laneDispatchers.clear()
  await Promise.allSettled([...agents, ...lanes].map((agent) => agent.destroy()))
}
