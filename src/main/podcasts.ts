import { XMLParser } from 'fast-xml-parser'
import type { PodcastEpisode, PodcastSearchResult, PodcastShow } from '@shared/types'
import { proxiedFetch } from './proxy'

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', trimValues: true })
const ITUNES_SEARCH = 'https://itunes.apple.com/search'
const USER_AGENT = 'Pulse-Download-Manager/1.0 (Podcast RSS reader)'
const ARTWORK_LIMIT = 3
const ARTWORK_CACHE_SIZE = 120
const SUGGESTION_TTL = 10 * 60_000
const EPISODE_TTL = 10 * 60_000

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
const htmlText = (value: unknown): string => text(value)
  .replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ')
  .trim()

const artworkCache = new Map<string, string | undefined>()
let artworkActive = 0
const artworkWaiters: Array<() => void> = []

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
const episodeCache = new Map<string, { at: number; episodes: PodcastEpisode[] }>()

export async function searchPodcasts(query: string): Promise<PodcastSearchResult> {
  const term = query.trim()
  if (!term) return { total: 0, items: [] }
  return searchDirectory(term)
}

/**
 * The landing screen needs content before a search happens. Directory calls are
 * best-effort so one unavailable query does not blank the whole page.
 */
export async function getPodcastSuggestions(): Promise<PodcastSearchResult> {
  if (suggestionCache && Date.now() - suggestionCache.at < SUGGESTION_TTL) return suggestionCache.result
  const terms = ['true crime', 'science', 'comedy', 'history']
  const errors: Error[] = []
  const batches = await Promise.all(terms.map((term) => searchDirectory(term).catch((error) => {
    console.warn('[podcast] suggestions unavailable:', term, (error as Error).message)
    errors.push(error as Error)
    return { total: 0, items: [] as PodcastShow[] }
  })))
  if (errors.length === terms.length) throw errors[0]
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

async function searchDirectory(term: string): Promise<PodcastSearchResult> {
  const url = new URL(ITUNES_SEARCH)
  url.search = new URLSearchParams({ term, media: 'podcast', entity: 'podcast', limit: '12', country: 'us' }).toString()
  const response = await proxiedFetch(url, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`Podcast search failed (${response.status}).`)
  const body = (await response.json()) as { resultCount?: number; results?: Array<Record<string, unknown>> }
  const items = (body.results || [])
    .filter((item) => item.collectionId || item.trackId || item.feedUrl)
    .map((item): PodcastShow => {
      const feedUrl = typeof item.feedUrl === 'string' ? item.feedUrl : ''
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

export async function getPodcastEpisodes(feedUrl: string, showId: string, imageUrl: string): Promise<PodcastEpisode[]> {
  const cached = episodeCache.get(feedUrl)
  if (cached && Date.now() - cached.at < EPISODE_TTL) return cached.episodes
  const episodes = await getFeedEpisodes(feedUrl, showId, imageUrl)
  if (episodes.length) episodeCache.set(feedUrl, { at: Date.now(), episodes })
  return episodes
}

function normalizeArtwork(url: string): string {
  return url.replace(/^http:\/\//i, 'https://').replace(/\/\d+x\d+bb\.(jpg|jpeg|png|webp)(\?.*)?$/i, '/600x600bb.$1$2')
}

/**
 * Artwork is fetched in the main process so the renderer is not limited by the
 * remote host's CORS rules. A tiny LRU-ish cache keeps returning to a show fast.
 */
export async function podcastArtwork(rawUrl: string): Promise<string | undefined> {
  if (!rawUrl) return undefined
  if (artworkCache.has(rawUrl)) return artworkCache.get(rawUrl)
  let url: URL
  try { url = new URL(rawUrl) } catch { return undefined }
  if (!['http:', 'https:'].includes(url.protocol)) return undefined
  const data = await withArtworkSlot(async () => {
    try {
      const response = await proxiedFetch(url, {
        headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(10_000),
        redirect: 'follow'
      })
      if (!response.ok) return undefined
      const type = response.headers.get('content-type')?.split(';')[0].trim() || 'image/jpeg'
      if (!type.startsWith('image/')) {
        await response.body?.cancel()
        return undefined
      }
      const declaredLength = Number(response.headers.get('content-length') || 0)
      if (declaredLength > 2 * 1024 * 1024) {
        await response.body?.cancel()
        return undefined
      }
      const bytes = await response.arrayBuffer()
      if (!bytes.byteLength || bytes.byteLength > 2 * 1024 * 1024) return undefined
      return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
    } catch {
      return undefined
    }
  })
  if (artworkCache.size >= ARTWORK_CACHE_SIZE) {
    const oldest = artworkCache.keys().next().value
    if (oldest) artworkCache.delete(oldest)
  }
  // Only cache hits; transient failures should be retried next time.
  if (data) artworkCache.set(rawUrl, data)
  return data
}

/**
 * Some podcast hosts reject Chromium's media requests. A small relayed copy of
 * the publisher's public enclosure is used as a fallback for in-app playback.
 */
export async function podcastAudioResponse(rawUrl: string): Promise<{ data: string; type: string }> {
  let url: URL
  try { url = new URL(rawUrl) } catch { throw new Error('Invalid podcast audio URL.') }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Podcast audio must use HTTP or HTTPS.')
  const response = await proxiedFetch(url, {
    headers: { Accept: 'audio/*,application/octet-stream;q=0.9,*/*;q=0.5', 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(20_000),
    redirect: 'follow'
  })
  if (!response.ok) throw new Error(`Podcast audio returned HTTP ${response.status}.`)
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
  return { data: `data:${type};base64,${bytes.toString('base64')}`, type }
}

async function getFeedEpisodes(feedUrl: string, showId: string, showImage: string): Promise<PodcastEpisode[]> {
  let safeFeedUrl: URL
  try { safeFeedUrl = new URL(feedUrl) } catch { throw new Error('Invalid RSS feed URL.') }
  if (!['http:', 'https:'].includes(safeFeedUrl.protocol)) throw new Error('RSS feed must use HTTP or HTTPS.')
  const response = await proxiedFetch(safeFeedUrl, {
    headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml', 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(20_000),
    redirect: 'follow'
  })
  if (!response.ok) throw new Error(`Podcast RSS request failed (${response.status}).`)
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Podcast RSS response is empty.')
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 5 * 1024 * 1024) {
        await reader.cancel()
        throw new Error('Podcast RSS feed is too large.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const xml = new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))))
  const parsed = asRecord(parser.parse(xml))
  const rssChannel = asRecord(asRecord(parsed.rss).channel)
  const atomFeed = asRecord(parsed.feed)
  const isAtom = Object.keys(atomFeed).length > 0
  const rawItems = isAtom ? asList(atomFeed.entry) : asList(rssChannel.item)
  return rawItems.slice(0, 40).flatMap((raw, index) => {
    const item = asRecord(raw)
    const enclosure = asList(item.enclosure).map(asRecord).find((entry) => attribute(entry, 'url'))
    const atomEnclosure = asList(item.link).map(asRecord).find((entry) => attribute(entry, 'rel') === 'enclosure')
    const candidate = attribute(enclosure, 'url') || text(item.enclosure) || attribute(atomEnclosure, 'href')
    let audioUrl = ''
    try { audioUrl = new URL(candidate, safeFeedUrl).toString() } catch { /* malformed enclosure */ }
    if (!audioUrl || !['http:', 'https:'].includes(new URL(audioUrl).protocol)) return []
    const guid = firstText(item.guid, item.id) || audioUrl
    const durationText = firstText(item['itunes:duration'], item.duration)
    const durationParts = durationText.split(':').map(Number)
    const duration = durationText && durationParts.every(Number.isFinite)
      ? durationParts.reduce((total, part) => total * 60 + part, 0)
      : undefined
    const imageTag = asRecord(item['itunes:image'])
    const image = attribute(imageTag, 'href') || text(imageTag.href) || showImage
    return [{
      id: `${showId}:${guid || index}`,
      title: htmlText(item.title) || `Episode ${index + 1}`,
      description: htmlText(firstText(item['content:encoded'], item.description, item.summary, item.content)),
      audioUrl,
      publishedAt: firstText(item.pubDate, item.published, item.updated) || undefined,
      duration,
      imageUrl: normalizeArtwork(image)
    }]
  })
}
