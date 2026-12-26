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
import { isLoopbackHost } from '@shared/network'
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

function cacheGoodRoute(cacheKey: string, address: string, family: 4 | 6): void {
  const now = Date.now()
  if (lastGoodRoute.size >= MAX_ROUTE_CACHE_ENTRIES && !lastGoodRoute.has(cacheKey)) {
    for (const [k, v] of lastGoodRoute) {
      if (now - v.at >= ROUTE_CACHE_TTL_MS) lastGoodRoute.delete(k)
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
        const hasTarget = !!(lane.interfaceName || lane.localAddress)
        if (hasTarget && bindingMode === 'strict' && cap.supported) return 'os-bound'
        if (hasTarget && lane.localAddress) return 'source-ip'
      }
    }
    return 'proxy-tunnel'
  }
  const hasTarget = !!(lane.interfaceName || lane.localAddress)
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

async function resolveWithAdapterDns(
  hostname: string,
  servers: readonly string[],
  preferredFamily?: 4 | 6,
  localIpv4?: string,
  localIpv6?: string
): Promise<LookupEntry[] | null> {
  const valid = servers.filter((s) => isIP(s) === 4 || isIP(s) === 6)
  if (valid.length === 0) return null
  const localAddrs = [
    ...(localIpv4 && isIP(localIpv4) === 4 ? [localIpv4] : []),
    ...(localIpv6 && isIP(localIpv6) === 6 ? [localIpv6] : [])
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
    const v4 = localIpv4 && isIP(localIpv4) === 4 ? localIpv4 : undefined
    const v6 = localIpv6 && isIP(localIpv6) === 6 ? localIpv6 : undefined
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
  mode: NetworkBindingMode = activeBindingMode
): Promise<LookupEntry[]> {
  const ipVer = isIP(hostname)
  if (ipVer === 4 || ipVer === 6) {
    return [{ address: hostname, family: ipVer }]
  }

  // Prefer the adapter's own DHCP DNS servers when known (prevents leaking DNS across ISPs).
  if (dnsServers && dnsServers.length > 0) {
    const adapterHits = await resolveWithAdapterDns(
      hostname,
      dnsServers,
      preferredFamily,
      localIpv4,
      localIpv6
    )
    if (adapterHits && adapterHits.length > 0) return adapterHits
    // Strict mode: never silently fall back to OS global dns.lookup() when explicit adapter
    // DNS servers were configured and failed (prevents cross-ISP / outside-VPN DNS leaks).
    if (mode === 'strict' && (localIpv4 || localIpv6)) {
      throw new Error(`Adapter DNS lookup failed for ${hostname} (strict mode blocked system fallback)`)
    }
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
  const validCached =
    cached && Date.now() - cached.at < ROUTE_CACHE_TTL_MS ? cached.address : null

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

/**
 * Race TCP candidates using Happy Eyeballs (250ms stagger) through `openBoundSocket`.
 * Destroys all losing sockets immediately on first connect and caches the winner.
 */
async function connectHappyEyeballs(params: {
  cacheKey: string
  hostname: string
  port: number
  device?: string
  interfaceIndex?: number
  localAddress?: string
  ipv6Address?: string
  preferredFamily?: 4 | 6
  dnsServers?: readonly string[]
  mode: NetworkBindingMode
  timeoutMs: number
}): Promise<{ socket: Socket; address: string; family: 4 | 6 }> {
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
    params.mode
  )
  const localForFamily = (fam: 4 | 6): string | undefined => {
    if (fam === 6) {
      if (params.ipv6Address && isIP(params.ipv6Address) === 6) return params.ipv6Address
      if (params.localAddress && isIP(params.localAddress) === 6) return params.localAddress
      return undefined
    }
    if (params.localAddress && isIP(params.localAddress) === 4) return params.localAddress
    return undefined
  }
  // In source-ip mode, refuse to dial a family without a matching localAddress so traffic
  // can never silently escape unbound over the OS default interface.
  const filteredRaw =
    params.mode === 'source-ip' && (params.localAddress || params.ipv6Address)
      ? raw.filter((c) => !!localForFamily(c.family))
      : raw
  if (filteredRaw.length === 0) {
    throw new Error(
      `No bound ${params.preferredFamily === 6 ? 'IPv6' : 'matching-family'} source address on adapter for ${params.hostname}`
    )
  }
  const candidates = orderCandidates(params.cacheKey, filteredRaw)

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
          localAddress: localForFamily(candidate.family),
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
          launch(index + 1)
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
          launch(index + 1)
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
        if (!isLoopbackHost(candidate.address)) {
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

function upgradeTls(
  rawSocket: Socket,
  hostOrServername: string | undefined,
  timeoutMs: number
): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      tlsSock.destroy()
      reject(new Error(`TLS handshake timed out for ${hostOrServername || 'host'}`))
    }, timeoutMs)

    const cleanHost = hostOrServername ? hostOrServername.replace(/^\[|\]$/g, '') : undefined
    const isIpLiteral = !!cleanHost && isIP(cleanHost) !== 0
    // Pass `host` for IP literals while omitting `servername` (RFC 6066 forbids IP in SNI)
    // so Node's checkServerIdentity validates IP Subject Alternative Names properly.
    const tlsSock = tlsConnect({
      socket: rawSocket,
      ...(cleanHost ? { host: cleanHost } : {}),
      servername: cleanHost && !isIpLiteral ? cleanHost : undefined,
      ALPNProtocols: ['http/1.1']
    })

    const onError = (err: Error): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      tlsSock.destroy()
      reject(err)
    }
    const onSecure = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      tlsSock.removeListener('error', onError)
      resolve(tlsSock)
    }

    tlsSock.once('error', onError)
    tlsSock.once('secureConnect', onSecure)
  })
}

