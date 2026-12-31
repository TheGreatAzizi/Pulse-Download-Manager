import type { Dispatcher } from 'undici'
import type { NetworkBindingMode, NetworkLane } from '@shared/types'
import { fetchFromLane, fetchWithDispatcher } from './proxy'

/**
 * Opt-in ISP / carrier name lookup inspired by `net-merge/internal/provider/`.
 *
 * Uses net-merge's endpoint (`https://isp-api.net-merge.org/`) strictly through the lane
 * itself so each adapter reports its own provider.
 * Cached in memory per `(laneId, egressIp)` and ONLY called on explicit user action
 * (`Test lanes`) when `showIspNames` is enabled (defaults to `false`).
 */

const ISP_API_URL = 'https://isp-api.net-merge.org/'
const ISP_TIMEOUT_MS = 4_000

const BRAND_PREFIXES: Array<[string, string]> = [
  ['bharti airtel', 'Airtel'],
  ['reliance jio', 'Jio'],
  ['bharat sanchar', 'BSNL'],
  ['atria convergence', 'ACT'],
  ['telecommunication company of iran', 'TCI'],
  ['mobile communication company of iran', 'MCI'],
  ['iran cell service', 'Irancell'],
  ['shatel', 'Shatel'],
  ['asiatech', 'Asiatech'],
  ['rightel', 'Rightel'],
  ['pars online', 'ParsOnline']
]

const LEGAL_TAIL_WORDS = new Set([
  'ag', 'bv', 'broadband', 'cable', 'co', 'communication', 'communications',
  'company', 'corp', 'corporation', 'gmbh', 'inc', 'infocomm', 'internet',
  'ip', 'limited', 'llc', 'ltd', 'network', 'networks', 'plc', 'private',
  'pty', 'pvt', 'sa', 'services', 'technologies'
])

const ispCache = new Map<string, string>()
const MAX_ISP_CACHE_ENTRIES = 256

/** Strip control and Unicode bidi formatting characters while preserving ZWNJ/ZWJ. */
function cleanControlChars(input: string): string {
  const cleaned = input.replace(/[\p{Cc}\p{Bidi_Control}\u200B\uFEFF]/gu, '').trim()
  return Array.from(cleaned).slice(0, 80).join('')
}

/** Shorten registered organization names into readable ISP labels (ported from net-merge). */
export function shortenIspName(rawName: string): string {
  const cleaned = cleanControlChars(rawName)
  if (!cleaned) return ''
  const lower = cleaned.toLowerCase()
  for (const [prefix, brand] of BRAND_PREFIXES) {
    if (lower.startsWith(prefix)) return brand
  }
  const words = cleaned.split(/\s+/)
  for (let i = 1; i < words.length; i++) {
    const token = words[i].replace(/[.,]/g, '').toLowerCase()
    if (LEGAL_TAIL_WORDS.has(token)) {
      return words.slice(0, i).join(' ').replace(/,+$/, '').trim()
    }
  }
  return cleaned
}

/** Look up ISP label through `lane` (never throws; returns undefined if blocked/offline). */
export async function lookupLaneIsp(
  lane: NetworkLane,
  egressIp: string | undefined,
  bindingModeOverride?: NetworkBindingMode,
  dispatcher?: Dispatcher
): Promise<string | undefined> {
  const cacheKey = `${lane.id}|${egressIp || ''}`
  if (egressIp && ispCache.has(cacheKey)) {
    return ispCache.get(cacheKey)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ISP_TIMEOUT_MS)
  try {
    const reqInit: RequestInit = {
      signal: controller.signal,
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Pulse-Download-Manager/isp-lookup'
      }
    }
    const res = dispatcher
      ? await fetchWithDispatcher(ISP_API_URL, reqInit, dispatcher)
      : await fetchFromLane(ISP_API_URL, reqInit, lane, bindingModeOverride)
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined)
      return undefined
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined)
      return undefined
    }
    // Cap response body at 4 KiB so a hijacked endpoint or captive portal cannot exhaust RAM/quota.
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    try {
      while (total < 4096) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value?.byteLength) continue
        const take = Math.min(value.byteLength, 4096 - total)
        chunks.push(Buffer.from(value.buffer, value.byteOffset, take))
        total += take
        if (take < value.byteLength) break
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
    const body = JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as {
      name?: unknown
      short?: unknown
    }
    const rawShort = typeof body?.short === 'string' ? cleanControlChars(body.short) : ''
    const rawName = typeof body?.name === 'string' ? cleanControlChars(body.name) : ''
    // Check explicit brand map on the full legal name first (API `short` can return generic "Mobile" for MCI).
    const lowerName = rawName.toLowerCase()
    const brandMatch = BRAND_PREFIXES.find(([prefix]) => lowerName.startsWith(prefix))?.[1]
    const label = brandMatch || rawShort || shortenIspName(rawName)
    if (label && egressIp) {
      if (ispCache.size >= MAX_ISP_CACHE_ENTRIES && !ispCache.has(cacheKey)) {
        const oldest = ispCache.keys().next().value
        if (oldest) ispCache.delete(oldest)
      }
      ispCache.set(cacheKey, label)
    }
    return label || undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
