import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DownloadTask, Settings } from '@shared/types'
import { DEFAULT_QUEUE_ID, makeDefaultQueue, normalizeQueues, resolveQueueId } from '@shared/queues'
import { DEFAULT_MCP_PORT } from '@shared/mcp'
import { normalizeBindingMode, normalizeNetworkLanes, normalizeVpnPolicy } from '@shared/network'
import { normalizeLaneUsage } from './laneQuota'
import { writeFileAtomic } from './engines/httpValidation'
import { generateMcpToken } from './mcp/tokens'
import { normalizeMcpSettings } from './mcp/settings'
import { defaultDownloadDir } from './util'

interface Persisted {
  version: number
  tasks: DownloadTask[]
  settings: Settings
}

export interface StoreOptions {
  /** Absolute state file. Defaults to `pulse-state.json` in Electron's userData directory. */
  file?: string
  /** Atomic writer seam used by tests and alternative persistence implementations. */
  writeFile?: (filePath: string, data: string) => Promise<void>
  /** First failed-save retry delay. */
  retryBaseMs?: number
  /** Upper bound for exponential failed-save retry delays. */
  maxRetryDelayMs?: number
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

function positiveMs(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function missingFile(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

export function defaultSettings(): Settings {
  return {
    downloadDir: defaultDownloadDir(),
    maxConcurrent: 3,
    connections: 8,
    globalSpeedLimit: 0,
    language: 'en',
    theme: 'light',
    clipboardWatch: true,
    notifyOnComplete: true,
    ytDlpPath: '',
    ytdlpAutoCheck: true,
    ffmpegPath: '',
    torrentPort: 0,
    seedAfterComplete: false,
    torrentUploadLimit: 0,
    torrentSeedRatio: 0,
    torrentRssFeeds: [],
    nyaaWatchlist: [],
    podcastSubscriptions: [],
    proxy: '',
    userAgent: DEFAULT_UA,
    autoResume: true,
    autoRetry: true,
    // Auto-start is an explicit user choice. A missing or unreadable state file
    // must never re-enable login start by accident.
    launchAtStartup: false,
    startMinimized: true,
    cookiesBrowser: '',
    cookiesFile: '',
    githubToken: '',
    browserIntegration: true,
    browserAutoStart: false,
    browserAutoStartMaxMb: 100,
    browserAutoStartExts: ['pdf', 'doc', 'docx', 'zip', 'rar'],
    mcpEnabled: false,
    mcpPort: DEFAULT_MCP_PORT,
    mcpToken: generateMcpToken(),
    mcpAllowDeleteFiles: false,
    multiNetwork: false,
    networkAdapters: [],
    networkLanes: [],
    vpnMultiNetworkPolicy: 'respect-vpn',
    networkBindingMode: 'strict',
    autoConcurrency: true,
    phoneCooling: false,
    phoneCoolMbps: 20,
    showIspNames: false,
    laneUsage: {},
    queues: [makeDefaultQueue()],
    defaultQueueId: DEFAULT_QUEUE_ID,
    focusMode: false,
    shutdownWhenDone: false,
    autoOrganize: true,
    postDownloadDir: '',
    organizeRules: [],
    monthlyDownloadLimit: 0,
    monthlyDownloadUsed: 0,
    monthlyDownloadMonth: new Date().toISOString().slice(0, 7),
    supportPromptSeen: false
  }
}

export class Store {
  private file: string
  private data: Persisted
  private timer: NodeJS.Timeout | null = null
  private writingPromise: Promise<boolean> | null = null
  private dirty = false
  private tasksProvider: (() => DownloadTask[]) | null = null
  private retryCount = 0
  private settingsDirty = false
  private disposed = false
  private readonly write: (filePath: string, data: string) => Promise<void>
  private readonly retryBaseMs: number
  private readonly maxRetryDelayMs: number

  constructor(options: StoreOptions = {}) {
    const dir = app.getPath('userData')
    this.file = options.file || join(dir, 'pulse-state.json')
    this.write = options.writeFile || writeFileAtomic
    this.retryBaseMs = positiveMs(options.retryBaseMs, 1_000)
    this.maxRetryDelayMs = Math.max(
      this.retryBaseMs,
      positiveMs(options.maxRetryDelayMs, 16_000)
    )
    this.data = { version: 1, tasks: [], settings: defaultSettings() }
  }

  private get backupFile(): string {
    return `${this.file}.bak`
  }

  private normalizeState(parsed: Partial<Persisted>): Persisted {
    const defaults = defaultSettings()
    const rawSettings =
      parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)
        ? parsed.settings
        : {}
    const settings = { ...defaults, ...rawSettings } as Settings
    Object.assign(settings, normalizeMcpSettings(settings))
    settings.organizeRules = Array.isArray(settings.organizeRules) ? settings.organizeRules : []
    settings.torrentRssFeeds = Array.isArray(settings.torrentRssFeeds) ? settings.torrentRssFeeds : []
    settings.nyaaWatchlist = Array.isArray(settings.nyaaWatchlist) ? settings.nyaaWatchlist : []
    settings.podcastSubscriptions = Array.isArray(settings.podcastSubscriptions) ? settings.podcastSubscriptions : []
    settings.queues = normalizeQueues(settings.queues)
    settings.defaultQueueId = resolveQueueId(settings.queues, settings.defaultQueueId)
    settings.vpnMultiNetworkPolicy = normalizeVpnPolicy(settings.vpnMultiNetworkPolicy)
    settings.networkBindingMode = normalizeBindingMode(settings.networkBindingMode)
    settings.autoConcurrency = settings.autoConcurrency !== false
    settings.phoneCooling = settings.phoneCooling === true
    settings.phoneCoolMbps =
      typeof settings.phoneCoolMbps === 'number' &&
      Number.isFinite(settings.phoneCoolMbps) &&
      settings.phoneCoolMbps >= 1
        ? Math.min(1000, Math.round(settings.phoneCoolMbps))
        : 20
    settings.showIspNames = settings.showIspNames === true
    settings.laneUsage = normalizeLaneUsage(settings.laneUsage)
    settings.browserAutoStart = settings.browserAutoStart === true
    settings.browserAutoStartMaxMb =
      typeof settings.browserAutoStartMaxMb === 'number' &&
      Number.isFinite(settings.browserAutoStartMaxMb) &&
      settings.browserAutoStartMaxMb >= 0
        ? Math.min(100_000, Math.round(settings.browserAutoStartMaxMb))
        : 100
    settings.browserAutoStartExts = Array.isArray(settings.browserAutoStartExts)
      ? [...new Set(
          settings.browserAutoStartExts
            .map((x) => String(x || '').trim().toLowerCase().replace(/^\.+/, ''))
            .filter((x) => /^[a-z0-9]{1,12}$/.test(x))
        )].slice(0, 40)
      : ['pdf', 'doc', 'docx', 'zip', 'rar']
    settings.networkLanes = normalizeNetworkLanes(
      settings.networkLanes,
      !Array.isArray(parsed.settings?.networkLanes) ? settings.proxy : undefined
    )
    if (!settings.downloadDir) settings.downloadDir = defaults.downloadDir

    const tasks = Array.isArray(parsed.tasks)
      ? parsed.tasks.flatMap((task) => {
          if (!task || typeof task !== 'object') return []
          try {
            return [{ ...task, queueId: resolveQueueId(settings.queues, task.queueId) }]
          } catch {
            return []
          }
        })
      : []
    return { version: 1, tasks, settings }
  }

  async load(): Promise<void> {
    let primaryError: unknown = null
    for (const [index, file] of [this.file, this.backupFile].entries()) {
      try {
        const raw = await fs.readFile(file, 'utf8')
        const parsed = JSON.parse(raw) as Partial<Persisted>
        this.data = this.normalizeState(parsed)
        if (index > 0) {
          console.warn('[store] recovered state from the settings backup')
        }
        return
      } catch (err) {
        if (index === 0) primaryError = err
        else if (!missingFile(err)) console.error('[store] settings backup could not be recovered', err)
      }
    }
    if (!missingFile(primaryError)) {
      console.error('[store] state could not be loaded; using defaults', primaryError)
    }
    this.data = { version: 1, tasks: [], settings: defaultSettings() }
  }

  get tasks(): DownloadTask[] {
    return this.data.tasks
  }

  set tasks(list: DownloadTask[]) {
    this.tasksProvider = null
    this.data.tasks = list
    this.scheduleSave()
  }

  /**
   * Defer collecting/sorting the task array until the debounced write actually runs,
   * avoiding repeated array clones and sorts on high-frequency progress patches.
   */
  scheduleTasksSave(provider: () => DownloadTask[], delayMs = 2000): void {
    this.tasksProvider = provider
    this.scheduleSave(delayMs)
  }

  get settings(): Settings {
    return this.data.settings
  }

  patchSettings(patch: Partial<Settings>): Settings {
    this.data.settings = { ...this.data.settings, ...patch }
    this.settingsDirty = true
    this.scheduleSave()
    return this.data.settings
  }

  scheduleSave(delayMs = 700): void {
    this.dirty = true
    if (this.disposed || this.timer || this.writingPromise) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, delayMs)
    this.timer.unref?.()
  }

  private cancelTimer(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = null
  }

  private retryDelayMs(): number {
    const exponent = Math.min(20, Math.max(0, this.retryCount - 1))
    return Math.min(this.maxRetryDelayMs, this.retryBaseMs * Math.pow(2, exponent))
  }

  /**
   * Write pending state to disk. The boolean result reports whether the last
   * primary write succeeded; callers that need an acknowledgement can await it.
   */
  async flush(): Promise<boolean> {
    this.cancelTimer()
    let lastResult = true
    for (;;) {
      if (this.writingPromise) {
        // A change arrived while another write was running. Do not return until
        // that change has its own completed write.
        this.dirty = true
        await this.writingPromise
        if (!this.dirty && !this.settingsDirty) return lastResult
        continue
      }
      if (!this.dirty && !this.settingsDirty) return lastResult
      this.cancelTimer()

      const run = async (): Promise<boolean> => {
        let failed = false
        try {
          while (this.dirty || this.settingsDirty) {
            this.dirty = false
            try {
              if (this.tasksProvider) {
                this.data.tasks = this.tasksProvider()
                this.tasksProvider = null
              }
              const payload = JSON.stringify(
                { version: 1, tasks: this.data.tasks, settings: this.data.settings },
                null,
                0
              )
              await fs.mkdir(dirname(this.file), { recursive: true })
              await this.write(this.file, payload)
              this.retryCount = 0
              failed = false
              if (this.settingsDirty) {
                try {
                  await this.write(this.backupFile, payload)
                  this.settingsDirty = false
                } catch (err) {
                  // The primary file is already durable. Keep the backup flag so
                  // a later flush retries it without blocking task persistence.
                  console.error('[store] settings backup failed', err)
                }
              }
            } catch (err) {
              failed = true
              // Preserve dirty state so retries never silently drop updates.
              this.dirty = true
              this.retryCount++
              console.error('[store] save failed', err)
              break
            }
          }
        } finally {
          this.writingPromise = null
        }
        return !failed
      }

      this.writingPromise = run()
      lastResult = await this.writingPromise
      if (this.disposed) return lastResult
      if (this.dirty) this.scheduleSave(this.retryDelayMs())
      else if (this.settingsDirty) this.scheduleSave(this.retryBaseMs)
      return lastResult
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.cancelTimer()
    // Wait for any in-flight write AND make a bounded final drain for changes
    // made during it. Persistent write failures must not block application exit.
    let attempts = 0
    while (this.writingPromise || ((this.dirty || this.settingsDirty) && attempts < 2)) {
      if (this.writingPromise) {
        await this.writingPromise
        continue
      }
      attempts++
      await this.flush()
    }
  }
}
