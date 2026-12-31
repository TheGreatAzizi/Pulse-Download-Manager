import type { LmsAuthField, LmsQualityOption } from '../../shared/types.js'
import {
  LmsError,
  type LmsFetch,
  type LmsLoginInput,
  type LmsLoginResult,
  type LmsMatchedPage,
  type LmsProbeData,
  type LmsProfile,
  type LmsProfileContext,
  type LmsStreamResolution
} from './types.js'

export const CLASSINO_ORIGIN = 'https://panel.classino.com'
export const CLASSINO_API_BASE = 'https://panel.classino.com/api/v1'

export const CLASSINO_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  Accept: 'application/json',
  'accept-language': 'fa-IR',
  'X-Client-Platform': 'web',
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  Referer: 'https://panel.classino.com/',
  Origin: 'https://panel.classino.com'
}

const CLASSINO_FIELDS: LmsAuthField[] = [
  { key: 'mobile', type: 'text', autocomplete: 'username', labelKey: 'accounts.mobile' },
  { key: 'password', type: 'password', autocomplete: 'current-password', labelKey: 'accounts.password' }
]

const CLASSINO_PAGE_PATH =
  /^\/my-courses\/sessions\/([0-9a-f]{8}-[0-9a-f-]{27,})(?:\/video)?\/?$/i
const CLASSINO_ID = /[0-9a-f]{8}-[0-9a-f-]{27,}/i

const CODE_TO_ID: Record<string, string> = {
  MD: '360',
  HD: '720',
  FHD: '1080'
}

const ID_LABELS: Record<string, string> = {
  '360': '360p (MD)',
  '720': '720p (HD)',
  '1080': '1080p (FHD)'
}

function qualityOptionFromCode(code: string): LmsQualityOption {
  const upper = code.trim().toUpperCase()
  const id = CODE_TO_ID[upper] || code.trim()
  return { id, label: ID_LABELS[id] || id }
}

export function qualityOptionsFromCodes(codes: string[]): LmsQualityOption[] {
  return codes.map(qualityOptionFromCode)
}

export function extractClassinoQualities(data: unknown): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const visited = new WeakSet<object>()
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object') return
    if (visited.has(value)) return
    visited.add(value)
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    const object = value as Record<string, unknown>
    if (object.type === 'CLASS_SESSION_VIDEO' && object.quality) {
      const quality = String(object.quality).trim()
      if (quality && !seen.has(quality)) {
        seen.add(quality)
        found.push(quality)
      }
    }
    for (const child of Object.values(object)) walk(child)
  }
  walk(data)
  return found
}

export function mapClassinoQuality(requested: string, available: string[]): string {
  const wanted = requested.trim()
  const mapped = Object.entries(CODE_TO_ID).find(([, id]) => id === wanted)?.[0] || wanted
  if (!available.length) return mapped
  const match = available.find((quality) => quality.toUpperCase() === mapped.toUpperCase())
  return match || available[0]
}

export function findTitleDeep(value: unknown): string {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findTitleDeep(item)
      if (found) return found
    }
    return ''
  }
  if (!value || typeof value !== 'object') return ''
  const object = value as Record<string, unknown>
  for (const key of ['title', 'name', 'session_title', 'class_session_title']) {
    const candidate = object[key]
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  for (const child of Object.values(object)) {
    const found = findTitleDeep(child)
    if (found) return found
  }
  return ''
}

export function findUrlsDeep(value: unknown): string[] {
  const found: string[] = []
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      const lower = node.toLowerCase()
      if (
        /^https?:\/\//i.test(node) &&
        (lower.includes('.m3u8') ||
          lower.includes('.mp4') ||
          lower.includes('.smil') ||
          lower.includes('type=m3u8'))
      ) {
        found.push(node)
      }
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node && typeof node === 'object') {
      for (const child of Object.values(node as Record<string, unknown>)) walk(child)
    }
  }
  walk(value)
  return found
}

function tokenKey(origin: string): string {
  try {
    return new URL(origin).origin.toLowerCase()
  } catch {
    return String(origin || CLASSINO_ORIGIN).toLowerCase()
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw new LmsError('bad-response', 'The course site returned an invalid response.')
  }
}

function statusError(status: number, what: string): LmsError {
  if (status === 401 || status === 403) {
    return new LmsError('invalid-credentials', `The course site did not allow access to this ${what}.`, status)
  }
  if (status === 404) {
    return new LmsError('not-found', `The course site ${what} was not found.`, status)
  }
  return new LmsError('server', `The course site returned HTTP ${status} for the ${what}.`, status)
}

export interface ClassinoProfileOptions {
  apiBase?: string
}

