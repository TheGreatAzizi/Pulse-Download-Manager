import assert from 'node:assert/strict'
import test from 'node:test'
import type { AddDownloadInput, DownloadTask, LmsCustomSite, LmsTaskMeta } from '../src/shared/types.js'
import { LmsError } from '../src/main/lms/types.js'
import { refreshLmsCustomSites } from '../src/main/lms/registry.js'
import {
  CAPTURE_AGAIN_MESSAGE,
  CAPTURE_PROFILE_ID,
  classifyLmsError,
  createLmsResolver,
  lmsUsageHost,
  manifestFromStreamUrl,
  validateLmsAddInput
} from '../src/main/lms/wiring.js'

const COURSE_PAGE =
  'https://course.example.test/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video'
const GENERIC_PAGE = 'https://lms.example.test/courses/sessions/abcd1234/video'
const CUSTOM_SITE: LmsCustomSite = {
  id: 'test-course',
  name: 'Test course',
  origins: ['https://course.example.test'],
  pagePattern: '/my-courses/sessions/*',
  loginUrl: 'https://course.example.test/login',
  usernameField: 'username',
  passwordField: 'password',
  extraFields: [],
  createdAt: 1,
  updatedAt: 1
}

refreshLmsCustomSites([CUSTOM_SITE])

function baseInput(overrides: Partial<AddDownloadInput> = {}): AddDownloadInput {
  return { url: COURSE_PAGE, ...overrides }
}

test('validateLmsAddInput accepts a configured course page with profile metadata', () => {
  const result = validateLmsAddInput(
    COURSE_PAGE,
    baseInput({
      kind: 'lms',
      title: 'Lesson One',
      lms: {
        profileId: 'custom:test-course',
        pageUrl: COURSE_PAGE,
        host: 'course.example.test'
      }
    })
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.meta.profileId, 'custom:test-course')
  assert.equal(result.meta.resourceId, '12345678-1234-1234-1234-123456789abc')
  assert.equal(result.meta.captured, undefined)
  assert.equal(result.fileName, 'Lesson One_video')
  assert.equal(result.title, 'Lesson One')
})

test('validateLmsAddInput honors an edited file name and strips a trailing mp4', () => {
  const custom = validateLmsAddInput(
    COURSE_PAGE,
    baseInput({
      kind: 'lms',
      title: 'Lesson One',
      fileName: 'My:Lesson?.mp4',
      lms: {
        profileId: 'custom:test-course',
        pageUrl: COURSE_PAGE,
        host: 'course.example.test',
        quality: '720'
      }
    })
  )
  assert.equal(custom.ok, true)
  if (!custom.ok) return
  assert.equal(custom.fileName, 'My-Lesson-')
  assert.equal(custom.title, 'Lesson One')

  const fallback = validateLmsAddInput(
    COURSE_PAGE,
    baseInput({
      kind: 'lms',
      title: 'Lesson One',
      fileName: '.mp4',
      lms: {
        profileId: 'custom:test-course',
        pageUrl: COURSE_PAGE,
        host: 'course.example.test',
        quality: '720'
      }
    })
  )
  assert.equal(fallback.ok, true)
  if (!fallback.ok) return
  assert.equal(fallback.fileName, 'Lesson One_720')
})

test('validateLmsAddInput rejects a recognized LMS page without metadata', () => {
  const result = validateLmsAddInput(COURSE_PAGE, baseInput({ kind: 'lms' }))
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.message, /link check|probe|course/i)
})

test('validateLmsAddInput rejects generic LMS pages that no profile matches', () => {
  const result = validateLmsAddInput(
    GENERIC_PAGE,
    baseInput({
      kind: 'lms',
      lms: { profileId: 'custom:test-course', pageUrl: GENERIC_PAGE, host: 'lms.example.test' }
    })
  )
  assert.equal(result.ok, false)
})

test('validateLmsAddInput accepts capture metadata with a stream url', () => {
  const result = validateLmsAddInput(
    GENERIC_PAGE,
    baseInput({
      url: 'https://cdn.example.test/stream/master.m3u8',
      kind: 'lms',
      lms: {
        profileId: CAPTURE_PROFILE_ID,
        pageUrl: GENERIC_PAGE,
        host: 'lms.example.test',
        streamUrl: 'https://cdn.example.test/stream/master.m3u8',
        manifest: 'hls',
        captured: true
      }
    })
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.meta.captured, true)
  assert.equal(result.meta.streamUrl, 'https://cdn.example.test/stream/master.m3u8')
  assert.equal(result.meta.manifest, 'hls')
  assert.equal(result.meta.host, 'lms.example.test')
})

test('validateLmsAddInput rejects capture metadata without a stream url', () => {
  const result = validateLmsAddInput(
    GENERIC_PAGE,
    baseInput({
      kind: 'lms',
      lms: {
        profileId: CAPTURE_PROFILE_ID,
        pageUrl: GENERIC_PAGE,
        host: 'lms.example.test',
        captured: true
      }
    })
  )
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.message, /capture/i)
})

test('validateLmsAddInput rejects non-http page and stream urls', () => {
  const badPage = validateLmsAddInput(
    'ftp://example.test/x',
    baseInput({
      url: 'ftp://example.test/x',
      kind: 'lms',
      lms: { profileId: CAPTURE_PROFILE_ID, pageUrl: 'ftp://example.test/x', host: 'example.test', streamUrl: 'ftp://a/b.mp4', captured: true }
    })
  )
  assert.equal(badPage.ok, false)
  const badStream = validateLmsAddInput(
    GENERIC_PAGE,
    baseInput({
      kind: 'lms',
      lms: {
        profileId: CAPTURE_PROFILE_ID,
        pageUrl: GENERIC_PAGE,
        host: 'lms.example.test',
        streamUrl: 'file:///C:/evil.mp4',
        captured: true
      }
    })
  )
  assert.equal(badStream.ok, false)
})

