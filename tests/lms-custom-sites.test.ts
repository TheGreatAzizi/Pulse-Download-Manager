import assert from 'node:assert/strict'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { DownloadTask, LmsCustomSite, LmsCustomSiteInput } from '../src/shared/types.js'
import { isLmsPageUrl, lmsPageInfo, lmsPatternMatches } from '../src/shared/urls.js'
import { LmsAccountStore, type LmsCrypto } from '../src/main/lms/accounts.js'
import { createClassinoProfile } from '../src/main/lms/classino.js'
import {
  createCustomSiteProfile,
  discoverMediaUrls,
  parseMasterPlaylist
} from '../src/main/lms/customSite.js'
import {
  LmsCustomSiteStore,
  normalizeCustomSiteInput
} from '../src/main/lms/customSites.js'
import {
  findLmsProfile,
  findLmsProfileForUrl,
  lmsAuthProfiles,
  lmsCustomMatchers,
  lmsProfiles,
  refreshLmsCustomSites
} from '../src/main/lms/registry.js'
import { LmsError } from '../src/main/lms/types.js'
import { createLmsResolver, validateLmsAddInput } from '../src/main/lms/wiring.js'

const SITE: LmsCustomSite = {
  id: 'site1',
  name: 'Learn Hub',
  origins: ['https://learn.example.test'],
  pagePattern: '/watch/*',
  loginUrl: 'https://learn.example.test/login',
  usernameField: 'student_id',
  passwordField: 'pass',
  extraFields: [{ key: 'tenant', optional: true }],
  createdAt: 1,
  updatedAt: 1
}

function fakeCrypto(available = true): LmsCrypto {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value: string) =>
      Buffer.from('ENC:' + Buffer.from(value, 'utf8').reverse().toString('base64'), 'utf8'),
    decryptString: (buffer: Buffer) => {
      const text = buffer.toString('utf8')
      if (!text.startsWith('ENC:')) throw new Error('bad ciphertext')
      return Buffer.from(text.slice(4), 'base64').reverse().toString('utf8')
    }
  }
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-lms-custom-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

interface RecordedRequest {
  method: string
  path: string
  headers: IncomingHttpHeaders
  body: string
}

interface FixtureState {
  sid: string
  loginCount: number
}

interface FixtureResponse {
  status?: number
  headers?: Record<string, string | string[]>
  body?: string
}

