import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { app, shell, type BrowserWindow } from 'electron'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import type { BrowserCookie, BrowserStatus, DownloadTask } from '@shared/types'
import type { DownloadManager } from './manager'
import { isYoutubeUrl } from './util'
import { cleanLmsCaptureMeta, type LmsCaptureMeta } from './lms/capture'

/**
 * Localhost bridge used by the Pulse browser extensions.
 *
 * The server binds to 127.0.0.1 only and rejects every WebSocket handshake
 * whose Origin is not a browser extension origin: chrome-extension:// for
 * Chrome and Edge, or moz-extension:// for Firefox.
 *
 * Chrome Web Store packages cannot include a manifest "key" field, and Chrome
 * assigns the extension ID at install time. The handshake therefore accepts a
 * valid chrome-extension origin and checks that the hello message's runtime
 * ID matches that origin. Firefox assigns a random UUID per profile, so any
 * moz-extension origin is accepted at handshake time, but the hello message
 * must then declare the fixed Gecko add-on ID from manifest.firefox.json
 * (runtime.id returns that ID in Firefox). Web pages cannot use either
 * extension scheme, and the Host header must still point at the local bridge
 * port.
 */

const PORTS = [19527, 19528, 19529, 19530]
const PROTOCOL = 1
const MAX_CLIENTS = 8
const MAX_PAYLOAD = 1024 * 1024
const HELLO_TIMEOUT = 6000
const MAX_ADDS_PER_MINUTE = 300
const MAX_MESSAGES_PER_WINDOW = 300
const MESSAGE_WINDOW = 10_000
const MAX_BATCH = 200
const MAX_URL_LENGTH = 4096
const MAX_COOKIE_LENGTH = 16 * 1024
const MAX_COOKIE_JAR_ENTRIES = 200
const MAX_COOKIE_VALUE_LENGTH = 4096
const MAX_REFERRER_LENGTH = 2048
const MAX_UA_LENGTH = 512

const CHROME_EXTENSION_ORIGIN = /^chrome-extension:\/\/([a-p]{32})$/
const MOZ_EXTENSION_ORIGIN =
  /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Fixed add-on ID from extension/manifest.firefox.json. */
const FIREFOX_EXTENSION_ID = 'pulse@pulse-download-manager'

interface ClientState {
  ws: WebSocket
  ready: boolean
  firefox: boolean
  extensionId: string
  hello: NodeJS.Timeout
  adds: number[]
  messages: number[]
}

interface BridgeOptions {
  manager: DownloadManager
  getWindow: () => BrowserWindow | null
  onStatus: (status: BrowserStatus) => void
  onAdded: (tasks: DownloadTask[]) => void
}

interface AddResult {
  ok: boolean
  id?: string
  name?: string
  error?: string
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max)
}

function cleanUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw || raw.length > MAX_URL_LENGTH) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

function cleanReferrer(value: unknown): string {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw || raw.length > MAX_REFERRER_LENGTH) return ''
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.toString()
  } catch {
    return ''
  }
}

function cleanFileName(value: unknown): string {
  const raw = cleanText(value, 240)
  const base = raw.split(/[\\/]/).pop() || ''
  const name = base.replace(/[<>:"|?*]/g, '').trim().replace(/^\.+$/, '')
  return name.slice(0, 180)
}

function cleanCookie(value: unknown): string {
  if (typeof value !== 'string') return ''
  const cookie = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!cookie || cookie.length > MAX_COOKIE_LENGTH) return ''
  return cookie
}

/**
 * Validates the structured cookie jar a browser extension sends for a YouTube
 * task. Entries are kept on the task and turned into a yt-dlp cookie file by
 * the YouTube engine, so names and values must survive the Netscape
 * cookies.txt format: no tabs, newlines or semicolons.
 */
function cleanCookieJar(value: unknown): BrowserCookie[] {
  if (!Array.isArray(value)) return []
  const jar: BrowserCookie[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (jar.length >= MAX_COOKIE_JAR_ENTRIES) break
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as Record<string, unknown>
    const name = cleanText(entry.name, 128)
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) continue
    const cookieValue =
      typeof entry.value === 'string'
        ? entry.value.replace(/[\u0000-\u001f\u007f;\t]/g, '').trim()
        : ''
    if (cookieValue.length > MAX_COOKIE_VALUE_LENGTH) continue
    const domain = cleanText(entry.domain, 253).toLowerCase()
    if (!/^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) continue
    const path = cleanText(entry.path, 256)
    const safePath = path.startsWith('/') ? path : '/'
    const key = `${domain}\t${safePath}\t${name}`
    if (seen.has(key)) continue
    seen.add(key)
    const expiresRaw = Number(entry.expires)
    const expires =
      Number.isFinite(expiresRaw) && expiresRaw > 0 ? Math.floor(expiresRaw) : 0
    const sameSite = cleanText(entry.sameSite, 32).toLowerCase()
    jar.push({
      name,
      value: cookieValue,
      domain,
      path: safePath,
      expires,
      httpOnly: entry.httpOnly === true,
      secure: entry.secure === true,
      sameSite:
        sameSite === 'lax' || sameSite === 'strict' || sameSite === 'no_restriction'
          ? sameSite
          : undefined
    })
  }
  return jar
}