test('manifestFromStreamUrl classifies mp4 and hls streams', () => {
  assert.equal(manifestFromStreamUrl('https://cdn.test/a.mp4?token=1'), 'mp4')
  assert.equal(manifestFromStreamUrl('https://cdn.test/a.m3u8'), 'hls')
  assert.equal(manifestFromStreamUrl('https://cdn.test/download?id=9'), 'hls')
})

test('classifyLmsError maps profile errors to safe probe reasons', () => {
  assert.equal(classifyLmsError(new LmsError('missing-account', 'x'))?.reason, 'missing-account')
  assert.equal(classifyLmsError(new LmsError('invalid-credentials', 'x'))?.reason, 'invalid-credentials')
  assert.equal(
    classifyLmsError(new LmsError('secure-storage-unavailable', 'x'))?.reason,
    'secure-storage-unavailable'
  )
  assert.equal(classifyLmsError(new LmsError('network', 'x'))?.reason, 'network')
  assert.equal(classifyLmsError(new Error('boom')), null)
})

test('lmsUsageHost prefers the stored LMS page host', () => {
  const task = {
    kind: 'lms',
    url: 'https://other.example.test/page',
    lms: { profileId: 'test-course', pageUrl: COURSE_PAGE, host: 'Course.Example.Test' }
  } as unknown as DownloadTask
  assert.equal(lmsUsageHost(task), 'course.example.test')
  const fallback = {
    kind: 'lms',
    url: 'https://Lms.Example.Test/courses/sessions/abcd1234/video'
  } as unknown as DownloadTask
  assert.equal(lmsUsageHost(fallback), 'lms.example.test')
})

interface FakeProfile {
  id: string
  calls: Array<{ origin: string; resourceId: string; quality: string; fields: Record<string, string> }>
}

function fakeResolverProfile(): FakeProfile {
  return { id: 'test-course', calls: [] }
}

test('createLmsResolver returns captured stream data for capture tasks', async () => {
  const meta: LmsTaskMeta = {
    profileId: CAPTURE_PROFILE_ID,
    pageUrl: GENERIC_PAGE,
    host: 'lms.example.test',
    streamUrl: 'https://cdn.example.test/stream/master.m3u8',
    manifest: 'hls',
    captured: true
  }
  const task = { id: 't1', lms: meta, headers: { Cookie: 'session=abc' } } as unknown as DownloadTask
  const resolver = createLmsResolver({
    findProfile: () => undefined,
    getFields: async () => null,
    fetch: async () => new Response('')
  })
  const resolution = await resolver.resolve(task, new AbortController().signal)
  assert.equal(resolution.url, meta.streamUrl)
  assert.equal(resolution.manifest, 'hls')
  assert.deepEqual(resolution.headers, { Cookie: 'session=abc' })
})

test('createLmsResolver throws a capture-again error when the stream url is missing', async () => {
  const task = {
    id: 't2',
    lms: { profileId: CAPTURE_PROFILE_ID, pageUrl: GENERIC_PAGE, host: 'lms.example.test', captured: true }
  } as unknown as DownloadTask
  const resolver = createLmsResolver({
    findProfile: () => undefined,
    getFields: async () => null,
    fetch: async () => new Response('')
  })
  await assert.rejects(
    () => resolver.resolve(task, new AbortController().signal),
    (error: unknown) => (error as Error).message === CAPTURE_AGAIN_MESSAGE
  )
})

test('createLmsResolver loads saved fields and resolves profile streams', async () => {
  const profile = fakeResolverProfile()
  const task = {
    id: 't3',
    lms: {
      profileId: 'test-course',
      pageUrl: COURSE_PAGE,
      host: 'course.example.test',
      resourceId: '12345678-1234-1234-1234-123456789abc',
      quality: '720'
    }
  } as unknown as DownloadTask
  const resolver = createLmsResolver({
    findProfile: (id) =>
      id === 'test-course'
        ? ({
            id: 'test-course',
            async resolveStream(ctx: { origin: string; resourceId: string; fields: Record<string, string>; quality: string }) {
              profile.calls.push(ctx)
              return {
                url: 'https://cdn.course.test/x.m3u8',
                headers: { Authorization: 'Bearer token' },
                manifest: 'hls' as const
              }
            }
          } as never)
        : undefined,
    getFields: async (profileId) =>
      profileId === 'test-course' ? { username: 'course-user', password: 'secret' } : null,
    fetch: async () => new Response('')
  })
  const resolution = await resolver.resolve(task, new AbortController().signal)
  assert.equal(resolution.url, 'https://cdn.course.test/x.m3u8')
  assert.equal(profile.calls.length, 1)
  assert.equal(profile.calls[0].quality, '720')
  assert.equal(profile.calls[0].fields.password, 'secret')
})

test('createLmsResolver refuses profile tasks without a saved account', async () => {
  const task = {
    id: 't4',
    lms: { profileId: 'test-course', pageUrl: COURSE_PAGE, host: 'course.example.test', resourceId: 'abc' }
  } as unknown as DownloadTask
  const resolver = createLmsResolver({
    findProfile: () =>
      ({
        id: 'test-course',
        async resolveStream() {
          throw new Error('should not be called')
        }
      } as never),
    getFields: async () => null,
    fetch: async () => new Response('')
  })
  await assert.rejects(
    () => resolver.resolve(task, new AbortController().signal),
    (error: unknown) => error instanceof LmsError && error.kind === 'missing-account'
  )
})