async function withFixture(
  run: (
    baseUrl: string,
    state: FixtureState,
    requests: RecordedRequest[]
  ) => Promise<void>
): Promise<void> {
  const state: FixtureState = { sid: 'sid-one', loginCount: 0 }
  const requests: RecordedRequest[] = []
  const hasValidCookie = (headers: IncomingHttpHeaders): boolean =>
    String(headers.cookie || '').split(/;\s*/).includes(`sid=${state.sid}`)

  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const recorded: RecordedRequest = {
        method: req.method || 'GET',
        path: req.url || '/',
        headers: req.headers,
        body
      }
      requests.push(recorded)
      const respond = (response: FixtureResponse): void => {
        res.statusCode = response.status ?? 200
        for (const [name, value] of Object.entries(response.headers || {})) {
          res.setHeader(name, value)
        }
        res.end(response.body || '')
      }
      try {
        if (url.pathname === '/login' && recorded.method === 'POST') {
          state.loginCount++
          const params = new URLSearchParams(body)
          if (params.get('student_id') !== 'ali' || params.get('pass') !== 'secret') {
            respond({ status: 401, body: '{"error":"bad credentials"}' })
            return
          }
          respond({
            status: 302,
            headers: {
              'Set-Cookie': `sid=${state.sid}; Path=/; HttpOnly`,
              Location: '/login/done'
            }
          })
          return
        }
        if (url.pathname === '/login/done') {
          respond({
            status: hasValidCookie(req.headers) ? 200 : 401,
            headers: { 'Content-Type': 'text/html' },
            body: '<html><body>Signed in</body></html>'
          })
          return
        }
        if (url.pathname === '/watch/123') {
          if (!hasValidCookie(req.headers)) {
            respond({ status: 401, body: 'unauthorized' })
            return
          }
          respond({
            headers: { 'Content-Type': 'text/html' },
            body:
              '<html><head><title>Physics 101</title></head><body>' +
              '<script>window.__STATE__ = {"hls":"/media/master.m3u8","backup":"media/alt.m3u8","file":"https://cdn.example.test/video.mp4"}</script>' +
              '</body></html>'
          })
          return
        }
        if (url.pathname === '/watch/empty') {
          if (!hasValidCookie(req.headers)) {
            respond({ status: 401, body: 'unauthorized' })
            return
          }
          respond({
            headers: { 'Content-Type': 'text/html' },
            body: '<html><head><title>Empty lesson</title></head><body>No media here</body></html>'
          })
          return
        }
        if (url.pathname === '/watch/forbidden') {
          respond({ status: 401, body: 'forbidden' })
          return
        }
        if (url.pathname === '/media/master.m3u8') {
          if (!hasValidCookie(req.headers)) {
            respond({ status: 401, body: 'unauthorized' })
            return
          }
          respond({
            headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
            body: [
              '#EXTM3U',
              '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
              'low.m3u8',
              '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720',
              'high.m3u8'
            ].join('\n')
          })
          return
        }
        respond({ status: 404, body: 'not found' })
      } catch (error) {
        res.statusCode = 500
        res.end(String(error))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  try {
    await run(`http://127.0.0.1:${address.port}`, state, requests)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test('lmsPatternMatches handles exact paths and wildcard patterns', () => {
  assert.equal(lmsPatternMatches('/watch/123', '/watch/*'), true)
  assert.equal(lmsPatternMatches('/watch/123/extra', '/watch/*'), true)
  assert.equal(lmsPatternMatches('/watch/123', '/watch/*/video'), false)
  assert.equal(lmsPatternMatches('/watch/123', '/watch/123'), true)
  assert.equal(lmsPatternMatches('/watch/123/', '/watch/123'), true)
  assert.equal(lmsPatternMatches('/watch/123', '/watch/123/'), true)
  assert.equal(lmsPatternMatches('/watch/1234', '/watch/123'), false)
  assert.equal(lmsPatternMatches('/watch/123', ''), false)
})

test('registry-aware URL recognition accepts configured custom origins and patterns', () => {
  const matchers = [
    { id: 'custom:site1', origins: ['https://learn.example.test'], pagePattern: '/watch/*' }
  ]
  assert.deepEqual(lmsPageInfo('https://learn.example.test/watch/abc-1', matchers), {
    host: 'learn.example.test',
    resourceId: 'abc-1',
    profileHint: 'custom:site1'
  })
  assert.equal(isLmsPageUrl('https://learn.example.test/watch/abc-1', matchers), true)
  assert.equal(lmsPageInfo('https://learn.example.test/other/page', matchers), null)
  assert.equal(lmsPageInfo('https://other.example.test/watch/abc-1', matchers), null)
  assert.equal(isLmsPageUrl('https://learn.example.test/watch/abc-1'), false)
  const generic = lmsPageInfo('https://learn.example.test/lessons/lesson_42/watch', matchers)
  assert.equal(generic?.profileHint, 'custom:site1')
  assert.equal(generic?.resourceId, 'lesson_42')
})

test('discoverMediaUrls extracts absolute, relative and escaped media URLs without duplicates', () => {
  const pageUrl = 'https://learn.example.test/course/1'
  const html =
    '<script>const cfg={"hls":"https:\\/\\/cdn.example.test\\/master.m3u8?token=abc",' +
    '"mp4":"\\u002Fmedia\\/clip.mp4","again":"https://cdn.example.test/master.m3u8?token=abc"}</script>' +
    '<video src="/vid/other.mp4"></video>'
  const urls = discoverMediaUrls(html, pageUrl)
  assert.deepEqual(urls, [
    'https://cdn.example.test/master.m3u8?token=abc',
    'https://learn.example.test/media/clip.mp4',
    'https://learn.example.test/vid/other.mp4'
  ])
  assert.deepEqual(discoverMediaUrls('<p>nothing</p>', pageUrl), [])
})

test('parseMasterPlaylist extracts, resolves and ranks variants', () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    'low.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720',
    '/abs/high.m3u8'
  ].join('\n')
  const variants = parseMasterPlaylist(playlist, 'https://cdn.example.test/media/master.m3u8')
  assert.equal(variants.length, 2)
  assert.equal(variants[0].height, 720)
  assert.equal(variants[0].url, 'https://cdn.example.test/abs/high.m3u8')
  assert.equal(variants[1].height, 360)
  assert.equal(variants[1].url, 'https://cdn.example.test/media/low.m3u8')
})

test('custom site profile matches configured patterns and the generic lesson shape', () => {
  const profile = createCustomSiteProfile(SITE)
  assert.equal(profile.id, 'custom:site1')
  assert.equal(profile.name, 'Learn Hub')
  assert.equal(profile.isCustom, true)
  assert.deepEqual(profile.match('https://learn.example.test/watch/abc-1'), {
    origin: 'https://learn.example.test',
    resourceId: 'abc-1',
    pageUrl: 'https://learn.example.test/watch/abc-1'
  })
  const generic = profile.match('https://learn.example.test/courses/sessions/abcd1234/video')
  assert.equal(generic?.resourceId, 'abcd1234')
  assert.equal(profile.match('https://other.example.test/watch/abc-1'), null)
  assert.equal(profile.match('https://learn.example.test/about'), null)

  const genericOnly = createCustomSiteProfile({ ...SITE, pagePattern: undefined })
  assert.equal(genericOnly.match('https://learn.example.test/watch/abc-1'), null)
  assert.ok(genericOnly.match('https://learn.example.test/courses/sessions/abcd1234/video'))
})

test('custom site profile logs in with form fields, caches the session and probes media', async () => {
  await withFixture(async (baseUrl, state, requests) => {
    const site: LmsCustomSite = {
      ...SITE,
      origins: [baseUrl],
      loginUrl: `${baseUrl}/login`,
      updatedAt: 1
    }
    const profile = createCustomSiteProfile(site)
    const pageUrl = `${baseUrl}/watch/123`
    const fields = { student_id: 'ali', pass: 'secret', tenant: 'acme' }
    const fetchImpl = globalThis.fetch.bind(globalThis) as typeof fetch

    const login = await profile.login({ origin: baseUrl, fields, fetch: fetchImpl })
    assert.equal(login.ok, true)
    if (!login.ok) return
    assert.equal(login.token, 'sid=sid-one')
    const post = requests.find((item) => item.method === 'POST' && item.path.startsWith('/login'))
    assert.ok(post)
    const params = new URLSearchParams(post.body)
    assert.equal(params.get('student_id'), 'ali')
    assert.equal(params.get('pass'), 'secret')
    assert.equal(params.get('tenant'), 'acme')
    assert.match(String(post.headers['content-type']), /application\/x-www-form-urlencoded/)
    assert.equal(post.headers.referer, `${baseUrl}/login`)
    assert.equal(post.headers.origin, baseUrl)
    const redirected = requests.find((item) => item.path === '/login/done')
    assert.ok(redirected)
    assert.match(String(redirected.headers.cookie), /sid=sid-one/)
    assert.doesNotMatch(JSON.stringify(login), /secret|acme/)

    profile.invalidateToken()
    const second = await profile.login({
      origin: baseUrl,
      fields: { student_id: 'ali', pass: 'secret' },
      fetch: fetchImpl
    })
    assert.equal(second.ok, true)
    const secondPost = requests.filter((item) => item.method === 'POST').at(-1)
    assert.ok(secondPost)
    const secondParams = new URLSearchParams(secondPost.body)
    assert.equal(secondParams.has('tenant'), false)

    const bad = await profile.login({
      origin: baseUrl,
      fields: { student_id: 'ali', pass: 'wrong-secret' },
      fetch: fetchImpl
    })
    assert.equal(bad.ok, false)
    if (bad.ok) return
    assert.equal(bad.reason, 'invalid-credentials')
    assert.doesNotMatch(bad.message, /wrong-secret/)

    profile.invalidateToken()
    const probe = await profile.probe({
      origin: baseUrl,
      resourceId: '123',
      pageUrl,
      fields,
      fetch: fetchImpl
    })
    assert.equal(probe.title, 'Physics 101')
    assert.deepEqual(
      probe.qualities.map((item) => item.id),
      ['720p', '360p', 'hls-2', 'mp4']
    )
    assert.deepEqual(
      probe.qualities.map((item) => item.label),
      ['720p', '360p', 'HLS 2', 'MP4']
    )
    assert.equal(probe.defaultQuality, '720p')
    const pageRequest = requests.filter((item) => item.path === '/watch/123').at(-1)
    assert.ok(pageRequest)
    assert.match(String(pageRequest.headers.cookie), /sid=sid-one/)
    const playlistRequest = requests.find((item) => item.path === '/media/master.m3u8')
    assert.ok(playlistRequest)
    assert.match(String(playlistRequest.headers.cookie), /sid=sid-one/)

    const resolved = await profile.resolveStream({
      origin: baseUrl,
      resourceId: '123',
      pageUrl,
      fields,
      fetch: fetchImpl,
      quality: '360p'
    })
    assert.equal(resolved.url, `${baseUrl}/media/low.m3u8`)
    assert.equal(resolved.manifest, 'hls')
    assert.deepEqual(resolved.cookieOrigins, [baseUrl])
    assert.match(String(resolved.headers.Cookie), /sid=sid-one/)
    assert.equal(resolved.headers.Referer, pageUrl)
    assert.equal(resolved.headers.Origin, baseUrl)
    assert.ok(resolved.headers['User-Agent'])

    const external = await profile.resolveStream({
      origin: baseUrl,
      resourceId: '123',
      pageUrl,
      fields,
      fetch: fetchImpl,
      quality: 'mp4'
    })
    assert.equal(external.url, 'https://cdn.example.test/video.mp4')
    assert.equal(external.manifest, 'mp4')
    assert.deepEqual(external.cookieOrigins, [baseUrl])
    assert.equal(external.headers.Cookie, undefined)
    assert.equal(external.headers.Referer, pageUrl)
    assert.equal(state.loginCount, 4)
  })
})

test('custom site profile re-logs in once after 401 and fails safely when still rejected', async () => {
  await withFixture(async (baseUrl, state, requests) => {
    const site: LmsCustomSite = {
      ...SITE,
      origins: [baseUrl],
      loginUrl: `${baseUrl}/login`,
      updatedAt: 1
    }
    const fields = { student_id: 'ali', pass: 'secret' }
    const fetchImpl = globalThis.fetch.bind(globalThis) as typeof fetch
    const profile = createCustomSiteProfile(site)
    const initial = await profile.login({ origin: baseUrl, fields, fetch: fetchImpl })
    assert.equal(initial.ok, true)
    state.sid = 'sid-two'
    const probe = await profile.probe({
      origin: baseUrl,
      resourceId: '123',
      pageUrl: `${baseUrl}/watch/123`,
      fields,
      fetch: fetchImpl
    })
    assert.equal(probe.title, 'Physics 101')
    assert.equal(state.loginCount, 2)
    assert.doesNotMatch(JSON.stringify(probe), /secret|sid-two/)

    const forbiddenProfile = createCustomSiteProfile(site)
    await assert.rejects(
      () =>
        forbiddenProfile.probe({
          origin: baseUrl,
          resourceId: 'forbidden',
          pageUrl: `${baseUrl}/watch/forbidden`,
          fields,
          fetch: fetchImpl
        }),
      (error: unknown) => {
        assert.ok(error instanceof LmsError)
        assert.equal(error.kind, 'invalid-credentials')
        assert.doesNotMatch(error.message, /secret/)
        return true
      }
    )
    const forbiddenPosts = requests.filter((item) => item.path === '/watch/forbidden')
    assert.equal(forbiddenPosts.length, 2)
  })
})

test('custom site profile reports no-media pages as empty qualities and fails resolution', async () => {
  await withFixture(async (baseUrl) => {
    const site: LmsCustomSite = {
      ...SITE,
      origins: [baseUrl],
      loginUrl: `${baseUrl}/login`,
      updatedAt: 1
    }
    const profile = createCustomSiteProfile(site)
    const fields = { student_id: 'ali', pass: 'secret' }
    const fetchImpl = globalThis.fetch.bind(globalThis) as typeof fetch
    const pageUrl = `${baseUrl}/watch/empty`
    const probe = await profile.probe({
      origin: baseUrl,
      resourceId: 'empty',
      pageUrl,
      fields,
      fetch: fetchImpl
    })
    assert.equal(probe.title, 'Empty lesson')
    assert.deepEqual(probe.qualities, [])
    assert.equal(probe.defaultQuality, '')
    await assert.rejects(
      () =>
        profile.resolveStream({
          origin: baseUrl,
          resourceId: 'empty',
          pageUrl,
          fields,
          fetch: fetchImpl,
          quality: '720p'
        }),
      (error: unknown) => {
        assert.ok(error instanceof LmsError)
        assert.equal(error.kind, 'no-stream')
        assert.match(error.message, /capture/i)
        return true
      }
    )
  })
})

test('custom site store validates input, persists definitions and preserves ids on edit', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'lms-custom-sites.json')
    const store = new LmsCustomSiteStore(file)
    const input: LmsCustomSiteInput = {
      name: '  Learn   Hub ',
      pageUrl: 'https://learn.example.test/watch/*',
      loginUrl: 'https://learn.example.test/login',
      usernameField: 'student_id',
      passwordField: 'pass',
      extraFields: [
        { key: 'tenant', optional: true },
        { key: '   ', optional: false },
        { key: 'section' }
      ]
    }
    const saved = await store.save(input)
    assert.equal(saved.name, 'Learn Hub')
    assert.deepEqual(saved.origins, ['https://learn.example.test'])
    assert.equal(saved.pagePattern, '/watch/*')
    assert.deepEqual(saved.extraFields, [
      { key: 'tenant', optional: true },
      { key: 'section', optional: false }
    ])
    assert.ok(saved.id)
    assert.ok(saved.createdAt > 0)
    const raw = await readFile(file, 'utf8')
    assert.match(raw, /Learn Hub/)
    assert.doesNotMatch(raw, /"password"\s*:\s*"secret"/)

    const edited = await store.save({ ...input, id: saved.id, name: 'Learn Hub Two' })
    assert.equal(edited.id, saved.id)
    assert.equal(edited.createdAt, saved.createdAt)
    assert.equal(edited.name, 'Learn Hub Two')
    assert.equal((await store.list()).length, 1)

    const rootSite = await store.save({
      name: 'Generic Host',
      pageUrl: 'https://generic.example.test/',
      loginUrl: 'https://generic.example.test/signin',
      usernameField: 'user',
      passwordField: 'password'
    })
    assert.equal(rootSite.pagePattern, undefined)

    assert.throws(() => normalizeCustomSiteInput({ ...input, name: '   ' }))
    assert.throws(() => normalizeCustomSiteInput({ ...input, pageUrl: 'ftp://example.test/watch' }))
    assert.throws(() =>
      normalizeCustomSiteInput({ ...input, loginUrl: 'https://user:pass@example.test/login' })
    )
    assert.throws(() =>
      normalizeCustomSiteInput({
        ...input,
        usernameField: 'same',
        passwordField: 'same'
      })
    )
    assert.throws(() =>
      normalizeCustomSiteInput({
        ...input,
        extraFields: [{ key: 'student_id', optional: true }]
      })
    )
    assert.throws(() => normalizeCustomSiteInput({ ...input, extraFields: [{ key: 'bad key' }] }))
    await assert.rejects(() => store.save({ ...input, id: 'missing-id' }))

    await store.remove(saved.id)
    assert.equal((await store.list()).length, 1)
    assert.equal((await store.list())[0].id, rootSite.id)
  })
})

