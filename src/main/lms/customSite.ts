import type {
  LmsAuthField,
  LmsCustomSite,
  LmsQualityOption
} from '../../shared/types.js'
import { lmsPageInfo, lmsPatternMatches } from '../../shared/urls.js'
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

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const MAX_HTML_BYTES = 2_000_000
const MAX_PLAYLIST_BYTES = 1_000_000
const MAX_HLS_PLAYLISTS = 5
const MAX_LOGIN_HOPS = 6

interface DiscoveredStream {
  id: string
  label: string
  url: string
  manifest: 'hls' | 'mp4'
}

interface PlaylistVariant {
  url: string
  width?: number
  height?: number
  bandwidth?: number
}

function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin.toLowerCase()
  } catch {
    return null
  }
}

function tokenKey(origin: string): string {
  try {
    return new URL(origin).origin.toLowerCase()
  } catch {
    return String(origin || '').trim().toLowerCase()
  }
}

function customResourceId(rawSegments: string[], genericId?: string): string {
  if (genericId) return genericId
  const last = rawSegments[rawSegments.length - 1] || 'page'
  return last.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 128) || 'page'
}

function cancelBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined)
  } catch {
    /* body already closed */
  }
}

function setCookieHeaders(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof headers.getSetCookie === 'function') {
    try {
      const list = headers.getSetCookie()
      if (Array.isArray(list)) return list
    } catch {
      /* fall through to single header */
    }
  }
  const single = response.headers.get('set-cookie')
  return single ? [single] : []
}

function collectCookies(response: Response, cookies: Map<string, string>): void {
  for (const header of setCookieHeaders(response)) {
    const pair = header.split(';')[0]?.trim() || ''
    const index = pair.indexOf('=')
    if (index <= 0) continue
    const name = pair.slice(0, index).trim()
    const value = pair.slice(index + 1).trim()
    if (!name) continue
    if (!value && /max-age\s*=\s*0/i.test(header)) {
      cookies.delete(name)
      continue
    }
    cookies.set(name, value)
  }
}

function cookieHeader(cookies: Map<string, string>): string {
  return [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
}

function baseHeaders(): Record<string, string> {
  return {
    'User-Agent': BROWSER_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  }
}

async function readTextCapped(response: Response, limit: number): Promise<string> {
  const text = await response.text()
  return text.length > limit ? text.slice(0, limit) : text
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
}

function extractTitle(html: string): string {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  const og =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i)?.[1]
  const raw = (og || title || '').replace(/<[^>]*>/g, ' ')
  return decodeEntities(raw).replace(/\s+/g, ' ').trim().slice(0, 200)
}

