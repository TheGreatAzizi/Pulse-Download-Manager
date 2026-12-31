import assert from 'node:assert/strict'
import test from 'node:test'
import { formatJson, markdownTable, paginate } from '../src/main/mcp/format.js'
import { aggregateUsage } from '../src/main/mcp/usage.js'
import { classifyMcpUrl } from '../src/main/mcp/classify.js'
import type { UsageHour, UsageSnapshot } from '../src/shared/types.js'

test('paginate clamps limits and offsets and reports the next offset', () => {
  const items = [1, 2, 3, 4, 5]
  const first = paginate(items, 2, 0)
  assert.deepEqual(first, {
    items: [1, 2],
    total: 5,
    limit: 2,
    offset: 0,
    hasMore: true,
    nextOffset: 2
  })
  const second = paginate(items, 2, 2)
  assert.deepEqual(second.items, [3, 4])
  assert.equal(second.nextOffset, 4)
  const last = paginate(items, 2, 4)
  assert.deepEqual(last.items, [5])
  assert.equal(last.hasMore, false)
  assert.equal(last.nextOffset, null)
  const beyond = paginate(items, 2, 20)
  assert.deepEqual(beyond.items, [])
  assert.equal(beyond.hasMore, false)
  assert.equal(beyond.nextOffset, null)

  const clampedLow = paginate(items, 0, -3)
  assert.equal(clampedLow.limit, 1)
  assert.equal(clampedLow.offset, 0)
  assert.deepEqual(clampedLow.items, [1])
  assert.equal(clampedLow.nextOffset, 1)

  const clampedHigh = paginate(items, 500, 2)
  assert.equal(clampedHigh.limit, 100)
  assert.deepEqual(clampedHigh.items, [3, 4, 5])

  const fallback = paginate(items, Number.NaN, Number.NaN)
  assert.equal(fallback.limit, 20)
  assert.equal(fallback.offset, 0)
})

test('markdownTable escapes pipes and newlines and pads cells', () => {
  const table = markdownTable(
    ['Name', 'Value'],
    [
      ['a|b', 'line1\nline2'],
      ['only']
    ]
  )
  const lines = table.split('\n')
  assert.equal(lines.length, 4)
  assert.match(lines[0], /^\| Name \| Value \|$/)
  assert.match(lines[1], /^\| --- \| --- \|$/)
  assert.match(lines[2], /a\\\|b/)
  assert.match(lines[2], /line1 line2/)
  assert.match(lines[3], /^\| only \|  \|$/)
  assert.equal(lines[2].includes('\r'), false)
})

