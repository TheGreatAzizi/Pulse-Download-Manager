import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildLinuxRouteGetArgs,
  buildMacRouteGetArgs,
  buildVpnCacheSig,
  classifyRoutes,
  computeBlocksDirectBypass,
  detectVpnStatus,
  isDestinationViaTunnel,
  isTunnelInterfaceName,
  isVpnDescription,
  parseLinuxRouteGet,
  parseLinuxRoutes,
  parseMacRoutes,
  parseMacScutilProxy,
  parseWindowsNetRoutesJson,
  parseWindowsRegProxy,
  parseWindowsRoutes,
  resetVpnStatusCache
} from '../src/main/vpnDetector'

describe('VPN interface detection', () => {
  it('matches known tunnel names without false positives on ordinary names', () => {
    assert.equal(isTunnelInterfaceName('tun0'), true)
    assert.equal(isTunnelInterfaceName('utun3'), true)
    assert.equal(isTunnelInterfaceName('wg0'), true)
    assert.equal(isTunnelInterfaceName('wg-mullvad'), true)
    assert.equal(isTunnelInterfaceName('zt0'), true)
    assert.equal(isTunnelInterfaceName('sing-box'), true)
    assert.equal(isTunnelInterfaceName('WireGuard Tunnel'), true)
    assert.equal(isTunnelInterfaceName('Tailscale'), true)

    assert.equal(isTunnelInterfaceName('Wi-Fi'), false)
    assert.equal(isTunnelInterfaceName('Ethernet 2'), false)
    assert.equal(isTunnelInterfaceName('ppp0'), false)
    assert.equal(isTunnelInterfaceName('tuning0'), false)
    assert.equal(isTunnelInterfaceName('singapore-eth0'), false)
  })

  it('detects VPN driver descriptions disguised under generic aliases', () => {
    assert.equal(isVpnDescription('WireGuard Tunnel'), true)
    assert.equal(isVpnDescription('Cisco AnyConnect Secure Mobility'), true)
    assert.equal(isVpnDescription('Wintun Userspace Tunnel'), true)
    assert.equal(isVpnDescription('Realtek PCIe GbE Family Controller'), false)
  })
})