function extractExt(nameOrUrl: string): string {
  if (!nameOrUrl) return ''
  let path = nameOrUrl
  try {
    if (/^https?:\/\//i.test(nameOrUrl)) path = new URL(nameOrUrl).pathname
  } catch {
    /* fallback to raw text */
  }
  const base = path.split(/[\\/]/).pop() || ''
  const clean = base.split(/[?#]/)[0]
  const dot = clean.lastIndexOf('.')
  if (dot <= 0 || dot >= clean.length - 1) return ''
  const ext = clean.slice(dot + 1).toLowerCase()
  return /^[a-z0-9]{1,12}$/.test(ext) ? ext : ''
}

function normalizeAutoStartExts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(
    raw
      .map((x) => String(x || '').trim().toLowerCase().replace(/^\.+/, ''))
      .filter((x) => /^[a-z0-9]{1,12}$/.test(x))
  )].slice(0, 40)
}

function cleanUserAgent(value: unknown): string {
  if (typeof value !== 'string') return ''
  const ua = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!ua || ua.length > MAX_UA_LENGTH) return ''
  return ua
}

function shortError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Request failed'
}

export function resolveExtensionPath(): string {
  const candidates = [
    app.isPackaged ? join(process.resourcesPath, 'extension') : join(app.getAppPath(), 'extension'),
    join(app.getAppPath(), 'extension'),
    join(__dirname, '../../extension')
  ]
  return candidates.find((dir) => existsSync(join(dir, 'manifest.json'))) || candidates[0]
}

export interface FirefoxExtensionInfo {
  path: string
  available: boolean
}

/**
 * Firefox cannot load the Chrome manifest as-is, and packaged app resources are
 * read-only. Stage a copy in userData with the Firefox manifest in place so the
 * Settings button opens a folder that about:debugging can load directly.
 */
export function prepareFirefoxExtension(): FirefoxExtensionInfo {
  const source = resolveExtensionPath()
  const manifestSource = join(source, 'manifest.firefox.json')
  const target = join(app.getPath('userData'), 'firefox-extension')
  try {
    if (!existsSync(manifestSource)) return { path: target, available: false }
    const manifest = readFileSync(manifestSource, 'utf8')
    JSON.parse(manifest)
    mkdirSync(target, { recursive: true })
    cpSync(source, target, { recursive: true, force: true })
    writeFileSync(join(target, 'manifest.json'), manifest, 'utf8')
    return { path: target, available: true }
  } catch {
    return { path: target, available: false }
  }
}

export class BrowserBridge {
  private readonly manager: DownloadManager
  private readonly getWindow: () => BrowserWindow | null
  private readonly onStatus: (status: BrowserStatus) => void
  private readonly onAdded: (tasks: DownloadTask[]) => void
  private readonly extensionPath: string
  private firefoxExtension: FirefoxExtensionInfo
  private server: WebSocketServer | null = null
  private clients = new Map<WebSocket, ClientState>()
  private ticker: NodeJS.Timeout | null = null
  private enabled: boolean
  private starting = false
  private port = 0
  private error: string | undefined

