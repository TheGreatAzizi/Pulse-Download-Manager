import type { MangaChapter, MangaDetails, MangaSearchItem, MangaSearchResult } from '@shared/types'
import { proxiedFetch } from './proxy'

const API = 'https://api.asurascans.com/api/series'
const USER_AGENT = 'Pulse-Download-Manager/1.0'

interface Series { slug: string; title: string; description?: string; status?: string; release_year?: number; type?: string; cover?: string; cover_url?: string; cover_image?: string; genres?: Array<{ name?: string }> }
const clean = (value?: string): string | undefined => value?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || undefined
async function api<T>(path: string): Promise<T> {
  const response = await proxiedFetch(`${API}${path}`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(25_000) })
  if (!response.ok) throw new Error(`Asura Scans request failed (${response.status}).`)
  return (await response.json()) as T
}
function item(series: Series): MangaSearchItem {
  return { id: series.slug, source: 'asura', title: series.title, description: clean(series.description), status: series.status, year: series.release_year, tags: [series.type, ...(series.genres || []).map((genre) => genre.name)].filter((tag): tag is string => Boolean(tag)).slice(0, 8), coverUrl: series.cover || series.cover_url || series.cover_image }
}

export async function searchManga(query: string, page = 1): Promise<MangaSearchResult> {
  const term = query.trim().toLowerCase()
  const limit = 20
  const offset = (Math.max(1, page) - 1) * limit
  if (!term) {
    const result = await api<{ data?: Series[]; meta?: { total?: number } }>(`?sort=newest&order=desc&limit=${limit}&offset=${offset}`)
    return { total: result.meta?.total || 0, items: (result.data || []).map(item) }
  }

  // Asura's listing endpoint ignores a title/search parameter. Walk its
  // paginated catalogue so a title is not accidentally limited to the newest
  // twenty series (the old UI showed a total but no matching cards).
  const first = await api<{ data?: Series[]; meta?: { total?: number; per_page?: number } }>('?sort=newest&order=desc&limit=20&offset=0')
  const total = first.meta?.total || first.data?.length || 0
  const pageSize = first.meta?.per_page || 20
  const pages = Math.ceil(total / pageSize)
  const batches: Series[][] = [first.data || []]
  for (let batch = 1; batch < pages; batch += 1) {
    const result = await api<{ data?: Series[] }>(`?sort=newest&order=desc&limit=${pageSize}&offset=${batch * pageSize}`)
    batches.push(result.data || [])
  }
  const matches = batches.flat().filter((series) => {
    const text = `${series.title} ${series.slug} ${series.description || ''}`.toLowerCase()
    return !term || term.split(/\s+/).every((word) => text.includes(word))
  })
  return { total: matches.length, items: matches.slice(offset, offset + limit).map(item) }
}

export async function getMangaDetails(id: string, _language = 'en', _offset = 0): Promise<MangaDetails> {
  if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('Invalid Asura Scans series identifier.')
  const [info, feed] = await Promise.all([
    api<{ series?: Series & { author?: string; artist?: string } }>(`/${encodeURIComponent(id)}`),
    api<{ data?: Array<{ number?: number | string; title?: string; page_count?: number; is_premium?: boolean; published_at?: string }> }>(`/${encodeURIComponent(id)}/chapters`)
  ])
  const series = info.series
  if (!series) throw new Error('Manga was not found on Asura Scans.')
  const chapters: MangaChapter[] = (feed.data || []).filter((chapter) => !chapter.is_premium && chapter.number !== undefined).map((chapter) => ({ id: `${id}/chapters/${chapter.number}`, source: 'asura', name: `Chapter ${chapter.number}${chapter.title ? ` - ${chapter.title}` : ''}`, number: String(chapter.number), language: 'en', pages: chapter.page_count || 0, publishedAt: chapter.published_at }))
  return { ...item(series), authors: [series.author, series.artist].filter((value): value is string => Boolean(value)), chapters }
}

export async function getMangaChapterPages(chapterId: string): Promise<string[]> {
  const match = /^([a-z0-9-]+)\/chapters\/(\d+(?:\.\d+)?)$/i.exec(chapterId)
  if (!match) throw new Error('Invalid Asura Scans chapter identifier.')
  const response = await api<{ data?: { access_gate?: string; chapter?: { pages?: Array<{ url?: string }> } } }>(`/${encodeURIComponent(match[1])}/chapters/${encodeURIComponent(match[2])}`)
  const pages = (response.data?.chapter?.pages || []).map((page) => page.url).filter((url): url is string => Boolean(url))
  if (response.data?.access_gate || pages.length === 0) throw new Error('This chapter is not currently available for download.')
  return pages
}
