import type { MangaChapter, MangaDetails, MangaSearchItem, MangaSearchResult } from '@shared/types'
import { proxiedFetch } from './proxy'

const API = 'https://api.asurascans.com/api/series'
const USER_AGENT = 'Pulse-Download-Manager/1.0'
const MAX_CATALOG_PAGES = 40
const SERIES_ID = /^[a-z0-9-]+$/i
const CHAPTER_ID = /^([a-z0-9-]+)\/chapters\/([a-z0-9][a-z0-9._-]*)$/i

interface Series { id?: number | string; slug: string; title: string; description?: string; status?: string; release_year?: number; type?: string; cover?: string; cover_url?: string; cover_image?: string; genres?: Array<{ name?: string }> }
const clean = (value?: string): string | undefined => value?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || undefined
async function api<T>(path: string): Promise<T> {
  const response = await proxiedFetch(`${API}${path}`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(25_000) })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Asura Scans request failed (${response.status}).`)
  }
  return (await response.json()) as T
}
function item(series: Series): MangaSearchItem {
  return { id: series.slug, sourceId: series.id === undefined ? undefined : String(series.id), source: 'asura', title: series.title, description: clean(series.description), status: series.status, year: series.release_year, tags: [series.type, ...(series.genres || []).map((genre) => genre.name)].filter((tag): tag is string => Boolean(tag)).slice(0, 8), coverUrl: series.cover || series.cover_url || series.cover_image }
}

export async function searchManga(query: string, page = 1): Promise<MangaSearchResult> {
  const term = query.trim().toLowerCase()
  const limit = 20
  const offset = (Math.max(1, page) - 1) * limit
  if (!term) {
    const result = await api<{ data?: Series[]; meta?: { total?: number } }>(`?sort=newest&order=desc&limit=${limit}&offset=${offset}`)
    return { total: result.meta?.total || 0, items: (result.data || []).map(item) }
  }

  // Asura's listing endpoint ignores a title/search parameter. Walk a bounded
  // slice of its paginated catalogue so a title search is not limited to the
  // newest twenty series without crawling every page forever.
  const first = await api<{ data?: Series[]; meta?: { total?: number; per_page?: number } }>('?sort=newest&order=desc&limit=20&offset=0')
  const total = Number.isFinite(first.meta?.total) ? Math.max(0, Number(first.meta?.total)) : first.data?.length || 0
  const pageSize = Math.max(1, Math.min(50, Number(first.meta?.per_page) || 20))
  const pages = Math.min(MAX_CATALOG_PAGES, Math.max(1, Math.ceil(total / pageSize)))
  const batches: Series[][] = [first.data || []]
  // Fetch catalogue pages in small concurrent batches, capped so a huge
  // catalogue cannot flood the API or hang the search forever.
  for (let start = 1; start < pages; start += 8) {
    const batchResults = await Promise.all(Array.from({ length: Math.min(8, pages - start) }, (_, index) =>
      api<{ data?: Series[] }>(`?sort=newest&order=desc&limit=${pageSize}&offset=${(start + index) * pageSize}`)
    ))
    batches.push(...batchResults.map((result) => result.data || []))
  }
  const matches = batches.flat().filter((series) => {
    const text = `${series.title} ${series.slug} ${series.description || ''}`.toLowerCase()
    return !term || term.split(/\s+/).every((word) => text.includes(word))
  })
  return { total: matches.length, items: matches.slice(offset, offset + limit).map(item) }
}

export async function getMangaDetails(id: string, sourceId?: string, _language = 'en', _offset = 0): Promise<MangaDetails> {
  if (!SERIES_ID.test(id) || (sourceId !== undefined && !/^\d+$/.test(sourceId))) throw new Error('Invalid Asura Scans series identifier.')
  const [info, feed] = await Promise.all([
    api<{ series?: Series & { author?: string; artist?: string }; data?: { series?: Series & { author?: string; artist?: string } } }>(`/${encodeURIComponent(sourceId || id)}`)
      .catch(async (firstError) => {
        if (!sourceId) throw firstError
        return api<{ series?: Series & { author?: string; artist?: string }; data?: { series?: Series & { author?: string; artist?: string } } }>(`/${encodeURIComponent(id)}`)
      }),
    api<{ data?: Array<{ id?: number | string; slug?: string; number?: number | string; title?: string; page_count?: number; is_premium?: boolean; published_at?: string }> }>(`/${encodeURIComponent(id)}/chapters`)
  ])
  const series = info.data?.series || info.series
  if (!series) throw new Error('This series is listed, but Asura Scans did not return its details. Try opening it on the source website.')
  const chapters: MangaChapter[] = (feed.data || []).filter((chapter) => !chapter.is_premium).flatMap((chapter) => {
    const candidates = [chapter.number, chapter.slug, chapter.id]
      .filter((value) => value !== undefined && value !== null)
      .map((value) => String(value).trim())
    const key = candidates.find((value) => /^[a-z0-9][a-z0-9._-]*$/i.test(value) && !value.includes('..'))
    if (!key) return []
    return [{
      id: `${id}/chapters/${key}`,
      source: 'asura',
      name: `Chapter ${chapter.number ?? chapter.title ?? key}${chapter.title && chapter.number !== undefined ? ` - ${chapter.title}` : ''}`,
      number: chapter.number === undefined ? undefined : String(chapter.number),
      language: 'en',
      pages: chapter.page_count || 0,
      publishedAt: chapter.published_at
    }]
  })
  return { ...item(series), authors: [series.author, series.artist].filter((value): value is string => Boolean(value)), chapters }
}

export async function getMangaChapterPages(chapterId: string): Promise<string[]> {
  const match = CHAPTER_ID.exec(chapterId)
  if (!match || match[2].includes('..')) throw new Error('Invalid Asura Scans chapter identifier.')
  const response = await api<{ data?: { access_gate?: string; chapter?: { pages?: Array<{ url?: string }> } } }>(`/${encodeURIComponent(match[1])}/chapters/${encodeURIComponent(match[2])}`)
  const pages = (response.data?.chapter?.pages || [])
    .map((page) => page.url)
    .filter((url): url is string => typeof url === 'string' && /^https?:\/\//i.test(url))
  if (response.data?.access_gate || pages.length === 0) throw new Error('This chapter is not currently available for download.')
  return pages
}
