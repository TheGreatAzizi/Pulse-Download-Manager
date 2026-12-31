import assert from 'node:assert/strict'
import test from 'node:test'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import {
  createPulseMcpServer,
  createPulseToolService,
  type McpToolCallResult
} from '../src/main/mcp/tools.js'
import type { DownloadTask, UsageHour, UsageSnapshot } from '../src/shared/types.js'
import {
  FakeMcpManager,
  SENTINELS,
  assertNoSentinels,
  makeDirectProbe,
  makeLmsReady,
  makeSettings,
  makeTask,
  makeToolContext,
  makeYoutubeProbe
} from './mcp-helpers.js'

function parseJson(result: McpToolCallResult): any {
  assert.equal(result.isError, false, result.text)
  return JSON.parse(result.text)
}

function expectError(result: McpToolCallResult, pattern?: RegExp): void {
  assert.equal(result.isError, true, result.text)
  if (pattern) assert.match(result.text, pattern)
}

function managerWithTask(overrides: Partial<DownloadTask> = {}): FakeMcpManager {
  return new FakeMcpManager({ tasks: [makeTask({ id: 'm1', ...overrides })] })
}

test('tool service lists all tools and validates invalid arguments', async () => {
  const service = createPulseToolService(makeToolContext())
  assert.deepEqual(service.names, [
    'pulse_get_status',
    'pulse_list_downloads',
    'pulse_get_download',
    'pulse_list_queues',
    'pulse_get_usage',
    'pulse_probe_url',
    'pulse_add_download',
    'pulse_pause_download',
    'pulse_resume_download',
    'pulse_cancel_download',
    'pulse_retry_download',
    'pulse_remove_download',
    'pulse_set_download_queue',
    'pulse_set_download_priority'
  ])

  const invalidCalls: Array<[string, Record<string, unknown>]> = [
    ['pulse_get_status', { format: 'xml' }],
    ['pulse_list_downloads', { limit: 0 }],
    ['pulse_list_downloads', { limit: 101 }],
    ['pulse_list_downloads', { offset: -1 }],
    ['pulse_get_download', {}],
    ['pulse_get_download', { id: '' }],
    ['pulse_get_usage', { from: 2000, to: 1000 }],
    ['pulse_probe_url', { url: '' }],
    ['pulse_pause_download', {}],
    ['pulse_set_download_priority', { id: 't1', priority: 3 }],
    ['pulse_set_download_priority', { id: 't1', priority: -3 }],
    ['pulse_set_download_priority', { id: 't1', priority: 1.5 }],
    ['pulse_add_download', { url: '' }],
    ['pulse_unknown_tool', {}]
  ]
  for (const [name, args] of invalidCalls) {
    const result = await service.call(name, args)
    assert.equal(result.isError, true, `${name} should fail`)
    assert.ok(result.text.length > 0)
  }

  const inverted = await service.call('pulse_get_usage', { from: 2000, to: 1000 })
  assert.match(inverted.text, /start time must not be after the end time/i)
})

test('createPulseMcpServer registers the same tools over MCP', async () => {
  const ctx = makeToolContext()
  const service = createPulseToolService(ctx)
  const server = createPulseMcpServer(ctx)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'pulse-test-client', version: '1.0.0' })
  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    const listed = await client.listTools()
    assert.deepEqual(
      listed.tools.map((tool) => tool.name),
      service.names
    )
    const called = await client.callTool({
      name: 'pulse_get_status',
      arguments: { format: 'json' }
    })
    assert.notEqual(called.isError, true)
    const content = called.content as Array<{ type: string; text?: string }>
    assert.equal(content[0]?.type, 'text')
    const parsed = JSON.parse(content[0]?.text || '{}')
    assert.equal(parsed.app.name, 'Pulse')
  } finally {
    await client.close().catch(() => undefined)
    await server.close().catch(() => undefined)
  }
})