describe('classifyRoutes & policy', () => {
  it('returns unknown for empty route tables (fail closed)', () => {
    assert.equal(classifyRoutes([]).state, 'unknown')
    assert.equal(computeBlocksDirectBypass('respect-vpn', 'unknown'), true)
    assert.equal(computeBlocksDirectBypass('strict-vpn', 'unknown'), true)
    assert.equal(computeBlocksDirectBypass('allow-direct-bypass', 'unknown'), false)
  })

  it('detects physical default route with no tunnel routes as no-vpn-route', () => {
    const res = classifyRoutes([
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 25, family: 4 },
      { destination: '192.168.1.0/24', maskOrPrefix: '/24', gateway: '0.0.0.0', interfaceHint: 'Wi-Fi', metric: 25, family: 4 }
    ])
    assert.equal(res.state, 'no-vpn-route')
    assert.equal(res.defaultInterface, 'Wi-Fi')
    assert.equal(computeBlocksDirectBypass('respect-vpn', 'no-vpn-route'), false)
    assert.equal(computeBlocksDirectBypass('strict-vpn', 'no-vpn-route'), false)
  })

  it('detects /0 full-tunnel route when tunnel has lower metric', () => {
    const res = classifyRoutes([
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 35, family: 4 },
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '10.8.0.1', interfaceHint: 'tun0', metric: 5, family: 4 }
    ])
    assert.equal(res.state, 'full-tunnel')
    assert.equal(res.defaultInterface, 'tun0')
    assert.equal(computeBlocksDirectBypass('respect-vpn', 'full-tunnel'), true)
  })

  it('detects matched /1 split-default pair as full-tunnel and mismatched/unknown as unknown', () => {
    const matched = classifyRoutes([
      { destination: '0.0.0.0/1', maskOrPrefix: '/1', gateway: '10.8.0.1', interfaceHint: 'tun0', metric: 0, family: 4 },
      { destination: '128.0.0.0/1', maskOrPrefix: '/1', gateway: '10.8.0.1', interfaceHint: 'tun0', metric: 0, family: 4 }
    ])
    assert.equal(matched.state, 'full-tunnel')
    assert.equal(matched.defaultInterface, 'tun0')

    const mismatched = classifyRoutes([
      { destination: '0.0.0.0/1', maskOrPrefix: '/1', gateway: '10.8.0.1', interfaceHint: 'tun0', metric: 0, family: 4 },
      { destination: '128.0.0.0/1', maskOrPrefix: '/1', gateway: '10.9.0.1', interfaceHint: 'tun1', metric: 0, family: 4 }
    ])
    assert.equal(mismatched.state, 'unknown')

    const unknownDriver = classifyRoutes([
      { destination: '0.0.0.0/1', maskOrPrefix: '/1', gateway: '10.8.0.1', interfaceHint: 'Ethernet 9', metric: 0, family: 4 },
      { destination: '128.0.0.0/1', maskOrPrefix: '/1', gateway: '10.8.0.1', interfaceHint: 'Ethernet 9', metric: 0, family: 4 }
    ])
    assert.equal(unknownDriver.state, 'unknown')
  })

  it('detects split-tunnel non-default routes and evaluates per-target bypass policy', () => {
    const res = classifyRoutes([
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'en0', metric: 10, family: 4 },
      { destination: '100.64.0.0/10', maskOrPrefix: '/10', gateway: '0.0.0.0', interfaceHint: 'utun3', metric: 0, family: 4 }
    ])
    assert.equal(res.state, 'split-tunnel')
    assert.equal(computeBlocksDirectBypass('respect-vpn', 'split-tunnel', false), false)
    assert.equal(computeBlocksDirectBypass('respect-vpn', 'split-tunnel', true), true)
    assert.equal(computeBlocksDirectBypass('strict-vpn', 'split-tunnel', false), true)
  })

  it('ignores macOS system utun link-local and multicast routes', () => {
    const res = classifyRoutes([
      { destination: 'default', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'en0', metric: 0, family: 4 },
      { destination: 'default', maskOrPrefix: '/0', gateway: 'fe80::1%utun0', interfaceHint: 'utun0', metric: 1, family: 6 },
      { destination: 'fe80::/64', maskOrPrefix: '/64', gateway: 'link#12', interfaceHint: 'utun0', metric: 2, family: 6 },
      { destination: 'ff02::/16', maskOrPrefix: '/16', gateway: 'link#12', interfaceHint: 'utun0', metric: 3, family: 6 }
    ])
    assert.equal(res.state, 'no-vpn-route')
  })

  it('detects wg-quick policy routing via effectiveDefaultIfaces and matches known tunnels case-insensitively', () => {
    const res = classifyRoutes(
      [{ destination: 'default', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'eth0', metric: 100, family: 4 }],
      new Set(['WG0']),
      { effectiveDefaultIfaces: ['wg0'] }
    )
    assert.equal(res.state, 'full-tunnel')
    assert.equal(res.defaultInterface, 'wg0')

    const customAlias = classifyRoutes(
      [{ destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '10.0.0.1', interfaceHint: 'ethernet 2', metric: 1, family: 4 }],
      new Set(['Ethernet 2'])
    )
    assert.equal(customAlias.state, 'full-tunnel')
  })
})

