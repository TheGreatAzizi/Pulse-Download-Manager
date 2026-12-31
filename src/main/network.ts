import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'
import type { Dispatcher } from 'undici'
import type {
  LaneTestEntry,
  LaneTestResult,
  NetworkAdapter,
  NetworkLane,
  Settings,
  VpnStatus
} from '@shared/types'
import { describeFetchError, ipv4Subnet, isLaneOffPeak, isLoopbackHost, parseIpv4Bytes, parseIpv6Hextets } from '@shared/network'
import { parseProxy } from '@shared/proxy'
import {
  bindingModeForLane,
  createEphemeralLaneDispatcher,
  fetchWithDispatcher,
  isProxyAuthError,
  setAdapterDnsResolver,
  syncLaneDispatchers
} from './proxy'
import { lookupWindowsIfIndex, probeDeviceBinding } from './deviceBinding'
import { sanitizeRedirectHeaders } from './engines/httpValidation'
import { lookupLaneIsp } from './ispLookup'
import { detectVpnStatus, isTunnelInterfaceName, isVpnDescription } from './vpnDetector'
import type { LaneQuotaLedger } from './laneQuota'

const DNS_ZONE_RE = /^[A-Za-z0-9._-]+$/

export function normalizeDnsServers(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,;]+/) : []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (typeof item !== 'string') continue
    let trimmed = item.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('[')) {
      const closeIdx = trimmed.indexOf(']')
      if (closeIdx <= 1) continue
      const tail = trimmed.slice(closeIdx + 1)
      if (tail && !/^:\d+$/.test(tail)) continue
      trimmed = trimmed.slice(1, closeIdx)
      if (trimmed.includes('[') || trimmed.includes(']')) continue
    } else if (trimmed.includes('[') || trimmed.includes(']')) {
      continue
    } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(trimmed)) {
      trimmed = trimmed.split(':')[0]
    }
    const pctIdx = trimmed.indexOf('%')
    const ipPart = pctIdx === -1 ? trimmed : trimmed.slice(0, pctIdx)
    const zone = pctIdx === -1 ? undefined : trimmed.slice(pctIdx + 1)
    if (pctIdx !== -1 && (!zone || !DNS_ZONE_RE.test(zone))) continue

    const v4 = parseIpv4Bytes(ipPart)
    if (v4) {
      if (zone) continue
      if (v4[0] === 0 && v4[1] === 0 && v4[2] === 0 && v4[3] === 0) continue
      const normalized = v4.join('.')
      if (seen.has(normalized)) continue
      seen.add(normalized)
      out.push(normalized)
      if (out.length >= 4) break
      continue
    }
    const v6 = parseIpv6Hextets(ipPart)
    if (!v6 || v6.every((h) => h === 0)) continue
    // Reject deprecated site-local IPv6 DNS servers (fec0::/10, e.g. Windows dummy DNS).
    if ((v6[0] & 0xffc0) === 0xfec0) continue
    // Preserve scoped link-local IPv6 DNS servers (fe80::...%zone); drop unscoped link-local.
    if ((v6[0] & 0xffc0) === 0xfe80 && !zone) continue
    const normalized = zone ? `${ipPart}%${zone}` : ipPart
    if (seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
    if (out.length >= 4) break
  }
  return out
}

const execFileAsync = promisify(execFile)

/** Pure virtual container/hypervisor interfaces that never represent a usable internet uplink. */
const VIRTUAL_BRIDGE_PATTERN =
  /virtual|vEthernet|VMware|VirtualBox|Host-Only|Hyper-V|Loopback|Docker|WSL|Bluetooth|Npcap|Radmin|Hamachi|^(br-|veth|virbr|vboxnet|vmnet|cni|flannel|cbr|dummy)/i

const USB_TETHER_PATTERN =
  /iphone|apple mobile device|ipheth|rndis|remote ndis|usb tether|samsung.*usb|android|ipad/i

const SIM_MODEM_PATTERN =
  /mobile broadband|wwan|cellular|\blte\b|\b5g(?!b|hz|bit)|\b4g(?!b|hz|bit)|\brmnet\b|\besim\b|\bsim\b/i

const CELLULAR_PATTERN =
  /iphone|apple mobile device|ipheth|rndis|remote ndis|usb tether|android|cellular|wwan|\blte\b|\b5g(?!b|hz|bit)|\b4g(?!b|hz|bit)|\brmnet\b|tether|ipad|mobile/i

const GENERIC_USB_SERIALS = new Set([
  '0123456789abcdef',
  '1234567890abcdef',
  '0000000000000000',
  'ffffffffffffffff'
])

const GENERIC_BUS_DESC_PATTERN =
  /^(samsung_android|android|rndis|adb|usb composite|remote ndis|composite device)/i

function isValidUsbSerial(raw: string | undefined): boolean {
  if (!raw) return false
  const s = raw.trim()
  if (s.length < 6 || s.length > 48 || s.includes('&')) return false
  if (!/^[A-Za-z0-9._-]+$/.test(s)) return false
  if (GENERIC_USB_SERIALS.has(s.toLowerCase()) || /^0+$/.test(s)) return false
  return true
}

let ipToInterfaceCache = new Map<string, string>()
let dnsServersByAdapter = new Map<string, string[]>()
let detailedScanGeneration = 0

/**
 * iPhone/iPad Personal Hotspot hands out 172.20.10.0/28 (netmask 255.255.255.240)
 * over USB, Wi-Fi, and Bluetooth alike on every OS (ported from net-merge internal/nics).
 */
export function isIosHotspotAddress(address: string, netmask?: string): boolean {
  if (!address || netmask !== '255.255.255.240') return false
  const parts = address.split('.').map(Number)
  return (
    parts.length === 4 &&
    parts[0] === 172 &&
    parts[1] === 20 &&
    parts[2] === 10 &&
    parts[3] >= 0 &&
    parts[3] <= 15
  )
}

/** Return cached DHCP/OS DNS servers for a direct adapter (populated by listNetworkAdaptersDetailed). */
export function getAdapterDnsServers(idOrDevice: string): string[] | undefined {
  return dnsServersByAdapter.get(idOrDevice)
}

setAdapterDnsResolver(getAdapterDnsServers)

interface WindowsAdapterMeta {
  index?: number
  description: string
  ssid?: string
  usbSerial?: string
  modelName?: string
  hasGateway: boolean
  isVirtualBridge: boolean
  isUsbTether: boolean
  isSimModem: boolean
  isPhone: boolean
  dnsServers: string[]
}

