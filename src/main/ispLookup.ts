import type { NetworkBindingMode, NetworkLane } from '@shared/types'
import { fetchFromLane } from './proxy'

/**
 * Opt-in ISP / carrier name lookup inspired by `net-merge/internal/provider/`.
 *
 * Uses net-merge's open-source no-log endpoint (`https://isp-api.net-merge.org/`) strictly
 * through the lane itself so each adapter reports its own provider.
 * Cached in memory per `(laneId, egressIp)` and ONLY called on user action (`Test lanes`).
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

/** Strip control and Unicode format characters (prevents bidi/UI spoofing). */
function cleanControlChars(input: string): string {
  // Remove C0/C1 control chars and common Unicode Cf bidi formatting marks.
  return input
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .trim()
    .slice(0, 80)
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
  bindingModeOverride?: NetworkBindingMode
): Promise<string | undefined> {
  const cacheKey = `${lane.id}|${egressIp || ''}`
  if (egressIp && ispCache.has(cacheKey)) {
    return ispCache.get(cacheKey)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ISP_TIMEOUT_MS)
  try {
    const res = await fetchFromLane(
      ISP_API_URL,
      {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Pulse-Download-Manager/isp-lookup'
        }
      },
      lane,
      bindingModeOverride
    )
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
