import type {
  LaneQuotaPeriod,
  NetworkBindingMode,
  NetworkLane,
  NetworkTransport,
  VpnMultiNetworkPolicy
} from './types'
import { parseProxy, proxyEndpoint } from './proxy'
import { timeToMinutes, validTime } from './queues'

export const DEFAULT_OFFPEAK_START = '02:00'
export const DEFAULT_OFFPEAK_END = '07:00'

/**
 * Returns true when local wall-clock time at `now` falls inside `[startHHMM, endHHMM)`.
 * Overnight ranges (e.g. `23:00` -> `06:00`) wrap past midnight automatically.
 * Equal start and end returns `false` to prevent accidental 24-hour exemption.
 */
export function isInOffPeakWindow(
  now: number,
  startHHMM = DEFAULT_OFFPEAK_START,
  endHHMM = DEFAULT_OFFPEAK_END
): boolean {
  const start = timeToMinutes(validTime(startHHMM, DEFAULT_OFFPEAK_START))
  const end = timeToMinutes(validTime(endHHMM, DEFAULT_OFFPEAK_END))
  if (start === end) return false
  const d = new Date(now)
  const mins = d.getHours() * 60 + d.getMinutes()
  return start < end ? mins >= start && mins < end : mins >= start || mins < end
}

/** Returns true when a lane has off-peak night exemption enabled AND `now` is inside its window. */
export function isLaneOffPeak(
  lane:
    | Pick<NetworkLane, 'quotaOffPeakEnabled' | 'quotaOffPeakStart' | 'quotaOffPeakEnd'>
    | undefined
    | null,
  now = Date.now()
): boolean {
  if (!lane || lane.quotaOffPeakEnabled !== true) return false
  return isInOffPeakWindow(
    now,
    lane.quotaOffPeakStart || DEFAULT_OFFPEAK_START,
    lane.quotaOffPeakEnd || DEFAULT_OFFPEAK_END
  )
}

const VALID_TRANSPORTS: ReadonlySet<NetworkTransport> = new Set([
  'physical',
  'vpn',
  'cellular',
  'unknown'
])

const IPV4_PART_RE = /^(0|[1-9]\d{0,2})$/
const IPV6_HEXTET_RE = /^[0-9a-f]{1,4}$/i

/** Parse a strict canonical dotted-decimal IPv4 literal into 4 octets. */
export function parseIpv4Bytes(raw: string): [number, number, number, number] | null {
  const parts = raw.split('.')
  if (parts.length !== 4) return null
  const out: number[] = []
  for (const part of parts) {
    if (!IPV4_PART_RE.test(part)) return null
    const n = Number(part)
    if (n < 0 || n > 255) return null
    out.push(n)
  }
  return [out[0], out[1], out[2], out[3]]
}

/** Parse a strict RFC 4291 IPv6 literal (without brackets or zone ID) into 8 16-bit hextets. */
export function parseIpv6Hextets(raw: string): number[] | null {
  if (!raw || !raw.includes(':') || raw.includes('%') || raw.includes('[') || raw.includes(']')) {
    return null
  }
  const halves = raw.split('::')
  if (halves.length > 2) return null

  const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
    if (side === '') return []
    const tokens = side.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]
      if (!tok) return null
      if (tok.includes('.')) {
        if (!allowIpv4Tail || i !== tokens.length - 1) return null
        const v4 = parseIpv4Bytes(tok)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!IPV6_HEXTET_RE.test(tok)) return null
        out.push(parseInt(tok, 16))
      }
    }
    return out
  }

  if (halves.length === 1) {
    const full = parseSide(halves[0], true)
    return full && full.length === 8 ? full : null
  }

  const left = parseSide(halves[0], false)
  const right = parseSide(halves[1], true)
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

