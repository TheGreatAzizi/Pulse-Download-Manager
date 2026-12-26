import type { NyaaItem, NyaaResult } from '@shared/types'
import { proxiedFetch } from './proxy'

const RSS = 'https://nyaa.si/?page=rss'

function value(block: string, tag: string): string {
  const match = block.match(new RegExp(`<(?:(?:nyaa):)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:(?:nyaa):)?${tag}\\s*>`, 'i'))
  return decode(match?.[1] || '')
}

function decode(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    })
    .replace(/&#(\d+);/g, (match, decimal: string) => {
      const code = Number(decimal)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim()
}

function number(input: string): number {
  const result = Number.parseInt(input, 10)
  return Number.isFinite(result) ? result : 0
}

function attribute(block: string, tag: string, name: string): string {
  const match = block.match(new RegExp(`<${tag}\\b[^>]*\\b${name}=["']([^"']+)["']`, 'i'))
  return decode(match?.[1] || '')
}

function magnet(infoHash: string, title: string): string {
  const hash = infoHash.trim().replace(/\s+/g, '')
  if (!/^[a-f\d]{40}$/i.test(hash)) return ''
  return `magnet:?xt=urn:btih:${hash.toLowerCase()}&dn=${encodeURIComponent(title)}`
}

export async function getNyaaFeed(query = ''): Promise<NyaaResult> {
  const url = new URL(RSS)
  if (query.trim()) url.searchParams.set('q', query.trim())
  const response = await proxiedFetch(url, { signal: AbortSignal.timeout(20_000) })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Nyaa RSS returned HTTP ${response.status}`)
  }
  const xml = await response.text()
  const items: NyaaItem[] = [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item\s*>/gi)].map((match, index) => {
    const block = match[1]
    const link = value(block, 'link')
    const viewUrl = value(block, 'guid') || (/\/view\//i.test(link) ? link : '')
    // Nyaa's RSS normally puts the downloadable .torrent URL in <link>.
    // Other RSS-compatible mirrors use an enclosure or download element;
    // retain all of those forms rather than passing the human-facing page.
    const id = viewUrl.match(/\/view\/(\d+)/)?.[1] || String(index)
    const title = value(block, 'title')
    const infoHash = value(block, 'infoHash').replace(/\s+/g, '')
    // Nyaa publishes the info hash in RSS. Prefer a magnet generated from it:
    // this avoids the download endpoint returning an HTML/challenge page.
    const candidates = [
      value(block, 'magnet'),
      magnet(infoHash, title),
      attribute(block, 'enclosure', 'url'),
      value(block, 'download'),
      /\/download\/[^\s<]+\.torrent(?:[?#][^\s<]*)?$/i.test(link) ? link : '',
      id !== String(index) ? `https://nyaa.si/download/${id}.torrent` : ''
    ]
    const torrentUrl = candidates.find((candidate) => /^(magnet:\?|https?:\/\/)/i.test(candidate.trim())) || ''
    return {
      id,
      title,
      torrentUrl,
      viewUrl,
      publishedAt: value(block, 'pubDate'),
      seeders: number(value(block, 'seeders')),
      leechers: number(value(block, 'leechers')),
      downloads: number(value(block, 'downloads')),
      infoHash,
      category: value(block, 'category'),
      size: value(block, 'size'),
      trusted: value(block, 'trusted').toLowerCase() === 'yes'
    }
  }).filter((item) => item.title && item.torrentUrl)
  return { items, query: query.trim(), fetchedAt: new Date().toISOString() }
}
