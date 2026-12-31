import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  filterImportableSettings,
  formatRedactedProxyUrl,
  resolveLaneTestDraft,
  sanitizeSettingsForExport
} from '@shared/settingsIo'
import type { DownloadTask, NetworkLane, Settings, VpnStatus } from '@shared/types'
import { HttpEngine, type EngineHost } from '../src/main/engines/http'
import { testNetworkLanes } from '../src/main/network'
import { LaneQuotaLedger } from '../src/main/laneQuota'
import { DownloadManager } from '../src/main/manager'
import { Store } from '../src/main/store'
import { UsageStore } from '../src/main/usage'
import { GlobalThrottle } from '../src/main/util'

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function makeSettings(dir: string, overrides?: Partial<Settings>): Settings {
  return {
    downloadDir: dir,
    maxConcurrent: 3,
    connections: 4,
    globalSpeedLimit: 0,
    language: 'en',
    theme: 'dark',
    clipboardWatch: false,
    notifyOnComplete: false,
    ytDlpPath: '',
    ytdlpAutoCheck: false,
    ffmpegPath: '',
    torrentPort: 0,
    seedAfterComplete: false,
    torrentUploadLimit: 0,
    torrentSeedRatio: 0,
    torrentRssFeeds: [],
    nyaaWatchlist: [],
    podcastSubscriptions: [],
    proxy: '',
    userAgent: 'Pulse-Test/1.0',
    autoResume: false,
    autoRetry: false,
    launchAtStartup: false,
    startMinimized: false,
    cookiesBrowser: '',
    cookiesFile: '',
    githubToken: '',
    browserIntegration: false,
    browserAutoStart: false,
    browserAutoStartMaxMb: 100,
    browserAutoStartExts: ['pdf', 'doc', 'docx', 'zip', 'rar'],
    multiNetwork: true,
    networkAdapters: [],
    networkLanes: [],
    vpnMultiNetworkPolicy: 'respect-vpn',
    networkBindingMode: 'source-ip',
    autoConcurrency: true,
    phoneCooling: false,
    phoneCoolMbps: 20,
    showIspNames: false,
    laneUsage: {},
    queues: [{ id: 'default', name: '', enabled: true, schedule: 'always', days: [], start: '00:00', end: '23:59', maxConcurrent: 0, order: 0 }],
    defaultQueueId: 'default',
    focusMode: false,
    shutdownWhenDone: false,
    autoOrganize: false,
    postDownloadDir: '',
    organizeRules: [],
    monthlyDownloadLimit: 0,
    monthlyDownloadUsed: 0,
    monthlyDownloadMonth: '2026-12',
    supportPromptSeen: true,
    mcpEnabled: false,
    mcpPort: 47831,
    mcpToken: '',
    mcpAllowDeleteFiles: false,
    ...overrides
  }
}

function makeTask(url: string, dir: string, fileName: string): DownloadTask {
  return {
    id: `task-${Math.random().toString(36).slice(2, 8)}`,
    kind: 'http',
    url,
    name: fileName,
    fileName,
    dir,
    status: 'queued',
    size: 0,
    downloaded: 0,
    speed: 0,
    eta: 0,
    connections: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    order: 0,
    queueId: 'default'
  }
}

const NO_VPN: VpnStatus = {
  state: 'no-vpn-route',
  tunnelInterfaces: [],
  systemProxy: { enabled: false, source: 'none' },
  blocksDirectBypass: false,
  checkedAt: Date.now()
}

function makeHost(
  settings: Settings,
  lanes: NetworkLane[],
  laneQuota?: LaneQuotaLedger,
  extras?: Partial<Pick<EngineHost, 'checkDirectRoute' | 'probeInternet'>>
): { host: EngineHost; errors: string[] } {
  const errors: string[] = []
  const host: EngineHost = {
    settings: () => settings,
    patch: (task, patch) => {
      Object.assign(task, patch)
    },
    toast: (level, msg) => {
      if (level === 'error') errors.push(msg)
    },
    throttle: new GlobalThrottle(),
    laneQuota,
    resolveLanes: async () => ({ lanes, vpnStatus: NO_VPN }),
    ...extras
  }
  return { host, errors }
}

