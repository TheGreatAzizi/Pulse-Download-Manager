const VIDEO_PLATFORM_HOSTS = [
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'vimeo.com',
  'dailymotion.com',
  'soundcloud.com',
  'twitch.tv',
  'twitter.com',
  'x.com',
  'tiktok.com',
  'instagram.com',
  'facebook.com'
]

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0', '[::]'])

const CLASSINO_HOST = 'panel.classino.com'
const CLASSINO_ID = /[0-9a-f]{8}-[0-9a-f-]{27,}/i
const LMS_SESSION_SEGMENTS = new Set(['session', 'sessions', 'lesson', 'lessons'])
const LMS_PAGE_SUFFIXES = new Set(['video', 'watch', 'play'])
const LMS_ID_SEGMENT = /^[A-Za-z0-9_-]{4,}$/
const FILE_EXTENSION_SEGMENT = /\.[A-Za-z0-9]{1,8}$/

/** Information extracted from a recognized course or learning-platform video page. */
export interface LmsPageInfo {
  host: string
  resourceId?: string
  profileHint?: string
}

/** Minimal site description used to recognize user-defined course pages. */
export interface LmsSiteMatcher {
  id: string
  origins: string[]
  pagePattern?: string
}

function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function normalizeSiteOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin.toLowerCase()
  } catch {
    return null
  }
}

/**
 * Match a pathname against a simple glob pattern. `*` matches any characters.
 * A pattern without a wildcard matches that exact path, with or without a
 * trailing slash.
 */
