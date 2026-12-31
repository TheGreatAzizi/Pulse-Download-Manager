import { createHash } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { DownloadTask, Settings } from '../../shared/types.js'
import type { LmsFetch } from './types.js'
import {
  HlsUnsupportedError,
  hlsVariantCandidates,
  parseHlsPlaylist,
  selectHlsVariant,
  type HlsMediaPlaylist,
  type HlsPlaylist
} from './hls.js'
import {
  HLS_MAP_FILE,
  HLS_STATE_FILE,
  estimateHlsTotal,
  hlsSegmentFileName,
  moveFileSafe,
  releaseLmsOutput,
  reserveLmsOutput,
  uniqueTsPath,
  type LmsOutputPaths
} from './engineHelpers.js'

export interface LmsResolvedStream {
  url: string
  headers: Record<string, string>
  manifest: 'hls' | 'mp4'
  /** When set, the Cookie header is sent only to these origins. */
  cookieOrigins?: string[]
}

export interface LmsResolver {
  resolve(task: DownloadTask, signal: AbortSignal): Promise<LmsResolvedStream>
}

function cookieFilteredHeaders(
  url: string,
  headers: Record<string, string>,
  cookieOrigins?: string[]
): Record<string, string> {
  if (!cookieOrigins) return headers
  let origin = ''
  try {
    origin = new URL(url).origin.toLowerCase()
  } catch {
    return headers
  }
  const allowed = new Set(cookieOrigins.map((value) => value.toLowerCase()))
  if (allowed.has(origin)) return headers
  const filtered: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'cookie') continue
    filtered[name] = value
  }
  return filtered
}

export interface LmsEngineOptions {
  fetch?: LmsFetch
  resolveFfmpeg?: () => string | null
  retryDelaysMs?: number[]
  segmentMinBytes?: number
}

export interface LmsEngineHost {
  settings(): Settings
  patch(task: DownloadTask, patch: Partial<DownloadTask>): void
  toast(level: 'info' | 'success' | 'error', message: string): void
  throttle: {
    consume(bytes: number, signal?: AbortSignal): Promise<void>
  }
}

export interface LmsTaskHandle {
  task: DownloadTask
  signal: AbortSignal
  patch: (patch: Partial<DownloadTask>) => void
  toast: (level: 'info' | 'success' | 'error', message: string) => void
}

const DEFAULT_RETRY_DELAYS_MS = [3000, 6000, 9000, 12000]
const DEFAULT_SEGMENT_MIN_BYTES = 188
const CAPTURE_EXPIRED_MESSAGE =
  'The captured stream link is no longer valid. Play the page in the browser and capture the stream again.'

class CaptureExpiredError extends Error {
  constructor() {
    super(CAPTURE_EXPIRED_MESSAGE)
    this.name = 'CaptureExpiredError'
  }
}

interface HlsState {
  version: 1
  playlistUrl: string
  quality: string
  segmentCount: number
  playlistHash: string
  hash?: string
  hasMap: boolean
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

function isAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError'
}

function isCaptureTask(task: DownloadTask): boolean {
  return task.lms?.profileId === 'capture' || task.lms?.captured === true
}

function isExpiredStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 410
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error || 'Download failed')
}

async function cancelResponse(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    /* body already closed */
  }
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function writeAll(handle: FileHandle, buffer: Buffer): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(
      buffer,
      offset,
      buffer.length - offset,
      null
    )
    if (!bytesWritten) throw new Error('Could not write download data to disk.')
    offset += bytesWritten
  }
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(dirname(filePath), { recursive: true })
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(temp, JSON.stringify(value), 'utf8')
  try {
    await fs.rename(temp, filePath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (process.platform === 'win32' && (code === 'EEXIST' || code === 'EPERM')) {
      await fs.rm(filePath, { force: true })
      await fs.rename(temp, filePath)
      return
    }
    await fs.rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

async function readHlsState(filePath: string): Promise<HlsState | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<HlsState>
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.playlistUrl !== 'string' ||
      typeof parsed.quality !== 'string' ||
      typeof parsed.segmentCount !== 'number' ||
      !Number.isInteger(parsed.segmentCount) ||
      typeof parsed.hasMap !== 'boolean'
    ) {
      return null
    }
    const hash =
      typeof parsed.playlistHash === 'string'
        ? parsed.playlistHash
        : typeof parsed.hash === 'string'
          ? parsed.hash
          : ''
    if (!hash) return null
    return {
      version: 1,
      playlistUrl: parsed.playlistUrl,
      quality: parsed.quality,
      segmentCount: parsed.segmentCount,
      playlistHash: hash,
      hasMap: parsed.hasMap
    }
  } catch {
    return null
  }
}

