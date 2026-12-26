import { execFile } from 'node:child_process'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { promisify } from 'node:util'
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
  /^(tun|tap|utun|wg|wireguard|wintun|ipsec|tailscale|zt|zerotier|warp|cloudflare|nordlynx|proton|mullvad|openvpn|clash|mihomo|sing|nekobox|xray|v2ray|sstp|l2tp|pptp)|wintun|wireguard|openvpn|tap-windows|\bvpn\b|anyconnect|globalprotect|pangp|fortissl|fortinet|pulse secure|juniper/i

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

function buildCacheSig(
  knownTunnels: ReadonlySet<string>,
  descriptions?: ReadonlyMap<string, string>
): string {
  const t = [...knownTunnels].sort().join(',')
  const d = descriptions
    ? [...descriptions.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('|')
    : ''
  return `${t}#${d}`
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

/** True for macOS/Unix link-local, multicast, or loopback destinations that do not indicate a VPN tunnel. */
function isNonGlobalRouteDest(dest: string): boolean {
  const d = dest.trim().toLowerCase()
  return (
    d.startsWith('fe80:') ||
    d.startsWith('ff0') ||
    d.startsWith('ff1') ||
    d.startsWith('224.') ||
    d.startsWith('239.') ||
    d === '127.0.0.1' ||
    d.startsWith('127.') ||
    d === '::1' ||
    d.startsWith('169.254.') ||
    d.startsWith('link#')
  )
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
  opts?: { effectiveDefaultIfaces?: readonly string[] }
): ParsedRouteTable {
  if (!routes.length && !opts?.effectiveDefaultIfaces?.length) {
    return { state: 'unknown', tunnelInterfaces: [] }
  }

  const isTunnel = (iface: string): boolean =>
    knownTunnelInterfaces.has(iface) || isTunnelInterfaceName(iface)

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
  // Mismatched or ambiguous `/1` pairs fail closed as `'unknown'` rather than guessing.
  const evaluateHalfPair = (
    low: ReadonlySet<string>,
    high: ReadonlySet<string>
  ): { fullTunnel: boolean; ambiguous: boolean; iface?: string } => {
    if (low.size === 0 || high.size === 0) return { fullTunnel: false, ambiguous: false }
    for (const iface of low) {
      if (iface && high.has(iface) && isTunnel(iface)) {
        return { fullTunnel: true, ambiguous: false, iface }
      }
    }
    // Check if both halves point at an identical non-empty interface (unrecognized VPN driver)
    // vs mismatched interfaces across a multi-path table.
    return { fullTunnel: false, ambiguous: true }
  }

  const pairV4 = evaluateHalfPair(v4LowIfaces, v4HighIfaces)
  const pairV6 = evaluateHalfPair(v6LowIfaces, v6HighIfaces)
  const defaultV4OnTunnel = !!bestDefaultV4 && isTunnel(bestDefaultV4.interfaceHint)
  const defaultV6OnTunnel = !!bestDefaultV6 && isTunnel(bestDefaultV6.interfaceHint)

  const defaultInterface =
    policyDefaultTunnelIface ||
    pairV4.iface ||
    pairV6.iface ||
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

  if (pairV4.ambiguous || pairV6.ambiguous) {
    return {
      state: 'unknown',
      defaultInterface,
      tunnelInterfaces: [...tunnelIfaces]
    }
  }

  if (hasTunnelNonDefault) {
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
 */
export function parseWindowsNetRoutesJson(
  jsonText: string,
  ipToInterface?: ReadonlyMap<string, string>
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
  }
  const parsed = JSON.parse(trimmed) as NetRouteRow | NetRouteRow[]
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const out: RouteEntry[] = []
  for (const row of rows) {
    const dest = typeof row.DestinationPrefix === 'string' ? row.DestinationPrefix.trim() : ''
    if (!dest) continue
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
    const prefix = dest.includes('/') ? `/${dest.split('/')[1]}` : ''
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
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(stdout)
      const serverMatch = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(stdout)
      if (enabled) {
        return {
          enabled: true,
          server: serverMatch?.[1]?.trim() || undefined,
          source: 'windows-registry'
        }
      }
    } catch {
      /* ignore */
    }
  } else if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 1500 })
      const httpOn = /HTTPEnable\s*:\s*1/.test(stdout)
      const httpsOn = /HTTPSEnable\s*:\s*1/.test(stdout)
      const socksOn = /SOCKSEnable\s*:\s*1/.test(stdout)
      if (httpOn || httpsOn || socksOn) {
        const host =
          /(?:SOCKSProxy|HTTPSProxy|HTTPProxy)\s*:\s*(\S+)/.exec(stdout)?.[1] || ''
        const port =
          /(?:SOCKSPort|HTTPSPort|HTTPPort)\s*:\s*(\d+)/.exec(stdout)?.[1] || ''
        return {
          enabled: true,
          server: host && port ? `${host}:${port}` : host || undefined,
          source: 'macos-scutil'
        }
      }
    } catch {
      /* ignore */
    }
  }

  return { enabled: false, source: 'none' }
}