/** True when the host is `localhost`, IPv4 127.0.0.0/8, IPv6 ::1, or IPv4-mapped IPv6 loopback. */
export function isLoopbackHost(rawHost: string | null | undefined): boolean {
  if (!rawHost) return false
  let host = rawHost.trim().toLowerCase()
  if (!host) return false
  const bracketed = host.startsWith('[') || host.endsWith(']')
  if (bracketed) {
    if (!(host.startsWith('[') && host.endsWith(']'))) return false
    const inner = host.slice(1, -1)
    if (!inner || inner.includes('[') || inner.includes(']')) return false
    const v6 = parseIpv6Hextets(inner)
    if (!v6) return false
    return isLoopbackHextets(v6)
  }
  if (host === 'localhost') return true
  const v4 = parseIpv4Bytes(host)
  if (v4) return v4[0] === 127
  const v6 = parseIpv6Hextets(host)
  return v6 ? isLoopbackHextets(v6) : false
}

function isLoopbackHextets(v6: number[]): boolean {
  const isV6Loopback =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 1
  if (isV6Loopback) return true
  const isV4MappedLoopback =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0xffff &&
    (v6[6] >>> 8) === 127
  return isV4MappedLoopback
}

/** Compute IPv4 CIDR network address (e.g. 192.168.1.0/24) without Node imports. */
export function ipv4Subnet(address: string, netmask: string): string | undefined {
  const aParts = parseIpv4Bytes(address.trim())
  const mParts = parseIpv4Bytes(netmask.trim())
  if (!aParts || !mParts) return undefined
  const masked = aParts.map((oct, i) => oct & mParts[i])
  let prefix = 0
  let seenZero = false
  for (const oct of mParts) {
    for (let bit = 7; bit >= 0; bit--) {
      const set = (oct & (1 << bit)) !== 0
      if (set) {
        if (seenZero) return undefined
        prefix++
      } else {
        seenZero = true
      }
    }
  }
  return `${masked.join('.')}/${prefix}`
}