export function lmsPatternMatches(pathname: string, pattern: string): boolean {
  const rawPattern = String(pattern || '').trim()
  if (!rawPattern) return false
  const cleanPath = pathname.startsWith('/') ? pathname : `/${pathname}`
  let normalized = rawPattern.startsWith('/') ? rawPattern : `/${rawPattern}`
  if (!normalized.includes('*')) {
    normalized = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
    return cleanPath === normalized || cleanPath === `${normalized}/`
  }
  let source = ''
  for (const character of normalized) {
    if (character === '*') source += '.*'
    else source += character.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`).test(cleanPath)
}

function genericLmsResourceId(rawSegments: string[]): string | null {
  if (!rawSegments.length) return null
  if (FILE_EXTENSION_SEGMENT.test(rawSegments[rawSegments.length - 1])) return null
  const lower = rawSegments.map((segment) => segment.toLowerCase())
  for (let index = 0; index < lower.length - 1; index++) {
    if (!LMS_SESSION_SEGMENTS.has(lower[index])) continue
    const resourceId = rawSegments[index + 1]
    if (!LMS_ID_SEGMENT.test(resourceId)) continue
    const after = lower.length - (index + 2)
    if (after === 0) return resourceId
    if (after === 1 && LMS_PAGE_SUFFIXES.has(lower[index + 2])) return resourceId
  }
  return null
}

function customResourceId(url: URL, rawSegments: string[]): string {
  const generic = genericLmsResourceId(rawSegments)
  if (generic) return generic
  const last = rawSegments[rawSegments.length - 1] || 'page'
  return last.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 128) || 'page'
}

/**
 * Recognize a course session video page. Built-in profile hosts get a profile
 * hint; user-defined site matchers are checked by origin and optional path
 * pattern; other hosts are matched by the generic session/lesson URL shape so
 * the browser capture fallback can be offered without site-specific code.
 */
export function lmsPageInfo(raw: string, customSites: LmsSiteMatcher[] = []): LmsPageInfo | null {
  if (!raw || raw.length > 4096) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  if (!host) return null

  const rawSegments = url.pathname.split('/').filter(Boolean).map(decodePathSegment)
  if (!rawSegments.length) return null
  if (FILE_EXTENSION_SEGMENT.test(rawSegments[rawSegments.length - 1])) return null

  if (host === CLASSINO_HOST) {
    const match = url.pathname.match(
      /^\/my-courses\/sessions\/([0-9a-f]{8}-[0-9a-f-]{27,})(?:\/video)?\/?$/i
    )
    if (match) {
      const resourceId = match[1].match(CLASSINO_ID)?.[0] || match[1]
      return { host, resourceId, profileHint: 'classino' }
    }
  }

  const origin = url.origin.toLowerCase()
  for (const site of customSites) {
    const origins = site.origins
      .map(normalizeSiteOrigin)
      .filter((value): value is string => Boolean(value))
    if (!origins.includes(origin)) continue
    const patternMatch = site.pagePattern ? lmsPatternMatches(url.pathname, site.pagePattern) : false
    const genericId = genericLmsResourceId(rawSegments)
    if (!patternMatch && !genericId) continue
    return {
      host,
      resourceId: customResourceId(url, rawSegments),
      profileHint: site.id
    }
  }

  const resourceId = genericLmsResourceId(rawSegments)
  if (resourceId) return { host, resourceId }
  return null
}

export function isLmsPageUrl(raw: string, customSites: LmsSiteMatcher[] = []): boolean {
  return lmsPageInfo(raw, customSites) !== null
}

/** Maximum number of links accepted in one batch. */
export const MAX_BATCH_URLS = 200

/** Maximum clipboard size that will be scanned for a batch. */
export const MAX_CLIPBOARD_TEXT = 50_000

/**
 * HLS and DASH manifests are handled by yt-dlp instead of the HTTP engine:
 * downloading the manifest itself only saves a text playlist.
 */
export function manifestKind(raw: string): 'hls' | 'dash' | null {
  try {
    const path = new URL(raw).pathname.toLowerCase()
    if (/\.m3u8?$/.test(path)) return 'hls'
    if (/\.mpd$/.test(path)) return 'dash'
  } catch {
    /* not a URL */
  }
  return null
}

/** True for sites handled by the app's online-video (yt-dlp) engine. */
export function isVideoPlatformUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase()
    return VIDEO_PLATFORM_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))
  } catch {
    return false
  }
}

function isLocalHostname(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase())
}

/** True for URLs that point at the local machine. */
export function isLocalUrl(raw: string): boolean {
  try {
    return isLocalHostname(new URL(raw).hostname)
  } catch {
    return false
  }
}

/**
 * Batch downloads accept only remote, direct HTTP(S) URLs. Video platforms,
 * magnets and local addresses are intentionally excluded.
 */
export function isDirectBatchUrl(raw: string): boolean {
  if (!raw || raw.length > 4096) return false
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    if (!url.hostname) return false
    if (isLocalHostname(url.hostname)) return false
    if (isLmsPageUrl(raw)) return false
    return !isVideoPlatformUrl(url.toString())
  } catch {
    return false
  }
}

function isUrlLike(raw: string): boolean {
  if (!raw || raw.length > 4096) return false
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'magnet:'
  } catch {
    return false
  }
}

export interface ClipboardUrlScan {
  /** URL-shaped lines found in the clipboard, in order and deduplicated. */
  urls: string[]
  /** The subset that can be added through the batch flow. */
  direct: string[]
}

/**
 * Extract URL-shaped lines from a clipboard value. Notes, comments and blank
 * lines are ignored so a numbered list or a short note with links still works.
 * The scan is bounded to keep the clipboard watcher cheap.
 */
export function scanClipboardUrls(raw: string): ClipboardUrlScan {
  if (!raw || raw.length > MAX_CLIPBOARD_TEXT) return { urls: [], direct: [] }
  const urls: string[] = []
  const seen = new Set<string>()
  for (const line of raw.split(/\r?\n/)) {
    const value = line.trim()
    if (!value || value.startsWith('#')) continue
    if (!isUrlLike(value)) continue
    if (seen.has(value)) continue
    seen.add(value)
    urls.push(value)
    if (urls.length >= MAX_BATCH_URLS) break
  }
  return { urls, direct: urls.filter(isDirectBatchUrl) }
}

export type UrlPatternKind = 'numbers' | 'letters'

export type UrlPatternErrorCode =
  | 'empty'
  | 'noWildcard'
  | 'invalidRange'
  | 'invalidStep'
  | 'invalidPadding'
  | 'invalidLetter'
  | 'caseMismatch'
  | 'order'
  | 'tooMany'
  | 'invalidUrl'

export interface UrlPatternOptions {
  pattern: string
  kind: UrlPatternKind
  /** Start of sequence (integer >= 0 for numbers, single ASCII letter for letters). */
  from: string
  /** End of sequence (integer >= 0 for numbers, single ASCII letter for letters). */
  to: string
  /** Positive integer step (defaults to 1). */
  step?: number
  /** Minimum digit width for numeric values (1 to 8; 1 means no zero-padding). */
  padding?: number
  /** Hard cap on generated URLs (defaults to MAX_BATCH_URLS). */
  limit?: number
}

export interface UrlPatternResult {
  ok: boolean
  error?: UrlPatternErrorCode
  /** Number of `*` placeholders that receive the same value. */
  wildcards: number
  /** Total URLs implied by the range. */
  count: number
  /** Generated URLs when `ok` is true. */
  urls: string[]
  /** First generated URL, included when reporting `invalidUrl` or `tooMany`. */
  sample?: string
  /** True when the implied range exceeds `limit`. */
  exceedsLimit?: boolean
}

function failPattern(
  error: UrlPatternErrorCode,
  wildcards = 0,
  count = 0,
  sample?: string,
  exceedsLimit?: boolean
): UrlPatternResult {
  return { ok: false, error, wildcards, count, urls: [], sample, exceedsLimit }
}

function replaceWildcard(pattern: string, token: string): string {
  return pattern.split('*').join(token)
}

/**
 * Expand a URL template containing one or more `*` placeholders over a numeric
 * or single-letter sequence. All `*` placeholders in the template receive the
 * same value so paths with repeated wildcards (for example `dir_x/file_x.zip`
 * written with `*` in both segments) expand cleanly.
 */
export function expandUrlPattern(options: UrlPatternOptions): UrlPatternResult {
  const raw = (options.pattern || '').trim()
  if (!raw) return failPattern('empty')
  const wildcards = raw.split('*').length - 1
  if (wildcards === 0) return failPattern('noWildcard')
  if (/\s/.test(raw) || raw.length > 4096) return failPattern('invalidUrl', wildcards)

  const step = options.step === undefined ? 1 : options.step
  if (!Number.isInteger(step) || step < 1 || !Number.isSafeInteger(step)) {
    return failPattern('invalidStep', wildcards)
  }

  const limit = Math.max(1, Math.floor(options.limit ?? MAX_BATCH_URLS))
  const fromRaw = (options.from || '').trim()
  const toRaw = (options.to || '').trim()

  if (options.kind === 'letters') {
    if (!/^[a-zA-Z]$/.test(fromRaw) || !/^[a-zA-Z]$/.test(toRaw)) {
      return failPattern('invalidLetter', wildcards)
    }
    const startUpper = fromRaw >= 'A' && fromRaw <= 'Z'
    const endUpper = toRaw >= 'A' && toRaw <= 'Z'
    if (startUpper !== endUpper) return failPattern('caseMismatch', wildcards)
    const start = fromRaw.charCodeAt(0)
    const end = toRaw.charCodeAt(0)
    if (start > end) return failPattern('order', wildcards)

    const count = Math.floor((end - start) / step) + 1
    const sample = replaceWildcard(raw, fromRaw)
    if (!isDirectBatchUrl(sample)) return failPattern('invalidUrl', wildcards, count, sample)
    if (count > limit) return failPattern('tooMany', wildcards, count, sample, true)

    const urls: string[] = []
    for (let code = start; code <= end; code += step) {
      const candidate = replaceWildcard(raw, String.fromCharCode(code))
      if (!isDirectBatchUrl(candidate)) return failPattern('invalidUrl', wildcards, count, candidate)
      urls.push(candidate)
    }
    return { ok: true, wildcards, count: urls.length, urls, sample }
  }

  const padding = options.padding === undefined ? 1 : options.padding
  if (!Number.isInteger(padding) || padding < 1 || padding > 8) {
    return failPattern('invalidPadding', wildcards)
  }
  if (!/^\d+$/.test(fromRaw) || !/^\d+$/.test(toRaw)) {
    return failPattern('invalidRange', wildcards)
  }
  const start = Number.parseInt(fromRaw, 10)
  const end = Number.parseInt(toRaw, 10)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return failPattern('invalidRange', wildcards)
  }
  if (start > end) return failPattern('order', wildcards)

  const count = Math.floor((end - start) / step) + 1
  const sample = replaceWildcard(raw, String(start).padStart(padding, '0'))
  if (!isDirectBatchUrl(sample)) return failPattern('invalidUrl', wildcards, count, sample)
  if (count > limit) return failPattern('tooMany', wildcards, count, sample, true)

  const urls: string[] = []
  for (let current = start; current <= end; current += step) {
    const candidate = replaceWildcard(raw, String(current).padStart(padding, '0'))
    if (!isDirectBatchUrl(candidate)) return failPattern('invalidUrl', wildcards, count, candidate)
    urls.push(candidate)
  }
  return { ok: true, wildcards, count: urls.length, urls, sample }
}
