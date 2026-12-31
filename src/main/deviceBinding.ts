import { connect as netConnect, isIP, Socket, type SocketConstructorOpts } from 'node:net'
import { networkInterfaces } from 'node:os'
import { isLoopbackHost, parseIpv4Bytes, parseIpv6Hextets } from '@shared/network'
import type { BindingMethod, NetworkBindingMode } from '@shared/types'

/**
 * Pure-JS strict OS interface binding via `koffi` (prebuilt N-API 8 binaries, zero C++ rebuild).
 *
 * Outperforms plain `localAddress` AND single-OS bindings:
 * - Windows: `ws2_32.dll` + `iphlpapi.dll` -> `IP_UNICAST_IF` (big-endian uint32) / `IPV6_UNICAST_IF`
 *   (native uint32) + `SagerNet/sing` `IPV6_V6ONLY = 1` dual-stack guard + `TCP.open`.
 * - Linux: `libc.so.6` -> `SO_BINDTOIFINDEX` (62, kernel 5.0+, atomic integer ifindex) first,
 *   falling back to `SO_BINDTODEVICE` (25, unprivileged kernel 5.7+ by device name).
 * - macOS: `libc.dylib` -> `if_nametoindex` + `IP_BOUND_IF` (25) / `IPV6_BOUND_IF` (125).
 *
 * Any failure during capability probing falls back gracefully to `source-ip` (`localAddress`)
 * so downloads never break on older kernels, restricted containers, or future Electron internals.
 *
 * Security / fragility note: on Windows, Node/Electron exposes no public API for setting
 * `IP_UNICAST_IF` / `IPV6_UNICAST_IF` prior to `connect()`, so the strict path uses Node's
 * internal `process.binding('tcp_wrap')` handle adopter (`TCP.open`) guarded by a loopback
 * self-probe and strict handle range checks (`0 <= handle <= 0x7fffffff`). Because private
 * Node internals can change across Electron upgrades, users or callers who prefer zero
 * internal-API reliance can select `mode: 'source-ip'` at any time.
 */

// POSIX / Linux / macOS constants
const AF_INET = 2
const AF_INET6_LINUX = 10
const AF_INET6_DARWIN = 30
const SOCK_STREAM = 1
const SOCK_CLOEXEC = 0o2000000
const F_SETFD = 2
const FD_CLOEXEC = 1
const SOL_SOCKET_LINUX = 1
const SO_BINDTODEVICE = 25
const SO_BINDTOIFINDEX = 62
const IPPROTO_IP = 0
const IPPROTO_IPV6_POSIX = 41
const IP_BOUND_IF_DARWIN = 25
const IPV6_BOUND_IF_DARWIN = 125

// Windows Winsock2 constants
const AF_INET6_WIN = 23
const IPPROTO_TCP = 6
const IPPROTO_IPV6_WIN = 41
const UNICAST_IF_WIN = 31
const IPV6_V6ONLY_WIN = 27
const WSA_FLAG_OVERLAPPED = 0x01
const WSA_FLAG_NO_HANDLE_INHERIT = 0x80

export interface BindingCapability {
  supported: boolean
  supportedV4?: boolean
  supportedV6?: boolean
  method: BindingMethod
  platform: NodeJS.Platform
  reason?: string
}

interface TcpHandle {
  open(socket: number): number
  close(): void
}

type RawSocketFactory = (opts: {
  device: string
  interfaceIndex?: number
  family: 4 | 6
}) => Socket

let cachedCapability: BindingCapability | null = null
let activeFactory: RawSocketFactory | null = null
let probePromise: Promise<BindingCapability> | null = null
let winIfIndexLookup: ((device: string) => number | undefined) | null = null
let winBestIfLookup: ((ipv4: string) => number | undefined) | null = null

export function isValidIfIndex(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 0xffffffff
}

