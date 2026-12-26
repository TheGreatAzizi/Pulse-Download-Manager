import { XMLParser } from 'fast-xml-parser'
import type {
  PodcastChapter,
  PodcastEpisode,
  PodcastFeed,
  PodcastFunding,
  PodcastPerson,
  PodcastSearchResult,
  PodcastShow,
  PodcastTranscript,
  PodcastTranscriptCue,
  PodcastTranscriptFormat,
  PodcastTranscriptResult
} from '@shared/types'
import { proxiedFetch } from './proxy'

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', trimValues: true })
const ITUNES_SEARCH = 'https://itunes.apple.com/search'
const CASTBOX_SEARCH = 'https://castbox.fm/search'
const BROWSER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const CASTBOX_STATE = /window\.__INITIAL_STATE__\s*=\s*"([^"]+)"/
const ARTWORK_LIMIT = 3
const ARTWORK_CACHE_SIZE = 120
const SUGGESTION_TTL = 10 * 60_000
const EPISODE_TTL = 10 * 60_000
const MAX_FEED_BYTES = 30 * 1024 * 1024
const MAX_EXTRAS_BYTES = 4 * 1024 * 1024
const EXTRAS_TTL = 10 * 60_000
const MAX_TRANSCRIPT_CUES = 4000
const MAX_CHAPTERS = 400
const MAX_EPISODES = 500
const MZSTATIC_HOSTS = ['is3-ssl', 'is2-ssl', 'is4-ssl', 'is5-ssl', 'is1-ssl']

const safeCodePoint = (match: string, code: number): string =>
  Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match

