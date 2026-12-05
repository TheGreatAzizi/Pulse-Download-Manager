import type { NyaaItem, NyaaResult } from '@shared/types'

const RSS = 'https://nyaa.si/?page=rss'

function value(block: string, tag: string): string {
  const match = block.match(new RegExp(`<(?:(?:nyaa):)?${tag}[^>]*>([\\s\\S]*?)</(?:(?:nyaa):)?${tag}>`, 'i'))
  return decode(match?.[1] || '')
}

function decode(input: string): string {
  return input.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim()
}

function number(input: string): number {
  const result = Number.parseInt(input, 10)
  return Number.isFinite(result) ? result : 0
}

function attribute(block: string, tag: string, name: string): string {
  const match = block.match(new RegExp(`<${tag}\\b[^>]*\\b${name}=["']([^"']+)["']`, 'i'))
  return decode(match?.[1] || '')
}

export async function getNyaaFeed(query = ''): Promise<NyaaResult> {
  const url = new URL(RSS)
  if (query.trim()) url.searchParams.set('q', query.trim())
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Nyaa RSS returned HTTP ${response.status}`)
  const xml = await response.text()
  const items: NyaaItem[] = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map((match, index) => {
    const block = match[1]
    const link = value(block, 'link')
    const viewUrl = value(block, 'guid') || (/\/view\//i.test(link) ? link : '')
    // Nyaa's RSS normally puts the downloadable .torrent URL in <link>.
    // Other RSS-compatible mirrors use an enclosure or download element;
    // retain all of those forms rather than passing the human-facing page.
    const id = viewUrl.match(/\/view\/(\d+)/)?.[1] || String(index)
    const torrentUrl = attribute(block, 'enclosure', 'url') || value(block, 'download') || value(block, 'magnet') || (/\/download\/[^\s<]+\.torrent(?:[?#][^\s<]*)?$/i.test(link) ? link : '') || (id !== String(index) ? `https://nyaa.si/download/${id}.torrent` : '')
    return {
      id,
      title: value(block, 'title'),
      torrentUrl,
      viewUrl,
      publishedAt: value(block, 'pubDate'),
      seeders: number(value(block, 'seeders')),
      leechers: number(value(block, 'leechers')),
      downloads: number(value(block, 'downloads')),
      infoHash: value(block, 'infoHash'),
      category: value(block, 'category'),
      size: value(block, 'size'),
      trusted: value(block, 'trusted').toLowerCase() === 'yes'
    }
  }).filter((item) => item.title && item.torrentUrl)
  return { items, query: query.trim(), fetchedAt: new Date().toISOString() }
}