/** Build an `undici` connector bound strictly to a lane's interface (when non-loopback). */
function makeLaneConnector(target: {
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

    const device = target.device || (target.localAddress ? findDeviceByAddress(target.localAddress) : undefined)
    const family: 4 | 6 | undefined =
      target.family && !(target.ipv6Address && target.localAddress)
        ? target.family
        : target.localAddress && !target.ipv6Address && (isIP(target.localAddress) === 4 || isIP(target.localAddress) === 6)
          ? (isIP(target.localAddress) as 4 | 6)
          : undefined
    const dnsServers =
      (adapterDnsLookup &&
        ((device && adapterDnsLookup(device)) || adapterDnsLookup(target.cacheId))) ||
      undefined

    void probeDeviceBinding()
      .then(() =>
        connectHappyEyeballs({
          cacheKey: `${target.cacheId}|${rawHost}:${port}`,
          hostname: rawHost,
          port,
          device,
          interfaceIndex: target.interfaceIndex,
          localAddress: target.localAddress,
          ipv6Address: target.ipv6Address,
          preferredFamily: family,
          dnsServers,
          mode: target.mode,
          timeoutMs: CONNECT_TIMEOUT_MS
        })
      )
      .then(async ({ socket }) => {
        if (options.protocol === 'https:') {
          const servername = options.servername || rawHost
          const tlsSock = await upgradeTls(socket, servername, CONNECT_TIMEOUT_MS)
          callback(null, tlsSock)
        } else {
          callback(null, socket)
        }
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
    this.proxyServername = parsed.protocol === 'https:' ? parsed.hostname : undefined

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

  private hasHostHeader(headers: Dispatcher.DispatchOptions['headers']): boolean {
    if (!headers) return false
    if (Array.isArray(headers)) {
      for (let i = 0; i < headers.length; i += 2) {
        if (String(headers[i]).toLowerCase() === 'host') return true
      }
      return false
    }
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === 'host') return true
    }
    return false
  }

  private rewriteHeaders(
    origin: string,
    headers: Dispatcher.DispatchOptions['headers']
  ): Record<string, string | string[] | undefined> {
    const out: Record<string, string | string[] | undefined> = {}
    if (Array.isArray(headers)) {
      for (let i = 0; i < headers.length; i += 2) {
        out[String(headers[i])] = headers[i + 1]
      }
    } else if (headers && typeof headers === 'object') {
      Object.assign(out, headers)
    }
    if (this.proxyAuthHeader) out['proxy-authorization'] = this.proxyAuthHeader
    if (!this.hasHostHeader(headers)) {
      out.host = new URL(origin).host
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

    const wrappedHandler: Dispatcher.DispatchHandler = Object.create(handler)
    const origOnStart = handler.onResponseStart
    if (typeof origOnStart === 'function') {
      wrappedHandler.onResponseStart = function (controller, statusCode, rawHeaders, statusMessage) {
        if (statusCode === 407) {
          if (typeof handler.onResponseError === 'function') {
            handler.onResponseError(
              controller,
              new undiciErrors.InvalidArgumentError('Proxy Authentication Required (407)')
            )
          }
          return
        }
        origOnStart.call(handler, controller, statusCode, rawHeaders, statusMessage)
      }
    }

    const path = opts.path || '/'
    const rewritten: Dispatcher.DispatchOptions = {
      ...opts,
      path: /^https?:\/\//i.test(path) ? path : `${origin}${path}`,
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
  const shouldBind =
    !isLoopback && !!(lane?.interfaceName || lane?.localAddress)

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

  let created: Dispatcher
  if (lane.kind === 'proxy') {
    const parsed = parseProxy(lane.proxyUrl)
    if (!parsed.ok || !parsed.proxy) {
      throw new Error(`Invalid proxy URL for lane "${lane.label}"`)
    }
    created = buildProxyDispatcher(parsed.proxy, lane, mode)
  } else {
    created = buildDirectAgent({
      cacheId: key,
      device: lane.interfaceName,
      interfaceIndex: lane.interfaceIndex,
      localAddress: lane.localAddress,
      ipv6Address: lane.ipv6Address,
      family: lane.family,
      mode
    })
  }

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
      if (!parsed.localAddress && !parsed.ipv6Address) continue
      const matchId =
        parsed.kind === 'proxy'
          ? parsed.interfaceName || entry.baseId
          : entry.baseId
      const current = activeAddressesById.get(matchId)
      const currentV6 = activeIpv6ById?.get(matchId)
      const currentIdx = activeIndexesById?.get(matchId)
      const idxChanged =
        parsed.interfaceIndex &&
        currentIdx &&
        parsed.interfaceIndex !== currentIdx
      const v6Changed =
        activeIpv6ById !== undefined &&
        (parsed.ipv6Address || '') !== (currentV6 || '')
      if (!current || (parsed.localAddress && current !== parsed.localAddress) || idxChanged || v6Changed) {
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

/** Fetch a request strictly through an explicit NetworkLane's isolated dispatcher. */
export async function fetchFromLane(
  input: string | URL,
  init: RequestInit,
  lane: NetworkLane,
  bindingModeOverride?: NetworkBindingMode
): Promise<Response> {
  const response = await undiciFetch(input, {
    ...(init as Record<string, unknown>),
    dispatcher: getLaneDispatcher(lane, bindingModeOverride)
  } as Parameters<typeof undiciFetch>[1])
  return response as unknown as Response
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
