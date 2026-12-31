import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createTcpServer, connect as netConnect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as tlsConnect, createServer as createTlsServer, type TLSSocket } from 'node:tls'
import { describe, it } from 'node:test'
import { promisify } from 'node:util'
import { fetch as undiciFetch, buildConnector } from 'undici'
import {
  describeFetchError,
  friendlyAdapterDescription,
  ipv4Subnet,
  proxyLaneLabel
} from '@shared/network'
import { parseProxy } from '@shared/proxy'
import { sanitizeRedirectHeaders } from '../src/main/engines/httpValidation'
import { shortenIspName } from '../src/main/ispLookup'
import {
  buildWindowsUsbMetaExec,
  DEFAULT_LANE_TEST_URLS,
  isIosHotspotAddress,
  normalizeDnsServers,
  parseIpconfigAll,
  resolveEffectiveLanes,
  testNetworkLanes
} from '../src/main/network'
import {
  BoundHttpProxyDispatcher,
  cacheGoodRoute,
  connectCandidatesWithTlsFallback,
  createEphemeralLaneDispatcher,
  disposeProxy,
  evictBadRoute,
  fetchFromLane,
  getCachedGoodRoute,
  getLaneDispatcherSignature,
  isProxyAuthError,
  isRetriableTlsTransportError,
  makeLaneConnector,
  resolveWithTimeout,
  syncLaneDispatchers
} from '../src/main/proxy'
import { defaultSettings } from '../src/main/store'
import os from 'node:os'

const execFileAsync = promisify(execFile)

describe('network & ISP helpers', () => {
  it('computes CIDR subnets and detects iOS Personal Hotspot ranges', () => {
    assert.equal(ipv4Subnet('192.168.1.42', '255.255.255.0'), '192.168.1.0/24')
    assert.equal(ipv4Subnet('10.1.2.3', '255.0.0.0'), '10.0.0.0/8')
    assert.equal(ipv4Subnet('192.168.1.1', '255.0.255.0'), undefined)

    assert.equal(isIosHotspotAddress('172.20.10.2', '255.255.255.240'), true)
    assert.equal(isIosHotspotAddress('172.20.10.2', '255.255.255.0'), false)
    assert.equal(isIosHotspotAddress('172.20.10.20', '255.255.255.240'), false)
  })

  it('shortens adapter and ISP names while stripping bidi/control characters', () => {
    assert.equal(friendlyAdapterDescription('SAMSUNG Mobile USB Remote NDIS Network Device'), 'Samsung USB tether')
    assert.equal(friendlyAdapterDescription('Apple Mobile Device Ethernet'), 'Apple USB tether')
    assert.equal(shortenIspName('Mobile Communication Company of Iran'), 'MCI')
    assert.equal(shortenIspName('Example Telecom Limited'), 'Example Telecom')
    assert.equal(shortenIspName('Good\u202E\u0007ISP Ltd'), 'GoodISP')
  })

  it('redacts proxy credentials in labels and unwraps fetch error chains', () => {
    assert.equal(proxyLaneLabel('socks5://alice:secret@127.0.0.1:1080'), 'SOCKS5 127.0.0.1:1080')
    const nested = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
        address: '127.0.0.1',
        port: 9999
      })
    })
    assert.equal(describeFetchError(nested), 'ECONNREFUSED (127.0.0.1:9999)')
    assert.equal(isProxyAuthError(new TypeError('fetch failed', { cause: new Error('Proxy response (407) !== 200') })), true)
    assert.equal(isProxyAuthError(new Error('Proxy Authentication Required (407)')), true)
    assert.equal(isProxyAuthError(new Error('HTTP 403 Forbidden')), false)
  })

  it('strips sensitive headers on cross-origin redirects while preserving same-origin headers', () => {
    const headers = {
      Authorization: 'Bearer tok',
      Cookie: 'sid=123',
      'Proxy-Authorization': 'Basic abc',
      'X-Api-Key': 'k',
      'X-Auth-Token': 't',
      Referer: 'https://a.example/private/page',
      Accept: '*/*'
    }
    const same = sanitizeRedirectHeaders('https://a.example/1', 'https://a.example/2', headers)
    assert.equal(same.Authorization, 'Bearer tok')
    assert.equal(same.Cookie, 'sid=123')

    const cross = sanitizeRedirectHeaders('https://a.example/1', 'https://b.example/2', headers)
    assert.equal(cross.Authorization, undefined)
    assert.equal(cross.Cookie, undefined)
    assert.equal(cross['Proxy-Authorization'], undefined)
    assert.equal(cross['X-Api-Key'], undefined)
    assert.equal(cross['X-Auth-Token'], undefined)
    assert.equal(cross.Referer, 'https://a.example/')
    assert.equal(cross.Accept, '*/*')
  })
})

