import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { app } from 'electron'
import type { DownloadTask, TorrentFileEntry } from '@shared/types'
import { proxiedFetch } from '../proxy'
import type { EngineHost, TaskHandle } from './http'
import { ensureDir } from '../util'

type AnyTorrent = any

interface TorrentSession {
  torrent: AnyTorrent
  handle: TaskHandle
  paused: boolean
  cleanup?: () => void
}

const seedCount = (torrent: AnyTorrent): number =>
  ((torrent?.wires || []) as any[]).filter((wire) => wire?.isSeeder === true).length

const clean = (name: string): string => name.replace(/[\\/]+/g, '/')

/**
 * WebTorrent v3 treats 0 as a real throttle rate, pausing the whole transfer
 * (including handshakes and peer discovery) instead of meaning "unlimited".
 * Its own default is -1, so map 0/unset to -1 before touching the limiter.
 */
const throttleRate = (limit: number): number => (limit > 0 ? Math.round(limit) : -1)

// Magnets often contain only an info hash (notably those synthesized from
// Nyaa RSS). Without default announce URLs these depend entirely on DHT, which
// is blocked on some networks. Per-torrent announce URLs are preserved too.
const DEFAULT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'https://tracker.tamersunion.org:443/announce'
]

export class TorrentEngine {
  private host: EngineHost
  private client: any = null
  private initPromise: Promise<any> | null = null
  private sessions = new Map<string, TorrentSession>()
  private poll: NodeJS.Timeout | null = null
  state: 'idle' | 'ready' | 'starting' | 'unavailable' = 'idle'
  private lastError = ''
  private destroyed = false

  constructor(host: EngineHost) {
    this.host = host
  }

  updateTrackers(id: string, trackers: string[]): string[] {
    const session = this.sessions.get(id)
    if (!session) throw new Error('Torrent is not active; trackers will apply when it is started.')
    const normalized = [...new Set(trackers.map((value) => value.trim()).filter(Boolean))].slice(0, 50)
    for (const tracker of normalized) {
      let parsed: URL
      try { parsed = new URL(tracker) } catch { throw new Error(`Invalid tracker URL: ${tracker}`) }
      if (!['udp:', 'http:', 'https:'].includes(parsed.protocol)) throw new Error(`Unsupported tracker protocol: ${parsed.protocol}`)
    }
    const discovery = session.torrent.discovery
    for (const tracker of normalized) {
      session.torrent.addTracker?.(tracker)
      if (discovery?.tracker?.announce) discovery.tracker.announce(tracker)
    }
    session.handle.patch({ torrent: { ...session.handle.task.torrent!, trackers: normalized } })
    return normalized
  }

  updateFiles(id: string, fileIndices: number[]): TorrentFileEntry[] {
    const session = this.sessions.get(id)
    if (!session) throw new Error('Torrent is not active; file selection will apply when it is started.')
    const files = session.torrent.files || []
    const selected = new Set(fileIndices.filter((index) => Number.isInteger(index) && index >= 0 && index < files.length))
    if (!selected.size) throw new Error('Select at least one Torrent file.')
    files.forEach((file: any, index: number) => {
      if (selected.has(index)) file.select?.()
      else file.deselect?.()
    })
    return files.map((file: any) => ({
      name: file.name, path: clean(file.path), length: file.length,
      downloaded: typeof file.downloaded === 'number' ? file.downloaded : 0,
      selected: selected.has(files.indexOf(file))
    }))
  }

