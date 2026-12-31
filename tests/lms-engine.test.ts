import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { DownloadTask, Settings } from '../src/shared/types.js'
import {
  LmsEngine,
  type LmsEngineHost,
  type LmsResolver
} from '../src/main/lms/engine.js'

const UA = 'PulseTest/1.0'

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-lms-engine-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

interface FixtureServer {
  url: string
  requests: string[]
  close: () => Promise<void>
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, url: URL) => void | Promise<void>
): Promise<FixtureServer> {
  const requests: string[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    requests.push(url.pathname + url.search)
    Promise.resolve(handler(req, res, url)).catch((error) => {
      if (!res.headersSent) res.writeHead(500)
      res.end(String((error as Error).message || error))
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture server did not bind')
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}

function makeHost(): LmsEngineHost {
  return {
    settings: () => ({ userAgent: UA }) as Settings,
    patch: () => undefined,
    toast: () => undefined,
    throttle: { consume: async () => undefined }
  }
}

interface TestTaskOptions {
  fileName?: string
  lms?: Partial<NonNullable<DownloadTask['lms']>>
  filePath?: string
}

function makeTask(dir: string, options: TestTaskOptions = {}): DownloadTask {
  const now = Date.now()
  return {
    id: 'lms-task-1',
    kind: 'lms',
    url: 'https://lms.example.test/courses/sessions/abcd1234/video',
    name: 'Lesson 1',
    fileName: options.fileName || 'lesson.mp4',
    dir,
    ...(options.filePath ? { filePath: options.filePath } : {}),
    status: 'queued',
    size: 0,
    downloaded: 0,
    speed: 0,
    eta: 0,
    connections: 0,
    createdAt: now,
    updatedAt: now,
    order: 1,
    queueId: 'default',
    lms: {
      profileId: 'test-course',
      pageUrl: 'https://lms.example.test/courses/sessions/abcd1234/video',
      host: 'lms.example.test',
      resourceId: 'abcd1234',
      quality: '360',
      ...options.lms
    }
  }
}

function makeHandle(task: DownloadTask, controller = new AbortController()) {
  const patches: Array<Partial<DownloadTask>> = []
  const handle = {
    task,
    signal: controller.signal,
    patch: (patch: Partial<DownloadTask>) => {
      Object.assign(task, patch)
      patches.push(patch)
    },
    toast: () => undefined
  }
  return { handle, controller, patches }
}

function makeResolver(
  stream: Awaited<ReturnType<LmsResolver['resolve']>> | ((task: DownloadTask) => Awaited<ReturnType<LmsResolver['resolve']>>)
): { resolver: LmsResolver; calls: () => number; urls: string[] } {
  let calls = 0
  const urls: string[] = []
  return {
    calls: () => calls,
    urls,
    resolver: {
      async resolve(task) {
        calls++
        const resolved = typeof stream === 'function' ? stream(task) : stream
        urls.push(resolved.url)
        return resolved
      }
    }
  }
}

function segment(label: string, length = 188): Buffer {
  const buffer = Buffer.alloc(length)
  buffer.write(label, 0, 'utf8')
  for (let index = label.length; index < length; index++) buffer[index] = (index + label.length) % 251
  return buffer
}

function mediaPlaylist(
  segments: string[],
  options: { map?: string } = {}
): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:6']
  if (options.map) lines.push(`#EXT-X-MAP:URI="${options.map}"`)
  for (const segmentPath of segments) {
    lines.push('#EXTINF:4.0,', segmentPath)
  }
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n') + '\n'
}

function masterPlaylist(variants: Array<{ path: string; bandwidth: number; height: number }>): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3']
  for (const variant of variants) {
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${variant.bandwidth},RESOLUTION=640x${variant.height}`,
      variant.path
    )
  }
  return lines.join('\n') + '\n'
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      for (const nested of await listFiles(join(dir, entry.name))) {
        files.push(join(entry.name, nested))
      }
    } else {
      files.push(entry.name)
    }
  }
  return files
}

test('LMS engine downloads a direct MP4 with progress and no leftover sidecars', async () => {
  const body = Buffer.alloc(260_000)
  for (let index = 0; index < body.length; index++) body[index] = index % 251
  const seenHeaders: IncomingMessage['headers'][] = []
  const server = await startServer((req, res) => {
    if (req.url === '/video.mp4') {
      seenHeaders.push(req.headers)
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(body.length) })
      res.end(body)
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const task = makeTask(dir)
      const { handle, patches } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/video.mp4`,
        headers: { Authorization: 'Bearer fixture-token' },
        manifest: 'mp4'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await engine.start(handle, false)
      assert.equal(task.status, 'completed')
      assert.equal(task.filePath, join(dir, 'lesson.mp4'))
      assert.equal(task.fileName, 'lesson.mp4')
      assert.equal(task.downloaded, body.length)
      assert.equal(task.size, body.length)
      assert.deepEqual(await readFile(join(dir, 'lesson.mp4')), body)
      assert.equal(existsSync(join(dir, 'lesson.mp4.pulse-part')), false)
      assert.equal(existsSync(join(dir, 'lesson.mp4.pulse-meta')), false)
      assert.ok(patches.some((patch) => patch.status === 'downloading'))
      assert.equal(seenHeaders[0].authorization, 'Bearer fixture-token')
      assert.equal(seenHeaders[0]['user-agent'], UA)
    })
  } finally {
    await server.close()
  }
})

