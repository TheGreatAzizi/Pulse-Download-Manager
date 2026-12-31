import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  DownloadTask,
  LmsProbeResult,
  ProbeResult,
  YoutubeProbe
} from '../src/shared/types.js'
import {
  magnetSummary,
  projectHttpProbe,
  projectLmsProbe,
  projectMagnetProbe,
  projectTaskDetail,
  projectTaskSummary,
  projectYoutubeProbe,
  redactError,
  redactText,
  safeUrl
} from '../src/main/mcp/redact.js'

const SENTINELS = [
  'SENTINEL_HEADER',
  'SENTINEL_COOKIE',
  'SENTINEL_FTP_USER',
  'SENTINEL_FTP_PASS',
  'SENTINEL_FTP_LOCAL',
  'SENTINEL_LMS_STREAM',
  'SENTINEL_LMS_PAGE',
  'SENTINEL_USERINFO',
  'SENTINEL_URL_QUERY',
  'SENTINEL_FRAGMENT',
  'SENTINEL_TOP_THUMB',
  'SENTINEL_YT_THUMB',
  'SENTINEL_THUMB_QUERY',
  'SENTINEL_FEED',
  'SENTINEL_FEED_QUERY',
  'SENTINEL_PASSKEY',
  'SENTINEL_TORRENT_FILE',
  'SENTINEL_TORRENT_PATH',
  'SENTINEL_PEER_CLIENT',
  'SENTINEL_ERROR_QUERY',
  'SENTINEL_BEARER'
]

function assertNoSentinels(value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const sentinel of SENTINELS) {
    assert.equal(text.includes(sentinel), false, `leaked ${sentinel}`)
  }
}

function sensitiveTask(): DownloadTask {
  return {
    id: 'task-1',
    kind: 'http',
    url: 'https://SENTINEL_USERINFO:SENTINEL_USERINFO@example.test/files/sample.bin?token=SENTINEL_URL_QUERY#SENTINEL_FRAGMENT',
    name: 'Sample Download',
    fileName: 'sample.bin',
    dir: 'C:/downloads',
    filePath: 'C:/downloads/sample.bin',
    status: 'downloading',
    size: 1000,
    downloaded: 400,
    speed: 50,
    eta: 12,
    connections: 4,
    maxConnections: 8,
    networkCount: 2,
    resumable: true,
    createdAt: 100,
    updatedAt: 200,
    completedAt: undefined,
    scheduledAt: 300,
    category: 'other',
    queueId: 'default',
    priority: 1,
    heldByQueue: false,
    queuedForLater: false,
    linkExpired: false,
    syncNeedsFreshLink: false,
    thumbnail: 'https://img.example.test/SENTINEL_TOP_THUMB.jpg',
    error:
      'Failed at https://cdn.example.test/stream?token=SENTINEL_ERROR_QUERY Authorization: Bearer SENTINEL_BEARER',
    headers: {
      Authorization: 'Bearer SENTINEL_HEADER',
      Cookie: 'session=SENTINEL_HEADER'
    },
    cookieJar: [
      {
        name: 'sid',
        value: 'SENTINEL_COOKIE',
        domain: 'example.test',
        path: '/',
        expires: 0,
        httpOnly: true,
        secure: true
      }
    ],
    youtube: {
      title: 'Video title',
      uploader: 'Uploader',
      duration: 120,
      thumbnail: 'https://i.ytimg.com/SENTINEL_YT_THUMB.jpg?token=SENTINEL_THUMB_QUERY',
      extractor: 'youtube',
      quality: '720p',
      formatId: '137',
      audioOnly: false,
      audioFormat: 'm4a',
      subtitles: true,
      embedThumbnail: true,
      videoId: 'vid123',
      playlist: true,
      playlistIndex: 1,
      playlistCount: 3,
      vod: false,
      manifest: 'hls'
    },
    podcast: {
      showTitle: 'Show title',
      episodeTitle: 'Episode title',
      publisher: 'Publisher',
      publishedAt: '2026-01-01',
      duration: 90,
      feedUrl: 'https://feeds.example.test/SENTINEL_FEED?token=SENTINEL_FEED_QUERY'
    },
    torrent: {
      infoHash: 'a'.repeat(40),
      magnet:
        'magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&tr=https://tracker.example.test/SENTINEL_PASSKEY',
      torrentFile: 'C:/SENTINEL_TORRENT_FILE.torrent',
      peers: 2,
      seeds: 3,
      uploadSpeed: 10,
      uploaded: 20,
      ratio: 1.5,
      sequential: true,
      seeding: false,
      trackers: ['https://tracker.example.test/SENTINEL_PASSKEY/announce'],
      peerDetails: [
        {
          address: '1.2.3.4:6881',
          client: 'SENTINEL_PEER_CLIENT',
          downloaded: 1,
          uploaded: 2,
          downloadSpeed: 3,
          uploadSpeed: 4
        }
      ],
      files: [
        {
          name: 'video/movie.mkv',
          path: 'C:/SENTINEL_TORRENT_PATH/movie.mkv',
          length: 1000,
          downloaded: 500,
          selected: true
        }
      ]
    },
    ftp: {
      host: 'ftp.example.test',
      port: 2121,
      secure: true,
      username: 'SENTINEL_FTP_USER',
      password: 'SENTINEL_FTP_PASS',
      remotePath: '/remote/file.bin?token=SENTINEL_FTP_PASS',
      direction: 'download',
      localPath: 'C:/SENTINEL_FTP_LOCAL/file.bin',
      remoteSize: 400
    },
    lms: {
      profileId: 'course',
      pageUrl: 'https://courses.example.test/courses/sessions/abc/video?token=SENTINEL_LMS_PAGE',
      host: 'courses.example.test',
      resourceId: 'abc',
      quality: '720',
      qualityLabel: '720p',
      streamUrl: 'https://cdn.example.test/stream.m3u8?token=SENTINEL_LMS_STREAM',
      manifest: 'hls',
      captured: true,
      capturedAt: 1234
    },
    order: 1
  }
}

