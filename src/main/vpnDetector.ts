import { execFile } from 'node:child_process'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'
import { parseIpv4Bytes, parseIpv6Hextets } from '@shared/network'
import type {
  SystemProxyInfo,
  VpnMultiNetworkPolicy,
  VpnRouteState,
  VpnStatus
} from '@shared/types'
import { lookupWindowsBestInterface } from './deviceBinding'

const execFileAsync = promisify(execFile)

/**
 * Interface name hints indicating a virtual VPN tunnel device (used ONLY alongside route inspection).
 * Intentionally excludes plain `ppp*` (PPPoE broadband DSL/fiber) and matches corporate VPN
 * driver descriptions separately via `isVpnDescription`.
 */
const TUNNEL_IFACE_PATTERN =
  /^(tun|tap|utun|wg)\d*($|[-_.])|^(wireguard|wintun|ipsec|tailscale|zerotier|warp|cloudflare|nordlynx|proton|mullvad|openvpn|clash|mihomo|sing-?box|nekobox|xray|v2ray|sstp|l2tp|pptp)|^zt\d*($|[-_.])|wintun|wireguard|openvpn|tap-windows|\bvpn\b|anyconnect|globalprotect|pangp|fortissl|fortinet|pulse secure|juniper/i

const VPN_DESC_PATTERN =
  /wintun|wireguard|openvpn|tap-windows|cisco anyconnect|anyconnect|palo alto|globalprotect|pangp|fortinet|fortissl|pulse secure|juniper|ivanti|tailscale|zerotier|nordlynx|mullvad|proton\s*vpn|cloudflare warp|warp|clash|mihomo|sing-?box|nekobox|xray|v2ray|virtual private network|sstp|l2tp|pptp|\bvpn\b/i

export interface RouteEntry {
  destination: string
  maskOrPrefix: string
  gateway: string
  interfaceHint: string
  metric: number
  family: 4 | 6
}

export interface ParsedRouteTable {
  state: VpnRouteState
  defaultInterface?: string
  tunnelInterfaces: string[]
}

const CACHE_TTL_MS = 10_000
let cachedStatus: VpnStatus | null = null
let cachedSig = ''
let cacheGeneration = 0

export function buildVpnCacheSig(
  knownTunnels: ReadonlySet<string>,
  descriptions?: ReadonlyMap<string, string>,
  tunnelIfIndexes?: ReadonlySet<number>
): string {
  const t = [...knownTunnels].map((s) => s.toLowerCase()).sort().join(',')
  const d = descriptions
    ? [...descriptions.entries()]
        .map(([k, v]) => [k.toLowerCase(), v] as const)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join('|')
    : ''
  const idx = tunnelIfIndexes ? [...tunnelIfIndexes].sort((a, b) => a - b).join(',') : ''
  return `${t}#${d}#${idx}`
}

export function resetVpnStatusCache(): void {
  ++cacheGeneration
  cachedStatus = null
  cachedSig = ''
}

function collectLocalIpSet(): Set<string> {
  const out = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    if (!entries) continue
    for (const entry of entries) {
      if (entry.address) out.add(entry.address.split('%')[0].toLowerCase())
    }
  }
  return out
}

function extractMappedIpv4(ip: string): string | null {
  const v6 = parseIpv6Hextets(ip)
  if (!v6) return null
  if (
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0xffff
  ) {
    return `${v6[6] >>> 8}.${v6[6] & 0xff}.${v6[7] >>> 8}.${v6[7] & 0xff}`
  }
  return null
}

function isNonGlobalIpv4(b: [number, number, number, number], prefix: number | undefined): boolean {
  if (b[0] === 127) return true
  if (b[0] === 169 && b[1] === 254) return true
  if (b[0] >= 224 && b[0] <= 239) return true
  if (b[0] === 255 && b[1] === 255 && b[2] === 255 && b[3] === 255) return true
  if (b[0] === 0 && b[1] === 0 && b[2] === 0 && b[3] === 0 && (prefix === undefined || prefix >= 32)) {
    return true
  }
  return false
}

export function isTunnelInterfaceName(name: string): boolean {
  if (!name) return false
  return TUNNEL_IFACE_PATTERN.test(name.trim())
}

/** Detect corporate or consumer VPN clients disguised under generic names like "Ethernet 2". */
export function isVpnDescription(description: string | undefined): boolean {
  if (!description) return false
  return VPN_DESC_PATTERN.test(description.trim())
}

