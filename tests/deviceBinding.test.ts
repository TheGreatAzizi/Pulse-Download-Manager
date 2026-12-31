import assert from 'node:assert/strict'
import { createServer, Socket } from 'node:net'
import os from 'node:os'
import { describe, it } from 'node:test'
import { isLoopbackHost } from '@shared/network'
import {
  attachConnectTimeout,
  findDeviceByAddress,
  getBindingCapabilitySync,
  isValidIfIndex,
  normalizeDialHost,
  openBoundSocket,
  probeDeviceBinding,
  resolveStrictInterfaceIndex
} from '../src/main/deviceBinding'

describe('isLoopbackHost', () => {
  it('recognizes IPv4, IPv6, localhost, and IPv4-mapped loopback hosts', () => {
    assert.equal(isLoopbackHost('localhost'), true)
    assert.equal(isLoopbackHost('LOCALHOST'), true)
    assert.equal(isLoopbackHost('127.0.0.1'), true)
    assert.equal(isLoopbackHost('127.5.6.7'), true)
    assert.equal(isLoopbackHost('127.255.255.254'), true)
    assert.equal(isLoopbackHost('::1'), true)
    assert.equal(isLoopbackHost('[::1]'), true)
    assert.equal(isLoopbackHost('0:0:0:0:0:0:0:1'), true)
    assert.equal(isLoopbackHost('::ffff:127.0.0.1'), true)
    assert.equal(isLoopbackHost('[::ffff:127.0.0.1]'), true)
    assert.equal(isLoopbackHost('::ffff:7f00:1'), true)
    assert.equal(isLoopbackHost('[::ffff:7f00:1]'), true)
    assert.equal(isLoopbackHost('::ffff:7f05:607'), true)
    assert.equal(isLoopbackHost('::ffff:7fff:fffe'), true)
    assert.equal(isLoopbackHost('0:0:0:0:0:ffff:7f00:1'), true)
  })

  it('rejects non-loopback hosts, spoofed 127.* hostnames, malformed brackets, and empty values', () => {
    assert.equal(isLoopbackHost(''), false)
    assert.equal(isLoopbackHost(null), false)
    assert.equal(isLoopbackHost(undefined), false)
    assert.equal(isLoopbackHost('1.1.1.1'), false)
    assert.equal(isLoopbackHost('192.168.1.10'), false)
    assert.equal(isLoopbackHost('example.com'), false)
    assert.equal(isLoopbackHost('127.attacker.example'), false)
    assert.equal(isLoopbackHost('127.0.0.1.attacker.example'), false)
    assert.equal(isLoopbackHost('::ffff:8.8.8.8'), false)
    assert.equal(isLoopbackHost('::ffff:808:808'), false)
    assert.equal(isLoopbackHost('::ffff:7e00:1'), false)
    assert.equal(isLoopbackHost('::ffff:8000:1'), false)
    assert.equal(isLoopbackHost('::127.0.0.1'), false)
    assert.equal(isLoopbackHost('[::1'), false)
    assert.equal(isLoopbackHost('::1]'), false)
    assert.equal(isLoopbackHost('[[::1]]'), false)
    assert.equal(isLoopbackHost('[127.0.0.1]'), false)
    assert.equal(isLoopbackHost('[localhost]'), false)
  })
})