function canonicalIpKey(raw: string): { family: 4 | 6; key: string; unspecified: boolean; zone?: string } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const zoneIdx = trimmed.indexOf('%')
  const addrPart = zoneIdx >= 0 ? trimmed.slice(0, zoneIdx) : trimmed
  const zone = zoneIdx >= 0 ? trimmed.slice(zoneIdx + 1) : undefined
  if (zone !== undefined && !zone) return null
  const v4 = parseIpv4Bytes(addrPart)
  if (v4) {
    if (zone !== undefined) return null
    return {
      family: 4,
      key: v4.join('.'),
      unspecified: v4[0] === 0 && v4[1] === 0 && v4[2] === 0 && v4[3] === 0
    }
  }
  const v6 = parseIpv6Hextets(addrPart)
  if (v6) {
    const unspecified = v6.every((h) => h === 0)
    return {
      family: 6,
      key: v6.map((h) => h.toString(16)).join(':'),
      unspecified,
      zone
    }
  }
  return null
}

/**
 * Resolve an interface index for strict OS socket binding.
 * When a non-empty device name is supplied, live name-to-index lookup MUST succeed;
 * we never fall back to a potentially stale caller-supplied index after adapter removal.
 * Only explicit index-only calls (empty device) may use `explicitIndex`.
 */
export function resolveStrictInterfaceIndex(
  device: string | undefined,
  explicitIndex: number | undefined,
  lookupByName: (name: string) => number | undefined
): number {
  const trimmed = device?.trim() || ''
  if (trimmed) {
    const liveIdx = lookupByName(trimmed)
    if (isValidIfIndex(liveIdx)) return liveIdx
    throw new Error(`Live interface index lookup failed for "${trimmed}"`)
  }
  if (isValidIfIndex(explicitIndex)) {
    return explicitIndex
  }
  throw new Error('Strict interface binding requires a live device name or valid interface index')
}

/**
 * Strip at most one surrounding `[` / `]` pair from an IPv6 literal host.
 * Rejects empty hosts, unmatched/double brackets, and bracketed non-IPv6 values.
 */