/** True for link-local, multicast, loopback, limited-broadcast, or unspecified-host routes. */
function isNonGlobalRouteDest(dest: string): boolean {
  const d = dest.trim().toLowerCase()
  if (!d) return true
  if (d.startsWith('link#')) return true
  const slashIdx = d.indexOf('/')
  if (slashIdx !== -1 && d.indexOf('/', slashIdx + 1) !== -1) return false
  const ipPart = (slashIdx === -1 ? d : d.slice(0, slashIdx)).split('%')[0]
  const prefixRaw = slashIdx === -1 ? undefined : Number(d.slice(slashIdx + 1))
  const prefix = prefixRaw !== undefined && Number.isInteger(prefixRaw) ? prefixRaw : undefined

  const v4 = parseIpv4Bytes(ipPart)
  if (v4) return isNonGlobalIpv4(v4, prefix)

  const v6 = parseIpv6Hextets(ipPart)
  if (v6) {
    const mapped = extractMappedIpv4(ipPart)
    if (mapped) {
      const mv4 = parseIpv4Bytes(mapped)
      if (mv4) {
        return isNonGlobalIpv4(mv4, prefix !== undefined ? prefix - 96 : undefined)
      }
    }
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
    const isV6UnspecHost =
      v6.every((h) => h === 0) && (prefix === undefined || prefix >= 128)
    if (isV6UnspecHost) return true
    if ((v6[0] & 0xffc0) === 0xfe80) return true
    if ((v6[0] & 0xff00) === 0xff00) return true
  }
  return false
}

function isHalfSplitDefaultV4(dest: string, mask: string): boolean {
  return (
    dest === '0/1' ||
    dest === '0.0.0.0/1' ||
    (dest === '0.0.0.0' && (mask === '128.0.0.0' || mask === '/1'))
  )
}

function isUpperHalfSplitDefaultV4(dest: string, mask: string): boolean {
  return (
    dest === '128.0/1' ||
    dest === '128.0.0.0/1' ||
    (dest === '128.0.0.0' && (mask === '128.0.0.0' || mask === '/1'))
  )
}

function isFullDefaultV4(dest: string, mask: string): boolean {
  return dest === 'default' || dest === '0.0.0.0/0' || (dest === '0.0.0.0' && mask === '0.0.0.0')
}

function isHalfSplitDefaultV6(dest: string): boolean {
  const d = dest.toLowerCase()
  return d === '::/1'
}

function isUpperHalfSplitDefaultV6(dest: string): boolean {
  const d = dest.toLowerCase()
  return d === '8000::/1'
}

function isFullDefaultV6(dest: string): boolean {
  const d = dest.toLowerCase()
  return d === 'default' || d === '::/0'
}

/**
 * Classify VPN routing state purely from parsed IPv4/IPv6 routes.
 * Pure function so every OS parser and edge case is unit-testable without live tunnels.
 *
 * Rules (designed to avoid Docker, WSL2, macOS system utun, and Tailscale non-exit-node false positives):
 * 1. `0.0.0.0/1` + `128.0.0.0/1` (or `::/1` + `8000::/1`) pointing at a tunnel interface (or unknown non-loopback gw) => 'full-tunnel'.
 * 2. Lowest-metric `0.0.0.0/0` (or `::/0`) pointing at a tunnel interface => 'full-tunnel'.
 * 3. Any non-default route pointing at a tunnel interface (e.g. Tailscale 100.64.0.0/10) => 'split-tunnel'.
 * 4. Default route clearly on a physical interface and no tunnel routes => 'no-vpn-route'.
 * 5. Empty or unparseable route table => 'unknown' (caller fails closed).
 */
/** Pure policy evaluator shared across live detection and unit tests. */
export function computeBlocksDirectBypass(
  policy: VpnMultiNetworkPolicy,
  state: VpnRouteState,
  targetViaTunnel = false
): boolean {
  if (policy === 'allow-direct-bypass') return false
  if (policy === 'strict-vpn') return state !== 'no-vpn-route'
  // 'respect-vpn' (Respect system routing): block full-tunnel, unknown, OR split-tunnel targets routed via VPN.
  if (state === 'full-tunnel' || state === 'unknown') return true
  if (state === 'split-tunnel' && targetViaTunnel) return true
  return false
}

