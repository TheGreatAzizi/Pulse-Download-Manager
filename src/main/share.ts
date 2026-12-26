import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { promises as fs } from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import * as os from 'node:os'
import * as dgram from 'node:dgram'
import { basename, extname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type {
  ShareDevice,
  ShareFileMeta,
  ShareIncoming,
  SharePickedFile,
  ShareState,
  ShareTransfer
} from '@shared/types'

/**
 * Pulse Share: LocalSend protocol v2 (https://github.com/localsend/protocol)
 * over plain HTTP on the LAN, so Pulse devices find each other with the same
 * multicast announcement a LocalSend app uses, and can exchange files with
 * LocalSend peers as well. No cloud, no account, no internet required.
 *
 * Discovery: UDP multicast 224.0.0.167:53317 announcement, answered with an
 * HTTP POST /register (plus a UDP fallback reply). Transfer: the receiver
 * runs the HTTP server; the sender POSTs /prepare-upload (the user accepts
 * on the receiver), then streams each file to /upload with its token.
 */

export const SHARE_PORT = 53317
const MULTICAST = '224.0.0.167'
const PROTOCOL_VERSION = '2.2'
const PROMPT_TIMEOUT_MS = 90_000
const DEVICE_TTL_MS = 120_000
const MAX_JSON_BODY = 1024 * 1024

type NotifyLevel = 'info' | 'success' | 'error'

export interface PulseShareOptions {
  /** Writable app-private directory for pulse-share.json + staging files. */
  dir: string
  /** Directory received files are moved into (created on demand). */
  downloadsDir: () => string
  emit: (state: ShareState) => void
  notify: (level: NotifyLevel, message: string) => void
  /** Bring the main window forward when a transfer needs an answer. */
  bringToFront: () => void
}

interface Session {
  id: string
  peerIp: string
  peerAlias: string
  transferId: string
  tokens: Map<string, string>
  files: ShareFileMeta[]
  dir: string
  received: number
  doneBytes: number
  completed: Set<string>
  canceled: boolean
  firstPath?: string
}

interface SendHandle {
  canceled: boolean
  cancelSent?: boolean
  req?: http.ClientRequest
  stream?: ReturnType<typeof createReadStream>
  sessionId?: string
  baseUrl?: string
}

function platformModel(): string {
  if (process.platform === 'win32') return 'Windows'
  if (process.platform === 'darwin') return 'macOS'
  return 'Linux'
}

export function localIps(): string[] {
  const out: string[] = []
  const ifaces = os.networkInterfaces()
  for (const list of Object.values(ifaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) out.push(item.address)
    }
  }
  return out
}

function subnetBroadcasts(): string[] {
  const out = new Set<string>()
  const ifaces = os.networkInterfaces()
  for (const list of Object.values(ifaces)) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal || !item.netmask) continue
      const ip = item.address.split('.').map(Number)
      const mask = item.netmask.split('.').map(Number)
      if (ip.length !== 4 || mask.length !== 4) continue
      const bcast = ip.map((part, i) => part | (~mask[i] & 255))
      out.add(bcast.join('.'))
    }
  }
  return [...out]
}

export function sanitizeFileName(name: string): string {
  const clean = basename(name || 'file')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  return clean || 'file'
}

async function uniquePath(dir: string, name: string): Promise<string> {
  const ext = extname(name)
  const base = ext ? name.slice(0, -ext.length) : name
  let candidate = join(dir, name)
  let counter = 1
  while (true) {
    try {
      await fs.access(candidate)
      candidate = join(dir, `${base} (${counter})${ext}`)
      counter++
    } catch {
      return candidate
    }
  }
}

const MIME: Record<string, string> = {
  '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.zip': 'application/zip', '.rar': 'application/vnd.rar', '.7z': 'application/x-7z-compressed',
  '.tar': 'application/x-tar', '.gz': 'application/gzip',
  '.apk': 'application/vnd.android.package-archive',
  '.exe': 'application/x-msdownload', '.dmg': 'application/x-apple-diskimage',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.html': 'text/html', '.csv': 'text/csv', '.srt': 'text/plain'
}

