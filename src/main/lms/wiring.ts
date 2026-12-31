import type {
  AddDownloadInput,
  DownloadTask,
  LmsTaskMeta
} from '../../shared/types.js'
import { lmsPageInfo } from '../../shared/urls.js'
import { findLmsProfileForUrl, lmsCustomMatchers } from './registry.js'
import { buildLmsFileName, sanitizeLmsTitle } from './names.js'
import { LmsError, type LmsFetch, type LmsProfile } from './types.js'
import type { LmsResolver } from './engine.js'

/** Pseudo profile id used for browser-extension captured streams. */
export const CAPTURE_PROFILE_ID = 'capture'

export const CAPTURE_AGAIN_MESSAGE =
  'The captured stream link is no longer valid. Play the page in the browser and capture the stream again.'

export type LmsProbeReason =
  | 'missing-account'
  | 'invalid-credentials'
  | 'secure-storage-unavailable'
  | 'network'

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** Guess the manifest kind from a captured stream URL. */
export function manifestFromStreamUrl(streamUrl: string): 'hls' | 'mp4' {
  return /\.mp4(?:[?#]|$)/i.test(streamUrl) ? 'mp4' : 'hls'
}

/** Usage-log host for an LMS task: the stored page host, else the task URL host. */
export function lmsUsageHost(task: DownloadTask): string {
  const stored = task.lms?.host
  if (stored) return stored.toLowerCase()
  try {
    return new URL(task.url).hostname.replace(/^www\./i, '').toLowerCase() || 'unknown'
  } catch {
    return 'unknown'
  }
}

export function isCaptureMeta(meta: LmsTaskMeta | undefined): boolean {
  if (!meta) return false
  return meta.profileId === CAPTURE_PROFILE_ID || meta.captured === true
}

export type LmsAddValidation =
  | { ok: true; meta: LmsTaskMeta; title: string; fileName: string }
  | { ok: false; message: string }

/**
 * Validate and normalize the LMS metadata attached to an add-download request.
 * Profile tasks are re-matched through the configured custom-site registry so
 * the stored metadata is authoritative; capture tasks only need a valid page
 * and stream URL.
 */
export function validateLmsAddInput(rawUrl: string, input: AddDownloadInput): LmsAddValidation {
  const meta = input.lms
  if (!meta || typeof meta.profileId !== 'string' || !meta.profileId.trim()) {
    return {
      ok: false,
      message: 'Run the course link check first so Pulse can prepare this download.'
    }
  }
  const pageUrlRaw = (meta.pageUrl || rawUrl || '').trim()
  if (!isHttpUrl(pageUrlRaw)) {
    return { ok: false, message: 'The course page link is not valid.' }
  }
  let pageUrl: URL
  try {
    pageUrl = new URL(pageUrlRaw)
  } catch {
    return { ok: false, message: 'The course page link is not valid.' }
  }
  const pageInfo = lmsPageInfo(pageUrl.toString(), lmsCustomMatchers())
  if (!pageInfo) {
    return {
      ok: false,
      message: meta.profileId.startsWith('custom:')
        ? 'This custom course site was removed. Add it again in Settings, Accounts or capture the stream from the browser extension.'
        : 'The course page link is not a recognized course video page.'
    }
  }
  const quality = typeof meta.quality === 'string' ? meta.quality.trim() : ''
  const title = (input.title || '').trim()
  const requestedFileName =
    typeof input.fileName === 'string'
      ? sanitizeLmsTitle(input.fileName.trim().replace(/\.mp4$/i, ''))
      : ''
  const fileName = requestedFileName || buildLmsFileName(title, quality)

  if (isCaptureMeta(meta)) {
    const streamUrl = (meta.streamUrl || '').trim()
    if (!streamUrl || !isHttpUrl(streamUrl)) {
      return { ok: false, message: CAPTURE_AGAIN_MESSAGE }
    }
    return {
      ok: true,
      meta: {
        profileId: CAPTURE_PROFILE_ID,
        pageUrl: pageUrl.toString(),
        host: pageInfo.host,
        resourceId: pageInfo.resourceId,
        quality: quality || undefined,
        streamUrl,
        manifest: meta.manifest === 'mp4' ? 'mp4' : manifestFromStreamUrl(streamUrl),
        captured: true,
        capturedAt: Date.now()
      },
      title: title || fileName,
      fileName
    }
  }

  const found = findLmsProfileForUrl(pageUrl.toString())
  if (!found) {
    return {
      ok: false,
      message: meta.profileId.startsWith('custom:')
        ? 'This custom course site was removed. Add it again in Settings, Accounts or capture the stream from the browser extension.'
        : 'No configured course site matches this page. Add it in Settings, Accounts or use the browser extension to capture the stream instead.'
    }
  }
  return {
    ok: true,
    meta: {
      profileId: found.profile.id,
      pageUrl: found.match.pageUrl,
      host: pageInfo.host,
      resourceId: found.match.resourceId,
      quality: quality || undefined,
      qualityLabel: typeof meta.qualityLabel === 'string' ? meta.qualityLabel : undefined
    },
    title: title || fileName,
    fileName
  }
}

/** Map a profile error to the safe probe reason shown in the UI. */
export function classifyLmsError(
  error: unknown
): { reason: LmsProbeReason; message: string } | null {
  if (!(error instanceof LmsError)) return null
  switch (error.kind) {
    case 'missing-account':
    case 'invalid-credentials':
    case 'secure-storage-unavailable':
    case 'network':
      return { reason: error.kind, message: error.message }
    default:
      return null
  }
}

export interface LmsResolverDeps {
  findProfile(profileId: string): LmsProfile | undefined
  getFields(profileId: string, origin: string): Promise<Record<string, string> | null>
  fetch: LmsFetch
}

/**
 * Build the engine resolver. Capture tasks reuse the persisted stream URL and
 * task-scoped headers. Profile tasks load the saved account, resolve a fresh
 * stream on every start, and never persist the returned auth headers.
 */
export function createLmsResolver(deps: LmsResolverDeps): LmsResolver {
  return {
    async resolve(task: DownloadTask): Promise<{
      url: string
      headers: Record<string, string>
      manifest: 'hls' | 'mp4'
      cookieOrigins?: string[]
    }> {
      const meta = task.lms
      if (!meta) {
        throw new Error('This course video task is missing its metadata.')
      }
      if (isCaptureMeta(meta)) {
        const streamUrl = (meta.streamUrl || '').trim()
        if (!streamUrl || !isHttpUrl(streamUrl)) {
          throw new Error(CAPTURE_AGAIN_MESSAGE)
        }
        return {
          url: streamUrl,
          headers: { ...(task.headers || {}) },
          manifest:
            meta.manifest === 'mp4' || meta.manifest === 'hls'
              ? meta.manifest
              : manifestFromStreamUrl(streamUrl)
        }
      }
      const profile = deps.findProfile(meta.profileId)
      if (!profile) {
        throw new Error(
          meta.profileId.startsWith('custom:')
            ? 'This custom course site was removed. Add it again in Settings, Accounts or capture the stream from the browser extension.'
            : 'The sign-in profile for this course video is no longer available.'
        )
      }
      let origin: string
      try {
        origin = new URL(meta.pageUrl).origin
      } catch {
        throw new Error('The course page link is not valid.')
      }
      const fields = await deps.getFields(profile.id, origin)
      if (!fields) {
        throw new LmsError(
          'missing-account',
          `Sign in to ${profile.name} in Settings, Accounts to download this session.`
        )
      }
      const resolution = await profile.resolveStream({
        origin,
        resourceId: meta.resourceId || '',
        pageUrl: meta.pageUrl,
        fields,
        fetch: deps.fetch,
        quality: meta.quality || ''
      })
      return {
        url: resolution.url,
        headers: { ...(resolution.headers || {}) },
        manifest: resolution.manifest,
        ...(resolution.cookieOrigins ? { cookieOrigins: [...resolution.cookieOrigins] } : {})
      }
    }
  }
}