export function classifyRoutes(
  routes: readonly RouteEntry[],
  knownTunnelInterfaces: ReadonlySet<string> = new Set(),
  opts?: { effectiveDefaultIfaces?: readonly string[]; incompleteFamilies?: boolean }
): ParsedRouteTable {
  if (!routes.length && !opts?.effectiveDefaultIfaces?.length) {
    return { state: 'unknown', tunnelInterfaces: [] }
  }

  const knownTunnelsLower = new Set<string>()
  for (const name of knownTunnelInterfaces) {
    if (name) knownTunnelsLower.add(name.toLowerCase())
  }
  const isTunnel = (iface: string): boolean =>
    (!!iface && knownTunnelsLower.has(iface.toLowerCase())) || isTunnelInterfaceName(iface)

  const tunnelIfaces = new Set<string>()
  const v4LowIfaces = new Set<string>()
  const v4HighIfaces = new Set<string>()
  const v6LowIfaces = new Set<string>()
  const v6HighIfaces = new Set<string>()

  let bestDefaultV4: RouteEntry | null = null
  let bestDefaultV6: RouteEntry | null = null
  let hasTunnelNonDefault = false

  // Policy routing probe (Linux `ip route get 1.1.1.1` / `2606:4700:4700::1111`): catches wg-quick
  // fwmark tables that never appear in the main routing table.
  let policyDefaultTunnelIface: string | undefined
  if (opts?.effectiveDefaultIfaces) {
    for (const dev of opts.effectiveDefaultIfaces) {
      if (dev && isTunnel(dev)) {
        tunnelIfaces.add(dev)
        if (!policyDefaultTunnelIface) policyDefaultTunnelIface = dev
      }
    }
  }

  for (const r of routes) {
    const ifaceTunnel = isTunnel(r.interfaceHint)
    if (r.family === 4) {
      if (isHalfSplitDefaultV4(r.destination, r.maskOrPrefix)) {
        if (ifaceTunnel && r.interfaceHint) tunnelIfaces.add(r.interfaceHint)
        v4LowIfaces.add(r.interfaceHint || '')
        continue
      }
      if (isUpperHalfSplitDefaultV4(r.destination, r.maskOrPrefix)) {
        if (ifaceTunnel && r.interfaceHint) tunnelIfaces.add(r.interfaceHint)
        v4HighIfaces.add(r.interfaceHint || '')
        continue
      }
      if (isFullDefaultV4(r.destination, r.maskOrPrefix)) {
        if (ifaceTunnel && r.interfaceHint) tunnelIfaces.add(r.interfaceHint)
        if (
          !bestDefaultV4 ||
          r.metric < bestDefaultV4.metric ||
          (r.metric === bestDefaultV4.metric && ifaceTunnel && !isTunnel(bestDefaultV4.interfaceHint))
        ) {
          bestDefaultV4 = r
        }
        continue
      }
      // Ignore link-local/multicast/loopback routes on macOS system utun interfaces.
      if (ifaceTunnel && !isNonGlobalRouteDest(r.destination)) {
        if (r.interfaceHint) tunnelIfaces.add(r.interfaceHint)
        hasTunnelNonDefault = true
      }
    } else {
      if (isHalfSplitDefaultV6(r.destination)) {
        if (ifaceTunnel && r.interfaceHint) tunnelIfaces.add(r.interfaceHint)
        v6LowIfaces.add(r.interfaceHint || '')
        continue
      }
      if (isUpperHalfSplitDefaultV6(r.destination)) {
        if (ifaceTunnel && r.interfaceHint) tunnelIfaces.add(r.interfaceHint)
        v6HighIfaces.add(r.interfaceHint || '')
        continue
      }
      if (isFullDefaultV6(r.destination)) {
        // Ignore macOS interface-scoped link-local IPv6 default routes on system utun devices
        // (e.g. `default fe80::...%utun0 UGcI utun0`), which are not global VPN exit tunnels.
        if (/^utun\d+/i.test(r.interfaceHint) && /^fe80:/i.test(r.gateway.trim())) {
          continue
        }
        if (ifaceTunnel && r.interfaceHint) tunnelIfaces.add(r.interfaceHint)
        if (
          !bestDefaultV6 ||
          r.metric < bestDefaultV6.metric ||
          (r.metric === bestDefaultV6.metric && ifaceTunnel && !isTunnel(bestDefaultV6.interfaceHint))
        ) {
          bestDefaultV6 = r
        }
        continue
      }
      if (ifaceTunnel && !isNonGlobalRouteDest(r.destination)) {
        if (r.interfaceHint) tunnelIfaces.add(r.interfaceHint)
        hasTunnelNonDefault = true
      }
    }
  }

  // Require both halves of a `/1` split-default pair to share the same tunnel interface.
  // A single-sided `/1` route on a tunnel interface is classified as `'split-tunnel'` so
  // destination checks run; a single-sided `/1` on a non-tunnel interface or mismatched pair
  // fails closed as `'unknown'`.
  const evaluateHalfPair = (
    low: ReadonlySet<string>,
    high: ReadonlySet<string>
  ): { fullTunnel: boolean; partialTunnel: boolean; ambiguous: boolean; iface?: string } => {
    if (low.size === 0 && high.size === 0) {
      return { fullTunnel: false, partialTunnel: false, ambiguous: false }
    }
    if (low.size === 0 || high.size === 0) {
      const present = low.size > 0 ? low : high
      for (const iface of present) {
        if (iface && isTunnel(iface)) {
          return { fullTunnel: false, partialTunnel: true, ambiguous: false, iface }
        }
      }
      return { fullTunnel: false, partialTunnel: false, ambiguous: true }
    }
    for (const iface of low) {
      if (iface && high.has(iface) && isTunnel(iface)) {
        return { fullTunnel: true, partialTunnel: false, ambiguous: false, iface }
      }
    }
    // Check if both halves point at an identical non-empty interface (unrecognized VPN driver)
    // vs mismatched interfaces across a multi-path table.
    return { fullTunnel: false, partialTunnel: false, ambiguous: true }
  }

  const pairV4 = evaluateHalfPair(v4LowIfaces, v4HighIfaces)
  const pairV6 = evaluateHalfPair(v6LowIfaces, v6HighIfaces)
  const defaultV4OnTunnel = !!bestDefaultV4 && isTunnel(bestDefaultV4.interfaceHint)
  const defaultV6OnTunnel = !!bestDefaultV6 && isTunnel(bestDefaultV6.interfaceHint)

  const defaultInterface =
    policyDefaultTunnelIface ||
    (pairV4.fullTunnel ? pairV4.iface : undefined) ||
    (pairV6.fullTunnel ? pairV6.iface : undefined) ||
    (defaultV4OnTunnel ? bestDefaultV4?.interfaceHint : undefined) ||
    (defaultV6OnTunnel ? bestDefaultV6?.interfaceHint : undefined) ||
    bestDefaultV4?.interfaceHint ||
    bestDefaultV6?.interfaceHint ||
    undefined

  if (
    policyDefaultTunnelIface ||
    pairV4.fullTunnel ||
    pairV6.fullTunnel ||
    defaultV4OnTunnel ||
    defaultV6OnTunnel
  ) {
    return {
      state: 'full-tunnel',
      defaultInterface,
      tunnelInterfaces: [...tunnelIfaces]
    }
  }

  // If either IPv4 or IPv6 route table could not be inspected and no full-tunnel was already
  // proven, fail closed as `'unknown'` rather than claiming `'no-vpn-route'` or allowing bypass.
  if (opts?.incompleteFamilies || pairV4.ambiguous || pairV6.ambiguous) {
    return {
      state: 'unknown',
      defaultInterface,
      tunnelInterfaces: [...tunnelIfaces]
    }
  }

  if (hasTunnelNonDefault || pairV4.partialTunnel || pairV6.partialTunnel) {
    return {
      state: 'split-tunnel',
      defaultInterface,
      tunnelInterfaces: [...tunnelIfaces]
    }
  }

  if (bestDefaultV4 || bestDefaultV6 || opts?.effectiveDefaultIfaces?.length) {
    return {
      state: 'no-vpn-route',
      defaultInterface: defaultInterface || opts?.effectiveDefaultIfaces?.[0],
      tunnelInterfaces: [...tunnelIfaces]
    }
  }

  return {
    state: 'unknown',
    tunnelInterfaces: [...tunnelIfaces]
  }
}

