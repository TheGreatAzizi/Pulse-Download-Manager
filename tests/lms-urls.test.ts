import assert from 'node:assert/strict'
import test from 'node:test'
import {
  expandUrlPattern,
  isDirectBatchUrl,
  isLmsPageUrl,
  isVideoPlatformUrl,
  lmsPageInfo,
  manifestKind,
  scanClipboardUrls
} from '../src/shared/urls.js'

const UUID = '123e4567-e89b-12d3-a456-426614174000'

test('lmsPageInfo uses generic session recognition without a built-in profile hint', () => {
  assert.deepEqual(
    lmsPageInfo(`https://courses.example.test/my-courses/sessions/${UUID}/video`),
    { host: 'courses.example.test', resourceId: UUID }
  )
  assert.deepEqual(
    lmsPageInfo(`https://courses.example.test/my-courses/sessions/${UUID}/video?t=12#top`),
    { host: 'courses.example.test', resourceId: UUID }
  )
  assert.deepEqual(
    lmsPageInfo(`https://courses.example.test/my-courses/sessions/${UUID}`),
    { host: 'courses.example.test', resourceId: UUID }
  )
  assert.equal(
    isLmsPageUrl(`https://courses.example.test/my-courses/sessions/${UUID}/video`),
    true
  )
})

test('lmsPageInfo recognizes generic session and lesson page shapes on any host', () => {
  const cases: Array<[string, string, string]> = [
    ['https://courses.example.edu/classes/sessions/abc123/video', 'courses.example.edu', 'abc123'],
    ['https://courses.example.edu/lessons/lesson_42/watch?from=email', 'courses.example.edu', 'lesson_42'],
    ['https://lms.example.org/session/1234/play', 'lms.example.org', '1234'],
    ['https://learn.example.net/lessons/abcd', 'learn.example.net', 'abcd'],
    ['https://learn.example.net/course/7/session/A_b-99/', 'learn.example.net', 'A_b-99']
  ]
  for (const [url, host, resourceId] of cases) {
    const info = lmsPageInfo(url)
    assert.ok(info, `expected ${url} to be recognized`)
    assert.equal(info.host, host)
    assert.equal(info.resourceId, resourceId)
    assert.equal(info.profileHint, undefined)
    assert.equal(isLmsPageUrl(url), true)
  }
})

test('lmsPageInfo rejects file paths, short ids, missing suffixes and invalid URLs', () => {
  const rejected = [
    'https://example.com/sessions/abc123/video.mp4',
    'https://example.com/sessions/abc/video',
    'https://example.com/file/session/abc123.txt',
    'https://example.com/video/sessions/abc123/x.mp4',
    'https://example.com/sessions/abc123/video/extra',
    'https://example.com/sessions/abc123/download',
    'https://example.com/lessons/a.bcd',
    'https://example.com/movies/abc123/video',
    'ftp://example.com/sessions/abc123/video',
    'magnet:?xt=urn:btih:abc',
    'not a url'
  ]
  for (const url of rejected) {
    assert.equal(lmsPageInfo(url), null, `expected ${url} to be rejected`)
  }
})

test('isDirectBatchUrl excludes recognized LMS pages without changing existing behavior', () => {
  const lms = [
    `https://courses.example.test/my-courses/sessions/${UUID}/video`,
    'https://courses.example.edu/classes/sessions/abc123/video',
    'https://courses.example.edu/lessons/lesson_42/watch'
  ]
  for (const url of lms) {
    assert.equal(isLmsPageUrl(url), true)
    assert.equal(isDirectBatchUrl(url), false)
  }
  assert.equal(isDirectBatchUrl('https://example.com/files/archive.zip'), true)
  assert.equal(isDirectBatchUrl('http://localhost:8080/a.zip'), false)
  assert.equal(isDirectBatchUrl('https://www.youtube.com/watch?v=abc'), false)

  const scan = scanClipboardUrls(lms[0] + '\nhttps://example.com/files/archive.zip')
  assert.deepEqual(scan.urls, [lms[0], 'https://example.com/files/archive.zip'])
  assert.deepEqual(scan.direct, ['https://example.com/files/archive.zip'])
})

test('existing URL helpers remain intact', () => {
  assert.equal(manifestKind('https://example.com/a/index.m3u8?x=1'), 'hls')
  assert.equal(manifestKind('https://example.com/a/manifest.mpd'), 'dash')
  assert.equal(manifestKind('https://example.com/a/file.mp4'), null)
  assert.equal(isVideoPlatformUrl('https://music.youtube.com/watch?v=abc'), true)
  assert.equal(isVideoPlatformUrl('https://example.com/watch?v=abc'), false)
  const expanded = expandUrlPattern({
    pattern: 'https://example.com/file-*.zip',
    kind: 'numbers',
    from: '1',
    to: '3',
    padding: 2
  })
  assert.equal(expanded.ok, true)
  assert.deepEqual(expanded.urls, [
    'https://example.com/file-01.zip',
    'https://example.com/file-02.zip',
    'https://example.com/file-03.zip'
  ])
})
