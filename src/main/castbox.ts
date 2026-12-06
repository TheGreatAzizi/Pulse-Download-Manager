import { XMLParser } from 'fast-xml-parser'
import type { PodcastEpisode, PodcastSearchResult, PodcastShow } from '@shared/types'
import { proxiedFetch } from './proxy'

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', trimValues: true })
const ITUNES_SEARCH = 'https://itunes.apple.com/search'
const USER_AGENT = 'Pulse-Download-Manager/1.0 (Podcast RSS reader)'

type RecordValue = Record<string, unknown>
const asRecord = (value: unknown): RecordValue => value && typeof value === 'object' ? value as RecordValue : {}
const text = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  const record = asRecord(value)
  return typeof record['#text'] === 'string' ? record['#text'] : ''
}
const attribute = (value: unknown, key: string): string => text(asRecord(value)[`@_${key}`])
const htmlText = (value: unknown): string => text(value).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim()

export async function searchCastbox(query: string): Promise<PodcastSearchResult> {
  const term = query.trim()
  if (!term) return { total: 0, items: [] }
  const url = new URL(ITUNES_SEARCH)
  url.search = new URLSearchParams({ term, media: 'podcast', entity: 'podcast', limit: '20' }).toString()
  const response = await proxiedFetch(url, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`Podcast search failed (${response.status}).`)
  const body = (await response.json()) as { resultCount?: number; results?: Array<Record<string, unknown>> }
  const shows = await Promise.all((body.results || []).map(async (item) => {
    const feedUrl = typeof item.feedUrl === 'string' ? item.feedUrl : ''
    const castboxUrl = `https://castbox.fm/search?query=${encodeURIComponent(String(item.collectionName || term))}`
    const show: PodcastShow = {
      id: String(item.collectionId || item.trackId || feedUrl),
      title: String(item.collectionName || item.trackName || 'Untitled podcast'),
      publisher: String(item.artistName || ''),
      description: htmlText(item.description || ''),
      imageUrl: String(item.artworkUrl600 || item.artworkUrl100 || ''),
      feedUrl,
      castboxUrl,
      episodes: []
    }
    if (feedUrl) {
      try { show.episodes = await getFeedEpisodes(feedUrl, show) } catch { /* show remains searchable if its public RSS feed is unavailable */ }
    }
    return show
  }))
  return { total: body.resultCount || shows.length, items: shows }
}

async function getFeedEpisodes(feedUrl: string, show: PodcastShow): Promise<PodcastEpisode[]> {
  const response = await proxiedFetch(feedUrl, { headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`Podcast RSS request failed (${response.status}).`)
  const xml = await response.text()
  if (xml.length > 12 * 1024 * 1024) throw new Error('Podcast RSS feed is too large.')
  const parsed = asRecord(parser.parse(xml))
  const rss = asRecord(parsed.rss)
  const channel = asRecord(rss.channel)
  const rawItems = Array.isArray(channel.item) ? channel.item : channel.item ? [channel.item] : []
  return rawItems.slice(0, 30).flatMap((raw, index) => {
    const item = asRecord(raw)
    const enclosure = asRecord(item.enclosure)
    const audioUrl = attribute(enclosure, 'url') || text(item.enclosure)
    if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) return []
    const guid = text(item.guid) || audioUrl
    const durationValue = text(item['itunes:duration'])
    const durationParts = durationValue.split(':').map(Number)
    const duration = durationParts.every(Number.isFinite)
      ? durationParts.reduce((total, part) => total * 60 + part, 0)
      : undefined
    const itunesImage = asRecord(item['itunes:image'])
    return [{
      id: `${show.id}:${guid || index}`,
      title: htmlText(item.title) || `Episode ${index + 1}`,
      description: htmlText(item['content:encoded'] || item.description),
      audioUrl,
      publishedAt: text(item.pubDate) || undefined,
      duration,
      imageUrl: attribute(item['itunes:image'], 'href') || text(itunesImage.href) || show.imageUrl
    }]
  })
}