/**
 * Parse locale-independent Windows `Get-NetRoute ... | ConvertTo-Json -Compress` output.
 * Works identically on English, Persian, Japanese, Russian, German, and all other OS locales.
 * Preserves remote unicast `/32` and `/128` host routes (including L3 Wintun zero next-hop routes),
 * excluding only local self-address/broadcast host routes and non-global destinations.
 */
export function parseWindowsNetRoutesJson(
  jsonText: string,
  ipToInterface?: ReadonlyMap<string, string>,
  localIps?: ReadonlySet<string>
): RouteEntry[] {
  const trimmed = jsonText.trim()
  if (!trimmed) return []
  type NetRouteRow = {
    DestinationPrefix?: string
    NextHop?: string
    InterfaceAlias?: string
    InterfaceIndex?: number
    RouteMetric?: number
    InterfaceMetric?: number
    AddressFamily?: number | string
    Protocol?: string
  }
  const parsed = JSON.parse(trimmed) as NetRouteRow | NetRouteRow[]
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const out: RouteEntry[] = []
  for (const row of rows) {
    const dest = typeof row.DestinationPrefix === 'string' ? row.DestinationPrefix.trim() : ''
    if (!dest) continue
    const slashIdx = dest.indexOf('/')
    const hostIp = (slashIdx === -1 ? dest : dest.slice(0, slashIdx)).toLowerCase()
    const prefix = slashIdx !== -1 ? `/${dest.slice(slashIdx + 1)}` : ''
    const isHostRoute = prefix === '/32' || prefix === '/128'
    if (isHostRoute) {
      if (row.Protocol?.toLowerCase() === 'local') continue
      if (localIps?.has(hostIp)) continue
    }
    const isV6 = dest.includes(':') || row.AddressFamily === 23 || row.AddressFamily === 'IPv6'
    const family: 4 | 6 = isV6 ? 6 : 4
    const alias =
      (typeof row.InterfaceAlias === 'string' && row.InterfaceAlias.trim()) ||
      (typeof row.InterfaceIndex === 'number' && ipToInterface?.get(`if:${row.InterfaceIndex}`)) ||
      (typeof row.InterfaceIndex === 'number' ? `if:${row.InterfaceIndex}` : '')
    const routeMetric = Number(row.RouteMetric ?? 0)
    const ifaceMetric = Number(row.InterfaceMetric ?? 0)
    const metric =
      (Number.isFinite(routeMetric) ? routeMetric : 0) +
      (Number.isFinite(ifaceMetric) ? ifaceMetric : 0)
    out.push({
      destination: dest,
      maskOrPrefix: prefix,
      gateway: typeof row.NextHop === 'string' ? row.NextHop.trim() : '',
      interfaceHint: alias,
      metric,
      family
    })
  }
  return out
}

/** Extract the output interface device from Linux `ip -4/-6 route get <addr>`. */
export function parseLinuxRouteGet(output: string): string | undefined {
  const m = /\bdev\s+(\S+)/.exec(output)
  return m?.[1]?.trim() || undefined
}

