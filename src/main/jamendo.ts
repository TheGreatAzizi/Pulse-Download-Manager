import type { JamendoSearchResult, JamendoTrack } from '@shared/types'
import { proxiedFetch } from './proxy'

const API = 'https://api.jamendo.com/v3.0/tracks/'

interface ApiTrack {
  id: string
  name: string
  duration?: number
  audiodownload?: string
  audiodownload_allowed?: boolean
  album_name?: string
  album_image?: string
  artist_name?: string
  shareurl?: string
  licenses_ccurl?: string
  licenses?: Array<{ ccurl?: string; name?: string }>
}

export async function searchJamendo(clientId: string, query: string, index = 0): Promise<JamendoSearchResult> {
  const term = query.trim()
  if (!term) return { total: 0, items: [] }
  if (!clientId.trim()) throw new Error('Configure a Jamendo client ID in Settings → Tools before searching.')

  const url = new URL(API)
  url.search = new URLSearchParams({
    client_id: clientId.trim(),
    format: 'json',
    search: term,
    limit: '25',
    offset: String(Math.max(0, Math.floor(index))),
    audioformat: 'mp32',
    audiodlformat: 'mp32',
    include: 'licenses',
    audiodownload: 'true'
  }).toString()
  const response = await proxiedFetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Pulse-Download-Manager/1.0' },
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) throw new Error(`Jamendo search failed (${response.status}).`)
  const body = (await response.json()) as {
    headers?: { status?: string; error_message?: string; results_count?: number }
    results?: ApiTrack[]
  }
  if (body.headers?.status === 'error') throw new Error(body.headers.error_message || 'Jamendo search failed.')

  const items: JamendoTrack[] = (body.results || [])
    .filter((track) => track.audiodownload_allowed === true && Boolean(track.audiodownload))
    .map((track) => ({
      id: track.id,
      title: track.name,
      artist: track.artist_name || 'Unknown artist',
      album: track.album_name || 'Unknown album',
      duration: track.duration || 0,
      downloadUrl: track.audiodownload!,
      coverUrl: track.album_image || '',
      pageUrl: track.shareurl || `https://www.jamendo.com/track/${track.id}`,
      licenseUrl: track.licenses_ccurl || track.licenses?.[0]?.ccurl || ''
    }))

  return { total: body.headers?.results_count ?? items.length, items }
}