function playlistHash(playlist: HlsMediaPlaylist): string {
  return createHash('sha256')
    .update(JSON.stringify({ map: playlist.mapUrl || '', segments: playlist.segments }))
    .digest('hex')
}

function parseTotalSize(response: Response, resumedAt: number): number {
  const contentRange = response.headers.get('content-range')
  if (contentRange) {
    const total = contentRange.split('/')[1]
    if (total && total !== '*') {
      const parsed = Number(total)
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
  }
  const length = Number(response.headers.get('content-length') || 0)
  if (!Number.isFinite(length) || length <= 0) return 0
  return response.status === 206 ? resumedAt + length : length
}

function parseRangeStart(response: Response): number | null {
  const contentRange = response.headers.get('content-range') || ''
  const match = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(contentRange)
  return match ? Number(match[1]) : null
}

function quoteCommandArg(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

function runFfmpeg(command: string, args: string[], signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError())
      return
    }
    let child: ChildProcess
    try {
      if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
        const comspec = process.env.ComSpec || 'cmd.exe'
        const line = `"${command}" ${args.map(quoteCommandArg).join(' ')}`
        child = spawn(comspec, ['/d', '/s', '/c', `"${line}"`], {
          windowsHide: true,
          stdio: 'ignore',
          windowsVerbatimArguments: true
        })
      } else {
        child = spawn(command, args, { windowsHide: true, stdio: 'ignore' })
      }
    } catch {
      resolve(false)
      return
    }
    let settled = false
    function finish(error: Error | null, code?: number | null): void {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(code === 0)
    }
    function onAbort(): void {
      try {
        child.kill()
      } catch {
        /* already exited */
      }
      finish(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.once('error', () => finish(null, 1))
    child.once('close', (code) => {
      if (signal.aborted) finish(abortError())
      else finish(null, code)
    })
  })
}

async function concatFiles(
  files: string[],
  destination: string,
  signal: AbortSignal
): Promise<void> {
  await fs.rm(destination, { force: true })
  const output = await fs.open(destination, 'w')
  try {
    const buffer = Buffer.allocUnsafe(256 * 1024)
    for (const file of files) {
      if (signal.aborted) throw abortError()
      const input = await fs.open(file, 'r')
      try {
        while (true) {
          if (signal.aborted) throw abortError()
          const { bytesRead } = await input.read(buffer, 0, buffer.length, null)
          if (!bytesRead) break
          await writeAll(output, buffer.subarray(0, bytesRead))
        }
      } finally {
        await input.close().catch(() => undefined)
      }
    }
  } finally {
    await output.close().catch(() => undefined)
  }
}

async function statSize(filePath: string): Promise<number> {
  const stat = await fs.stat(filePath).catch(() => null)
  return stat && stat.isFile() ? stat.size : 0
}

export class LmsEngine {
  private readonly host: LmsEngineHost
  private readonly resolver: LmsResolver
  private readonly fetchImpl: LmsFetch
  private readonly resolveFfmpeg: () => string | null
  private readonly retryDelaysMs: number[]
  private readonly segmentMinBytes: number

  constructor(host: LmsEngineHost, resolver: LmsResolver, options: LmsEngineOptions = {}) {
    this.host = host
    this.resolver = resolver
    this.fetchImpl = options.fetch || ((url, init) => fetch(url, init))
    this.resolveFfmpeg = options.resolveFfmpeg || (() => null)
    this.retryDelaysMs = options.retryDelaysMs || DEFAULT_RETRY_DELAYS_MS
    this.segmentMinBytes =
      typeof options.segmentMinBytes === 'number' && options.segmentMinBytes > 0
        ? options.segmentMinBytes
        : DEFAULT_SEGMENT_MIN_BYTES
  }

