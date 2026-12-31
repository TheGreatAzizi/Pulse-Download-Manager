import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { cleanLmsCaptureMeta } from '../src/main/lms/capture.js'

const sharedPath = join(__dirname, '../../extension/shared.js')
const sandbox: Record<string, unknown> = { URL }
vm.createContext(sandbox)
vm.runInContext(readFileSync(sharedPath, 'utf8'), sandbox, { filename: 'shared.js' })
const shared = sandbox.PulseShared as {
  isLmsPageUrl(raw: string): boolean
  mediaKindFast(url: string, contentType?: string): string | null
  mp4CaptureAllowed(contentType: string, totalBytes: number): boolean
  lmsCaptureRequest(
    pageUrl: string,
    entry: { url: string; kind: string } | null
  ): { pageUrl: string; host: string; streamUrl: string; manifest: string } | null
}

const UUID_PAGE =
  'https://courses.example.test/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video'
const GENERIC_PAGE = 'https://lms.example.test/courses/sessions/abcd1234/video'

test('extension isLmsPageUrl mirrors the shared recognition rules', () => {
  assert.equal(shared.isLmsPageUrl(UUID_PAGE), true)
  assert.equal(shared.isLmsPageUrl(GENERIC_PAGE), true)
  assert.equal(shared.isLmsPageUrl('https://lms.example.test/lessons/abcd1234'), true)
  assert.equal(shared.isLmsPageUrl('https://lms.example.test/sessions/ab/video'), false)
  assert.equal(shared.isLmsPageUrl('https://lms.example.test/sessions/abcd1234/video.mp4'), false)
  assert.equal(shared.isLmsPageUrl('ftp://lms.example.test/sessions/abcd1234/video'), false)
  assert.equal(shared.isLmsPageUrl('not a url'), false)
})

test('extension mediaKindFast classifies mp4, hls and dash', () => {
  assert.equal(shared.mediaKindFast('https://cdn.test/a.mp4?token=1'), 'mp4')
  assert.equal(shared.mediaKindFast('https://cdn.test/x', 'video/mp4'), 'mp4')
  assert.equal(shared.mediaKindFast('https://cdn.test/a.m3u8'), 'hls')
  assert.equal(shared.mediaKindFast('https://cdn.test/x', 'application/vnd.apple.mpegurl'), 'hls')
  assert.equal(shared.mediaKindFast('https://cdn.test/a.mpd'), 'dash')
  assert.equal(shared.mediaKindFast('https://cdn.test/x', 'application/dash+xml'), 'dash')
  assert.equal(shared.mediaKindFast('https://cdn.test/page.html', 'text/html'), null)
})

test('extension mp4 guard rejects tiny clips and non-video responses', () => {
  assert.equal(shared.mp4CaptureAllowed('video/mp4', 5_000_000), true)
  assert.equal(shared.mp4CaptureAllowed('', 0), true)
  assert.equal(shared.mp4CaptureAllowed('video/mp4', 1000), false)
  assert.equal(shared.mp4CaptureAllowed('text/html', 5_000_000), false)
  assert.equal(shared.mp4CaptureAllowed('application/octet-stream', 5_000_000), true)
})

test('extension lmsCaptureRequest marks only hls and mp4 captures on LMS pages', () => {
  const hls = shared.lmsCaptureRequest(GENERIC_PAGE, {
    url: 'https://cdn.test/master.m3u8',
    kind: 'hls'
  })
  assert.ok(hls)
  assert.equal(hls.pageUrl, GENERIC_PAGE)
  assert.equal(hls.host, 'lms.example.test')
  assert.equal(hls.streamUrl, 'https://cdn.test/master.m3u8')
  assert.equal(hls.manifest, 'hls')

  const mp4 = shared.lmsCaptureRequest(UUID_PAGE, {
    url: 'https://cdn.test/movie.mp4',
    kind: 'mp4'
  })
  assert.equal(mp4?.manifest, 'mp4')

  assert.equal(
    shared.lmsCaptureRequest('https://normal.example.test/watch/abc123', {
      url: 'https://cdn.test/master.m3u8',
      kind: 'hls'
    }),
    null
  )
  assert.equal(
    shared.lmsCaptureRequest(GENERIC_PAGE, {
      url: 'https://cdn.test/manifest.mpd',
      kind: 'dash'
    }),
    null
  )
  assert.equal(shared.lmsCaptureRequest(GENERIC_PAGE, null), null)
})

test('cleanLmsCaptureMeta accepts valid page and stream pairs', () => {
  const meta = cleanLmsCaptureMeta({
    pageUrl: GENERIC_PAGE,
    host: 'LMS.Example.Test',
    streamUrl: 'https://cdn.test/master.m3u8',
    manifest: 'hls'
  })
  assert.ok(meta)
  assert.equal(meta.pageUrl, GENERIC_PAGE)
  assert.equal(meta.host, 'lms.example.test')
  assert.equal(meta.manifest, 'hls')
})

test('cleanLmsCaptureMeta derives the manifest when it is missing', () => {
  const mp4 = cleanLmsCaptureMeta({
    pageUrl: UUID_PAGE,
    streamUrl: 'https://cdn.test/movie.mp4?token=2'
  })
  assert.equal(mp4?.manifest, 'mp4')
  const hls = cleanLmsCaptureMeta({
    pageUrl: UUID_PAGE,
    streamUrl: 'https://cdn.test/watch/token123'
  })
  assert.equal(hls?.manifest, 'hls')
})

test('cleanLmsCaptureMeta rejects unknown kinds, pages and streams', () => {
  assert.equal(cleanLmsCaptureMeta(null), null)
  assert.equal(cleanLmsCaptureMeta('nope'), null)
  assert.equal(
    cleanLmsCaptureMeta({
      pageUrl: 'https://normal.example.test/watch/abc',
      streamUrl: 'https://cdn.test/a.m3u8',
      manifest: 'hls'
    }),
    null
  )
  assert.equal(
    cleanLmsCaptureMeta({
      pageUrl: GENERIC_PAGE,
      streamUrl: 'file:///C:/evil.mp4',
      manifest: 'mp4'
    }),
    null
  )
  assert.equal(
    cleanLmsCaptureMeta({
      pageUrl: GENERIC_PAGE,
      streamUrl: 'https://cdn.test/manifest.mpd',
      manifest: 'dash'
    }),
    null
  )
  assert.equal(
    cleanLmsCaptureMeta({
      pageUrl: GENERIC_PAGE,
      streamUrl: 'https://cdn.test/manifest.mpd'
    }),
    null
  )
})