test('custom site accounts support optional fields and live profile lists', async () => {
  await withTempDir(async (dir) => {
    const site = { ...SITE }
    const custom = createCustomSiteProfile(site)
    const file = join(dir, 'lms-accounts.json')
    const store = new LmsAccountStore(file, fakeCrypto(), [createClassinoProfile()])
    await assert.rejects(() =>
      store.save({
        profileId: custom.id,
        origin: site.origins[0],
        fields: { student_id: 'ali', pass: 'secret' }
      })
    )
    store.setProfiles([createClassinoProfile(), custom])
    const saved = await store.save({
      profileId: custom.id,
      origin: site.origins[0],
      fields: { student_id: 'ali', pass: 'secret' }
    })
    assert.equal(saved.profileId, 'custom:site1')
    assert.equal(saved.origin, 'https://learn.example.test')
    assert.ok(saved.displayId.includes('***'))
    assert.deepEqual(await store.getFields(custom.id, 'https://learn.example.test'), {
      student_id: 'ali',
      pass: 'secret'
    })
    const raw = await readFile(file, 'utf8')
    assert.doesNotMatch(raw, /secret|ali/)
    await assert.rejects(() =>
      store.save({
        profileId: custom.id,
        origin: 'https://learn.example.test',
        fields: { student_id: 'ali' }
      })
    )
    await assert.rejects(() =>
      store.save({
        profileId: custom.id,
        origin: 'https://evil.example.test',
        fields: { student_id: 'ali', pass: 'secret' }
      })
    )
    await store.removeAllForProfile(custom.id)
    assert.equal((await store.list()).length, 0)
  })
})