  async start(handle: LmsTaskHandle, resume: boolean): Promise<void> {
    const task = handle.task
    try {
      if (handle.signal.aborted) throw abortError()
      const stream = await this.resolver.resolve(task, handle.signal)
      if (handle.signal.aborted) throw abortError()
      const headers = this.mediaHeaders(stream.headers)
      if (stream.manifest === 'hls') {
        await this.startHls(handle, stream, headers, resume)
      } else {
        await this.startMp4(handle, stream, headers, resume)
      }
    } catch (error) {
      if (handle.signal.aborted || isAbortError(error)) {
        handle.patch({ status: 'paused', speed: 0, eta: 0, connections: 0 })
        return
      }
      const captureExpired = error instanceof CaptureExpiredError
      handle.patch({
        status: 'error',
        error: captureExpired ? CAPTURE_EXPIRED_MESSAGE : errorMessage(error),
        ...(captureExpired ? { linkExpired: true } : {}),
        speed: 0,
        eta: 0,
        connections: 0
      })
    }
  }

  private mediaHeaders(extra: Record<string, string>): Record<string, string> {
    const settings = this.host.settings()
    return {
      'User-Agent': settings.userAgent,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      ...(extra || {})
    }
  }

  private async startMp4(
    handle: LmsTaskHandle,
    stream: LmsResolvedStream,
    headers: Record<string, string>,
    resume: boolean
  ): Promise<void> {
    const task = handle.task
    const capture = isCaptureTask(task)
    const baseHeaders = cookieFilteredHeaders(stream.url, headers, stream.cookieOrigins)
    const paths = await reserveLmsOutput(task.dir, task.fileName, task.filePath)
    const finalPath = paths.mp4Path
    try {
      if (resume && existsSync(finalPath) && !existsSync(paths.partPath)) {
        const size = await statSize(finalPath)
        handle.patch({
          status: 'completed',
          downloaded: size,
          size,
          filePath: finalPath,
          fileName: basename(finalPath),
          completedAt: Date.now(),
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
      if (!resume) await fs.rm(paths.partPath, { force: true })
      let startAt = resume ? await statSize(paths.partPath) : 0
      await fs.mkdir(task.dir, { recursive: true })
      handle.patch({
        status: 'downloading',
        error: undefined,
        linkExpired: undefined,
        filePath: finalPath,
        fileName: basename(finalPath),
        resumable: true,
        connections: 1,
        downloaded: startAt,
        speed: 0,
        eta: 0
      })

      let response: Response | null = null
      for (let attempt = 0; attempt < 3 && !response; attempt++) {
        if (handle.signal.aborted) throw abortError()
        const requestHeaders: Record<string, string> = { ...baseHeaders }
        if (startAt > 0) requestHeaders.Range = `bytes=${startAt}-`
        let candidate: Response
        try {
          candidate = await this.fetchImpl(stream.url, {
            method: 'GET',
            headers: requestHeaders,
            signal: handle.signal,
            redirect: 'follow'
          })
        } catch (error) {
          if (handle.signal.aborted || isAbortError(error)) throw abortError()
          throw new Error('Could not reach the stream server.')
        }
        if (capture && isExpiredStatus(candidate.status)) {
          await cancelResponse(candidate)
          throw new CaptureExpiredError()
        }
        if (candidate.status === 416 && startAt > 0) {
          const total = parseTotalSize(candidate, startAt)
          await cancelResponse(candidate)
          if (total === startAt) {
            await fs.rm(finalPath, { force: true })
            await moveFileSafe(paths.partPath, finalPath)
            await fs.rm(paths.metaPath, { force: true })
            const size = await statSize(finalPath)
            handle.patch({
              status: 'completed',
              downloaded: size,
              size,
              filePath: finalPath,
              fileName: basename(finalPath),
              completedAt: Date.now(),
              speed: 0,
              eta: 0,
              connections: 0
            })
            return
          }
          startAt = 0
          await fs.rm(paths.partPath, { force: true })
          continue
        }
        if (!candidate.ok) {
          const status = candidate.status
          await cancelResponse(candidate)
          throw new Error(`The video request failed (HTTP ${status}).`)
        }
        if (candidate.status === 206) {
          const rangeStart = parseRangeStart(candidate)
          if (rangeStart !== null && rangeStart !== startAt) {
            await cancelResponse(candidate)
            startAt = 0
            await fs.rm(paths.partPath, { force: true })
            continue
          }
        }
        if (candidate.status === 200 && startAt > 0) {
          // The server ignored Range and sent the whole file. Restart cleanly.
          startAt = 0
          await fs.rm(paths.partPath, { force: true })
        }
        response = candidate
      }
      if (!response) throw new Error('Could not download the video.')

      const totalSize = parseTotalSize(response, startAt)
      const writeMode: 'a' | 'w' = startAt > 0 ? 'a' : 'w'
      let downloaded = startAt
      const meta = {
        version: 1,
        url: stream.url,
        downloaded: startAt,
        size: totalSize,
        savedAt: Date.now()
      }
      await writeJsonAtomic(paths.metaPath, meta)
      handle.patch({
        status: 'downloading',
        filePath: finalPath,
        fileName: basename(finalPath),
        downloaded,
        size: totalSize || downloaded,
        connections: 1,
        speed: 0,
        eta: 0
      })

      let fileHandle: FileHandle | null = null
      try {
        const reader = response.body?.getReader()
        if (!reader) throw new Error('The video response was empty.')
        fileHandle = await fs.open(paths.partPath, writeMode)
        let lastProgress = 0
        while (true) {
          if (handle.signal.aborted) {
            try {
              await reader.cancel()
            } catch {
              /* stream already closed */
            }
            throw abortError()
          }
          const { done, value } = await reader.read()
          if (done) break
          if (!value || !value.byteLength) continue
          const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
          await writeAll(fileHandle, chunk)
          downloaded += chunk.byteLength
          await this.host.throttle.consume(chunk.byteLength, handle.signal)
          const now = Date.now()
          if (now - lastProgress >= 150) {
            lastProgress = now
            handle.patch({
              status: 'downloading',
              downloaded,
              size: totalSize > 0 ? totalSize : downloaded,
              connections: 1,
              speed: 0,
              eta: 0
            })
          }
        }
        await fileHandle.close()
        fileHandle = null
        if (handle.signal.aborted) throw abortError()
        if (totalSize > 0 && downloaded !== totalSize) {
          throw new Error(`Incomplete file (${downloaded} of ${totalSize} bytes)`)
        }
        await fs.rm(finalPath, { force: true })
        await moveFileSafe(paths.partPath, finalPath)
        await fs.rm(paths.metaPath, { force: true })
        handle.patch({
          status: 'completed',
          downloaded,
          size: downloaded,
          completedAt: Date.now(),
          filePath: finalPath,
          fileName: basename(finalPath),
          connections: 0,
          speed: 0,
          eta: 0,
          resumable: true
        })
      } catch (error) {
        if (fileHandle) {
          await fileHandle.close().catch(() => undefined)
          fileHandle = null
        }
        if (handle.signal.aborted || isAbortError(error)) {
          meta.downloaded = downloaded
          meta.size = totalSize
          meta.savedAt = Date.now()
          await writeJsonAtomic(paths.metaPath, meta).catch(() => undefined)
          throw abortError()
        }
        throw error
      }
    } finally {
      releaseLmsOutput(paths.basePath)
    }
  }

  private async fetchPlaylistText(
    url: string,
    headers: Record<string, string>,
    handle: LmsTaskHandle,
    cookieOrigins?: string[]
  ): Promise<{ text: string; finalUrl: string }> {
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: cookieFilteredHeaders(url, headers, cookieOrigins),
        signal: handle.signal,
        redirect: 'follow'
      })
    } catch (error) {
      if (handle.signal.aborted || isAbortError(error)) throw abortError()
      throw new Error('Could not reach the playlist server.')
    }
    if (isCaptureTask(handle.task) && isExpiredStatus(response.status)) {
      await cancelResponse(response)
      throw new CaptureExpiredError()
    }
    if (!response.ok) {
      const status = response.status
      await cancelResponse(response)
      throw new Error(`The HLS playlist request failed (HTTP ${status}).`)
    }
    let text: string
    try {
      text = await response.text()
    } catch (error) {
      if (handle.signal.aborted || isAbortError(error)) throw abortError()
      throw new Error('The HLS playlist response was interrupted.')
    }
    return { text, finalUrl: response.url || url }
  }