function cleanCandidateUrl(value: string, baseUrl: string): string | null {
  const trimmed = value.trim().replace(/[),.;]+$/g, '').replace(/&amp;/gi, '&')
  if (!trimmed) return null
  try {
    const resolved = new URL(trimmed, baseUrl)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
    const href = resolved.toString()
    if (!/\.m3u8(?:[?#]|$)/i.test(href) && !/\.mp4(?:[?#]|$)/i.test(href)) return null
    return href
  } catch {
    return null
  }
}

/**
 * Extract candidate HLS and MP4 URLs from page HTML or inline player JSON.
 * Relative URLs are resolved against the page. This is intentionally
 * best-effort and never fabricates a stream URL.
 */
export function discoverMediaUrls(html: string, pageUrl: string): string[] {
  const normalized = html
    .replace(/\\u002[fF]/g, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&')
  const found: string[] = []
  const seen = new Set<string>()
  const push = (raw: string): void => {
    const candidate = cleanCandidateUrl(raw, pageUrl)
    if (!candidate || seen.has(candidate)) return
    seen.add(candidate)
    found.push(candidate)
  }
  const absolute = /(?:https?:)?\/\/[^\s"'<>`\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>`\\]*)?/gi
  for (const match of normalized.matchAll(absolute)) {
    let raw = match[0]
    if (raw.startsWith('//')) raw = `https:${raw}`
    push(raw)
  }
  const withoutAbsolute = normalized.replace(absolute, ' ')
  const relative =
    /(?:^|[\s"'=(:,])((?:\.{0,2}\/)?[A-Za-z0-9_\-./%~]+?\.(?:m3u8|mp4)(?:\?[A-Za-z0-9_\-./%&=]+)?)/gi
  for (const match of withoutAbsolute.matchAll(relative)) {
    push(match[1])
  }
  const hls = found.filter((url) => /\.m3u8(?:[?#]|$)/i.test(url))
  const mp4 = found.filter((url) => /\.mp4(?:[?#]|$)/i.test(url))
  return [...hls, ...mp4]
}

function parseAttributes(line: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi
  for (const match of line.matchAll(pattern)) {
    const key = match[1].toUpperCase()
    let value = (match[2] || '').trim()
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    attributes[key] = value
  }
  return attributes
}

/** Parse `#EXT-X-STREAM-INF` entries from an HLS master playlist. */
export function parseMasterPlaylist(
  playlist: string,
  playlistUrl: string
): PlaylistVariant[] {
  const lines = playlist.split(/\r?\n/)
  const variants: PlaylistVariant[] = []
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (!line.toUpperCase().startsWith('#EXT-X-STREAM-INF')) continue
    const attributes = parseAttributes(line)
    let uri = ''
    for (let next = index + 1; next < lines.length; next++) {
      const candidate = lines[next].trim()
      if (!candidate) continue
      if (candidate.startsWith('#')) break
      uri = candidate
      break
    }
    if (!uri) continue
    let resolved: URL
    try {
      resolved = new URL(uri, playlistUrl)
    } catch {
      continue
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue
    const resolution = (attributes.RESOLUTION || '').match(/^(\d+)x(\d+)$/i)
    const bandwidth = Number(attributes.BANDWIDTH)
    variants.push({
      url: resolved.toString(),
      width: resolution ? Number(resolution[1]) : undefined,
      height: resolution ? Number(resolution[2]) : undefined,
      bandwidth: Number.isFinite(bandwidth) && bandwidth > 0 ? bandwidth : undefined
    })
  }
  variants.sort((left, right) => {
    const heightDiff = (right.height || 0) - (left.height || 0)
    if (heightDiff !== 0) return heightDiff
    return (right.bandwidth || 0) - (left.bandwidth || 0)
  })
  return variants
}

function uniqueId(base: string, used: Set<string>): string {
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`
    suffix++
  }
  used.add(candidate)
  return candidate
}

function profileFields(site: LmsCustomSite): LmsAuthField[] {
  const fields: LmsAuthField[] = [
    {
      key: site.usernameField,
      type: 'text',
      autocomplete: 'username',
      labelKey: 'accounts.username'
    },
    {
      key: site.passwordField,
      type: 'password',
      autocomplete: 'current-password',
      labelKey: 'accounts.password'
    }
  ]
  for (const extra of site.extraFields) {
    fields.push({
      key: extra.key,
      type: 'text',
      autocomplete: 'off',
      labelKey: extra.key,
      optional: extra.optional
    })
  }
  return fields
}

export function createCustomSiteProfile(site: LmsCustomSite): LmsProfile {
  const sessions = new Map<string, string>()
  const origins = site.origins
    .map(normalizeOrigin)
    .filter((value): value is string => Boolean(value))
  const fields = profileFields(site)

  async function ensureSession(ctx: {
    origin: string
    fields: Record<string, string>
    fetch: LmsFetch
    signal?: AbortSignal
  }): Promise<{ token: string; key: string }> {
    const key = tokenKey(ctx.origin)
    let token = sessions.get(key)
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
    return { token, key }
  }

  async function fetchWithSession(
    ctx: LmsProfileContext,
    url: string,
    init: RequestInit = {}
  ): Promise<Response> {
    const initial = await ensureSession(ctx)
    const key = initial.key
    let token = initial.token
    const targetOrigin = normalizeOrigin(url)
    const sameSite = !!targetOrigin && origins.includes(targetOrigin)
    const send = async (cookie: string): Promise<Response> => {
      try {
        return await ctx.fetch(url, {
          ...init,
          headers: {
            ...baseHeaders(),
            Referer: ctx.pageUrl,
            ...((init.headers as Record<string, string> | undefined) || {}),
            ...(sameSite ? { Cookie: cookie } : {})
          },
          signal: ctx.signal
        })
      } catch {
        if (ctx.signal?.aborted) throw new LmsError('network', 'The request was canceled.')
        throw new LmsError('network', 'Could not reach the course site.')
      }
    }
    let response = await send(token)
    if (response.status === 401 || response.status === 403) {
      cancelBody(response)
      sessions.delete(key)
      const retry = await ensureSession(ctx)
      token = retry.token
      response = await send(token)
      if (response.status === 401 || response.status === 403) {
        cancelBody(response)
        sessions.delete(retry.key)
        throw new LmsError('invalid-credentials', 'The site rejected the saved account.', response.status)
      }
    }
    const responseOrigin = normalizeOrigin(response.url) || targetOrigin
    if (responseOrigin && origins.includes(responseOrigin)) {
      const cookies = new Map<string, string>()
      for (const pair of token.split('; ')) {
        const index = pair.indexOf('=')
        if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1))
      }
      collectCookies(response, cookies)
      if (cookies.size) sessions.set(tokenKey(ctx.origin), cookieHeader(cookies))
    }
    return response
  }

  async function fetchLessonHtml(ctx: LmsProfileContext): Promise<{ html: string; session: string }> {
    const response = await fetchWithSession(ctx, ctx.pageUrl, { method: 'GET' })
    if (!response.ok) {
      cancelBody(response)
      if (response.status === 401 || response.status === 403) {
        throw new LmsError('invalid-credentials', 'The site rejected the saved account.', response.status)
      }
      if (response.status === 404) {
        throw new LmsError('not-found', 'The course page was not found.', response.status)
      }
      throw new LmsError('server', `The course site returned HTTP ${response.status}.`, response.status)
    }
    const html = await readTextCapped(response, MAX_HTML_BYTES)
    const session = sessions.get(tokenKey(ctx.origin)) || ''
    return { html, session }
  }

  async function discoverStreams(
    ctx: LmsProfileContext,
    html: string
  ): Promise<DiscoveredStream[]> {
    const candidates = discoverMediaUrls(html, ctx.pageUrl)
    const hls = candidates.filter((url) => /\.m3u8(?:[?#]|$)/i.test(url))
    const mp4 = candidates.filter((url) => /\.mp4(?:[?#]|$)/i.test(url))
    const streams: DiscoveredStream[] = []
    const usedIds = new Set<string>()

    let hlsIndex = 0
    for (const candidate of hls) {
      hlsIndex++
      if (hlsIndex > MAX_HLS_PLAYLISTS) {
        streams.push({
          id: uniqueId(`hls-${hlsIndex}`, usedIds),
          label: `HLS ${hlsIndex}`,
          url: candidate,
          manifest: 'hls'
        })
        continue
      }
      let playlistText: string | null = null
      try {
        const response = await fetchWithSession(ctx, candidate, {
          method: 'GET',
          headers: { Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, */*' }
        })
        if (response.ok) playlistText = await readTextCapped(response, MAX_PLAYLIST_BYTES)
        else cancelBody(response)
      } catch {
        playlistText = null
      }
      if (playlistText && /#EXT-X-STREAM-INF/i.test(playlistText)) {
        const variants = parseMasterPlaylist(playlistText, candidate)
        if (variants.length) {
          let index = 0
          for (const variant of variants) {
            index++
            const baseId = variant.height ? `${variant.height}p` : `stream-${index}`
            streams.push({
              id: uniqueId(baseId, usedIds),
              label: variant.height ? `${variant.height}p` : `Stream ${index}`,
              url: variant.url,
              manifest: 'hls'
            })
          }
          continue
        }
      }
      streams.push({
        id: uniqueId(`hls-${hlsIndex}`, usedIds),
        label: `HLS ${hlsIndex}`,
        url: candidate,
        manifest: 'hls'
      })
    }

    let mp4Index = 0
    for (const candidate of mp4) {
      mp4Index++
      const single = mp4.length === 1
      streams.push({
        id: uniqueId(single ? 'mp4' : `mp4-${mp4Index}`, usedIds),
        label: single ? 'MP4' : `MP4 ${mp4Index}`,
        url: candidate,
        manifest: 'mp4'
      })
    }
    return streams
  }

  const profile: LmsProfile = {
    id: `custom:${site.id}`,
    name: site.name,
    origins,
    fixedOrigin: true,
    fields,
    pagePattern: site.pagePattern,
    isCustom: true,

    match(raw: string): LmsMatchedPage | null {
      let url: URL
      try {
        url = new URL(raw)
      } catch {
        return null
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
      if (!origins.includes(url.origin.toLowerCase())) return null
      const patternMatch = site.pagePattern
        ? lmsPatternMatches(url.pathname, site.pagePattern)
        : false
      const generic = lmsPageInfo(url.toString())
      if (!patternMatch && !generic) return null
      const segments = url.pathname
        .split('/')
        .filter(Boolean)
        .map((segment) => {
          try {
            return decodeURIComponent(segment)
          } catch {
            return segment
          }
        })
      return {
        origin: url.origin.toLowerCase(),
        resourceId: customResourceId(segments, generic?.resourceId),
        pageUrl: url.toString()
      }
    },

    async login(input: LmsLoginInput): Promise<LmsLoginResult> {
      const params = new URLSearchParams()
      for (const field of fields) {
        const raw = input.fields[field.key]
        const value = typeof raw === 'string' ? (field.type === 'text' ? raw.trim() : raw) : ''
        if (!value.trim()) {
          if (field.optional) continue
          return {
            ok: false,
            reason: 'invalid-credentials',
            message: 'Fill in every required sign-in field.'
          }
        }
        params.set(field.key, value)
      }
      if (!params.get(site.usernameField) || !params.get(site.passwordField)) {
        return {
          ok: false,
          reason: 'invalid-credentials',
          message: 'Enter your username and password.'
        }
      }
      const loginOrigin = normalizeOrigin(site.loginUrl) || ''
      const cookieOrigins = new Set(origins)
      if (loginOrigin) cookieOrigins.add(loginOrigin)
      const cookies = new Map<string, string>()
      let currentUrl = site.loginUrl
      let method = 'POST'
      let body: string | undefined = params.toString()
      let response: Response | null = null
      for (let hop = 0; hop < MAX_LOGIN_HOPS; hop++) {
        const headers: Record<string, string> = {
          ...baseHeaders(),
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: hop === 0 ? site.loginUrl : currentUrl,
          Origin: loginOrigin
        }
        if (cookies.size && normalizeOrigin(currentUrl) === loginOrigin) {
          headers.Cookie = cookieHeader(cookies)
        }
        let hopResponse: Response
        try {
          hopResponse = await input.fetch(currentUrl, {
            method,
            headers,
            body,
            redirect: 'manual',
            signal: input.signal
          })
        } catch {
          return {
            ok: false,
            reason: 'network',
            message: input.signal?.aborted
              ? 'Sign-in request was canceled.'
              : 'Could not reach the sign-in page.'
          }
        }
        const hopOrigin = normalizeOrigin(currentUrl)
        if (hopOrigin && cookieOrigins.has(hopOrigin)) {
          collectCookies(hopResponse, cookies)
        }
        const location = hopResponse.headers.get('location')
        if ([301, 302, 303, 307, 308].includes(hopResponse.status) && location) {
          cancelBody(hopResponse)
          try {
            currentUrl = new URL(location, currentUrl).toString()
          } catch {
            return { ok: false, reason: 'network', message: 'The sign-in page returned an invalid redirect.' }
          }
          if (
            hopResponse.status === 303 ||
            ((hopResponse.status === 301 || hopResponse.status === 302) && method === 'POST')
          ) {
            method = 'GET'
            body = undefined
          }
          continue
        }
        response = hopResponse
        break
      }
      if (!response) {
        return { ok: false, reason: 'network', message: 'The sign-in page redirected too many times.' }
      }
      cancelBody(response)
      if (!response.ok) {
        if ([400, 401, 403, 422].includes(response.status)) {
          return { ok: false, reason: 'invalid-credentials', message: 'The site rejected the sign-in details.' }
        }
        return {
          ok: false,
          reason: 'network',
          message: `Sign-in failed (HTTP ${response.status}).`
        }
      }
      if (!cookies.size) {
        return {
          ok: false,
          reason: 'invalid-credentials',
          message: 'The site did not return a session cookie.'
        }
      }
      const token = cookieHeader(cookies)
      sessions.set(tokenKey(input.origin), token)
      return { ok: true, token }
    },

    async probe(ctx: LmsProfileContext): Promise<LmsProbeData> {
      const { html } = await fetchLessonHtml(ctx)
      const title = extractTitle(html)
      const streams = await discoverStreams(ctx, html)
      const qualities: LmsQualityOption[] = streams.map((stream) => ({
        id: stream.id,
        label: stream.label
      }))
      return {
        title,
        qualities,
        defaultQuality: qualities[0]?.id || ''
      }
    },

    async resolveStream(
      ctx: LmsProfileContext & { quality: string }
    ): Promise<LmsStreamResolution> {
      const { html } = await fetchLessonHtml(ctx)
      const streams = await discoverStreams(ctx, html)
      if (!streams.length) {
        throw new LmsError(
          'no-stream',
          'No downloadable video was found on this page. Use the browser extension to capture the stream.'
        )
      }
      const selected = streams.find((stream) => stream.id === ctx.quality) || streams[0]
      const token = sessions.get(tokenKey(ctx.origin)) || ''
      if (!token) {
        const result = await profile.login({
          origin: ctx.origin,
          fields: ctx.fields,
          fetch: ctx.fetch,
          signal: ctx.signal
        })
        if (!result.ok) throw new LmsError(result.reason, result.message)
      }
      const finalToken = sessions.get(tokenKey(ctx.origin)) || token
      let origin = ''
      try {
        origin = new URL(ctx.pageUrl).origin
      } catch {
        origin = ctx.origin
      }
      const streamOrigin = normalizeOrigin(selected.url)
      const includeCookie = !!streamOrigin && origins.includes(streamOrigin)
      return {
        url: selected.url,
        manifest: selected.manifest,
        cookieOrigins: [...origins],
        headers: {
          ...baseHeaders(),
          Accept: '*/*',
          ...(includeCookie && finalToken ? { Cookie: finalToken } : {}),
          Referer: ctx.pageUrl,
          Origin: origin
        }
      }
    },

    invalidateToken(origin?: string): void {
      if (origin) sessions.delete(tokenKey(origin))
      else sessions.clear()
    }
  }

  return profile
}