/** Parse Windows `route print -4` / `route print -6` output into RouteEntry[]. */
export function parseWindowsRoutes(
  output: string,
  family: 4 | 6,
  ipToInterface?: ReadonlyMap<string, string>
): RouteEntry[] {
  const routes: RouteEntry[] = []
  const lines = output.split(/\r?\n/)
  let inActive = false

  for (const raw of lines) {
    const line = raw.trim()
    if (/^Active Routes:/i.test(line)) {
      inActive = true
      continue
    }
    if (inActive && /^Persistent Routes:/i.test(line)) {
      break
    }
    if (!inActive || !line || /^=+$/.test(line) || /^Network Destination/i.test(line) || /^If\s+Metric/i.test(line)) {
      continue
    }

    const parts = line.split(/\s+/)
    if (family === 4 && parts.length >= 5) {
      const [dest, mask, gateway, ifaceIp, metricRaw] = parts
      const metric = Number(metricRaw)
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(dest) || !Number.isFinite(metric)) continue
      const hint = ipToInterface?.get(ifaceIp) || ifaceIp
      routes.push({
        destination: dest,
        maskOrPrefix: mask,
        gateway,
        interfaceHint: hint,
        metric,
        family: 4
      })
    } else if (family === 6 && parts.length >= 4) {
      const [ifIndex, metricRaw, dest, gateway] = parts
      const metric = Number(metricRaw)
      if (!/^\d+$/.test(ifIndex) || !Number.isFinite(metric)) continue
      const hint = ipToInterface?.get(`if:${ifIndex}`) || `if:${ifIndex}`
      routes.push({
        destination: dest,
        maskOrPrefix: dest.includes('/') ? `/${dest.split('/')[1]}` : '',
        gateway: gateway || 'On-link',
        interfaceHint: hint,
        metric,
        family: 6
      })
    }
  }
  return routes
}

/** Parse Linux `ip -4 route show` or `ip -6 route show` output. */
export function parseLinuxRoutes(output: string, family: 4 | 6): RouteEntry[] {
  const routes: RouteEntry[] = []
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const parts = line.split(/\s+/)
    const dest = parts[0]
    let gateway = ''
    let iface = ''
    let metric = 0
    for (let i = 1; i < parts.length; i++) {
      if (parts[i] === 'via' && parts[i + 1]) gateway = parts[++i]
      else if (parts[i] === 'dev' && parts[i + 1]) iface = parts[++i]
      else if (parts[i] === 'metric' && parts[i + 1]) {
        const m = Number(parts[++i])
        if (Number.isFinite(m)) metric = m
      }
    }
    if (!dest) continue
    routes.push({
      destination: dest,
      maskOrPrefix: dest.includes('/') ? `/${dest.split('/')[1]}` : dest === 'default' ? '/0' : '',
      gateway,
      interfaceHint: iface,
      metric,
      family
    })
  }
  return routes
}

/** Parse macOS `netstat -rn` output. */
export function parseMacRoutes(output: string): RouteEntry[] {
  const routes: RouteEntry[] = []
  let family: 4 | 6 = 4
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^Internet6:/i.test(line)) {
      family = 6
      continue
    }
    if (/^Internet:/i.test(line)) {
      family = 4
      continue
    }
    if (!line || /^Destination/i.test(line)) continue
    const parts = line.split(/\s+/)
    if (parts.length < 4) continue
    const dest = parts[0]
    const gateway = parts[1]
    const flags = parts[2]
    const iface = parts[3]
    if (!iface || flags.includes('L')) continue
    // On macOS default routes have `U` + `G`; order is roughly metric preference.
    routes.push({
      destination: dest,
      maskOrPrefix: dest.includes('/') ? `/${dest.split('/')[1]}` : dest === 'default' ? '/0' : '',
      gateway,
      interfaceHint: iface,
      metric: routes.length,
      family
    })
  }
  return routes
}

/**
 * Parse macOS `scutil --proxy` output honoring enabled protocol flags.
 * Deterministic priority when multiple protocols are enabled: SOCKS -> HTTPS -> HTTP.
 */
export function parseMacScutilProxy(stdout: string): SystemProxyInfo {
  const entries = new Map<string, string>()
  for (const raw of stdout.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/.exec(raw)
    if (m) entries.set(m[1], m[2].trim())
  }
  const candidates: Array<{ enable: string; host: string; port: string }> = [
    { enable: 'SOCKSEnable', host: 'SOCKSProxy', port: 'SOCKSPort' },
    { enable: 'HTTPSEnable', host: 'HTTPSProxy', port: 'HTTPSPort' },
    { enable: 'HTTPEnable', host: 'HTTPProxy', port: 'HTTPPort' }
  ]
  for (const c of candidates) {
    if (entries.get(c.enable) === '1') {
      const host = entries.get(c.host) || ''
      const port = entries.get(c.port) || ''
      const authorityHost = isIP(host) === 6 ? `[${host}]` : host
      return {
        enabled: true,
        server: host && port ? `${authorityHost}:${port}` : host || undefined,
        source: 'macos-scutil'
      }
    }
  }
  return { enabled: false, source: 'none' }
}