type RecordValue = Record<string, unknown>
const asRecord = (value: unknown): RecordValue => value && typeof value === 'object' ? value as RecordValue : {}
const asList = (value: unknown): unknown[] => value == null ? [] : Array.isArray(value) ? value : [value]
const text = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  const record = asRecord(value)
  return typeof record['#text'] === 'string' ? record['#text'] : ''
}
const attribute = (value: unknown, key: string): string => text(asRecord(value)[`@_${key}`])
const firstText = (...values: unknown[]): string => values.map(text).find(Boolean) || ''
const decodeEntities = (value: string): string => value
  .replace(/&nbsp;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'")
  .replace(/&#(\d+);/g, (match, code: string) => safeCodePoint(match, Number(code)))
  .replace(/&#x([0-9a-f]+);/gi, (match, code: string) => safeCodePoint(match, Number.parseInt(code, 16)))

const htmlText = (value: unknown): string => decodeEntities(
  text(value)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li)>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
)
  .replace(/\s+/g, ' ')
  .trim()

const resolveUrl = (raw: string, base: URL): string => {
  const value = raw.trim()
  if (!value) return ''
  try {
    const url = new URL(value, base)
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : ''
  } catch {
    return ''
  }
}

/** Podcast 2.0 tags are published by feeds as attributes with optional text. */
function parseFunding(value: unknown, base: URL): PodcastFunding[] {
  const items: PodcastFunding[] = []
  const seen = new Set<string>()
  for (const raw of asList(value)) {
    const entry = asRecord(raw)
    const url = resolveUrl(attribute(entry, 'url'), base)
    if (!url || seen.has(url)) continue
    seen.add(url)
    const message = htmlText(text(entry)) || undefined
    items.push({ url, ...(message ? { message } : {}) })
  }
  return items
}

function parsePersons(value: unknown, base: URL): PodcastPerson[] {
  const items: PodcastPerson[] = []
  const seen = new Set<string>()
  for (const raw of asList(value)) {
    const entry = asRecord(raw)
    const name = htmlText(text(entry))
    if (!name) continue
    const role = text(attribute(entry, 'role')).trim() || undefined
    const key = `${name.toLocaleLowerCase()}|${role || ''}`
    if (seen.has(key)) continue
    seen.add(key)
    const href = resolveUrl(attribute(entry, 'href'), base) || undefined
    const img = resolveUrl(attribute(entry, 'img'), base) || undefined
    items.push({ name, ...(role ? { role } : {}), ...(href ? { href } : {}), ...(img ? { img } : {}) })
  }
  return items
}

function parseTranscripts(value: unknown, base: URL): PodcastTranscript[] {
  const items: PodcastTranscript[] = []
  const seen = new Set<string>()
  for (const raw of asList(value)) {
    const entry = asRecord(raw)
    const url = resolveUrl(attribute(entry, 'url'), base)
    if (!url || seen.has(url)) continue
    seen.add(url)
    const lang = attribute(entry, 'language').trim() || undefined
    const rel = attribute(entry, 'rel').trim() || undefined
    const explicit = attribute(entry, 'type').trim()
    const guessed = /\.vtt(?:$|\?)/i.test(url)
      ? 'text/vtt'
      : /\.srt(?:$|\?)/i.test(url)
        ? 'application/x-subrip'
        : /\.json(?:$|\?)/i.test(url)
          ? 'application/json'
          : 'text/plain'
    items.push({ url, type: explicit || guessed, ...(lang ? { language: lang } : {}), ...(rel ? { rel } : {}) })
  }
  return items
}

function parseChaptersSource(value: unknown, base: URL): { url: string; type?: string } | null {
  for (const raw of asList(value)) {
    const entry = asRecord(raw)
    const url = resolveUrl(attribute(entry, 'url'), base)
    if (!url) continue
    const type = attribute(entry, 'type').trim() || undefined
    return { url, ...(type ? { type } : {}) }
  }
  return null
}

function positiveInteger(value: unknown): number | undefined {
  const parsed = Number.parseInt(text(value), 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function secondsFromTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value)
  const raw = text(value).trim().replace(',', '.')
  if (!raw) return undefined
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw)
  const parts = raw.split(':').map(Number)
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return undefined
  return Math.max(0, parts.reduce((total, part) => total * 60 + part, 0))
}

const artworkCache = new Map<string, string | undefined>()
let artworkActive = 0
const artworkWaiters: Array<() => void> = []
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function withArtworkSlot<T>(task: () => Promise<T>): Promise<T> {
  if (artworkActive >= ARTWORK_LIMIT) await new Promise<void>((resolve) => artworkWaiters.push(resolve))
  artworkActive++
  try {
    return await task()
  } finally {
    artworkActive--
    artworkWaiters.shift()?.()
  }
}

let suggestionCache: { at: number; result: PodcastSearchResult } | null = null
const episodeCache = new Map<string, { at: number; feed: PodcastFeed }>()
const transcriptCache = new Map<string, { at: number; result: PodcastTranscriptResult }>()
const chapterCache = new Map<string, { at: number; chapters: PodcastChapter[] }>()

/** Refresh insertion order on a hit and evict only the least-recently-used entry. */
function lruGet<K, V>(cache: Map<K, V>, key: K): V | undefined {
  if (!cache.has(key)) return undefined
  const value = cache.get(key) as V
  cache.delete(key)
  cache.set(key, value)
  return value
}

function lruSet<K, V>(cache: Map<K, V>, key: K, value: V, capacity: number): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > capacity) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export async function searchPodcasts(query: string): Promise<PodcastSearchResult> {
  const term = query.trim()
  if (!term) return { total: 0, items: [] }
  try {
    const result = await searchCastbox(term)
    if (result.items.length) return result
  } catch (error) {
    console.warn('[podcast] Castbox search unavailable:', (error as Error).message)
  }
  return searchApple(term)
}

/**
 * Castbox renders its search results into the public search page. Reading that
 * state avoids an undocumented API and gives us the publisher's own RSS URL.
 */