describe('BoundHttpProxyDispatcher', () => {
  it('forwards plain HTTP via absolute-form and aborts immediately on HTTP 407', async () => {
    let seenUrl = ''
    let seenAuth = ''
    const proxyServer = createServer((req, res) => {
      seenUrl = req.url || ''
      seenAuth = String(req.headers['proxy-authorization'] || '')
      if (req.url?.includes('/auth-fail')) {
        res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="test"' })
        res.end('auth required')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('proxied-ok')
    })
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
    const addr = proxyServer.address()
    assert.ok(addr && typeof addr === 'object')

    const parsed = parseProxy(`http://user:pass@127.0.0.1:${addr.port}`)
    assert.ok(parsed.ok && parsed.proxy)
    const dispatcher = new BoundHttpProxyDispatcher(parsed.proxy, buildConnector({ allowH2: false }))

    try {
      const okRes = await undiciFetch('http://target.invalid/file.bin', { dispatcher })
      assert.equal(await okRes.text(), 'proxied-ok')
      assert.equal(seenUrl, 'http://target.invalid/file.bin')
      assert.equal(seenAuth, `Basic ${Buffer.from('user:pass').toString('base64')}`)

      await assert.rejects(
        () => undiciFetch('http://target.invalid/auth-fail', { dispatcher }),
        (err: unknown) => isProxyAuthError(err)
      )
    } finally {
      await dispatcher.destroy()
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()))
    }
  })

  it('strips caller Proxy-Authorization header variants when proxy has no auth configured', async () => {
    let seenAuth: string | undefined
    const proxyServer = createServer((req, res) => {
      seenAuth = req.headers['proxy-authorization'] as string | undefined
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ok')
    })
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
    const addr = proxyServer.address()
    assert.ok(addr && typeof addr === 'object')

    const parsed = parseProxy(`http://127.0.0.1:${addr.port}`)
    assert.ok(parsed.ok && parsed.proxy)
    const dispatcher = new BoundHttpProxyDispatcher(parsed.proxy, buildConnector({ allowH2: false }))
    try {
      const res = await undiciFetch('http://target.invalid/clean.bin', {
        dispatcher,
        headers: { 'Proxy-Authorization': 'Basic leaked==' }
      })
      assert.equal(await res.text(), 'ok')
      assert.equal(seenAuth, undefined)
    } finally {
      await dispatcher.destroy()
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()))
    }
  })

  it('S4-B: calls onResponseError exactly once on HTTP 407 and preserves private-field handler receiver', async () => {
    const proxyServer = createServer((_req, res) => {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="test"' })
      res.end('auth required')
    })
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
    const addr = proxyServer.address()
    assert.ok(addr && typeof addr === 'object')

    const parsed = parseProxy(`http://127.0.0.1:${addr.port}`)
    assert.ok(parsed.ok && parsed.proxy)
    const dispatcher = new BoundHttpProxyDispatcher(parsed.proxy, buildConnector({ allowH2: false }))

    let errorCalls = 0
    let lastErr: Error | null = null
    class PrivateFieldHandler {
      #tag = 'ok'
      onRequestStart() {
        assert.equal(this.#tag, 'ok')
      }
      onResponseStart() {
        assert.equal(this.#tag, 'ok')
      }
      onResponseData() {
        assert.equal(this.#tag, 'ok')
      }
      onResponseEnd() {
        assert.equal(this.#tag, 'ok')
      }
      onResponseError(_controller: unknown, err: Error) {
        assert.equal(this.#tag, 'ok')
        errorCalls++
        lastErr = err
      }
    }

    try {
      await new Promise<void>((resolve) => {
        dispatcher.dispatch(
          { origin: 'http://target.invalid', path: '/407-once', method: 'GET' },
          new PrivateFieldHandler() as never
        )
        setTimeout(resolve, 150)
      })
      assert.equal(errorCalls, 1)
      assert.ok(isProxyAuthError(lastErr))
    } finally {
      await dispatcher.destroy()
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()))
    }
  })

  it('S4-A: uses custom proxyConnector for proxy TCP socket on both HTTP and HTTPS CONNECT targets', async () => {
    const connectTargets: string[] = []
    let seenHttpAbsoluteUrl = ''
    let seenConnectAuthority = ''

    const proxyServer = createServer((req, res) => {
      seenHttpAbsoluteUrl = req.url || ''
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('http-ok')
    })
    proxyServer.on('connect', (req, clientSocket) => {
      seenConnectAuthority = req.url || ''
      clientSocket.on('error', () => undefined)
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      // Destroy immediately after proving the CONNECT request traversed our spy proxy socket.
      clientSocket.destroy()
    })
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
    const addr = proxyServer.address()
    assert.ok(addr && typeof addr === 'object')

    const spyConnector: buildConnector.connector = (opts, cb) => {
      connectTargets.push(`${opts.hostname || opts.host}:${opts.port}`)
      const sock = netConnect({ host: '127.0.0.1', port: addr.port })
      const onErr = (err: Error): void => {
        sock.removeListener('connect', onConn)
        cb(err, null)
      }
      const onConn = (): void => {
        sock.removeListener('error', onErr)
        cb(null, sock as unknown as Socket)
      }
      sock.once('connect', onConn)
      sock.once('error', onErr)
    }

    const parsed = parseProxy(`http://127.0.0.1:${addr.port}`)
    assert.ok(parsed.ok && parsed.proxy)
    const dispatcher = new BoundHttpProxyDispatcher(parsed.proxy, spyConnector)
    try {
      const httpRes = await undiciFetch('http://origin.invalid/a', { dispatcher })
      assert.equal(await httpRes.text(), 'http-ok')
      assert.equal(seenHttpAbsoluteUrl, 'http://origin.invalid/a')

      await assert.rejects(() =>
        undiciFetch('https://origin.invalid/b', {
          dispatcher,
          signal: AbortSignal.timeout(3000)
        })
      )
      assert.equal(seenConnectAuthority, 'origin.invalid:443')
      assert.ok(connectTargets.length >= 2, `expected >=2 proxy socket connects, got ${connectTargets.length}`)
      for (const t of connectTargets) {
        assert.equal(t, `127.0.0.1:${addr.port}`)
      }
    } finally {
      await dispatcher.destroy()
      proxyServer.closeAllConnections?.()
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()))
    }
  })

  it('S4-C: passes Windows USB aliases strictly as JSON env data (zero interpolation)', async () => {
    const nastyAliases = [
      "Phone's Tether",
      'Bob\u2019s iPhone',
      'a"b`c; $(exit 99)',
      'تلفن همراه 1',
      'line1\nline2'
    ]
    const spec = buildWindowsUsbMetaExec(nastyAliases)
    for (const alias of nastyAliases) {
      assert.equal(spec.script.includes(alias), false)
    }
    assert.deepEqual(JSON.parse(spec.env.PULSE_USB_ALIASES_JSON), nastyAliases)

    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $p = $env:PULSE_USB_ALIASES_JSON | ConvertFrom-Json; if ($p -is [System.Array]) { $a = $p } else { $a = @($p) }; $a | ForEach-Object { [string]$_ } | ConvertTo-Json -Compress'
        ],
        { timeout: 5000, windowsHide: true, env: { ...process.env, ...spec.env } }
      )
      assert.deepEqual(JSON.parse(stdout.trim()), nastyAliases)
    }
  })

  it('S4-D & S4-E: preserves scoped link-local IPv6 DNS, rejects deprecated fec0::/10, and blocks strict DNS fallback', async () => {
    assert.deepEqual(
      normalizeDnsServers([
        '8.8.8.8',
        '2001:4860:4860::8888',
        'fe80::1%12',
        'fe80::2%eth0',
        'fe80::3', // unscoped link-local -> rejected
        'fe80::4%bad;cmd', // invalid zone -> rejected
        'fec0:0:0:ffff::1%1', // deprecated site-local -> rejected
        '[fe80::5%9', // malformed bracket -> rejected
        '0.0.0.0',
        '::'
      ]),
      ['8.8.8.8', '2001:4860:4860::8888', 'fe80::1%12', 'fe80::2%eth0']
    )

    const ipconfig = [
      'Ethernet adapter Wi-Fi:',
      '   Description . . . . . . . . . . . : Intel Wi-Fi 6',
      '   Default Gateway . . . . . . . . . : 192.168.1.1',
      '   DNS Servers . . . . . . . . . . . : fe80::1%12',
      '                                       fec0:0:0:ffff::1%1',
      '                                       1.1.1.1',
      '   NetBIOS over Tcpip. . . . . . . . : Enabled'
    ].join('\r\n')
    const meta = parseIpconfigAll(ipconfig)
    assert.deepEqual(meta.get('Wi-Fi')?.dnsServers, ['fe80::1%12', '1.1.1.1'])

    // Strict mode with missing per-adapter DNS must fail closed (no silent global OS resolver leak).
    await assert.rejects(
      () => resolveWithTimeout('example.com', 4, undefined, '192.0.2.10', undefined, 'strict'),
      /strict mode blocked system resolver fallback/
    )
    await assert.rejects(
      () => resolveWithTimeout('example.com', 4, [], '192.0.2.10', undefined, 'strict'),
      /strict mode blocked system resolver fallback/
    )
    // IP literal never triggers DNS lookup even in strict mode without DNS servers.
    const literal = await resolveWithTimeout('203.0.113.5', 4, undefined, '192.0.2.10', undefined, 'strict')
    assert.deepEqual(literal, [{ address: '203.0.113.5', family: 4 }])
  })

  it('S4-F, S4-G, S4-H & S4-I: protects live dispatchers, invalidates vanished indexes/USB serials, evicts bad routes, and defaults showIspNames false', async () => {
    await disposeProxy()
    assert.equal(defaultSettings().showIspNames, false)
    assert.ok(DEFAULT_LANE_TEST_URLS.length >= 4)

    // S4-F: USB serial dispatcher must NOT stay alive when a different device reuses the same alias,
    // and a disappeared interfaceIndex must destroy the stale dispatcher.
    const server = createServer((_req, res) => {
      res.writeHead(200)
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')

    try {
      const usbLane = {
        id: 'usb:SERIAL_ONE',
        kind: 'direct' as const,
        transport: 'cellular' as const,
        label: 'Phone 1',
        enabled: true,
        interfaceName: 'Ethernet 3',
        interfaceIndex: 12,
        localAddress: '192.0.2.10',
        metered: true,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      }
      // Prime live dispatcher entry using a loopback proxy lane so no real NIC is dialed.
      const proxyLane = {
        id: 'proxy:live',
        kind: 'proxy' as const,
        transport: 'unknown' as const,
        label: 'Live Proxy',
        enabled: true,
        proxyUrl: `http://127.0.0.1:${addr.port}`,
        interfaceName: 'Ethernet 3',
        interfaceIndex: 12,
        localAddress: '192.0.2.10',
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      }
      const res1 = await fetchFromLane('http://target.invalid/1', {}, proxyLane, 'strict')
      assert.equal(await res1.text(), 'ok')
      const sigBefore = getLaneDispatcherSignature('proxy:live')
      assert.ok(sigBefore)

      // S4-H: Running Test Lanes against an unsaved configuration must NOT replace/destroy live dispatcher.
      const ephemeral = createEphemeralLaneDispatcher({ ...proxyLane, proxyUrl: 'http://127.0.0.1:1' }, 'source-ip')
      await ephemeral.destroy()
      assert.equal(getLaneDispatcherSignature('proxy:live'), sigBefore)
      await testNetworkLanes({
        multiNetwork: true,
        networkAdapters: [],
        networkLanes: [{ ...proxyLane, label: 'Draft Proxy', proxyUrl: `http://127.0.0.1:${addr.port}` }],
        vpnMultiNetworkPolicy: 'allow-direct-bypass',
        proxy: '',
        networkBindingMode: 'source-ip',
        showIspNames: false,
        testUrl: `http://target.invalid/probe`
      })
      assert.equal(getLaneDispatcherSignature('proxy:live'), sigBefore)

      // S4-F: When interfaceIndex disappears (undefined), syncLaneDispatchers destroys the stale dispatcher.
      await syncLaneDispatchers(
        new Map([['Ethernet 3', '192.0.2.10']]),
        new Map([['Ethernet 3', undefined]])
      )
      assert.equal(getLaneDispatcherSignature('proxy:live'), undefined)

      // Also verify a vanished `usb:SERIAL_ONE` direct lane is NOT kept alive when a different
      // device reuses the same interfaceName (`Ethernet 3`).
      const usbRes = await fetchFromLane(`http://127.0.0.1:${addr.port}/usb`, {}, usbLane, 'strict')
      assert.equal(await usbRes.text(), 'ok')
      assert.ok(getLaneDispatcherSignature('usb:SERIAL_ONE'))
      await syncLaneDispatchers(
        new Map([
          ['usb:SERIAL_TWO', '192.0.2.99'],
          ['Ethernet 3', '192.0.2.10']
        ]),
        new Map([
          ['usb:SERIAL_TWO', 12],
          ['Ethernet 3', 12]
        ])
      )
      assert.equal(getLaneDispatcherSignature('usb:SERIAL_ONE'), undefined)

      // Verify evictBadRoute leaves non-matching entries intact and deletes matching entries.
      cacheGoodRoute('lane|host:443', '203.0.113.1', 4)
      assert.equal(getCachedGoodRoute('lane|host:443')?.address, '203.0.113.1')
      evictBadRoute('lane|host:443', '203.0.113.2')
      assert.equal(getCachedGoodRoute('lane|host:443')?.address, '203.0.113.1')
      evictBadRoute('lane|host:443', '203.0.113.1')
      assert.equal(getCachedGoodRoute('lane|host:443'), undefined)
    } finally {
      await disposeProxy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('Claude 4a & Astra S4: global proxy blocks direct adapters, strictBound blocks interface-only DNS, invalid testUrl fails closed, unknown ipconfig header terminates section, ZWNJ preserved', async () => {
    const PROXY = 'http://127.0.0.1:9'
    // Global proxy always wins over direct adapters even with saved/disabled lanes
    const afterMigration = await resolveEffectiveLanes({
      multiNetwork: true,
      networkAdapters: [],
      networkLanes: [
        {
          id: 'proxy:legacy',
          kind: 'proxy',
          transport: 'unknown',
          label: 'Global proxy',
          enabled: true,
          proxyUrl: PROXY,
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        }
      ],
      vpnMultiNetworkPolicy: 'allow-direct-bypass',
      proxy: PROXY
    })
    assert.deepEqual(afterMigration.lanes.filter((l) => l.kind === 'direct'), [])
    assert.equal(afterMigration.lanes.filter((l) => l.kind === 'proxy').length, 1)

    const afterDisabledDirect = await resolveEffectiveLanes({
      multiNetwork: true,
      networkAdapters: [],
      networkLanes: [
        {
          id: 'old-adapter',
          kind: 'direct',
          transport: 'physical',
          label: 'Old',
          enabled: false,
          metered: true,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        }
      ],
      vpnMultiNetworkPolicy: 'allow-direct-bypass',
      proxy: PROXY
    })
    assert.deepEqual(afterDisabledDirect.lanes.filter((l) => l.kind === 'direct'), [])
    assert.equal(afterDisabledDirect.lanes.filter((l) => l.kind === 'proxy').length, 1)

    // Interface-only strictBound lane without local IPs must still fail closed on DNS
    await assert.rejects(
      () => resolveWithTimeout('example.com', 4, undefined, undefined, undefined, 'strict', true),
      /LANE_DNS_UNAVAILABLE/
    )

    // Invalid non-empty custom testUrl must NOT fall back to public IP-echo hosts
    const invalidTest = await testNetworkLanes({
      multiNetwork: true,
      networkAdapters: [],
      networkLanes: [
        {
          id: 'proxy:badurl',
          kind: 'proxy',
          transport: 'unknown',
          label: 'P',
          enabled: true,
          proxyUrl: PROXY,
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        }
      ],
      vpnMultiNetworkPolicy: 'allow-direct-bypass',
      proxy: '',
      testUrl: 'not-a-valid-url'
    })
    assert.equal(invalidTest.verdict, 'failed')
    assert.equal(invalidTest.entries[0]?.error, 'INVALID_LANE_TEST_URL')

    // Unknown top-level ipconfig section header must terminate previous adapter (no DNS bleed)
    const ipconfig = [
      'Ethernet adapter Wi-Fi:',
      '   Description . . . . . . . . . . . : Intel Wi-Fi',
      '   DNS Servers . . . . . . . . . . . : 1.1.1.1',
      'Some Future Header adapter Weird:',
      '   DNS Servers . . . . . . . . . . . : 9.9.9.9'
    ].join('\r\n')
    assert.deepEqual(parseIpconfigAll(ipconfig).get('Wi-Fi')?.dnsServers, ['1.1.1.1'])

    // Unbound loopback HTTP proxy must use proxyTunnel: false (plain HTTP absolute-form, no CONNECT)
    let sawAbsolute = ''
    let sawConnect = false
    const plainProxy = createServer((req, res) => {
      sawAbsolute = req.url || ''
      res.writeHead(200)
      res.end('plain-ok')
    })
    plainProxy.on('connect', (_req, sock) => {
      sawConnect = true
      sock.destroy()
    })
    await new Promise<void>((r) => plainProxy.listen(0, '127.0.0.1', r))
    const pAddr = plainProxy.address()
    assert.ok(pAddr && typeof pAddr === 'object')
    try {
      const res = await fetchFromLane('http://origin.invalid/hello', {}, {
        id: 'proxy:plain',
        kind: 'proxy',
        transport: 'unknown',
        label: 'Plain',
        enabled: true,
        proxyUrl: `http://127.0.0.1:${pAddr.port}`,
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      })
      assert.equal(await res.text(), 'plain-ok')
      assert.equal(sawAbsolute, 'http://origin.invalid/hello')
      assert.equal(sawConnect, false)
    } finally {
      await disposeProxy()
      plainProxy.closeAllConnections?.()
      await new Promise<void>((r) => plainProxy.close(() => r()))
    }

    // ZWNJ preserved, U+061C bidi mark stripped
    assert.equal(shortenIspName('همراه\u200Cاول\u061C'), 'همراه\u200Cاول')
  })
})

async function createEphemeralCert(): Promise<{ dir: string; key: string; cert: string }> {
  const opensslBin =
    process.platform === 'win32' && existsSync('C:\\Program Files\\Git\\usr\\bin\\openssl.exe')
      ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
      : 'openssl'
  const dir = mkdtempSync(join(tmpdir(), 'pulse-tls-test-'))
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  await execFileAsync(
    opensslBin,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1'
    ],
    { timeout: 10_000, windowsHide: true }
  )
  return { dir, key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8') }
}

function connectRawLoopback(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = netConnect({ host: '127.0.0.1', port })
    const onErr = (err: Error): void => {
      sock.removeListener('connect', onConn)
      reject(err)
    }
    const onConn = (): void => {
      sock.removeListener('error', onErr)
      resolve(sock)
    }
    sock.once('connect', onConn)
    sock.once('error', onErr)
  })
}

function tlsUpgradeWithOptionalCa(rawSocket: Socket, ca: string | undefined, timeoutMs: number): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    if (rawSocket.destroyed) {
      reject(Object.assign(new Error('TLS socket destroyed before handshake'), { code: 'ECONNRESET' }))
      return
    }
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      tlsSock.destroy()
      reject(Object.assign(new Error('TLS handshake timed out'), { code: 'ERR_TLS_HANDSHAKE_TIMEOUT' }))
    }, timeoutMs)
    const tlsSock = tlsConnect({
      socket: rawSocket,
      servername: 'localhost',
      ...(ca ? { ca } : {}),
      rejectUnauthorized: true
    })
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
      reject(Object.assign(new Error('TLS handshake closed prematurely'), { code: 'PULSE_TLS_PREMATURE_CLOSE' }))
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

