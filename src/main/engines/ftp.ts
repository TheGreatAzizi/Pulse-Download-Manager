import { createReadStream, existsSync, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { basename } from 'node:path'
import { Transform, Writable } from 'node:stream'
import { Client } from 'basic-ftp'
import type {
  FtpConnectInput,
  FtpEntry,
  FtpListResult,
  FtpMeta,
  FtpProbeResult
} from '@shared/types'
import { currentProxy } from '../proxy'
import { ensureDir, moveSafe, sanitizeFileName, uniquePath } from '../util'
import type { EngineHost, TaskHandle } from './http'

const PART_SUFFIX = '.pulse-part'
const CLIENT_TIMEOUT = 60_000

/** basic-ftp opens raw control and data sockets and cannot tunnel through the app proxy. */
function assertNoProxy(): void {
  if (currentProxy()) {
    throw new Error(
      'FTP connections cannot use the configured proxy. Turn off the proxy in Settings to use FTP.'
    )
  }
}

/** Normalize a remote path to forward slashes without a trailing slash. */
function normalizeRemote(value: string): string {
  const path = (value || '').trim().replace(/\\/g, '/')
  if (!path) return '/'
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

function remoteFileName(value: string): string {
  const path = normalizeRemote(value)
  const name = path.split('/').filter(Boolean).pop() || ''
  return sanitizeFileName(name || 'download')
}

function remoteDir(value: string): string {
  const path = normalizeRemote(value)
  const index = path.lastIndexOf('/')
  if (index < 0) return '.'
  if (index === 0) return '/'
  return path.slice(0, index)
}

function remoteParent(value: string): string | null {
  const path = normalizeRemote(value)
  if (path === '/') return null
  const index = path.lastIndexOf('/')
  if (index <= 0) return '/'
  return path.slice(0, index)
}

function accessOptions(meta: FtpMeta): {
  host: string
  port: number
  user: string
  password: string
  secure: boolean
} {
  return {
    host: meta.host,
    port: meta.port > 0 ? meta.port : 21,
    user: meta.username || 'anonymous',
    password: meta.password || '',
    secure: !!meta.secure
  }
}

export class FtpEngine {
  private readonly host: EngineHost

  constructor(host: EngineHost) {
    this.host = host
  }

  async probe(input: FtpConnectInput): Promise<FtpProbeResult> {
    assertNoProxy()
    const remotePath = normalizeRemote(input.remotePath)
    if (!remotePath) throw new Error('Enter the remote file path')
    const meta: FtpMeta = {
      host: input.host.trim(),
      port: input.port && input.port > 0 ? Math.round(input.port) : 21,
      secure: !!input.secure,
      username: input.username?.trim() || 'anonymous',
      password: input.password || '',
      remotePath,
      direction: 'download'
    }
    if (!meta.host) throw new Error('Enter the FTP server address')
    const client = new Client(CLIENT_TIMEOUT)
    try {
      await client.access(accessOptions(meta))
      let size = 0
      try {
        size = await client.size(remotePath)
      } catch {
        // SIZE is optional on many servers. The transfer still works.
      }
      return { fileName: remoteFileName(remotePath), size, remotePath }
    } finally {
      client.close()
    }
  }

  async list(input: FtpConnectInput): Promise<FtpListResult> {
    assertNoProxy()
    const remotePath = normalizeRemote(input.remotePath || '/')
    const meta: FtpMeta = {
      host: input.host.trim(),
      port: input.port && input.port > 0 ? Math.round(input.port) : 21,
      secure: !!input.secure,
      username: input.username?.trim() || 'anonymous',
      password: input.password || '',
      remotePath,
      direction: 'download'
    }
    if (!meta.host) throw new Error('Enter the FTP server address')
    const client = new Client(CLIENT_TIMEOUT)
    try {
      await client.access(accessOptions(meta))
      const list = await client.list(remotePath)
      const entries: FtpEntry[] = list
        .filter((item) => item.name !== '.' && item.name !== '..')
        .map((item) => ({
          name: item.name,
          type: item.isDirectory ? 'directory' : item.isSymbolicLink ? 'link' : 'file',
          size: item.size || 0,
          modifiedAt: item.modifiedAt?.getTime()
        }))
      entries.sort((a, b) => {
        const rank = (entry: FtpEntry): number => (entry.type === 'directory' ? 0 : 1)
        return rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true })
      })
      return { path: remotePath, parent: remoteParent(remotePath), entries }
    } finally {
      client.close()
    }
  }

  async start(handle: TaskHandle): Promise<void> {
    assertNoProxy()
    const meta = handle.task.ftp
    if (!meta) throw new Error('Missing FTP connection details')
    if (!meta.host) throw new Error('Missing FTP server address')
    if (!meta.remotePath) throw new Error('Missing remote file path')
    if (meta.direction === 'upload') await this.upload(handle, meta)
    else await this.download(handle, meta)
  }

  private async download(handle: TaskHandle, meta: FtpMeta): Promise<void> {
    const task = handle.task
    await ensureDir(task.dir)
    const fileName = sanitizeFileName(task.fileName || remoteFileName(meta.remotePath))
    const finalPath = task.filePath || (await uniquePath(task.dir, fileName))
    const localName = basename(finalPath)
    const partPath = `${finalPath}${PART_SUFFIX}`
    let size = task.size || meta.remoteSize || 0
    handle.patch({
      status: 'connecting',
      filePath: finalPath,
      fileName: localName,
      size,
      error: undefined,
      connections: 0,
      speed: 0,
      eta: 0
    })

    if (existsSync(finalPath) && !existsSync(partPath)) {
      const stat = await fs.stat(finalPath).catch(() => null)
      if (stat && stat.isFile()) {
        handle.patch({
          status: 'completed',
          downloaded: stat.size,
          size: stat.size || task.size,
          filePath: finalPath,
          fileName: localName,
          completedAt: Date.now(),
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
    }

    const client = new Client(CLIENT_TIMEOUT)
    const onAbort = (): void => client.close()
    handle.signal.addEventListener('abort', onAbort, { once: true })
    let fileHandle: FileHandle | null = null
    let downloaded = 0
    try {
      if (handle.signal.aborted) {
        handle.patch({ status: 'paused', downloaded, size, speed: 0, eta: 0, connections: 0 })
        return
      }
      await client.access(accessOptions(meta))
      if (handle.signal.aborted) {
        handle.patch({ status: 'paused', downloaded, size, speed: 0, eta: 0, connections: 0 })
        return
      }
      try {
        const remoteSize = await client.size(meta.remotePath)
        if (remoteSize > 0) {
          size = remoteSize
          handle.patch({
            size: remoteSize,
            ftp: { ...meta, remoteSize, direction: 'download' }
          })
        }
      } catch {
        // Keep the size from the probe, or show indeterminate progress.
      }

      let startAt = 0
      if (existsSync(partPath)) {
        const stat = await fs.stat(partPath).catch(() => null)
        if (size > 0 && stat && stat.size >= size) {
          if (stat.size > size) await fs.truncate(partPath, size).catch(() => undefined)
          await moveSafe(partPath, finalPath)
          handle.patch({
            status: 'completed',
            downloaded: size,
            size,
            filePath: finalPath,
            fileName: localName,
            completedAt: Date.now(),
            speed: 0,
            eta: 0,
            connections: 0
          })
          return
        }
        if (stat && stat.size > 0 && (!size || stat.size < size)) startAt = stat.size
      }
      downloaded = startAt

      let fh: FileHandle
      try {
        fh = await fs.open(partPath, startAt > 0 ? 'r+' : 'w+')
      } catch (err) {
        if (startAt <= 0) throw err
        startAt = 0
        downloaded = 0
        fh = await fs.open(partPath, 'w+')
      }
      fileHandle = fh
      if (startAt > 0) {
        const stat = await fh.stat()
        if (stat.size < startAt) {
          startAt = 0
          downloaded = 0
          await fh.truncate(0)
        } else if (stat.size > startAt) {
          await fh.truncate(startAt)
        }
      }

      let lastPatch = 0
      let lastSampleAt = Date.now()
      let lastSampleBytes = downloaded
      let speed = 0
      const report = (): void => {
        const now = Date.now()
        if (now - lastPatch < 180) return
        const elapsed = (now - lastSampleAt) / 1000
        if (elapsed >= 0.25) {
          speed = Math.max(0, Math.round((downloaded - lastSampleBytes) / elapsed))
          lastSampleAt = now
          lastSampleBytes = downloaded
        }
        lastPatch = now
        const eta =
          size > 0 && speed > 0 ? Math.max(0, Math.round((size - downloaded) / speed)) : 0
        handle.patch({
          status: 'downloading',
          downloaded,
          size,
          speed,
          eta,
          connections: 1
        })
      }
      handle.patch({
        status: 'downloading',
        downloaded,
        size,
        speed: 0,
        eta: 0,
        connections: 1,
        error: undefined
      })

      const clientThrottle = this.host.throttle
      const destination = new Writable({
        write(chunk, _encoding, callback): void {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
          void (async () => {
            try {
              if (handle.signal.aborted) throw new DOMException('Aborted', 'AbortError')
              await clientThrottle.consume(buf.length, handle.signal)
              await fh.write(buf, 0, buf.length, downloaded)
              downloaded += buf.length
              report()
              callback()
            } catch (err) {
              callback(err as Error)
            }
          })()
        }
      })
      try {
        await client.downloadTo(destination, meta.remotePath, startAt)
      } catch (err) {
        if (handle.signal.aborted) throw err
        if (startAt > 0) {
          // The server refused REST. Remove the partial file so the next
          // Resume starts cleanly instead of failing the same way again.
          await fileHandle?.close().catch(() => undefined)
          fileHandle = null
          await fs.rm(partPath, { force: true }).catch(() => undefined)
          throw new Error(
            'The FTP server could not resume this download. Press Resume to start it again.'
          )
        }
        throw err
      }

      await fileHandle?.close().catch(() => undefined)
      fileHandle = null
      const stat = await fs.stat(partPath).catch(() => null)
      if (size > 0 && stat && stat.size < size) {
        throw new Error(`Incomplete FTP file (${stat.size} of ${size} bytes).`)
      }
      const finished = stat?.size || size || downloaded
      await moveSafe(partPath, finalPath)
      handle.patch({
        status: 'completed',
        downloaded: finished,
        size: finished,
        filePath: finalPath,
        fileName: localName,
        completedAt: Date.now(),
        speed: 0,
        eta: 0,
        connections: 0,
        ftp: { ...meta, remoteSize: finished, direction: 'download' }
      })
    } catch (err) {
      if (handle.signal.aborted) {
        await fileHandle?.close().catch(() => undefined)
        fileHandle = null
        const stat = await fs.stat(partPath).catch(() => null)
        handle.patch({
          status: 'paused',
          downloaded: stat?.size || downloaded,
          size,
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
      throw err
    } finally {
      if (fileHandle) await fileHandle.close().catch(() => undefined)
      handle.signal.removeEventListener('abort', onAbort)
      client.close()
    }
  }

  private async upload(handle: TaskHandle, meta: FtpMeta): Promise<void> {
    const task = handle.task
    const localPath = meta.localPath || task.filePath
    if (!localPath) throw new Error('Choose a local file to upload')
    const stat = await fs.stat(localPath).catch(() => null)
    if (!stat || !stat.isFile()) throw new Error('The selected local file does not exist')
    const size = stat.size
    const remotePath = normalizeRemote(meta.remotePath)
    const remoteName = remoteFileName(remotePath)
    let uploaded = 0
    handle.patch({
      status: 'connecting',
      size,
      downloaded: 0,
      filePath: localPath,
      fileName: basename(localPath),
      error: undefined,
      connections: 0,
      speed: 0,
      eta: 0
    })

    const client = new Client(CLIENT_TIMEOUT)
    const onAbort = (): void => client.close()
    handle.signal.addEventListener('abort', onAbort, { once: true })
    try {
      if (handle.signal.aborted) {
        handle.patch({ status: 'paused', downloaded: uploaded, size, speed: 0, eta: 0, connections: 0 })
        return
      }
      await client.access(accessOptions(meta))
      if (handle.signal.aborted) {
        handle.patch({ status: 'paused', downloaded: uploaded, size, speed: 0, eta: 0, connections: 0 })
        return
      }
      const folder = remoteDir(remotePath)
      if (folder === '/') await client.cd('/')
      else if (folder !== '.' && folder !== '') await client.ensureDir(folder)

      let lastPatch = 0
      let lastSampleAt = Date.now()
      let lastSampleBytes = 0
      let speed = 0
      const report = (): void => {
        const now = Date.now()
        if (now - lastPatch < 180) return
        const elapsed = (now - lastSampleAt) / 1000
        if (elapsed >= 0.25) {
          speed = Math.max(0, Math.round((uploaded - lastSampleBytes) / elapsed))
          lastSampleAt = now
          lastSampleBytes = uploaded
        }
        lastPatch = now
        const eta = size > 0 && speed > 0 ? Math.max(0, Math.round((size - uploaded) / speed)) : 0
        handle.patch({
          status: 'downloading',
          downloaded: uploaded,
          size,
          speed,
          eta,
          connections: 1
        })
      }
      const source = createReadStream(localPath, { highWaterMark: 64 * 1024 })
      const uploadThrottle = this.host.throttle
      const throttled = new Transform({
        transform(chunk, _encoding, callback): void {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
          void (async () => {
            try {
              if (handle.signal.aborted) throw new DOMException('Aborted', 'AbortError')
              await uploadThrottle.consume(buf.length, handle.signal)
              uploaded += buf.length
              report()
              callback(null, buf)
            } catch (err) {
              callback(err as Error)
            }
          })()
        }
      })
      const onSourceError = (err: Error): void => {
        throttled.destroy(err)
      }
      throttled.on('error', () => undefined)
      source.on('error', onSourceError)
      source.pipe(throttled)
      try {
        await client.uploadFrom(throttled, remoteName)
      } finally {
        source.removeListener('error', onSourceError)
        source.destroy()
        throttled.destroy()
      }
      handle.patch({
        status: 'completed',
        downloaded: size,
        size,
        filePath: localPath,
        fileName: basename(localPath),
        completedAt: Date.now(),
        speed: 0,
        eta: 0,
        connections: 0,
        error: undefined
      })
    } catch (err) {
      if (handle.signal.aborted) {
        handle.patch({
          status: 'paused',
          downloaded: uploaded,
          size,
          speed: 0,
          eta: 0,
          connections: 0
        })
        return
      }
      throw err
    } finally {
      handle.signal.removeEventListener('abort', onAbort)
      client.close()
    }
  }
}