/** Safe display label for a proxy lane without exposing credentials (even on malformed URLs). */
export function proxyLaneLabel(proxyUrl: string): string {
  const parsed = parseProxy(proxyUrl)
  if (parsed.ok && parsed.proxy) return proxyEndpoint(parsed.proxy)
  const raw = typeof proxyUrl === 'string' ? proxyUrl.trim() : ''
  if (!raw) return 'Proxy'
  // Find the last '@' BEFORE splitting path/query/fragment so unencoded '/', '?', or '#'
  // inside a password cannot bypass redaction, and drop any trailing query/fragment tokens.
  const schemeIdx = raw.indexOf('://')
  const scheme = schemeIdx >= 0 ? raw.slice(0, schemeIdx + 3) : ''
  const rest = schemeIdx >= 0 ? raw.slice(schemeIdx + 3) : raw
  const atIdx = rest.lastIndexOf('@')
  const withoutAuth = atIdx >= 0 ? rest.slice(atIdx + 1) : rest
  const cleaned = withoutAuth.replace(/[?#].*$/, '')
  if (!cleaned) return 'Proxy'
  return `${scheme}${cleaned}`.slice(0, 80)
}

/**
 * Sanitize persisted NetworkLane[] and migrate a legacy single global `proxy` URL
 * into an initial proxy lane when no proxy lanes have been configured yet.
 */
export function normalizeNetworkLanes(
  raw: unknown,
  legacyProxy?: string
): NetworkLane[] {
  const out: NetworkLane[] = []
  const seenIds = new Set<string>()

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const entry = item as Partial<NetworkLane>
      const id = typeof entry.id === 'string' ? entry.id.trim() : ''
      if (!id || seenIds.has(id)) continue
      const kind = entry.kind === 'proxy' ? 'proxy' : 'direct'
      const transport: NetworkTransport =
        entry.transport && VALID_TRANSPORTS.has(entry.transport)
          ? entry.transport
          : kind === 'proxy'
            ? 'unknown'
            : 'physical'

      let proxyUrl: string | undefined
      if (kind === 'proxy') {
        const parsed = parseProxy(typeof entry.proxyUrl === 'string' ? entry.proxyUrl : '')
        if (!parsed.ok || !parsed.proxy) continue
        proxyUrl = parsed.proxy.url
      }

      const maxSpeedBps =
        typeof entry.maxSpeedBps === 'number' && Number.isFinite(entry.maxSpeedBps) && entry.maxSpeedBps > 0
          ? Math.floor(entry.maxSpeedBps)
          : 0
      const maxBytesPerTask =
        typeof entry.maxBytesPerTask === 'number' &&
        Number.isFinite(entry.maxBytesPerTask) &&
        entry.maxBytesPerTask > 0
          ? Math.floor(entry.maxBytesPerTask)
          : 0
      const quotaLimitBytes =
        typeof entry.quotaLimitBytes === 'number' &&
        Number.isFinite(entry.quotaLimitBytes) &&
        entry.quotaLimitBytes > 0
          ? Math.floor(entry.quotaLimitBytes)
          : 0
      const quotaPeriod: LaneQuotaPeriod =
        entry.quotaPeriod === 'daily' || entry.quotaPeriod === 'weekly' || entry.quotaPeriod === 'monthly'
          ? entry.quotaPeriod
          : 'monthly'
      const quotaResetDay =
        typeof entry.quotaResetDay === 'number' &&
        Number.isInteger(entry.quotaResetDay) &&
        entry.quotaResetDay >= 1 &&
        entry.quotaResetDay <= 31
          ? entry.quotaResetDay
          : 1

      seenIds.add(id)
      out.push({
        id,
        kind,
        transport,
        label:
          typeof entry.label === 'string' && entry.label.trim()
            ? entry.label.trim().slice(0, 80)
            : kind === 'proxy' && proxyUrl
              ? proxyLaneLabel(proxyUrl)
              : typeof entry.interfaceName === 'string' && entry.interfaceName.trim()
                ? entry.interfaceName.trim()
                : id,
        enabled: entry.enabled !== false,
        interfaceName:
          typeof entry.interfaceName === 'string' && entry.interfaceName.trim()
            ? entry.interfaceName.trim()
            : undefined,
        interfaceIndex:
          typeof entry.interfaceIndex === 'number' &&
          Number.isInteger(entry.interfaceIndex) &&
          entry.interfaceIndex > 0
            ? entry.interfaceIndex
            : undefined,
        localAddress:
          typeof entry.localAddress === 'string' && entry.localAddress.trim()
            ? entry.localAddress.trim()
            : undefined,
        family: entry.family === 4 || entry.family === 6 ? entry.family : undefined,
        proxyUrl,
        metered: entry.metered === true,
        phone: typeof entry.phone === 'boolean' ? entry.phone : undefined,
        maxSpeedBps,
        maxBytesPerTask,
        quotaLimitBytes: quotaLimitBytes > 0 ? quotaLimitBytes : undefined,
        // Preserve chosen period, billing reset day, and off-peak window even while quotaLimitBytes is 0
        // so clearing the input to type a new limit never snaps the user's dropdown back.
        quotaPeriod,
        quotaResetDay: quotaResetDay > 1 ? quotaResetDay : undefined,
        ...(entry.quotaOffPeakEnabled === true
          ? {
              quotaOffPeakEnabled: true,
              quotaOffPeakStart: validTime(entry.quotaOffPeakStart, DEFAULT_OFFPEAK_START),
              quotaOffPeakEnd: validTime(entry.quotaOffPeakEnd, DEFAULT_OFFPEAK_END)
            }
          : entry.quotaOffPeakStart || entry.quotaOffPeakEnd
            ? {
                quotaOffPeakEnabled: false,
                quotaOffPeakStart: validTime(entry.quotaOffPeakStart, DEFAULT_OFFPEAK_START),
                quotaOffPeakEnd: validTime(entry.quotaOffPeakEnd, DEFAULT_OFFPEAK_END)
              }
            : {})
      })
    }
  }

  // One-time seamless migration: if the user already has a legacy global proxy and
  // zero saved proxy lanes, expose it as a disabled-safe or enabled proxy lane
  // only if they explicitly configure multi-network lanes (keep existing global proxy behavior intact).
  if (!out.some((l) => l.kind === 'proxy') && legacyProxy) {
    const parsed = parseProxy(legacyProxy)
    if (parsed.ok && parsed.proxy) {
      const migratedId = 'proxy:legacy'
      if (!seenIds.has(migratedId)) {
        out.push({
          id: migratedId,
          kind: 'proxy',
          transport: 'unknown',
          label: proxyEndpoint(parsed.proxy),
          enabled: true,
          proxyUrl: parsed.proxy.url,
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        })
      }
    }
  }

  return out
}