function mimeFor(name: string): string {
  return MIME[extname(name).toLowerCase()] || 'application/octet-stream'
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk as Buffer))
    stream.on('end', resolve)
    stream.on('error', reject)
  })
  return hash.digest('hex')
}

function remoteIp(req: http.IncomingMessage): string {
  const addr = req.socket.remoteAddress || ''
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr
}

function readBody(req: http.IncomingMessage, limit = MAX_JSON_BODY): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, any>> {
  const raw = await readBody(req)
  if (!raw.length) return {}
  return JSON.parse(raw.toString('utf8')) as Record<string, any>
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length
  })
  res.end(payload)
}

function sendEmpty(res: http.ServerResponse, status: number): void {
  res.writeHead(status, { 'Content-Length': 0 })
  res.end()
}

interface HttpJsonResult {
  status: number
  json: Record<string, any>
}

function httpRequestJson(
  method: string,
  urlStr: string,
  body: unknown,
  timeoutMs: number,
  onRequest?: (req: http.ClientRequest) => void
): Promise<HttpJsonResult> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr)
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.request(
      {
        method,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        protocol: url.protocol,
        rejectUnauthorized: false,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
          : method === 'POST'
            ? { 'Content-Length': 0 }
            : {}
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json: Record<string, any> = {}
          try {
            json = text ? (JSON.parse(text) as Record<string, any>) : {}
          } catch {
            json = {}
          }
          resolve({ status: res.statusCode || 0, json })
        })
      }
    )
    onRequest?.(req)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Request timed out')))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

const TERMINAL = new Set(['completed', 'failed', 'rejected', 'canceled'])

export class PulseShare {
  private readonly opts: PulseShareOptions
  private alias = 'Pulse Desktop'
  private fingerprint: string = randomUUID()
  private devices = new Map<string, ShareDevice>()
  private transfers = new Map<string, ShareTransfer>()
  private history: ShareTransfer[] = []
  private sessions = new Map<string, Session>()
  private sendHandles = new Map<string, SendHandle>()
  private receiveLock: Promise<void> = Promise.resolve()
  private persistDirty = false
  private persistSaving = false
  private server: http.Server | null = null
  private udp: dgram.Socket | null = null
  private announceTimer: NodeJS.Timeout | null = null
  private running = false
  private error: string | undefined
  private pendingPrompt: {
    incoming: ShareIncoming
    resolve: (accept: boolean) => void
    timer: NodeJS.Timeout
  } | null = null
  private lastEmit = 0

  constructor(opts: PulseShareOptions) {
    this.opts = opts
  }

  async init(): Promise<void> {
    await this.loadPersist()
    await this.start()
  }

  private persistFile(): string {
    return join(this.opts.dir, 'pulse-share.json')
  }

  private async loadPersist(): Promise<void> {
    try {
      const raw = await fs.readFile(this.persistFile(), 'utf8')
      const parsed = JSON.parse(raw) as {
        alias?: string
        fingerprint?: string
        history?: ShareTransfer[]
      }
      if (parsed.fingerprint) this.fingerprint = parsed.fingerprint
      if (parsed.alias?.trim()) this.alias = parsed.alias.trim().slice(0, 40)
      else this.alias = this.defaultAlias()
      if (Array.isArray(parsed.history)) {
        this.history = parsed.history.filter((h) => h && typeof h === 'object').slice(0, 50)
      }
    } catch {
      this.alias = this.defaultAlias()
    }
  }

  private defaultAlias(): string {
    const host = os.hostname().split('.')[0]?.trim()
    return host ? `Pulse (${host})` : 'Pulse Desktop'
  }

  private savePersist(): void {
    this.persistDirty = true
    if (this.persistSaving) return
    this.persistSaving = true
    void (async () => {
      try {
        while (this.persistDirty) {
          this.persistDirty = false
          const payload = JSON.stringify(
            {
              alias: this.alias,
              fingerprint: this.fingerprint,
              history: this.history.slice(0, 50)
            },
            null,
            2
          )
          try {
            await fs.mkdir(this.opts.dir, { recursive: true })
            const file = this.persistFile()
            const tmp = `${file}.tmp`
            await fs.writeFile(tmp, payload, 'utf8')
            await fs.rename(tmp, file)
          } catch {
            /* best effort */
          }
        }
      } finally {
        this.persistSaving = false
      }
    })()
  }

