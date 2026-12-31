/**
 * Calm, instrument-panel lane series tones harmonized with Pulse's DESIGN.md.
 * Avoids neon/rainbow palettes while keeping adjacent lanes visually distinct
 * in both dark and light themes across the stacked throughput chart and chunk map.
 */

export interface LaneTone {
  solid: string
  fill: string
  border: string
}

const DARK_TONES: LaneTone[] = [
  { solid: '#4a7df0', fill: 'rgba(74, 125, 240, 0.24)', border: 'rgba(74, 125, 240, 0.55)' },
  { solid: '#4b9aa3', fill: 'rgba(75, 154, 163, 0.24)', border: 'rgba(75, 154, 163, 0.55)' },
  { solid: '#8488cc', fill: 'rgba(132, 136, 204, 0.24)', border: 'rgba(132, 136, 204, 0.55)' },
  { solid: '#c2994f', fill: 'rgba(194, 153, 79, 0.24)', border: 'rgba(194, 153, 79, 0.55)' },
  { solid: '#5aa684', fill: 'rgba(90, 166, 132, 0.24)', border: 'rgba(90, 166, 132, 0.55)' },
  { solid: '#8c98ad', fill: 'rgba(140, 152, 173, 0.24)', border: 'rgba(140, 152, 173, 0.55)' }
]

const LIGHT_TONES: LaneTone[] = [
  { solid: '#2f5fd0', fill: 'rgba(47, 95, 208, 0.20)', border: 'rgba(47, 95, 208, 0.50)' },
  { solid: '#1f7a85', fill: 'rgba(31, 122, 133, 0.20)', border: 'rgba(31, 122, 133, 0.50)' },
  { solid: '#5558a3', fill: 'rgba(85, 88, 163, 0.20)', border: 'rgba(85, 88, 163, 0.50)' },
  { solid: '#9a6c16', fill: 'rgba(154, 108, 22, 0.20)', border: 'rgba(154, 108, 22, 0.50)' },
  { solid: '#247555', fill: 'rgba(36, 117, 85, 0.20)', border: 'rgba(36, 117, 85, 0.50)' },
  { solid: '#5d687b', fill: 'rgba(93, 104, 123, 0.20)', border: 'rgba(93, 104, 123, 0.50)' }
]

export function isLightTheme(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.getAttribute('data-theme') === 'light'
}

export function laneToneAt(index: number, light = isLightTheme()): LaneTone {
  const palette = light ? LIGHT_TONES : DARK_TONES
  return palette[Math.abs(index) % palette.length]
}

/** Stable FNV-1a slot hash so reordering or removing another lane never swaps colors. */
function stableToneSlot(id: string): number {
  let hash = 2166136261
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function buildLaneToneMap(
  laneIds: readonly string[],
  light = isLightTheme()
): Map<string, LaneTone> {
  const palette = light ? LIGHT_TONES : DARK_TONES
  const map = new Map<string, LaneTone>()
  const used = new Set<number>()
  // Sort unique IDs before collision probing so reordering lanes never swaps colors,
  // while distinct lanes always receive unique tones up to palette.length.
  const uniqueSorted = [...new Set(laneIds)].sort()
  for (const id of uniqueSorted) {
    let slot = stableToneSlot(id) % palette.length
    if (used.size < palette.length) {
      let tries = 0
      while (used.has(slot) && tries < palette.length) {
        slot = (slot + 1) % palette.length
        tries++
      }
    }
    used.add(slot)
    map.set(id, palette[slot])
  }
  return map
}
