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