  constructor(options: BridgeOptions, enabled: boolean) {
    this.manager = options.manager
    this.getWindow = options.getWindow
    this.onStatus = options.onStatus
    this.onAdded = options.onAdded
    this.extensionPath = resolveExtensionPath()
    this.firefoxExtension = prepareFirefoxExtension()
    this.enabled = enabled
  }

  status(): BrowserStatus {
    return {
      enabled: this.enabled,
      running: !!this.server,
      port: this.port,
      clients: this.clients.size,
      extensionPath: this.extensionPath,
      firefoxExtensionPath: this.firefoxExtension.path,
      firefoxExtensionAvailable: this.firefoxExtension.available,
      error: this.error
    }
  }

  async start(): Promise<void> {
    if (!this.enabled || this.server || this.starting) return
    this.starting = true
    this.error = undefined
    for (const port of PORTS) {
      try {
        const server = await this.listen(port)
        this.server = server
        this.port = port
        server.on('connection', (ws, req) => this.handleConnection(ws, req))
        this.startTicker()
        break
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code !== 'EADDRINUSE') {
          this.error = shortError(err)
          break
        }
      }
    }
    if (!this.server && !this.error) {
      this.error = 'No free port between 19527 and 19530'
    }
    this.starting = false
    this.emitStatus()
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (this.enabled === enabled) {
      this.emitStatus()
      return
    }
    this.enabled = enabled
    if (enabled) await this.start()
    else this.stop()
  }

  stop(): void {
    this.stopTicker()
    for (const [ws] of this.clients) {
      try {
        ws.close(1001, 'Pulse bridge stopped')
      } catch {
        /* ignore */
      }
    }
    this.clients.clear()
    const server = this.server
    this.server = null
    this.port = 0
    if (server) {
      try {
        server.close()
      } catch {
        /* ignore */
      }
    }
    this.emitStatus()
  }

  async openFolder(): Promise<void> {
    if (!existsSync(this.extensionPath)) throw new Error('The extension folder is missing')
    const result = await shell.openPath(this.extensionPath)
    if (result) throw new Error(result)
  }

  async openFirefoxFolder(): Promise<void> {
    this.firefoxExtension = prepareFirefoxExtension()
    if (!this.firefoxExtension.available) {
      throw new Error('The Firefox extension files are missing')
    }
    const result = await shell.openPath(this.firefoxExtension.path)
    if (result) throw new Error(result)
    this.emitStatus()
  }

  dispose(): void {
    this.stop()
  }

  private listen(port: number): Promise<WebSocketServer> {
    return new Promise((resolve, reject) => {
      const server = new WebSocketServer({
        host: '127.0.0.1',
        port,
        maxPayload: MAX_PAYLOAD,
        perMessageDeflate: false,
        verifyClient: (info: { origin: string; secure: boolean; req: IncomingMessage }) =>
          this.verifyOrigin(info.req, port)
      })

      let settled = false
      let timer: NodeJS.Timeout
      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        server.removeListener('listening', onListening)
        server.removeListener('error', onError)
        fn()
      }
      const onListening = (): void => {
        finish(() => {
          server.on('error', (err) => {
            this.error = shortError(err)
            this.emitStatus()
          })
          resolve(server)
        })
      }
      const onError = (err: Error): void => {
        finish(() => {
          try {
            server.close()
          } catch {
            /* ignore */
          }
          reject(err)
        })
      }
      timer = setTimeout(() => {
        onError(new Error('Timed out starting the browser bridge'))
      }, 4000)

      server.once('listening', onListening)
      server.once('error', onError)
    })
  }

  private verifyOrigin(req: IncomingMessage, port: number): boolean {
    const origin = String(req.headers.origin || '')
    const chromeMatch = CHROME_EXTENSION_ORIGIN.exec(origin)
    if (!chromeMatch && !MOZ_EXTENSION_ORIGIN.test(origin)) return false
    const host = String(req.headers.host || '').toLowerCase()
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    if (this.clients.size >= MAX_CLIENTS) {
      ws.close(1013, 'Too many connections')
      return
    }
    const origin = String(req.headers.origin || '')
    const chromeMatch = CHROME_EXTENSION_ORIGIN.exec(origin)
    const state: ClientState = {
      ws,
      ready: false,
      firefox: !chromeMatch,
      extensionId: chromeMatch ? chromeMatch[1] : '',
      adds: [],
      messages: [],
      hello: setTimeout(() => {
        if (!state.ready) ws.close(1008, 'Hello timeout')
      }, HELLO_TIMEOUT)
    }
    this.clients.set(ws, state)

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) return
      void this.handleMessage(state, data.toString())
    })
    ws.on('close', () => {
      clearTimeout(state.hello)
      this.clients.delete(ws)
      this.emitStatus()
    })
    ws.on('error', () => {
      /* the close event cleans up */
    })
    this.emitStatus()
  }

  private async handleMessage(state: ClientState, raw: string): Promise<void> {
    const now = Date.now()
    state.messages = state.messages.filter((t) => now - t < MESSAGE_WINDOW)
    state.messages.push(now)
    if (state.messages.length > MAX_MESSAGES_PER_WINDOW) {
      state.ws.close(1008, 'Too many messages')
      return
    }

    let message: Record<string, unknown>
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      message = parsed as Record<string, unknown>
    } catch {
      return
    }
    if (typeof message.type !== 'string') return
    const requestId = typeof message.requestId === 'string' ? message.requestId : undefined

    if (!state.ready) {
      if (message.type !== 'hello') {
        this.respond(state.ws, {
          type: 'error',
          requestId,
          message: 'Say hello before sending requests'
        })
        state.ws.close(1008, 'Hello required')
        return
      }
      if (Number(message.protocol) !== PROTOCOL) {
        this.respond(state.ws, {
          type: 'error',
          requestId,
          message: 'The extension and Pulse versions are not compatible. Update both.'
        })
        state.ws.close(1008, 'Protocol mismatch')
        return
      }
      const version = cleanText(message.version, 32)
      if (!/^\d+\.\d+\.\d+/.test(version)) {
        this.respond(state.ws, {
          type: 'error',
          requestId,
          message: 'Invalid extension version'
        })
        state.ws.close(1008, 'Invalid version')
        return
      }
      const declaredBrowser = cleanText(message.browser, 32)
      const declaredId = cleanText(message.extensionId, 128)
      const invalidIdentity = state.firefox
        ? declaredBrowser !== 'firefox' || declaredId !== FIREFOX_EXTENSION_ID
        : declaredBrowser === 'firefox' ||
          (declaredId !== '' && declaredId !== state.extensionId)
      if (invalidIdentity) {
        this.respond(state.ws, {
          type: 'error',
          requestId,
          message: 'Invalid extension identity'
        })
        state.ws.close(1008, 'Invalid identity')
        return
      }
      state.ready = true
      clearTimeout(state.hello)
      this.respond(state.ws, {
        type: 'welcome',
        protocol: PROTOCOL,
        appVersion: app.getVersion(),
        port: this.port
      })
      this.emitStatus()
      return
    }

    switch (message.type) {
      case 'add': {
        if (!this.allowAdd(state)) {
          this.respond(state.ws, {
            type: 'error',
            requestId,
            message: 'Too many download requests. Wait a moment and try again.'
          })
          return
        }
        // Course capture metadata is optional; when present it must be a
        // recognized LMS page plus a valid HLS or MP4 stream, otherwise the
        // request is rejected instead of silently falling back.
        let lmsMeta: LmsCaptureMeta | null = null
        if (message.lms !== undefined) {
          lmsMeta = cleanLmsCaptureMeta(message.lms)
          if (!lmsMeta) {
            this.respond(state.ws, {
              type: 'error',
              requestId,
              message: 'Invalid course capture request'
            })
            return
          }
        }
        const result = await this.addOne(
          cleanUrl(message.url),
          cleanFileName(message.fileName),
          cleanReferrer(message.referrer),
          cleanUserAgent(message.userAgent),
          cleanCookie(message.cookies),
          message.media === true,
          cleanText(message.title, 240),
          true,
          undefined,
          cleanCookieJar(message.cookieJar),
          lmsMeta
        )
        this.respond(state.ws, {
          type: result.ok ? 'result' : 'error',
          requestId,
          ok: result.ok,
          id: result.id,
          name: result.name,
          message: result.error
        })
        return
      }
      case 'addBatch': {
        const items = Array.isArray(message.items) ? message.items.slice(0, MAX_BATCH) : []
        if (!items.length) {
          this.respond(state.ws, {
            type: 'error',
            requestId,
            message: 'No links were provided'
          })
          return
        }
        const referrer = cleanReferrer(message.referrer)
        const userAgent = cleanUserAgent(message.userAgent)
        const seen = new Set<string>()
        const errors: string[] = []
        let added = 0
        const addedTasks: DownloadTask[] = []
        for (const item of items) {
          if (!item || typeof item !== 'object') continue
          const entry = item as Record<string, unknown>
          const url = cleanUrl(entry.url)
          if (!url || seen.has(url)) continue
          seen.add(url)
          if (!this.allowAdd(state)) {
            errors.push('Too many download requests. Wait a moment and try again.')
            break
          }
          const result = await this.addOne(
            url,
            '',
            referrer,
            userAgent,
            cleanCookie(entry.cookies),
            entry.media === true,
            cleanText(entry.title, 240),
            false,
            addedTasks,
            cleanCookieJar(entry.cookieJar)
          )
          if (result.ok) added++
          else if (errors.length < 5) errors.push(result.error || 'Request failed')
        }
        if (addedTasks.length) {
          this.onAdded(addedTasks)
        }
        this.respond(state.ws, {
          type: 'batch',
          requestId,
          ok: added > 0,
          added,
          failed: Math.max(0, seen.size - added),
          errors
        })
        return
      }
      case 'status': {
        this.respond(state.ws, { type: 'status', requestId, ...this.statusPayload() })
        return
      }
      case 'show': {
        this.showWindow()
        this.respond(state.ws, { type: 'result', requestId, ok: true })
        return
      }
      case 'ping': {
        this.respond(state.ws, { type: 'pong', requestId })
        return
      }
      default: {
        this.respond(state.ws, {
          type: 'error',
          requestId,
          message: 'Unknown request'
        })
      }
    }
  }

  private async shouldAutoStart(
    task: DownloadTask,
    url: string,
    headers: Record<string, string>,
    media: boolean
  ): Promise<boolean> {
    const settings = this.manager.settings()
    if (settings.browserAutoStart !== true) return false
    const exts = normalizeAutoStartExts(settings.browserAutoStartExts)
    const maxMb =
      typeof settings.browserAutoStartMaxMb === 'number' &&
      Number.isFinite(settings.browserAutoStartMaxMb) &&
      settings.browserAutoStartMaxMb > 0
        ? settings.browserAutoStartMaxMb
        : 0
    // Both rules empty while toggle is ON => skip confirmation popup for every browser download.
    if (exts.length === 0 && maxMb === 0) return true

    const knownExt =
      extractExt(task.fileName) || extractExt(task.name) || extractExt(url)
    if (knownExt && exts.includes(knownExt)) return true

    if (media || isYoutubeUrl(url)) return false

    // If extension didn't already match, probe headers quickly (max 2.5s) with abort cleanup.
    const maxBytes = maxMb * 1024 * 1024
    if (maxBytes > 0 && task.size > 0 && task.size <= maxBytes) return true
    if (maxBytes > 0 || (exts.length > 0 && !knownExt)) {
      const probeAc = new AbortController()
      const timer = setTimeout(() => probeAc.abort(), 2500)
      try {
        const probe = await this.manager.http.probe(
          url,
          headers,
          settings.userAgent,
          null,
          { signal: probeAc.signal }
        )
        const ctype = (probe.contentType || '').toLowerCase()
        const isHtmlPage =
          ctype.includes('text/html') || ctype.includes('application/xhtml+xml')
        // Never auto-start HTML webpages via size rule (e.g. clicking Send page on a normal site).
        if (isHtmlPage && !exts.includes('html') && !exts.includes('htm')) {
          return false
        }
        const probeExt = extractExt(probe.fileName)
        if (probeExt && exts.includes(probeExt)) return true
        if (maxBytes > 0 && probe.size > 0 && probe.size <= maxBytes) return true
      } catch {
        /* fall back to showing the popup on probe errors or timeout */
      } finally {
        clearTimeout(timer)
      }
    }
    return false
  }

  private async addOne(
    url: string | null,
    fileName: string,
    referrer: string,
    userAgent: string,
    cookies: string,
    media = false,
    title = '',
    notify = true,
    collected?: DownloadTask[],
    cookieJar?: BrowserCookie[],
    lms?: LmsCaptureMeta | null
  ): Promise<AddResult> {
    if (!url && !lms) return { ok: false, error: 'Enter a valid HTTP or HTTPS link' }
    // A structured jar from the extension is only meaningful for YouTube
    // tasks, where the engine turns it into a yt-dlp --cookies file. Other
    // tasks keep receiving the plain Cookie header as before.
    const jar =
      cookieJar && cookieJar.length && (isYoutubeUrl(url || '') || media) ? cookieJar : undefined
    const headers: Record<string, string> = {}
    if (userAgent) headers['User-Agent'] = userAgent
    if (referrer) headers.Referer = referrer
    if (cookies && !jar) headers.Cookie = cookies
    const sourceUrl = lms ? lms.streamUrl : (url as string)
    try {
      const task = await this.manager.addDownload({
        url: sourceUrl,
        kind: lms ? 'lms' : media ? 'vod' : undefined,
        lms: lms
          ? {
              profileId: 'capture',
              pageUrl: lms.pageUrl,
              host: lms.host,
              streamUrl: lms.streamUrl,
              manifest: lms.manifest,
              captured: true
            }
          : undefined,
        fileName: fileName || undefined,
        title: title || undefined,
        headers: Object.keys(headers).length ? headers : undefined,
        cookieJar: jar,
        start: false
      })
      // Batch link grabs ("Download all links with Pulse") always open the filter popup
      // instead of probing/auto-starting dozens of webpage links.
      const skipPrompt =
        notify && (await this.shouldAutoStart(task, sourceUrl, headers, media || !!lms))
      if (skipPrompt) {
        this.manager.startTasksNow([task.id])
      } else if (notify) {
        this.onAdded([task])
      } else {
        collected?.push(task)
      }
      return { ok: true, id: task.id, name: task.name }
    } catch (err) {
      return { ok: false, error: shortError(err) }
    }
  }

  private allowAdd(state: ClientState): boolean {
    const now = Date.now()
    state.adds = state.adds.filter((t) => now - t < 60_000)
    if (state.adds.length >= MAX_ADDS_PER_MINUTE) return false
    state.adds.push(now)
    return true
  }

  private statusPayload(): {
    appVersion: string
    active: number
    speed: number
    tasks: Array<{
      id: string
      name: string
      status: string
      size: number
      downloaded: number
      speed: number
    }>
  } {
    const tasks = this.manager.list()
    const active = tasks.filter((task) =>
      ['queued', 'connecting', 'downloading', 'verifying'].includes(task.status)
    )
    const speed = tasks.reduce(
      (sum, task) =>
        sum +
        (task.status === 'downloading' &&
        !(task.kind === 'ftp' && task.ftp?.direction === 'upload')
          ? task.speed
          : 0),
      0
    )
    return {
      appVersion: app.getVersion(),
      active: active.length,
      speed,
      tasks: active.slice(0, 6).map((task) => ({
        id: task.id,
        name: task.name,
        status: task.status,
        size: task.size,
        downloaded: task.downloaded,
        speed: task.speed
      }))
    }
  }

  private startTicker(): void {
    this.stopTicker()
    this.ticker = setInterval(() => {
      if (!this.clients.size) return
      const payload = JSON.stringify({ type: 'status', ...this.statusPayload() })
      for (const [ws, state] of this.clients) {
        if (state.ready && ws.readyState === WebSocket.OPEN) ws.send(payload)
      }
    }, 2000)
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker)
    this.ticker = null
  }

  private showWindow(): void {
    const win = this.getWindow()
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  private respond(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState !== WebSocket.OPEN) return
    try {
      ws.send(JSON.stringify(payload))
    } catch {
      /* the socket is going away */
    }
  }

  private emitStatus(): void {
    this.onStatus(this.status())
  }
}
