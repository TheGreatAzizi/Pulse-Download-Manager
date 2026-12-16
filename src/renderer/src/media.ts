import type { TaskKind } from '@shared/types'

/**
 * Builds a pulse-media URL so the main process can stream the bytes and report
 * them to the usage store. Playback and the manhwa reader keep using normal
 * img and audio elements; only the source changes.
 */
export function mediaUrl(input: {
  url: string
  id: string
  name: string
  kind: TaskKind
  category: string
}): string {
  const params = new URLSearchParams({
    url: input.url,
    id: input.id,
    name: input.name,
    kind: input.kind,
    category: input.category
  })
  return `pulse-media://stream/?${params.toString()}`
}
