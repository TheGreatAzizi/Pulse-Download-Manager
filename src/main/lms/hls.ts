export type HlsUnsupportedCode = 'invalid' | 'empty' | 'encrypted'

export class HlsUnsupportedError extends Error {
  readonly code: HlsUnsupportedCode

  constructor(code: HlsUnsupportedCode, message: string) {
    super(message)
    this.name = 'HlsUnsupportedError'
    this.code = code
  }
}

export interface HlsVariant {
  url: string
  /** Original playlist line before resolution, used for the base-path fallback. */
  rawUrl?: string
  bandwidth: number
  height?: number
  resolution?: string
  name?: string
}

export interface HlsMasterPlaylist {
  kind: 'master'
  variants: HlsVariant[]
}

export interface HlsMediaPlaylist {
  kind: 'media'
  segments: string[]
  mapUrl?: string
}

export type HlsPlaylist = HlsMasterPlaylist | HlsMediaPlaylist

function resolveUrl(value: string, baseUrl: string): string {
  try {
    return new URL(value, baseUrl).toString()
  } catch {
    throw new HlsUnsupportedError('invalid', 'HLS playlist contains an invalid URL.')
  }
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(raw))) {
    const key = match[1].toUpperCase()
    let value = match[2].trim()
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    attrs[key] = value
  }
  return attrs
}

function assertNoEncryption(lines: string[]): void {
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^#EXT-X-SESSION-KEY:/i.test(trimmed)) {
      throw new HlsUnsupportedError(
        'encrypted',
        'Encrypted or DRM protected HLS streams are not supported.'
      )
    }
    if (/^#EXT-X-KEY:/i.test(trimmed)) {
      const attrs = parseAttributes(trimmed.slice('#EXT-X-KEY:'.length))
      const method = (attrs.METHOD || '').toUpperCase()
      if (method && method !== 'NONE') {
        throw new HlsUnsupportedError(
          'encrypted',
          'Encrypted or DRM protected HLS streams are not supported.'
        )
      }
      if (!method) {
        throw new HlsUnsupportedError(
          'encrypted',
          'Encrypted or DRM protected HLS streams are not supported.'
        )
      }
    }
  }
}

export function parseHlsPlaylist(text: string, baseUrl: string): HlsPlaylist {
  const clean = text.replace(/^\uFEFF/, '')
  const lines = clean.split(/\r?\n/)
  const first = lines.find((line) => line.trim().length > 0)
  if (!first || first.trim() !== '#EXTM3U') {
    throw new HlsUnsupportedError('invalid', 'The response is not a valid HLS playlist.')
  }
  assertNoEncryption(lines)

  const isMaster = lines.some((line) => /^#EXT-X-STREAM-INF:/i.test(line.trim()))
  if (isMaster) {
    const variants: HlsVariant[] = []
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].trim()
      if (!/^#EXT-X-STREAM-INF:/i.test(line)) continue
      const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length))
      let uri = ''
      for (let next = index + 1; next < lines.length; next++) {
        const candidate = lines[next].trim()
        if (!candidate) continue
        if (candidate.startsWith('#')) break
        uri = candidate
        index = next
        break
      }
      if (!uri) continue
      let height: number | undefined
      if (attrs.RESOLUTION) {
        const match = /^(\d+)x(\d+)$/i.exec(attrs.RESOLUTION)
        if (match) height = Number(match[2]) || undefined
      }
      const bandwidth = Number(attrs.BANDWIDTH || 0)
      variants.push({
        url: resolveUrl(uri, baseUrl),
        rawUrl: uri,
        bandwidth: Number.isFinite(bandwidth) && bandwidth > 0 ? bandwidth : 0,
        height,
        resolution: attrs.RESOLUTION,
        name: attrs.NAME
      })
    }
    if (!variants.length) {
      throw new HlsUnsupportedError('empty', 'The HLS master playlist has no variants.')
    }
    return { kind: 'master', variants }
  }

  let mapUrl: string | undefined
  const segments: string[] = []
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^#EXT-X-MAP:/i.test(line)) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length))
      if (attrs.URI) mapUrl = resolveUrl(attrs.URI, baseUrl)
      continue
    }
    if (line.startsWith('#')) continue
    segments.push(resolveUrl(line, baseUrl))
  }
  if (!segments.length) {
    throw new HlsUnsupportedError('empty', 'The HLS media playlist has no segments.')
  }
  return { kind: 'media', segments, mapUrl }
}

function bitrateHeuristic(url: string): number {
  const match = /_b(\d+)_/i.exec(url)
  return match ? Number(match[1]) || 0 : 0
}

function variantScore(variant: HlsVariant): number {
  if (variant.height && variant.height > 0) return variant.height * 1_000_000_000 + variant.bandwidth
  if (variant.bandwidth > 0) return variant.bandwidth
  return bitrateHeuristic(variant.url)
}

function wantsLowestVariant(quality: string | undefined): boolean {
  const value = (quality || '').trim().toLowerCase()
  if (!value) return false
  return value === '360' || value === 'md' || value === 'sd'
}

/** Pick a master-playlist variant for the requested quality. */
export function selectHlsVariant(variants: HlsVariant[], quality?: string): HlsVariant {
  if (!variants.length) throw new HlsUnsupportedError('empty', 'The HLS master playlist has no variants.')
  const lowest = wantsLowestVariant(quality)
  let picked = variants[0]
  let pickedScore = variantScore(picked)
  for (let index = 1; index < variants.length; index++) {
    const candidate = variants[index]
    const score = variantScore(candidate)
    if (lowest ? score < pickedScore : score >= pickedScore) {
      picked = candidate
      pickedScore = score
    }
  }
  return picked
}

/**
 * Candidate URLs for a variant line. Covers standard relative resolution,
 * base-path joining, and preserving the master playlist query string, matching
 * the fallbacks used for signed course-site playlists.
 */
export function hlsVariantCandidates(baseUrl: string, variantUrl: string): string[] {
  const candidates: string[] = []
  const add = (value: string): void => {
    if (value && !candidates.includes(value)) candidates.push(value)
  }
  const resolved = resolveUrl(variantUrl, baseUrl)
  add(resolved)

  const base = new URL(baseUrl)
  const query = base.search.replace(/^\?/, '')
  base.search = ''
  base.hash = ''
  const baseWithoutQuery = base.toString().replace(/\/+$/, '')
  let joined: string | null = null
  if (!/^[a-z][a-z0-9+.-]*:/i.test(variantUrl)) {
    joined = `${baseWithoutQuery}/${variantUrl}`
    add(joined)
  }
  if (query) {
    const withQuery = (value: string): string =>
      value.includes('?') ? `${value}&${query}` : `${value}?${query}`
    add(withQuery(resolved))
    if (joined) add(withQuery(joined))
  }
  return candidates
}