async function searchCastbox(term: string): Promise<PodcastSearchResult> {
  const url = new URL(CASTBOX_SEARCH)
  url.searchParams.set('q', term)
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await proxiedFetch(url, {
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent': BROWSER_AGENT
        },
        signal: AbortSignal.timeout(15_000),
        redirect: 'follow'
      })
      if (!response.ok) {
        await response.body?.cancel()
        lastError = new Error(`Castbox search failed (${response.status}).`)
        if (response.status < 500 && response.status !== 429) break
      } else {
        const html = await response.text()
        const match = CASTBOX_STATE.exec(html)
        if (!match) throw new Error('Castbox returned an unexpected search page.')
        const state = JSON.parse(decodeURIComponent(match[1])) as {
          castbox?: { search?: { list?: Array<Record<string, unknown>> } }
        }
        const list = state.castbox?.search?.list
        if (!Array.isArray(list)) throw new Error('Castbox returned no search results.')
        const seen = new Set<string>()
        const items = list.flatMap((raw): PodcastShow[] => {
          const title = String(raw.title || '').trim()
          if (!title) return []
          const feedUrl = normalizeFeedUrl(String(raw.rss_url || ''))
          const id = `castbox:${String(raw.cid || raw.provider_id || raw.channel_id || feedUrl || title)}`
          if (seen.has(id)) return []
          seen.add(id)
          return [{
            id,
            title,
            publisher: String(raw.author || ''),
            description: htmlText(raw.description || ''),
            imageUrl: normalizeArtwork(String(raw.big_cover_url || raw.https_cover_url || raw.small_cover_url || '')),
            feedUrl,
            episodes: []
          }]
        })
        return { total: items.length, items }
      }
    } catch (error) {
      lastError = error
    }
    if (attempt === 0) await delay(350)
  }
  throw lastError instanceof Error ? lastError : new Error('Could not reach Castbox.')
}

/**
 * Apple remains a quiet fallback for the rare case where Castbox's web page is
 * unavailable. Normal use never needs it.
 */