test('registry exposes custom sites live and de-brands the built-in profile', async () => {
  try {
    refreshLmsCustomSites([])
    const builtIn = lmsAuthProfiles().find((profile) => profile.id === 'classino')
    assert.ok(builtIn)
    assert.equal(builtIn.name, 'Course site')
    assert.equal(builtIn.hideOrigin, true)
    assert.equal(lmsProfiles()[0].name, 'Course site')

    refreshLmsCustomSites([SITE])
    const profiles = lmsAuthProfiles()
    assert.equal(profiles.length, 2)
    const descriptor = profiles.find((profile) => profile.id === 'custom:site1')
    assert.ok(descriptor)
    assert.equal(descriptor.name, 'Learn Hub')
    assert.equal(descriptor.isCustom, true)
    assert.equal(descriptor.pagePattern, '/watch/*')
    assert.deepEqual(descriptor.origins, ['https://learn.example.test'])
    assert.equal(descriptor.fields.find((field) => field.key === 'tenant')?.optional, true)
    assert.equal(descriptor.fields.find((field) => field.key === 'student_id')?.optional, undefined)
    assert.deepEqual(lmsCustomMatchers(), [
      {
        id: 'custom:site1',
        origins: ['https://learn.example.test'],
        pagePattern: '/watch/*'
      }
    ])
    assert.ok(findLmsProfile('custom:site1'))
    assert.equal(findLmsProfileForUrl('https://learn.example.test/watch/abc')?.profile.id, 'custom:site1')
    assert.equal(findLmsProfileForUrl('https://learn.example.test/other'), null)

    const pageUrl = 'https://learn.example.test/watch/abc'
    const input = {
      url: pageUrl,
      kind: 'lms' as const,
      title: 'Lesson One',
      lms: {
        profileId: 'custom:site1',
        pageUrl,
        host: 'learn.example.test',
        quality: '720p'
      }
    }
    const accepted = validateLmsAddInput(pageUrl, input)
    assert.equal(accepted.ok, true)
    if (accepted.ok) {
      assert.equal(accepted.meta.profileId, 'custom:site1')
      assert.equal(accepted.meta.resourceId, 'abc')
      assert.equal(accepted.fileName, 'Lesson One_720p')
    }

    refreshLmsCustomSites([])
    const removed = validateLmsAddInput(pageUrl, input)
    assert.equal(removed.ok, false)
    if (!removed.ok) {
      assert.match(removed.message, /custom course site was removed/i)
      assert.match(removed.message, /Settings|capture/i)
    }
    const resolver = createLmsResolver({
      findProfile: () => undefined,
      getFields: async () => null,
      fetch: globalThis.fetch.bind(globalThis) as typeof fetch
    })
    const task = {
      id: 'task-1',
      url: pageUrl,
      kind: 'lms',
      status: 'queued',
      lms: {
        profileId: 'custom:site1',
        pageUrl,
        host: 'learn.example.test'
      }
    } as DownloadTask
    await assert.rejects(
      () => resolver.resolve(task, new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /removed/i)
        assert.match(error.message, /Settings|capture/i)
        return true
      }
    )
  } finally {
    refreshLmsCustomSites([])
  }
})