  private withReceiveLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.receiveLock.then(fn, fn)
    this.receiveLock = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private sendRemoteCancel(handle: SendHandle): void {
    if (handle.cancelSent || !handle.sessionId || !handle.baseUrl) return
    handle.cancelSent = true
    void httpRequestJson(
      'POST',
      `${handle.baseUrl}/api/localsend/v2/cancel?sessionId=${encodeURIComponent(handle.sessionId)}`,
      undefined,
      3000
    ).catch(() => undefined)
  }

  private info(): Record<string, unknown> {
    return {
      alias: this.alias,
      version: PROTOCOL_VERSION,
      deviceModel: platformModel(),
      deviceType: 'desktop',
      fingerprint: this.fingerprint,
      port: SHARE_PORT,
      protocol: 'http',
      download: false
    }
  }

  /** Info shape returned by /register and /info per the protocol spec. */
  private responseInfo(): Record<string, unknown> {
    return {
      alias: this.alias,
      version: PROTOCOL_VERSION,
      deviceModel: platformModel(),
      deviceType: 'desktop',
      fingerprint: this.fingerprint,
      download: false
    }
  }

  state(): ShareState {
    return {
      running: this.running,
      error: this.error,
      alias: this.alias,
      fingerprint: this.fingerprint,
      port: SHARE_PORT,
      ips: localIps(),
      devices: [...this.devices.values()]
        .filter((d) => Date.now() - d.lastSeen < DEVICE_TTL_MS)
        .sort((a, b) => b.lastSeen - a.lastSeen),
      incoming: this.pendingPrompt?.incoming ?? null,
      transfers: [...this.transfers.values()]
        .filter((t) => !TERMINAL.has(t.status))
        .sort((a, b) => b.startedAt - a.startedAt),
      history: this.history.slice(0, 50)
    }
  }

  private emit(force = false): void {
    const now = Date.now()
    if (!force && now - this.lastEmit < 120) return
    this.lastEmit = now
    try {
      this.opts.emit(this.state())
    } catch {
      /* renderer not ready yet */
    }
  }

  async start(): Promise<void> {
    if (this.running) return
    this.error = undefined
    this.server = http.createServer((req, res) => {
      void this.handleHttp(req, res).catch((err) => {
        console.error('[share] request failed', err)
        if (!res.headersSent) sendEmpty(res, 500)
      })
    })
    await new Promise<void>((resolve) => {
      this.server!.once('error', (err: NodeJS.ErrnoException) => {
        this.error =
          err.code === 'EADDRINUSE'
            ? `Port ${SHARE_PORT} is already in use (another Pulse or LocalSend instance?)`
            : err.message
        this.running = false
        this.emit(true)
        resolve()
      })
      this.server!.listen(SHARE_PORT, '0.0.0.0', () => {
        this.running = true
        this.emit(true)
        resolve()
      })
    })
    if (!this.running) return
    this.startUdp()
    this.announce()
    if (this.announceTimer) clearInterval(this.announceTimer)
    this.announceTimer = setInterval(() => {
      const before = this.devices.size
      const now = Date.now()
      for (const [id, d] of this.devices) {
        if (now - d.lastSeen >= DEVICE_TTL_MS) this.devices.delete(id)
      }
      if (this.devices.size !== before) this.emit(true)
      this.announce()
    }, 5000)
  }

  private startUdp(): void {
    try {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      this.udp = socket
      socket.on('message', (msg, rinfo) => this.onUdpMessage(msg, rinfo))
      socket.on('error', (err) => console.error('[share] udp error', err))
      socket.bind(SHARE_PORT, () => {
        try {
          socket.setBroadcast(true)
        } catch {
          /* ignore */
        }
        try {
          socket.addMembership(MULTICAST)
        } catch (err) {
          console.error('[share] multicast join failed', err)
        }
        this.announce()
      })
    } catch (err) {
      console.error('[share] udp start failed', err)
    }
  }

