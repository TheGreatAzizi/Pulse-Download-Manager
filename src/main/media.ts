import { protocol } from 'electron'
import type { TaskKind } from '@shared/types'
import type { DownloadManager } from './manager'
import { proxiedFetch } from './proxy'

/**
 * In-app media (podcast audio and manhwa reader pages) normally loads straight
 * from the publisher, which means the main process never sees the bytes and the
 * usage page cannot count them. Routing those requests through this private
 * scheme keeps playback and reading in the renderer while every transferred
 * byte passes through a stream that reports it to the usage store.
 */
export const MEDIA_SCHEME = 'pulse-media'

const KINDS: TaskKind[] = ['http', 'youtube', 'podcast', 'torrent', 'ftp']
const CATEGORIES = ['video', 'audio', 'image', 'archive', 'document', 'app', 'other']
const FORWARDED_HEADERS = [
  'content-type',
  'content-range',
  'accept-ranges',
  'last-modified',
  'etag',
  'cache-control'
]
const FLUSH_BYTES = 512 * 1024
const FLUSH_MS = 5_000
const IDLE_TIMEOUT_MS = 30_000

/** Must run before app ready so Chromium accepts the scheme in img and audio tags. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true
      }
    }
  ])
}

export function mediaHost(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./i, '').toLowerCase() || 'unknown'
  } catch {
    return 'unknown'
  }
}

function param(url: URL, key: string, fallback: string): string {
  const value = (url.searchParams.get(key) || '').trim()
  return value || fallback
}

export function registerMediaProtocol(manager: DownloadManager): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    let wrapper: URL
    try {
      wrapper = new URL(request.url)
    } catch {
      return new Response('Bad media request.', { status: 400 })
    }

    const raw = wrapper.searchParams.get('url') || ''
    let source: URL
    try {
      source = new URL(raw)
    } catch {
      return new Response('Bad media target.', { status: 400 })
    }
    if (!['http:', 'https:'].includes(source.protocol)) {
      return new Response('Unsupported media target.', { status: 400 })
    }

    const kindParam = wrapper.searchParams.get('kind') || 'http'
    const kind: TaskKind = KINDS.includes(kindParam as TaskKind) ? (kindParam as TaskKind) : 'http'
    const categoryParam = wrapper.searchParams.get('category') || 'other'
    const category = CATEGORIES.includes(categoryParam) ? categoryParam : 'other'
    const host = mediaHost(raw)
    const id = param(wrapper, 'id', `inline:${kind}:${host}`).slice(0, 200)
    const name = param(wrapper, 'name', host).slice(0, 200)

    const headers: Record<string, string> = {}
    const range = request.headers.get('range')
    if (range) headers.Range = range
    const accept = request.headers.get('accept')
    if (accept) headers.Accept = accept
    const referer = request.headers.get('referer')
    if (referer) headers.Referer = referer

    const controller = new AbortController()
    let idleTimer: NodeJS.Timeout | null = null
    const clearIdle = (): void => {
      if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
    }
    const armIdle = (): void => {
      clearIdle()
      idleTimer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS)
      idleTimer.unref?.()
    }

    armIdle()
    let upstream: Response
    try {
      upstream = await proxiedFetch(source.toString(), {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal
      })
    } catch {
      clearIdle()
      return new Response('Media request failed.', { status: 502 })
    }
    clearIdle()

    if (!upstream.ok && upstream.status !== 206) {
      await upstream.body?.cancel().catch(() => undefined)
      return new Response(null, { status: upstream.status })
    }

    const out = new Headers()
    for (const header of FORWARDED_HEADERS) {
      const value = upstream.headers.get(header)
      if (value) out.set(header, value)
    }
    if (!upstream.body) return new Response(null, { status: upstream.status, headers: out })

    const reader = upstream.body.getReader()
    let pending = 0
    let lastFlush = Date.now()
    let canceled = false
    const release = (): void => {
      try {
        reader.releaseLock()
      } catch {
        /* already released */
      }
    }
    const flush = (force: boolean): void => {
      if (!pending) return
      if (!force && pending < FLUSH_BYTES && Date.now() - lastFlush < FLUSH_MS) return
      const bytes = pending
      pending = 0
      lastFlush = Date.now()
      manager.recordInlineUsage({ id, name, kind, host, category, down: bytes })
    }

    const stream = new ReadableStream<Uint8Array>({
      async pull(streamController): Promise<void> {
        if (canceled) return
        armIdle()
        try {
          const { done, value } = await reader.read()
          clearIdle()
          if (canceled) return
          if (done) {
            flush(true)
            release()
            streamController.close()
            return
          }
          pending += value.byteLength
          flush(false)
          streamController.enqueue(value)
        } catch (error) {
          clearIdle()
          flush(true)
          if (!canceled) {
            release()
            streamController.error(error)
          }
        }
      },
      cancel(reason): Promise<void> {
        canceled = true
        clearIdle()
        flush(true)
        controller.abort()
        return reader
          .cancel(reason)
          .catch(() => undefined)
          .finally(release)
      }
    })

    return new Response(stream, { status: upstream.status, headers: out })
  })
}