test('LMS engine resumes a partial MP4 with a Range request and appends 206 bytes', async () => {
  const body = Buffer.alloc(10_000)
  for (let index = 0; index < body.length; index++) body[index] = (index * 3) % 251
  const ranges: Array<string | undefined> = []
  const server = await startServer((req, res) => {
    if (req.url === '/resume.mp4') {
      ranges.push(req.headers.range)
      const match = /^bytes=(\d+)-$/.exec(String(req.headers.range || ''))
      const start = match ? Number(match[1]) : 0
      if (start > 0) {
        const rest = body.subarray(start)
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`,
          'Content-Length': String(rest.length)
        })
        res.end(rest)
        return
      }
      res.writeHead(200, { 'Content-Length': String(body.length) })
      res.end(body)
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const finalPath = join(dir, 'lesson.mp4')
      const partial = body.subarray(0, 4000)
      await writeFile(`${finalPath}.pulse-part`, partial)
      const task = makeTask(dir, { filePath: finalPath })
      task.downloaded = partial.length
      const { handle } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/resume.mp4`,
        headers: {},
        manifest: 'mp4'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await engine.start(handle, true)
      assert.deepEqual(ranges, ['bytes=4000-'])
      assert.equal(task.status, 'completed')
      assert.equal(task.downloaded, body.length)
      assert.deepEqual(await readFile(finalPath), body)
      assert.equal(existsSync(`${finalPath}.pulse-part`), false)
    })
  } finally {
    await server.close()
  }
})

test('LMS engine restarts from byte zero when a Range request receives HTTP 200', async () => {
  const body = segment('FULL-BODY', 20_000)
  const ranges: Array<string | undefined> = []
  const server = await startServer((req, res) => {
    if (req.url === '/ignore-range.mp4') {
      ranges.push(req.headers.range)
      res.writeHead(200, { 'Content-Length': String(body.length) })
      res.end(body)
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const finalPath = join(dir, 'lesson.mp4')
      await writeFile(`${finalPath}.pulse-part`, Buffer.alloc(3000, 7))
      const task = makeTask(dir, { filePath: finalPath })
      task.downloaded = 3000
      const { handle } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/ignore-range.mp4`,
        headers: {},
        manifest: 'mp4'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await engine.start(handle, true)
      assert.deepEqual(ranges, ['bytes=3000-'])
      assert.equal(task.status, 'completed')
      assert.equal(task.downloaded, body.length)
      assert.equal(task.size, body.length)
      assert.deepEqual(await readFile(finalPath), body)
    })
  } finally {
    await server.close()
  }
})

test('LMS engine treats a 416 response at the exact partial size as complete', async () => {
  const body = segment('EXACT', 5000)
  const server = await startServer((req, res) => {
    if (req.url === '/exact.mp4') {
      if (req.headers.range === `bytes=${body.length}-`) {
        res.writeHead(416, { 'Content-Range': `bytes */${body.length}` })
        res.end()
        return
      }
      res.writeHead(200, { 'Content-Length': String(body.length) })
      res.end(body)
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const finalPath = join(dir, 'lesson.mp4')
      await writeFile(`${finalPath}.pulse-part`, body)
      const task = makeTask(dir, { filePath: finalPath })
      task.downloaded = body.length
      const { handle } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/exact.mp4`,
        headers: {},
        manifest: 'mp4'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await engine.start(handle, true)
      assert.equal(task.status, 'completed')
      assert.equal(task.downloaded, body.length)
      assert.deepEqual(await readFile(finalPath), body)
    })
  } finally {
    await server.close()
  }
})

test('LMS engine selects the lowest HLS variant for 360 and the highest for capture tasks', async () => {
  const lowSegments = [segment('LOW-0'), segment('LOW-1')]
  const highSegments = [segment('HIGH-0'), segment('HIGH-1'), segment('HIGH-2')]
  const server = await startServer((req, res, url) => {
    switch (url.pathname) {
      case '/hls/master.m3u8':
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.end(
          masterPlaylist([
            { path: 'low/index.m3u8', bandwidth: 500_000, height: 360 },
            { path: 'high/index.m3u8', bandwidth: 4_000_000, height: 1080 }
          ])
        )
        return
      case '/hls/low/index.m3u8':
        res.end(mediaPlaylist(lowSegments.map((_, index) => `seg-${index}.ts`)))
        return
      case '/hls/high/index.m3u8':
        res.end(mediaPlaylist(highSegments.map((_, index) => `seg-${index}.ts`)))
        return
      default: {
        const low = /^\/hls\/low\/seg-(\d+)\.ts$/.exec(url.pathname)
        if (low) {
          res.end(lowSegments[Number(low[1])])
          return
        }
        const high = /^\/hls\/high\/seg-(\d+)\.ts$/.exec(url.pathname)
        if (high) {
          res.end(highSegments[Number(high[1])])
          return
        }
        res.writeHead(404).end()
      }
    }
  })
  try {
    await withTempDir(async (dir) => {
      const lowDir = join(dir, 'low')
      await mkdir(lowDir)
      const lowTask = makeTask(lowDir, { lms: { quality: '360' } })
      const lowHandle = makeHandle(lowTask)
      const lowResolver = makeResolver({
        url: `${server.url}/hls/master.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const engine = new LmsEngine(makeHost(), lowResolver.resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await engine.start(lowHandle.handle, false)
      assert.equal(lowTask.status, 'completed')
      assert.match(lowTask.filePath || '', /\.ts$/)
      assert.deepEqual(await readFile(lowTask.filePath!), Buffer.concat(lowSegments))
      assert.ok(server.requests.includes('/hls/low/seg-0.ts'))
      assert.equal(server.requests.includes('/hls/high/seg-0.ts'), false)

      const highDir = join(dir, 'high')
      await mkdir(highDir)
      const highTask = makeTask(highDir, {
        fileName: 'capture.mp4',
        lms: { profileId: 'capture', captured: true, quality: undefined }
      })
      const highHandle = makeHandle(highTask)
      const highResolver = makeResolver({
        url: `${server.url}/hls/master.m3u8`,
        headers: { Cookie: 'session=fixture' },
        manifest: 'hls'
      })
      const highEngine = new LmsEngine(makeHost(), highResolver.resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await highEngine.start(highHandle.handle, false)
      assert.equal(highTask.status, 'completed')
      assert.deepEqual(
        await readFile(highTask.filePath!),
        Buffer.concat(highSegments)
      )
      assert.ok(server.requests.includes('/hls/high/seg-2.ts'))
    })
  } finally {
    await server.close()
  }
})

test('LMS engine scopes Cookie headers to allowed origins across HLS variants and segments', async () => {
  const sameOriginCookies: Record<string, string | undefined> = {}
  const cdnCookies: Record<string, string | undefined> = {}
  const mainSegment = segment('MAIN')
  const cdnSegment = segment('CDN')
  let cdnUrl = ''
  let mainUrl = ''
  const cdn = await startServer((req, res, url) => {
    cdnCookies[url.pathname] = req.headers.cookie
    if (url.pathname === '/cdn/variant.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end(mediaPlaylist([`${mainUrl}/same/segment.ts`, `${cdnUrl}/cdn/segment.ts`]))
      return
    }
    if (url.pathname === '/cdn/segment.ts') {
      res.end(cdnSegment)
      return
    }
    res.writeHead(404).end()
  })
  cdnUrl = cdn.url
  const main = await startServer((req, res, url) => {
    sameOriginCookies[url.pathname] = req.headers.cookie
    if (url.pathname === '/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end(
        masterPlaylist([
          { path: `${cdnUrl}/cdn/variant.m3u8`, bandwidth: 1_000_000, height: 360 }
        ])
      )
      return
    }
    if (url.pathname === '/same/segment.ts') {
      res.end(mainSegment)
      return
    }
    res.writeHead(404).end()
  })
  mainUrl = main.url
  try {
    await withTempDir(async (dir) => {
      const task = makeTask(dir, { lms: { quality: '360' } })
      const { handle } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${mainUrl}/master.m3u8`,
        headers: { Cookie: 'sid=fixture', Referer: `${mainUrl}/watch/1` },
        manifest: 'hls',
        cookieOrigins: [mainUrl]
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await engine.start(handle, false)
      assert.equal(task.status, 'completed')
      assert.deepEqual(await readFile(task.filePath!), Buffer.concat([mainSegment, cdnSegment]))
      assert.equal(sameOriginCookies['/master.m3u8'], 'sid=fixture')
      assert.equal(sameOriginCookies['/same/segment.ts'], 'sid=fixture')
      assert.equal(cdnCookies['/cdn/variant.m3u8'], undefined)
      assert.equal(cdnCookies['/cdn/segment.ts'], undefined)
    })
  } finally {
    await main.close()
    await cdn.close()
  }
})

test('LMS engine retries truncated HLS segments and succeeds on a later attempt', async () => {
  const payload = segment('RETRY-SEGMENT')
  let segmentRequests = 0
  const server = await startServer((req, res) => {
    if (req.url === '/retry/index.m3u8') {
      res.end(mediaPlaylist(['seg.ts']))
      return
    }
    if (req.url === '/retry/seg.ts') {
      segmentRequests++
      if (segmentRequests === 1) {
        res.writeHead(200, { 'Content-Length': '100' })
        res.end(payload.subarray(0, 100))
        return
      }
      res.writeHead(200, { 'Content-Length': String(payload.length) })
      res.end(payload)
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const task = makeTask(dir)
      const { handle } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/retry/index.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init),
        retryDelaysMs: [1, 1, 1, 1],
        segmentMinBytes: 188
      })
      await engine.start(handle, false)
      assert.equal(segmentRequests, 2)
      assert.equal(task.status, 'completed')
      assert.deepEqual(await readFile(task.filePath!), payload)
    })
  } finally {
    await server.close()
  }
})