  async stop(): Promise<void> {
    if (this.announceTimer) clearInterval(this.announceTimer)
    this.announceTimer = null
    if (this.pendingPrompt) {
      clearTimeout(this.pendingPrompt.timer)
      this.pendingPrompt.resolve(false)
      this.pendingPrompt = null
    }
    for (const handle of this.sendHandles.values()) {
      handle.canceled = true
      handle.stream?.destroy()
      handle.req?.destroy()
    }
    this.sendHandles.clear()
    try {
      this.udp?.close()
    } catch {
      /* ignore */
    }
    this.udp = null
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve()
      this.server.close(() => resolve())
      // Do not hang shutdown on keep-alive sockets.
      setTimeout(resolve, 500)
    })
    this.server = null
    this.running = false
  }

  // ------------------------------------------------------------ discovery

  private upsertDevice(info: Record<string, any>, ip: string): ShareDevice | null {
    const fingerprint = typeof info.fingerprint === 'string' ? info.fingerprint : ''
    if (!fingerprint || fingerprint === this.fingerprint || !ip) return null
    const id = `${fingerprint}@${ip}`
    const device: ShareDevice = {
      id,
      alias: typeof info.alias === 'string' && info.alias.trim() ? info.alias.trim().slice(0, 60) : 'Unknown device',
      deviceModel: typeof info.deviceModel === 'string' ? info.deviceModel : null,
      deviceType: typeof info.deviceType === 'string' ? info.deviceType : null,
      fingerprint,
      ip,
      port: typeof info.port === 'number' ? info.port : SHARE_PORT,
      protocol: info.protocol === 'https' ? 'https' : 'http',
      lastSeen: Date.now()
    }
    this.devices.set(id, device)
    this.emit(true)
    return device
  }

  private announce(): void {
    if (!this.udp) return
    const payload = Buffer.from(JSON.stringify({ ...this.info(), announce: true }), 'utf8')
    const targets = new Set<string>([MULTICAST, '255.255.255.255', ...subnetBroadcasts()])
    for (const target of targets) {
      try {
        this.udp.send(payload, SHARE_PORT, target, () => undefined)
      } catch {
        /* ignore per-target failures */
      }
    }
  }

  discover(): void {
    this.announce()
  }

  private onUdpMessage(msg: Buffer, rinfo: dgram.RemoteInfo): void {
    let info: Record<string, any>
    try {
      info = JSON.parse(msg.toString('utf8')) as Record<string, any>
    } catch {
      return
    }
    if (typeof info.fingerprint !== 'string' || info.fingerprint === this.fingerprint) return
    this.upsertDevice(info, rinfo.address)
    if (info.announce === true) {
      const port = typeof info.port === 'number' ? info.port : SHARE_PORT
      const protocol = info.protocol === 'https' ? 'https' : 'http'
      // Primary: HTTP register to the announcer.
      void httpRequestJson(
        'POST',
        `${protocol}://${rinfo.address}:${port}/api/localsend/v2/register`,
        this.info(),
        2500
      ).catch(() => undefined)
      // Fallback: UDP reply.
      if (this.udp) {
        const reply = Buffer.from(
          JSON.stringify({ ...this.info(), announce: false }),
          'utf8'
        )
        try {
          this.udp.send(reply, SHARE_PORT, rinfo.address, () => undefined)
        } catch {
          /* ignore */
        }
      }
    }
  }

  async probeIp(ipRaw: string): Promise<boolean> {
    const ip = ipRaw.trim().replace(/^https?:\/\//, '').split(/[:/]/)[0]
    if (!/^[a-zA-Z0-9.\-]+$/.test(ip)) return false
    try {
      const { status, json } = await httpRequestJson(
        'POST',
        `http://${ip}:${SHARE_PORT}/api/localsend/v2/register`,
        this.info(),
        4000
      )
      if (status !== 200) return false
      const device = this.upsertDevice({ ...json, port: SHARE_PORT, protocol: 'http' }, ip)
      return device !== null
    } catch {
      return false
    }
  }

  // ------------------------------------------------------------ receiving

  private finishTransfer(transfer: ShareTransfer, status: ShareTransfer['status'], error?: string): void {
    if (TERMINAL.has(transfer.status)) return
    transfer.status = status
    transfer.finishedAt = Date.now()
    if (error) transfer.error = error
    this.transfers.delete(transfer.id)
    this.history = [transfer, ...this.history.filter((h) => h.id !== transfer.id)].slice(0, 50)
    this.savePersist()
    this.emit(true)
  }

  /** Resolve the pending incoming prompt; false when nothing is pending. */
  respond(promptId: string, accept: boolean): boolean {
    if (!this.pendingPrompt || this.pendingPrompt.incoming.promptId !== promptId) return false
    clearTimeout(this.pendingPrompt.timer)
    const resolve = this.pendingPrompt.resolve
    this.pendingPrompt = null
    resolve(accept)
    this.emit(true)
    return true
  }

  private waitForAccept(incoming: ShareIncoming): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingPrompt?.incoming.promptId === incoming.promptId) {
          this.pendingPrompt = null
          resolve(false)
          this.emit(true)
        }
      }, PROMPT_TIMEOUT_MS)
      this.pendingPrompt = { incoming, resolve, timer }
      this.emit(true)
      this.opts.bringToFront()
    })
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://localhost')
    const path = url.pathname
    const method = req.method || 'GET'
    const base = '/api/localsend/v2'

    if (method === 'GET' && path === `${base}/info`) {
      sendJson(res, 200, this.responseInfo())
      return
    }

    if (method === 'POST' && path === `${base}/register`) {
      const body = await readJson(req).catch(() => ({}))
      this.upsertDevice(body, remoteIp(req))
      sendJson(res, 200, this.responseInfo())
      return
    }

    if (method === 'POST' && path === `${base}/prepare-upload`) {
      await this.handlePrepareUpload(req, res)
      return
    }

    if (method === 'POST' && path === `${base}/upload`) {
      await this.handleUpload(req, res, url)
      return
    }

    if (method === 'POST' && path === `${base}/cancel`) {
      const sessionId = url.searchParams.get('sessionId') || ''
      const session = this.sessions.get(sessionId)
      if (session) {
        session.canceled = true
        this.sessions.delete(sessionId)
        const transfer = this.transfers.get(session.transferId)
        if (transfer) this.finishTransfer(transfer, 'canceled', 'Canceled by sender')
      }
      sendEmpty(res, 200)
      return
    }

    // Download (reverse) API is not advertised (download:false).
    sendEmpty(res, 404)
  }

  private async handlePrepareUpload(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    let body: Record<string, any>
    try {
      body = await readJson(req)
    } catch {
      sendEmpty(res, 400)
      return
    }
    const info = (body.info || {}) as Record<string, any>
    const filesObj = (body.files || {}) as Record<string, any>
    const files: ShareFileMeta[] = Object.values(filesObj)
      .filter((f) => f && typeof f === 'object')
      .map((f: any) => {
        const size = typeof f.size === 'number' ? f.size : Number.NaN
        return {
          id: String(f.id || ''),
          fileName: sanitizeFileName(String(f.fileName || 'file')),
          size: Number.isFinite(size) && size >= 0 ? Math.floor(size) : Number.NaN,
          fileType: typeof f.fileType === 'string' ? f.fileType : 'application/octet-stream',
          sha256: typeof f.sha256 === 'string' ? f.sha256.toLowerCase() : null,
          modified: typeof f.metadata?.modified === 'string' ? f.metadata.modified : null
        }
      })
      .filter((f) => f.id && Number.isFinite(f.size) && f.size >= 0)
    const totalSize = files.reduce((sum, f) => sum + f.size, 0)
    const fingerprint = typeof info.fingerprint === 'string' ? info.fingerprint : ''
    if (!files.length || !Number.isFinite(totalSize) || !fingerprint || fingerprint === this.fingerprint) {
      sendEmpty(res, 400)
      return
    }
    if (this.pendingPrompt) {
      sendEmpty(res, 409)
      return
    }

    const transferId = randomUUID()
    const incoming: ShareIncoming = {
      promptId: randomUUID(),
      fromAlias:
        typeof info.alias === 'string' && info.alias.trim()
          ? info.alias.trim().slice(0, 60)
          : 'Unknown device',
      fromFingerprint: fingerprint,
      ip: remoteIp(req),
      files,
      totalSize,
      receivedAt: Date.now()
    }
    const transfer: ShareTransfer = {
      id: transferId,
      direction: 'receive',
      peerAlias: incoming.fromAlias,
      peerIp: incoming.ip,
      fileNames: files.map((f) => f.fileName),
      totalSize: incoming.totalSize,
      doneBytes: 0,
      status: 'waiting',
      startedAt: Date.now()
    }
    this.transfers.set(transferId, transfer)
    this.emit(true)

    const accepted = await this.waitForAccept(incoming)
    if (!accepted) {
      this.finishTransfer(transfer, 'rejected')
      sendEmpty(res, 403)
      return
    }

    const sessionId = randomUUID()
    const tokens = new Map<string, string>()
    const tokenObj: Record<string, string> = {}
    for (const file of files) {
      const token = randomUUID()
      tokens.set(file.id, token)
      tokenObj[file.id] = token
    }
    const dir = join(this.opts.dir, 'share-staging', sessionId)
    await fs.mkdir(dir, { recursive: true })
    this.sessions.set(sessionId, {
      id: sessionId,
      peerIp: incoming.ip,
      peerAlias: incoming.fromAlias,
      transferId,
      tokens,
      files,
      dir,
      received: 0,
      doneBytes: 0,
      completed: new Set(),
      canceled: false
    })
    transfer.status = 'transferring'
    this.emit(true)
    sendJson(res, 200, { sessionId, files: tokenObj })
  }

  private async handleUpload(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL
  ): Promise<void> {
    const sessionId = url.searchParams.get('sessionId') || ''
    const fileId = url.searchParams.get('fileId') || ''
    const token = url.searchParams.get('token') || ''
    const session = this.sessions.get(sessionId)
    if (!session || session.tokens.get(fileId) !== token || session.peerIp !== remoteIp(req)) {
      sendEmpty(res, 403)
      return
    }
    const meta = session.files.find((f) => f.id === fileId)
    if (!meta) {
      sendEmpty(res, 400)
      return
    }
    if (session.completed.has(fileId)) {
      sendEmpty(res, 409)
      return
    }
    const transfer = this.transfers.get(session.transferId)
    const fileIndex = Math.max(0, session.files.indexOf(meta))
    const stagedPath = join(session.dir, `${fileIndex}-${randomUUID()}.part`)
    const hash = createHash('sha256')
    let received = 0
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length
        hash.update(chunk)
        callback(null, chunk)
      }
    })
    try {
      await pipeline(req, counter, createWriteStream(stagedPath))
    } catch (err) {
      await fs.unlink(stagedPath).catch(() => undefined)
      if (!session.canceled && transfer) {
        this.finishTransfer(transfer, 'failed', (err as Error)?.message || 'Transfer interrupted')
      }
      if (!res.headersSent) sendEmpty(res, 500)
      return
    }

    if (session.canceled) {
      await fs.unlink(stagedPath).catch(() => undefined)
      if (!res.headersSent) sendEmpty(res, 403)
      return
    }
    const digest = hash.digest('hex')
    if ((meta.size > 0 && received !== meta.size) || (meta.sha256 && digest !== meta.sha256)) {
      await fs.unlink(stagedPath).catch(() => undefined)
      if (transfer) this.finishTransfer(transfer, 'failed', 'Checksum mismatch')
      sendEmpty(res, 422)
      return
    }

    try {
      await this.withReceiveLock(async () => {
        if (session.canceled) {
          await fs.unlink(stagedPath).catch(() => undefined)
          return
        }
        if (session.completed.has(fileId)) {
          await fs.unlink(stagedPath).catch(() => undefined)
          return
        }
        const downloadsDir = this.opts.downloadsDir()
        await fs.mkdir(downloadsDir, { recursive: true })
        const finalPath = await uniquePath(downloadsDir, sanitizeFileName(meta.fileName))
        try {
          await fs.rename(stagedPath, finalPath)
        } catch {
          await fs.copyFile(stagedPath, finalPath)
          await fs.unlink(stagedPath).catch(() => undefined)
        }
        if (meta.modified) {
          const when = new Date(meta.modified)
          if (!Number.isNaN(when.getTime())) {
            await fs.utimes(finalPath, when, when).catch(() => undefined)
          }
        }
        session.completed.add(fileId)
        session.received++
        session.doneBytes += received
        session.firstPath ||= finalPath
        if (transfer) {
          transfer.doneBytes = Math.min(transfer.totalSize, session.doneBytes)
          transfer.localPath = session.firstPath
          this.emit(true)
          if (session.received >= session.tokens.size) {
            this.sessions.delete(session.id)
            void fs.rm(session.dir, { recursive: true, force: true }).catch(() => undefined)
            transfer.doneBytes = transfer.totalSize
            this.finishTransfer(transfer, 'completed')
            this.opts.notify(
              'success',
              filesSummary(transfer.fileNames) + ` received from ${transfer.peerAlias}`
            )
          }
        }
      })
    } catch (err) {
      await fs.unlink(stagedPath).catch(() => undefined)
      if (!session.canceled && transfer) {
        this.finishTransfer(transfer, 'failed', (err as Error)?.message || 'Could not save received file')
      }
      if (!res.headersSent) sendEmpty(res, 500)
      return
    }
    if (session.canceled) {
      if (!res.headersSent) sendEmpty(res, 403)
      return
    }
    sendEmpty(res, 200)
  }

  // ------------------------------------------------------------ sending

  async sendFiles(deviceId: string, paths: string[]): Promise<void> {
    const device = this.devices.get(deviceId)
    if (!device) throw new Error('Device is no longer nearby. Refresh and try again.')
    const valid: string[] = []
    for (const p of paths) {
      try {
        const stat = await fs.stat(p)
        if (stat.isFile()) valid.push(p)
      } catch {
        /* skip missing paths */
      }
    }
    if (!valid.length) throw new Error('Choose at least one file to send.')

    const id = randomUUID()
    const transfer: ShareTransfer = {
      id,
      direction: 'send',
      peerAlias: device.alias,
      peerIp: device.ip,
      fileNames: valid.map((p) => basename(p)),
      totalSize: 0,
      doneBytes: 0,
      status: 'preparing',
      startedAt: Date.now()
    }
    this.transfers.set(id, transfer)
    this.emit(true)
    const handle: SendHandle = { canceled: false }
    this.sendHandles.set(id, handle)

    const base = `${device.protocol === 'https' ? 'https' : 'http'}://${device.ip}:${device.port}`
    let sessionId: string | undefined
    try {
      const filesObj: Record<string, ShareFileMeta> = {}
      const metas: { meta: ShareFileMeta; path: string }[] = []
      for (const p of valid) {
        if (handle.canceled) throw new Error('Canceled')
        const stat = await fs.stat(p)
        const meta: ShareFileMeta = {
          id: randomUUID(),
          fileName: basename(p),
          size: stat.size,
          fileType: mimeFor(p),
          sha256: await sha256File(p),
          modified: stat.mtime.toISOString()
        }
        filesObj[meta.id] = meta
        metas.push({ meta, path: p })
        transfer.totalSize += stat.size
      }
      transfer.status = 'waiting'
      this.emit(true)

      const prepared = await httpRequestJson(
        'POST',
        `${base}/api/localsend/v2/prepare-upload`,
        { info: this.info(), files: filesObj },
        105_000,
        (req) => {
          handle.req = req
        }
      )
      if (prepared.status === 403) {
        this.finishTransfer(transfer, 'rejected')
        return
      }
      if (prepared.status !== 200) {
        throw new Error(`Receiver responded ${prepared.status}`)
      }
      sessionId = String(prepared.json.sessionId || '')
      const tokens = (prepared.json.files || {}) as Record<string, string>
      handle.sessionId = sessionId
      handle.baseUrl = base
      if (handle.canceled) throw new Error('Canceled')
      transfer.status = 'transferring'
      this.emit(true)

      let completedBytes = 0
      for (const { meta, path } of metas) {
        const token = tokens[meta.id]
        if (!token) continue
        if (handle.canceled) throw new Error('Canceled')
        await this.uploadOne(base, sessionId, meta, token, path, transfer, handle, completedBytes)
        completedBytes += meta.size
        transfer.doneBytes = completedBytes
        this.emit(true)
      }
      if (handle.canceled) throw new Error('Canceled')
      this.finishTransfer(transfer, 'completed')
      this.opts.notify('success', `${filesSummary(transfer.fileNames)} sent to ${device.alias}`)
    } catch (err) {
      const message = (err as Error)?.message || 'Send failed'
      this.sendRemoteCancel(handle)
      if (handle.canceled || message === 'Canceled') {
        this.finishTransfer(transfer, 'canceled', 'Canceled')
      } else {
        this.finishTransfer(transfer, 'failed', message)
      }
    } finally {
      this.sendHandles.delete(id)
      this.emit(true)
    }
  }

  private uploadOne(
    base: string,
    sessionId: string,
    meta: ShareFileMeta,
    token: string,
    path: string,
    transfer: ShareTransfer,
    handle: SendHandle,
    completedBytes: number
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const url = new URL(`${base}/api/localsend/v2/upload`)
      url.searchParams.set('sessionId', sessionId)
      url.searchParams.set('fileId', meta.id)
      url.searchParams.set('token', token)
      const lib = url.protocol === 'https:' ? https : http
      const req = lib.request(
        {
          method: 'POST',
          hostname: url.hostname,
          port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
          path: `${url.pathname}${url.search}`,
          protocol: url.protocol,
          rejectUnauthorized: false,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': meta.size
          }
        },
        (res) => {
          res.resume()
          res.on('end', () => {
            handle.req = undefined
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) resolve()
            else reject(new Error(`Upload failed (${res.statusCode || 0})`))
          })
        }
      )
      handle.req = req
      req.setTimeout(600_000, () => req.destroy(new Error('Upload timed out')))
      const stream = createReadStream(path)
      handle.stream = stream
      let sent = 0
      let lastProgress = 0
      const self = this
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          sent += chunk.length
          const now = Date.now()
          if (now - lastProgress > 150) {
            lastProgress = now
            transfer.doneBytes = Math.min(transfer.totalSize, completedBytes + sent)
            self.emit()
          }
          callback(null, chunk)
        }
      })
      stream.on('error', (err) => req.destroy(err))
      req.on('error', (err) => reject(err))
      stream.pipe(counter).pipe(req)
    })
  }

  cancelTransfer(transferId: string): void {
    const transfer = this.transfers.get(transferId)
    if (!transfer) return
    const handle = this.sendHandles.get(transferId)
    if (handle) {
      handle.canceled = true
      handle.stream?.destroy()
      handle.req?.destroy()
      this.sendRemoteCancel(handle)
      this.finishTransfer(transfer, 'canceled', 'Canceled')
      return
    }
    // Receiving transfer: cancel its session.
    for (const [sid, session] of this.sessions) {
      if (session.transferId === transferId) {
        session.canceled = true
        this.sessions.delete(sid)
        void fs.rm(session.dir, { recursive: true, force: true }).catch(() => undefined)
      }
    }
    this.finishTransfer(transfer, 'canceled', 'Canceled')
  }

  setAlias(alias: string): void {
    const clean = alias.trim().slice(0, 40)
    this.alias = clean || this.defaultAlias()
    this.savePersist()
    this.announce()
    this.emit(true)
  }

  async receivedDir(): Promise<string> {
    const dir = this.opts.downloadsDir()
    await fs.mkdir(dir, { recursive: true })
    return dir
  }
}

function filesSummary(names: string[]): string {
  if (names.length === 1) return `"${names[0]}"`
  if (names.length === 2) return `"${names[0]}" and "${names[1]}"`
  return `${names.length} files`
}

export async function statPickedFiles(paths: string[]): Promise<SharePickedFile[]> {
  const out: SharePickedFile[] = []
  for (const p of paths) {
    try {
      const stat = await fs.stat(p)
      if (stat.isFile()) out.push({ path: p, name: basename(p), size: stat.size })
    } catch {
      /* skip */
    }
  }
  return out
}