/**
 * Check whether the OS routing table sends `targetUrlOrHost` through an active VPN tunnel.
 * Used under `'respect-vpn'` + `'split-tunnel'` so VPN-routed destinations are never bypassed.
 * Fails closed (`true`) when routing inspection fails on an active split-tunnel VPN.
 */
export async function isDestinationViaTunnel(
  targetUrlOrHost: string,
  tunnelInterfaces: readonly string[],
  tunnelIfIndexes?: ReadonlySet<number>
): Promise<boolean> {
  if (tunnelInterfaces.length === 0) return false
  let host = targetUrlOrHost.trim()
  try {
    host = new URL(host).hostname
  } catch {
    host = host.replace(/^\[|\]$/g, '')
  }
  if (!host) return false
  const ipVer = isIP(host)
  let ip = ipVer !== 0 ? host : ''
  if (!ip) {
    try {
      const hit = await dnsLookup(host, { family: 4 })
      ip = hit.address
    } catch {
      return true
    }
  }
  const tunnelSet = new Set(tunnelInterfaces.map((s) => s.toLowerCase()))
  try {
    if (process.platform === 'win32' && isIP(ip) === 4 && tunnelIfIndexes && tunnelIfIndexes.size > 0) {
      const bestIdx = await lookupWindowsBestInterface(ip)
      if (bestIdx === undefined) return true
      return tunnelIfIndexes.has(bestIdx)
    }
    if (process.platform === 'linux') {
      const { stdout } = await execFileAsync('ip', ['route', 'get', ip], { timeout: 1500 })
      const dev = parseLinuxRouteGet(stdout)
      if (!dev) return true
      return tunnelSet.has(dev.toLowerCase()) || isTunnelInterfaceName(dev)
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('route', ['-n', 'get', ip], { timeout: 1500 })
      const m = /^\s*interface:\s*(\S+)/m.exec(stdout)
      const dev = m?.[1]?.trim()
      if (!dev) return true
      return tunnelSet.has(dev.toLowerCase()) || isTunnelInterfaceName(dev)
    }
  } catch {
    return true
  }
  return false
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
  }
): Promise<VpnStatus> {
  const now = Date.now()
  const knownTunnels = new Set<string>(opts?.knownTunnelInterfaces ?? [])
  if (opts?.adapterDescriptions) {
    for (const [alias, desc] of opts.adapterDescriptions.entries()) {
      if (isVpnDescription(desc)) knownTunnels.add(alias)
    }
  }
  const reqSig = buildCacheSig(knownTunnels, opts?.adapterDescriptions)
  // Never let an un-enriched call satisfy (or poison) a caller supplying adapter descriptions/tunnels.
  if (
    !opts?.force &&
    cachedStatus &&
    now - cachedStatus.checkedAt < CACHE_TTL_MS &&
    cachedSig === reqSig
  ) {
    const targetViaTunnel =
      policy === 'respect-vpn' && cachedStatus.state === 'split-tunnel' && opts?.targetUrl
        ? await isDestinationViaTunnel(opts.targetUrl, cachedStatus.tunnelInterfaces, opts.tunnelIfIndexes)
        : false
    return {
      ...cachedStatus,
      blocksDirectBypass: computeBlocksDirectBypass(policy, cachedStatus.state, targetViaTunnel)
    }
  }

  const systemProxy = await detectSystemProxy()
  let parsed: ParsedRouteTable = { state: 'unknown', tunnelInterfaces: [] }

  try {
    if (process.platform === 'win32') {
      let routes: RouteEntry[] = []
      // Primary: locale-independent Get-NetRoute JSON (works on non-English Windows).
      // Keep non-default L3 TUN routes whose NextHop is 0.0.0.0/:: (e.g. Tailscale 100.64.0.0/10,
      // WireGuard/Wintun/Sing-box split-tunnel); exclude only loopback, link-local, multicast,
      // broadcast, and /32 or /128 host routes.
      try {
        const ps =
          "$ifm = @{}; Get-NetIPInterface -ErrorAction SilentlyContinue | ForEach-Object { $ifm[\"$($_.InterfaceIndex):$($_.AddressFamily)\"] = $_.InterfaceMetric }; Get-NetRoute -ErrorAction SilentlyContinue | Where-Object { ($_.DestinationPrefix -match '^(0\\.0\\.0\\.0/(0|1)|128\\.0\\.0\\.0/1|::/(0|1)|8000::/1)$') -or ($_.DestinationPrefix -notmatch '^(127\\.|169\\.254\\.|224\\.|239\\.|255\\.|::1/|fe80:|ff00:)' -and $_.DestinationPrefix -notmatch '/(32|128)$') } | ForEach-Object { [PSCustomObject]@{ DestinationPrefix = $_.DestinationPrefix; NextHop = $_.NextHop; InterfaceAlias = $_.InterfaceAlias; InterfaceIndex = $_.InterfaceIndex; RouteMetric = $_.RouteMetric; InterfaceMetric = $ifm[\"$($_.InterfaceIndex):$($_.AddressFamily)\"]; AddressFamily = [string]$_.AddressFamily } } | ConvertTo-Json -Compress"
        const { stdout } = await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', ps],
          { timeout: 4500, windowsHide: true }
        )
        routes = parseWindowsNetRoutesJson(stdout, opts?.ipToInterface)
      } catch {
        routes = []
      }
      // Fallback: classic `route print` (English Windows or restricted PowerShell environments).
      if (routes.length === 0) {
        const [v4Res, v6Res] = await Promise.allSettled([
          execFileAsync('route', ['print', '-4'], { timeout: 2500, windowsHide: true }),
          execFileAsync('route', ['print', '-6'], { timeout: 2500, windowsHide: true })
        ])
        if (v4Res.status === 'fulfilled') {
          routes.push(...parseWindowsRoutes(v4Res.value.stdout, 4, opts?.ipToInterface))
        }
        if (v6Res.status === 'fulfilled') {
          routes.push(...parseWindowsRoutes(v6Res.value.stdout, 6, opts?.ipToInterface))
        }
      }
      parsed = classifyRoutes(routes, knownTunnels)
    } else if (process.platform === 'linux') {
      const [v4Res, v6Res, getV4Res, getV6Res] = await Promise.allSettled([
        execFileAsync('ip', ['-4', 'route', 'show'], { timeout: 2000 }),
        execFileAsync('ip', ['-6', 'route', 'show'], { timeout: 2000 }),
        execFileAsync('ip', ['-4', 'route', 'get', '1.1.1.1'], { timeout: 2000 }),
        execFileAsync('ip', ['-6', 'route', 'get', '2606:4700:4700::1111'], { timeout: 2000 })
      ])
      const routes: RouteEntry[] = []
      const effectiveDefaultIfaces: string[] = []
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
      parsed = classifyRoutes(routes, knownTunnels, { effectiveDefaultIfaces })
    } else if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('netstat', ['-rn'], { timeout: 2000 })
      parsed = classifyRoutes(parseMacRoutes(stdout), knownTunnels)
    }
  } catch {
    parsed = { state: 'unknown', tunnelInterfaces: [] }
  }

  const targetViaTunnel =
    policy === 'respect-vpn' && parsed.state === 'split-tunnel' && opts?.targetUrl
      ? await isDestinationViaTunnel(opts.targetUrl, parsed.tunnelInterfaces, opts.tunnelIfIndexes)
      : false
  const status: VpnStatus = {
    state: parsed.state,
    defaultInterface: parsed.defaultInterface,
    tunnelInterfaces: parsed.tunnelInterfaces,
    systemProxy,
    blocksDirectBypass: computeBlocksDirectBypass(policy, parsed.state, targetViaTunnel),
    checkedAt: now
  }
  cachedStatus = status
  cachedSig = reqSig
  return status
}