describe('S4 #13 TLS handshake candidate fallback', () => {
  it('retries next candidate on TLS reset/stall/premature-close, caches winner, and NEVER retries cert errors', async () => {
    await disposeProxy()
    const certInfo = await createEphemeralCert()
    const resetServer = createTcpServer((sock) => {
      sock.on('error', () => undefined)
      sock.resetAndDestroy()
    })
    const finServer = createTcpServer((sock) => {
      sock.on('error', () => undefined)
      sock.end()
    })
    const stallServer = createTcpServer((sock) => {
      sock.on('error', () => undefined)
      // Hold TCP open and never respond to TLS ClientHello.
    })
    const goodTlsServer = createTlsServer({ key: certInfo.key, cert: certInfo.cert }, (sock) => {
      sock.on('error', () => undefined)
      sock.end('TLS_OK')
    })

    const servers = [resetServer, finServer, stallServer, goodTlsServer]
    try {
      await Promise.all(servers.map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))))
      const portOf = (s: { address: () => unknown }): number => {
        const a = s.address()
        assert.ok(a && typeof a === 'object' && 'port' in a && typeof a.port === 'number')
        return a.port
      }
      const pReset = portOf(resetServer)
      const pFin = portOf(finServer)
      const pStall = portOf(stallServer)
      const pGood = portOf(goodTlsServer)

      // 1) TCP RST during TLS on candidate 1 -> evicts stale cache, tries candidate 2, succeeds & caches #2.
      const cacheKey1 = 'lane-tls-rst|example.test:443'
      cacheGoodRoute(cacheKey1, '203.0.113.10', 4)
      const attempts1: string[] = []
      const res1 = await connectCandidatesWithTlsFallback({
        cacheKey: cacheKey1,
        candidates: [
          { address: '203.0.113.10', family: 4 },
          { address: '203.0.113.11', family: 4 }
        ],
        timeoutMs: 4000,
        isHttps: true,
        connectTcp: async (rem) => {
          const picked = rem[0]
          attempts1.push(picked.address)
          const sock = await connectRawLoopback(picked.address === '203.0.113.10' ? pReset : pGood)
          return { socket: sock, address: picked.address, family: picked.family }
        },
        tlsUpgrade: (sock, _addr, timeoutMs) => tlsUpgradeWithOptionalCa(sock, certInfo.cert, timeoutMs)
      })
      assert.deepEqual(attempts1, ['203.0.113.10', '203.0.113.11'])
      assert.equal(res1.address, '203.0.113.11')
      assert.equal(getCachedGoodRoute(cacheKey1)?.address, '203.0.113.11')
      res1.socket.destroy()

      // 2) Premature FIN during TLS on candidate 1 -> falls back to candidate 2.
      const attempts2: string[] = []
      const res2 = await connectCandidatesWithTlsFallback({
        cacheKey: 'lane-tls-fin|example.test:443',
        candidates: [
          { address: '203.0.113.20', family: 4 },
          { address: '203.0.113.21', family: 4 }
        ],
        timeoutMs: 4000,
        isHttps: true,
        connectTcp: async (rem) => {
          const picked = rem[0]
          attempts2.push(picked.address)
          const sock = await connectRawLoopback(picked.address === '203.0.113.20' ? pFin : pGood)
          return { socket: sock, address: picked.address, family: picked.family }
        },
        tlsUpgrade: (sock, _addr, timeoutMs) => tlsUpgradeWithOptionalCa(sock, certInfo.cert, timeoutMs)
      })
      assert.deepEqual(attempts2, ['203.0.113.20', '203.0.113.21'])
      assert.equal(res2.address, '203.0.113.21')
      res2.socket.destroy()

      // 3) Silent TLS stall on candidate 1 -> per-attempt timeout expires within shared budget, tries #2.
      const attempts3: string[] = []
      const res3 = await connectCandidatesWithTlsFallback({
        cacheKey: 'lane-tls-stall|example.test:443',
        candidates: [
          { address: '203.0.113.30', family: 4 },
          { address: '203.0.113.31', family: 4 }
        ],
        timeoutMs: 800,
        isHttps: true,
        connectTcp: async (rem) => {
          const picked = rem[0]
          attempts3.push(picked.address)
          const sock = await connectRawLoopback(picked.address === '203.0.113.30' ? pStall : pGood)
          return { socket: sock, address: picked.address, family: picked.family }
        },
        tlsUpgrade: (sock, _addr, timeoutMs) => tlsUpgradeWithOptionalCa(sock, certInfo.cert, timeoutMs)
      })
      assert.deepEqual(attempts3, ['203.0.113.30', '203.0.113.31'])
      assert.equal(res3.address, '203.0.113.31')
      res3.socket.destroy()

      // 4) Untrusted cert error on candidate 1 -> MUST fail immediately WITHOUT dialing candidate 2.
      const attempts4: string[] = []
      await assert.rejects(
        () =>
          connectCandidatesWithTlsFallback({
            cacheKey: 'lane-tls-cert|example.test:443',
            candidates: [
              { address: '203.0.113.40', family: 4 },
              { address: '203.0.113.41', family: 4 }
            ],
            timeoutMs: 4000,
            isHttps: true,
            connectTcp: async (rem) => {
              const picked = rem[0]
              attempts4.push(picked.address)
              const sock = await connectRawLoopback(pGood)
              return { socket: sock, address: picked.address, family: picked.family }
            },
            tlsUpgrade: (sock, _addr, timeoutMs) => tlsUpgradeWithOptionalCa(sock, undefined, timeoutMs)
          }),
        (err: unknown) => {
          assert.equal(isRetriableTlsTransportError(err), false)
          return true
        }
      )
      assert.deepEqual(attempts4, ['203.0.113.40'])

      assert.equal(isRetriableTlsTransportError({ code: 'ECONNRESET' }), true)
      assert.equal(isRetriableTlsTransportError({ code: 'ERR_TLS_HANDSHAKE_TIMEOUT' }), true)
      assert.equal(isRetriableTlsTransportError({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }), false)
      assert.equal(isRetriableTlsTransportError({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), false)
      assert.equal(isRetriableTlsTransportError(new Error('unknown')), false)
    } finally {
      for (const s of servers) {
        (s as { closeAllConnections?: () => void }).closeAllConnections?.()
        s.close()
      }
      rmSync(certInfo.dir, { recursive: true, force: true })
      await disposeProxy()
    }
  })

  it('omits SNI servername for IPv6 HTTPS proxies and delivers ambiguous localAddress errors via connector callback', async () => {
    const parsedV6 = parseProxy('https://[2001:db8::1]:8443')
    assert.equal(parsedV6.ok && !!parsedV6.proxy, true)
    const noopConnector: buildConnector.connector = (_opts, cb) => cb(new Error('STOP'), null)
    const dispV6 = new BoundHttpProxyDispatcher(parsedV6.ok ? parsedV6.proxy! : (() => { throw new Error('bad') })(), noopConnector)
    assert.equal(
      (dispV6 as unknown as { proxyServername?: string }).proxyServername,
      undefined,
      'IPv6 HTTPS proxy must omit SNI servername per RFC 6066'
    )
    await dispV6.destroy()

    const parsedHost = parseProxy('https://proxy.example.test:8443')
    assert.equal(parsedHost.ok && !!parsedHost.proxy, true)
    const dispHost = new BoundHttpProxyDispatcher(parsedHost.ok ? parsedHost.proxy! : (() => { throw new Error('bad') })(), noopConnector)
    assert.equal(
      (dispHost as unknown as { proxyServername?: string }).proxyServername,
      'proxy.example.test'
    )
    await dispHost.destroy()

    const origIfs = os.networkInterfaces
    ;(os as { networkInterfaces: typeof os.networkInterfaces }).networkInterfaces = () =>
      ({
        eth0: [
          {
            address: '198.51.100.10',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: '00:11:22:33:44:55',
            internal: false,
            cidr: '198.51.100.10/24'
          }
        ],
        eth1: [
          {
            address: '198.51.100.10',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: '00:11:22:33:44:66',
            internal: false,
            cidr: '198.51.100.10/24'
          }
        ]
      }) as unknown as ReturnType<typeof os.networkInterfaces>
    try {
      const connector = makeLaneConnector({
        cacheId: 'ambig-test',
        localAddress: '198.51.100.10',
        mode: 'source-ip'
      })
      const err = await new Promise<Error | null>((resolve) => {
        connector(
          {
            hostname: 'example.com',
            host: 'example.com',
            protocol: 'https:',
            port: '443',
            servername: 'example.com'
          },
          (cbErr, _sock) => resolve(cbErr)
        )
      })
      assert.match(err?.message || '', /Ambiguous source interface/i)
    } finally {
      ;(os as { networkInterfaces: typeof os.networkInterfaces }).networkInterfaces = origIfs
    }
  })
})