export function normalizeVpnPolicy(raw: unknown): VpnMultiNetworkPolicy {
  if (raw === 'allow-direct-bypass') return 'allow-direct-bypass'
  if (raw === 'strict-vpn') return 'strict-vpn'
  return 'respect-vpn'
}

export function normalizeBindingMode(raw: unknown): NetworkBindingMode {
  return raw === 'source-ip' ? 'source-ip' : 'strict'
}

/** Shorten verbose OS driver names into scannable labels (keep full name in hover tooltip). */
export function friendlyAdapterDescription(
  rawDesc: string | undefined,
  kind?: string,
  isPhone?: boolean
): string {
  const clean = (rawDesc || '').trim()
  if (!clean) return ''
  if (/samsung.*(usb|rndis|ndis)/i.test(clean)) return 'Samsung USB tether'
  if (/apple mobile device|iphone|ipad/i.test(clean)) return 'Apple USB tether'
  if (/remote ndis|rndis/i.test(clean)) {
    const vendor = clean.split(/\s+/)[0]
    return vendor && !/^(remote|rndis|usb|generic)$/i.test(vendor)
      ? `${vendor} USB tether`
      : 'USB tether'
  }
  if (isPhone && kind === 'usb') return 'USB phone tether'
  return clean
    .replace(/\s+(Wireless-AC|Wireless-N|Wireless|Dual Band Wireless-AC)\s+Network\s+(Controller|Adapter)/gi, ' Wi-Fi')
    .replace(/\s+Gigabit\s+Ethernet\s+(Controller|Adapter)/gi, ' Gigabit')
    .replace(/\s+PCIe\s+GbE\s+Family\s+Controller/gi, ' Ethernet')
    .replace(/\s+Network\s+(Controller|Adapter|Device)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * Unwrap Node/undici `fetch failed` and `AbortError` wrappers into a concise,
 * actionable message including errno code and target address/port when present.
 */
export function describeFetchError(err: unknown, timeoutMs?: number): string {
  if (!err || typeof err !== 'object') return String(err || 'Connection failed')
  const e = err as {
    name?: string
    message?: string
    code?: string
    address?: string
    port?: number
    cause?: unknown
    errors?: unknown
  }
  if (e.name === 'AbortError') return 'Request cancelled'
  if (e.name === 'TimeoutError') {
    if (timeoutMs && timeoutMs > 0) return `Timeout (${(timeoutMs / 1000).toFixed(1).replace(/\.0$/, '')}s)`
    return 'Request timed out'
  }
  const chain: typeof e[] = []
  let cur: unknown = err
  for (let i = 0; i < 5 && cur && typeof cur === 'object'; i++) {
    const obj = cur as typeof e
    chain.push(obj)
    if (Array.isArray(obj.errors)) {
      for (const child of obj.errors.slice(0, 4)) {
        if (child && typeof child === 'object') chain.push(child as typeof e)
      }
    }
    cur = obj.cause
  }
  // Prefer the deepest concrete network errno code across the whole chain/AggregateError before messages.
  for (let i = chain.length - 1; i >= 0; i--) {
    const item = chain[i]
    if (item.code && typeof item.code === 'string') {
      const hostFmt = item.address && item.address.includes(':') && item.port ? `[${item.address}]` : item.address
      const target =
        hostFmt && item.port
          ? ` (${hostFmt}:${item.port})`
          : item.address
            ? ` (${item.address})`
            : ''
      return `${item.code}${target}`
    }
  }
  for (let i = chain.length - 1; i >= 0; i--) {
    const item = chain[i]
    if (item.message && item.message !== 'fetch failed') {
      return item.message
    }
  }
  return e.message || 'Connection failed'
}
