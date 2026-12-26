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

/** True when the host points at the local loopback interface. */
export function isLoopbackHost(rawHost: string | null | undefined): boolean {
  if (!rawHost) return false
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true
  if (host.startsWith('127.')) return true
  return false
}

/** Compute IPv4 CIDR network address (e.g. 192.168.1.0/24) without Node imports. */
export function ipv4Subnet(address: string, netmask: string): string | undefined {
  const aParts = address.split('.').map(Number)
  const mParts = netmask.split('.').map(Number)
  if (
    aParts.length !== 4 ||
    mParts.length !== 4 ||
    aParts.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ||
    mParts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return undefined
  }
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

/** Safe display label for a proxy lane without exposing credentials. */
export function proxyLaneLabel(proxyUrl: string): string {
  const parsed = parseProxy(proxyUrl)
  if (!parsed.ok || !parsed.proxy) return proxyUrl
  return proxyEndpoint(parsed.proxy)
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
        entry.quotaPeriod === 'daily' || entry.quotaPeriod === 'total' || entry.quotaPeriod === 'monthly'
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
        quotaResetDay: quotaPeriod === 'monthly' && quotaResetDay > 1 ? quotaResetDay : undefined,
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
  const e = err as { name?: string; message?: string; code?: string; address?: string; port?: number; cause?: unknown }
  if (e.name === 'AbortError' || e.name === 'TimeoutError') {
    if (timeoutMs && timeoutMs > 0) return `Timeout (${(timeoutMs / 1000).toFixed(1).replace(/\.0$/, '')}s)`
    return 'Request timed out'
  }
  const chain: typeof e[] = []
  let cur: unknown = err
  for (let i = 0; i < 5 && cur && typeof cur === 'object'; i++) {
    const obj = cur as typeof e
    chain.push(obj)
    cur = obj.cause
  }
  // Prefer the deepest concrete network error code over generic "fetch failed".
  for (let i = chain.length - 1; i >= 0; i--) {
    const item = chain[i]
    if (item.code && typeof item.code === 'string') {
      const target =
        item.address && item.port
          ? ` (${item.address}:${item.port})`
          : item.address
            ? ` (${item.address})`
            : ''
      return `${item.code}${target}`
    }
    if (item.message && item.message !== 'fetch failed') {
      return item.message
    }
  }
  return e.message || 'Connection failed'
}