/** Build macOS `route` CLI args, selecting `-inet6` for IPv6 destinations. */
export function buildMacRouteGetArgs(ip: string): string[] {
  return isIP(ip) === 6 ? ['-n', 'get', '-inet6', ip] : ['-n', 'get', ip]
}

/** Build Linux `ip` CLI args for route-get lookup by address family. */
export function buildLinuxRouteGetArgs(ip: string): string[] {
  return isIP(ip) === 6 ? ['-6', 'route', 'get', ip] : ['-4', 'route', 'get', ip]
}

function normalizeRouteTargetHost(targetUrlOrHost: string): string | null {
  let host = targetUrlOrHost.trim()
  if (!host) return null
  // Handle raw IPv4/IPv6 literals before URL parsing so e.g. `fd00::1` is not mistaken for a scheme.
  if (isIP(host) !== 0) return host
  try {
    host = new URL(host).hostname
  } catch {
    /* keep raw host */
  }
  host = host.trim()
  if (!host) return null
  if (host.startsWith('[') || host.endsWith(']')) {
    if (!(host.startsWith('[') && host.endsWith(']'))) return null
    const inner = host.slice(1, -1)
    if (!inner || inner.includes('[') || inner.includes(']') || isIP(inner) !== 6) return null
    return inner
  }
  return host
}

/** Parse Windows `reg query ... Internet Settings` output for ProxyEnable / ProxyServer. */
export function parseWindowsRegProxy(stdout: string): SystemProxyInfo {
  const enabled = /^\s*ProxyEnable\s+REG_DWORD\s+0x0*1[ \t]*\r?$/im.test(stdout)
  const serverMatch = /^\s*ProxyServer\s+REG_SZ\s+([^\r\n]+)/im.exec(stdout)
  if (enabled) {
    return {
      enabled: true,
      server: serverMatch?.[1]?.trim() || undefined,
      source: 'windows-registry'
    }
  }
  return { enabled: false, source: 'none' }
}

/** Detect OS-level System Proxy (e.g. v2rayN / Clash without TUN mode). */
async function detectSystemProxy(): Promise<SystemProxyInfo> {
  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy
  if (envProxy && envProxy.trim()) {
    return { enabled: true, server: envProxy.trim(), source: 'env' }
  }

  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'reg',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
        { timeout: 1500, windowsHide: true }
      )
      return parseWindowsRegProxy(stdout)
    } catch {
      /* ignore */
    }
  } else if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 1500 })
      return parseMacScutilProxy(stdout)
    } catch {
      /* ignore */
    }
  }

  return { enabled: false, source: 'none' }
}

export interface DestinationRouteDeps {
  platform?: NodeJS.Platform
  lookupAll?: (host: string) => Promise<Array<{ address: string; family?: number }>>
  winBestInterface?: (ipv4: string) => Promise<number | undefined>
  execRouteGet?: (cmd: 'ip' | 'route', args: string[]) => Promise<string>
}

/**
 * Check whether the OS routing table sends `targetUrlOrHost` through an active VPN tunnel.
 * Resolves ALL A/AAAA records (normalizing IPv4-mapped IPv6) and fails closed (`true`) if
 * ANY candidate address routes via tunnel or cannot be verified safely.
 */
export async function isDestinationViaTunnel(
  targetUrlOrHost: string,
  tunnelInterfaces: readonly string[],
  tunnelIfIndexes?: ReadonlySet<number>,
  deps?: DestinationRouteDeps
): Promise<boolean> {
  if (tunnelInterfaces.length === 0) return false
  const host = normalizeRouteTargetHost(targetUrlOrHost)
  if (!host) return true
  const rawIpVer = isIP(host)
  const candidates = new Set<string>()
  if (rawIpVer !== 0) {
    const normalized = rawIpVer === 6 ? extractMappedIpv4(host) || host : host
    candidates.add(normalized)
  } else {
    try {
      const lookupAll =
        deps?.lookupAll ?? ((h: string) => dnsLookup(h, { all: true, verbatim: true }))
      const hits = await lookupAll(host)
      if (!hits || hits.length === 0) return true
      for (const hit of hits) {
        const addr = hit?.address?.trim()
        if (!addr || isIP(addr) === 0) return true
        const normalized = isIP(addr) === 6 ? extractMappedIpv4(addr) || addr : addr
        candidates.add(normalized)
      }
    } catch {
      return true
    }
  }
  if (candidates.size === 0) return true

  const platform = deps?.platform ?? process.platform
  const winBestIf = deps?.winBestInterface ?? lookupWindowsBestInterface
  const execRouteGet =
    deps?.execRouteGet ??
    (async (cmd: 'ip' | 'route', args: string[]) => {
      const { stdout } = await execFileAsync(cmd, args, { timeout: 1500 })
      return stdout
    })
  const tunnelSet = new Set(tunnelInterfaces.map((s) => s.toLowerCase()))

  for (const ip of candidates) {
    try {
      if (platform === 'win32') {
        // GetBestInterface is IPv4-only; fail closed on non-mapped IPv6 literals or missing tunnel index sets
        // under split-tunnel VPN so VPN-routed IPv6 targets can never leak via direct adapters.
        if (isIP(ip) !== 4 || !tunnelIfIndexes || tunnelIfIndexes.size === 0) return true
        const bestIdx = await winBestIf(ip)
        if (bestIdx === undefined) return true
        if (tunnelIfIndexes.has(bestIdx)) return true
      } else if (platform === 'linux') {
        const stdout = await execRouteGet('ip', buildLinuxRouteGetArgs(ip))
        const dev = parseLinuxRouteGet(stdout)
        if (!dev) return true
        if (tunnelSet.has(dev.toLowerCase()) || isTunnelInterfaceName(dev)) return true
      } else if (platform === 'darwin') {
        const stdout = await execRouteGet('route', buildMacRouteGetArgs(ip))
        const m = /^\s*interface:\s*(\S+)/m.exec(stdout)
        const dev = m?.[1]?.trim()
        if (!dev) return true
        if (tunnelSet.has(dev.toLowerCase()) || isTunnelInterfaceName(dev)) return true
      } else {
        return true
      }
    } catch {
      return true
    }
  }
  return false
}