describe('OS route table parsers', () => {
  it('parses Windows Get-NetRoute JSON (single row and array)', () => {
    const single = JSON.stringify({
      DestinationPrefix: '0.0.0.0/0',
      NextHop: '192.168.1.1',
      InterfaceAlias: 'Wi-Fi',
      InterfaceIndex: 7,
      RouteMetric: 0,
      InterfaceMetric: 35,
      AddressFamily: 'IPv4'
    })
    const rows = parseWindowsNetRoutesJson(single)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].interfaceHint, 'Wi-Fi')
    assert.equal(rows[0].metric, 35)
    assert.equal(rows[0].family, 4)

    const multi = parseWindowsNetRoutesJson(
      JSON.stringify([
        { DestinationPrefix: '0.0.0.0/1', NextHop: '10.0.0.1', InterfaceAlias: 'tun0', RouteMetric: 0, InterfaceMetric: 5, AddressFamily: 2 },
        { DestinationPrefix: '::/0', NextHop: 'fe80::1', InterfaceIndex: 9, RouteMetric: 1, InterfaceMetric: 10, AddressFamily: 23 }
      ]),
      new Map([['if:9', 'VPN']])
    )
    assert.equal(multi[1].interfaceHint, 'VPN')
    assert.equal(multi[1].family, 6)
    assert.equal(multi[1].metric, 11)
  })

  it('parses classic Windows route print, Linux ip route, and macOS netstat -rn', () => {
    const winV4 = [
      'IPv4 Route Table',
      'Active Routes:',
      'Network Destination        Netmask          Gateway       Interface  Metric',
      '          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.50     35',
      'Persistent Routes:'
    ].join('\n')
    const wRows = parseWindowsRoutes(winV4, 4, new Map([['192.168.1.50', 'Wi-Fi']]))
    assert.equal(wRows.length, 1)
    assert.equal(wRows[0].interfaceHint, 'Wi-Fi')
    assert.equal(wRows[0].metric, 35)

    const lin = 'default via 192.168.1.1 dev eth0 metric 100\n10.8.0.0/24 dev tun0 proto kernel scope link'
    const lRows = parseLinuxRoutes(lin, 4)
    assert.equal(lRows.length, 2)
    assert.equal(lRows[0].interfaceHint, 'eth0')
    assert.equal(lRows[0].metric, 100)
    assert.equal(parseLinuxRouteGet('1.1.1.1 via 10.8.0.1 dev wg0 table 51820 src 10.8.0.2'), 'wg0')

    const mac = [
      'Internet:',
      'Destination        Gateway            Flags               Netif',
      'default            192.168.1.1        UGScg                 en0',
      'Internet6:',
      'Destination        Gateway            Flags               Netif',
      'default            fe80::1%utun0      UGcI                utun0'
    ].join('\n')
    const mRows = parseMacRoutes(mac)
    assert.equal(mRows.length, 2)
    assert.equal(mRows[0].family, 4)
    assert.equal(mRows[1].family, 6)
    assert.equal(classifyRoutes(mRows).state, 'no-vpn-route')
  })

  it('S2-A: preserves remote /32 and /128 tunnel host routes while dropping local self routes', () => {
    const json = JSON.stringify([
      {
        DestinationPrefix: '0.0.0.0/0',
        NextHop: '192.168.1.1',
        InterfaceAlias: 'Wi-Fi',
        RouteMetric: 0,
        InterfaceMetric: 25,
        AddressFamily: 'IPv4',
        Protocol: 'NetMgmt'
      },
      {
        DestinationPrefix: '192.168.1.50/32',
        NextHop: '0.0.0.0',
        InterfaceAlias: 'Wi-Fi',
        RouteMetric: 256,
        InterfaceMetric: 25,
        AddressFamily: 'IPv4',
        Protocol: 'Local'
      },
      {
        DestinationPrefix: '203.0.113.10/32',
        NextHop: '0.0.0.0',
        InterfaceAlias: 'wintun0',
        RouteMetric: 0,
        InterfaceMetric: 5,
        AddressFamily: 'IPv4',
        Protocol: 'NetMgmt'
      },
      {
        DestinationPrefix: '2001:db8::99/128',
        NextHop: '::',
        InterfaceAlias: 'wintun0',
        RouteMetric: 0,
        InterfaceMetric: 5,
        AddressFamily: 'IPv6',
        Protocol: 'Static'
      }
    ])
    const rows = parseWindowsNetRoutesJson(json, undefined, new Set(['192.168.1.50']))
    assert.equal(rows.length, 3)
    const classified = classifyRoutes(rows)
    assert.equal(classified.state, 'split-tunnel')
    assert.ok(classified.tunnelInterfaces.includes('wintun0'))

    // Non-global multicast/broadcast/loopback routes must not trigger split-tunnel on tunnel adapters.
    const nonGlobalOnly = classifyRoutes([
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 25, family: 4 },
      { destination: '230.0.0.0/8', maskOrPrefix: '/8', gateway: '0.0.0.0', interfaceHint: 'tun0', metric: 0, family: 4 },
      { destination: 'ff3e::/32', maskOrPrefix: '/32', gateway: '::', interfaceHint: 'tun0', metric: 0, family: 6 },
      { destination: '255.255.255.255/32', maskOrPrefix: '/32', gateway: '0.0.0.0', interfaceHint: 'tun0', metric: 0, family: 4 },
      { destination: '::ffff:127.0.0.1/128', maskOrPrefix: '/128', gateway: '::', interfaceHint: 'tun0', metric: 0, family: 6 }
    ])
    assert.equal(nonGlobalOnly.state, 'no-vpn-route')
  })

  it('S2-D: parses macOS scutil --proxy honoring enabled flags with deterministic priority', () => {
    const disabledSocksHttpOn = [
      '<dictionary> {',
      '  HTTPEnable : 1',
      '  HTTPPort : 8080',
      '  HTTPProxy : 127.0.0.1',
      '  HTTPSEnable : 0',
      '  HTTPSPort : 8443',
      '  HTTPSProxy : 10.0.0.9',
      '  SOCKSEnable : 0',
      '  SOCKSPort : 1080',
      '  SOCKSProxy : 192.0.2.5',
      '}'
    ].join('\n')
    assert.deepEqual(parseMacScutilProxy(disabledSocksHttpOn), {
      enabled: true,
      server: '127.0.0.1:8080',
      source: 'macos-scutil'
    })

    const multiEnabled = [
      'HTTPEnable : 1',
      'HTTPProxy : 127.0.0.1',
      'HTTPPort : 8080',
      'HTTPSEnable : 1',
      'HTTPSProxy : 127.0.0.1',
      'HTTPSPort : 8443',
      'SOCKSEnable : 1',
      'SOCKSProxy : 127.0.0.1',
      'SOCKSPort : 1080'
    ].join('\n')
    assert.deepEqual(parseMacScutilProxy(multiEnabled), {
      enabled: true,
      server: '127.0.0.1:1080',
      source: 'macos-scutil'
    })

    assert.deepEqual(parseMacScutilProxy('SOCKSEnable : 0\nSOCKSProxy : 127.0.0.1\nSOCKSPort : 1080'), {
      enabled: false,
      source: 'none'
    })

    // IPv6 proxy host with port must be bracketed unambiguously
    assert.deepEqual(
      parseMacScutilProxy('SOCKSEnable : 1\nSOCKSProxy : ::1\nSOCKSPort : 1080'),
      { enabled: true, server: '[::1]:1080', source: 'macos-scutil' }
    )
  })

  it('S2-E & S2-F: handles single-sided /1 routes, dual-stack disagreement, and incomplete families', () => {
    const singleTunnelHalfV4 = classifyRoutes([
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 25, family: 4 },
      { destination: '0.0.0.0/1', maskOrPrefix: '/1', gateway: '10.8.0.1', interfaceHint: 'tun0', metric: 0, family: 4 }
    ])
    assert.equal(singleTunnelHalfV4.state, 'split-tunnel')
    assert.ok(singleTunnelHalfV4.tunnelInterfaces.includes('tun0'))

    const singleTunnelHalfV6 = classifyRoutes([
      { destination: '::/0', maskOrPrefix: '/0', gateway: 'fe80::1', interfaceHint: 'en0', metric: 10, family: 6 },
      { destination: '::/1', maskOrPrefix: '/1', gateway: 'fd00::1', interfaceHint: 'utun4', metric: 0, family: 6 }
    ])
    assert.equal(singleTunnelHalfV6.state, 'split-tunnel')

    const singlePhysicalHalf = classifyRoutes([
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 25, family: 4 },
      { destination: '128.0.0.0/1', maskOrPrefix: '/1', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 0, family: 4 }
    ])
    assert.equal(singlePhysicalHalf.state, 'unknown')

    const dualStackDisagreement = classifyRoutes([
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 10, family: 4 },
      { destination: '::/0', maskOrPrefix: '/0', gateway: 'fd00::1', interfaceHint: 'wg0', metric: 10, family: 6 }
    ])
    assert.equal(dualStackDisagreement.state, 'full-tunnel')
    assert.equal(dualStackDisagreement.defaultInterface, 'wg0')

    const equalMetricTie = classifyRoutes([
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 10, family: 4 },
      { destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '10.8.0.1', interfaceHint: 'tun0', metric: 10, family: 4 }
    ])
    assert.equal(equalMetricTie.state, 'full-tunnel')

    const incomplete = classifyRoutes(
      [{ destination: '0.0.0.0/0', maskOrPrefix: '/0', gateway: '192.168.1.1', interfaceHint: 'Wi-Fi', metric: 25, family: 4 }],
      new Set(),
      { incompleteFamilies: true }
    )
    assert.equal(incomplete.state, 'unknown')
  })

  it('S2-B & S2-C: inspects all A/AAAA records, normalizes mapped IPv6, and uses -inet6 on macOS', async () => {
    assert.deepEqual(buildMacRouteGetArgs('2001:db8::1'), ['-n', 'get', '-inet6', '2001:db8::1'])
    assert.deepEqual(buildMacRouteGetArgs('1.1.1.1'), ['-n', 'get', '1.1.1.1'])
    assert.deepEqual(buildLinuxRouteGetArgs('2001:db8::1'), ['-6', 'route', 'get', '2001:db8::1'])
    assert.deepEqual(buildLinuxRouteGetArgs('1.1.1.1'), ['-4', 'route', 'get', '1.1.1.1'])

    const macArgsSeen: string[][] = []
    // IPv4 direct, IPv6 tunnel -> must return true (cannot bypass via direct!)
    const v4DirectV6Tunnel = await isDestinationViaTunnel('https://dual.example/f', ['utun3'], undefined, {
      platform: 'darwin',
      lookupAll: async () => [
        { address: '203.0.113.10', family: 4 },
        { address: '2001:db8::10', family: 6 }
      ],
      execRouteGet: async (_cmd, args) => {
        macArgsSeen.push(args)
        return args.includes('-inet6') ? '  interface: utun3\n' : '  interface: en0\n'
      }
    })
    assert.equal(v4DirectV6Tunnel, true)
    assert.deepEqual(macArgsSeen, [
      ['-n', 'get', '203.0.113.10'],
      ['-n', 'get', '-inet6', '2001:db8::10']
    ])

    // IPv4 tunnel, IPv6 direct -> must return true
    const v4TunnelV6Direct = await isDestinationViaTunnel('https://dual.example/f', ['tun0'], undefined, {
      platform: 'linux',
      lookupAll: async () => [
        { address: '203.0.113.10', family: 4 },
        { address: '2001:db8::10', family: 6 }
      ],
      execRouteGet: async (_cmd, args) =>
        args.includes('-4') ? '203.0.113.10 dev tun0 src 10.8.0.2' : '2001:db8::10 dev eth0 src 2001:db8::2'
    })
    assert.equal(v4TunnelV6Direct, true)

    // Multiple A records: one direct, one tunnel -> true
    const multiA = await isDestinationViaTunnel('multi.example', ['tun0'], new Set([9]), {
      platform: 'win32',
      lookupAll: async () => [{ address: '198.51.100.1' }, { address: '203.0.113.5' }],
      winBestInterface: async (ip) => (ip === '203.0.113.5' ? 9 : 3)
    })
    assert.equal(multiA, true)

    // DNS failure -> fail closed (true)
    const dnsFail = await isDestinationViaTunnel('fail.example', ['tun0'], new Set([9]), {
      platform: 'win32',
      lookupAll: async () => {
        throw new Error('ENOTFOUND')
      }
    })
    assert.equal(dnsFail, true)

    // Windows pure IPv6 literal -> fail closed (true); bracketed mapped IPv4 checked as IPv4
    const winV6 = await isDestinationViaTunnel('https://[2001:db8::1]/file', ['tun0'], new Set([9]), {
      platform: 'win32',
      winBestInterface: async () => 3
    })
    assert.equal(winV6, true)

    const seenWinIps: string[] = []
    const winMapped = await isDestinationViaTunnel('https://[::ffff:198.51.100.7]/file', ['tun0'], new Set([9]), {
      platform: 'win32',
      winBestInterface: async (ip) => {
        seenWinIps.push(ip)
        return 3
      }
    })
    assert.equal(winMapped, false)
    assert.deepEqual(seenWinIps, ['198.51.100.7'])

    // Raw IPv6 literal (e.g. fd00::1) must NOT be misparsed as a URL scheme
    const rawV6Args: string[][] = []
    const rawV6 = await isDestinationViaTunnel('fd00::1', ['tun0'], undefined, {
      platform: 'linux',
      execRouteGet: async (_cmd, args) => {
        rawV6Args.push(args)
        return 'fd00::1 dev tun0 src fd00::2'
      }
    })
    assert.equal(rawV6, true)
    assert.deepEqual(rawV6Args, [['-6', 'route', 'get', 'fd00::1']])

    // Malformed bracketed host -> fail closed (true)
    const badBracket = await isDestinationViaTunnel('https://[::1/file', ['tun0'], new Set([9]), {
      platform: 'win32'
    })
    assert.equal(badBracket, true)
  })

  it('S2-G: invalidates cache on tunnelIfIndexes, description, targetUrl, and TTL expiry', async () => {
    resetVpnStatusCache()
    assert.notEqual(
      buildVpnCacheSig(new Set(['tun0']), undefined, new Set([5])),
      buildVpnCacheSig(new Set(['tun0']), undefined, new Set([6]))
    )

    let nowMs = 1_000_000
    let inspectCount = 0
    const seenTargets: string[] = []
    const deps = {
      now: () => nowMs,
      detectSystemProxy: async () => ({ enabled: false, source: 'none' as const }),
      inspectRoutes: async () => {
        inspectCount++
        return { state: 'split-tunnel' as const, defaultInterface: 'Wi-Fi', tunnelInterfaces: ['tun0'] }
      },
      destinationViaTunnel: async (url: string, _ifaces: readonly string[], idxs?: ReadonlySet<number>) => {
        seenTargets.push(`${url}:${idxs ? [...idxs].join(',') : ''}`)
        return url.includes('vpn-only')
      }
    }

    const r1 = await detectVpnStatus(
      'respect-vpn',
      { targetUrl: 'https://public.example', tunnelIfIndexes: new Set([5]) },
      deps
    )
    assert.equal(r1.blocksDirectBypass, false)
    assert.equal(inspectCount, 1)

    // Same sig within TTL reuses route table cache, but recomputes targetUrl!
    const r2 = await detectVpnStatus(
      'respect-vpn',
      { targetUrl: 'https://vpn-only.example', tunnelIfIndexes: new Set([5]) },
      deps
    )
    assert.equal(r2.blocksDirectBypass, true)
    assert.equal(inspectCount, 1)

    // Changed tunnelIfIndexes invalidates cache!
    const r3 = await detectVpnStatus(
      'respect-vpn',
      { targetUrl: 'https://public.example', tunnelIfIndexes: new Set([9]) },
      deps
    )
    assert.equal(r3.blocksDirectBypass, false)
    assert.equal(inspectCount, 2)

    // TTL expiry invalidates cache!
    nowMs += 10_001
    await detectVpnStatus(
      'respect-vpn',
      { targetUrl: 'https://public.example', tunnelIfIndexes: new Set([9]) },
      deps
    )
    assert.equal(inspectCount, 3)
    assert.deepEqual(seenTargets, [
      'https://public.example:5',
      'https://vpn-only.example:5',
      'https://public.example:9',
      'https://public.example:9'
    ])
    resetVpnStatusCache()
  })

  it('Astra S2: snapshots cache hit across reset, prevents stale refresh overwrite, and clones systemProxy', async () => {
    resetVpnStatusCache()
    let releaseDest!: (v: boolean) => void
    const baseDeps = {
      now: () => 2_000_000,
      detectSystemProxy: async () => ({ enabled: true, server: '127.0.0.1:7890', source: 'env' as const }),
      inspectRoutes: async () => ({
        state: 'split-tunnel' as const,
        defaultInterface: 'Wi-Fi',
        tunnelInterfaces: ['tun0']
      })
    }

    // Seed cache & verify systemProxy mutation isolation
    const first = await detectVpnStatus('respect-vpn', {}, baseDeps)
    first.systemProxy.server = 'MUTATED'
    const second = await detectVpnStatus('respect-vpn', {}, baseDeps)
    assert.equal(second.systemProxy.server, '127.0.0.1:7890')

    // Reset during pending cache-hit checkDest must NOT throw TypeError
    const inFlightHit = detectVpnStatus(
      'respect-vpn',
      { targetUrl: 'https://slow.example' },
      {
        ...baseDeps,
        destinationViaTunnel: () =>
          new Promise<boolean>((resolve) => {
            releaseDest = resolve
          })
      }
    )
    await new Promise((r) => setImmediate(r))
    resetVpnStatusCache()
    releaseDest(true)
    const hitResult = await inFlightHit
    assert.equal(hitResult.blocksDirectBypass, true)
    assert.deepEqual(hitResult.tunnelInterfaces, ['tun0'])

    // Out-of-order refreshes: B finishes before A; third non-force call must retain B, not stale A
    resetVpnStatusCache()
    let resolveA!: () => void
    let resolveB!: () => void
    let callIdx = 0
    const raceDeps = {
      now: () => 2_000_000,
      detectSystemProxy: async () => ({ enabled: false, source: 'none' as const }),
      inspectRoutes: async () => {
        const idx = ++callIdx
        if (idx === 1) {
          await new Promise<void>((r) => {
            resolveA = r
          })
          return { state: 'unknown' as const, tunnelInterfaces: [] }
        }
        await new Promise<void>((r) => {
          resolveB = r
        })
        return { state: 'no-vpn-route' as const, defaultInterface: 'eth0', tunnelInterfaces: [] }
      }
    }
    const pA = detectVpnStatus('respect-vpn', { force: true }, raceDeps)
    await new Promise((r) => setImmediate(r))
    const pB = detectVpnStatus('respect-vpn', { force: true }, raceDeps)
    await new Promise((r) => setImmediate(r))
    resolveB()
    await pB
    resolveA()
    await pA
    const third = await detectVpnStatus('respect-vpn', {}, raceDeps)
    assert.equal(third.state, 'no-vpn-route')
    assert.equal(callIdx, 2)
    resetVpnStatusCache()
  })

  it('parseWindowsRegProxy matches exact REG_DWORD 0x1 / 0x00000001 and rejects 0x10', () => {
    assert.deepEqual(
      parseWindowsRegProxy('    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n'),
      { enabled: true, server: '127.0.0.1:7890', source: 'windows-registry' }
    )
    assert.deepEqual(
      parseWindowsRegProxy('    ProxyEnable    REG_DWORD    0x00000001\r\n    ProxyServer    REG_SZ    127.0.0.1:1080\r\n'),
      { enabled: true, server: '127.0.0.1:1080', source: 'windows-registry' }
    )
    assert.deepEqual(
      parseWindowsRegProxy('    ProxyEnable    REG_DWORD    0x10\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n'),
      { enabled: false, source: 'none' }
    )
    assert.deepEqual(
      parseWindowsRegProxy('    ProxyEnable    REG_DWORD    0x0\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n'),
      { enabled: false, source: 'none' }
    )
    assert.deepEqual(
      parseWindowsRegProxy('    ProxyEnable    REG_DWORD    0x11\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n'),
      { enabled: false, source: 'none' }
    )
    assert.deepEqual(
      parseWindowsRegProxy('    ProxyEnable    REG_DWORD    0x1-foo\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n'),
      { enabled: false, source: 'none' }
    )
    assert.deepEqual(
      parseWindowsRegProxy('    AutoProxyEnable    REG_DWORD    0x1\r\n    FakeProxyServer    REG_SZ    evil:8080\r\n'),
      { enabled: false, source: 'none' }
    )
    assert.deepEqual(
      parseWindowsRegProxy('    ProxyEnable    REG_DWORD    0x1\r\n    FakeProxyServer    REG_SZ    evil:8080\r\n    ProxyServer    REG_SZ    127.0.0.1:8888\r\n'),
      { enabled: true, server: '127.0.0.1:8888', source: 'windows-registry' }
    )
  })

  it('invalidates cached VPN status when the system clock jumps backward', async () => {
    resetVpnStatusCache()
    let now = 100_000
    let state: 'no-vpn-route' | 'full-tunnel' = 'no-vpn-route'
    let calls = 0
    const deps = {
      now: () => now,
      detectSystemProxy: async () => ({ enabled: false, source: 'none' as const }),
      inspectRoutes: async () => {
        calls++
        return { state, defaultInterface: state === 'full-tunnel' ? 'tun0' : 'eth0', tunnelInterfaces: state === 'full-tunnel' ? ['tun0'] : [] }
      }
    }
    const first = await detectVpnStatus('respect-vpn', {}, deps)
    assert.equal(first.state, 'no-vpn-route')
    assert.equal(calls, 1)

    // Backward clock jump must invalidate cache rather than serving stale no-vpn-route.
    now = 50_000
    state = 'full-tunnel'
    const afterJump = await detectVpnStatus('respect-vpn', {}, deps)
    assert.equal(afterJump.state, 'full-tunnel')
    assert.equal(afterJump.blocksDirectBypass, true)
    assert.equal(calls, 2)
    resetVpnStatusCache()
  })
})