test('LMS engine writes the EXT-X-MAP init segment before media segments', async () => {
  const init = segment('INIT-MAP', 64)
  const first = segment('MAP-SEG-0')
  const second = segment('MAP-SEG-1')
  const requests: string[] = []
  const server = await startServer((req, res) => {
    if (req.url === '/map/index.m3u8') {
      res.end(mediaPlaylist(['seg-0.ts', 'seg-1.ts'], { map: 'init.mp4' }))
      return
    }
    if (req.url === '/map/init.mp4') {
      requests.push('init')
      res.end(init)
      return
    }
    if (req.url === '/map/seg-0.ts') {
      requests.push('seg-0')
      res.end(first)
      return
    }
    if (req.url === '/map/seg-1.ts') {
      requests.push('seg-1')
      res.end(second)
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const task = makeTask(dir)
      const { handle } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/map/index.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await engine.start(handle, false)
      assert.deepEqual(requests, ['init', 'seg-0', 'seg-1'])
      assert.equal(task.status, 'completed')
      assert.deepEqual(await readFile(task.filePath!), Buffer.concat([init, first, second]))
    })
  } finally {
    await server.close()
  }
})

test('LMS engine rejects encrypted playlists without writing files', async () => {
  const server = await startServer((req, res) => {
    if (req.url === '/enc/index.m3u8') {
      res.end(
        '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:4,\nseg.ts\n#EXT-X-ENDLIST\n'
      )
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const task = makeTask(dir)
      const { handle } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/enc/index.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      await engine.start(handle, false)
      assert.equal(task.status, 'error')
      assert.match(task.error || '', /encrypted|DRM|not supported/i)
      assert.deepEqual(await listFiles(dir), [])
      assert.equal(server.requests.includes('/enc/seg.ts'), false)
    })
  } finally {
    await server.close()
  }
})