export function createClassinoProfile(options: ClassinoProfileOptions = {}): LmsProfile {
  const apiBase = (options.apiBase || CLASSINO_API_BASE).replace(/\/+$/, '')
  const tokens = new Map<string, string>()

  const profile: LmsProfile = {
    id: 'classino',
    name: 'Course site',
    origins: [CLASSINO_ORIGIN],
    fixedOrigin: true,
    hideOrigin: true,
    fields: CLASSINO_FIELDS,

    match(raw: string): LmsMatchedPage | null {
      let url: URL
      try {
        url = new URL(raw)
      } catch {
        return null
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
      if (url.hostname.toLowerCase() !== 'panel.classino.com') return null
      const match = CLASSINO_PAGE_PATH.exec(url.pathname)
      if (!match) return null
      const resourceId = match[1].match(CLASSINO_ID)?.[0] || match[1]
      return { origin: url.origin, resourceId, pageUrl: url.toString() }
    },

    async login(input: LmsLoginInput): Promise<LmsLoginResult> {
      const mobile = (input.fields.mobile || '').trim()
      const password = input.fields.password || ''
      if (!mobile || !password) {
        return {
          ok: false,
          reason: 'invalid-credentials',
          message: 'Enter your mobile number and password.'
        }
      }
      let response: Response
      try {
        response = await input.fetch(`${apiBase}/auth/login/password`, {
          method: 'POST',
          headers: { ...CLASSINO_HEADERS },
          body: JSON.stringify({ mobile, password }),
          signal: input.signal
        })
      } catch {
        return { ok: false, reason: 'network', message: 'Could not reach the course site.' }
      }
      if (!response.ok) {
        if ([400, 401, 403, 422].includes(response.status)) {
          return {
            ok: false,
            reason: 'invalid-credentials',
            message: 'Invalid mobile number or password.'
          }
        }
        return {
          ok: false,
          reason: 'network',
          message: `Course site sign-in failed (HTTP ${response.status}).`
        }
      }
      let data: unknown
      try {
        data = await response.json()
      } catch {
        return { ok: false, reason: 'network', message: 'Course site sign-in returned an invalid response.' }
      }
      const token =
        data && typeof data === 'object' && typeof (data as Record<string, unknown>).token === 'string'
          ? String((data as Record<string, unknown>).token).trim()
          : ''
      if (!token) {
        return {
          ok: false,
          reason: 'network',
          message: 'Course site sign-in response did not include a token.'
        }
      }
      tokens.set(tokenKey(input.origin), token)
      return { ok: true, token }
    },

    async probe(ctx: LmsProfileContext): Promise<LmsProbeData> {
      const data = await loadDetail(ctx)
      const codes = extractClassinoQualities(data)
      const qualities = qualityOptionsFromCodes(codes)
      return {
        title: findTitleDeep(data),
        qualities,
        defaultQuality: qualities[0]?.id || ''
      }
    },

    async resolveStream(
      ctx: LmsProfileContext & { quality: string }
    ): Promise<LmsStreamResolution> {
      const data = await loadDetail(ctx)
      const codes = extractClassinoQualities(data)
      const quality = mapClassinoQuality(ctx.quality, codes)
      const url = `${apiBase}/resource/course/class-session/${encodeURIComponent(
        ctx.resourceId
      )}/watch/video/offline/${encodeURIComponent(quality)}`
      const { response, token } = await authorizedFetch(
        url,
        {
          method: 'POST',
          headers: { ...CLASSINO_HEADERS },
          body: JSON.stringify({ class_session_id: ctx.resourceId, quality })
        },
        ctx
      )
      if (!response.ok) throw statusError(response.status, 'video stream')
      const body = await readJson(response)
      const streamUrl = findUrlsDeep(body)[0]
      if (!streamUrl) {
        throw new LmsError('no-stream', 'No downloadable stream was found for this session.')
      }
      const manifest = /\.mp4(?:[?#]|$)/i.test(streamUrl) ? 'mp4' : 'hls'
      return {
        url: streamUrl,
        manifest,
        headers: { ...CLASSINO_HEADERS, Authorization: `Bearer ${token}` }
      }
    },

    invalidateToken(origin?: string): void {
      if (origin) tokens.delete(tokenKey(origin))
      else tokens.clear()
    }
  }

  async function doFetch(
    url: string,
    init: RequestInit,
    fetchImpl: LmsFetch,
    signal?: AbortSignal
  ): Promise<Response> {
    try {
      return await fetchImpl(url, { ...init, signal })
    } catch (error) {
      if (signal?.aborted) {
        throw new LmsError('network', 'The request was canceled.')
      }
      throw new LmsError('network', 'Could not reach the course site.')
    }
  }

  async function authorizedFetch(
    url: string,
    init: RequestInit,
    ctx: LmsProfileContext
  ): Promise<{ response: Response; token: string }> {
    const key = tokenKey(ctx.origin)
    let token = tokens.get(key)
    if (!token) {
      const result = await profile.login({
        origin: ctx.origin,
        fields: ctx.fields,
        fetch: ctx.fetch,
        signal: ctx.signal
      })
      if (!result.ok) throw new LmsError(result.reason, result.message)
      token = result.token
    }

    const send = async (authToken: string): Promise<Response> => {
      const headers: Record<string, string> = {
        ...CLASSINO_HEADERS,
        ...((init.headers as Record<string, string> | undefined) || {}),
        Authorization: `Bearer ${authToken}`
      }
      return doFetch(url, { ...init, headers }, ctx.fetch, ctx.signal)
    }

    let response = await send(token)
    if (response.status === 401) {
      try {
        await response.body?.cancel()
      } catch {
        /* body already closed */
      }
      tokens.delete(key)
      const result = await profile.login({
        origin: ctx.origin,
        fields: ctx.fields,
        fetch: ctx.fetch,
        signal: ctx.signal
      })
      if (!result.ok) throw new LmsError(result.reason, result.message)
      token = result.token
      response = await send(token)
      if (response.status === 401) {
        try {
          await response.body?.cancel()
        } catch {
          /* body already closed */
        }
        tokens.delete(key)
        throw new LmsError(
          'invalid-credentials',
          'The course site rejected the saved account.',
          401
        )
      }
    }
    return { response, token }
  }

  async function loadDetail(ctx: LmsProfileContext): Promise<unknown> {
    const { response } = await authorizedFetch(
      `${apiBase}/course/class-session/${encodeURIComponent(ctx.resourceId)}`,
      { method: 'GET' },
      ctx
    )
    if (!response.ok) throw statusError(response.status, 'session')
    return readJson(response)
  }

  return profile
}
