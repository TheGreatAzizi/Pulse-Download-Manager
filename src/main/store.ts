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

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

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
    launchAtStartup: true,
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
  private writingPromise: Promise<void> | null = null
  private dirty = false
  private tasksProvider: (() => DownloadTask[]) | null = null
  private retryCount = 0
  private disposed = false
  private static readonly MAX_RETRY = 5

  constructor() {
    const dir = app.getPath('userData')
    this.file = join(dir, 'pulse-state.json')
    this.data = { version: 1, tasks: [], settings: defaultSettings() }
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.file, 'utf8')
      const parsed = JSON.parse(raw) as Partial<Persisted>
      const defaults = defaultSettings()
      const settings = { ...defaults, ...(parsed.settings || {}) } as Settings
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
      const tasks = (Array.isArray(parsed.tasks) ? parsed.tasks : []).map((task) => ({
        ...task,
        queueId: resolveQueueId(settings.queues, task.queueId)
      }))
      this.data = {
        version: 1,
        tasks,
        settings
      }
      if (!this.data.settings.downloadDir) this.data.settings.downloadDir = defaults.downloadDir
    } catch {
      this.data = { version: 1, tasks: [], settings: defaultSettings() }
    }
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

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.writingPromise) {
      this.dirty = true
      await this.writingPromise
      return
    }
    if (!this.dirty) return
    const run = async (): Promise<void> => {
      let failed = false
      try {
        while (this.dirty) {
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
            await writeFileAtomic(this.file, payload)
            this.retryCount = 0
            failed = false
          } catch (err) {
            failed = true
            // Preserve dirty state so subsequent flushes or retries never silently drop updates.
            this.dirty = true
            this.retryCount++
            console.error('[store] save failed', err)
            break
          }
        }
      } finally {
        this.writingPromise = null
        if (this.dirty && !this.disposed) {
          if (failed && this.retryCount <= Store.MAX_RETRY) {
            const backoffMs = Math.min(16_000, 1_000 * Math.pow(2, this.retryCount - 1))
            this.scheduleSave(backoffMs)
          } else if (!failed && !this.timer) {
            this.scheduleSave(700)
          }
        }
      }
    }
    this.writingPromise = run()
    await this.writingPromise
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    // Wait for any in-flight write AND perform one final drain for changes made during it.
    let attempts = 0
    while (this.writingPromise || (this.dirty && attempts < 2)) {
      if (this.writingPromise) {
        await this.writingPromise
        continue
      }
      attempts++
      await this.flush()
    }
  }
}