test('formatJson pretty prints stable JSON without undefined properties', () => {
  const json = formatJson({
    z: 1,
    a: 2,
    skip: undefined,
    nested: { keep: true, drop: undefined },
    list: [1, undefined, 2]
  })
  assert.match(json, /^\{\n  "z": 1,/)
  const parsed = JSON.parse(json) as Record<string, unknown>
  assert.deepEqual(Object.keys(parsed), ['z', 'a', 'nested', 'list'])
  assert.deepEqual(parsed.nested, { keep: true })
  assert.deepEqual(parsed.list, [1, 2])
  assert.equal('skip' in parsed, false)
})

function hour(
  t: number,
  down: number,
  up: number,
  parts: Partial<Omit<UsageHour, 't' | 'down' | 'up'>> = {}
): UsageHour {
  return {
    t,
    down,
    up,
    kinds: parts.kinds || {},
    categories: parts.categories || {},
    hosts: parts.hosts || {},
    tasks: parts.tasks || {}
  }
}

function usageSnapshot(): UsageSnapshot {
  return {
    generatedAt: 5000,
    hours: [
      hour(500, 5, 1, { hosts: { 'old.test': { down: 5, up: 1 } }, tasks: { old: { down: 5, up: 1 } } }),
      hour(1000, 100, 10, {
        kinds: { http: { down: 100, up: 10 } },
        categories: { video: { down: 100, up: 0 } },
        hosts: { 'a.test': { down: 100, up: 10 } },
        tasks: { t1: { down: 100, up: 10 } }
      }),
      hour(2000, 200, 20, {
        kinds: { http: { down: 50, up: 5 }, torrent: { down: 150, up: 15 } },
        categories: { video: { down: 50, up: 5 }, other: { down: 150, up: 15 } },
        hosts: { 'b.test': { down: 200, up: 20 } },
        tasks: { t1: { down: 150, up: 15 }, t2: { down: 50, up: 5 } }
      }),
      hour(3000, 300, 30, {
        kinds: { youtube: { down: 300, up: 30 } },
        categories: { audio: { down: 300, up: 30 } },
        hosts: { 'c.test': { down: 300, up: 30 } },
        tasks: { t3: { down: 300, up: 30 } }
      })
    ],
    tasks: [
      {
        id: 't1',
        name: 'First movie',
        kind: 'http',
        host: 'a.test',
        category: 'video',
        down: 0,
        up: 0,
        firstAt: 1000,
        lastAt: 2000
      },
      {
        id: 't2',
        name: 'Second token=SENTINEL_USAGE_QUERY',
        kind: 'torrent',
        host: 'b.test',
        category: 'other',
        down: 0,
        up: 0,
        firstAt: 2000,
        lastAt: 2000
      },
      {
        id: 't3',
        name: 'Third',
        kind: 'youtube',
        host: 'c.test',
        category: 'audio',
        down: 0,
        up: 0,
        firstAt: 3000,
        lastAt: 3000
      },
      {
        id: 'unused',
        name: 'Never downloaded in range',
        kind: 'http',
        host: 'd.test',
        category: 'other',
        down: 0,
        up: 0,
        firstAt: 9000,
        lastAt: 9000
      }
    ]
  }
}

test('aggregateUsage filters hours, sums maps and paginates task bytes', () => {
  const result = aggregateUsage(usageSnapshot(), {
    from: 1000,
    to: 2000,
    limit: 1,
    offset: 0,
    includeTasks: true
  })
  assert.equal(result.from, 1000)
  assert.equal(result.to, 2000)
  assert.deepEqual(result.totals, { down: 300, up: 30 })
  assert.deepEqual(result.kinds, {
    http: { down: 150, up: 15 },
    torrent: { down: 150, up: 15 }
  })
  assert.deepEqual(result.categories, {
    video: { down: 150, up: 5 },
    other: { down: 150, up: 15 }
  })
  assert.deepEqual(Object.keys(result.hosts), ['b.test', 'a.test'])
  assert.deepEqual(result.hosts['b.test'], { down: 200, up: 20 })
  assert.deepEqual(result.hosts['a.test'], { down: 100, up: 10 })
  assert.equal(result.hostsTruncated, false)

  assert.ok(result.tasks)
  assert.equal(result.tasks.total, 2)
  assert.equal(result.tasks.limit, 1)
  assert.equal(result.tasks.offset, 0)
  assert.equal(result.tasks.hasMore, true)
  assert.equal(result.tasks.nextOffset, 1)
  assert.equal(result.tasks.items.length, 1)
  assert.equal(result.tasks.items[0]?.id, 't1')
  assert.equal(result.tasks.items[0]?.name, 'First movie')
  assert.equal(result.tasks.items[0]?.down, 250)
  assert.equal(result.tasks.items[0]?.up, 25)
  assert.deepEqual(result.tasks.items[0]?.kind, 'http')

  const secondPage = aggregateUsage(usageSnapshot(), {
    from: 1000,
    to: 2000,
    limit: 1,
    offset: 1,
    includeTasks: true
  })
  assert.ok(secondPage.tasks)
  assert.equal(secondPage.tasks.hasMore, false)
  assert.equal(secondPage.tasks.nextOffset, null)
  const scrubbed = secondPage.tasks.items[0]
  assert.equal(scrubbed?.id, 't2')
  assert.equal(JSON.stringify(scrubbed).includes('SENTINEL_USAGE_QUERY'), false)
  assert.equal(scrubbed?.down, 50)
  assert.equal(scrubbed?.up, 5)
})

test('aggregateUsage caps hosts at 20 and can omit tasks', () => {
  const hosts: Record<string, { down: number; up: number }> = {}
  for (let i = 1; i <= 21; i++) hosts[`h${i}.test`] = { down: i, up: 0 }
  const snapshot: UsageSnapshot = {
    generatedAt: 1,
    hours: [hour(1000, 231, 0, { hosts })],
    tasks: []
  }
  const result = aggregateUsage(snapshot, {
    from: 0,
    to: 10_000,
    includeTasks: false
  })
  assert.equal(result.tasks, null)
  assert.equal(result.hostsTruncated, true)
  assert.equal(Object.keys(result.hosts).length, 20)
  assert.equal(Object.keys(result.hosts)[0], 'h21.test')
  assert.equal(Object.keys(result.hosts)[19], 'h2.test')
  assert.equal('h1.test' in result.hosts, false)
})

test('aggregateUsage rejects an inverted time range', () => {
  assert.throws(
    () => aggregateUsage(usageSnapshot(), { from: 2000, to: 1000 }),
    { message: 'The start time must not be after the end time.' }
  )
})

test('classifyMcpUrl identifies magnets, LMS pages, manifests, video and direct URLs', () => {
  const magnet = classifyMcpUrl(
    `magnet:?xt=urn:btih:${'c'.repeat(40)}&dn=Movie&tr=https://tracker.example.test/SENTINEL_TRACKER`
  )
  assert.equal(magnet.kind, 'magnet')
  if (magnet.kind === 'magnet') {
    assert.equal(magnet.magnet.infoHash, 'c'.repeat(40))
    assert.equal(magnet.magnet.displayName, 'Movie')
  }
  assert.equal(JSON.stringify(magnet).includes('SENTINEL_TRACKER'), false)
  assert.equal(JSON.stringify(magnet).includes('magnet:?'), false)

  const course = classifyMcpUrl(
    'https://courses.example.test/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video?token=x'
  )
  assert.equal(course.kind, 'lms')
  if (course.kind === 'lms') {
    assert.equal(course.page.host, 'courses.example.test')
    assert.equal(course.page.resourceId, '12345678-1234-1234-1234-123456789abc')
    assert.equal(course.page.profileHint, undefined)
  }

  const genericLms = classifyMcpUrl('https://lms.example.test/courses/sessions/abcd1234/video')
  assert.equal(genericLms.kind, 'lms')

  const hls = classifyMcpUrl('https://cdn.example.test/master.m3u8?token=secret')
  assert.equal(hls.kind, 'manifest')
  if (hls.kind === 'manifest') {
    assert.equal(hls.manifest, 'hls')
    assert.match(hls.url, /master\.m3u8/)
  }

  const dash = classifyMcpUrl('https://cdn.example.test/manifest.mpd')
  assert.equal(dash.kind, 'manifest')
  if (dash.kind === 'manifest') assert.equal(dash.manifest, 'dash')

  const youtube = classifyMcpUrl('https://www.youtube.com/watch?v=abc123')
  assert.equal(youtube.kind, 'video')
  const vimeo = classifyMcpUrl('https://vimeo.com/12345')
  assert.equal(vimeo.kind, 'video')

  const direct = classifyMcpUrl('https://files.example.test/archive.zip?token=secret')
  assert.equal(direct.kind, 'direct')
  if (direct.kind === 'direct') assert.match(direct.url, /archive\.zip/)
})

test('classifyMcpUrl rejects unsupported schemes, credentials and malformed input', () => {
  const ftpMessage = 'FTP and FTPS links are not supported over MCP. Use Pulse directly.'
  assert.throws(() => classifyMcpUrl('ftp://ftp.example.test/file.zip'), { message: ftpMessage })
  assert.throws(() => classifyMcpUrl('ftps://ftp.example.test/file.zip'), { message: ftpMessage })
  assert.throws(() => classifyMcpUrl('file:///etc/passwd'), /Unsupported URL scheme/)
  assert.throws(() => classifyMcpUrl('javascript:alert(1)'), /Unsupported URL scheme/)
  assert.throws(() => classifyMcpUrl('data:text/plain,hello'), /Unsupported URL scheme/)
  assert.throws(() => classifyMcpUrl('not a url'), { message: 'This does not look like a valid URL.' })
  assert.throws(() => classifyMcpUrl(''), /URL is required/)
  assert.throws(() => classifyMcpUrl('   '), /URL is required/)

  const credentialsMessage = 'URLs with embedded credentials are not accepted.'
  assert.throws(() => classifyMcpUrl('https://user:pass@example.test/file'), { message: credentialsMessage })
  assert.throws(() => classifyMcpUrl('https://user@example.test/file'), { message: credentialsMessage })
  assert.throws(() => classifyMcpUrl('https://:pass@example.test/file'), { message: credentialsMessage })

  assert.throws(
    () => classifyMcpUrl('magnet:?xt=urn:btih:short'),
    /magnet link is not valid/i
  )
})