  async init(): Promise<any> {
    if (this.client) return this.client
    if (this.initPromise) return this.initPromise
    this.state = 'starting'
    this.initPromise = (async () => {
      try {
        const mod: any = await import('webtorrent')
        const Ctor = mod?.default?.WebTorrent || mod?.default || mod?.WebTorrent || mod
        const settings = this.host.settings()
        const desiredPort = settings.torrentPort || 0

        const create = (port: number): any =>
          new Ctor({
            maxConns: 80,
            torrentPort: port,
             dht: true,
             tracker: { announce: DEFAULT_TRACKERS },
             utp: false,
            webSeeds: true,
            // UPnP/PMP discovery can hang or fail inside Electron on networks
            // that block local router discovery. Incoming connections are not
            // required for downloading, so keep the engine startup reliable.
            natUpnp: false,
            natPmp: false
          })

        const waitForListening = (client: any): Promise<Error | null> =>
          new Promise((resolve) => {
            let settled = false
            const finish = (error: Error | null): void => {
              if (settled) return
              settled = true
              cleanup()
              clearTimeout(timeout)
              resolve(error)
            }
            const onListening = (): void => {
              finish(null)
            }
            const onReady = (): void => {
              // WebTorrent can be usable before it exposes a TCP listener
              // (for example when the connection pool is unavailable). DHT
              // and outgoing tracker connections are still enough to download.
              finish(null)
            }
            const onError = (err: Error): void => {
              finish(err)
            }
            const timeout = setTimeout(() => finish(null), 10_000)
            const cleanup = (): void => {
              client.off('listening', onListening)
              client.off('ready', onReady)
              client.off('error', onError)
            }
            client.once('listening', onListening)
            client.once('ready', onReady)
            client.once('error', onError)
          })

        let client = create(desiredPort)
        const listenError = await waitForListening(client)

        // The configured port may be taken by another torrent client (or blocked
        // by the OS). Fall back to an OS-assigned port so downloads still work.
        if (listenError) {
          console.warn('[torrent] could not listen on port', desiredPort, '-', listenError.message)
          client.destroy(() => undefined)
          client = create(0)
          const retryError = await waitForListening(client)
          if (retryError) {
            console.error('[torrent] could not listen on a fallback port:', retryError.message)
          }
        }

        client.on('error', (err: Error) => {
          this.lastError = err?.message || String(err)
          console.error('[torrent] client error:', this.lastError)
          if (/EPERM|EACCES|EADDRINUSE/i.test(this.lastError)) {
            this.host.toast(
              'error',
              'Torrent port is busy. Downloads will continue over outgoing connections.'
            )
          }
        })
        client.on('warning', (err: Error) => {
          console.warn('[torrent] warning:', err?.message)
        })
        this.client = client
        this.state = 'ready'
        try { client.throttleUpload(throttleRate(this.host.settings().torrentUploadLimit || 0)) } catch { /* older WebTorrent versions */ }
        this.startPolling()
        return client
      } catch (err) {
        this.state = 'unavailable'
        this.lastError = (err as Error).message
        console.error('[torrent] failed to initialise engine:', err)
        this.host.toast('error', 'Torrent engine could not start on this system.')
        throw err
      } finally {
        this.initPromise = null
      }
    })()
    return this.initPromise
  }

  private startPolling(): void {
    if (this.poll || this.destroyed) return
    this.poll = setInterval(() => this.tick(), 1000)
  }

  private tick(): void {
    for (const session of this.sessions.values()) {
      const { torrent, handle } = session
      if (!torrent) continue
      const task = handle.task
      if (!['downloading', 'connecting', 'verifying', 'completed'].includes(task.status)) continue
      const files: TorrentFileEntry[] = (torrent.files || []).map((f: any, i: number) => ({
        name: f.name,
        path: clean(f.path),
        length: f.length,
        downloaded: typeof f.downloaded === 'number' ? f.downloaded : 0,
        selected: typeof f.selected === 'boolean' ? f.selected : true
      }))
      const totalLength = torrent.length || 0
      const downloaded = Math.min(torrent.downloaded || 0, totalLength || Number.MAX_SAFE_INTEGER)
      const peerDetails = (torrent.wires || []).slice(0, 100).map((wire: any) => ({
        address: String(wire.remoteAddress || wire.addr || 'unknown'),
        client: wire.peerId ? String(wire.peerId).slice(0, 32) : undefined,
        downloaded: Number(wire.downloaded || 0), uploaded: Number(wire.uploaded || 0),
        downloadSpeed: Number(wire.downloadSpeed || 0), uploadSpeed: Number(wire.uploadSpeed || 0)
      }))
      handle.patch({
        downloaded,
        size: totalLength || task.size,
        connections: torrent.numPeers || 0,
        torrent: {
          infoHash: torrent.infoHash || task.torrent?.infoHash || '',
          magnet: torrent.magnetURI || task.torrent?.magnet,
          torrentFile: task.torrent?.torrentFile,
          peers: torrent.numPeers || 0,
          seeds: seedCount(torrent),
          uploadSpeed: torrent.uploadSpeed || 0,
          uploaded: torrent.uploaded || 0,
          ratio: torrent.ratio || 0,
          files: files.length ? files : task.torrent?.files || [],
          sequential: !!(torrent as any).sequential,
          seeding: !!torrent.done,
          peerDetails,
          ...(task.torrent?.trackers ? { trackers: task.torrent.trackers } : {})
        }
      })
      if (torrent.done && task.status !== 'completed') {
        const target = this.primaryPath(torrent, task)
        handle.patch({
          status: 'completed',
          downloaded: totalLength || task.downloaded,
          size: totalLength || task.size,
          completedAt: Date.now(),
          connections: 0,
          speed: 0,
          eta: 0,
          filePath: target
        })
        if (!this.host.settings().seedAfterComplete) {
          this.removeSilently(task)
        }
      }
      if (torrent.done && task.torrent?.seeding && this.host.settings().torrentSeedRatio > 0 && (torrent.ratio || 0) >= this.host.settings().torrentSeedRatio) {
        this.removeSilently(task)
      }
    }
  }