export interface DetectVpnDeps {
  now?: () => number
  detectSystemProxy?: () => Promise<SystemProxyInfo>
  inspectRoutes?: (knownTunnels: ReadonlySet<string>) => Promise<ParsedRouteTable>
  destinationViaTunnel?: (
    targetUrl: string,
    tunnelInterfaces: readonly string[],
    tunnelIfIndexes?: ReadonlySet<number>
  ) => Promise<boolean>
}

/**
 * Inspect live OS routing tables and System Proxy settings.
 * Fail-closed: if inspection fails, returns state: 'unknown' and blocksDirectBypass: true
 * for `'respect-vpn'` and `'strict-vpn'`.
 */
export async function detectVpnStatus(
  policy: VpnMultiNetworkPolicy = 'respect-vpn',
  opts?: {
    force?: boolean
    targetUrl?: string
    ipToInterface?: ReadonlyMap<string, string>
    knownTunnelInterfaces?: ReadonlySet<string>
    tunnelIfIndexes?: ReadonlySet<number>
    adapterDescriptions?: ReadonlyMap<string, string>
  },
  deps?: DetectVpnDeps
): Promise<VpnStatus> {
  const now = (deps?.now ?? Date.now)()
  const knownTunnels = new Set<string>(opts?.knownTunnelInterfaces ?? [])
  if (opts?.adapterDescriptions) {
    for (const [alias, desc] of opts.adapterDescriptions.entries()) {
      if (isVpnDescription(desc)) knownTunnels.add(alias)
    }
  }
  const reqSig = buildVpnCacheSig(knownTunnels, opts?.adapterDescriptions, opts?.tunnelIfIndexes)
  const checkDest = deps?.destinationViaTunnel ?? isDestinationViaTunnel
  // Never let an un-enriched call satisfy (or poison) a caller supplying adapter descriptions/tunnels/indexes.
  const hit = cachedStatus
  if (
    !opts?.force &&
    hit &&
    now >= hit.checkedAt &&
    now - hit.checkedAt < CACHE_TTL_MS &&
    cachedSig === reqSig
  ) {
    const targetViaTunnel =
      policy === 'respect-vpn' && hit.state === 'split-tunnel' && opts?.targetUrl
        ? await checkDest(opts.targetUrl, hit.tunnelInterfaces, opts.tunnelIfIndexes)
        : false
    return {
      ...hit,
      systemProxy: { ...hit.systemProxy },
      tunnelInterfaces: [...hit.tunnelInterfaces],
      blocksDirectBypass: computeBlocksDirectBypass(policy, hit.state, targetViaTunnel)
    }
  }

  const generation = ++cacheGeneration
  const systemProxy = await (deps?.detectSystemProxy ?? detectSystemProxy)()
  let parsed: ParsedRouteTable = { state: 'unknown', tunnelInterfaces: [] }

  try {
    if (deps?.inspectRoutes) {
      parsed = await deps.inspectRoutes(knownTunnels)
    } else if (process.platform === 'win32') {
      let routes: RouteEntry[] = []
      let incompleteFamilies = false
      const localIps = collectLocalIpSet()
      // Primary: locale-independent Get-NetRoute JSON (works on non-English Windows).
      // Preserves remote unicast /32 and /128 host routes (including L3 Wintun NextHop 0.0.0.0/::);
      // excludes only local self-address/broadcast host routes (Protocol == 'Local') and non-global prefixes.
      try {
        const ps =
          "$ifm = @{}; Get-NetIPInterface -ErrorAction SilentlyContinue | ForEach-Object { $ifm[\"$($_.InterfaceIndex):$($_.AddressFamily)\"] = $_.InterfaceMetric }; Get-NetRoute -ErrorAction SilentlyContinue | Where-Object { ($_.DestinationPrefix -match '^(0\\.0\\.0\\.0/(0|1)|128\\.0\\.0\\.0/1|::/(0|1)|8000::/1)$') -or (($_.DestinationPrefix -notmatch '^(127\\.|169\\.254\\.|22[4-9]\\.|23[0-9]\\.|255\\.255\\.255\\.255/32|::1/|fe[89ab][0-9a-f]:|ff[0-9a-f]{2}:)') -and -not ($_.DestinationPrefix -match '/(32|128)$' -and [string]$_.Protocol -eq 'Local')) } | ForEach-Object { [PSCustomObject]@{ DestinationPrefix = $_.DestinationPrefix; NextHop = $_.NextHop; InterfaceAlias = $_.InterfaceAlias; InterfaceIndex = $_.InterfaceIndex; RouteMetric = $_.RouteMetric; InterfaceMetric = $ifm[\"$($_.InterfaceIndex):$($_.AddressFamily)\"]; AddressFamily = [string]$_.AddressFamily; Protocol = [string]$_.Protocol } } | ConvertTo-Json -Compress"
        const { stdout } = await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', ps],
          { timeout: 4500, windowsHide: true }
        )
        routes = parseWindowsNetRoutesJson(stdout, opts?.ipToInterface, localIps)
      } catch {
        routes = []
      }
      // Fallback: classic `route print` (English Windows or restricted PowerShell environments).
      if (routes.length === 0) {
        const [v4Res, v6Res] = await Promise.allSettled([
          execFileAsync('route', ['print', '-4'], { timeout: 2500, windowsHide: true }),
          execFileAsync('route', ['print', '-6'], { timeout: 2500, windowsHide: true })
        ])
        incompleteFamilies = v4Res.status !== 'fulfilled' || v6Res.status !== 'fulfilled'
        if (v4Res.status === 'fulfilled') {
          routes.push(...parseWindowsRoutes(v4Res.value.stdout, 4, opts?.ipToInterface))
        }
        if (v6Res.status === 'fulfilled') {
          routes.push(...parseWindowsRoutes(v6Res.value.stdout, 6, opts?.ipToInterface))
        }
      }
      parsed = classifyRoutes(routes, knownTunnels, { incompleteFamilies })
    } else if (process.platform === 'linux') {
      const [v4Res, v6Res, getV4Res, getV6Res] = await Promise.allSettled([
        execFileAsync('ip', ['-4', 'route', 'show'], { timeout: 2000 }),
        execFileAsync('ip', ['-6', 'route', 'show'], { timeout: 2000 }),
        execFileAsync('ip', ['-4', 'route', 'get', '1.1.1.1'], { timeout: 2000 }),
        execFileAsync('ip', ['-6', 'route', 'get', '2606:4700:4700::1111'], { timeout: 2000 })
      ])
      const routes: RouteEntry[] = []
      const effectiveDefaultIfaces: string[] = []
      const incompleteFamilies = v4Res.status !== 'fulfilled' || v6Res.status !== 'fulfilled'
      if (v4Res.status === 'fulfilled') routes.push(...parseLinuxRoutes(v4Res.value.stdout, 4))
      if (v6Res.status === 'fulfilled') routes.push(...parseLinuxRoutes(v6Res.value.stdout, 6))
      if (getV4Res.status === 'fulfilled') {
        const dev = parseLinuxRouteGet(getV4Res.value.stdout)
        if (dev) effectiveDefaultIfaces.push(dev)
      }
      if (getV6Res.status === 'fulfilled') {
        const dev = parseLinuxRouteGet(getV6Res.value.stdout)
        if (dev) effectiveDefaultIfaces.push(dev)
      }
      parsed = classifyRoutes(routes, knownTunnels, { effectiveDefaultIfaces, incompleteFamilies })
    } else if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('netstat', ['-rn'], { timeout: 2000 })
      parsed = classifyRoutes(parseMacRoutes(stdout), knownTunnels)
    }
  } catch {
    parsed = { state: 'unknown', tunnelInterfaces: [] }
  }

  const targetViaTunnel =
    policy === 'respect-vpn' && parsed.state === 'split-tunnel' && opts?.targetUrl
      ? await checkDest(opts.targetUrl, parsed.tunnelInterfaces, opts.tunnelIfIndexes)
      : false
  const status: VpnStatus = {
    state: parsed.state,
    defaultInterface: parsed.defaultInterface,
    tunnelInterfaces: [...parsed.tunnelInterfaces],
    systemProxy: { ...systemProxy },
    blocksDirectBypass: computeBlocksDirectBypass(policy, parsed.state, targetViaTunnel),
    checkedAt: now
  }
  if (generation === cacheGeneration) {
    cachedStatus = status
    cachedSig = reqSig
  }
  return {
    ...status,
    systemProxy: { ...status.systemProxy },
    tunnelInterfaces: [...status.tunnelInterfaces]
  }
}