test('LMS engine pause keeps HLS segments and state, and resume reuses matching segments', async () => {
  const segs = [segment('PAUSE-0'), segment('PAUSE-1'), segment('PAUSE-2')]
  let phase = 1
  let seg1Started!: () => void
  let seg1Gate!: () => void
  const seg1StartedPromise = new Promise<void>((resolve) => {
    seg1Started = resolve
  })
  const seg1GatePromise = new Promise<void>((resolve) => {
    seg1Gate = resolve
  })
  const server = await startServer(async (req, res) => {
    if (req.url === '/pause/index.m3u8') {
      res.end(mediaPlaylist(['seg-0.ts', 'seg-1.ts', 'seg-2.ts']))
      return
    }
    const match = /^\/pause\/seg-(\d+)\.ts$/.exec(req.url || '')
    if (match) {
      const index = Number(match[1])
      if (phase === 1 && index === 1) {
        seg1Started()
        await seg1GatePromise
        if (!res.destroyed) res.end(segs[1])
        return
      }
      res.end(segs[index])
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const task = makeTask(dir)
      const first = makeHandle(task)
      const { resolver, calls } = makeResolver({
        url: `${server.url}/pause/index.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init),
        retryDelaysMs: [1, 1, 1, 1]
      })
      const firstStart = engine.start(first.handle, true)
      await seg1StartedPromise
      first.controller.abort()
      seg1Gate()
      await firstStart
      assert.equal(task.status, 'paused')
      const hlsDir = join(dir, 'lesson.pulse-hls')
      assert.equal(existsSync(join(hlsDir, 'segment-00000.ts')), true)
      assert.equal(existsSync(join(hlsDir, 'segment-00001.ts')), false)
      const state = JSON.parse(await readFile(join(hlsDir, 'state.json'), 'utf8')) as {
        playlistUrl: string
        segmentCount: number
        playlistHash: string
        hasMap: boolean
      }
      assert.equal(state.segmentCount, 3)
      assert.equal(state.hasMap, false)
      assert.ok(state.playlistHash.length > 10)
      assert.match(state.playlistUrl, /\/pause\/index\.m3u8$/)

      phase = 2
      const second = makeHandle(task)
      const resumeStart = engine.start(second.handle, true)
      await resumeStart
      assert.equal(calls(), 2)
      assert.equal(task.status, 'completed')
      assert.deepEqual(await readFile(task.filePath!), Buffer.concat(segs))
      assert.equal(
        server.requests.filter((entry) => entry === '/pause/seg-0.ts').length,
        1
      )
      assert.equal(
        server.requests.filter((entry) => entry === '/pause/seg-1.ts').length,
        2
      )
      assert.equal(existsSync(hlsDir), false)
    })
  } finally {
    await server.close()
  }
})

test('LMS engine restarts HLS cleanly when the playlist changes during resume', async () => {
  const oldSegments = [segment('OLD-0'), segment('OLD-1')]
  const newSegments = [segment('NEW-0'), segment('NEW-1')]
  let phase = 1
  let oldSeg1Started!: () => void
  let oldSeg1Gate!: () => void
  const oldSeg1StartedPromise = new Promise<void>((resolve) => {
    oldSeg1Started = resolve
  })
  const oldSeg1GatePromise = new Promise<void>((resolve) => {
    oldSeg1Gate = resolve
  })
  const server = await startServer(async (req, res) => {
    if (req.url === '/change/index.m3u8') {
      res.end(
        mediaPlaylist(
          phase === 1 ? ['old-0.ts', 'old-1.ts'] : ['new-0.ts', 'new-1.ts']
        )
      )
      return
    }
    if (req.url === '/change/old-0.ts') {
      res.end(oldSegments[0])
      return
    }
    if (req.url === '/change/old-1.ts') {
      if (phase === 1) {
        oldSeg1Started()
        await oldSeg1GatePromise
        if (!res.destroyed) res.end(oldSegments[1])
        return
      }
      res.end(oldSegments[1])
      return
    }
    if (req.url === '/change/new-0.ts') {
      res.end(newSegments[0])
      return
    }
    if (req.url === '/change/new-1.ts') {
      res.end(newSegments[1])
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const task = makeTask(dir)
      const first = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/change/index.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init),
        retryDelaysMs: [1, 1, 1, 1]
      })
      const firstStart = engine.start(first.handle, true)
      await oldSeg1StartedPromise
      first.controller.abort()
      oldSeg1Gate()
      await firstStart
      assert.equal(task.status, 'paused')

      phase = 2
      const second = makeHandle(task)
      await engine.start(second.handle, true)
      assert.equal(task.status, 'completed')
      assert.deepEqual(await readFile(task.filePath!), Buffer.concat(newSegments))
      assert.ok(server.requests.includes('/change/new-0.ts'))
      assert.ok(server.requests.includes('/change/new-1.ts'))
      assert.equal(
        server.requests.filter((entry) => entry === '/change/old-1.ts').length,
        1
      )
    })
  } finally {
    await server.close()
  }
})

test('LMS engine falls back to a valid TS file when ffmpeg is missing or fails', async () => {
  await withTempDir(async (dir) => {
    const payload = segment('NO-FFMPEG')
    const server = await startServer((req, res) => {
      if (req.url === '/fallback/index.m3u8') {
        res.end(mediaPlaylist(['only.ts']))
        return
      }
      if (req.url === '/fallback/only.ts') {
        res.end(payload)
        return
      }
      res.writeHead(404).end()
    })
    try {
      const missingDir = join(dir, 'missing')
      await mkdir(missingDir)
      const missingTask = makeTask(missingDir)
      const missingHandle = makeHandle(missingTask)
      const missingResolver = makeResolver({
        url: `${server.url}/fallback/index.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const missingEngine = new LmsEngine(makeHost(), missingResolver.resolver, {
        fetch: (url, init) => fetch(url, init),
        resolveFfmpeg: () => null
      })
      await missingEngine.start(missingHandle.handle, false)
      assert.equal(missingTask.status, 'completed')
      assert.equal(missingTask.fileName, 'lesson.ts')
      assert.equal(missingTask.filePath, join(missingDir, 'lesson.ts'))
      assert.deepEqual(await readFile(missingTask.filePath!), payload)

      const failingDir = join(dir, 'failing')
      await mkdir(failingDir)
      const failingScript = join(dir, 'failing-ffmpeg.mjs')
      await writeFile(failingScript, 'process.exit(2)\n')
      const failingCommand = await wrapFakeCommand(dir, 'failing-ffmpeg', failingScript)
      const failingTask = makeTask(failingDir)
      const failingHandle = makeHandle(failingTask)
      const failingResolver = makeResolver({
        url: `${server.url}/fallback/index.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const failingEngine = new LmsEngine(makeHost(), failingResolver.resolver, {
        fetch: (url, init) => fetch(url, init),
        resolveFfmpeg: () => failingCommand
      })
      await failingEngine.start(failingHandle.handle, false)
      assert.equal(failingTask.status, 'completed')
      assert.equal(failingTask.fileName, 'lesson.ts')
      assert.deepEqual(await readFile(failingTask.filePath!), payload)
      assert.equal(existsSync(join(failingDir, 'lesson.ts.tmp')), false)
    } finally {
      await server.close()
    }
  })
})

async function wrapFakeCommand(dir: string, name: string, scriptPath: string): Promise<string> {
  if (process.platform === 'win32') {
    const cmd = join(dir, `${name}.cmd`)
    await writeFile(cmd, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`)
    return cmd
  }
  const shell = join(dir, `${name}.sh`)
  await writeFile(shell, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`)
  await chmod(shell, 0o755)
  return shell
}

test('LMS engine remuxes HLS to MP4 with an available ffmpeg command', async () => {
  const payload = Buffer.concat([segment('FF-0'), segment('FF-1')])
  const server = await startServer((req, res) => {
    if (req.url === '/remux/index.m3u8') {
      res.end(mediaPlaylist(['seg-0.ts', 'seg-1.ts']))
      return
    }
    if (req.url === '/remux/seg-0.ts') {
      res.end(payload.subarray(0, 188))
      return
    }
    if (req.url === '/remux/seg-1.ts') {
      res.end(payload.subarray(188))
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const tools = join(dir, 'tools')
      const out = join(dir, 'out')
      await mkdir(tools)
      await mkdir(out)
      const script = join(tools, 'fake-ffmpeg.mjs')
      await writeFile(
        script,
        [
          "import { readFileSync, writeFileSync } from 'node:fs'",
          'const args = process.argv.slice(2)',
          "const input = args[args.indexOf('-i') + 1]",
          'const output = args[args.length - 1]',
          "writeFileSync(output, Buffer.concat([Buffer.from('MP4:'), readFileSync(input)]))"
        ].join('\n')
      )
      const fake = await wrapFakeCommand(tools, 'fake-ffmpeg', script)
      const task = makeTask(out)
      const { handle } = makeHandle(task)
      const { resolver } = makeResolver({
        url: `${server.url}/remux/index.m3u8`,
        headers: {},
        manifest: 'hls'
      })
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init),
        resolveFfmpeg: () => fake
      })
      await engine.start(handle, false)
      assert.equal(task.status, 'completed')
      assert.equal(task.filePath, join(out, 'lesson.mp4'))
      assert.equal(task.fileName, 'lesson.mp4')
      assert.deepEqual(await readFile(join(out, 'lesson.mp4')), Buffer.concat([Buffer.from('MP4:'), payload]))
      assert.equal(existsSync(join(out, 'lesson.pulse-hls')), false)
      assert.equal(existsSync(join(out, 'lesson.ts.tmp')), false)
      assert.equal(existsSync(join(out, 'lesson.ts')), false)
    })
  } finally {
    await server.close()
  }
})

test('LMS engine marks captured tasks with linkExpired and a capture-again error on 401 or 403', async () => {
  for (const status of [401, 403]) {
    const server = await startServer((req, res) => {
      res.writeHead(status).end('expired')
    })
    try {
      await withTempDir(async (dir) => {
        const task = makeTask(dir, {
          lms: {
            profileId: 'capture',
            captured: true,
            streamUrl: `${server.url}/capture.mp4`,
            manifest: 'mp4',
            quality: undefined
          }
        })
        const { handle } = makeHandle(task)
        const { resolver } = makeResolver({
          url: `${server.url}/capture.mp4`,
          headers: { Cookie: 'session=fixture' },
          manifest: 'mp4'
        })
        const engine = new LmsEngine(makeHost(), resolver, {
          fetch: (url, init) => fetch(url, init)
        })
        await engine.start(handle, false)
        assert.equal(task.status, 'error')
        assert.equal(task.linkExpired, true)
        assert.match(task.error || '', /capture the stream again/i)
        assert.deepEqual(await listFiles(dir), [])
      })
    } finally {
      await server.close()
    }
  }
})

test('LMS engine re-resolves the stream on every start and resume for profile tasks', async () => {
  const firstBody = segment('FIRST-STREAM', 12_000)
  const freshBody = segment('FRESH-STREAM', 6000)
  let firstStarted!: () => void
  let firstGate!: () => void
  const firstStartedPromise = new Promise<void>((resolve) => {
    firstStarted = resolve
  })
  const firstGatePromise = new Promise<void>((resolve) => {
    firstGate = resolve
  })
  const server = await startServer(async (req, res) => {
    if (req.url === '/first.mp4') {
      res.writeHead(200, { 'Content-Length': String(firstBody.length) })
      res.write(firstBody.subarray(0, 3000))
      firstStarted()
      await firstGatePromise
      if (!res.destroyed) res.end(firstBody.subarray(3000))
      return
    }
    if (req.url === '/fresh.mp4') {
      res.writeHead(200, { 'Content-Length': String(freshBody.length) })
      res.end(freshBody)
      return
    }
    res.writeHead(404).end()
  })
  try {
    await withTempDir(async (dir) => {
      const task = makeTask(dir)
      const first = makeHandle(task)
      const { resolver, calls } = makeResolver((current) => ({
        url: calls() === 1 ? `${server.url}/first.mp4` : `${server.url}/fresh.mp4`,
        headers: {},
        manifest: 'mp4'
      }))
      const engine = new LmsEngine(makeHost(), resolver, {
        fetch: (url, init) => fetch(url, init)
      })
      const firstStart = engine.start(first.handle, true)
      await firstStartedPromise
      for (let attempt = 0; attempt < 100; attempt++) {
        if (task.downloaded > 0) break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      assert.ok(task.downloaded > 0)
      first.controller.abort()
      firstGate()
      await firstStart
      assert.equal(task.status, 'paused')
      assert.ok(task.downloaded > 0)

      const second = makeHandle(task)
      await engine.start(second.handle, true)
      assert.equal(calls(), 2)
      assert.equal(task.status, 'completed')
      assert.equal(server.requests.includes('/fresh.mp4'), true)
      assert.deepEqual(await readFile(task.filePath!), freshBody)
      assert.equal(task.filePath, join(dir, 'lesson.mp4'))
    })
  } finally {
    await server.close()
  }
})