const WINDOWS_USB_META_PS = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$raw = $env:PULSE_USB_ALIASES_JSON
if (-not $raw) { exit 0 }
$parsed = $raw | ConvertFrom-Json
if ($parsed -is [System.Array]) { $aliases = $parsed } else { $aliases = @($parsed) }
$wpd = @()
try {
  $wpd = @(Get-PnpDevice -Class 'WPD' -PresentOnly -ErrorAction SilentlyContinue | ForEach-Object {
    $cid = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName 'DEVPKEY_Device_ContainerId' -ErrorAction SilentlyContinue).Data
    [PSCustomObject]@{ Name = $_.FriendlyName; Cid = [string]$cid }
  })
} catch {}
$rows = @()
foreach ($alias in $aliases) {
  $na = Get-NetAdapter -Name ([string]$alias) -ErrorAction SilentlyContinue
  if (-not $na -or -not $na.PnPDeviceID) { continue }
  $props = Get-PnpDeviceProperty -InstanceId $na.PnPDeviceID -KeyName 'DEVPKEY_Device_Parent','DEVPKEY_Device_ContainerId' -ErrorAction SilentlyContinue
  $parent = [string](($props | Where-Object { $_.KeyName -eq 'DEVPKEY_Device_Parent' }).Data)
  $cid = [string](($props | Where-Object { $_.KeyName -eq 'DEVPKEY_Device_ContainerId' }).Data)
  $busDesc = ''
  if ($parent) {
    $busDesc = [string]((Get-PnpDeviceProperty -InstanceId $parent -KeyName 'DEVPKEY_Device_BusReportedDeviceDesc' -ErrorAction SilentlyContinue).Data)
  }
  $wpdName = ''
  if ($cid) {
    $hit = $wpd | Where-Object { $_.Cid -eq $cid -and $_.Name } | Select-Object -First 1
    if ($hit) { $wpdName = [string]$hit.Name }
  }
  $rows += [PSCustomObject]@{ Alias = [string]$alias; Parent = $parent; BusDesc = $busDesc; WpdName = $wpdName }
}
$rows | ConvertTo-Json -Compress
`

/** Build static PowerShell command + JSON env payload (never interpolates OS aliases into code). */
export function buildWindowsUsbMetaExec(aliases: string[]): {
  script: string
  env: Record<string, string>
} {
  return {
    script: WINDOWS_USB_META_PS,
    env: { PULSE_USB_ALIASES_JSON: JSON.stringify(aliases) }
  }
}

/**
 * Best-effort USB serial & WPD/MTP model lookup for Windows USB-tethered phones.
 * Runs ONLY when at least one USB-tether adapter is present (0 ms overhead otherwise).
 */
async function readWindowsUsbMeta(
  aliases: string[]
): Promise<Map<string, { usbSerial?: string; modelName?: string }>> {
  const out = new Map<string, { usbSerial?: string; modelName?: string }>()
  if (process.platform !== 'win32' || aliases.length === 0) return out
  const execSpec = buildWindowsUsbMetaExec(aliases)
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', execSpec.script],
      { timeout: 5000, windowsHide: true, env: { ...process.env, ...execSpec.env } }
    )
    const trimmed = stdout.trim()
    if (!trimmed) return out
    type UsbRow = { Alias?: string; Parent?: string; BusDesc?: string; WpdName?: string }
    const parsed = JSON.parse(trimmed) as UsbRow | UsbRow[]
    for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!row?.Alias) continue
      const tail = row.Parent ? row.Parent.split('\\').pop() : undefined
      const usbSerial = isValidUsbSerial(tail) ? tail!.trim() : undefined
      const wpd = row.WpdName?.trim()
      const bus = row.BusDesc?.trim()
      const modelName =
        wpd && !GENERIC_BUS_DESC_PATTERN.test(wpd)
          ? wpd.slice(0, 80)
          : bus && !GENERIC_BUS_DESC_PATTERN.test(bus)
            ? bus.slice(0, 80)
            : undefined
      if (usbSerial || modelName) out.set(row.Alias, { usbSerial, modelName })
    }
  } catch {
    /* best effort */
  }
  return out
}

/** Read active Wi-Fi SSIDs per interface name on Windows (best effort, ~50 ms). */
async function readWindowsWifiSsids(): Promise<Map<string, string>> {
  const ssids = new Map<string, string>()
  if (process.platform !== 'win32') return ssids
  try {
    const { stdout } = await execFileAsync('netsh', ['wlan', 'show', 'interfaces'], {
      timeout: 2500,
      windowsHide: true
    })
    let currentName: string | null = null
    for (const raw of stdout.split(/\r?\n/)) {
      const nameMatch = /^\s*Name\s*:\s*(.+?)\s*$/i.exec(raw)
      if (nameMatch) {
        currentName = nameMatch[1].trim()
        continue
      }
      if (!currentName) continue
      // Match SSID strictly (never BSSID).
      const ssidMatch = /^\s*SSID\s*:\s*(.+?)\s*$/i.exec(raw)
      if (ssidMatch) {
        const ssid = ssidMatch[1].trim()
        if (ssid) ssids.set(currentName, ssid)
        currentName = null
      }
    }
  } catch {
    /* non-English output or no wireless interfaces */
  }
  return ssids
}

const WIN_META_TTL_MS = 10_000
let winMetaCache: { sig: string; at: number; map: Map<string, WindowsAdapterMeta> } | null = null

function adapterSignature(): string {
  return Object.entries(networkInterfaces())
    .map(([k, list]) => `${k}:${(list || []).filter((i) => !i.internal).map((i) => i.address).sort().join(',')}`)
    .sort()
    .join('|')
}

function adapterKind(device: string, isUsb: boolean, isTunnel: boolean): NetworkAdapter['kind'] {
  if (isTunnel) return 'vpn'
  if (/wi-?fi|wlan|wireless|802\.11|airport|^wl/i.test(device)) return 'wifi'
  if (isUsb || USB_TETHER_PATTERN.test(device)) return 'usb'
  if (SIM_MODEM_PATTERN.test(device)) return 'cellular'
  if (/ethernet|eth\d|enp\d|ens\d|eno\d|^en\d/i.test(device)) return 'ethernet'
  return 'other'
}

function adapterName(device: string, address: string): string {
  const label = device.replace(/\s+/g, ' ').trim() || 'Network'
  return `${label} (${address})`
}

function isUsableIpv6(address: string): boolean {
  const lower = address.toLowerCase()
  if (!lower || lower === '::1' || lower === '::') return false
  if (lower.startsWith('fe80:')) return false // link-local
  if (lower.startsWith('fc') || lower.startsWith('fd')) return false // ULA (private)
  return true
}

/** Read Linux sysfs ifindex and optional USB serial for tethered phones with random MACs. */
async function readLinuxMetadata(
  device: string
): Promise<{ interfaceIndex?: number; usbSerial?: string; isUsb: boolean }> {
  const sysPath = `/sys/class/net/${device}`
  let interfaceIndex: number | undefined
  let usbSerial: string | undefined
  let isUsb = /^usb|^rndis/i.test(device)

  if (!existsSync(sysPath)) return { isUsb }

  try {
    const rawIdx = (await readFile(`${sysPath}/ifindex`, 'utf8')).trim()
    const idx = Number(rawIdx)
    if (Number.isInteger(idx) && idx > 0) interfaceIndex = idx
  } catch {
    /* ignore */
  }

  try {
    const usbDevice = await realpath(`${sysPath}/device/..`)
    if (usbDevice.includes('/usb')) {
      isUsb = true
      const serial = (await readFile(`${usbDevice}/serial`, 'utf8')).trim()
      if (isValidUsbSerial(serial)) usbSerial = serial
    }
  } catch {
    /* ignore */
  }

  return { interfaceIndex, usbSerial, isUsb }
}

export function parseIpconfigAll(output: string): Map<string, WindowsAdapterMeta> {
  const map = new Map<string, WindowsAdapterMeta>()
  let currentAlias: string | null = null
  let currentDesc = ''
  let currentHasGw = false
  let currentDns: string[] = []
  let inGatewayContinuation = false
  let inDnsContinuation = false

  const flush = (): void => {
    if (!currentAlias) return
    const isUsbTether = USB_TETHER_PATTERN.test(currentDesc) || USB_TETHER_PATTERN.test(currentAlias)
    const isSimModem =
      !isUsbTether &&
      (SIM_MODEM_PATTERN.test(currentDesc) || SIM_MODEM_PATTERN.test(currentAlias))
    map.set(currentAlias, {
      description: currentDesc,
      hasGateway: currentHasGw,
      isVirtualBridge:
        VIRTUAL_BRIDGE_PATTERN.test(currentDesc) || VIRTUAL_BRIDGE_PATTERN.test(currentAlias),
      isUsbTether,
      isSimModem,
      isPhone: isUsbTether,
      dnsServers: normalizeDnsServers(currentDns)
    })
  }

  for (const raw of output.split(/\r?\n/)) {
    const headerMatch = /^(?:Ethernet|Wireless LAN|Unknown|PPP|Tunnel|Mobile Broadband) adapter (.+?):\s*$/i.exec(raw)
    if (headerMatch) {
      flush()
      currentAlias = headerMatch[1].trim()
      currentDesc = ''
      currentHasGw = false
      currentDns = []
      inGatewayContinuation = false
      inDnsContinuation = false
      continue
    }
    // Any other non-indented top-level section header terminates the previous adapter section
    // so metadata (especially DNS servers) never leaks onto the preceding adapter.
    if (/^\S.*:\s*$/.test(raw)) {
      flush()
      currentAlias = null
      currentDesc = ''
      currentHasGw = false
      currentDns = []
      inGatewayContinuation = false
      inDnsContinuation = false
      continue
    }
    if (!currentAlias) continue
    const descMatch = /^\s+Description(?:\s*\.)*\s*:\s*(.+?)\s*$/i.exec(raw)
    if (descMatch) {
      currentDesc = descMatch[1].trim()
      inGatewayContinuation = false
      inDnsContinuation = false
      continue
    }
    const gwMatch = /^\s+Default Gateway(?:\s*\.)*\s*:\s*(.*?)\s*$/i.exec(raw)
    if (gwMatch) {
      const val = gwMatch[1].trim()
      if (val && val !== '::' && val !== '0.0.0.0') currentHasGw = true
      inGatewayContinuation = true
      inDnsContinuation = false
      continue
    }
    const dnsMatch = /^\s+DNS Servers(?:\s*\.)*\s*:\s*(.*?)\s*$/i.exec(raw)
    if (dnsMatch) {
      const val = dnsMatch[1].trim()
      if (val && val !== '::' && val !== '0.0.0.0') currentDns.push(val)
      inDnsContinuation = true
      inGatewayContinuation = false
      continue
    }
    if (inGatewayContinuation && /^\s+[0-9a-fA-F.:%]+\s*$/.test(raw)) {
      const val = raw.trim()
      if (val && val !== '::' && val !== '0.0.0.0') {
        currentHasGw = true
      }
      continue
    }
    if (inDnsContinuation && /^\s+[0-9a-fA-F.:%A-Za-z0-9_-]+\s*$/.test(raw)) {
      const val = raw.trim()
      if (val && val !== '::' && val !== '0.0.0.0') currentDns.push(val)
      continue
    }
    if (/^\s+[A-Za-z]/.test(raw)) {
      inGatewayContinuation = false
      inDnsContinuation = false
    }
  }
  flush()
  return map
}

/**
 * Read Windows InterfaceIndex (via koffi iphlpapi.dll, <1 ms), InterfaceDescription,
 * and default gateway presence (via fast `ipconfig /all`, ~150 ms, with language-independent
 * CIM fallback for non-English Windows). Cached for 10s or until interface addresses change.
 */
async function readWindowsAdapterMeta(): Promise<Map<string, WindowsAdapterMeta>> {
  if (process.platform !== 'win32') return new Map()
  const sig = adapterSignature()
  const now = Date.now()
  if (winMetaCache && winMetaCache.sig === sig && now >= winMetaCache.at && now - winMetaCache.at < WIN_META_TTL_MS) {
    return winMetaCache.map
  }

  let map = new Map<string, WindowsAdapterMeta>()
  const wifiSsidsPromise = readWindowsWifiSsids()
  try {
    const { stdout } = await execFileAsync('ipconfig', ['/all'], {
      timeout: 3000,
      windowsHide: true
    })
    map = parseIpconfigAll(stdout)
  } catch {
    /* fall through to CIM */
  }

  // Fallback for non-English Windows where "Description" / "Default Gateway" are localized.
  // Query Win32_NetworkAdapter ONCE into a hashtable (avoids N+1 CIM queries per adapter).
  if (map.size === 0) {
    try {
      const ps =
        "$names = @{}; Get-CimInstance Win32_NetworkAdapter -ErrorAction SilentlyContinue | ForEach-Object { if ($_.InterfaceIndex) { $names[[string]$_.InterfaceIndex] = $_.NetConnectionID } }; Get-CimInstance Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' | ForEach-Object { [PSCustomObject]@{ Alias = $names[[string]$_.InterfaceIndex]; Index = $_.InterfaceIndex; Desc = $_.Description; HasGw = [bool]($_.DefaultIPGateway); Dns = @($_.DNSServerSearchOrder) } } | ConvertTo-Json -Compress"
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', ps],
        { timeout: 8000, windowsHide: true }
      )
      const trimmed = stdout.trim()
      if (trimmed) {
        type Row = { Alias?: string; Index?: number; Desc?: string; HasGw?: boolean; Dns?: string[] }
        const parsed = JSON.parse(trimmed) as Row | Row[]
        for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
          if (!row.Alias) continue
          const desc = typeof row.Desc === 'string' ? row.Desc : ''
          const isUsbTether = USB_TETHER_PATTERN.test(desc) || USB_TETHER_PATTERN.test(row.Alias)
          const isSimModem =
            !isUsbTether && (SIM_MODEM_PATTERN.test(desc) || SIM_MODEM_PATTERN.test(row.Alias))
          map.set(row.Alias, {
            index: typeof row.Index === 'number' && row.Index > 0 ? row.Index : undefined,
            description: desc,
            hasGateway: row.HasGw === true,
            isVirtualBridge: VIRTUAL_BRIDGE_PATTERN.test(desc) || VIRTUAL_BRIDGE_PATTERN.test(row.Alias),
            isUsbTether,
            isSimModem,
            isPhone: isUsbTether,
            dnsServers: normalizeDnsServers(row.Dns)
          })
        }
      }
    } catch {
      /* best effort */
    }
  }

  const wifiSsids = await wifiSsidsPromise
  if (wifiSsids.size > 0) {
    for (const [alias, ssid] of wifiSsids.entries()) {
      const existing = map.get(alias)
      if (existing) existing.ssid = ssid
    }
  }

  const usbAliases = [...map.entries()]
    .filter(([, meta]) => meta.isUsbTether && !meta.isVirtualBridge)
    .map(([alias]) => alias)
  if (usbAliases.length > 0) {
    const usbMeta = await readWindowsUsbMeta(usbAliases)
    for (const [alias, info] of usbMeta.entries()) {
      const existing = map.get(alias)
      if (!existing) continue
      if (info.usbSerial) existing.usbSerial = info.usbSerial
      if (info.modelName) existing.modelName = info.modelName
    }
  }

  if (map.size > 0) {
    winMetaCache = { sig, at: now, map }
  }
  return map
}

/**
 * Synchronous active adapter discovery (fast path used by UI & IPC).
 * Uses stable interface device name as `id` (not IPv4 address), filters link-local
 * (169.254.*, fe80:*), marks virtual VPN/TUN interfaces instead of silently dropping them,
 * and flags same-subnet IPv4 collisions between physical adapters.
 */
function buildAdapterSnapshot(): { adapters: NetworkAdapter[]; ipToInterface: Map<string, string> } {
  const adapters: NetworkAdapter[] = []
  const ipMap = new Map<string, string>()

  for (const [device, addresses] of Object.entries(networkInterfaces())) {
    if (!addresses || VIRTUAL_BRIDGE_PATTERN.test(device)) continue
    const isTunnel = isTunnelInterfaceName(device)
    let ipv4: { address: string; netmask: string } | null = null
    let ipv6Address: string | undefined
    let iosHotspot = false

    for (const info of addresses) {
      if (info.internal) continue
      const family = String(info.family)
      if (family === 'IPv4' || family === '4') {
        const address = info.address
        if (!address || address.startsWith('169.254.') || address === '0.0.0.0') continue
        ipMap.set(address, device)
        if (!ipv4) {
          ipv4 = { address, netmask: info.netmask || '255.255.255.0' }
          if (isIosHotspotAddress(address, info.netmask)) iosHotspot = true
        }
      } else if ((family === 'IPv6' || family === '6') && !ipv6Address && isUsableIpv6(info.address)) {
        ipv6Address = info.address
      }
    }

    if (!ipv4 && !ipv6Address) continue
    const primaryAddr = ipv4 ? ipv4.address : ipv6Address!
    const subnet = ipv4 ? ipv4Subnet(ipv4.address, ipv4.netmask) : undefined
    const kind = adapterKind(device, iosHotspot, isTunnel)

    adapters.push({
      id: device,
      device,
      name: adapterName(device, primaryAddr),
      address: primaryAddr,
      ipv6Address: ipv4 ? ipv6Address : undefined,
      family: ipv4 ? 'IPv4' : 'IPv6',
      kind,
      subnet,
      isPhone: (iosHotspot && !isTunnel) || undefined,
      virtualTunnel: isTunnel || undefined
    })
  }

  // Flag same-subnet collisions among physical adapters (e.g. two Wi-Fi adapters on 192.168.1.0/24).
  const subnetCounts = new Map<string, number>()
  for (const a of adapters) {
    if (a.virtualTunnel || !a.subnet) continue
    subnetCounts.set(a.subnet, (subnetCounts.get(a.subnet) ?? 0) + 1)
  }
  for (const a of adapters) {
    if (!a.virtualTunnel && a.subnet && (subnetCounts.get(a.subnet) ?? 0) > 1) {
      a.sameSubnetCollision = true
    }
  }

  const order: Record<NetworkAdapter['kind'], number> = {
    wifi: 0,
    ethernet: 1,
    usb: 2,
    cellular: 3,
    other: 4,
    vpn: 5
  }
  adapters.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name))
  return { adapters, ipToInterface: ipMap }
}

export function listNetworkAdapters(): NetworkAdapter[] {
  return buildAdapterSnapshot().adapters
}

/**
 * Enriched async adapter discovery: populates OS interfaceIndex and Linux USB serials
 * (filtering duplicate serials shared by cheap tethered devices like 0123456789ABCDEF).
 * Publishes DNS & IP-to-interface caches atomically after the last await (generation-guarded).
 */
export async function listNetworkAdaptersDetailed(): Promise<NetworkAdapter[]> {
  const scanGen = ++detailedScanGeneration
  const { adapters: base, ipToInterface: nextIpMap } = buildAdapterSnapshot()
  if (process.platform === 'linux') {
    const metaEntries = await Promise.all(
      base.map(async (adapter) => ({ adapter, meta: await readLinuxMetadata(adapter.device) }))
    )
    const serialCounts = new Map<string, number>()
    for (const { meta } of metaEntries) {
      if (meta.usbSerial) {
        serialCounts.set(meta.usbSerial, (serialCounts.get(meta.usbSerial) ?? 0) + 1)
      }
    }
    for (const { adapter, meta } of metaEntries) {
      if (meta.interfaceIndex) {
        adapter.interfaceIndex = meta.interfaceIndex
        nextIpMap.set(`if:${meta.interfaceIndex}`, adapter.device)
      }
      if (meta.isUsb && !adapter.virtualTunnel) adapter.kind = 'usb'
      if (meta.usbSerial && (serialCounts.get(meta.usbSerial) ?? 0) === 1) {
        adapter.usbSerial = meta.usbSerial
        adapter.id = `usb:${meta.usbSerial}`
      }
    }
    if (scanGen === detailedScanGeneration) {
      ipToInterfaceCache = nextIpMap
    }
    return base
  } else if (process.platform === 'win32') {
    const metaMap = await readWindowsAdapterMeta()
    const filtered: NetworkAdapter[] = []
    const nextDns = new Map<string, string[]>()
    for (const adapter of base) {
      const meta = metaMap.get(adapter.device)
      if (meta?.isVirtualBridge && !adapter.virtualTunnel) {
        // Drop VirtualBox Host-Only, VMware, Hyper-V, etc. even if aliased as "Ethernet N".
        continue
      }
      if (meta) {
        adapter.hasGateway = meta.hasGateway
        if (meta.description) adapter.description = meta.description
        if (meta.ssid) adapter.ssid = meta.ssid
        if (meta.modelName) adapter.modelName = meta.modelName
        if (meta.isUsbTether && !adapter.virtualTunnel) {
          adapter.isPhone = true
          adapter.kind = 'usb'
        } else if (meta.isSimModem && !adapter.virtualTunnel) {
          adapter.kind = 'cellular'
        }
        if (isVpnDescription(meta.description)) {
          adapter.virtualTunnel = true
          adapter.kind = 'vpn'
          adapter.isPhone = undefined
        }
        if (meta.dnsServers.length > 0) {
          adapter.dnsServers = meta.dnsServers
          nextDns.set(adapter.id, meta.dnsServers)
          nextDns.set(adapter.device, meta.dnsServers)
        }
      }
      const idx = meta?.index ?? (await lookupWindowsIfIndex(adapter.device))
      if (idx) {
        adapter.interfaceIndex = idx
        nextIpMap.set(`if:${idx}`, adapter.device)
      }
      filtered.push(adapter)
    }
    // Assign stable `usb:<serial>` IDs on Windows only when the serial is unique across active adapters.
    const winSerialCounts = new Map<string, number>()
    for (const adapter of filtered) {
      const serial = metaMap.get(adapter.device)?.usbSerial
      if (serial) winSerialCounts.set(serial, (winSerialCounts.get(serial) ?? 0) + 1)
    }
    for (const adapter of filtered) {
      const serial = metaMap.get(adapter.device)?.usbSerial
      if (serial && (winSerialCounts.get(serial) ?? 0) === 1) {
        adapter.usbSerial = serial
        adapter.id = `usb:${serial}`
        if (adapter.dnsServers?.length) nextDns.set(adapter.id, adapter.dnsServers)
      }
    }
    // Recompute same-subnet collisions after dropping virtual bridges (VirtualBox/VMware/Hyper-V).
    const subnetCounts = new Map<string, number>()
    for (const a of filtered) {
      a.sameSubnetCollision = undefined
      if (a.virtualTunnel || !a.subnet) continue
      subnetCounts.set(a.subnet, (subnetCounts.get(a.subnet) ?? 0) + 1)
    }
    for (const a of filtered) {
      if (!a.virtualTunnel && a.subnet && (subnetCounts.get(a.subnet) ?? 0) > 1) {
        a.sameSubnetCollision = true
      }
    }
    if (scanGen === detailedScanGeneration) {
      dnsServersByAdapter = nextDns
      ipToInterfaceCache = nextIpMap
    }
    return filtered
  }
  if (scanGen === detailedScanGeneration) {
    ipToInterfaceCache = nextIpMap
  }
  return base
}

/** Current IP-to-interface map for Windows route parsing. */
export function currentIpToInterfaceMap(): ReadonlyMap<string, string> {
  if (ipToInterfaceCache.size === 0) return buildAdapterSnapshot().ipToInterface
  return ipToInterfaceCache
}

/**
 * Sync active direct lane dispatchers against current OS DHCP addresses.
 * Returns the live adapter list so callers can inspect changes.
 */
export async function refreshNetworkDispatchers(): Promise<NetworkAdapter[]> {
  const adapters = await listNetworkAdaptersDetailed()
  const activeById = new Map<string, string | undefined>()
  const activeIdxById = new Map<string, number | undefined>()
  const activeV6ById = new Map<string, string | undefined>()
  for (const a of adapters) {
    activeById.set(a.id, a.address)
    activeById.set(a.device, a.address)
    activeV6ById.set(a.id, a.ipv6Address)
    activeV6ById.set(a.device, a.ipv6Address)
    if (a.interfaceIndex) {
      activeIdxById.set(a.id, a.interfaceIndex)
      activeIdxById.set(a.device, a.interfaceIndex)
    }
  }
  await syncLaneDispatchers(activeById, activeIdxById, activeV6ById)
  return adapters
}

/**
 * Resolve the effective executable NetworkLane[] for an HTTP download,
 * respecting VPN routing policy, legacy `networkAdapters`, and legacy global `proxy`.
 */
export async function resolveEffectiveLanes(
  settings: Pick<
    Settings,
    'multiNetwork' | 'networkAdapters' | 'networkLanes' | 'vpnMultiNetworkPolicy' | 'proxy'
  >,
  opts?: { forceVpnCheck?: boolean; targetUrl?: string }
): Promise<{ lanes: NetworkLane[]; vpnStatus: VpnStatus }> {
  const adapters = await listNetworkAdaptersDetailed()
  const tunnelSet = new Set(adapters.filter((a) => a.virtualTunnel).map((a) => a.device))
  const tunnelIfIndexes = new Set<number>()
  for (const a of adapters) {
    if (a.virtualTunnel && a.interfaceIndex && a.interfaceIndex > 0) {
      tunnelIfIndexes.add(a.interfaceIndex)
    }
  }
  const descriptions = new Map<string, string>()
  for (const a of adapters) {
    if (a.description) descriptions.set(a.device, a.description)
  }
  const vpnStatus = await detectVpnStatus(settings.vpnMultiNetworkPolicy, {
    force: opts?.forceVpnCheck,
    targetUrl: opts?.targetUrl,
    ipToInterface: ipToInterfaceCache,
    knownTunnelInterfaces: tunnelSet,
    tunnelIfIndexes,
    adapterDescriptions: descriptions
  })

  if (!settings.multiNetwork) {
    return { lanes: [], vpnStatus }
  }

  const savedLanes = Array.isArray(settings.networkLanes) ? settings.networkLanes : []
  const savedDirectById = new Map(
    savedLanes.filter((l) => l.kind === 'direct').map((l) => [l.id, l])
  )
  const legacyChosen = Array.isArray(settings.networkAdapters) ? settings.networkAdapters : []

  const effective: NetworkLane[] = []

  // 1. Proxy lanes:
  // - Loopback and unbound proxies always remain active (the proxy owns the tunnel).
  // - Remote proxies explicitly pinned to a physical NIC/IP/ifindex must NOT bypass VPN when
  //   `vpnStatus.blocksDirectBypass` is true, and are hydrated from live adapter state so DHCP
  //   or interfaceIndex changes never rebuild stale pools.
  for (const lane of savedLanes) {
    if (lane.kind !== 'proxy' || !lane.enabled || !lane.proxyUrl) continue
    const parsedProxy = parseProxy(lane.proxyUrl)
    if (!parsedProxy.ok || !parsedProxy.proxy) continue
    const bound = Boolean(
      lane.interfaceName || lane.interfaceIndex || lane.localAddress || lane.ipv6Address
    )
    const loopbackProxy = isLoopbackHost(parsedProxy.proxy.host)
    if (vpnStatus.blocksDirectBypass && bound && !loopbackProxy) continue
    if (bound && !loopbackProxy) {
      const matched =
        (lane.interfaceName
          ? adapters.find((a) => !a.virtualTunnel && a.device === lane.interfaceName)
          : undefined) ||
        (lane.interfaceIndex
          ? adapters.find((a) => !a.virtualTunnel && a.interfaceIndex === lane.interfaceIndex)
          : undefined) ||
        (lane.localAddress
          ? adapters.find((a) => !a.virtualTunnel && (a.address === lane.localAddress || a.ipv6Address === lane.localAddress))
          : undefined)
      if (!matched) continue
      effective.push({
        ...lane,
        interfaceName: matched.device,
        interfaceIndex: matched.interfaceIndex,
        localAddress: matched.address,
        ipv6Address: matched.ipv6Address
      })
    } else {
      effective.push({ ...lane })
    }
  }

  // A configured global proxy ALWAYS wins (exact v1.0.80 semantics). Use it as a lane unless
  // the user already has an enabled proxy lane of their own.
  const globalProxy = (settings.proxy || '').trim()
  const hasEnabledProxyLane = savedLanes.some((l) => l.kind === 'proxy' && l.enabled && !!l.proxyUrl)
  if (globalProxy && !hasEnabledProxyLane) {
    effective.push({
      id: 'proxy:legacy',
      kind: 'proxy',
      transport: 'unknown',
      label: 'Global proxy',
      enabled: true,
      proxyUrl: globalProxy,
      metered: false,
      maxSpeedBps: 0,
      maxBytesPerTask: 0
    })
  }

  // 2. Direct physical adapters:
  // - Blocked when respect-vpn sees full-tunnel or unknown route state.
  // - Blocked whenever a global proxy is configured so no transfer can ever bypass it and leak
  //   the real IP. To combine a proxy with direct adapters, add it as a proxy lane and clear
  //   the global proxy setting.
  if (!vpnStatus.blocksDirectBypass && !globalProxy) {
    const physical = adapters.filter((a) => !a.virtualTunnel)
    for (const adapter of physical) {
      // Never let a newly connected phone with a different USB serial inherit another phone's
      // saved quota, limit, or custom label merely because Windows reused "Ethernet 3".
      const byExactId = savedDirectById.get(adapter.id)
      const byDevice =
        !byExactId && savedDirectById.get(adapter.device) && !(adapter.usbSerial && savedDirectById.get(adapter.device)!.id.startsWith('usb:'))
          ? savedDirectById.get(adapter.device)
          : undefined
      const byIface =
        !byExactId && !byDevice
          ? savedLanes.find((l) => {
              if (l.kind !== 'direct' || l.interfaceName !== adapter.device) return false
              if (adapter.usbSerial && l.id.startsWith('usb:') && l.id !== adapter.id) return false
              if (!adapter.usbSerial && l.id.startsWith('usb:')) return false
              return true
            })
          : undefined
      const saved = byExactId ?? byDevice ?? byIface
      const legacyEnabled =
        legacyChosen.length === 0 ||
        legacyChosen.includes(adapter.id) ||
        legacyChosen.includes(adapter.device) ||
        legacyChosen.includes(adapter.address)
      const enabled = saved ? saved.enabled : legacyEnabled
      if (!enabled) continue

      const isCellularOrPhone =
        adapter.kind === 'usb' ||
        adapter.kind === 'cellular' ||
        adapter.isPhone === true ||
        CELLULAR_PATTERN.test(adapter.device)

      effective.push({
        // Keep an existing matched lane ID (e.g. legacy "Ethernet 3") so quota usage & labels stay intact,
        // while keeping distinct USB serials isolated.
        id: saved ? saved.id : adapter.id,
        kind: 'direct',
        transport: saved?.transport ?? (isCellularOrPhone ? 'cellular' : 'physical'),
        label: saved?.label || adapter.device,
        enabled: true,
        interfaceName: adapter.device,
        interfaceIndex: adapter.interfaceIndex,
        localAddress: adapter.address,
        ipv6Address: adapter.ipv6Address,
        family: adapter.family === 'IPv6' ? 6 : 4,
        // Default phones and SIM modems to metered until the user explicitly opts out.
        metered: saved ? saved.metered : isCellularOrPhone,
        phone: saved?.phone ?? adapter.isPhone === true,
        maxSpeedBps: saved?.maxSpeedBps ?? 0,
        maxBytesPerTask: saved?.maxBytesPerTask ?? 0,
        quotaLimitBytes: saved?.quotaLimitBytes,
        quotaPeriod: saved?.quotaPeriod,
        quotaResetDay: saved?.quotaResetDay,
        quotaOffPeakEnabled: saved?.quotaOffPeakEnabled,
        quotaOffPeakStart: saved?.quotaOffPeakStart,
        quotaOffPeakEnd: saved?.quotaOffPeakEnd,
        adapterKind: adapter.kind,
        description: adapter.description,
        ssid: adapter.ssid,
        modelName: adapter.modelName
      })
    }
  }

  return { lanes: effective, vpnStatus }
}

/**
 * Legacy helper returning selected physical IPv4/IPv6 addresses for non-lane callers.
 */
export function selectedNetworkAdapters(
  settings: Pick<Settings, 'multiNetwork' | 'networkAdapters'>
): string[] {
  if (!settings.multiNetwork) return []
  const available = listNetworkAdapters().filter((a) => !a.virtualTunnel)
  const chosen = Array.isArray(settings.networkAdapters) ? settings.networkAdapters : []
  const usable = chosen.length
    ? available.filter(
        (adapter) =>
          chosen.includes(adapter.id) ||
          chosen.includes(adapter.device) ||
          chosen.includes(adapter.address)
      )
    : available
  return usable.length > 1 ? usable.map((adapter) => adapter.address) : []
}

export const DEFAULT_LANE_TEST_URLS = [
  'https://api.ipify.org?format=json',
  'https://1.1.1.1/cdn-cgi/trace',
  'https://icanhazip.com/',
  'https://ifconfig.me/ip'
]

function normalizeEgressIpCandidate(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('%')) return undefined
  const v4 = parseIpv4Bytes(trimmed)
  if (v4) return v4.join('.')
  const v6 = parseIpv6Hextets(trimmed)
  if (v6) return v6.map((h) => h.toString(16)).join(':')
  return undefined
}

function parseEgressIp(body: string, contentType: string | null): string | undefined {
  const trimmed = body.trim()
  if (!trimmed) return undefined
  if (contentType?.includes('json') || trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as { ip?: unknown }
      if (typeof obj?.ip === 'string') {
        const parsed = normalizeEgressIpCandidate(obj.ip)
        if (parsed) return parsed
      }
    } catch {
      /* fall through */
    }
  }
  const traceMatch = /^ip=([^\s]+)$/m.exec(trimmed)
  if (traceMatch?.[1]) {
    const parsed = normalizeEgressIpCandidate(traceMatch[1])
    if (parsed) return parsed
  }
  return normalizeEgressIpCandidate(trimmed)
}

function isFatalLaneError(err: unknown, httpStatus?: number): boolean {
  if (httpStatus === 407 || isProxyAuthError(err)) return true
  let cur: unknown = err
  for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
    const obj = cur as { code?: unknown; message?: unknown; cause?: unknown }
    const code = typeof obj.code === 'string' ? obj.code : ''
    if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || code === 'EADDRNOTAVAIL') return true
    if (typeof obj.message === 'string' && /No adapter owns|No usable IPv[46] source/i.test(obj.message)) {
      return true
    }
    cur = obj.cause
  }
  return false
}

/**
 * Opt-in lane connectivity & egress test (runs ONLY when the user clicks "Test lanes").
 * Tries fallback IP echo endpoints when no custom URL is provided, surfaces real errno
 * details (instead of generic "fetch failed"), and stops immediately on fatal routing
 * errors (ENETUNREACH / HTTP 407). Reports 'possible-shared-wan' (CGNAT caveat).
 */
const MAX_LANE_TEST_BODY_BYTES = 16 * 1024

async function readBodyCapped(
  res: Response,
  maxBytes: number
): Promise<{ text: string; retainedBytes: number; receivedBytes: number }> {
  if (!res.body) return { text: '', retainedBytes: 0, receivedBytes: 0 }
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let retainedBytes = 0
  let receivedBytes = 0
  try {
    while (retainedBytes < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value?.byteLength) continue
      receivedBytes += value.byteLength
      const take = Math.min(value.byteLength, maxBytes - retainedBytes)
      chunks.push(Buffer.from(value.buffer, value.byteOffset, take))
      retainedBytes += take
      if (take < value.byteLength) break
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return { text: Buffer.concat(chunks, retainedBytes).toString('utf8'), retainedBytes, receivedBytes }
}

/**
 * Identify the active physical adapter ID behind the OS default route so fallback
 * 'default' traffic (when Multi-Network is off or VPN blocks direct lanes) still bills
 * that adapter's quota ledger accurately.
 */
export async function resolveDefaultQuotaLaneId(
  savedLanes: readonly NetworkLane[] = []
): Promise<string | undefined> {
  try {
    const adapters = await listNetworkAdaptersDetailed()
    const physical = adapters.filter((a) => !a.virtualTunnel)
    if (physical.length === 0) return undefined
    const withGw = physical.filter((a) => a.hasGateway)
    const target = withGw.length === 1 ? withGw[0] : physical.length === 1 ? physical[0] : undefined
    const matchSaved = (adapter: NetworkAdapter): NetworkLane | undefined =>
      savedLanes.find((l) => {
        if (l.kind !== 'direct') return false
        if (l.id === adapter.id) return true
        if (l.interfaceName !== adapter.device) return false
        if (adapter.usbSerial && l.id.startsWith('usb:') && l.id !== adapter.id) return false
        if (!adapter.usbSerial && l.id.startsWith('usb:')) return false
        return true
      })
    if (!target) {
      const tunnelSet = new Set(adapters.filter((a) => a.virtualTunnel).map((a) => a.device))
      const descriptions = new Map<string, string>()
      for (const a of adapters) {
        if (a.description) descriptions.set(a.device, a.description)
      }
      const vpn = await detectVpnStatus('respect-vpn', {
        ipToInterface: ipToInterfaceCache,
        knownTunnelInterfaces: tunnelSet,
        adapterDescriptions: descriptions
      })
      const byDefault = vpn.defaultInterface
        ? physical.find((a) => a.device === vpn.defaultInterface)
        : undefined
      if (!byDefault) return undefined
      const saved = matchSaved(byDefault)
      return saved ? saved.id : byDefault.id
    }
    const saved = matchSaved(target)
    return saved ? saved.id : target.id
  } catch {
    return undefined
  }
}

export async function testNetworkLanes(
  settings: Pick<
    Settings,
    'multiNetwork' | 'networkAdapters' | 'networkLanes' | 'vpnMultiNetworkPolicy' | 'proxy'
  > & {
    networkBindingMode?: Settings['networkBindingMode']
    showIspNames?: Settings['showIspNames']
    testUrl?: string
  },
  opts?: { laneQuota?: LaneQuotaLedger }
): Promise<LaneTestResult> {
  let customUrl: string | undefined
  let invalidCustomUrl = false
  if (typeof settings.testUrl === 'string' && settings.testUrl.trim()) {
    try {
      const parsed = new URL(settings.testUrl.trim())
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('INVALID_LANE_TEST_URL')
      }
      customUrl = parsed.toString()
    } catch {
      invalidCustomUrl = true
    }
  }
  const { lanes } = await resolveEffectiveLanes(settings, {
    forceVpnCheck: true,
    ...(customUrl ? { targetUrl: customUrl } : {})
  })
  await probeDeviceBinding()
  const modeOverride = settings.networkBindingMode
  const wantIsp = settings.showIspNames === true

  if (invalidCustomUrl) {
    // Never silently fall back to public IP-echo hosts when the user typed a custom URL.
    return {
      verdict: 'failed',
      entries: lanes.map((lane) => ({
        laneId: lane.id,
        label: lane.label,
        kind: lane.kind,
        ok: false,
        bindingMode: bindingModeForLane(lane, modeOverride),
        error: 'INVALID_LANE_TEST_URL'
      })),
      testedAt: Date.now()
    }
  }

  const urls = customUrl ? [customUrl] : DEFAULT_LANE_TEST_URLS
  const timeoutMs = customUrl ? 8_000 : 4_500

  const entries = await Promise.all(
    lanes.map(async (lane): Promise<LaneTestEntry> => {
      const bindingMode = bindingModeForLane(lane, modeOverride)
      let lastError = 'Connection failed'
      let lastLatency: number | undefined
      let httpResult: LaneTestEntry | null = null
      // Isolate Test Lanes probes from active downloads by using an ephemeral dispatcher per lane.
      let ephemeral: Dispatcher | undefined

      try {
        ephemeral = createEphemeralLaneDispatcher(lane, modeOverride)
        for (const testUrl of urls) {
          const started = Date.now()
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), timeoutMs)
          try {
            // Follow redirects manually (max 5 hops) to block non-http/https schemes and strip auth cross-origin.
            let curUrl = testUrl
            let curHeaders: Record<string, string> = {
              Accept: 'application/json, text/plain, */*',
              ...(customUrl ? { Range: `bytes=0-${MAX_LANE_TEST_BODY_BYTES - 1}` } : {})
            }
            let res: Response | null = null
            for (let hop = 0; hop <= 5; hop++) {
              const parsedHop = new URL(curUrl)
              if (parsedHop.protocol !== 'http:' && parsedHop.protocol !== 'https:') {
                throw new Error(`Blocked unsupported redirect protocol: ${parsedHop.protocol}`)
              }
              const hopRes = await fetchWithDispatcher(
                curUrl,
                { signal: controller.signal, headers: curHeaders, redirect: 'manual' },
                ephemeral
              )
              if (hopRes.status >= 300 && hopRes.status < 400) {
                const loc = hopRes.headers.get('location')
                await hopRes.body?.cancel().catch(() => undefined)
                if (!loc || hop === 5) {
                  res = hopRes
                  break
                }
                const nextUrl = new URL(loc, curUrl).toString()
                const nextParsed = new URL(nextUrl)
                if (nextParsed.protocol !== 'http:' && nextParsed.protocol !== 'https:') {
                  throw new Error(`Blocked unsupported redirect protocol: ${nextParsed.protocol}`)
                }
                curHeaders = sanitizeRedirectHeaders(curUrl, nextUrl, curHeaders)
                curUrl = nextUrl
                continue
              }
              res = hopRes
              break
            }
            if (!res) throw new Error('No response')
            const latencyMs = Date.now() - started
            lastLatency = latencyMs
            if (!res.ok) {
              await res.body?.cancel().catch(() => undefined)
              lastError = `HTTP ${res.status}`
              if (isFatalLaneError(null, res.status)) break
              continue
            }
            let receivedBytes = 0
            let text = ''
            try {
              const bodyRes = await readBodyCapped(res, MAX_LANE_TEST_BODY_BYTES)
              text = bodyRes.text
              receivedBytes = bodyRes.receivedBytes
            } finally {
              if (receivedBytes > 0) {
                const now = Date.now()
                opts?.laneQuota?.settle(
                  lane.id,
                  0,
                  receivedBytes,
                  now,
                  lane.quotaResetDay ?? 1,
                  isLaneOffPeak(lane, now)
                )
              }
            }
            const egressIp = parseEgressIp(text, res.headers.get('content-type'))
            if (!customUrl && !egressIp) {
              lastError = 'INVALID_EGRESS_RESPONSE'
              continue
            }
            httpResult = {
              laneId: lane.id,
              label: lane.label,
              kind: lane.kind,
              ok: true,
              latencyMs,
              egressIp,
              endpoint: new URL(curUrl).host,
              bindingMode
            }
            break
          } catch (err) {
            lastLatency = Date.now() - started
            lastError = isProxyAuthError(err)
              ? 'HTTP 407 Proxy Authentication Required'
              : describeFetchError(err, timeoutMs)
            if (isFatalLaneError(err)) break
          } finally {
            clearTimeout(timer)
          }
        }

        if (httpResult) {
          const ispName =
            wantIsp && httpResult.egressIp
              ? await lookupLaneIsp(lane, httpResult.egressIp, modeOverride, ephemeral)
              : undefined
          return {
            ...httpResult,
            ispName
          }
        }

        return {
          laneId: lane.id,
          label: lane.label,
          kind: lane.kind,
          ok: false,
          latencyMs: lastLatency,
          bindingMode,
          error: lastError
        }
      } catch (err) {
        return {
          laneId: lane.id,
          label: lane.label,
          kind: lane.kind,
          ok: false,
          latencyMs: lastLatency,
          bindingMode,
          error: describeFetchError(err, timeoutMs)
        }
      } finally {
        await ephemeral?.destroy().catch(() => undefined)
      }
    })
  )

  const successful = entries.filter((e) => e.ok)
  const withIp = successful.filter((e) => e.egressIp)
  const uniqueIps = new Set(withIp.map((e) => e.egressIp))
  let verdict: LaneTestResult['verdict']
  if (entries.length === 0 || successful.length === 0) {
    verdict = 'failed'
  } else if (withIp.length < 2) {
    verdict = 'inconclusive'
  } else if (uniqueIps.size < withIp.length) {
    verdict = 'possible-shared-wan'
  } else {
    verdict = 'distinct-egress'
  }

  return {
    verdict,
    entries,
    testedAt: Date.now()
  }
}