test('pulse_get_status returns counts, speeds and booleans without paths or secrets', async () => {
  const manager = new FakeMcpManager()
  const ctx = makeToolContext(manager)
  const service = createPulseToolService(ctx)
  const result = await service.call('pulse_get_status', { format: 'json' })
  const status = parseJson(result)

  assert.deepEqual(status.app, { name: 'Pulse', version: '1.0.84', platform: 'win32' })
  assert.deepEqual(status.counts, {
    queued: 0,
    scheduled: 0,
    connecting: 0,
    downloading: 1,
    paused: 1,
    verifying: 0,
    completed: 1,
    error: 1,
    canceled: 0
  })
  assert.deepEqual(status.totals, {
    downloaded: 987654,
    active: 1,
    queued: 1,
    completed: 1
  })
  assert.deepEqual(status.speeds, { down: 1234, up: 99 })
  assert.deepEqual(status.tools, { ytdlp: true, ffmpeg: false })
  assert.deepEqual(status.browser, { enabled: true, running: true })
  assert.deepEqual(status.mcp, { running: true, allowDeleteFiles: false })

  assertNoSentinels(result.text)
  for (const hidden of ['SENTINEL_MCP_TOKEN', 'SENTINEL_DOWNLOAD_DIR', 'SENTINEL_TOOL_PATH', '"settings"', 'downloadDir', 'mcpToken']) {
    assert.equal(result.text.includes(hidden), false, `status leaked ${hidden}`)
  }

  manager.settingsValue = makeSettings({ mcpAllowDeleteFiles: true })
  const updated = parseJson(await service.call('pulse_get_status', { format: 'json' }))
  assert.equal(updated.mcp.allowDeleteFiles, true)

  const markdown = await service.call('pulse_get_status', {})
  assert.equal(markdown.isError, false)
  assert.match(markdown.text, /^# Pulse status/)
  assert.match(markdown.text, /yt-dlp/)
  assertNoSentinels(markdown.text)
})

test('pulse_list_downloads filters, preserves order, paginates and renders Markdown and JSON', async () => {
  const manager = new FakeMcpManager()
  const service = createPulseToolService(makeToolContext(manager))

  const firstPage = parseJson(
    await service.call('pulse_list_downloads', { format: 'json', limit: 2, offset: 0 })
  )
  assert.equal(firstPage.total, 4)
  assert.equal(firstPage.limit, 2)
  assert.equal(firstPage.offset, 0)
  assert.equal(firstPage.hasMore, true)
  assert.equal(firstPage.nextOffset, 2)
  assert.deepEqual(
    firstPage.items.map((task: { id: string }) => task.id),
    ['t2', 't1']
  )
  assert.equal(firstPage.items[1].name, 'Alpha Movie')
  assert.equal(firstPage.items[1].progress, 0.4)
  assert.equal(firstPage.items[0].progress, 1)
  assertNoSentinels(firstPage)

  const secondPage = parseJson(
    await service.call('pulse_list_downloads', { format: 'json', limit: 2, offset: 2 })
  )
  assert.deepEqual(
    secondPage.items.map((task: { id: string }) => task.id),
    ['t4', 't3']
  )
  assert.equal(secondPage.hasMore, false)
  assert.equal(secondPage.nextOffset, null)

  const byStatus = parseJson(
    await service.call('pulse_list_downloads', { format: 'json', status: 'downloading' })
  )
  assert.deepEqual(
    byStatus.items.map((task: { id: string }) => task.id),
    ['t1']
  )

  const byKind = parseJson(
    await service.call('pulse_list_downloads', { format: 'json', kind: 'youtube' })
  )
  assert.deepEqual(
    byKind.items.map((task: { id: string }) => task.id),
    ['t2']
  )

  const byQueue = parseJson(
    await service.call('pulse_list_downloads', { format: 'json', queueId: 'night' })
  )
  assert.deepEqual(
    byQueue.items.map((task: { id: string }) => task.id),
    ['t2', 't3']
  )

  const byName = parseJson(
    await service.call('pulse_list_downloads', { format: 'json', query: 'ALPHA' })
  )
  assert.deepEqual(
    byName.items.map((task: { id: string }) => task.id),
    ['t1']
  )
  const byFileName = parseJson(
    await service.call('pulse_list_downloads', { format: 'json', query: 'beta.MP3' })
  )
  assert.deepEqual(
    byFileName.items.map((task: { id: string }) => task.id),
    ['t2']
  )
  const byId = parseJson(
    await service.call('pulse_list_downloads', { format: 'json', query: 'T4' })
  )
  assert.deepEqual(
    byId.items.map((task: { id: string }) => task.id),
    ['t4']
  )

  const markdown = await service.call('pulse_list_downloads', { limit: 2 })
  assert.equal(markdown.isError, false)
  assert.match(markdown.text, /^# Downloads/)
  assert.match(markdown.text, /Beta Song/)
  assert.match(markdown.text, /Alpha Movie/)
  assert.match(markdown.text, /offset 2/i)
  assert.equal(markdown.text.includes('Delta Lesson'), false)
  assertNoSentinels(markdown.text)
})

test('pulse_get_download returns the safe detail projection and fails for unknown ids', async () => {
  const manager = new FakeMcpManager()
  const service = createPulseToolService(makeToolContext(manager))
  const detail = parseJson(await service.call('pulse_get_download', { id: 't1', format: 'json' }))
  assert.equal(detail.id, 't1')
  assert.equal(detail.fileName, 'alpha.mkv')
  assert.equal(detail.url, 'https://files.example.test/archive.zip')
  assert.equal('headers' in detail, false)
  assert.equal('cookieJar' in detail, false)
  assertNoSentinels(detail)

  const lms = parseJson(await service.call('pulse_get_download', { id: 't4', format: 'json' }))
  assert.equal(lms.lms.pageUrl.includes('token='), false)
  assert.equal('streamUrl' in lms.lms, false)
  assertNoSentinels(lms)

  const markdown = await service.call('pulse_get_download', { id: 't1' })
  assert.equal(markdown.isError, false)
  assert.match(markdown.text, /Alpha Movie/)
  assertNoSentinels(markdown.text)

  const missing = await service.call('pulse_get_download', { id: 'missing-id', format: 'json' })
  expectError(missing, /not found/i)
})

test('pulse_list_queues reports default queue, schedules, limits and task counts', async () => {
  const manager = new FakeMcpManager()
  const service = createPulseToolService(makeToolContext(manager))
  const result = parseJson(await service.call('pulse_list_queues', { format: 'json' }))
  assert.equal(result.defaultQueueId, 'default')
  assert.equal(result.total, 2)
  assert.equal(result.limit, 20)
  assert.equal(result.offset, 0)
  assert.equal(result.hasMore, false)
  assert.equal(result.nextOffset, null)
  assert.deepEqual(result.items, [
    {
      id: 'default',
      name: '',
      enabled: true,
      schedule: 'always',
      days: [0, 1, 2, 3, 4, 5, 6],
      start: '00:00',
      end: '23:59',
      maxConcurrent: 0,
      order: 0,
      taskCount: 2,
      activeTaskCount: 1
    },
    {
      id: 'night',
      name: 'Night',
      enabled: true,
      schedule: 'window',
      days: [1, 2, 3, 4, 5],
      start: '01:00',
      end: '06:00',
      maxConcurrent: 2,
      order: 1,
      taskCount: 2,
      activeTaskCount: 0
    }
  ])

  const paged = parseJson(
    await service.call('pulse_list_queues', { format: 'json', limit: 1, offset: 1 })
  )
  assert.equal(paged.items.length, 1)
  assert.equal(paged.items[0].id, 'night')
  assert.equal(paged.hasMore, false)
  assert.equal(paged.nextOffset, null)

  const markdown = await service.call('pulse_list_queues', {})
  assert.equal(markdown.isError, false)
  assert.match(markdown.text, /^# Queues/)
  assert.match(markdown.text, /Night/)
  assert.match(markdown.text, /default/)
})

test('pulse_get_usage defaults to the last 24 hours', async () => {
  const now = Date.now()
  const recent = {
    t: now - 60_000,
    down: 1000,
    up: 100,
    kinds: { http: { down: 1000, up: 100 } },
    categories: { video: { down: 1000, up: 0 } },
    hosts: { 'recent.test': { down: 1000, up: 100 } },
    tasks: {}
  }
  const old = {
    t: now - 48 * 60 * 60 * 1000,
    down: 9999,
    up: 999,
    kinds: { http: { down: 9999, up: 999 } },
    categories: { other: { down: 9999, up: 999 } },
    hosts: { 'old.test': { down: 9999, up: 999 } },
    tasks: {}
  }
  const manager = new FakeMcpManager({
    usageValue: { generatedAt: now, hours: [recent, old], tasks: [] }
  })
  const service = createPulseToolService(makeToolContext(manager))
  const before = Date.now()
  const result = parseJson(await service.call('pulse_get_usage', { format: 'json' }))
  const after = Date.now()
  assert.ok(result.to >= before && result.to <= after)
  assert.equal(result.from, result.to - 24 * 60 * 60 * 1000)
  assert.deepEqual(result.totals, { down: 1000, up: 100 })
  assert.deepEqual(result.kinds, { http: { down: 1000, up: 100 } })
  assert.deepEqual(result.categories, { video: { down: 1000, up: 0 } })
  assert.deepEqual(result.hosts, { 'recent.test': { down: 1000, up: 100 } })
  assert.equal(result.hostsTruncated, false)
  assert.deepEqual(result.tasks, {
    items: [],
    total: 0,
    limit: 20,
    offset: 0,
    hasMore: false,
    nextOffset: null
  })
})

test('pulse_get_usage aggregates explicit ranges, caps hosts and paginates tasks', async () => {
  const hosts: Record<string, { down: number; up: number }> = {}
  for (let i = 1; i <= 21; i++) hosts[`h${i}.test`] = { down: i, up: 0 }
  const hours: UsageHour[] = [
    {
      t: 500,
      down: 999,
      up: 1,
      kinds: { http: { down: 999, up: 1 } },
      categories: { other: { down: 999, up: 1 } },
      hosts: { old: { down: 999, up: 1 } },
      tasks: { old: { down: 999, up: 1 } }
    },
    {
      t: 1000,
      down: 100,
      up: 10,
      kinds: { http: { down: 100, up: 10 } },
      categories: { video: { down: 100, up: 10 } },
      hosts,
      tasks: { t1: { down: 100, up: 10 } }
    },
    {
      t: 2000,
      down: 50,
      up: 5,
      kinds: { youtube: { down: 50, up: 5 } },
      categories: { audio: { down: 50, up: 5 } },
      hosts: { 'z.test': { down: 50, up: 5 } },
      tasks: { t1: { down: 25, up: 2 }, t2: { down: 50, up: 5 } }
    }
  ]
  const snapshot: UsageSnapshot = {
    generatedAt: 5000,
    hours,
    tasks: [
      {
        id: 't1',
        name: 'Alpha token=SENTINEL_USAGE_NAME',
        kind: 'http',
        host: 'h1.test',
        category: 'video',
        down: 0,
        up: 0,
        firstAt: 1000,
        lastAt: 2000
      },
      {
        id: 't2',
        name: 'Beta',
        kind: 'youtube',
        host: 'z.test',
        category: 'audio',
        down: 0,
        up: 0,
        firstAt: 2000,
        lastAt: 2000
      }
    ]
  }
  const manager = new FakeMcpManager({ usageValue: snapshot })
  const service = createPulseToolService(makeToolContext(manager))
  const result = parseJson(
    await service.call('pulse_get_usage', {
      format: 'json',
      from: 1000,
      to: 2000,
      limit: 1,
      offset: 0
    })
  )
  assert.equal(result.from, 1000)
  assert.equal(result.to, 2000)
  assert.deepEqual(result.totals, { down: 150, up: 15 })
  assert.deepEqual(result.kinds, {
    http: { down: 100, up: 10 },
    youtube: { down: 50, up: 5 }
  })
  assert.deepEqual(result.categories, {
    video: { down: 100, up: 10 },
    audio: { down: 50, up: 5 }
  })
  assert.equal(result.hostsTruncated, true)
  assert.equal(Object.keys(result.hosts).length, 20)
  assert.equal(Object.keys(result.hosts)[0], 'z.test')
  assert.equal('h21.test' in result.hosts, true)
  assert.equal('h2.test' in result.hosts, false)
  assert.equal('h1.test' in result.hosts, false)
  assert.equal(result.tasks.total, 2)
  assert.equal(result.tasks.limit, 1)
  assert.equal(result.tasks.offset, 0)
  assert.equal(result.tasks.hasMore, true)
  assert.equal(result.tasks.nextOffset, 1)
  assert.equal(result.tasks.items[0].id, 't1')
  assert.equal(result.tasks.items[0].down, 125)
  assert.equal(result.tasks.items[0].up, 12)
  assert.equal(result.tasks.items[0].name.includes('SENTINEL_USAGE_NAME'), false)
  assertNoSentinels(result)

  const pageTwo = parseJson(
    await service.call('pulse_get_usage', {
      format: 'json',
      from: 1000,
      to: 2000,
      limit: 1,
      offset: 1,
      includeTasks: true
    })
  )
  assert.equal(pageTwo.tasks.items[0].id, 't2')
  assert.equal(pageTwo.tasks.hasMore, false)
  assert.equal(pageTwo.tasks.nextOffset, null)

  const noTasks = parseJson(
    await service.call('pulse_get_usage', {
      format: 'json',
      from: 1000,
      to: 2000,
      includeTasks: false
    })
  )
  assert.equal(noTasks.tasks, null)

  const markdown = await service.call('pulse_get_usage', {
    from: 1000,
    to: 2000,
    limit: 1
  })
  assert.equal(markdown.isError, false)
  assert.match(markdown.text, /^# Usage/)
  assert.match(markdown.text, /Alpha/)
  assert.match(markdown.text, /offset 1/i)
  assertNoSentinels(markdown.text)

  expectError(
    await service.call('pulse_get_usage', { format: 'json', from: 2000, to: 1000 }),
    /start time must not be after the end time/i
  )
})

test('pulse_probe_url handles direct, video, manifest and magnet URLs safely', async () => {
  const manager = new FakeMcpManager({
    probeResult: makeDirectProbe(),
    youtubeProbeResult: makeYoutubeProbe()
  })
  const service = createPulseToolService(makeToolContext(manager))

  const direct = parseJson(
    await service.call('pulse_probe_url', {
      format: 'json',
      url: 'https://files.example.test/archive.zip?token=SENTINEL_TASK_URL'
    })
  )
  assert.deepEqual(direct, {
    kind: 'http',
    url: 'https://files.example.test/archive.zip',
    fileName: 'archive.zip',
    size: 1234,
    resumable: true,
    contentType: 'application/zip'
  })
  assertNoSentinels(direct)

  const video = parseJson(
    await service.call('pulse_probe_url', {
      format: 'json',
      url: 'https://www.youtube.com/watch?v=abc123'
    })
  )
  assert.equal(video.kind, 'video')
  assert.equal(video.title, 'Clip Title')
  assert.equal(video.formats[0].selector, '137+140')
  assert.equal('thumbnail' in video, false)
  assertNoSentinels(video)

  manager.youtubeProbeResult = makeYoutubeProbe({
    url: 'https://cdn.example.test/master.m3u8?token=SENTINEL_TASK_URL',
    title: 'Master Manifest',
    vod: true,
    manifest: 'hls'
  })
  const manifest = parseJson(
    await service.call('pulse_probe_url', {
      format: 'json',
      url: 'https://cdn.example.test/master.m3u8?token=SENTINEL_TASK_URL'
    })
  )
  assert.equal(manifest.kind, 'manifest')
  assert.equal(manifest.manifest, 'hls')
  assert.equal(manifest.url, 'https://cdn.example.test/master.m3u8')
  assertNoSentinels(manifest)

  const magnet = parseJson(
    await service.call('pulse_probe_url', {
      format: 'json',
      url: `magnet:?xt=urn:btih:${'b'.repeat(40)}&dn=Movie&tr=https://tracker.example.test/SENTINEL_MAGNET_TRACKER`
    })
  )
  assert.deepEqual(magnet, {
    kind: 'torrent',
    infoHash: 'b'.repeat(40),
    displayName: 'Movie'
  })
  assert.equal(manager.probeCalls.length, 1)
  assert.equal(manager.youtubeProbeCalls.length, 2)
  assert.equal(manager.lmsProbeCalls.length, 0)

  const directMarkdown = await service.call('pulse_probe_url', {
    url: 'https://files.example.test/archive.zip?token=SENTINEL_TASK_URL'
  })
  assert.equal(directMarkdown.isError, false)
  assert.match(directMarkdown.text, /archive\.zip/)
  assertNoSentinels(directMarkdown.text)
})

test('pulse_probe_url returns actionable LMS results and rejects unsafe inputs', async () => {
  const manager = new FakeMcpManager({ lmsProbeResult: makeLmsReady() })
  const service = createPulseToolService(makeToolContext(manager))
  const classinoUrl =
    'https://panel.classino.com/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video?token=SENTINEL_LMS_PAGE'

  const ready = parseJson(
    await service.call('pulse_probe_url', { format: 'json', url: classinoUrl })
  )
  assert.equal(ready.kind, 'lms')
  assert.equal(ready.status, 'ready')
  assert.equal(ready.qualities.length, 2)
  assert.equal(ready.pageUrl.includes('token='), false)
  assertNoSentinels(ready)

  manager.lmsProbeResult = {
    status: 'auth-required',
    profileId: 'classino',
    profileName: 'Classino',
    host: 'panel.classino.com',
    reason: 'missing-account',
    message: 'Sign in at https://panel.classino.com/login?token=SENTINEL_LMS_PAGE'
  }
  const auth = parseJson(
    await service.call('pulse_probe_url', { format: 'json', url: classinoUrl })
  )
  assert.equal(auth.kind, 'lms')
  assert.equal(auth.status, 'auth-required')
  assert.match(auth.nextStep, /Settings > Accounts/)
  assertNoSentinels(auth)

  manager.lmsProbeResult = {
    status: 'capture-required',
    host: 'lms.example.test',
    pageUrl: 'https://lms.example.test/lessons/abcd?token=SENTINEL_LMS_PAGE',
    message: 'Play the lesson with the extension.'
  }
  const capture = parseJson(
    await service.call('pulse_probe_url', {
      format: 'json',
      url: 'https://lms.example.test/lessons/abcd/video?token=SENTINEL_LMS_PAGE'
    })
  )
  assert.equal(capture.kind, 'lms')
  assert.equal(capture.status, 'capture-required')
  assert.match(capture.nextStep, /browser extension/i)
  assertNoSentinels(capture)

  const probeCallCount = manager.probeCalls.length
  const ftp = await service.call('pulse_probe_url', {
    format: 'json',
    url: 'ftp://ftp.example.test/file.zip'
  })
  expectError(ftp, /FTP and FTPS links are not supported over MCP/)
  const credentials = await service.call('pulse_probe_url', {
    format: 'json',
    url: 'https://user:pass@example.test/file.zip'
  })
  expectError(credentials, /embedded credentials/)
  assert.equal(manager.probeCalls.length, probeCallCount)

  manager.probeResult = new Error(
    'Probe failed at https://files.example.test/a?token=SENTINEL_PROBE_ERROR'
  )
  const failed = await service.call('pulse_probe_url', {
    format: 'json',
    url: 'https://files.example.test/a'
  })
  expectError(failed, /Probe failed/)
  for (const sentinel of SENTINELS) {
    assert.equal(failed.text.includes(sentinel), false, `probe error leaked ${sentinel}`)
  }
})

test('tool call results never expose raw task or probe secrets in errors', async () => {
  const manager = new FakeMcpManager()
  manager.probeResult = new Error(
    'GET https://user:pass@files.example.test/a?token=SENTINEL_PROBE_ERROR Authorization: Bearer SENTINEL_PROBE_HEADER'
  )
  const service = createPulseToolService(makeToolContext(manager))
  const result = await service.call('pulse_probe_url', {
    format: 'json',
    url: 'https://files.example.test/a'
  })
  assert.equal(result.isError, true)
  for (const secret of ['SENTINEL_PROBE_ERROR', 'SENTINEL_PROBE_HEADER', 'pass@']) {
    assert.equal(result.text.includes(secret), false, `error leaked ${secret}`)
  }
  assert.match(result.text, /https:\/\/files\.example\.test\/a/)
})

test('mutation tools validate task state for pause, resume, cancel and retry', async () => {
  for (const status of ['queued', 'connecting', 'downloading', 'verifying'] as const) {
    const manager = managerWithTask({ status })
    const result = parseJson(
      await createPulseToolService(makeToolContext(manager)).call('pulse_pause_download', {
        id: 'm1',
        format: 'json'
      })
    )
    assert.equal(result.changed, true)
    assert.equal(result.task.id, 'm1')
    assert.equal(result.task.status, 'paused')
    assert.deepEqual(manager.pausedIds, ['m1'])
  }

  for (const status of ['paused', 'completed', 'error', 'canceled', 'scheduled'] as const) {
    const manager = managerWithTask({ status })
    const result = await createPulseToolService(makeToolContext(manager)).call(
      'pulse_pause_download',
      { id: 'm1', format: 'json' }
    )
    if (status === 'paused') {
      const parsed = parseJson(result)
      assert.equal(parsed.changed, false)
      assert.equal(parsed.task.status, 'paused')
      assert.deepEqual(manager.pausedIds, [])
    } else {
      expectError(result, /cannot pause/i)
      assert.ok(result.text.includes(status), `missing status ${status}: ${result.text}`)
      assert.deepEqual(manager.pausedIds, [])
    }
  }

  for (const status of ['paused', 'error', 'canceled', 'scheduled'] as const) {
    const manager = managerWithTask({ status })
    const result = parseJson(
      await createPulseToolService(makeToolContext(manager)).call('pulse_resume_download', {
        id: 'm1',
        format: 'json'
      })
    )
    assert.equal(result.changed, true)
    assert.equal(result.task.status, 'queued')
    assert.deepEqual(manager.resumedIds, ['m1'])
  }

  {
    const manager = managerWithTask({ status: 'error', syncNeedsFreshLink: true })
    const result = await createPulseToolService(makeToolContext(manager)).call(
      'pulse_resume_download',
      { id: 'm1', format: 'json' }
    )
    expectError(result, /fresh link/i)
    assert.deepEqual(manager.resumedIds, [])
  }

  for (const status of ['queued', 'connecting', 'downloading', 'verifying', 'completed'] as const) {
    const manager = managerWithTask({ status })
    const result = await createPulseToolService(makeToolContext(manager)).call(
      'pulse_resume_download',
      { id: 'm1', format: 'json' }
    )
    if (status === 'completed') {
      expectError(result, /completed/i)
    } else {
      expectError(result, /changed: false/i)
      assert.ok(result.text.includes(status), `missing status ${status}: ${result.text}`)
    }
    assert.deepEqual(manager.resumedIds, [])
  }

  for (const status of ['queued', 'scheduled', 'connecting', 'downloading', 'verifying'] as const) {
    const manager = managerWithTask({ status })
    const result = parseJson(
      await createPulseToolService(makeToolContext(manager)).call('pulse_cancel_download', {
        id: 'm1',
        format: 'json'
      })
    )
    assert.equal(result.changed, true)
    assert.equal(result.task.status, 'paused')
    assert.deepEqual(manager.canceledIds, ['m1'])
  }

  for (const status of ['paused', 'completed', 'error', 'canceled'] as const) {
    const manager = managerWithTask({ status })
    const result = await createPulseToolService(makeToolContext(manager)).call(
      'pulse_cancel_download',
      { id: 'm1', format: 'json' }
    )
    expectError(result, /cannot cancel/i)
    assert.ok(result.text.includes(status), `missing status ${status}: ${result.text}`)
    assert.deepEqual(manager.canceledIds, [])
  }

  for (const status of ['error', 'canceled'] as const) {
    const manager = managerWithTask({ status })
    const result = parseJson(
      await createPulseToolService(makeToolContext(manager)).call('pulse_retry_download', {
        id: 'm1',
        format: 'json'
      })
    )
    assert.equal(result.changed, true)
    assert.equal(result.task.status, 'queued')
    assert.deepEqual(manager.retriedIds, ['m1'])
  }

  {
    const manager = managerWithTask({ status: 'error', syncNeedsFreshLink: true })
    const result = await createPulseToolService(makeToolContext(manager)).call(
      'pulse_retry_download',
      { id: 'm1', format: 'json' }
    )
    expectError(result, /fresh link/i)
    assert.deepEqual(manager.retriedIds, [])
  }

  for (const status of [
    'paused',
    'queued',
    'connecting',
    'downloading',
    'verifying',
    'scheduled',
    'completed'
  ] as const) {
    const manager = managerWithTask({ status })
    const result = await createPulseToolService(makeToolContext(manager)).call(
      'pulse_retry_download',
      { id: 'm1', format: 'json' }
    )
    expectError(result, /retry/i)
    assert.ok(result.text.includes(status), `missing status ${status}: ${result.text}`)
    assert.deepEqual(manager.retriedIds, [])
  }
})

test('pulse_remove_download gates file deletion behind the MCP setting', async () => {
  {
    const manager = new FakeMcpManager({ tasks: [makeTask({ id: 't1' })] })
    const service = createPulseToolService(makeToolContext(manager))
    const result = parseJson(
      await service.call('pulse_remove_download', { id: 't1', format: 'json' })
    )
    assert.deepEqual(result, { id: 't1', removed: true, deleteFiles: false })
    assert.deepEqual(manager.removedCalls, [{ id: 't1', deleteFile: false }])
    assert.equal(manager.get('t1'), undefined)
  }

  {
    const manager = new FakeMcpManager({ tasks: [makeTask({ id: 't1' })] })
    const service = createPulseToolService(makeToolContext(manager))
    const denied = await service.call('pulse_remove_download', {
      id: 't1',
      deleteFiles: true,
      format: 'json'
    })
    expectError(denied, /Settings > MCP/)
    assert.deepEqual(manager.removedCalls, [])
    assert.ok(manager.get('t1'))
  }

  {
    const manager = new FakeMcpManager({ tasks: [makeTask({ id: 't1' })] })
    manager.settingsValue = makeSettings({ mcpAllowDeleteFiles: true })
    const service = createPulseToolService(makeToolContext(manager))
    const result = parseJson(
      await service.call('pulse_remove_download', {
        id: 't1',
        deleteFiles: true,
        format: 'json'
      })
    )
    assert.deepEqual(result, { id: 't1', removed: true, deleteFiles: true })
    assert.deepEqual(manager.removedCalls, [{ id: 't1', deleteFile: true }])
  }

  {
    const manager = new FakeMcpManager({ tasks: [makeTask({ id: 't1' })] })
    manager.settingsValue = makeSettings({ mcpAllowDeleteFiles: true })
    const result = await createPulseToolService(makeToolContext(manager)).call(
      'pulse_remove_download',
      { id: 'missing', deleteFiles: true, format: 'json' }
    )
    expectError(result, /not found/i)
    assert.deepEqual(manager.removedCalls, [])
  }

  {
    const manager = new FakeMcpManager({ tasks: [makeTask({ id: 't1' })] })
    const markdown = await createPulseToolService(makeToolContext(manager)).call(
      'pulse_remove_download',
      { id: 't1' }
    )
    assert.equal(markdown.isError, false, markdown.text)
    assert.match(markdown.text, /Download removed/i)
    assertNoSentinels(markdown.text)
  }
})

test('queue and priority tools validate targets and report changed flags', async () => {
  const manager = new FakeMcpManager()
  const service = createPulseToolService(makeToolContext(manager))

  expectError(
    await service.call('pulse_set_download_queue', {
      id: 'missing',
      queueId: 'night',
      format: 'json'
    }),
    /not found/i
  )
  assert.equal(manager.queueMoves.length, 0)

  expectError(
    await service.call('pulse_set_download_queue', {
      id: 't1',
      queueId: 'ghost',
      format: 'json'
    }),
    /queue not found/i
  )
  assert.equal(manager.queueMoves.length, 0)

  const moved = parseJson(
    await service.call('pulse_set_download_queue', {
      id: 't1',
      queueId: 'night',
      format: 'json'
    })
  )
  assert.equal(moved.changed, true)
  assert.equal(moved.task.id, 't1')
  assert.equal(moved.task.queueId, 'night')
  assert.deepEqual(manager.queueMoves, [{ ids: ['t1'], queueId: 'night' }])
  assertNoSentinels(moved)

  const same = parseJson(
    await service.call('pulse_set_download_queue', {
      id: 't1',
      queueId: 'night',
      format: 'json'
    })
  )
  assert.equal(same.changed, false)
  assert.equal(same.task.queueId, 'night')

  const queueMarkdown = await service.call('pulse_set_download_queue', {
    id: 't2',
    queueId: 'default'
  })
  assert.equal(queueMarkdown.isError, false, queueMarkdown.text)
  assert.match(queueMarkdown.text, /queue/i)
  assertNoSentinels(queueMarkdown.text)

  expectError(
    await service.call('pulse_set_download_priority', {
      id: 'missing',
      priority: 1,
      format: 'json'
    }),
    /not found/i
  )
  assert.equal(manager.priorityChanges.length, 0)

  const priority = parseJson(
    await service.call('pulse_set_download_priority', {
      id: 't1',
      priority: -2,
      format: 'json'
    })
  )
  assert.equal(priority.changed, true)
  assert.equal(priority.task.priority, -2)
  assert.deepEqual(manager.priorityChanges, [{ id: 't1', priority: -2 }])
  assertNoSentinels(priority)

  const samePriority = parseJson(
    await service.call('pulse_set_download_priority', {
      id: 't1',
      priority: -2,
      format: 'json'
    })
  )
  assert.equal(samePriority.changed, false)
  assert.equal(samePriority.task.priority, -2)

  const priorityMarkdown = await service.call('pulse_set_download_priority', {
    id: 't2',
    priority: 1
  })
  assert.equal(priorityMarkdown.isError, false, priorityMarkdown.text)
  assert.match(priorityMarkdown.text, /priority/i)
  assertNoSentinels(priorityMarkdown.text)
})

test('pause, resume, cancel and retry render safe Markdown and JSON results', async () => {
  const scenarios = [
    { tool: 'pulse_pause_download', status: 'queued' as const },
    { tool: 'pulse_resume_download', status: 'paused' as const },
    { tool: 'pulse_cancel_download', status: 'downloading' as const },
    { tool: 'pulse_retry_download', status: 'error' as const }
  ]
  for (const scenario of scenarios) {
    for (const format of ['json', 'markdown'] as const) {
      const manager = managerWithTask({ status: scenario.status })
      const result = await createPulseToolService(makeToolContext(manager)).call(scenario.tool, {
        id: 'm1',
        format
      })
      assert.equal(result.isError, false, result.text)
      assertNoSentinels(result.text)
      assert.match(result.text, /m1/)
      if (format === 'json') assert.equal(JSON.parse(result.text).changed, true)
    }
  }
})

test('pulse_add_download validates queues and magnet inputs', async () => {
  const magnet = `magnet:?xt=urn:btih:${'c'.repeat(40)}&dn=Movie&tr=https://tracker.example.test/SENTINEL_MAGNET_TRACKER`
  const manager = new FakeMcpManager({
    addResult: makeTask({
      id: 'added-magnet',
      kind: 'torrent',
      name: 'Movie',
      status: 'queued',
      queueId: 'night'
    })
  })
  const service = createPulseToolService(makeToolContext(manager))

  expectError(
    await service.call('pulse_add_download', {
      url: 'https://files.example.test/archive.zip',
      queueId: 'ghost',
      format: 'json'
    }),
    /queue not found/i
  )
  assert.equal(manager.probeCalls.length, 0)
  assert.equal(manager.addedInputs.length, 0)

  expectError(
    await service.call('pulse_add_download', { url: magnet, queueId: 'ghost', format: 'json' }),
    /queue not found/i
  )
  assert.equal(manager.addedInputs.length, 0)

  expectError(
    await service.call('pulse_add_download', { url: magnet, formatId: '140', format: 'json' }),
    /Magnet.*formatId|formatId.*magnet/i
  )
  expectError(
    await service.call('pulse_add_download', { url: magnet, fileName: 'x.mp4', format: 'json' }),
    /fileName/i
  )
  assert.equal(manager.addedInputs.length, 0)

  const added = parseJson(
    await service.call('pulse_add_download', {
      url: magnet,
      queueId: 'night',
      start: false,
      format: 'json'
    })
  )
  assert.equal(added.changed, true)
  assert.equal(added.task.id, 'added-magnet')
  assert.equal(added.task.kind, 'torrent')
  assert.equal(added.selectedOption, null)
  assert.deepEqual(added.probe, {
    kind: 'torrent',
    infoHash: 'c'.repeat(40),
    displayName: 'Movie'
  })
  assertNoSentinels(added)
  assert.deepEqual(manager.addedInputs[0], { url: magnet, queueId: 'night', start: false })

  parseJson(await service.call('pulse_add_download', { url: magnet, format: 'json' }))
  assert.equal(manager.addedInputs[1].start, true)
  assert.equal('queueId' in manager.addedInputs[1], false)

  const markdown = await service.call('pulse_add_download', { url: magnet })
  assert.equal(markdown.isError, false, markdown.text)
  assert.match(markdown.text, /Download added/i)
  assertNoSentinels(markdown.text)
  assert.equal(markdown.text.includes('SENTINEL_MAGNET_TRACKER'), false)
})

test('pulse_add_download probes direct URLs and adds with safe file metadata', async () => {
  const url = 'https://files.example.test/archive.zip?token=SENTINEL_TASK_URL'
  const manager = new FakeMcpManager({
    addResult: makeTask({ id: 'added-http', kind: 'http', status: 'queued' }),
    probeResult: makeDirectProbe()
  })
  const service = createPulseToolService(makeToolContext(manager))

  const added = parseJson(await service.call('pulse_add_download', { url, format: 'json' }))
  assert.equal(added.changed, true)
  assert.equal(added.task.id, 'added-http')
  assert.equal(added.selectedOption, null)
  assert.deepEqual(added.probe, {
    kind: 'http',
    url: 'https://files.example.test/archive.zip',
    fileName: 'archive.zip',
    size: 1234,
    resumable: true,
    contentType: 'application/zip'
  })
  assert.deepEqual(manager.probeCalls, [url])
  assert.deepEqual(manager.addedInputs[0], {
    url,
    kind: 'http',
    fileName: 'archive.zip',
    start: true
  })
  assertNoSentinels(added)

  const custom = parseJson(
    await service.call('pulse_add_download', {
      url,
      fileName: 'picked.bin',
      queueId: 'night',
      start: false,
      format: 'json'
    })
  )
  assert.equal(custom.changed, true)
  assert.deepEqual(manager.addedInputs[1], {
    url,
    kind: 'http',
    fileName: 'picked.bin',
    queueId: 'night',
    start: false
  })

  manager.probeResult = new Error(
    'Probe failed at https://files.example.test/a?token=SENTINEL_PROBE_ERROR'
  )
  const failed = await service.call('pulse_add_download', {
    url: 'https://files.example.test/a',
    format: 'json'
  })
  expectError(failed, /Probe failed/)
  assertNoSentinels(failed.text)
  assert.equal(manager.addedInputs.length, 2)

  manager.probeResult = makeDirectProbe()
  const markdown = await service.call('pulse_add_download', { url })
  assert.equal(markdown.isError, false, markdown.text)
  assert.match(markdown.text, /Download added/i)
  assertNoSentinels(markdown.text)
})

test('pulse_add_download rejects unsupported links before probing', async () => {
  const manager = new FakeMcpManager()
  const service = createPulseToolService(makeToolContext(manager))
  const cases: Array<[string, RegExp]> = [
    ['ftp://ftp.example.test/file.zip', /FTP and FTPS links are not supported over MCP/],
    ['ftps://ftp.example.test/file.zip', /FTP and FTPS links are not supported over MCP/],
    ['file:///tmp/file.zip', /Unsupported URL scheme/],
    ['https://user:SENTINEL_TASK_URL@example.test/file.zip', /embedded credentials/i],
    ['not a url', /valid URL/i]
  ]
  for (const [url, pattern] of cases) {
    const result = await service.call('pulse_add_download', { url, format: 'json' })
    expectError(result, pattern)
    assertNoSentinels(result.text)
  }
  assert.equal(manager.probeCalls.length, 0)
  assert.equal(manager.youtubeProbeCalls.length, 0)
  assert.equal(manager.lmsProbeCalls.length, 0)
  assert.equal(manager.addedInputs.length, 0)
})

test('pulse_add_download selects video and manifest formats safely', async () => {
  const formats = [
    { id: '136', label: '720p', selector: '136+140', height: 720, ext: 'mp4', audioOnly: false },
    { id: '137', label: '1080p', selector: '137+140', height: 1080, ext: 'mp4', audioOnly: false },
    { id: '140', label: 'Audio', selector: '140', height: 0, ext: 'm4a', audioOnly: true },
    {
      id: 'mp3',
      label: 'Audio MP3',
      selector: 'bestaudio[ext=mp3]',
      height: 0,
      ext: 'mp3',
      audioOnly: true
    }
  ]
  const url = 'https://www.youtube.com/watch?v=abc123&token=SENTINEL_TASK_URL'
  const manager = new FakeMcpManager({
    addResult: makeTask({
      id: 'added-video',
      kind: 'youtube',
      name: 'Clip Title',
      fileName: 'Clip Title.mp4',
      status: 'queued'
    }),
    youtubeProbeResult: makeYoutubeProbe({ formats })
  })
  const service = createPulseToolService(makeToolContext(manager))

  const added = parseJson(await service.call('pulse_add_download', { url, format: 'json' }))
  assert.equal(added.changed, true)
  assert.equal(added.task.id, 'added-video')
  assert.deepEqual(added.selectedOption, { id: '137', label: '1080p' })
  assert.equal(added.probe.kind, 'video')
  assert.equal(added.probe.title, 'Clip Title')
  assert.equal(added.probe.url, 'https://www.youtube.com/watch')
  assert.equal('thumbnail' in added.probe, false)
  assertNoSentinels(added)
  assert.deepEqual(manager.youtubeProbeCalls, [url])
  assert.deepEqual(manager.addedInputs[0], {
    url,
    kind: 'youtube',
    title: 'Clip Title',
    start: true,
    youtube: {
      selector: '137+140',
      quality: '1080p',
      audioOnly: false,
      subtitles: false,
      thumbnail: false,
      videoId: 'abc123',
      duration: 95,
      uploader: 'Channel Name'
    }
  })

  const manifestUrl = 'https://cdn.example.test/master.m3u8?token=SENTINEL_TASK_URL'
  manager.youtubeProbeResult = makeYoutubeProbe({
    url: manifestUrl,
    title: 'Master Manifest',
    uploader: undefined,
    duration: undefined,
    vod: true,
    manifest: 'hls',
    formats: [
      { id: 'auto', label: 'Auto', selector: 'best', height: 0, ext: 'mp4', audioOnly: false }
    ]
  })
  const manifest = parseJson(
    await service.call('pulse_add_download', {
      url: manifestUrl,
      queueId: 'night',
      start: false,
      format: 'json'
    })
  )
  assert.equal(manifest.changed, true)
  assert.deepEqual(manifest.selectedOption, { id: 'auto', label: 'Auto' })
  assert.equal(manifest.probe.kind, 'manifest')
  assert.equal(manifest.probe.manifest, 'hls')
  assert.equal(manifest.probe.url, 'https://cdn.example.test/master.m3u8')
  assertNoSentinels(manifest)
  assert.deepEqual(manager.addedInputs[1], {
    url: manifestUrl,
    kind: 'vod',
    title: 'Master Manifest',
    queueId: 'night',
    start: false,
    youtube: {
      selector: 'best',
      quality: 'Auto',
      audioOnly: false,
      subtitles: false,
      thumbnail: false,
      vod: true,
      manifest: 'hls'
    }
  })

  manager.youtubeProbeResult = makeYoutubeProbe({ formats })
  const mp3 = parseJson(
    await service.call('pulse_add_download', { url, formatId: 'mp3', format: 'json' })
  )
  assert.deepEqual(mp3.selectedOption, { id: 'mp3', label: 'Audio MP3' })
  assert.equal(manager.addedInputs[2].youtube?.audioOnly, true)
  assert.equal(manager.addedInputs[2].youtube?.audioFormat, 'mp3')
  assert.equal(manager.addedInputs[2].youtube?.selector, 'bestaudio[ext=mp3]')

  const unknown = await service.call('pulse_add_download', {
    url,
    formatId: '999',
    format: 'json'
  })
  expectError(unknown, /Unknown formatId/i)
  assert.match(unknown.text, /999/)
  assert.match(unknown.text, /136/)
  assert.match(unknown.text, /137/)
  assert.equal(manager.addedInputs.length, 3)

  manager.youtubeProbeResult = makeYoutubeProbe({
    formats,
    isPlaylist: true,
    playlistCount: 2
  })
  const playlist = await service.call('pulse_add_download', { url, format: 'json' })
  expectError(playlist, /playlist/i)
  assert.equal(manager.addedInputs.length, 3)

  manager.youtubeProbeResult = new Error(
    'Video probe failed at https://www.youtube.com/watch?v=x&token=SENTINEL_PROBE_ERROR'
  )
  const failed = await service.call('pulse_add_download', { url, format: 'json' })
  expectError(failed, /Video probe failed/)
  assertNoSentinels(failed.text)
  assert.equal(manager.addedInputs.length, 3)

  manager.youtubeProbeResult = makeYoutubeProbe({ formats })
  const markdown = await service.call('pulse_add_download', { url })
  assert.equal(markdown.isError, false, markdown.text)
  assert.match(markdown.text, /Download added/i)
  assert.match(markdown.text, /Clip Title/)
  assertNoSentinels(markdown.text)
})

test('pulse_add_download handles LMS probes, quality selection and failures', async () => {
  const classinoUrl =
    'https://panel.classino.com/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video?token=SENTINEL_LMS_PAGE'
  const safeClassino =
    'https://panel.classino.com/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video'
  const manager = new FakeMcpManager({
    addResult: makeTask({
      id: 'added-lms',
      kind: 'lms',
      name: 'Lesson One',
      status: 'queued'
    }),
    lmsProbeResult: makeLmsReady()
  })
  const service = createPulseToolService(makeToolContext(manager))

  const ready = parseJson(
    await service.call('pulse_add_download', { url: classinoUrl, format: 'json' })
  )
  assert.equal(ready.changed, true)
  assert.equal(ready.task.id, 'added-lms')
  assert.deepEqual(ready.selectedOption, { id: '720', label: '720p' })
  assert.equal(ready.probe.kind, 'lms')
  assert.equal(ready.probe.status, 'ready')
  assert.equal(ready.probe.pageUrl, safeClassino)
  assertNoSentinels(ready)
  assert.deepEqual(manager.lmsProbeCalls, [classinoUrl])
  assert.deepEqual(manager.addedInputs[0], {
    url: classinoUrl,
    kind: 'lms',
    title: 'Lesson One',
    start: true,
    lms: {
      profileId: 'classino',
      pageUrl: safeClassino,
      host: 'panel.classino.com',
      resourceId: '12345678-1234-1234-1234-123456789abc',
      quality: '720',
      qualityLabel: '720p'
    }
  })

  const chosen = parseJson(
    await service.call('pulse_add_download', {
      url: classinoUrl,
      formatId: '1080',
      fileName: 'My Lesson.mp4',
      queueId: 'night',
      start: false,
      format: 'json'
    })
  )
  assert.deepEqual(chosen.selectedOption, { id: '1080', label: '1080p' })
  assert.deepEqual(manager.addedInputs[1], {
    url: classinoUrl,
    kind: 'lms',
    title: 'Lesson One',
    fileName: 'My Lesson',
    queueId: 'night',
    start: false,
    lms: {
      profileId: 'classino',
      pageUrl: safeClassino,
      host: 'panel.classino.com',
      resourceId: '12345678-1234-1234-1234-123456789abc',
      quality: '1080',
      qualityLabel: '1080p'
    }
  })

  const unknown = await service.call('pulse_add_download', {
    url: classinoUrl,
    formatId: '4k',
    format: 'json'
  })
  expectError(unknown, /Unknown formatId/i)
  assert.match(unknown.text, /4k/)
  assert.match(unknown.text, /720/)
  assert.match(unknown.text, /1080/)
  assert.equal(manager.addedInputs.length, 2)

  manager.lmsProbeResult = {
    status: 'auth-required',
    profileId: 'classino',
    profileName: 'Classino',
    host: 'panel.classino.com',
    reason: 'missing-account',
    message: 'Sign in at https://panel.classino.com/login?token=SENTINEL_LMS_PAGE'
  }
  const auth = await service.call('pulse_add_download', { url: classinoUrl, format: 'json' })
  expectError(auth, /Settings > Accounts/)
  assert.match(auth.text, /Sign in/)
  assertNoSentinels(auth.text)
  assert.equal(manager.addedInputs.length, 2)

  manager.lmsProbeResult = {
    status: 'capture-required',
    host: 'lms.example.test',
    pageUrl: 'https://lms.example.test/lessons/abcd?token=SENTINEL_LMS_PAGE',
    message:
      'Play the lesson in the browser at https://lms.example.test/lessons/abcd?token=SENTINEL_LMS_PAGE'
  }
  const capture = await service.call('pulse_add_download', {
    url: 'https://lms.example.test/lessons/abcd/video?token=SENTINEL_LMS_PAGE',
    format: 'json'
  })
  expectError(capture, /browser extension/i)
  assertNoSentinels(capture.text)
  assert.equal(manager.addedInputs.length, 2)

  manager.lmsProbeResult = {
    status: 'error',
    host: 'panel.classino.com',
    message: 'Course check failed at https://panel.classino.com/x?token=SENTINEL_LMS_PAGE'
  }
  const failed = await service.call('pulse_add_download', { url: classinoUrl, format: 'json' })
  expectError(failed, /Course check failed/)
  assertNoSentinels(failed.text)
  assert.equal(manager.addedInputs.length, 2)

  manager.lmsProbeResult = makeLmsReady()
  const markdown = await service.call('pulse_add_download', { url: classinoUrl })
  assert.equal(markdown.isError, false, markdown.text)
  assert.match(markdown.text, /Download added/i)
  assert.match(markdown.text, /Lesson One/)
  assertNoSentinels(markdown.text)
})