export function normalizeDialHost(rawHost: string): { host: string; ipVersion: 0 | 4 | 6 } {
  const trimmed = rawHost.trim()
  if (!trimmed) throw new Error('Invalid host: empty')
  if (trimmed.startsWith('[') || trimmed.endsWith(']')) {
    if (!(trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      throw new Error(`Malformed bracketed host: "${rawHost}"`)
    }
    const inner = trimmed.slice(1, -1)
    if (!inner || inner.includes('[') || inner.includes(']') || isIP(inner) !== 6) {
      throw new Error(`Invalid bracketed IPv6 host: "${rawHost}"`)
    }
    return { host: inner, ipVersion: 6 }
  }
  return { host: trimmed, ipVersion: isIP(trimmed) as 0 | 4 | 6 }
}

export function attachConnectTimeout(socket: Socket, timeoutMs: number | undefined): void {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return
  const timer = setTimeout(() => {
    const err = Object.assign(new Error(`Connection timed out after ${timeoutMs}ms`), {
      code: 'ETIMEDOUT'
    })
    socket.destroy(err)
  }, timeoutMs)
  const cleanup = (): void => {
    clearTimeout(timer)
    socket.off('connect', cleanup)
    socket.off('error', cleanup)
    socket.off('close', cleanup)
  }
  socket.once('connect', cleanup)
  socket.once('error', cleanup)
  socket.once('close', cleanup)
}

function ipv4ToNetworkUint32(ip: string): number | null {
  const bytes = parseIpv4Bytes(ip.trim())
  if (!bytes) return null
  return Buffer.from(bytes).readUInt32LE(0)
}

function loadKoffiModule(): Promise<typeof import('koffi')> {
  return import('koffi').then((mod) => {
    const m = mod as unknown as { default?: typeof import('koffi') }
    return m.default ?? mod
  })
}

export function findDeviceByAddress(localAddress: string): string | undefined {
  const target = canonicalIpKey(localAddress)
  if (!target || target.unspecified) return undefined
  const matches: string[] = []
  for (const [device, addresses] of Object.entries(networkInterfaces())) {
    if (!addresses) continue
    const found = addresses.some((addr) => {
      const candidate = canonicalIpKey(addr.address)
      if (!candidate || candidate.family !== target.family || candidate.key !== target.key) {
        return false
      }
      if (target.zone) {
        const zoneMatchesNumeric = addr.scopeid !== undefined && String(addr.scopeid) === target.zone
        const zoneMatchesName = device.toLowerCase() === target.zone.toLowerCase()
        if (!zoneMatchesNumeric && !zoneMatchesName) return false
      }
      return true
    })
    if (found) matches.push(device)
  }
  if (matches.length > 1) {
    throw new Error(`Ambiguous source interface for address "${localAddress}": ${matches.join(', ')}`)
  }
  return matches[0]
}

async function createWindowsFactory(): Promise<{
  factory: RawSocketFactory
  method: BindingMethod
}> {
  const koffi = await loadKoffiModule()
  const ws = koffi.load('ws2_32.dll')
  const ip = koffi.load('iphlpapi.dll')

  const wsaSocket = ws.func(
    'intptr_t __stdcall WSASocketW(int, int, int, void *, uint32_t, uint32_t)'
  )
  const setsockopt = ws.func(
    'int __stdcall setsockopt(intptr_t, int, int, const void *, int)'
  )
  const closesocket = ws.func('int __stdcall closesocket(intptr_t)')
  const lastError = ws.func('int __stdcall WSAGetLastError()')
  const aliasToLuid = ip.func(
    'uint32_t __stdcall ConvertInterfaceAliasToLuid(const char16_t *, void *)'
  )
  const luidToIndex = ip.func(
    'uint32_t __stdcall ConvertInterfaceLuidToIndex(const void *, void *)'
  )
  const getBestInterface = ip.func(
    'uint32_t __stdcall GetBestInterface(uint32_t dwDestAddr, _Out_ uint32_t *pdwBestIfIndex)'
  )

  const lookupWinIfIndex = (device: string): { index?: number; winError: number } => {
    const luid = Buffer.alloc(8)
    const idxBuf = Buffer.alloc(4)
    const err = aliasToLuid(device, luid) || luidToIndex(luid, idxBuf)
    if (!err) {
      const idx = idxBuf.readUInt32LE(0)
      if (isValidIfIndex(idx)) return { index: idx, winError: 0 }
    }
    return { winError: err }
  }

  const resolveIfIndex = (device: string, explicitIndex?: number): number => {
    let lastWinErr = 0
    try {
      return resolveStrictInterfaceIndex(device, explicitIndex, (name) => {
        const res = lookupWinIfIndex(name)
        lastWinErr = res.winError
        return res.index
      })
    } catch (err) {
      const suffix = lastWinErr ? ` (WinError ${lastWinErr})` : ''
      throw new Error(`${(err as Error).message}${suffix}`)
    }
  }
  // Initialize iphlpapi helpers independently of tcp_wrap so best-route / alias lookups survive
  // even if Node's internal TCP.open handle adopter is unavailable on a future Electron runtime.
  winIfIndexLookup = (device: string): number | undefined => {
    try {
      return resolveIfIndex(device)
    } catch {
      return undefined
    }
  }
  winBestIfLookup = (ipv4: string): number | undefined => {
    const addr = ipv4ToNetworkUint32(ipv4)
    if (addr === null) return undefined
    try {
      const out = [0]
      const rc = getBestInterface(addr, out)
      return rc === 0 && isValidIfIndex(out[0]) ? out[0] : undefined
    } catch {
      return undefined
    }
  }

  // Node/Electron internal handle adopter (matches Plexo's pattern; guarded by self-probe).
  const { TCP, constants } = (
    process as NodeJS.Process & {
      binding(name: 'tcp_wrap'): {
        TCP: new (type: number) => TcpHandle
        constants: { SOCKET: number }
      }
    }
  ).binding('tcp_wrap')

  const factory: RawSocketFactory = ({ device, interfaceIndex, family }) => {
    const ifIndex = resolveIfIndex(device, interfaceIndex)
    const indexBuf = Buffer.alloc(4)
    // Microsoft docs: IP_UNICAST_IF expects network byte order (BE); IPV6_UNICAST_IF expects host byte order (LE).
    if (family === 4) indexBuf.writeUInt32BE(ifIndex, 0)
    else indexBuf.writeUInt32LE(ifIndex, 0)

    const raw: number | bigint = wsaSocket(
      family === 6 ? AF_INET6_WIN : AF_INET,
      SOCK_STREAM,
      IPPROTO_TCP,
      null,
      0,
      WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT
    )
    if (raw === -1 || raw === -1n) {
      throw new Error(`WSASocketW failed (WSA ${lastError()})`)
    }

    let handle: TcpHandle | undefined
    let adopted = false
    try {
      if (typeof raw === 'bigint' ? raw < 0n || raw > 0x7fffffffn : raw < 0 || raw > 0x7fffffff) {
        throw new Error('Winsock SOCKET handle exceeded signed int32 range for TCP.open')
      }

      // SagerNet/sing dual-stack guard: pin IPv6 sockets to pure IPv6 (IPV6_V6ONLY = 1)
      // so IPv4 traffic can never slip out via an unbound v4-mapped dual-stack socket.
      if (family === 6) {
        const v6Only = Buffer.alloc(4)
        v6Only.writeInt32LE(1, 0)
        if (setsockopt(raw, IPPROTO_IPV6_WIN, IPV6_V6ONLY_WIN, v6Only, v6Only.length) !== 0) {
          throw new Error(`setsockopt(IPV6_V6ONLY) failed for "${device}" (WSA ${lastError()})`)
        }
      }

      const level = family === 6 ? IPPROTO_IPV6_WIN : IPPROTO_IP
      if (setsockopt(raw, level, UNICAST_IF_WIN, indexBuf, indexBuf.length) !== 0) {
        throw new Error(`setsockopt(UNICAST_IF) failed for "${device}" (WSA ${lastError()})`)
      }

      handle = new TCP(constants.SOCKET)
      const openErr = handle.open(Number(raw))
      if (openErr) throw new Error(`TCP.open failed (${openErr})`)
      adopted = true
      return new Socket({ handle, manualStart: true } as unknown as SocketConstructorOpts)
    } catch (err) {
      if (!adopted) closesocket(raw)
      handle?.close()
      throw err
    }
  }

  return { factory, method: 'IP_UNICAST_IF' }
}

async function createLinuxFactory(): Promise<{
  factory: RawSocketFactory
  method: BindingMethod
  supportedV4: boolean
  supportedV6: boolean
}> {
  const koffi = await loadKoffiModule()
  const libc = koffi.load('libc.so.6')
  const socketFn = libc.func('int socket(int, int, int)')
  const setsockoptInt = libc.func('int setsockopt(int, int, int, const void *, uint32_t)')
  const setsockoptStr = libc.func('int setsockopt(int, int, int, const char *, uint32_t)')
  const ifNametoindex = libc.func('uint32_t if_nametoindex(const char *)')
  const closeFn = libc.func('int close(int)')

  const openByIfIndex = (device: string, interfaceIndex: number | undefined, family: 4 | 6): number => {
    // Always query the live kernel index by name when device is supplied; never fall back to stale cached indexes.
    const idx = resolveStrictInterfaceIndex(device, interfaceIndex, (name) => {
      const liveIdx = ifNametoindex(name)
      return isValidIfIndex(liveIdx) ? liveIdx : undefined
    })
    // Prepare option buffer BEFORE socket() so an invalid range can never leak an fd.
    const buf = Buffer.alloc(4)
    buf.writeUInt32LE(idx, 0)
    const fd = socketFn(family === 6 ? AF_INET6_LINUX : AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0)
    if (fd < 0) throw new Error(`socket() failed (errno ${koffi.errno()})`)
    if (setsockoptInt(fd, SOL_SOCKET_LINUX, SO_BINDTOIFINDEX, buf, buf.length) !== 0) {
      const errno = koffi.errno()
      closeFn(fd)
      throw new Error(`SO_BINDTOIFINDEX failed on "${device || idx}" (errno ${errno})`)
    }
    return fd
  }

  const openByName = (device: string, family: 4 | 6): number => {
    if (!device.trim()) throw new Error('SO_BINDTODEVICE requires a non-empty device name')
    const fd = socketFn(family === 6 ? AF_INET6_LINUX : AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0)
    if (fd < 0) throw new Error(`socket() failed (errno ${koffi.errno()})`)
    if (setsockoptStr(fd, SOL_SOCKET_LINUX, SO_BINDTODEVICE, device, Buffer.byteLength(device) + 1) !== 0) {
      const errno = koffi.errno()
      closeFn(fd)
      throw new Error(`SO_BINDTODEVICE failed on "${device}" (errno ${errno})`)
    }
    return fd
  }

  const wrapFd = (fd: number): Socket => {
    try {
      return new Socket({ fd, manualStart: true } as SocketConstructorOpts)
    } catch (err) {
      closeFn(fd)
      throw err
    }
  }

  // Prefer SO_BINDTOIFINDEX (atomic kernel 5.0+), fall back to SO_BINDTODEVICE (unprivileged 5.7+).
  const probeFamily = (openFn: (fam: 4 | 6) => number, fam: 4 | 6): boolean => {
    try {
      wrapFd(openFn(fam)).destroy()
      return true
    } catch {
      return false
    }
  }

  const ifIdxV4 = probeFamily((f) => openByIfIndex('lo', undefined, f), 4)
  const ifIdxV6 = probeFamily((f) => openByIfIndex('lo', undefined, f), 6)
  const devV4 = ifIdxV4 ? false : probeFamily((f) => openByName('lo', f), 4)
  const devV6 = ifIdxV6 ? false : probeFamily((f) => openByName('lo', f), 6)
  const supportedV4 = ifIdxV4 || devV4
  const supportedV6 = ifIdxV6 || devV6
  if (!supportedV4 && !supportedV6) {
    throw new Error('SO_BINDTOIFINDEX / SO_BINDTODEVICE unavailable')
  }
  const method: BindingMethod =
    ifIdxV4 || ifIdxV6 ? 'SO_BINDTOIFINDEX' : 'SO_BINDTODEVICE'
  return {
    method,
    supportedV4,
    supportedV6,
    factory: ({ device, interfaceIndex, family }) => {
      const useIfIndex = family === 6 ? ifIdxV6 : ifIdxV4
      if (useIfIndex) return wrapFd(openByIfIndex(device, interfaceIndex, family))
      const useDevice = family === 6 ? devV6 : devV4
      if (useDevice) return wrapFd(openByName(device, family))
      throw new Error(`Strict Linux IPv${family} socket binding unavailable`)
    }
  }
}

async function createDarwinFactory(): Promise<{
  factory: RawSocketFactory
  method: BindingMethod
  supportedV4: boolean
  supportedV6: boolean
}> {
  const koffi = await loadKoffiModule()
  const libc = koffi.load('libc.dylib')
  const socketFn = libc.func('int socket(int, int, int)')
  // Darwin `fcntl(int fd, int cmd, ...)` is variadic; declare `...` so Koffi uses the correct
  // ABI (especially Apple Silicon arm64 where variadic arguments pass on the stack).
  const fcntlFn = libc.func('int fcntl(int, int, ...)')
  const setsockoptInt = libc.func('int setsockopt(int, int, int, const void *, uint32_t)')
  const ifNametoindex = libc.func('uint32_t if_nametoindex(const char *)')
  const closeFn = libc.func('int close(int)')

  const openDarwin = (device: string, interfaceIndex: number | undefined, family: 4 | 6): number => {
    const idx = resolveStrictInterfaceIndex(device, interfaceIndex, (name) => {
      const liveIdx = ifNametoindex(name)
      return isValidIfIndex(liveIdx) ? liveIdx : undefined
    })
    // Prepare option buffer BEFORE socket() so an invalid range can never leak an fd.
    const buf = Buffer.alloc(4)
    buf.writeUInt32LE(idx, 0)
    const fd = socketFn(family === 6 ? AF_INET6_DARWIN : AF_INET, SOCK_STREAM, 0)
    if (fd < 0) throw new Error(`socket() failed (errno ${koffi.errno()})`)
    // Set FD_CLOEXEC so child tools (yt-dlp / ffmpeg) never inherit raw sockets on macOS.
    if (fcntlFn(fd, F_SETFD, 'int', FD_CLOEXEC) !== 0) {
      const errno = koffi.errno()
      closeFn(fd)
      throw new Error(`fcntl(FD_CLOEXEC) failed on "${device || idx}" (errno ${errno})`)
    }
    const level = family === 6 ? IPPROTO_IPV6_POSIX : IPPROTO_IP
    const opt = family === 6 ? IPV6_BOUND_IF_DARWIN : IP_BOUND_IF_DARWIN
    if (setsockoptInt(fd, level, opt, buf, buf.length) !== 0) {
      const errno = koffi.errno()
      closeFn(fd)
      throw new Error(`IP_BOUND_IF failed on "${device || idx}" (errno ${errno})`)
    }
    return fd
  }

  const wrapFd = (fd: number): Socket => {
    try {
      return new Socket({ fd, manualStart: true } as SocketConstructorOpts)
    } catch (err) {
      closeFn(fd)
      throw err
    }
  }

  let v4 = false
  let v6 = false
  try {
    wrapFd(openDarwin('lo0', undefined, 4)).destroy()
    v4 = true
  } catch {
    v4 = false
  }
  try {
    wrapFd(openDarwin('lo0', undefined, 6)).destroy()
    v6 = true
  } catch {
    v6 = false
  }
  if (!v4 && !v6) throw new Error('IP_BOUND_IF / IPV6_BOUND_IF unavailable on lo0')
  return {
    method: 'IP_BOUND_IF',
    supportedV4: v4,
    supportedV6: v6,
    factory: ({ device, interfaceIndex, family }) =>
      wrapFd(openDarwin(device, interfaceIndex, family))
  }
}

/**
 * Probe OS-level strict socket binding once (testing IPv4 and IPv6 independently) and cache the result.
 * Never throws; returns `supported: false` with `method: 'source-ip'` on fallback.
 */
export function probeDeviceBinding(): Promise<BindingCapability> {
  if (!probePromise) {
    probePromise = (async (): Promise<BindingCapability> => {
      try {
        if (process.platform === 'win32') {
          const { factory, method } = await createWindowsFactory()
          const loopbackV4 = findDeviceByAddress('127.0.0.1')
          const loopbackV6 = findDeviceByAddress('::1')
          let supportedV4 = false
          let supportedV6 = false
          if (loopbackV4) {
            try {
              factory({ device: loopbackV4, family: 4 }).destroy()
              supportedV4 = true
            } catch {
              supportedV4 = false
            }
          }
          if (loopbackV6 || loopbackV4) {
            try {
              factory({ device: (loopbackV6 || loopbackV4)!, family: 6 }).destroy()
              supportedV6 = true
            } catch {
              supportedV6 = false
            }
          }
          if (!supportedV4 && !supportedV6) {
            throw new Error('Windows IP_UNICAST_IF / IPV6_UNICAST_IF self-probe failed')
          }
          activeFactory = factory
          cachedCapability = {
            supported: supportedV4 || supportedV6,
            supportedV4,
            supportedV6,
            method,
            platform: process.platform
          }
          return cachedCapability
        }
        if (process.platform === 'linux') {
          const { factory, method, supportedV4, supportedV6 } = await createLinuxFactory()
          activeFactory = factory
          cachedCapability = {
            supported: supportedV4 || supportedV6,
            supportedV4,
            supportedV6,
            method,
            platform: process.platform
          }
          return cachedCapability
        }
        if (process.platform === 'darwin') {
          const { factory, method, supportedV4, supportedV6 } = await createDarwinFactory()
          activeFactory = factory
          cachedCapability = {
            supported: supportedV4 || supportedV6,
            supportedV4,
            supportedV6,
            method,
            platform: process.platform
          }
          return cachedCapability
        }
        cachedCapability = {
          supported: false,
          supportedV4: false,
          supportedV6: false,
          method: 'source-ip',
          platform: process.platform,
          reason: `Unsupported platform: ${process.platform}`
        }
        return cachedCapability
      } catch (err) {
        activeFactory = null
        cachedCapability = {
          supported: false,
          supportedV4: false,
          supportedV6: false,
          method: 'source-ip',
          platform: process.platform,
          reason: (err as Error)?.message || String(err)
        }
        return cachedCapability
      }
    })()
  }
  return probePromise
}

export function getBindingCapabilitySync(): BindingCapability {
  if (cachedCapability) return cachedCapability
  return {
    supported: false,
    method: 'source-ip',
    platform: process.platform
  }
}

/** Fast (<1 ms) Windows InterfaceIndex lookup via iphlpapi.dll once koffi is initialized. */
export async function lookupWindowsIfIndex(device: string): Promise<number | undefined> {
  if (process.platform !== 'win32') return undefined
  await probeDeviceBinding()
  return winIfIndexLookup?.(device)
}

/** Fast (<1 ms) Windows best-route InterfaceIndex lookup via iphlpapi.dll GetBestInterface (zero PowerShell CPU). */
export async function lookupWindowsBestInterface(ipv4: string): Promise<number | undefined> {
  if (process.platform !== 'win32') return undefined
  await probeDeviceBinding()
  return winBestIfLookup?.(ipv4)
}

export function lookupWindowsBestInterfaceSync(ipv4: string): number | undefined {
  if (process.platform !== 'win32') return undefined
  return winBestIfLookup?.(ipv4)
}

export interface BoundDialOptions {
  host: string
  port: number
  device?: string
  interfaceIndex?: number
  localAddress?: string
  family?: 4 | 6
  mode: NetworkBindingMode
  timeout?: number
}

/**
 * Open a TCP Socket pinned to the requested OS network interface when `mode === 'strict'`
 * and the runtime probe succeeded. Always skips OS binding for loopback destinations.
 */
export function openBoundSocket(opts: BoundDialOptions): {
  socket: Socket
  usedStrictBinding: boolean
} {
  const { host, ipVersion } = normalizeDialHost(opts.host)
  if (ipVersion && opts.family && ipVersion !== opts.family) {
    throw new Error(`Destination family mismatch: host "${host}" is IPv${ipVersion}, requested IPv${opts.family}`)
  }
  const family: 4 | 6 =
    opts.family ??
    (ipVersion === 4
      ? 4
      : ipVersion === 6
        ? 6
        : opts.localAddress?.includes(':')
          ? 6
          : 4)

  if (isLoopbackHost(host)) {
    // Dial literal loopback for `localhost` so an OS resolver override cannot steer the bypass off-host.
    const dialHost =
      host.toLowerCase() === 'localhost' ? (family === 6 ? '::1' : '127.0.0.1') : host
    const socket = netConnect({
      host: dialHost,
      port: opts.port,
      family: ipVersion === 4 || ipVersion === 6 ? ipVersion : family
    })
    attachConnectTimeout(socket, opts.timeout)
    return { socket, usedStrictBinding: false }
  }

  const requestedDevice = opts.device?.trim() || ''
  const bindingRequested =
    Boolean(requestedDevice || opts.localAddress) || opts.interfaceIndex !== undefined
  const parsedLocal = opts.localAddress ? canonicalIpKey(opts.localAddress) : null
  const familyMatchedLocal =
    opts.localAddress &&
    parsedLocal &&
    !parsedLocal.unspecified &&
    parsedLocal.family === family
      ? opts.localAddress.trim()
      : undefined
  const device =
    requestedDevice || (familyMatchedLocal ? findDeviceByAddress(familyMatchedLocal) : undefined)
  const validIndexOnly =
    !device &&
    !opts.localAddress &&
    isValidIfIndex(opts.interfaceIndex) &&
    cachedCapability?.method !== 'SO_BINDTODEVICE'
  const familyStrictSupported =
    family === 6 ? cachedCapability?.supportedV6 !== false : cachedCapability?.supportedV4 !== false
  const useStrict =
    opts.mode === 'strict' &&
    activeFactory !== null &&
    familyStrictSupported &&
    (!!device || validIndexOnly)

  if (useStrict && activeFactory) {
    const socket = activeFactory({
      device: device || '',
      interfaceIndex: opts.interfaceIndex,
      family
    })
    try {
      attachConnectTimeout(socket, opts.timeout)
      socket.connect({
        host,
        port: opts.port,
        family,
        ...(familyMatchedLocal ? { localAddress: familyMatchedLocal } : {})
      })
    } catch (err) {
      socket.destroy()
      throw err
    }
    return { socket, usedStrictBinding: true }
  }

  if (bindingRequested && !familyMatchedLocal) {
    throw new Error(
      `No usable IPv${family} source address available for requested binding "${requestedDevice || opts.localAddress || `#${opts.interfaceIndex}`}"`
    )
  }
  if (familyMatchedLocal) {
    const owner = findDeviceByAddress(familyMatchedLocal)
    if (!owner || (requestedDevice && owner !== requestedDevice)) {
      throw new Error(
        `Source address "${familyMatchedLocal}" is not uniquely owned by "${requestedDevice || 'a live interface'}"`
      )
    }
  }
  const socket = netConnect({
    host,
    port: opts.port,
    family,
    ...(familyMatchedLocal ? { localAddress: familyMatchedLocal, autoSelectFamily: false } : {})
  })
  attachConnectTimeout(socket, opts.timeout)
  return { socket, usedStrictBinding: false }
}