  private async loadMediaPlaylist(
    url: string,
    headers: Record<string, string>,
    handle: LmsTaskHandle,
    cookieOrigins: string[] | undefined,
    depth = 0
  ): Promise<{ playlist: HlsMediaPlaylist; url: string }> {
    const { text, finalUrl } = await this.fetchPlaylistText(url, headers, handle, cookieOrigins)
    const parsed: HlsPlaylist = parseHlsPlaylist(text, finalUrl)
    if (parsed.kind === 'media') return { playlist: parsed, url: finalUrl }
    if (depth >= 3) {
      throw new HlsUnsupportedError('invalid', 'The HLS master playlist is nested too deeply.')
    }
    const variant = selectHlsVariant(parsed.variants, handle.task.lms?.quality)
    const raw = variant.rawUrl || variant.url
    const candidates = hlsVariantCandidates(finalUrl, raw)
    let lastError: unknown = null
    for (const candidate of candidates) {
      try {
        return await this.loadMediaPlaylist(candidate, headers, handle, cookieOrigins, depth + 1)
      } catch (error) {
        if (error instanceof CaptureExpiredError) throw error
        if (error instanceof HlsUnsupportedError && error.code === 'encrypted') throw error
        if (handle.signal.aborted || isAbortError(error)) throw error
        lastError = error
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new HlsUnsupportedError('invalid', 'No valid HLS variant playlist was found.')
  }

  private async startHls(
    handle: LmsTaskHandle,
    stream: LmsResolvedStream,
    headers: Record<string, string>,
    resume: boolean
  ): Promise<void> {
    const task = handle.task
    const quality = task.lms?.quality || ''
    const cookieOrigins = stream.cookieOrigins
    const resolved = await this.loadMediaPlaylist(stream.url, headers, handle, cookieOrigins)
    const playlist = resolved.playlist
    const stateHash = playlistHash(playlist)
    const paths = await reserveLmsOutput(task.dir, task.fileName, task.filePath)
    try {
      const previous = resume ? await readHlsState(paths.hlsStatePath) : null
      const canResume =
        !!previous &&
        previous.playlistHash === stateHash &&
        previous.segmentCount === playlist.segments.length &&
        previous.hasMap === !!playlist.mapUrl
      if (!canResume) {
        await fs.rm(paths.hlsDir, { recursive: true, force: true })
        if (resume && previous && handle.signal.aborted === false) {
          handle.toast('info', 'The playlist changed. Restarting the HLS download.')
        }
      }
      await fs.mkdir(paths.hlsDir, { recursive: true })
      const state: HlsState = {
        version: 1,
        playlistUrl: resolved.url,
        quality,
        segmentCount: playlist.segments.length,
        playlistHash: stateHash,
        hash: stateHash,
        hasMap: !!playlist.mapUrl
      }
      await writeJsonAtomic(paths.hlsStatePath, state)

      const completedSizes: number[] = new Array(playlist.segments.length).fill(0)
      let completedCount = 0
      let completedBytes = 0
      if (canResume) {
        for (let index = 0; index < playlist.segments.length; index++) {
          const size = await statSize(join(paths.hlsDir, hlsSegmentFileName(index)))
          if (size >= this.segmentMinBytes) {
            completedSizes[index] = size
            completedCount++
            completedBytes += size
          }
        }
      }
      handle.patch({
        status: 'downloading',
        error: undefined,
        linkExpired: undefined,
        filePath: paths.mp4Path,
        fileName: basename(paths.mp4Path),
        downloaded: completedBytes,
        size: estimateHlsTotal(completedCount, playlist.segments.length, completedBytes, 0),
        resumable: true,
        connections: 1,
        speed: 0,
        eta: 0
      })

      if (playlist.mapUrl) {
        const mapPath = join(paths.hlsDir, HLS_MAP_FILE)
        const hasMap = canResume && (await statSize(mapPath)) > 0
        if (!hasMap) {
          await this.downloadSegmentBinary(
            playlist.mapUrl,
            mapPath,
            headers,
            handle,
            1,
            undefined,
            cookieOrigins
          )
        }
      }

      let lastProgressAt = 0
      for (let index = 0; index < playlist.segments.length; index++) {
        if (completedSizes[index] >= this.segmentMinBytes) continue
        const segmentPath = join(paths.hlsDir, hlsSegmentFileName(index))
        const onProgress = (currentBytes: number): void => {
          const now = Date.now()
          if (currentBytes > 0 && now - lastProgressAt < 150) return
          lastProgressAt = now
          const downloaded = completedBytes + currentBytes
          const size = estimateHlsTotal(
            completedCount,
            playlist.segments.length,
            completedBytes,
            currentBytes
          )
          handle.patch({
            status: 'downloading',
            downloaded,
            size,
            connections: 1,
            speed: 0,
            eta: 0
          })
        }
        const size = await this.downloadSegmentBinary(
          playlist.segments[index],
          segmentPath,
          headers,
          handle,
          this.segmentMinBytes,
          onProgress,
          cookieOrigins
        )
        completedSizes[index] = size
        completedCount++
        completedBytes += size
        await writeJsonAtomic(paths.hlsStatePath, state)
        handle.patch({
          status: 'downloading',
          downloaded: completedBytes,
          size: estimateHlsTotal(
            completedCount,
            playlist.segments.length,
            completedBytes,
            0
          ),
          connections: 1,
          speed: 0,
          eta: 0
        })
      }

      if (handle.signal.aborted) throw abortError()
      await this.finishHls(handle, paths, playlist)
    } catch (error) {
      if (
        handle.signal.aborted ||
        isAbortError(error) ||
        error instanceof CaptureExpiredError
      ) {
        await fs.rm(paths.tsTmpPath, { force: true }).catch(() => undefined)
        await fs.rm(paths.mp4Path, { force: true }).catch(() => undefined)
      }
      throw error
    } finally {
      releaseLmsOutput(paths.basePath)
    }
  }

  private async finishHls(
    handle: LmsTaskHandle,
    paths: LmsOutputPaths,
    playlist: HlsMediaPlaylist
  ): Promise<void> {
    const files: string[] = []
    if (playlist.mapUrl) files.push(join(paths.hlsDir, HLS_MAP_FILE))
    for (let index = 0; index < playlist.segments.length; index++) {
      files.push(join(paths.hlsDir, hlsSegmentFileName(index)))
    }
    let mp4Ready = false
    try {
      await concatFiles(files, paths.tsTmpPath, handle.signal)
      let ffmpeg: string | null = null
      try {
        const candidate = this.resolveFfmpeg()
        if (candidate && existsSync(candidate)) ffmpeg = candidate
      } catch {
        ffmpeg = null
      }
      if (ffmpeg) {
        await fs.rm(paths.mp4Path, { force: true })
        try {
          mp4Ready = await runFfmpeg(
            ffmpeg,
            ['-y', '-i', paths.tsTmpPath, '-c', 'copy', paths.mp4Path],
            handle.signal
          )
        } catch (error) {
          if (handle.signal.aborted || isAbortError(error)) {
            await fs.rm(paths.mp4Path, { force: true }).catch(() => undefined)
            throw error
          }
          mp4Ready = false
        }
        if (mp4Ready) {
          const size = await statSize(paths.mp4Path)
          if (size <= 0) mp4Ready = false
        }
      }
      if (mp4Ready) {
        await fs.rm(paths.tsTmpPath, { force: true })
        await fs.rm(paths.hlsDir, { recursive: true, force: true })
        const finalSize = await statSize(paths.mp4Path)
        handle.patch({
          status: 'completed',
          downloaded: finalSize,
          size: finalSize,
          completedAt: Date.now(),
          filePath: paths.mp4Path,
          fileName: basename(paths.mp4Path),
          connections: 0,
          speed: 0,
          eta: 0
        })
        return
      }
      await fs.rm(paths.mp4Path, { force: true })
      const tsPath = uniqueTsPath(paths)
      await moveFileSafe(paths.tsTmpPath, tsPath)
      await fs.rm(paths.hlsDir, { recursive: true, force: true })
      const finalSize = await statSize(tsPath)
      handle.patch({
        status: 'completed',
        downloaded: finalSize,
        size: finalSize,
        completedAt: Date.now(),
        filePath: tsPath,
        fileName: basename(tsPath),
        connections: 0,
        speed: 0,
        eta: 0
      })
    } catch (error) {
      await fs.rm(paths.tsTmpPath, { force: true }).catch(() => undefined)
      await fs.rm(paths.mp4Path, { force: true }).catch(() => undefined)
      throw error
    }
  }

  private async downloadSegmentBinary(
    url: string,
    destination: string,
    headers: Record<string, string>,
    handle: LmsTaskHandle,
    minBytes: number,
    onProgress?: (bytes: number) => void,
    cookieOrigins?: string[]
  ): Promise<number> {
    const capture = isCaptureTask(handle.task)
    const requestHeaders = cookieFilteredHeaders(url, headers, cookieOrigins)
    const delays = this.retryDelaysMs.slice(0, 4)
    const maxAttempts = Math.max(1, Math.min(5, delays.length + 1))
    let lastError: unknown = null
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (handle.signal.aborted) throw abortError()
      const temp = `${destination}.tmp-${process.pid}-${attempt}`
      let fileHandle: FileHandle | null = null
      try {
        let response: Response
        try {
          response = await this.fetchImpl(url, {
            method: 'GET',
            headers: requestHeaders,
            signal: handle.signal,
            redirect: 'follow'
          })
        } catch (error) {
          if (handle.signal.aborted || isAbortError(error)) throw abortError()
          throw new Error('Could not reach the segment server.')
        }
        if (capture && isExpiredStatus(response.status)) {
          await cancelResponse(response)
          throw new CaptureExpiredError()
        }
        if (!response.ok) {
          const status = response.status
          await cancelResponse(response)
          throw new Error(`The video segment request failed (HTTP ${status}).`)
        }
        const reader = response.body?.getReader()
        if (!reader) throw new Error('The video segment response was empty.')
        fileHandle = await fs.open(temp, 'w')
        let bytes = 0
        onProgress?.(0)
        while (true) {
          if (handle.signal.aborted) {
            try {
              await reader.cancel()
            } catch {
              /* stream already closed */
            }
            throw abortError()
          }
          const { done, value } = await reader.read()
          if (done) break
          if (!value || !value.byteLength) continue
          const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
          await writeAll(fileHandle, chunk)
          bytes += chunk.byteLength
          await this.host.throttle.consume(chunk.byteLength, handle.signal)
          onProgress?.(bytes)
        }
        await fileHandle.close()
        fileHandle = null
        if (bytes <= 0) throw new Error('The video segment response was empty.')
        if (bytes < minBytes) {
          throw new Error(`The video segment was truncated (${bytes} bytes).`)
        }
        await fs.rm(destination, { force: true })
        await fs.rename(temp, destination)
        return bytes
      } catch (error) {
        if (fileHandle) {
          await fileHandle.close().catch(() => undefined)
          fileHandle = null
        }
        await fs.rm(temp, { force: true }).catch(() => undefined)
        if (handle.signal.aborted || isAbortError(error)) throw abortError()
        if (error instanceof CaptureExpiredError) throw error
        lastError = error
        if (attempt >= maxAttempts - 1) break
        const delay = delays[attempt] ?? 0
        if (delay > 0) await sleepAbortable(delay, handle.signal)
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('The video segment could not be downloaded.')
  }
}
