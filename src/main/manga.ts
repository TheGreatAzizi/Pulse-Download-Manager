import type { MangaChapter, MangaDetails, MangaSearchItem, MangaSearchResult } from '@shared/types'
import { proxiedFetch } from './proxy'

const API = 'https://api.mangadex.org'
const COVER = 'https://uploads.mangadex.org/covers'
const USER_AGENT = 'Pulse-Download-Manager/1.0 (+https://github.com/TheGreatAzizi/Pulse-Download-Manager)'

interface MangaDexEntity {
  id: string
  type?: string
  attributes?: {
    title?: string | Record<string, string>
    altTitles?: Array<Record<string, string>>
    description?: Record<string, string>
    status?: string
    year?: number
    tags?: Array<{ attributes?: { name?: Record<string, string> } }>
    volume?: string | null
    chapter?: string | null
    pages?: number
    externalUrl?: string | null
    publishAt?: string | null
    translatedLanguage?: string
    fileName?: string
  }
  relationships?: Array<{
    id?: string
    type?: string
    attributes?: { name?: string; fileName?: string }
  }>
}

interface MangaDexList {
  total?: number
  data?: MangaDexEntity[]
}

function localized(values: string | Record<string, string> | undefined, language?: string): string {
  if (!values) return ''
  if (typeof values === 'string') return values
  if (language && values[language]) return values[language]
  return values.en || values['ja-ro'] || values.ja || Object.values(values)[0] || ''
}

function mapItem(item: MangaDexEntity, language?: string): MangaSearchItem {
  const attributes = item.attributes || {}
  const cover = item.relationships?.find((relationship) => relationship.type === 'cover_art')
    ?.attributes?.fileName
  return {
    id: item.id,
    title: localized(attributes.title, language) || 'Untitled',
    description: localized(attributes.description, language) || undefined,
    status: attributes.status,
    year: attributes.year,
    tags: (attributes.tags || [])
      .map((tag) => localized(tag.attributes?.name, language))
      .filter(Boolean)
      .slice(0, 8),
    coverUrl: cover ? `${COVER}/${item.id}/${encodeURIComponent(cover)}.256.jpg` : undefined
  }
}

async function request<T>(path: string): Promise<T> {
  let response: Response
  try {
    response = await proxiedFetch(`${API}${path}`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(25_000),
      redirect: 'follow'
    })
  } catch {
    throw new Error('Could not reach MangaDex. Check your connection and try again.')
  }
  if (!response.ok) {
    if (response.status === 429) throw new Error('MangaDex is rate limiting requests. Please wait and try again.')
    throw new Error(`MangaDex request failed (${response.status}). The source may be temporarily unavailable.`)
  }
  return (await response.json()) as T
}

export async function searchManga(query: string, page = 1): Promise<MangaSearchResult> {
  const term = query.trim()
  if (!term) return { total: 0, items: [] }
  const limit = 20
  const offset = (Math.max(1, page) - 1) * limit
  const params = new URLSearchParams({ title: term, limit: String(limit), offset: String(offset) })
  params.append('includes[]', 'cover_art')
  params.append('order[relevance]', 'desc')
  const result = await request<MangaDexList>(`/manga?${params.toString()}`)
  return { total: result.total || 0, items: (result.data || []).map((item) => mapItem(item)) }
}

export async function getMangaDetails(
  id: string,
  language = 'en',
  offset = 0
): Promise<MangaDetails> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid manga identifier.')
  const params = new URLSearchParams({ 'includes[]': 'cover_art' })
  params.append('includes[]', 'author')
  params.append('includes[]', 'artist')
  const [detail, chapterData] = await Promise.all([
    request<{ data?: MangaDexEntity }>(`/manga/${id}?${params.toString()}`),
    request<MangaDexList>(
      `/manga/${id}/feed?${new URLSearchParams({
        limit: '100',
        offset: String(Math.max(0, offset)),
        'translatedLanguage[]': language,
        'order[chapter]': 'desc',
        'order[volume]': 'desc',
        'includes[]': 'scanlation_group'
      }).toString()}`
    )
  ])
  if (!detail.data) throw new Error('Manga was not found on MangaDex.')
  const item = mapItem(detail.data, language)
  const authors = (detail.data.relationships || [])
    .filter((relationship) => relationship.type === 'author' || relationship.type === 'artist')
    .map((relationship) => relationship.attributes?.name || '')
    .filter(Boolean)
  const chapters: MangaChapter[] = (chapterData.data || []).filter((chapter) => !chapter.attributes?.externalUrl).map((chapter) => {
    const attributes = chapter.attributes || {}
    const volume = attributes.volume && attributes.volume !== 'null' ? `Vol. ${attributes.volume} ` : ''
    const number = attributes.chapter && attributes.chapter !== 'null' ? attributes.chapter : undefined
    const title = attributes.title && typeof attributes.title === 'string' && attributes.title !== 'null' ? ` - ${attributes.title}` : ''
    return {
      id: chapter.id,
      name: `${volume}${number ? `Ch. ${number}` : 'Oneshot'}${title}`,
      number,
      language: attributes.translatedLanguage || language,
      pages: attributes.pages || 0,
      publishedAt: attributes.publishAt || undefined
    }
  })
  return {
    ...item,
    coverUrl: detail.data.relationships?.find((relationship) => relationship.type === 'cover_art')?.attributes?.fileName
      ? `${COVER}/${detail.data.id}/${encodeURIComponent(detail.data.relationships.find((relationship) => relationship.type === 'cover_art')!.attributes!.fileName!)}.256.jpg`
      : item.coverUrl,
    authors,
    chapters
  }
}

export async function getMangaChapterPages(chapterId: string): Promise<string[]> {
  if (!/^[0-9a-f-]{36}$/i.test(chapterId)) throw new Error('Invalid chapter identifier.')
  const response = await request<{
    baseUrl?: string
    chapter?: { hash?: string; data?: string[] }
  }>(`/at-home/server/${chapterId}`)
  const base = response.baseUrl
  const hash = response.chapter?.hash
  const pages = response.chapter?.data || []
  if (!base || !hash || pages.length === 0) {
    throw new Error('No downloadable pages were returned for this chapter.')
  }
  return pages.map((page) => `${base}/data/${hash}/${encodeURIComponent(page)}`)
}