async function searchApple(term: string): Promise<PodcastSearchResult> {
  const url = new URL(ITUNES_SEARCH)
  url.search = new URLSearchParams({ term, media: 'podcast', entity: 'podcast', limit: '12', country: 'us' }).toString()
  const response = await proxiedFetch(url, { headers: { Accept: 'application/json', 'User-Agent': BROWSER_AGENT }, signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`Apple podcast search failed (${response.status}).`)
  const body = (await response.json()) as { resultCount?: number; results?: Array<Record<string, unknown>> }
  const items = (body.results || [])
    .filter((item) => item.collectionId || item.trackId || item.feedUrl)
    .map((item): PodcastShow => {
      const feedUrl = normalizeFeedUrl(typeof item.feedUrl === 'string' ? item.feedUrl : '')
      return {
        id: String(item.collectionId || item.trackId || feedUrl || item.collectionName),
        title: String(item.collectionName || item.trackName || 'Untitled podcast'),
        publisher: String(item.artistName || ''),
        description: htmlText(item.description || ''),
        imageUrl: normalizeArtwork(String(item.artworkUrl600 || item.artworkUrl100 || '')),
        feedUrl,
        // Episodes are fetched lazily when a show is expanded so search stays fast.
        episodes: []
      }
    })
  return { total: body.resultCount || items.length, items }
}

/**
 * The landing screen needs content before a search happens. Directory calls are
 * best-effort so one unavailable query does not blank the whole page.
 */
export async function getPodcastSuggestions(): Promise<PodcastSearchResult> {
  if (suggestionCache && Date.now() - suggestionCache.at < SUGGESTION_TTL) return suggestionCache.result
  const terms = ['true crime', 'science', 'comedy', 'history']
  const collect = async (search: (term: string) => Promise<PodcastSearchResult>): Promise<{ batches: PodcastSearchResult[]; failures: Error[] }> => {
    const failures: Error[] = []
    const batches = await Promise.all(terms.map((term) => search(term).catch((error) => {
      failures.push(error as Error)
      return { total: 0, items: [] as PodcastShow[] }
    })))
    return { batches, failures }
  }

  const castbox = await collect(searchCastbox)
  let batches = castbox.batches
  if (castbox.failures.length === terms.length) {
    console.warn('[podcast] Castbox suggestions unavailable:', castbox.failures[0]?.message)
    const apple = await collect(searchApple)
    batches = apple.batches
    if (apple.failures.length === terms.length) {
      console.warn('[podcast] suggestions unavailable:', apple.failures[0]?.message)
      throw new Error('Podcast search is unavailable. Check your connection and try again.')
    }
  }

  const seen = new Set<string>()
  const items = batches.flatMap((batch) => batch.items).filter((show) => {
    const key = show.id || show.title.toLocaleLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 16)
  const result = { total: items.length, items }
  if (items.length) suggestionCache = { at: Date.now(), result }
  return result
}

export async function getPodcastEpisodes(feedUrl: string, showId: string, imageUrl: string): Promise<PodcastFeed> {
  const cached = lruGet(episodeCache, feedUrl)
  if (cached && Date.now() - cached.at < EPISODE_TTL) return cached.feed
  const feed = await getFeedEpisodes(feedUrl, showId, imageUrl)
  if (feed.episodes.length) lruSet(episodeCache, feedUrl, { at: Date.now(), feed }, 80)
  return feed
}

function normalizeFeedUrl(rawUrl: string): string {
  const value = rawUrl.trim()
  if (!value) return ''
  try {
    const url = new URL(value)
    // Castbox-hosted feeds are HTTPS-capable but are sometimes listed as HTTP.
    if (url.protocol === 'http:' && /(^|\.)castbox\.fm$/i.test(url.hostname)) url.protocol = 'https:'
    return url.toString()
  } catch {
    return value
  }
}

function normalizeArtwork(url: string): string {
  const clean = url
    .trim()
    .replace(/^http:\/\//i, 'https://')
    .replace(/\/\d+x\d+bb\.(jpg|jpeg|png|webp)(\?.*)?$/i, '/600x600bb.$1$2')
  // is1-ssl is unreachable on some networks; the same object is served by
  // every isN-ssl mirror, so use a reachable one by default.
  return clean.replace(/^(https:\/\/)is[1-8]-ssl(\.mzstatic\.com\/)/i, '$1is3-ssl$2')
}

function artworkCandidates(rawUrl: string): string[] {
  const normalized = normalizeArtwork(rawUrl)
  if (!/\/\/is[1-8]-ssl\.mzstatic\.com/i.test(normalized)) return [normalized]
  return [...new Set([
    normalized,
    ...MZSTATIC_HOSTS.map((host) => normalized.replace(/\/\/is[1-8]-ssl\.mzstatic\.com/i, `//${host}.mzstatic.com`))
  ])]
}

/**
 * Artwork is fetched in the main process so the renderer is not limited by the
 * remote host's CORS rules. A tiny LRU-ish cache keeps returning to a show fast.
 */
export async function podcastArtwork(rawUrl: string): Promise<string | undefined> {
  if (!rawUrl) return undefined
  if (artworkCache.has(rawUrl)) {
    const cached = artworkCache.get(rawUrl) as string | undefined
    artworkCache.delete(rawUrl)
    artworkCache.set(rawUrl, cached)
    return cached
  }
  const candidates = artworkCandidates(rawUrl).flatMap((candidate) => {
    try {
      const url = new URL(candidate)
      return ['http:', 'https:'].includes(url.protocol) ? [url] : []
    } catch {
      return []
    }
  })
  if (!candidates.length) return undefined
  const data = await withArtworkSlot(async () => {
    for (const url of candidates) {
      try {
        const response = await proxiedFetch(url, {
          headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8', 'User-Agent': BROWSER_AGENT },
          signal: AbortSignal.timeout(8_000),
          redirect: 'follow'
        })
        if (!response.ok) {
          await response.body?.cancel()
          continue
        }
        const type = response.headers.get('content-type')?.split(';')[0].trim() || 'image/jpeg'
        if (!type.startsWith('image/')) {
          await response.body?.cancel()
          continue
        }
        const declaredLength = Number(response.headers.get('content-length') || 0)
        if (declaredLength > 2 * 1024 * 1024) {
          await response.body?.cancel()
          continue
        }
        const bytes = await response.arrayBuffer()
        if (!bytes.byteLength || bytes.byteLength > 2 * 1024 * 1024) continue
        return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
      } catch {
        // The next isN-ssl mirror often works when one is blocked.
      }
    }
    return undefined
  })
  // Only cache hits; transient failures should be retried next time.
  if (data) lruSet(artworkCache, rawUrl, data, ARTWORK_CACHE_SIZE)
  return data
}

/**
 * Some podcast hosts reject Chromium's media requests. A small relayed copy of
 * the publisher's public enclosure is used as a fallback for in-app playback.
 */
export async function podcastAudioResponse(rawUrl: string): Promise<{ data: string; type: string; bytes: number }> {
  let url: URL
  try { url = new URL(rawUrl) } catch { throw new Error('Invalid podcast audio URL.') }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Podcast audio must use HTTP or HTTPS.')
  const response = await proxiedFetch(url, {
    headers: { Accept: 'audio/*,application/octet-stream;q=0.9,*/*;q=0.5', 'User-Agent': BROWSER_AGENT },
    signal: AbortSignal.timeout(20_000),
    redirect: 'follow'
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Podcast audio returned HTTP ${response.status}.`)
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim() || 'audio/mpeg'
  const playable = type.startsWith('audio/') || [
    'application/octet-stream',
    'application/mp4',
    'application/ogg',
    'binary/octet-stream',
    'video/mp4',
    'video/mpeg'
  ].includes(type)
  if (!playable) {
    await response.body?.cancel()
    throw new Error('The publisher did not provide a playable audio response.')
  }
  const declaredSize = Number(response.headers.get('content-length') || 0)
  if (declaredSize > 24 * 1024 * 1024) {
    await response.body?.cancel()
    throw new Error('This episode is too large for an in-app preview. Try another episode or download it.')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Podcast audio response is empty.')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 24 * 1024 * 1024) {
        await reader.cancel()
        throw new Error('This episode is too large for an in-app preview. Try another episode or download it.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
  return { data: `data:${type};base64,${bytes.toString('base64')}`, type, bytes: bytes.length }
}

export async function getFeedEpisodes(feedUrl: string, showId: string, showImage: string): Promise<PodcastFeed> {
  let safeFeedUrl: URL
  try { safeFeedUrl = new URL(feedUrl) } catch { throw new Error('Invalid RSS feed URL.') }
  if (!['http:', 'https:'].includes(safeFeedUrl.protocol)) throw new Error('RSS feed must use HTTP or HTTPS.')
  let xml = ''
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await proxiedFetch(safeFeedUrl, {
        headers: {
          Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent': BROWSER_AGENT
        },
        signal: AbortSignal.timeout(20_000),
        redirect: 'follow'
      })
      if (!response.ok) {
        await response.body?.cancel()
        lastError = new Error(`Podcast RSS request failed (${response.status}).`)
        if (response.status < 500 && response.status !== 429) break
      } else {
        const reader = response.body?.getReader()
        if (!reader) throw new Error('Podcast RSS response is empty.')
        const chunks: Uint8Array[] = []
        let length = 0
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            length += value.byteLength
            if (length > MAX_FEED_BYTES) {
              await reader.cancel()
              throw new Error('Podcast RSS feed is too large.')
            }
            chunks.push(value)
          }
        } finally {
          reader.releaseLock()
        }
        xml = new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))))
        break
      }
    } catch (error) {
      lastError = error
      if ((error as Error)?.message === 'Podcast RSS feed is too large.') break
    }
    if (attempt === 0) await delay(400)
  }
  if (!xml) throw lastError instanceof Error ? lastError : new Error('Could not load the podcast RSS feed.')
  const parsed = asRecord(parser.parse(xml))
  const rssChannel = asRecord(asRecord(parsed.rss).channel)
  const atomFeed = asRecord(parsed.feed)
  const isAtom = Object.keys(atomFeed).length > 0
  const channel = isAtom ? atomFeed : rssChannel
  const rawItems = isAtom ? asList(atomFeed.entry) : asList(rssChannel.item)
  const feedFunding = parseFunding(channel['podcast:funding'], safeFeedUrl)
  const feedPersons = parsePersons(channel['podcast:person'], safeFeedUrl)
  const feedGuid = firstText(channel['podcast:guid']) || undefined
  const episodes = rawItems.slice(0, MAX_EPISODES).flatMap((raw, index): PodcastEpisode[] => {
    const item = asRecord(raw)
    const enclosure = asList(item.enclosure).map(asRecord).find((entry) => attribute(entry, 'url'))
    const atomEnclosure = asList(item.link).map(asRecord).find((entry) => attribute(entry, 'rel') === 'enclosure')
    const candidate = attribute(enclosure, 'url') || text(item.enclosure) || attribute(atomEnclosure, 'href')
    let audioUrl = ''
    try { audioUrl = new URL(candidate, safeFeedUrl).toString() } catch { /* malformed enclosure */ }
    if (!audioUrl || !['http:', 'https:'].includes(new URL(audioUrl).protocol)) return []
    const podcastGuid = firstText(item['podcast:guid'])
    // Keep using the RSS guid for the internal id so ids stay stable for
    // downloads created by earlier versions; podcast:guid is exposed separately.
    const guid = firstText(item.guid, item.id) || podcastGuid || audioUrl
    const durationText = firstText(item['itunes:duration'], item.duration)
    const durationParts = durationText.split(':').map(Number)
    const duration = durationText && durationParts.every(Number.isFinite)
      ? durationParts.reduce((total, part) => total * 60 + part, 0)
      : undefined
    const imageTag = asRecord(item['itunes:image'])
    const image = attribute(imageTag, 'href') || text(imageTag.href) || showImage
    const transcripts = parseTranscripts(item['podcast:transcript'], safeFeedUrl)
    const funding = parseFunding(item['podcast:funding'], safeFeedUrl)
    const persons = parsePersons(item['podcast:person'], safeFeedUrl)
    const chapters = parseChaptersSource(item['podcast:chapters'], safeFeedUrl)
    const seasonNumber = positiveInteger(item['podcast:season'])
    const episodeNumber = positiveInteger(item['podcast:episode'])
    const episodeType = firstText(item['podcast:episodeType']).trim().toLowerCase() || undefined
    return [{
      id: `${showId}:${guid || index}`,
      title: htmlText(item.title) || `Episode ${index + 1}`,
      description: htmlText(firstText(item['content:encoded'], item.description, item.summary, item.content)),
      audioUrl,
      publishedAt: firstText(item.pubDate, item.published, item.updated) || undefined,
      duration,
      imageUrl: normalizeArtwork(image),
      ...(podcastGuid ? { guid: podcastGuid } : {}),
      ...(seasonNumber != null ? { seasonNumber } : {}),
      ...(episodeNumber != null ? { episodeNumber } : {}),
      ...(episodeType ? { episodeType } : {}),
      ...(transcripts.length ? { transcripts } : {}),
      ...(chapters ? { chaptersUrl: chapters.url, ...(chapters.type ? { chaptersType: chapters.type } : {}) } : {}),
      ...(funding.length ? { funding } : {}),
      ...(persons.length ? { persons } : {})
    }]
  })
  return {
    episodes,
    funding: feedFunding,
    persons: feedPersons,
    ...(feedGuid ? { podcastGuid: feedGuid } : {})
  }
}

async function fetchPodcastExtra(
  rawUrl: string,
  accept: string,
  label: string
): Promise<{ body: string; contentType: string; pathname: string; base: URL }> {
  let url: URL
  try { url = new URL(rawUrl) } catch { throw new Error(`Invalid ${label} URL.`) }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${label} must use HTTP or HTTPS.`)
  const response = await proxiedFetch(url, {
    headers: { Accept: accept, 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': BROWSER_AGENT },
    signal: AbortSignal.timeout(20_000),
    redirect: 'follow'
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`${label} returned HTTP ${response.status}.`)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error(`${label} response is empty.`)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_EXTRAS_BYTES) {
        await reader.cancel()
        throw new Error(`${label} is too large.`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return {
    body: new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))),
    contentType: response.headers.get('content-type')?.split(';')[0].trim() || '',
    pathname: url.pathname,
    base: url
  }
}

function detectTranscriptFormat(
  body: string,
  declaredType: string,
  contentType: string,
  pathname: string
): PodcastTranscriptFormat {
  const hints = `${declaredType} ${contentType} ${pathname}`.toLowerCase()
  const head = body.slice(0, 400).trimStart()
  if (/^\s*WEBVTT/i.test(head) || hints.includes('vtt')) return 'vtt'
  if (hints.includes('srt') || hints.includes('subrip')) return 'srt'
  if (/^\s*\d+\s*\r?\n\s*\d{1,2}:\d{2}[^>]*-->/.test(head)) return 'srt'
  if (hints.includes('json') || /^[\[{]/.test(head)) return 'json'
  if (hints.includes('html') || /^</.test(head)) return 'html'
  return 'text'
}

function cueText(raw: string): { text: string; speaker?: string } {
  const voice = /^\s*<v(?:\.[^\s>]+)?\s+([^>]+)>/i.exec(raw)
  const speaker = voice ? decodeEntities(voice[1]).trim() || undefined : undefined
  const cleaned = decodeEntities(raw.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
  return { text: cleaned, ...(speaker ? { speaker } : {}) }
}

function parseTimedText(body: string): PodcastTranscriptCue[] {
  const normalized = body.replace(/\r\n?/g, '\n')
  const blocks = normalized.split(/\n{2,}/)
  const cues: PodcastTranscriptCue[] = []
  for (const block of blocks) {
    const lines = block.split('\n').filter((line) => line.trim())
    const timeIndex = lines.findIndex((line) => line.includes('-->'))
    if (timeIndex === -1) continue
    const [fromPart, toPart = ''] = lines[timeIndex].split('-->')
    const start = secondsFromTimestamp(fromPart)
    if (start == null) continue
    const end = secondsFromTimestamp(toPart.trim().split(/\s+/)[0])
    const content = cueText(lines.slice(timeIndex + 1).join(' '))
    if (!content.text) continue
    cues.push({
      start,
      ...(end != null && end >= start ? { end } : {}),
      text: content.text,
      ...(content.speaker ? { speaker: content.speaker } : {})
    })
    if (cues.length >= MAX_TRANSCRIPT_CUES) break
  }
  return cues
}

function parseTranscriptJson(value: unknown): PodcastTranscriptCue[] {
  const root = asRecord(value)
  const raw = Array.isArray(value)
    ? value
    : asList(root.segments ?? root.transcript ?? root.cues ?? root.results ?? root.items)
  const cues: PodcastTranscriptCue[] = []
  for (const item of raw) {
    const entry = asRecord(item)
    const start = secondsFromTimestamp(entry.startTime ?? entry.start ?? entry.time ?? entry.from)
    if (start == null) continue
    const end = secondsFromTimestamp(entry.endTime ?? entry.end ?? entry.to)
    const content = htmlText(entry.text ?? entry.content ?? entry.caption ?? entry.body ?? entry.words)
    if (!content) continue
    const speaker = text(entry.speaker ?? entry.voice).trim() || undefined
    cues.push({
      start,
      ...(end != null && end >= start ? { end } : {}),
      text: content,
      ...(speaker ? { speaker } : {})
    })
    if (cues.length >= MAX_TRANSCRIPT_CUES) break
  }
  return cues
}

function htmlDocumentText(value: string): string {
  return decodeEntities(
    value
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim()
}

function jsonText(value: unknown): string {
  const root = asRecord(value)
  const plain = text(root.text ?? root.content ?? root.transcript ?? root.body)
  return plain ? htmlDocumentText(plain) : ''
}

export async function getPodcastTranscript(rawUrl: string, declaredType = ''): Promise<PodcastTranscriptResult> {
  const cached = lruGet(transcriptCache, rawUrl)
  if (cached && Date.now() - cached.at < EXTRAS_TTL) return cached.result
  const { body, contentType, pathname } = await fetchPodcastExtra(
    rawUrl,
    'text/vtt, application/json, application/x-subrip, text/plain;q=0.9, text/html;q=0.8, */*;q=0.5',
    'Podcast transcript'
  )
  let format = detectTranscriptFormat(body, declaredType, contentType, pathname)
  let cues: PodcastTranscriptCue[] = []
  let plain = ''
  if (format === 'vtt' || format === 'srt') {
    cues = parseTimedText(body)
  } else if (format === 'json') {
    try {
      const parsed = JSON.parse(body) as unknown
      cues = parseTranscriptJson(parsed)
      if (!cues.length) plain = jsonText(parsed)
    } catch {
      format = 'text'
      plain = body.trim()
    }
  } else if (format === 'html') {
    plain = htmlDocumentText(body)
  } else {
    plain = body.trim()
  }
  if (!cues.length && !plain) throw new Error('This transcript is empty.')
  const result: PodcastTranscriptResult = {
    format,
    cues: cues.slice(0, MAX_TRANSCRIPT_CUES),
    text: (cues.length ? cues.map((cue) => cue.text).join('\n') : plain).slice(0, 240_000)
  }
  lruSet(transcriptCache, rawUrl, { at: Date.now(), result }, 80)
  return result
}

function parseChaptersJson(value: unknown, base: URL): PodcastChapter[] {
  const root = asRecord(value)
  const raw = Array.isArray(value) ? value : asList(root.chapters ?? root.items ?? root.data)
  const chapters: PodcastChapter[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const entry = asRecord(item)
    const startTime = secondsFromTimestamp(entry.startTime ?? entry.start ?? entry.time ?? entry.from)
    const title = htmlText(entry.title ?? entry.name ?? entry.text ?? entry.label)
    if (startTime == null || !title) continue
    const key = `${startTime}|${title}`
    if (seen.has(key)) continue
    seen.add(key)
    const imageUrl = resolveUrl(text(entry.img ?? entry.image ?? entry.imageUrl ?? entry.artwork), base) || undefined
    const url = resolveUrl(text(entry.url ?? entry.link), base) || undefined
    chapters.push({ startTime, title, ...(imageUrl ? { imageUrl } : {}), ...(url ? { url } : {}) })
    if (chapters.length >= MAX_CHAPTERS) break
  }
  return chapters
}

function parseSimpleChapters(body: string): PodcastChapter[] {
  const chapters: PodcastChapter[] = []
  const seen = new Set<string>()
  for (const rawLine of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s+(.+?)\s*$/.exec(line)
    if (!match) continue
    const startTime = secondsFromTimestamp(match[1])
    const title = htmlText(match[2])
    if (startTime == null || !title) continue
    const key = `${startTime}|${title}`
    if (seen.has(key)) continue
    seen.add(key)
    chapters.push({ startTime, title })
    if (chapters.length >= MAX_CHAPTERS) break
  }
  return chapters
}

export async function getPodcastChapters(rawUrl: string, declaredType = ''): Promise<PodcastChapter[]> {
  const cached = lruGet(chapterCache, rawUrl)
  if (cached && Date.now() - cached.at < EXTRAS_TTL) return cached.chapters
  const { body, contentType, pathname, base } = await fetchPodcastExtra(
    rawUrl,
    'application/json, text/plain;q=0.9, text/vtt;q=0.8, */*;q=0.5',
    'Podcast chapters'
  )
  const hints = `${declaredType} ${contentType} ${pathname}`.toLowerCase()
  let chapters: PodcastChapter[] = []
  if (hints.includes('json') || /^[\[{]/.test(body.trimStart())) {
    try { chapters = parseChaptersJson(JSON.parse(body) as unknown, base) } catch { chapters = [] }
  }
  if (!chapters.length && body.includes('-->')) {
    chapters = parseTimedText(body).map((cue) => ({ startTime: cue.start, title: cue.text }))
  }
  if (!chapters.length) chapters = parseSimpleChapters(body)
  chapters = chapters
    .filter((chapter) => Number.isFinite(chapter.startTime) && chapter.title)
    .sort((a, b) => a.startTime - b.startTime)
    .slice(0, MAX_CHAPTERS)
  if (!chapters.length) throw new Error('This episode has no chapters.')
  lruSet(chapterCache, rawUrl, { at: Date.now(), chapters }, 80)
  return chapters
}