  private primaryPath(torrent: AnyTorrent, task: DownloadTask): string | undefined {
    const base = torrent.path || task.dir
    if (torrent.files?.length === 1) return join(base, torrent.files[0].path)
    return join(base, torrent.name || task.name)
  }

  private removeSilently(task: DownloadTask): void {
    const session = this.sessions.get(task.id)
    if (!session || !this.client) return
    this.sessions.delete(task.id)
    session.cleanup?.()
    try {
      this.client.remove(session.torrent, { destroyStore: false }, () => undefined)
    } catch {
      /* ignore */
    }
    if (task.torrent?.seeding) {
      this.host.patch(task, { torrent: { ...task.torrent, seeding: false } })
    }
  }

  private async saveTorrentFile(torrent: AnyTorrent): Promise<string | undefined> {
    try {
      if (!torrent.torrentFile || !torrent.infoHash) return undefined
      const dir = join(app.getPath('userData'), 'torrents')
      await fs.mkdir(dir, { recursive: true })
      const target = join(dir, `${torrent.infoHash}.torrent`)
      await fs.writeFile(target, Buffer.from(torrent.torrentFile))
      return target
    } catch {
      return undefined
    }
  }

  async start(
    handle: TaskHandle,
    input: { uri?: string; data?: Buffer; torrentFile?: string; sequential?: boolean; fileIndices?: number[] }
  ): Promise<void> {
    const task = handle.task
    const client = await this.init()
    await ensureDir(task.dir)
    const settings = this.host.settings()

    let source: any =
      input.data ||
      input.torrentFile ||
      (input.uri?.startsWith('base64:') ? Buffer.from(input.uri.slice(7), 'base64') : input.uri)

    if (!input.data && /^https?:/i.test(input.uri || '') && /\.torrent(?:$|[?#])/i.test(input.uri || '')) {
      try {
        source = await this.fetchTorrentSource(input.uri!, settings.userAgent)
      } catch (error) {
        handle.patch({ status: 'error', error: `Could not fetch torrent file: ${(error as Error).message}`, connections: 0 })
        return
      }
    }

    handle.patch({ status: 'connecting', error: undefined })
    if (this.sessions.has(task.id)) await this.remove(task.id)

    return new Promise<void>((resolve) => {
      let settled = false
      const settle = (): void => {
        if (settled) return
        settled = true
        resolve()
      }

      const trackers = [...new Set([...(task.torrent?.trackers || []), ...DEFAULT_TRACKERS])]
      const addOptions: Record<string, unknown> = {
        path: task.dir,
        announce: trackers
      }
      if (input.sequential ?? true) addOptions.sequential = true
      try {
        client.throttleDownload(throttleRate(settings.globalSpeedLimit))
      } catch {
        /* older versions */
      }

      let torrent: AnyTorrent
      try {
        torrent = client.add(source, addOptions)
      } catch (err) {
        handle.patch({
          status: 'error',
          error: `Invalid torrent: ${(err as Error).message}`,
          connections: 0
        })
        settle()
        return
      }

      const session: TorrentSession = { torrent, handle, paused: false }
      this.sessions.set(task.id, session)

      let metadataTimeout: NodeJS.Timeout | null = null
      let removalTimer: NodeJS.Timeout | null = null
      let onAbort: () => void = () => undefined
      const cleanup = (): void => {
        if (metadataTimeout) clearTimeout(metadataTimeout)
        metadataTimeout = null
        if (removalTimer) clearTimeout(removalTimer)
        removalTimer = null
        handle.signal.removeEventListener('abort', onAbort)
      }
      session.cleanup = cleanup
      const currentHandle = (): TaskHandle => session.handle
      const isLive = (): boolean => !session.paused && !session.handle.signal.aborted

      onAbort = (): void => {
        if (metadataTimeout) clearTimeout(metadataTimeout)
        metadataTimeout = null
        if (this.sessions.get(task.id) === session) this.pauseInternal(task.id)
        settle()
      }
      if (handle.signal.aborted) onAbort()
      else handle.signal.addEventListener('abort', onAbort, { once: true })

      torrent.on('error', (err: Error) => {
        if (session.paused || currentHandle().signal.aborted) return
        const active = currentHandle()
        active.patch({
          status: 'error',
          error: err?.message || 'Torrent error',
          speed: 0,
          eta: 0,
          connections: 0
        })
        this.removeSilently(active.task)
        settle()
      })

      torrent.on('warning', (err: Error) => {
        console.warn('[torrent] warning:', err?.message)
      })

      torrent.on('noPeers', (source: string) => {
        console.info(`[torrent] no peers discovered for ${currentHandle().task.id} via ${source}`)
      })

      torrent.on('metadata', async () => {
        if (metadataTimeout) clearTimeout(metadataTimeout)
        metadataTimeout = null
        if (!isLive()) return
        const active = currentHandle()
        const currentTask = active.task
        const saved = await this.saveTorrentFile(torrent)
        if (!isLive()) return
        // The pending copy only exists so a deferred download can start after
        // a restart. The metadata copy is now authoritative.
        if (
          saved &&
          input.torrentFile &&
          input.torrentFile !== saved &&
          /[\\/]pending-[^\\/]+\.torrent$/i.test(input.torrentFile)
        ) {
          void fs.unlink(input.torrentFile).catch(() => undefined)
        }
        active.patch({
          name: torrent.name || currentTask.name,
          fileName: torrent.name || currentTask.fileName,
          size: torrent.length || 0,
          status: 'downloading',
          torrent: {
            infoHash: torrent.infoHash || '',
            magnet: torrent.magnetURI || input.uri,
            torrentFile: saved || input.torrentFile,
            peers: torrent.numPeers || 0,
            seeds: seedCount(torrent),
            uploadSpeed: torrent.uploadSpeed || 0,
            uploaded: 0,
            ratio: 0,
            files: (torrent.files || []).map((f: any) => ({
              name: f.name,
              path: clean(f.path),
              length: f.length,
              downloaded: 0,
              selected: true
            })),
            sequential: !!torrent.sequential,
            seeding: false,
            ...(currentTask.torrent?.trackers
              ? { trackers: currentTask.torrent.trackers }
              : {})
          }
        })
        if (input.fileIndices?.length) {
          torrent.files?.forEach((file: any, i: number) => {
            if (!input.fileIndices?.includes(i)) file.deselect()
          })
        }
        // Apply a per-torrent speed cap without throttling other engines globally.
        settle()
      })

      torrent.on('ready', () => {
        if (metadataTimeout) clearTimeout(metadataTimeout)
        metadataTimeout = null
        if (session.paused || session.handle.signal.aborted) return
        session.handle.patch({ status: 'downloading', connections: torrent.numPeers || 0 })
        settle()
      })

      torrent.on('done', () => {
        if (!isLive()) return
        const active = session.handle
        const currentTask = active.task
        const target = this.primaryPath(torrent, currentTask)
        active.patch({
          status: 'completed',
          downloaded: torrent.length,
          size: torrent.length,
          completedAt: Date.now(),
          speed: 0,
          eta: 0,
          connections: 0,
          filePath: target,
          torrent: {
            ...(currentTask.torrent || {
              infoHash: torrent.infoHash,
              peers: 0,
              seeds: 0,
              uploadSpeed: 0,
              uploaded: 0,
              ratio: 0,
              files: [],
              sequential: true,
              seeding: false
            }),
            infoHash: torrent.infoHash,
            peers: torrent.numPeers || 0,
            seeds: seedCount(torrent),
            seeding: true,
            ...(currentTask.torrent?.trackers
              ? { trackers: currentTask.torrent.trackers }
              : {})
          }
        })
        if (!this.host.settings().seedAfterComplete) {
          removalTimer = setTimeout(() => {
            removalTimer = null
            this.removeSilently(currentTask)
          }, 1200)
        }
        settle()
      })

      // Magnet links: resolves once we have metadata, or after a timeout so the
      // queue never stalls while the DHT is still warming up.
      metadataTimeout = setTimeout(() => {
        metadataTimeout = null
        if (settled) return
        if (!torrent.metadata && isLive()) {
          const active = currentHandle()
          active.patch({
            status: 'error',
            error: 'Could not get torrent metadata after 90 seconds. No peers responded; check the network or try again later.',
            speed: 0,
            eta: 0,
            connections: 0
          })
          this.removeSilently(active.task)
        }
        settle()
      }, 90_000)
    })
  }

  private pauseInternal(taskId: string): void {
    const session = this.sessions.get(taskId)
    if (!session) return
    session.paused = true
    const { torrent } = session
    try {
      if (typeof torrent.pause === 'function') torrent.pause()
      else if (typeof torrent.deselect === 'function' && torrent.pieces?.length) {
        torrent.deselect(0, torrent.pieces.length - 1, false)
      }
    } catch {
      /* ignore */
    }
    session.handle.patch({ status: 'paused', speed: 0, eta: 0, connections: 0 })
  }

  pause(taskId: string): void {
    this.pauseInternal(taskId)
  }

  async startOrResume(
    handle: TaskHandle,
    input: { uri?: string; data?: Buffer; torrentFile?: string; sequential?: boolean; fileIndices?: number[] }
  ): Promise<void> {
    const existing = this.sessions.get(handle.task.id)
    const session = existing && !existing.torrent?.destroyed ? existing : undefined
    if (existing && !session) {
      existing.cleanup?.()
      this.sessions.delete(handle.task.id)
    }
    if (session?.torrent) {
      session.handle = handle
      session.paused = false
      try {
        if (typeof session.torrent.resume === 'function') session.torrent.resume()
        if (typeof session.torrent.select === 'function' && session.torrent.pieces?.length) {
          const wanted = input.fileIndices?.length ? new Set(input.fileIndices) : new Set(
            (handle.task.torrent?.files || []).map((file, index) => file.selected ? index : -1).filter((index) => index >= 0)
          )
          session.torrent.files?.forEach((file: any, index: number) => wanted.size && !wanted.has(index) ? file.deselect?.() : file.select?.())
        }
        this.sessions.set(handle.task.id, session)
        handle.patch({ status: 'downloading', error: undefined, connections: session.torrent.numPeers || 0 })
        return
      } catch {
        session.cleanup?.()
        removeSessionSilently(this.client, session.torrent)
        this.sessions.delete(handle.task.id)
      }
    }
    await this.start(handle, input)
  }

  async remove(taskId: string): Promise<void> {
    const session = this.sessions.get(taskId)
    this.sessions.delete(taskId)
    session?.cleanup?.()
    if (session && this.client) {
      await new Promise<void>((resolve) => {
        try {
          this.client.remove(session.torrent, { destroyStore: false }, () => resolve())
        } catch {
          resolve()
        }
      })
    }
  }

  setLimit(limit: number): void {
    if (!this.client) return
    try {
      this.client.throttleDownload(throttleRate(limit))
      this.client.throttleUpload(throttleRate(this.host.settings().torrentUploadLimit || 0))
    } catch {
      /* ignore */
    }
  }

  private async fetchTorrentSource(uri: string, userAgent: string): Promise<Buffer> {
    const response = await proxiedFetch(uri, { headers: { 'user-agent': userAgent, accept: 'application/x-bittorrent, application/octet-stream, */*' }, signal: AbortSignal.timeout(30_000) })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`Torrent file returned HTTP ${response.status}`)
    }
    const bytes = Buffer.from(await response.arrayBuffer())
    if (!bytes.length) throw new Error('Torrent file is empty.')
    const preview = bytes.subarray(0, 32).toString('utf8').trimStart().toLowerCase()
    if (preview.startsWith('<!doctype') || preview.startsWith('<html') || (response.headers.get('content-type') || '').includes('text/html')) throw new Error('The torrent site returned an HTML page instead of a .torrent file.')
    return bytes
  }

  setUploadLimit(limit: number): void {
    if (!this.client) return
    try { this.client.throttleUpload(throttleRate(limit)) } catch { /* ignore */ }
  }

  status(): 'idle' | 'ready' | 'starting' | 'unavailable' {
    return this.state
  }

  async destroy(): Promise<void> {
    this.destroyed = true
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    for (const [id] of this.sessions) {
      await this.remove(id)
    }
    if (this.client) {
      await new Promise<void>((resolve) => {
        try {
          this.client.destroy(() => resolve())
        } catch {
          resolve()
        }
      })
    }
    this.client = null
  }
}

function removeSessionSilently(client: any, torrent: any): void {
  try {
    client?.remove(torrent, { destroyStore: false }, () => undefined)
  } catch {
    /* ignore */
  }
}