describe('deviceBinding', () => {
  it('finds loopback device via findDeviceByAddress when present', () => {
    const dev = findDeviceByAddress('127.0.0.1')
    assert.equal(typeof dev === 'string' || dev === undefined, true)
    assert.equal(findDeviceByAddress('203.0.113.250'), undefined)
  })

  it('probeDeviceBinding never throws and returns a coherent capability object', async () => {
    const cap = await probeDeviceBinding()
    assert.equal(cap.platform, process.platform)
    assert.equal(typeof cap.supported, 'boolean')
    assert.equal(typeof cap.method, 'string')
    if (!cap.supported) {
      assert.equal(cap.method, 'source-ip')
      assert.equal(typeof cap.reason, 'string')
    }
    assert.deepEqual(getBindingCapabilitySync(), cap)
  })

  it('openBoundSocket skips strict OS binding for loopback destinations and connects cleanly', async () => {
    const server = createServer((sock) => {
      sock.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    try {
      const { socket, usedStrictBinding } = openBoundSocket({
        host: '127.0.0.1',
        port: addr.port,
        device: 'nonexistent-iface',
        localAddress: '192.0.2.1',
        mode: 'strict'
      })
      assert.equal(usedStrictBinding, false)
      const received = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = []
        socket.on('data', (d) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)))
        socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        socket.on('error', reject)
      })
      assert.equal(received, 'ok')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('openBoundSocket refuses unbound fallback when source-ip mode lacks a matching address family', () => {
    assert.throws(
      () =>
        openBoundSocket({
          host: '203.0.113.10',
          port: 443,
          device: 'eth0',
          localAddress: '2001:db8::1',
          family: 4,
          mode: 'source-ip'
        }),
      /No usable IPv4 source address/
    )
    // Even without explicit family, IPv4 literal destination must infer family 4, not 6 from localAddress
    assert.throws(
      () =>
        openBoundSocket({
          host: '203.0.113.10',
          port: 443,
          device: 'eth0',
          localAddress: '2001:db8::1',
          mode: 'source-ip'
        }),
      /No usable IPv4 source address/
    )
  })

  it('resolveStrictInterfaceIndex fails closed when a named adapter lookup fails', () => {
    // Unplugged adapter: must not fall back to stale caller-supplied index (e.g. reused by VPN/other NIC)
    assert.throws(
      () => resolveStrictInterfaceIndex('USB Ethernet', 12, () => undefined),
      /Live interface index lookup failed for "USB Ethernet"/
    )
    assert.throws(
      () => resolveStrictInterfaceIndex('USB Ethernet', 12, () => 0),
      /Live interface index lookup failed for "USB Ethernet"/
    )
    // Live index wins over stale explicit index (index changed after replug)
    assert.equal(resolveStrictInterfaceIndex('USB Ethernet', 12, () => 27), 27)
    // Explicit index-only binding works only when no device name is supplied
    assert.equal(resolveStrictInterfaceIndex(undefined, 15, () => undefined), 15)
    assert.equal(resolveStrictInterfaceIndex('   ', 15, () => undefined), 15)
    // Missing both fails closed
    assert.throws(
      () => resolveStrictInterfaceIndex('', undefined, () => undefined),
      /requires a live device name or valid interface index/
    )
    assert.throws(
      () => resolveStrictInterfaceIndex(undefined, -1, () => undefined),
      /requires a live device name or valid interface index/
    )
  })

  it('normalizeDialHost strips exactly one IPv6 bracket pair and rejects malformed brackets', () => {
    assert.deepEqual(normalizeDialHost('[::1]'), { host: '::1', ipVersion: 6 })
    assert.deepEqual(normalizeDialHost('[::ffff:7f00:1]'), { host: '::ffff:7f00:1', ipVersion: 6 })
    assert.deepEqual(normalizeDialHost('127.attacker.example'), {
      host: '127.attacker.example',
      ipVersion: 0
    })
    assert.throws(() => normalizeDialHost('[::1'), /Malformed bracketed host/)
    assert.throws(() => normalizeDialHost('::1]'), /Malformed bracketed host/)
    assert.throws(() => normalizeDialHost('[[::1]]'), /Invalid bracketed IPv6 host/)
    assert.throws(() => normalizeDialHost('[127.0.0.1]'), /Invalid bracketed IPv6 host/)
    assert.throws(() => normalizeDialHost('[example.com]'), /Invalid bracketed IPv6 host/)
    assert.throws(() => normalizeDialHost(''), /empty/)
  })

  it('openBoundSocket connects to bracketed IPv6 loopback when available and enforces connect timeout', async () => {
    const server = createServer((sock) => sock.end('v6ok'))
    let listening = false
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '::1', () => {
          listening = true
          resolve()
        })
      })
    } catch {
      listening = false
    }
    if (listening) {
      try {
        const addr = server.address()
        assert.ok(addr && typeof addr === 'object')
        const { socket, usedStrictBinding } = openBoundSocket({
          host: '[::1]',
          port: addr.port,
          device: 'nonexistent-iface',
          mode: 'strict'
        })
        assert.equal(usedStrictBinding, false)
        try {
          const text = await new Promise<string>((resolve, reject) => {
            const chunks: Buffer[] = []
            socket.on('data', (d) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)))
            socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
            socket.on('error', reject)
          })
          assert.equal(text, 'v6ok')
        } catch (err) {
          // Some Windows hosts allow listening on ::1 but block connecting to it.
          const code = (err as NodeJS.ErrnoException)?.code ?? ''
          if (!['EACCES', 'EPERM', 'EADDRNOTAVAIL', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) {
            throw err
          }
          socket.destroy()
        }
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }

    // Connect-only timeout tested deterministically on an unconnected socket (no flaky TEST-NET dependency)
    const sock = new Socket()
    attachConnectTimeout(sock, 40)
    const err = await new Promise<NodeJS.ErrnoException>((resolve) => {
      sock.once('error', resolve)
    })
    assert.equal(err.code, 'ETIMEDOUT')
    assert.equal(sock.destroyed, true)

    // After connect, connect-only timeout must NOT destroy the socket
    const echoSrv = createServer((s) => s.resume())
    await new Promise<void>((resolve) => echoSrv.listen(0, '127.0.0.1', resolve))
    try {
      const addr = echoSrv.address()
      assert.ok(addr && typeof addr === 'object')
      const liveSock = openBoundSocket({
        host: 'localhost',
        port: addr.port,
        mode: 'source-ip',
        timeout: 40
      }).socket
      await new Promise<void>((resolve, reject) => {
        liveSock.once('connect', resolve)
        liveSock.once('error', reject)
      })
      await new Promise((r) => setTimeout(r, 90))
      assert.equal(liveSock.destroyed, false)
      liveSock.destroy()
    } finally {
      await new Promise<void>((resolve) => echoSrv.close(() => resolve()))
    }

    // Spoofed 127.* hostname must NOT skip strict mode check as loopback
    assert.throws(
      () =>
        openBoundSocket({
          host: '127.attacker.example',
          port: 443,
          device: 'nonexistent-iface-for-test',
          localAddress: '2001:db8::1',
          family: 4,
          mode: 'source-ip'
        }),
      /No usable IPv4 source address/
    )
  })

  it('rejects out-of-range interfaceIndex, wildcard localAddress, index-only unbound fallback, and family mismatch', () => {
    assert.equal(isValidIfIndex(1), true)
    assert.equal(isValidIfIndex(0xffffffff), true)
    assert.equal(isValidIfIndex(0), false)
    assert.equal(isValidIfIndex(-1), false)
    assert.equal(isValidIfIndex(0x1_0000_0000), false)
    assert.throws(
      () => resolveStrictInterfaceIndex(undefined, 0x1_0000_0000, () => undefined),
      /requires a live device name or valid interface index/
    )
    // Index-only request must never fall back to unbound default route when unavailable/source-ip
    assert.throws(
      () =>
        openBoundSocket({
          host: '203.0.113.10',
          port: 443,
          interfaceIndex: 99999,
          mode: 'source-ip'
        }),
      /No usable IPv4 source address/
    )
    // Wildcard source addresses must never pass binding checks
    assert.throws(
      () =>
        openBoundSocket({
          host: '203.0.113.10',
          port: 443,
          localAddress: '0.0.0.0',
          mode: 'source-ip'
        }),
      /No usable IPv4 source address/
    )
    assert.throws(
      () =>
        openBoundSocket({
          host: '2001:db8::10',
          port: 443,
          localAddress: '::',
          mode: 'source-ip'
        }),
      /No usable IPv6 source address/
    )
    // Non-owned localAddress must be rejected on source-ip fallback
    assert.throws(
      () =>
        openBoundSocket({
          host: '203.0.113.10',
          port: 443,
          localAddress: '203.0.113.250',
          mode: 'source-ip'
        }),
      /not uniquely owned/
    )
    // Destination literal family mismatch must fail loudly
    assert.throws(
      () =>
        openBoundSocket({
          host: '203.0.113.10',
          port: 443,
          family: 6,
          mode: 'source-ip'
        }),
      /Destination family mismatch/
    )
  })

  it('matches IPv6 interface-name and numeric zone IDs strictly in findDeviceByAddress', () => {
    const orig = os.networkInterfaces
    ;(os as { networkInterfaces: typeof os.networkInterfaces }).networkInterfaces = () =>
      ({
        eth0: [
          {
            address: 'fe80::1',
            netmask: 'ffff:ffff:ffff:ffff::',
            family: 'IPv6',
            mac: '00:11:22:33:44:55',
            internal: false,
            cidr: 'fe80::1/64',
            scopeid: 2
          }
        ],
        wlan0: [
          {
            address: 'fe80::2',
            netmask: 'ffff:ffff:ffff:ffff::',
            family: 'IPv6',
            mac: '00:11:22:33:44:66',
            internal: false,
            cidr: 'fe80::2/64'
          }
        ]
      }) as unknown as ReturnType<typeof os.networkInterfaces>
    try {
      assert.equal(findDeviceByAddress('fe80::1%eth0'), 'eth0')
      assert.equal(findDeviceByAddress('fe80::1%ETH0'), 'eth0')
      assert.equal(findDeviceByAddress('fe80::1%2'), 'eth0')
      assert.equal(findDeviceByAddress('fe80::1%wlan0'), undefined)
      assert.equal(findDeviceByAddress('fe80::2%99'), undefined)
      assert.equal(findDeviceByAddress('fe80::2%wlan0'), 'wlan0')
    } finally {
      ;(os as { networkInterfaces: typeof os.networkInterfaces }).networkInterfaces = orig
    }
  })
})
