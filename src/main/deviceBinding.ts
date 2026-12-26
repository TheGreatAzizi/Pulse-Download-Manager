import { connect as netConnect, isIP, Socket, type SocketConstructorOpts } from 'node:net'
import { networkInterfaces } from 'node:os'
import { isLoopbackHost } from '@shared/network'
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

function ipv4ToNetworkUint32(ip: string): number | null {
  const parts = ip.trim().split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null
  }
  return Buffer.from(parts).readUInt32LE(0)
}

function loadKoffiModule(): Promise<typeof import('koffi')> {
  return import('koffi').then((mod) => {
    const m = mod as unknown as { default?: typeof import('koffi') }
    return m.default ?? mod
  })
}

export function findDeviceByAddress(localAddress: string): string | undefined {
  for (const [device, addresses] of Object.entries(networkInterfaces())) {
    if (addresses?.some((addr) => addr.address === localAddress)) return device
  }
  return undefined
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

  // Node/Electron internal handle adopter (matches Plexo's pattern; guarded by self-probe).
  const { TCP, constants } = (
    process as NodeJS.Process & {
      binding(name: 'tcp_wrap'): {
        TCP: new (type: number) => TcpHandle
        constants: { SOCKET: number }
      }
    }
  ).binding('tcp_wrap')

  const resolveIfIndex = (device: string, explicitIndex?: number): number => {
    const luid = Buffer.alloc(8)
    const idxBuf = Buffer.alloc(4)
    const err = aliasToLuid(device, luid) || luidToIndex(luid, idxBuf)
    if (!err) {
      const idx = idxBuf.readUInt32LE(0)
      if (idx > 0) return idx
    }
    if (explicitIndex && Number.isInteger(explicitIndex) && explicitIndex > 0) {
      return explicitIndex
    }
    throw new Error(`Could not resolve interface index for "${device}" (WinError ${err})`)
  }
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
      return rc === 0 && out[0] > 0 ? out[0] : undefined
    } catch {
      return undefined
    }
  }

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
        setsockopt(raw, IPPROTO_IPV6_WIN, IPV6_V6ONLY_WIN, v6Only, v6Only.length)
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
    // Always query the live kernel index by name first so stale cached indexes after USB re-plug never misbind.
    const liveIdx = ifNametoindex(device)
    const idx = liveIdx > 0 ? liveIdx : interfaceIndex && interfaceIndex > 0 ? interfaceIndex : 0
    if (!idx) throw new Error(`if_nametoindex("${device}") returned 0`)
    const fd = socketFn(family === 6 ? AF_INET6_LINUX : AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0)
    if (fd < 0) throw new Error(`socket() failed (errno ${koffi.errno()})`)
    const buf = Buffer.alloc(4)
    buf.writeUInt32LE(idx, 0)
    if (setsockoptInt(fd, SOL_SOCKET_LINUX, SO_BINDTOIFINDEX, buf, buf.length) !== 0) {
      const errno = koffi.errno()
      closeFn(fd)
      throw new Error(`SO_BINDTOIFINDEX failed on "${device}" (errno ${errno})`)
    }
    return fd
  }

  const openByName = (device: string, family: 4 | 6): number => {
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

  try {
    const v4 = probeFamily((f) => openByIfIndex('lo', undefined, f), 4)
    const v6 = probeFamily((f) => openByIfIndex('lo', undefined, f), 6)
    if (!v4 && !v6) throw new Error('SO_BINDTOIFINDEX unavailable')
    return {
      method: 'SO_BINDTOIFINDEX',
      supportedV4: v4,
      supportedV6: v6,
      factory: ({ device, interfaceIndex, family }) =>
        wrapFd(openByIfIndex(device, interfaceIndex, family))
    }
  } catch {
    const v4 = probeFamily((f) => openByName('lo', f), 4)
    const v6 = probeFamily((f) => openByName('lo', f), 6)
    if (!v4 && !v6) throw new Error('SO_BINDTODEVICE unavailable')
    return {
      method: 'SO_BINDTODEVICE',
      supportedV4: v4,
      supportedV6: v6,
      factory: ({ device, family }) => wrapFd(openByName(device, family))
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
  const fcntlFn = libc.func('int fcntl(int, int, int)')
  const setsockoptInt = libc.func('int setsockopt(int, int, int, const void *, uint32_t)')
  const ifNametoindex = libc.func('uint32_t if_nametoindex(const char *)')
  const closeFn = libc.func('int close(int)')

  const openDarwin = (device: string, interfaceIndex: number | undefined, family: 4 | 6): number => {
    const liveIdx = ifNametoindex(device)
    const idx = liveIdx > 0 ? liveIdx : interfaceIndex && interfaceIndex > 0 ? interfaceIndex : 0
    if (!idx) throw new Error(`if_nametoindex("${device}") returned 0`)
    const fd = socketFn(family === 6 ? AF_INET6_DARWIN : AF_INET, SOCK_STREAM, 0)
    if (fd < 0) throw new Error(`socket() failed (errno ${koffi.errno()})`)
    // Set FD_CLOEXEC so child tools (yt-dlp / ffmpeg) never inherit raw sockets on macOS.
    fcntlFn(fd, F_SETFD, FD_CLOEXEC)
    const buf = Buffer.alloc(4)
    buf.writeUInt32LE(idx, 0)
    const level = family === 6 ? IPPROTO_IPV6_POSIX : IPPROTO_IP
    const opt = family === 6 ? IPV6_BOUND_IF_DARWIN : IP_BOUND_IF_DARWIN
    if (setsockoptInt(fd, level, opt, buf, buf.length) !== 0) {
      const errno = koffi.errno()
      closeFn(fd)
      throw new Error(`IP_BOUND_IF failed on "${device}" (errno ${errno})`)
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
  const ipVersion = isIP(opts.host)
  const family: 4 | 6 =
    opts.family ??
    (ipVersion === 6 || opts.localAddress?.includes(':') ? 6 : 4)

  if (isLoopbackHost(opts.host)) {
    const socket = netConnect({
      host: opts.host,
      port: opts.port,
      family: ipVersion === 4 || ipVersion === 6 ? ipVersion : family
    })
    return { socket, usedStrictBinding: false }
  }

  const device = opts.device || (opts.localAddress ? findDeviceByAddress(opts.localAddress) : undefined)
  const familyStrictSupported =
    family === 6 ? cachedCapability?.supportedV6 !== false : cachedCapability?.supportedV4 !== false
  const useStrict = opts.mode === 'strict' && activeFactory !== null && !!device && familyStrictSupported
  const familyMatchedLocal =
    opts.localAddress && isIP(opts.localAddress) === family ? opts.localAddress : undefined

  if (useStrict && activeFactory && device) {
    try {
      const socket = activeFactory({
        device,
        interfaceIndex: opts.interfaceIndex,
        family
      })
      try {
        socket.connect({
          host: opts.host,
          port: opts.port,
          family,
          ...(familyMatchedLocal ? { localAddress: familyMatchedLocal } : {})
        })
      } catch (err) {
        socket.destroy()
        throw err
      }
      return { socket, usedStrictBinding: true }
    } catch (strictErr) {
      // Only degrade to source-ip on IPv6 strict failure when a verified IPv6 localAddress exists;
      // never dial unbound.
      if (family === 6 && familyMatchedLocal) {
        const socket = netConnect({
          host: opts.host,
          port: opts.port,
          family: 6,
          localAddress: familyMatchedLocal,
          autoSelectFamily: false
        })
        return { socket, usedStrictBinding: false }
      }
      throw strictErr
    }
  }

  if (!useStrict && (opts.device || opts.localAddress) && !familyMatchedLocal) {
    throw new Error(`No IPv${family} source address available on "${opts.device || opts.localAddress}"`)
  }
  const socket = netConnect({
    host: opts.host,
    port: opts.port,
    family,
    ...(familyMatchedLocal ? { localAddress: familyMatchedLocal, autoSelectFamily: false } : {})
  })
  return { socket, usedStrictBinding: false }
}