describe('HttpEngine local regression tests', () => {
  it('downloads resumable file across loopback lane with byte-exact SHA-256 and quota accounting', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-resumable-'))
    const payload = randomBytes(256 * 1024)
    const server = createServer((req, res) => {
      const range = req.headers.range
      if (range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range)
        if (m) {
          const start = Number(m[1])
          const end = m[2] ? Math.min(payload.length - 1, Number(m[2])) : payload.length - 1
          const slice = payload.subarray(start, end + 1)
          res.writeHead(206, {
            'Content-Type': 'application/octet-stream',
            'Content-Range': `bytes ${start}-${end}/${payload.length}`,
            'Content-Length': String(slice.length),
            ETag: '"v1-test"'
          })
          res.end(slice)
          return
        }
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(payload.length),
        ETag: '"v1-test"'
      })
      res.end(payload)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')

    try {
      const ledger = new LaneQuotaLedger()
      const lane: NetworkLane = {
        id: 'loop1',
        kind: 'direct',
        transport: 'physical',
        label: 'Loop 1',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      }
      const { host } = makeHost(makeSettings(dir), [lane], ledger)
      const engine = new HttpEngine(host)
      const task = makeTask(`http://127.0.0.1:${addr.port}/payload.bin`, dir, 'payload.bin')
      const ac = new AbortController()
      await engine.start(
        {
          task,
          signal: ac.signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(task.status, 'completed')
      const disk = await readFile(task.filePath!)
      assert.equal(sha256(disk), sha256(payload))
      assert.equal(ledger.snapshot().loop1?.total, payload.length)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('falls back to single-chunk cleanly when server returns 206 for small probe but 200 for full chunk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-200fallback-'))
    const payload = randomBytes(128 * 1024)
    const server = createServer((req, res) => {
      if (req.headers.range === 'bytes=0-4095') {
        const slice = payload.subarray(0, 4096)
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes 0-4095/${payload.length}`,
          'Content-Length': String(slice.length)
        })
        res.end(slice)
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(payload.length)
      })
      res.end(payload)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')

    try {
      const lane: NetworkLane = {
        id: 'loop1',
        kind: 'direct',
        transport: 'physical',
        label: 'Loop 1',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      }
      const { host } = makeHost(makeSettings(dir), [lane])
      const engine = new HttpEngine(host)
      const task = makeTask(`http://127.0.0.1:${addr.port}/quirky.bin`, dir, 'quirky.bin')
      await engine.start(
        {
          task,
          signal: new AbortController().signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(task.status, 'completed')
      assert.equal(sha256(await readFile(task.filePath!)), sha256(payload))
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('streams unknown-size response and strips Authorization on cross-origin redirect', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-unknown-'))
    const payload = randomBytes(64 * 1024)
    let seenAuthOnTarget: string | undefined
    const target = createServer((req, res) => {
      seenAuthOnTarget = req.headers.authorization as string | undefined
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      res.end(payload)
    })
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
    const tAddr = target.address()
    assert.ok(tAddr && typeof tAddr === 'object')

    const redirector = createServer((_req, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${tAddr.port}/final.bin` })
      res.end()
    })
    await new Promise<void>((resolve) => redirector.listen(0, '127.0.0.1', resolve))
    const rAddr = redirector.address()
    assert.ok(rAddr && typeof rAddr === 'object')

    try {
      const ledger = new LaneQuotaLedger()
      const lane: NetworkLane = {
        id: 'loop1',
        kind: 'direct',
        transport: 'physical',
        label: 'Loop 1',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      }
      const { host } = makeHost(makeSettings(dir), [lane], ledger)
      const engine = new HttpEngine(host)
      const task = makeTask(`http://127.0.0.1:${rAddr.port}/redir.bin`, dir, 'redir.bin')
      task.headers = { Authorization: 'Bearer secret-token' }
      await engine.start(
        {
          task,
          signal: new AbortController().signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(task.status, 'completed')
      assert.equal(seenAuthOnTarget, undefined)
      assert.equal(sha256(await readFile(task.filePath!)), sha256(payload))
      assert.equal(ledger.snapshot().loop1?.total, payload.length)
    } finally {
      await new Promise<void>((resolve) => redirector.close(() => resolve()))
      await new Promise<void>((resolve) => target.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('isolates a 404/mismatched mirror lane without aborting a healthy lane', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-mirror-'))
    const payload = randomBytes(128 * 1024)
    let hitCount = 0
    const server = createServer((req, res) => {
      if (req.url === '/bad') {
        res.writeHead(404)
        res.end('not found')
        return
      }
      hitCount++
      const range = req.headers.range
      if (range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range)
        if (m) {
          const start = Number(m[1])
          const end = m[2] ? Math.min(payload.length - 1, Number(m[2])) : payload.length - 1
          const slice = payload.subarray(start, end + 1)
          res.writeHead(206, {
            'Content-Type': 'application/octet-stream',
            'Content-Range': `bytes ${start}-${end}/${payload.length}`,
            'Content-Length': String(slice.length),
            ETag: '"mirror-v1"'
          })
          res.end(slice)
          return
        }
      }
      res.writeHead(200, { 'Content-Length': String(payload.length), ETag: '"mirror-v1"' })
      res.end(payload)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')

    try {
      const lanes: NetworkLane[] = [
        {
          id: 'good',
          kind: 'direct',
          transport: 'physical',
          label: 'Good',
          enabled: true,
          localAddress: '127.0.0.1',
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        },
        {
          id: 'bad-proxy',
          kind: 'proxy',
          transport: 'unknown',
          label: 'Bad Proxy',
          enabled: true,
          proxyUrl: 'http://127.0.0.1:1',
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        }
      ]
      const { host } = makeHost(makeSettings(dir), lanes)
      const engine = new HttpEngine(host)
      const task = makeTask(`http://127.0.0.1:${addr.port}/good.bin`, dir, 'good.bin')
      await engine.start(
        {
          task,
          signal: new AbortController().signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(task.status, 'completed')
      assert.ok(hitCount >= 1)
      assert.equal(sha256(await readFile(task.filePath!)), sha256(payload))
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses silently falling back to OS default route when multiNetwork is on and all lanes are disabled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-nolanes-'))
    try {
      const { host } = makeHost(makeSettings(dir, { multiNetwork: true }), [])
      const engine = new HttpEngine(host)
      const task = makeTask('http://127.0.0.1:1/never.bin', dir, 'never.bin')
      await engine.start(
        {
          task,
          signal: new AbortController().signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(task.status, 'error')
      assert.match(task.error || '', /All network lanes are disabled/i)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S5-A: quota exhaustion never permanently bans a lane', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-quotaban-'))
    const payload = randomBytes(128 * 1024)
    const server = createServer((req, res) => {
      const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''))
      if (m) {
        const start = Number(m[1])
        const end = m[2] ? Math.min(payload.length - 1, Number(m[2])) : payload.length - 1
        const slice = payload.subarray(start, end + 1)
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes ${start}-${end}/${payload.length}`,
          'Content-Length': String(slice.length),
          ETag: '"q1"'
        })
        res.end(slice)
        return
      }
      res.writeHead(200, { 'Content-Length': String(payload.length), ETag: '"q1"' })
      res.end(payload)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')

    try {
      const ledger = new LaneQuotaLedger()
      const cappedLane: NetworkLane = {
        id: 'capped',
        kind: 'direct',
        transport: 'cellular',
        label: 'Capped',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: true,
        maxSpeedBps: 0,
        maxBytesPerTask: 0,
        quotaLimitBytes: 32 * 1024,
        quotaPeriod: 'monthly',
        quotaResetDay: 1
      }
      const unlimitedLane: NetworkLane = {
        id: 'wifi',
        kind: 'direct',
        transport: 'physical',
        label: 'Wi-Fi',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      }
      const { host } = makeHost(makeSettings(dir), [cappedLane, unlimitedLane], ledger)
      const engine = new HttpEngine(host)
      const task = makeTask(`http://127.0.0.1:${addr.port}/q.bin`, dir, 'q.bin')
      await engine.start(
        {
          task,
          signal: new AbortController().signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(task.status, 'completed')
      assert.equal(sha256(await readFile(task.filePath!)), sha256(payload))
      const cappedTelemetry = task.lanes?.find((l) => l.laneId === 'capped')
      assert.ok(cappedTelemetry)
      assert.notEqual(cappedTelemetry.taskStatus, 'banned-for-task')
      assert.equal(ledger.used('capped', 'monthly') <= 32 * 1024, true)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S5-B: unlimited-lane non-resumable retry counts attempt-1 wire bytes accurately', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-nonres-retry-'))
    const payload = randomBytes(32 * 1024)
    const firstAttemptBytes = 16 * 1024
    let reqCount = 0
    const server = createServer((req, res) => {
      reqCount++
      // Return 200 without Range support on probe AND download.
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(payload.length)
      })
      if (req.headers.range === 'bytes=0-4095') {
        res.end(payload)
        return
      }
      if (reqCount === 2) {
        res.write(payload.subarray(0, firstAttemptBytes))
        // Terminate socket prematurely after 16 KiB on attempt 1.
        setTimeout(() => res.destroy(), 20)
        return
      }
      res.end(payload)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')

    try {
      const ledger = new LaneQuotaLedger()
      const lane: NetworkLane = {
        id: 'unlimited',
        kind: 'direct',
        transport: 'physical',
        label: 'Unlimited',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      }
      const { host } = makeHost(makeSettings(dir), [lane], ledger)
      const engine = new HttpEngine(host)
      const task = makeTask(`http://127.0.0.1:${addr.port}/nr.bin`, dir, 'nr.bin')
      await engine.start(
        {
          task,
          signal: new AbortController().signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(task.status, 'completed')
      assert.equal(sha256(await readFile(task.filePath!)), sha256(payload))
      assert.equal(ledger.snapshot().unlimited?.total, firstAttemptBytes + payload.length)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S5-D: blocks public-to-VPN-only redirect BEFORE dispatching second hop on direct lane', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-redir-vpn-'))
    let vpnTargetHits = 0
    const vpnTarget = createServer((_req, res) => {
      vpnTargetHits++
      res.writeHead(200, { 'Content-Length': '10' })
      res.end('secretdata')
    })
    await new Promise<void>((resolve) => vpnTarget.listen(0, '127.0.0.1', resolve))
    const tAddr = vpnTarget.address()
    assert.ok(tAddr && typeof tAddr === 'object')

    const publicRedirect = createServer((_req, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${tAddr.port}/vpn-only.bin` })
      res.end()
    })
    await new Promise<void>((resolve) => publicRedirect.listen(0, '127.0.0.1', resolve))
    const rAddr = publicRedirect.address()
    assert.ok(rAddr && typeof rAddr === 'object')

    try {
      const lane: NetworkLane = {
        id: 'wifi',
        kind: 'direct',
        transport: 'physical',
        label: 'Wi-Fi',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0
      }
      const { host } = makeHost(
        makeSettings(dir, { vpnMultiNetworkPolicy: 'respect-vpn' }),
        [lane],
        undefined,
        {
          checkDirectRoute: async (targetUrl) => !targetUrl.includes('/vpn-only.bin')
        }
      )
      const engine = new HttpEngine(host)
      const task = makeTask(`http://127.0.0.1:${rAddr.port}/pub.bin`, dir, 'pub.bin')
      await engine.start(
        {
          task,
          signal: new AbortController().signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(vpnTargetHits, 0, 'Direct lane must never contact redirected VPN-only host')
      assert.equal(task.status, 'error')
      assert.match(task.error || '', /VPN routing policy/i)
    } finally {
      await new Promise<void>((resolve) => publicRedirect.close(() => resolve()))
      await new Promise<void>((resolve) => vpnTarget.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S5-F: rejects conflicting weak-ETag mirror even when head/mid/tail match and interior prefix differs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-mirror-ver-'))
    const payloadA = randomBytes(128 * 1024)
    const payloadB = Buffer.from(payloadA)
    // Flip a byte inside an unsampled interior region (offset 12 KiB, outside 0..4K, mid 4K, tail 4K).
    payloadB[12 * 1024] ^= 0xff

    const serveBuffer = (buf: Buffer, etag: string) =>
      createServer((req, res) => {
        const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''))
        if (m) {
          const start = Number(m[1])
          const end = m[2] ? Math.min(buf.length - 1, Number(m[2])) : buf.length - 1
          const slice = buf.subarray(start, end + 1)
          res.writeHead(206, {
            'Content-Type': 'application/octet-stream',
            'Content-Range': `bytes ${start}-${end}/${buf.length}`,
            'Content-Length': String(slice.length),
            ETag: etag
          })
          res.end(slice)
          return
        }
        res.writeHead(200, { 'Content-Length': String(buf.length), ETag: etag })
        res.end(buf)
      })

    const mirrorA = serveBuffer(payloadA, 'W/"v1"')
    const mirrorB = serveBuffer(payloadB, 'W/"v2"')
    await new Promise<void>((resolve) => mirrorA.listen(0, '127.0.0.1', resolve))
    await new Promise<void>((resolve) => mirrorB.listen(0, '127.0.0.1', resolve))
    const aAddr = mirrorA.address()
    const bAddr = mirrorB.address()
    assert.ok(aAddr && typeof aAddr === 'object' && bAddr && typeof bAddr === 'object')

    const proxyB = createServer((req, res) => {
      void fetch(`http://127.0.0.1:${bAddr.port}/file.bin`, {
        headers: req.headers.range ? { Range: String(req.headers.range) } : undefined
      }).then(async (r) => {
        const body = Buffer.from(await r.arrayBuffer())
        res.writeHead(r.status, {
          'Content-Type': 'application/octet-stream',
          ...(r.headers.get('content-range') ? { 'Content-Range': r.headers.get('content-range')! } : {}),
          'Content-Length': String(body.length),
          ...(r.headers.get('etag') ? { ETag: r.headers.get('etag')! } : {})
        })
        res.end(body)
      })
    })
    await new Promise<void>((resolve) => proxyB.listen(0, '127.0.0.1', resolve))
    const pAddr = proxyB.address()
    assert.ok(pAddr && typeof pAddr === 'object')

    try {
      const lanes: NetworkLane[] = [
        {
          id: 'mirrorA',
          kind: 'direct',
          transport: 'physical',
          label: 'Mirror A',
          enabled: true,
          localAddress: '127.0.0.1',
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        },
        {
          id: 'mirrorB',
          kind: 'proxy',
          transport: 'unknown',
          label: 'Mirror B',
          enabled: true,
          proxyUrl: `http://127.0.0.1:${pAddr.port}`,
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        }
      ]
      const { host } = makeHost(makeSettings(dir), lanes)
      const engine = new HttpEngine(host)
      const task = makeTask(`http://127.0.0.1:${aAddr.port}/file.bin`, dir, 'file.bin')
      await engine.start(
        {
          task,
          signal: new AbortController().signal,
          patch: (p) => Object.assign(task, p),
          toast: () => undefined
        },
        false
      )
      assert.equal(task.status, 'completed')
      assert.equal(sha256(await readFile(task.filePath!)), sha256(payloadA))
      assert.equal(task.lanes?.find((l) => l.laneId === 'mirrorB')?.taskStatus, 'banned-for-task')
    } finally {
      proxyB.closeAllConnections?.()
      await new Promise<void>((resolve) => proxyB.close(() => resolve()))
      await new Promise<void>((resolve) => mirrorA.close(() => resolve()))
      await new Promise<void>((resolve) => mirrorB.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S5-C & S5-E: shutdown awaits HTTP finalizers before dispose, and recordTaskUsage handles RANGE_CHANGED + quotaTargetId', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-mgr-shutdown-'))
    let finalizerDone = false
    let disposedBeforeFinalizer = false

    const store = new Store()
    ;(store as unknown as { file: string }).file = join(dir, 'pulse-state.json')
    const usage = new UsageStore(dir)
    const origDispose = store.dispose.bind(store)
    store.dispose = async () => {
      if (!finalizerDone) disposedBeforeFinalizer = true
      await origDispose()
    }
    const mgr = new DownloadManager({ store, usage, emit: () => undefined })
    mgr.updateSettings({
      downloadDir: dir,
      multiNetwork: false,
      networkLanes: [
        {
          id: 'wifi',
          kind: 'direct',
          transport: 'physical',
          label: 'Home Wi-Fi',
          enabled: true,
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0,
          quotaOffPeakEnabled: true,
          quotaOffPeakStart: '00:00',
          quotaOffPeakEnd: '23:59'
        }
      ]
    })

    // S5-C: Stub http.start to hold until abort + delayed finalizer settles.
    mgr.http.start = async (handle) => {
      await new Promise<void>((resolve) => {
        handle.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      await new Promise((r) => setTimeout(r, 80))
      finalizerDone = true
    }

    try {
      const task = await mgr.addDownload({ url: 'http://127.0.0.1:1/slow.bin', dir, fileName: 'slow.bin' })
      await new Promise((r) => setTimeout(r, 20))
      await mgr.shutdown()
      assert.equal(finalizerDone, true)
      assert.equal(disposedBeforeFinalizer, false)

      // S5-E: Exercise RANGE_CHANGED reset + quotaTargetId off-peak resolution on recordTaskUsage.
      const internal = mgr as unknown as {
        lastDownloaded: Map<string, number>
        recordTaskUsage: (t: DownloadTask, now: number) => void
      }
      task.downloaded = 1000
      task.lanes = [
        {
          laneId: 'default',
          quotaTargetId: 'wifi',
          label: 'Default',
          kind: 'direct',
          transport: 'physical',
          health: 'healthy',
          taskStatus: 'active',
          speedBps: 0,
          bytesDownloaded: 1000,
          sharePercent: 100,
          activeChunks: 1,
          retries: 0,
          metered: false
        }
      ]
      internal.lastDownloaded.set(task.id, 0)
      internal.recordTaskUsage(task, new Date(2026, 11, 27, 12, 0).getTime())
      // Simulate RANGE_CHANGED restart down to 200 bytes (lower than lastDownloaded=1000), then climb to 500
      task.downloaded = 200
      task.lanes[0].bytesDownloaded = 200
      internal.recordTaskUsage(task, new Date(2026, 11, 27, 12, 1).getTime())
      task.downloaded = 500
      task.lanes[0].bytesDownloaded = 900 // deliberately inflated to verify clamp <= usageDown (300)
      internal.recordTaskUsage(task, new Date(2026, 11, 27, 12, 2).getTime())

      const snap = usage.snapshot()
      assert.equal(snap.hours[0].down, 1300)
      assert.ok((snap.hours[0].offPeak ?? 0) > 0, 'default lane must resolve off-peak via quotaTargetId')
      assert.ok((snap.hours[0].lanes?.default?.down ?? 0) <= 1300)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S5-H: sanitizes exported proxy credentials, prevents [[::1]] double brackets, and enforces import allowlist', () => {
    assert.equal(formatRedactedProxyUrl('http://alice:p%40ss%3A1@127.0.0.1:8080'), 'http://127.0.0.1:8080')
    assert.equal(formatRedactedProxyUrl('socks5://alice:p%40ss@[::1]:1080'), 'socks5://[::1]:1080')
    assert.equal(formatRedactedProxyUrl('not a url'), '')

    const dir = tmpdir()
    const base = makeSettings(dir, {
      githubToken: 'ghp_secret',
      cookiesFile: 'C:\\cookies.txt',
      laneUsage: { wifi: { total: 10, daily: 10, dailyKey: '2026-12-27', monthly: 10, monthlyKey: '2026-12' } },
      proxy: 'http://alice:p%40ss@[::1]:8080',
      networkLanes: [
        {
          id: 'p1',
          kind: 'proxy',
          transport: 'unknown',
          label: 'IPv6 Proxy',
          enabled: true,
          proxyUrl: 'socks5://user:sec%2Fret@[::1]:1080',
          metered: false,
          maxSpeedBps: 0,
          maxBytesPerTask: 0
        }
      ]
    })
    const exported = sanitizeSettingsForExport({
      ...base,
      mcpToken: 'a'.repeat(40),
      mcpPort: 47831
    })
    assert.equal(exported.githubToken, undefined)
    assert.equal(exported.cookiesFile, undefined)
    assert.equal(exported.laneUsage, undefined)
    assert.equal(exported.mcpToken, undefined)
    assert.equal(exported.mcpPort, 47831)
    assert.equal(exported.proxy, 'http://[::1]:8080')
    assert.equal(exported.networkLanes?.[0].proxyUrl, 'socks5://[::1]:1080')

    const imported = filterImportableSettings({
      maxConcurrent: 5,
      mcpPort: 47832,
      mcpToken: 'injected',
      mcpEnabled: true,
      mcpAllowDeleteFiles: true,
      ytDlpPath: 'C:\\evil.exe',
      ffmpegPath: 'C:\\evil2.exe',
      cookiesFile: 'C:\\steal.txt',
      githubToken: 'injected',
      downloadDir: 'C:\\Windows',
      laneUsage: { x: { total: 999 } },
      monthlyDownloadUsed: 999999
    })
    assert.deepEqual(imported, { maxConcurrent: 5, mcpPort: 47832 })
  })

  it('Claude P0 & Astra S5: wake never truncates unknown-size stream, runLane pins quotaTargetId, resumeWithUrl & truncated part fail closed, non-resumable over-budget exits cleanly, updateSettings syncs proxy:legacy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-http-claude-astra-'))
    const payload = randomBytes(512 * 1024)
    const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

    // 1. Unknown-size wake abort must never finalize a truncated file as completed
    const unkSrv = createServer((_req, res) => {
      res.on('error', () => undefined)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      res.end(payload)
    })
    await new Promise<void>((r) => unkSrv.listen(0, '127.0.0.1', r))
    const uAddr = unkSrv.address()
    assert.ok(uAddr && typeof uAddr === 'object')

    // 2. Resumable server for runLane quotaTargetId pinning & resumeWithUrl & non-resumable tests
    let allowRange = true
    let activeEtag = '"v1"'
    let activePayload = payload
    const rngSrv = createServer((req, res) => {
      res.on('error', () => undefined)
      const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''))
      if (allowRange && m) {
        const start = Number(m[1])
        const end = m[2] ? Math.min(activePayload.length - 1, Number(m[2])) : activePayload.length - 1
        const slice = activePayload.subarray(start, end + 1)
        res.writeHead(206, {
          'Content-Length': String(slice.length),
          ETag: activeEtag,
          'Content-Range': `bytes ${start}-${end}/${activePayload.length}`
        })
        res.end(slice)
        return
      }
      res.writeHead(200, { 'Content-Length': String(activePayload.length), ETag: activeEtag })
      res.end(activePayload)
    })
    await new Promise<void>((r) => rngSrv.listen(0, '127.0.0.1', r))
    const rAddr = rngSrv.address()
    assert.ok(rAddr && typeof rAddr === 'object')

    try {
      // (a) Unknown-size wake during capped stream
      const unkLane: NetworkLane = {
        id: 'u1',
        kind: 'direct',
        transport: 'physical',
        label: 'U1',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: false,
        maxSpeedBps: 300_000,
        maxBytesPerTask: 0
      }
      const { host: uHost } = makeHost(makeSettings(dir), [unkLane])
      const uEngine = new HttpEngine(uHost)
      const uTask = makeTask(`http://127.0.0.1:${uAddr.port}/u.bin`, dir, 'u.bin')
      const uJob = uEngine.start(
        { task: uTask, signal: new AbortController().signal, patch: (p) => Object.assign(uTask, p), toast: () => undefined },
        false
      )
      const uTimer = setTimeout(() => uEngine.wakeAllActive(), 700)
      await uJob
      clearTimeout(uTimer)
      assert.equal(uTask.status, 'completed', `uTask failed: ${uTask.error}`)
      assert.equal(sha(await readFile(uTask.filePath!)), sha(payload))

      // (b) runLane pinning when reconcileAllActive switches quotaTargetId A -> B
      const limit = 100 * 1024 * 1024
      const ledger = new LaneQuotaLedger()
      const baseLane: NetworkLane = {
        id: 'default',
        kind: 'direct',
        transport: 'physical',
        label: 'Default',
        enabled: true,
        localAddress: '127.0.0.1',
        metered: false,
        maxSpeedBps: 350_000,
        maxBytesPerTask: 0,
        quotaLimitBytes: limit,
        quotaPeriod: 'weekly'
      }
      const onA = { ...baseLane, quotaTargetId: 'A' }
      const onB = { ...baseLane, quotaTargetId: 'B' }
      const { host: qHost } = makeHost(makeSettings(dir), [onA], ledger)
      const qEngine = new HttpEngine(qHost)
      const qTask = makeTask(`http://127.0.0.1:${rAddr.port}/q.bin`, dir, 'q.bin')
      const qJob = qEngine.start(
        { task: qTask, signal: new AbortController().signal, patch: (p) => Object.assign(qTask, p), toast: () => undefined },
        false
      )
      const qTimer = setTimeout(
        () => qEngine.reconcileAllActive([], { multiNetworkEnabled: false, vpnBlockedBypass: true, defaultQuotaLane: onB }),
        500
      )
      await qJob
      clearTimeout(qTimer)
      assert.equal(qTask.status, 'completed', `qTask failed: ${qTask.error}`)
      assert.equal(sha(await readFile(qTask.filePath!)), sha(payload))
      for (const id of ['A', 'B']) {
        assert.equal(ledger.reservedOf(id), 0, `lane ${id} leaked reservation`)
      }

      // (c) resumeWithUrl refuses replacing existing partial bytes when ETag differs
      const pFinal = join(dir, 'partial.bin')
      await writeFile(`${pFinal}.pulse-part`, payload.subarray(0, 16384))
      await writeFile(
        `${pFinal}.pulse-meta`,
        JSON.stringify({
          version: 2,
          finalUrl: `http://127.0.0.1:${rAddr.port}/partial.bin`,
          size: payload.length,
          etag: '"v1"',
          resumable: true,
          chunks: [{ start: 0, end: payload.length - 1, downloaded: 16384, bytesByLane: {} }],
          downloaded: 16384,
          savedAt: Date.now()
        })
      )
      activeEtag = '"v2"'
      activePayload = Buffer.from(payload)
      activePayload[0] ^= 0xff
      const { host: rHost } = makeHost(makeSettings(dir), [
        { ...unkLane, id: 'r1', maxSpeedBps: 0 }
      ])
      const rEngine = new HttpEngine(rHost)
      const rTask = { ...makeTask(`http://127.0.0.1:${rAddr.port}/partial.bin`, dir, 'partial.bin'), filePath: pFinal, downloaded: 16384 }
      const resumeRes = await rEngine.resumeWithUrl(rTask, `http://127.0.0.1:${rAddr.port}/partial.bin`)
      assert.equal(resumeRes.ok, false)
      assert.match(resumeRes.error || '', /replacement URL/i)

      // (d) Truncated .pulse-part shorter than saved chunk progress refuses silent zero-fill
      const truncFinal = join(dir, 'trunc.bin')
      await writeFile(`${truncFinal}.pulse-part`, Buffer.alloc(1024))
      await writeFile(
        `${truncFinal}.pulse-meta`,
        JSON.stringify({
          version: 2,
          finalUrl: `http://127.0.0.1:${rAddr.port}/trunc.bin`,
          size: payload.length,
          etag: '"v2"',
          resumable: true,
          chunks: [{ start: 0, end: payload.length - 1, downloaded: 65536, bytesByLane: {} }],
          downloaded: 65536,
          savedAt: Date.now()
        })
      )
      const tTask = { ...makeTask(`http://127.0.0.1:${rAddr.port}/trunc.bin`, dir, 'trunc.bin'), filePath: truncFinal, downloaded: 65536 }
      await rEngine.start(
        { task: tTask, signal: new AbortController().signal, patch: (p) => Object.assign(tTask, p), toast: () => undefined },
        true
      )
      assert.equal(tTask.status, 'error')
      assert.match(tTask.error || '', /shorter than its saved progress/i)

      // (e) Non-resumable file larger than lane remaining budget fails cleanly (no infinite spin)
      allowRange = false
      const tinyLane: NetworkLane = {
        ...unkLane,
        id: 'tiny',
        maxSpeedBps: 0,
        metered: true,
        maxBytesPerTask: 1024
      }
      const { host: nHost } = makeHost(makeSettings(dir), [tinyLane])
      const nEngine = new HttpEngine(nHost)
      const nTask = makeTask(`http://127.0.0.1:${rAddr.port}/nonres.bin`, dir, 'nonres.bin')
      await nEngine.start(
        { task: nTask, signal: new AbortController().signal, patch: (p) => Object.assign(nTask, p), toast: () => undefined },
        false
      )
      assert.equal(nTask.status, 'error')
      assert.match(nTask.error || '', /sufficient budget/i)

      // (f) DownloadManager.updateSettings compound proxy:'' + stale networkLanes removes proxy:legacy & commits resetDay
      const mgr = Object.create(DownloadManager.prototype) as DownloadManager & {
        store: Store
        laneQuota: LaneQuotaLedger
      }
      const store = new Store()
      ;(store as unknown as { file: string }).file = join(dir, 'pulse-state.json')
      store.patchSettings(
        makeSettings(dir, {
          proxy: 'http://127.0.0.1:8080',
          networkLanes: [
            {
              id: 'proxy:legacy',
              kind: 'proxy',
              transport: 'unknown',
              label: 'Global proxy',
              enabled: true,
              proxyUrl: 'http://127.0.0.1:8080',
              metered: false,
              maxSpeedBps: 0,
              maxBytesPerTask: 0
            },
            {
              id: 'wifi',
              kind: 'direct',
              transport: 'physical',
              label: 'Wi-Fi',
              enabled: true,
              metered: false,
              maxSpeedBps: 0,
              maxBytesPerTask: 0,
              quotaResetDay: 1
            }
          ]
        })
      )
      mgr.store = store
      mgr.laneQuota = new LaneQuotaLedger()
      mgr.laneQuota.settle('wifi', 0, 5000, new Date(2026, 11, 20, 12).getTime(), 1, false)
      // Stub side-effect hooks not needed for pure settings sync verification
      ;(mgr as unknown as { emit: () => void }).emit = () => undefined
      ;(mgr as unknown as { emitStats: () => void }).emitStats = () => undefined
      ;(mgr as unknown as { schedule: () => void }).schedule = () => undefined
      ;(mgr as unknown as { reconcileActiveNetworks: () => Promise<void> }).reconcileActiveNetworks = async () => undefined
      const updated = mgr.updateSettings({
        proxy: '',
        networkLanes: [
          ...store.settings.networkLanes.map((l) => (l.id === 'wifi' ? { ...l, quotaResetDay: 15 } : l))
        ]
      })
      assert.equal(updated.networkLanes.some((l) => l.id === 'proxy:legacy'), false)
      assert.equal(updated.networkLanes.find((l) => l.id === 'wifi')?.quotaResetDay, 15)
      assert.ok(updated.laneUsage?.wifi?.monthlyResetDay === 15)
    } finally {
      unkSrv.closeAllConnections?.()
      rngSrv.closeAllConnections?.()
      await new Promise<void>((r) => unkSrv.close(() => r()))
      await new Promise<void>((r) => rngSrv.close(() => r()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects invalid draft proxy, preserves invalid custom testUrl for fail-closed check, and matches upstream MAX_REDIRECTS=10', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-s5-draft-'))
    const redirSrv = createServer((req, res) => {
      const m = /^\/hop\/(\d+)$/.exec(req.url || '')
      if (m) {
        const left = Number(m[1])
        if (left > 0) {
          res.writeHead(302, { Location: `/hop/${left - 1}` })
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': '4' })
        res.end('done')
        return
      }
      res.writeHead(404)
      res.end()
    })
    try {
      const base = makeSettings(dir, { proxy: 'http://127.0.0.1:8080', multiNetwork: true })
      assert.throws(() => resolveLaneTestDraft(base, { proxy: 'http://bad:99999' }), /not valid/i)
      assert.throws(() => resolveLaneTestDraft(base, { proxy: 123 }), /not valid/i)
      assert.throws(() => resolveLaneTestDraft(base, { testUrl: 123 }), /not valid/i)
      assert.throws(() => resolveLaneTestDraft(base, { testUrl: { bad: true } }), /not valid/i)
      assert.equal(resolveLaneTestDraft(base, { proxy: '' }).proxy, '')
      assert.equal(resolveLaneTestDraft(base, { testUrl: '   ' }).testUrl, undefined)
      assert.equal(resolveLaneTestDraft(base, { testUrl: null }).testUrl, undefined)

      for (const badUrl of ['ftp://example.com/file', 'not-a-url']) {
        const resolved = resolveLaneTestDraft(base, { testUrl: badUrl })
        assert.equal(resolved.testUrl, badUrl)
        const tested = await testNetworkLanes(resolved)
        assert.equal(tested.verdict, 'failed')
        for (const entry of tested.entries) {
          assert.equal(entry.ok, false)
          assert.equal(entry.error, 'INVALID_LANE_TEST_URL')
        }
      }

      await new Promise<void>((r) => redirSrv.listen(0, '127.0.0.1', r))
      const port = (redirSrv.address() as { port: number }).port
      const { host } = makeHost(base, [])
      const engine = new HttpEngine(host)
      const ok = await engine.probe(`http://127.0.0.1:${port}/hop/9`, {})
      assert.equal(ok.size, 4)
      await assert.rejects(
        () => engine.probe(`http://127.0.0.1:${port}/hop/11`, {}),
        /Too many redirects/i
      )

      const managerSrc = await readFile(join(process.cwd(), 'src/main/manager.ts'), 'utf8')
      assert.equal(managerSrc.includes("(t) => t.kind === 'http' && ACTIVE.includes(t.status)"), false)
      assert.equal(
        managerSrc.includes("(t) => (t.kind === 'http' || t.kind === 'podcast') && ACTIVE.includes(t.status)"),
        true
      )
    } finally {
      redirSrv.closeAllConnections?.()
      await new Promise<void>((r) => redirSrv.close(() => r()))
      await rm(dir, { recursive: true, force: true })
    }
  })
})