test('safeUrl keeps only scheme, host and path for HTTP, HTTPS and FTP', () => {
  assert.equal(
    safeUrl('https://user:pass@example.test:8443/a/b?token=secret#frag'),
    'https://example.test:8443/a/b'
  )
  assert.equal(
    safeUrl('ftp://user:pass@ftp.example.test:2121/pub/file.zip?x=1#frag'),
    'ftp://ftp.example.test:2121/pub/file.zip'
  )
  assert.equal(safeUrl('http://example.test'), 'http://example.test/')
  assert.equal(safeUrl('magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), '')
  assert.equal(safeUrl('javascript:alert(1)'), '')
  assert.equal(safeUrl('not a url'), '')
  assert.equal(safeUrl(''), '')
})

test('redactText scrubs URLs, magnets, headers, credentials and sensitive keys', () => {
  const scrubbed = redactText(
    'GET https://user:pass@example.test/a?token=SENTINEL_Q#SENTINEL_F failed; Authorization: Bearer SENTINEL_AUTH\nCookie: sid=SENTINEL_COOKIE\nlink magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&tr=https://t.example.test/SENTINEL_PASSKEY'
  )
  assertNoSentinels(scrubbed)
  for (const raw of ['SENTINEL_Q', 'SENTINEL_F', 'SENTINEL_AUTH', 'SENTINEL_COOKIE', 'SENTINEL_PASSKEY', 'pass@']) {
    assert.equal(scrubbed.includes(raw), false, `leaked ${raw}`)
  }
  assert.match(scrubbed, /https:\/\/example\.test\/a/)
  assert.match(scrubbed, /\[torrent link\]/)
  assert.match(scrubbed, /\[redacted\]/)

  const fields = redactText(
    'password=SENTINEL_PASS passwd=SENTINEL_PASSWD secret=SENTINEL_SECRET signature=SENTINEL_SIG sig=SENTINEL_SIG2 api_key=SENTINEL_APIKEY access key=SENTINEL_ACCESSKEY refresh-key=SENTINEL_REFRESHKEY session=SENTINEL_SESSION "token": "SENTINEL_TOKEN"'
  )
  assertNoSentinels(fields)
  for (const raw of [
    'SENTINEL_PASS',
    'SENTINEL_PASSWD',
    'SENTINEL_SECRET',
    'SENTINEL_SIG',
    'SENTINEL_APIKEY',
    'SENTINEL_ACCESSKEY',
    'SENTINEL_REFRESHKEY',
    'SENTINEL_SESSION',
    'SENTINEL_TOKEN'
  ]) {
    assert.equal(fields.includes(raw), false, `leaked ${raw}`)
  }

  assert.equal(redactText('Bearer SENTINEL_BEARER'), 'Bearer [redacted]')
  assert.equal(redactText('Basic U0VOVElORUxfQkFTSVM='), 'Basic [redacted]')
  assert.equal(redactText('x'.repeat(80), 10).length, 10)
})

test('magnetSummary returns a safe info hash and display name only', () => {
  const hex = 'a'.repeat(40)
  const valid = magnetSummary(
    `magnet:?xt=urn:btih:${hex}&dn=Safe%20Name&tr=https://tracker.example.test/SENTINEL_PASSKEY`
  )
  assert.deepEqual(valid, { infoHash: hex, displayName: 'Safe Name' })

  const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  assert.deepEqual(magnetSummary(`magnet:?xt=urn:btih:${base32}`), {
    infoHash: base32,
    displayName: base32
  })

  const redactedName = magnetSummary(
    `magnet:?xt=urn:btih:${hex}&dn=${encodeURIComponent('name token=SENTINEL_PASSKEY')}`
  )
  assert.ok(redactedName)
  assert.equal(redactedName.displayName.includes('SENTINEL_PASSKEY'), false)

  assert.equal(magnetSummary('magnet:?xt=urn:btih:short'), null)
  assert.equal(magnetSummary('https://example.test/file'), null)
  assert.equal(magnetSummary('magnet:?dn=missing-hash'), null)
})

test('task projections omit every sensitive field and key', () => {
  const task = sensitiveTask()
  const summary = projectTaskSummary(task)
  const detail = projectTaskDetail(task)

  assertNoSentinels(summary)
  assertNoSentinels(detail)

  assert.equal(summary.progress, 0.4)
  assert.equal(summary.error, 'Failed at https://cdn.example.test/stream Authorization: [redacted]')
  assert.equal(detail.url, 'https://example.test/files/sample.bin')
  assert.equal(detail.lms?.pageUrl, 'https://courses.example.test/courses/sessions/abc/video')
  assert.equal(detail.ftp?.remotePath, '/remote/file.bin?token=[redacted]')
  assert.equal(detail.torrent?.files[0]?.name, 'video/movie.mkv')
  assert.equal(detail.torrent?.selectedFiles, 1)

  assert.equal('headers' in detail, false)
  assert.equal('cookieJar' in detail, false)
  assert.equal('thumbnail' in detail, false)
  assert.equal('streamUrl' in (detail.lms as unknown as Record<string, unknown>), false)
  assert.equal('feedUrl' in (detail.podcast as unknown as Record<string, unknown>), false)
  assert.equal('magnet' in (detail.torrent as unknown as Record<string, unknown>), false)
  assert.equal('trackers' in (detail.torrent as unknown as Record<string, unknown>), false)
  assert.equal('torrentFile' in (detail.torrent as unknown as Record<string, unknown>), false)
  assert.equal('peerDetails' in (detail.torrent as unknown as Record<string, unknown>), false)
  assert.equal('thumbnail' in (detail.youtube as unknown as Record<string, unknown>), false)
  assert.equal('embedThumbnail' in (detail.youtube as unknown as Record<string, unknown>), false)
  assert.equal('path' in (detail.torrent?.files[0] as unknown as Record<string, unknown>), false)
  assert.equal('username' in (detail.ftp as unknown as Record<string, unknown>), false)
  assert.equal('password' in (detail.ftp as unknown as Record<string, unknown>), false)
  assert.equal('localPath' in (detail.ftp as unknown as Record<string, unknown>), false)
})

test('completed task progress is one even without a known size', () => {
  const task = sensitiveTask()
  task.status = 'completed'
  task.size = 0
  task.downloaded = 0
  assert.equal(projectTaskSummary(task).progress, 1)
})

test('HTTP probe projection omits final signed URLs and headers', () => {
  const probe: ProbeResult = {
    url: 'https://cdn.example.test/archive.zip?token=SENTINEL_HTTP_QUERY',
    finalUrl: 'https://cdn.example.test/archive.zip?token=SENTINEL_HTTP_FINAL',
    fileName: 'archive.zip',
    size: 100,
    resumable: true,
    contentType: 'application/zip',
    headers: { Authorization: 'Bearer SENTINEL_HTTP_HEADER' }
  }
  const projected = projectHttpProbe(probe)
  assert.deepEqual(projected, {
    kind: 'http',
    url: 'https://cdn.example.test/archive.zip',
    fileName: 'archive.zip',
    size: 100,
    resumable: true,
    contentType: 'application/zip'
  })
  for (const sentinel of ['SENTINEL_HTTP_QUERY', 'SENTINEL_HTTP_FINAL', 'SENTINEL_HTTP_HEADER']) {
    assert.equal(JSON.stringify(projected).includes(sentinel), false)
  }
  assert.equal('finalUrl' in projected, false)
  assert.equal('headers' in projected, false)
})

test('YouTube probe projection omits thumbnails, entries and request secrets', () => {
  const probe: YoutubeProbe = {
    url: 'https://www.youtube.com/watch?v=SENTINEL_YT_ID&token=SENTINEL_YT_QUERY',
    title: 'A video',
    uploader: 'Channel',
    duration: 100,
    thumbnail: 'https://i.ytimg.com/SENTINEL_PROBE_THUMB.jpg?token=SENTINEL_THUMB_QUERY',
    extractor: 'youtube',
    isPlaylist: false,
    playlistCount: 1,
    entries: [
      {
        url: 'https://www.youtube.com/watch?v=entry&token=SENTINEL_ENTRY',
        title: 'Entry',
        index: 0
      }
    ],
    formats: [
      {
        id: '137',
        height: 1080,
        ext: 'mp4',
        fps: 30,
        vcodec: 'avc1',
        acodec: 'none',
        filesize: 5000,
        tbr: 2500,
        selector: '137+140',
        label: '1080p',
        note: 'needs token=SENTINEL_NOTE'
      },
      {
        id: '140',
        height: 0,
        ext: 'm4a',
        audioOnly: true,
        selector: '140',
        label: 'Audio'
      }
    ]
  }
  const projected = projectYoutubeProbe(probe, 'video')
  assert.equal(projected.kind, 'video')
  assert.equal(projected.title, 'A video')
  assert.equal(projected.isPlaylist, false)
  assert.equal(projected.formats.length, 2)
  assert.equal(projected.formats[0]?.id, '137')
  assert.equal(projected.formats[0]?.selector, '137+140')
  assert.equal(projected.formats[0]?.note?.includes('SENTINEL_NOTE'), false)
  assert.equal(projected.formats[1]?.audioOnly, true)
  const text = JSON.stringify(projected)
  for (const sentinel of [
    'SENTINEL_YT_ID',
    'SENTINEL_YT_QUERY',
    'SENTINEL_PROBE_THUMB',
    'SENTINEL_THUMB_QUERY',
    'SENTINEL_ENTRY',
    'SENTINEL_NOTE'
  ]) {
    assert.equal(text.includes(sentinel), false, `leaked ${sentinel}`)
  }
  assert.equal('thumbnail' in projected, false)
  assert.equal('entries' in projected, false)

  const manifest = projectYoutubeProbe(
    { ...probe, url: 'https://cdn.example.test/master.m3u8?token=SENTINEL_MANIFEST', vod: true, manifest: 'hls' },
    'manifest'
  )
  assert.equal(manifest.kind, 'manifest')
  assert.equal(manifest.manifest, 'hls')
  assert.equal(JSON.stringify(manifest).includes('SENTINEL_MANIFEST'), false)
})

test('LMS probe projections add safe next steps and strip signed URLs', () => {
  const ready: LmsProbeResult = {
    status: 'ready',
    profileId: 'course',
    profileName: 'Test course',
    host: 'courses.example.test',
    resourceId: 'abc',
    title: 'Lesson One',
    pageUrl: 'https://courses.example.test/courses/sessions/abc/video?token=SENTINEL_LMS_PAGE',
    qualities: [{ id: '720', label: '720p' }],
    defaultQuality: '720',
    usedSavedAccount: true
  }
  const projectedReady = projectLmsProbe(ready)
  assert.equal(projectedReady.status, 'ready')
  assert.equal(projectedReady.pageUrl, 'https://courses.example.test/courses/sessions/abc/video')
  assert.equal(JSON.stringify(projectedReady).includes('SENTINEL_LMS_PAGE'), false)

  const auth: LmsProbeResult = {
    status: 'auth-required',
    profileId: 'course',
    profileName: 'Test course',
    host: 'courses.example.test',
    reason: 'missing-account',
    message: 'Sign in at https://courses.example.test/login?token=SENTINEL_LMS_PAGE'
  }
  const projectedAuth = projectLmsProbe(auth)
  assert.equal(projectedAuth.status, 'auth-required')
  assert.match(projectedAuth.nextStep || '', /Settings > Accounts/)
  assert.equal(JSON.stringify(projectedAuth).includes('SENTINEL_LMS_PAGE'), false)

  const capture: LmsProbeResult = {
    status: 'capture-required',
    host: 'lms.example.test',
    pageUrl: 'https://lms.example.test/lessons/abcd?token=SENTINEL_LMS_PAGE',
    message: 'Play the lesson and capture the stream.'
  }
  const projectedCapture = projectLmsProbe(capture)
  assert.equal(projectedCapture.status, 'capture-required')
  assert.match(projectedCapture.nextStep || '', /browser extension/i)
  assert.equal(projectedCapture.pageUrl, 'https://lms.example.test/lessons/abcd')

  const error: LmsProbeResult = {
    status: 'error',
    host: 'lms.example.test',
    message: 'Network error token=SENTINEL_LMS_STREAM'
  }
  const projectedError = projectLmsProbe(error)
  assert.equal(projectedError.status, 'error')
  assert.equal(projectedError.message?.includes('SENTINEL_LMS_STREAM'), false)
})

test('magnet probe projection keeps only info hash and display name', () => {
  const raw = `magnet:?xt=urn:btih:${'b'.repeat(40)}&dn=Movie&tr=https://tracker.example.test/SENTINEL_PASSKEY`
  const projected = projectMagnetProbe(raw)
  assert.deepEqual(projected, {
    kind: 'torrent',
    infoHash: 'b'.repeat(40),
    displayName: 'Movie'
  })
  assert.equal(JSON.stringify(projected).includes('SENTINEL_PASSKEY'), false)
  assert.equal(projectMagnetProbe('magnet:?dn=no-hash'), null)
})

test('redactError turns errors and arbitrary values into safe text', () => {
  assert.equal(redactError(new Error('Failed https://x.test/a?token=SENTINEL_ERR')), 'Failed https://x.test/a')
  assert.equal(redactError('plain error'), 'plain error')
  assert.equal(redactError({ message: 'bad Bearer SENTINEL_ERR' }), 'bad Bearer [redacted]')
  assert.equal(redactError(null), 'Unknown error')
  assert.equal(redactError(''), 'Unknown error')
})
