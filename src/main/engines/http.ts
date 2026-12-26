import { promises as fs, existsSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { DownloadTask, Settings, SegmentState } from '@shared/types'
import { currentProxy, fetchFromAdapter, proxiedFetch } from '../proxy'
import { selectedNetworkAdapters } from '../network'
import { markSparse } from '../sparseFile'
import { syncHandle, writeAll } from './httpErrors'
import { writeFileAtomic } from './httpValidation'
import {
  GlobalThrottle,
  ensureDir,
  extFromMime,
  fileSize,
  guessNameFromUrl,
  moveSafe,
  parseContentDisposition,
  releaseReservedPath,
  safeJsonParse,
  sanitizeFileName,
  sleep,
  uniquePath
} from '../util'

export interface EngineHost {
  settings(): Settings
  patch(task: DownloadTask, patch: Partial<DownloadTask>): void
  toast(level: 'info' | 'success' | 'error', message: string): void
  throttle: GlobalThrottle
}

export interface TaskHandle {
  task: DownloadTask
  signal: AbortSignal
  patch: (patch: Partial<DownloadTask>) => void
  toast: (level: 'info' | 'success' | 'error', message: string) => void
}

export interface ProbeOutput {
  url: string
  finalUrl: string
  fileName: string
  size: number
  resumable: boolean
  contentType?: string
  etag?: string
  lastModified?: string
  headers: Record<string, string>
}

interface HttpMeta {
  version: 1
  finalUrl: string
  size: number
  etag?: string
  lastModified?: string
  resumable: boolean
  segments: SegmentState[]
  downloaded: number
  savedAt: number
}

const META_SUFFIX = '.pulse-meta'
const PART_SUFFIX = '.pulse-part'
const MAX_RETRIES = 5
const EXPIRED_STATUSES = [401, 403, 404, 410]
const LINK_EXPIRED_PREFIX = 'LINK_EXPIRED:'

function parseTotalFromHeaders(res: { headers: Headers }): number {
  const cr = res.headers.get('content-range')
  if (cr) {
    const total = cr.split('/')[1]
    if (total && total !== '*') {
      const n = Number(total)
      if (Number.isFinite(n) && n > 0) return n
    }
  }
  const len = Number(res.headers.get('content-length') || 0)
  return Number.isFinite(len) && len > 0 ? len : 0
}

export class HttpEngine {
  private host: EngineHost

  constructor(host: EngineHost) {
    this.host = host
  }

  private baseHeaders(task: DownloadTask): Record<string, string> {
    const settings = this.host.settings()
    const headers: Record<string, string> = {
      'User-Agent': settings.userAgent,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept-Encoding': 'identity'
    }
    try {
      const origin = new URL(task.url).origin
      if (origin && origin !== 'null') headers.Referer = `${origin}/`
    } catch {
      /* ignore */
    }
    return { ...headers, ...(task.headers || {}) }
  }

  async probe(
    url: string,
    headers: Record<string, string> = {},
    userAgent?: string,
    opts?: { signal?: AbortSignal }
  ): Promise<ProbeOutput> {
    const settings = this.host.settings()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 30_000)
    const onExternalAbort = (): void => controller.abort(opts?.signal?.reason)
    if (opts?.signal) {
      if (opts.signal.aborted) onExternalAbort()
      else opts.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
    try {
      const res = await proxiedFetch(url, {
        headers: {
          'User-Agent': userAgent || settings.userAgent,
          Accept: '*/*',
          'Accept-Encoding': 'identity',
          Range: 'bytes=0-0',
          ...headers
        },
        signal: controller.signal,
        redirect: 'follow'
      })
      if (!res.ok && res.status !== 416) {
        await res.body?.cancel().catch(() => undefined)
        throw new Error(`HTTP ${res.status} ${res.statusText}`)
      }
      const size = parseTotalFromHeaders(res)
      const resumable = res.status === 206 || /bytes/i.test(res.headers.get('accept-ranges') || '')
      const contentType = res.headers.get('content-type') || undefined
      let fileName =
        parseContentDisposition(res.headers.get('content-disposition')) ||
        guessNameFromUrl(res.url || url)
      if (!/\.[a-z0-9]{2,6}$/i.test(fileName)) {
        const ext = extFromMime(contentType)
        if (ext) fileName += ext
      }
      fileName = sanitizeFileName(fileName)
      const outHeaders: Record<string, string> = {}
      res.headers.forEach((value, key) => {
        if (['content-length', 'content-type', 'content-disposition'].includes(key)) {
          outHeaders[key] = value
        }
      })
      try {
        await res.body?.cancel()
      } catch {
        /* ignore */
      }
      return {
        url,
        finalUrl: res.url || url,
        fileName,
        size,
        resumable,
        contentType,
        etag: res.headers.get('etag') || undefined,
        lastModified: res.headers.get('last-modified') || undefined,
        headers: outHeaders
      }
    } finally {
      clearTimeout(timeout)
      if (opts?.signal) opts.signal.removeEventListener('abort', onExternalAbort)
    }
  }

  /**
   * Point an existing partial download at a fresh URL. The sidecar metadata is
   * rewritten so the next resume continues from the saved byte offsets. When
   * the new link serves a different file size the partial data is discarded and
   * `restarted` is returned so the UI can tell the user.
   */
  async resumeWithUrl(
    task: DownloadTask,
    url: string
  ): Promise<{ ok: boolean; restarted?: boolean; error?: string; size?: number }> {
    let probe: ProbeOutput
    try {
      const probeHeaders = this.baseHeaders({ ...task, url })
      probe = await this.probe(url, probeHeaders, this.host.settings().userAgent)
    } catch (err) {
      return { ok: false, error: `Could not reach the new link: ${(err as Error).message}` }
    }

    let restarted = false
    let kept = false
    const finalPath = task.filePath
    if (finalPath) {
      const metaPath = `${finalPath}${META_SUFFIX}`
      const partPath = `${finalPath}${PART_SUFFIX}`
      if (existsSync(metaPath) && existsSync(partPath)) {
        const raw = await fs.readFile(metaPath, 'utf8').catch(() => '')
        const meta = safeJsonParse<HttpMeta | null>(raw, null)
        if (meta && meta.version === 1) {
          const sizeChanged = meta.size > 0 && probe.size > 0 && meta.size !== probe.size
          // A signed link that no longer honours Range requests cannot be
          // resumed, so keeping the partial data would only stall the task.
          const rangesLost = task.downloaded > 0 && probe.size > 0 && !probe.resumable
          if (sizeChanged || rangesLost) {
            await fs.unlink(partPath).catch(() => undefined)
            await fs.unlink(metaPath).catch(() => undefined)
            restarted = task.downloaded > 0
          } else {
            meta.finalUrl = probe.finalUrl
            meta.etag = probe.etag
            meta.lastModified = probe.lastModified
            meta.resumable = probe.resumable
            if (!probe.resumable && task.downloaded === 0) {
              meta.segments = []
              meta.downloaded = 0
            }
            meta.savedAt = Date.now()
            await fs.writeFile(metaPath, JSON.stringify(meta), 'utf8').catch(() => undefined)
            kept = true
          }
        }
      }
    }
    if (!kept && !restarted) restarted = task.downloaded > 0
    return { ok: true, restarted, size: probe.size }
  }

  async start(handle: TaskHandle, resume: boolean, restartCount = 0): Promise<void> {
    const task = handle.task
    const settings = this.host.settings()
    await ensureDir(task.dir)

    if (!task.fileName) task.fileName = guessNameFromUrl(task.url)
    let fileName = sanitizeFileName(task.fileName)

    let finalPath = task.filePath || join(task.dir, fileName)
    let metaPath = `${finalPath}${META_SUFFIX}`
    let partPath = `${finalPath}${PART_SUFFIX}`

    // Keep the sidecar paths in sync whenever the final name is adjusted.
    const setFinalPath = (next: string): void => {
      finalPath = next
      metaPath = `${next}${META_SUFFIX}`
      partPath = `${next}${PART_SUFFIX}`
    }

    // Only a task that already owns a target path can carry partial data.
    // A task that was deferred before it ever started must start from scratch
    // so it can never adopt an unrelated file that happens to share its name.
    const canResume = resume && !!task.filePath

    if (canResume && existsSync(finalPath) && !existsSync(partPath)) {
      // Nothing left to do. The file is already complete on disk.
      const size = await fileSize(finalPath)
      handle.patch({
        status: 'completed',
        downloaded: size,
        size: size || task.size,
        connections: 0,
        speed: 0,
        eta: 0,
        completedAt: Date.now(),
        filePath: finalPath,
        fileName
      })
      return
    }

    let meta: HttpMeta | null = null
    if (canResume && existsSync(metaPath) && existsSync(partPath)) {
      const raw = await fs.readFile(metaPath, 'utf8').catch(() => '')
      const parsed = safeJsonParse<HttpMeta | null>(raw, null)
      if (parsed && parsed.version === 1 && parsed.size > 0 && parsed.segments?.length) {
        meta = parsed
      }
    }

    if (!meta) {
      if (!task.filePath) {
        const target = await uniquePath(task.dir, fileName)
        setFinalPath(target)
        fileName = target.split(/[\\/]/).pop() as string
      }
      handle.patch({ status: 'connecting', filePath: finalPath, fileName, error: undefined })
      let probe: ProbeOutput
      try {
        probe = await this.probe(task.url, task.headers, settings.userAgent)
      } catch (err) {
        releaseReservedPath(finalPath)
        const message = (err as Error).message
        handle.patch({
          status: 'error',
          error: `Could not reach the server: ${message}`,
          linkExpired: /HTTP (401|403|404|410)\b/.test(message) || task.linkExpired,
          connections: 0,
          speed: 0,
          eta: 0
        })
        return
      }
      if (handle.signal.aborted) {
        releaseReservedPath(finalPath)
        return
      }
      if (!canResume && (!task.fileName || task.fileName === guessNameFromUrl(task.url))) {
        const nice = sanitizeFileName(probe.fileName)
        if (nice && nice !== fileName) {
          const prevPath = finalPath
          const target = await uniquePath(task.dir, nice)
          releaseReservedPath(prevPath)
          setFinalPath(target)
          fileName = target.split(/[\\/]/).pop() as string
        }
      }
      meta = {
        version: 1,
        finalUrl: probe.finalUrl,
        size: probe.size,
        etag: probe.etag,
        lastModified: probe.lastModified,
        resumable: probe.resumable,
        segments: [],
        downloaded: 0,
        savedAt: Date.now()
      }
      handle.patch({
        size: probe.size,
        resumable: probe.resumable,
        filePath: finalPath,
        fileName
      })
    }

    if (meta.size <= 0) {
      await this.streamUnknownSize(handle, finalPath, meta.finalUrl, canResume)
      return
    }

    const adapters = this.networkAddresses(settings, meta.resumable)
    const requestedConnections = meta.resumable
      ? Math.max(1, task.maxConnections || settings.connections)
      : 1
    // Multi-network needs at least one stream on each adapter, even when the
    // user asked for a single connection.
    const connectionCount = meta.resumable
      ? Math.min(32, Math.max(requestedConnections, adapters.length))
      : 1
    const segments: SegmentState[] = !meta.resumable
      ? this.buildSegments(meta.size, 1)
      : meta.segments.length
        ? meta.segments
        : this.buildSegments(meta.size, connectionCount)

    const partExists = existsSync(partPath)
    let handleFs: FileHandle
    try {
      handleFs = partExists ? await fs.open(partPath, 'r+') : await fs.open(partPath, 'w+')
      if (!partExists) await markSparse(partPath)
      if (!partExists && meta.size > 0) await handleFs.truncate(meta.size)
      const stat = await handleFs.stat()
      if (meta.size > 0 && stat.size < meta.size) await handleFs.truncate(meta.size)
    } catch (err) {
      releaseReservedPath(finalPath)
      handle.patch({
        status: 'error',
        error: `Cannot write file: ${(err as Error).message}`,
        connections: 0,
        speed: 0,
        eta: 0
      })
      return
    }

    const state: HttpMeta = {
      ...meta,
      segments,
      downloaded: segments.reduce((acc, s) => acc + Math.max(0, s.position - s.start), 0),
      savedAt: Date.now()
    }

    let lastEmit = 0
    let lastSave = 0

    const activeConns = segments.filter((s) => s.position < s.end).length || 1
    handle.patch({
      status: 'downloading',
      filePath: finalPath,
      fileName,
      size: state.size,
      downloaded: state.downloaded,
      connections: activeConns,
      resumable: state.resumable,
      networkCount: adapters.length > 1 ? adapters.length : undefined,
      segments: state.segments.map((s) => ({ ...s })),
      error: undefined,
      linkExpired: false
    })

    const recompute = (): void => {
      state.downloaded = state.segments.reduce(
        (acc, s) => acc + Math.max(0, s.position - s.start),
        0
      )
    }

    let persistChain: Promise<void> = Promise.resolve()
    const persist = (): Promise<void> => {
      persistChain = persistChain
        .then(async () => {
          recompute()
          state.savedAt = Date.now()
          const snapshot = JSON.stringify(state)
          try {
            if (!handleClosed) await syncHandle(handleFs)
            await writeFileAtomic(metaPath, snapshot)
          } catch {
            /* keep previous meta file intact if sync/atomic rename fails */
          }
        })
        .catch(() => undefined)
      return persistChain
    }

    const tick = (): void => {
      const now = Date.now()
      if (now - lastEmit >= 160) {
        lastEmit = now
        recompute()
        handle.patch({
          downloaded: state.downloaded,
          size: state.size,
          segments: state.segments.map((s) => ({ ...s }))
        })
      }
      if (now - lastSave > 2500) {
        lastSave = now
        void persist()
      }
    }

    const downloadSegment = async (
      seg: SegmentState,
      index: number,
      signal: AbortSignal
    ): Promise<void> => {
      let attempt = 0
      while (seg.position < seg.end) {
        if (signal.aborted) return
        const controller = new AbortController()
        const relay = (): void => controller.abort()
        signal.addEventListener('abort', relay, { once: true })
        let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
        try {
          const ranged = state.resumable || seg.position > 0 || state.segments.length > 1
          const headers = { ...this.baseHeaders(task) }
          if (ranged) headers.Range = `bytes=${seg.position}-${seg.end - 1}`

          const init: RequestInit = {
            headers,
            signal: controller.signal,
            redirect: 'follow'
          }
          // Retries rotate through the adapters, so one unreachable interface
          // cannot stall a segment forever.
          const adapter = adapters.length
            ? adapters[(index + attempt) % adapters.length]
            : ''
          const res = adapter
            ? await fetchFromAdapter(state.finalUrl, init, adapter)
            : await proxiedFetch(state.finalUrl, init)
          if (res.status === 416) {
            await res.body?.cancel().catch(() => undefined)
            throw new Error('RANGE_CHANGED')
          }
          if (!res.ok) {
            await res.body?.cancel().catch(() => undefined)
            if (EXPIRED_STATUSES.includes(res.status)) {
              throw new Error(`${LINK_EXPIRED_PREFIX}${res.status}`)
            }
            throw new Error(`HTTP ${res.status} ${res.statusText}`)
          }
          if (res.status === 200 && !state.resumable && seg.position > seg.start) {
            // Non-resumable server restarted from byte 0; rewind so we never splice bytes mid-file.
            seg.position = seg.start
          } else if (res.status === 200 && seg.position > 0) {
            await res.body?.cancel().catch(() => undefined)
            throw new Error('RANGE_UNSUPPORTED')
          }
          if (!res.body) throw new Error('Empty response body')
          if (signal.aborted) {
            await res.body.cancel().catch(() => undefined)
            return
          }

          reader = res.body.getReader()
          while (true) {
            if (signal.aborted) return
            const { done, value } = await reader.read()
            if (done) break
            if (!value || !value.byteLength) continue
            const remain = seg.end - seg.position
            if (remain <= 0) break
            const len = Math.min(value.byteLength, remain)
            const buf = Buffer.from(value.buffer, value.byteOffset, len)
            await writeAll(handleFs, buf, seg.position)
            seg.position += len
            await this.host.throttle.consume(len, signal)
            tick()
            if (len < value.byteLength) break
          }
          attempt = 0
        } catch (err) {
          if (signal.aborted) return
          const message = (err as Error).message || 'network error'
          if (
            message === 'RANGE_CHANGED' ||
            message === 'RANGE_UNSUPPORTED' ||
            message.startsWith(LINK_EXPIRED_PREFIX)
          ) {
            throw err
          }
          attempt++
          if (attempt > MAX_RETRIES) {
            throw new Error(`Connection ${index + 1} failed: ${message}`)
          }
          try {
            await sleep(Math.min(5000, 350 * Math.pow(2, attempt)), signal)
          } catch {
            return
          }
        } finally {
          signal.removeEventListener('abort', relay)
          const current = reader
          reader = null
          if (current) {
            await current.cancel().catch(() => undefined)
            try {
              current.releaseLock()
            } catch {
              /* ignore */
            }
          }
        }
      }
    }

    const runSignal = new AbortController()
    const relayOuter = (): void => runSignal.abort()
    handle.signal.addEventListener('abort', relayOuter, { once: true })
    if (handle.signal.aborted) runSignal.abort()
    let failure: Error | null = null
    const runSegment = async (seg: SegmentState, index: number): Promise<void> => {
      try {
        await downloadSegment(seg, index, runSignal.signal)
      } catch (err) {
        if (!failure) failure = err as Error
        runSignal.abort()
      }
    }

    let handleClosed = false
    const closeHandle = async (): Promise<void> => {
      if (handleClosed) return
      handleClosed = true
      await handleFs.close().catch(() => undefined)
    }

    try {
      await Promise.all(segments.map((seg, i) => runSegment(seg, i)))
      if (handle.signal.aborted) throw new DOMException('Aborted', 'AbortError')
      if (failure) throw failure
      await syncHandle(handleFs)
      await persist()
      await closeHandle()

      const finalSize = await fileSize(partPath)
      if (state.size > 0 && finalSize !== state.size) {
        throw new Error(`Incomplete file (${finalSize} of ${state.size} bytes)`)
      }
      await moveSafe(partPath, finalPath)
      await fs.unlink(metaPath).catch(() => undefined)
      releaseReservedPath(finalPath)
      handle.patch({
        status: 'completed',
        downloaded: state.size || finalSize,
        size: state.size || finalSize,
        completedAt: Date.now(),
        filePath: finalPath,
        fileName: finalPath.split(/[\\/]/).pop() as string,
        connections: 0,
        speed: 0,
        eta: 0
      })
    } catch (err) {
      await persist()
      await closeHandle()
      if (handle.signal.aborted || (err as Error).name === 'AbortError') {
        releaseReservedPath(finalPath)
        handle.patch({ status: 'paused', speed: 0, eta: 0, connections: 0 })
        return
      }
      const message = (err as Error).message || 'Download failed'
      if (message.startsWith(LINK_EXPIRED_PREFIX)) {
        releaseReservedPath(finalPath)
        const status = message.slice(LINK_EXPIRED_PREFIX.length)
        handle.patch({
          status: 'error',
          error: `HTTP ${status}: the download link may have expired.`,
          linkExpired: true,
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
      if (message === 'RANGE_UNSUPPORTED' || message === 'RANGE_CHANGED') {
        await fs.unlink(partPath).catch(() => undefined)
        await fs.unlink(metaPath).catch(() => undefined)
        if (restartCount >= 2) {
          releaseReservedPath(finalPath)
          handle.patch({
            status: 'error',
            error:
              message === 'RANGE_UNSUPPORTED'
                ? 'The server does not support resuming this download.'
                : 'The file kept changing on the server while downloading.',
            speed: 0,
            eta: 0,
            connections: 0
          })
          return
        }
        if (message === 'RANGE_CHANGED') {
          handle.toast('info', 'The file changed on the server. Restarting the download.')
        }
        releaseReservedPath(finalPath)
        await this.start(
          { ...handle, task: { ...task, filePath: undefined } },
          false,
          restartCount + 1
        )
        return
      }
      releaseReservedPath(finalPath)
      handle.patch({
        status: 'error',
        error: message,
        speed: 0,
        eta: 0,
        connections: 0
      })
    } finally {
      handle.signal.removeEventListener('abort', relayOuter)
    }
  }

  /** Fallback for servers that do not report a content length. */
  private async streamUnknownSize(
    handle: TaskHandle,
    finalPath: string,
    finalUrl: string,
    resume: boolean
  ): Promise<void> {
    const task = handle.task
    const partPath = `${finalPath}${PART_SUFFIX}`
    const metaPath = `${finalPath}${META_SUFFIX}`
    const controller = new AbortController()
    const relay = (): void => controller.abort()
    handle.signal.addEventListener('abort', relay, { once: true })
    if (handle.signal.aborted) controller.abort()
    let fsHandle: FileHandle | null = null
    let downloaded = 0
    let lastEmit = 0
    try {
      let startAt = resume ? await fileSize(partPath) : 0
      let response: Response | null = null
      for (let attempt = 0; attempt < 2; attempt++) {
        const headers = { ...this.baseHeaders(task) }
        if (startAt > 0) headers.Range = `bytes=${startAt}-`
        const res = await proxiedFetch(finalUrl, {
          headers,
          signal: controller.signal,
          redirect: 'follow'
        })
        if (res.status === 416 && startAt > 0) {
          const total = parseTotalFromHeaders(res)
          await res.body?.cancel().catch(() => undefined)
          if (total === startAt) {
            downloaded = startAt
            fsHandle = await fs.open(partPath, 'r+')
            await fsHandle.close()
            fsHandle = null
            await moveSafe(partPath, finalPath)
            await fs.unlink(metaPath).catch(() => undefined)
            releaseReservedPath(finalPath)
            handle.patch({
              status: 'completed',
              downloaded,
              size: downloaded,
              completedAt: Date.now(),
              connections: 0,
              speed: 0,
              eta: 0,
              filePath: finalPath,
              fileName: finalPath.split(/[\\/]/).pop() as string,
              resumable: false
            })
            return
          }
          startAt = 0
          continue
        }
        if (res.status === 206) {
          response = res
          break
        }
        if (res.status === 200) {
          startAt = 0
          downloaded = 0
          response = res
          break
        }
        await res.body?.cancel().catch(() => undefined)
        throw new Error(`HTTP ${res.status} ${res.statusText}`)
      }
      const res = response
      if (!res) throw new Error('Could not start the download')
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined)
        throw new Error(`HTTP ${res.status} ${res.statusText}`)
      }
      if (!res.body) throw new Error('Empty response body')

      downloaded = startAt
      fsHandle = startAt > 0 ? await fs.open(partPath, 'r+') : await fs.open(partPath, 'w+')
      if (startAt === 0) await fsHandle.truncate(0)
      if (startAt > 0) {
        const stat = await fsHandle.stat()
        if (stat.size < startAt) {
          startAt = 0
          downloaded = 0
          await fsHandle.truncate(0)
        } else if (stat.size > startAt) {
          await fsHandle.truncate(startAt)
        }
      }
      handle.patch({
        status: 'downloading',
        connections: 1,
        downloaded,
        filePath: finalPath,
        linkExpired: false,
        error: undefined,
        resumable: false
      })
      const currentHandle = fsHandle
      const reader = res.body.getReader()
      try {
        while (true) {
          if (controller.signal.aborted) break
          const { done, value } = await reader.read()
          if (done) break
          if (!value?.byteLength) continue
          const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
          await writeAll(currentHandle, buf, downloaded)
          downloaded += buf.length
          await this.host.throttle.consume(buf.length, controller.signal)
          const now = Date.now()
          if (now - lastEmit > 160) {
            lastEmit = now
            handle.patch({ downloaded, size: 0 })
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined)
        try {
          reader.releaseLock()
        } catch {
          /* ignore */
        }
      }
      await syncHandle(currentHandle)
      await currentHandle.close()
      fsHandle = null
      if (handle.signal.aborted || controller.signal.aborted) {
        releaseReservedPath(finalPath)
        handle.patch({ status: 'paused', downloaded, speed: 0, eta: 0, connections: 0 })
        return
      }
      await moveSafe(partPath, finalPath)
      await fs.unlink(metaPath).catch(() => undefined)
      releaseReservedPath(finalPath)
      handle.patch({
        status: 'completed',
        downloaded,
        size: downloaded,
        completedAt: Date.now(),
        connections: 0,
        speed: 0,
        eta: 0,
        filePath: finalPath,
        fileName: finalPath.split(/[\\/]/).pop() as string,
        resumable: false
      })
    } catch (err) {
      if (fsHandle) {
        await fsHandle.close().catch(() => undefined)
        fsHandle = null
      }
      releaseReservedPath(finalPath)
      if (handle.signal.aborted || controller.signal.aborted || (err as Error).name === 'AbortError') {
        handle.patch({ status: 'paused', downloaded, speed: 0, eta: 0, connections: 0 })
        return
      }
      const message = (err as Error).message || 'Download failed'
      handle.patch({
        status: 'error',
        error: message,
        linkExpired: /HTTP (401|403|404|410)\b/.test(message) || task.linkExpired,
        downloaded,
        speed: 0,
        eta: 0,
        connections: 0
      })
    } finally {
      handle.signal.removeEventListener('abort', relay)
    }
  }

  private networkAddresses(settings: Settings, resumable: boolean): string[] {
    if (!resumable || currentProxy()) return []
    return selectedNetworkAdapters(settings)
  }

  private buildSegments(size: number, connections: number): SegmentState[] {
    if (size <= 0) {
      return [{ start: 0, end: Number.MAX_SAFE_INTEGER, position: 0 }]
    }
    const maxUseful = Math.ceil(size / (1024 * 1024))
    const count = Math.max(1, Math.min(connections, maxUseful))
    const chunk = Math.floor(size / count)
    const segments: SegmentState[] = []
    for (let i = 0; i < count; i++) {
      const start = i * chunk
      const end = i === count - 1 ? size : start + chunk
      segments.push({ start, end, position: start })
    }
    return segments
  }
}
