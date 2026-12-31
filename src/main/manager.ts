import { Notification, app, nativeTheme, powerSaveBlocker, safeStorage, shell, clipboard } from 'electron'
import { networkInterfaces } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { basename, dirname, join, relative, isAbsolute, resolve } from 'node:path'
import type {
  AddDownloadInput,
  AddFtpInput,
  AddTorrentInput,
  DownloadQueue,
  DownloadTask,
  FtpConnectInput,
  FtpListResult,
  FtpProbeResult,
  GlobalStats,
  Language,
  LaneQuotaPeriod,
  LmsAccountInput,
  LmsAccountSummary,
  LmsAccountTestResult,
  LmsAuthProfile,
  LmsCustomSite,
  LmsCustomSiteInput,
  LmsProbeResult,
  LocalDirEntry,
  LocalDirResult,
  MainEvent,
  ProbeResult,
  ResumeWithUrlResult,
  Settings,
  SpeedSample,
  TaskKind,
  TaskStatus,
  UsageSnapshot,
  YtdlpUpdateInfo,
  NyaaWatch,
  PodcastSubscription
} from '@shared/types'
import { Store } from './store'
import { UsageStore } from './usage'
import {
  GlobalThrottle,
  categoryFor,
  ensureDir,
  guessNameFromUrl,
  isYoutubeUrl,
  sanitizeFileName,
  moveSafe,
  releaseReservedPath,
  uniquePath
} from './util'
import { HttpEngine, type EngineHost, type TaskHandle } from './engines/http'
import { YoutubeEngine } from './engines/youtube'
import { TorrentEngine } from './engines/torrent'
import { FtpEngine } from './engines/ftp'
import { applyLaunchAtStartup } from './autostart'
import { configureProxy, disposeProxy, proxiedFetch, resetAllLanePools, setNetworkBindingMode } from './proxy'
import { refreshNetworkDispatchers, resolveDefaultQuotaLaneId, resolveEffectiveLanes } from './network'
import { lookupWindowsBestInterfaceSync, probeDeviceBinding } from './deviceBinding'
import { isDestinationViaTunnel } from './vpnDetector'
import { isLaneOffPeak, normalizeBindingMode, normalizeNetworkLanes, normalizeVpnPolicy, proxyLaneLabel } from '@shared/network'
import { LaneQuotaLedger } from './laneQuota'
import { compareVersions } from './updater'
import { parseProxy } from '@shared/proxy'
import { isLmsPageUrl, lmsPageInfo, manifestKind } from '@shared/urls'
import { LmsEngine } from './lms/engine'
import type { LmsProfile } from './lms/types'
import { LmsAccountStore, type LmsCrypto } from './lms/accounts'
import { LmsCustomSiteStore } from './lms/customSites'
import { validateMcpSettingsPatch } from './mcp/settings'
import { lmsDeleteTargets } from './lms/engineHelpers'
import { buildLmsFileName } from './lms/names'
import {
  classifyLmsError,
  createLmsResolver,
  lmsUsageHost,
  validateLmsAddInput
} from './lms/wiring'
import {
  findLmsProfile,
  findLmsProfileForUrl,
  lmsAuthProfiles,
  lmsCustomMatchers,
  lmsProfiles as allLmsProfiles,
  refreshLmsCustomSites
} from './lms/registry'
import { normalizeQueues, queueWindow, resolveQueueId } from '@shared/queues'
import { getNyaaFeed } from './nyaa'
import { getFeedEpisodes } from './podcasts'
import {
  createDesktopPulseSyncBundle,
  readPulseSyncBundle,
  reconstructPulseSyncPart,
  type PulseSyncBundleInfo
} from './sync'
import {
  buildDesktopSyncSegments,
  pulseSyncValidatorsMatch
} from '@shared/pulseSync'

const RUNTIME_COPY = {
  en: { quotaReached: 'Monthly download quota reached. Downloads are paused until the next month.', organizeFailed: 'Could not organize completed file: {error}', movedToCategory: 'Completed file moved to {category}.', shutdownArmed: 'Pulse will shut down the computer when all downloads finish.', shutdownTitle: 'All downloads finished', shutdownSoon: 'The computer will shut down in 60 seconds. Open Pulse to cancel.', shutdownCanceledNewDownload: 'Shutdown canceled because a new download was added.', shutdownFailed: 'Could not shut down the computer: {error}' },
  fa: { quotaReached: 'سقف دانلود ماهانه پر شد. دانلودها تا ماه آینده متوقف شدند.', organizeFailed: 'سازمان‌دهی فایل تکمیل‌شده ممکن نشد: {error}', movedToCategory: 'فایل تکمیل‌شده به دستهٔ {category} منتقل شد.', shutdownArmed: 'پالس پس از پایان همهٔ دانلودها سیستم را خاموش می‌کند.', shutdownTitle: 'همهٔ دانلودها تمام شد', shutdownSoon: 'سیستم تا ۶۰ ثانیهٔ دیگر خاموش می‌شود. برای لغو، پالس را باز کنید.', shutdownCanceledNewDownload: 'خاموش‌شدن سیستم به‌دلیل افزودن دانلود جدید لغو شد.', shutdownFailed: 'خاموش‌کردن سیستم ممکن نشد: {error}' },
  ja: { quotaReached: '月間ダウンロード上限に達しました。ダウンロードは来月まで一時停止されます。', organizeFailed: '完了ファイルを整理できませんでした: {error}', movedToCategory: '完了ファイルを {category} に移動しました。', shutdownArmed: 'すべてのダウンロードが完了したら、コンピューターをシャットダウンします。', shutdownTitle: 'すべてのダウンロードが完了しました', shutdownSoon: '60 秒後にコンピューターをシャットダウンします。キャンセルするには Pulse を開いてください。', shutdownCanceledNewDownload: '新しいダウンロードが追加されたため、シャットダウンをキャンセルしました。', shutdownFailed: 'コンピューターをシャットダウンできませんでした: {error}' },
  ru: { quotaReached: 'Достигнут месячный лимит загрузки. Загрузки приостановлены до следующего месяца.', organizeFailed: 'Не удалось упорядочить файл: {error}', movedToCategory: 'Файл перемещён в категорию {category}.', shutdownArmed: 'Pulse выключит компьютер, когда все загрузки завершатся.', shutdownTitle: 'Все загрузки завершены', shutdownSoon: 'Компьютер выключится через 60 секунд. Откройте Pulse, чтобы отменить.', shutdownCanceledNewDownload: 'Выключение отменено, так как добавлена новая загрузка.', shutdownFailed: 'Не удалось выключить компьютер: {error}' }
} satisfies Record<Language, { quotaReached: string; organizeFailed: string; movedToCategory: string; shutdownArmed: string; shutdownTitle: string; shutdownSoon: string; shutdownCanceledNewDownload: string; shutdownFailed: string }>

interface ManagerDeps {
  store: Store
  usage: UsageStore
  emit: (event: MainEvent) => void
}

/**
 * OS-backed encryption for saved course accounts. When the platform keychain
 * is unavailable the store refuses to save instead of falling back to disk
 * plaintext, so a missing implementation here only degrades to a clear error.
 */
const LMS_SAFE_STORAGE: LmsCrypto = {
  isEncryptionAvailable: () => {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  },
  encryptString: (value: string) => safeStorage.encryptString(value),
  decryptString: (value: Buffer) => safeStorage.decryptString(value)
}

const ACTIVE: TaskStatus[] = ['connecting', 'downloading', 'verifying']
const RESUMABLE: TaskStatus[] = ['paused', 'error', 'canceled']
const AUTO_RETRY_DELAYS_MS = [15_000, 45_000, 120_000, 300_000, 600_000]
const SHUTDOWN_DELAY_MS = 60_000

const NOTIFICATION_COPY: Record<
  Language,
  {
    complete: string
    failed: string
    uploadComplete: string
    podcasts: string
    podcastNewOne: string
    podcastNewMany: string
    nyaaNew: string
    nyaaWatchFound: string
    torrentRssNew: string
    ytdlpTitle: string
    ytdlpBody: string
  }
> = {
  en: {
    complete: 'Download complete',
    failed: 'Download failed',
    uploadComplete: 'Upload complete',
    podcasts: 'Pulse · Podcasts',
    podcastNewOne: 'New episode · {show}: {title}',
    podcastNewMany: '{count} new episodes · {show}',
    nyaaNew: '{count} new result(s) for {query}',
    nyaaWatchFound: 'Watch "{query}" found {count} new result(s).',
    torrentRssNew: '{count} new item(s) from {feed}.',
    ytdlpTitle: 'Pulse · yt-dlp',
    ytdlpBody: 'yt-dlp {version} is available. Update it from Settings → Tools.'
  },
  fa: {
    complete: 'دانلود کامل شد',
    failed: 'دانلود ناموفق بود',
    uploadComplete: 'آپلود کامل شد',
    podcasts: 'Pulse · پادکست‌ها',
    podcastNewOne: 'قسمت جدید · {show}: {title}',
    podcastNewMany: '{count} قسمت جدید · {show}',
    nyaaNew: '{count} نتیجه جدید برای {query}',
    nyaaWatchFound: 'در زیرنظر «{query}» تعداد {count} نتیجه جدید پیدا شد.',
    torrentRssNew: '{count} مورد جدید از {feed}.',
    ytdlpTitle: 'Pulse · yt-dlp',
    ytdlpBody: 'نسخه {version} از yt-dlp موجود است. از تنظیمات → ابزارها به‌روزرسانی کنید.'
  },
  ja: {
    complete: 'ダウンロード完了',
    failed: 'ダウンロード失敗',
    uploadComplete: 'アップロード完了',
    podcasts: 'Pulse · ポッドキャスト',
    podcastNewOne: '新しいエピソード · {show}: {title}',
    podcastNewMany: '{count} 件の新しいエピソード · {show}',
    nyaaNew: '{query} の新しい結果 {count} 件',
    nyaaWatchFound: 'ウォッチ「{query}」で新しい結果が {count} 件見つかりました。',
    torrentRssNew: '{feed} から新しい項目が {count} 件あります。',
    ytdlpTitle: 'Pulse · yt-dlp',
    ytdlpBody: 'yt-dlp {version} が利用可能です。設定 → ツール から更新してください。'
  },
  ru: {
    complete: 'Загрузка завершена',
    failed: 'Ошибка загрузки',
    uploadComplete: 'Выгрузка завершена',
    podcasts: 'Pulse · Подкасты',
    podcastNewOne: 'Новый эпизод · {show}: {title}',
    podcastNewMany: 'Новые эпизоды: {count} · {show}',
    nyaaNew: 'Новые результаты: {count} · {query}',
    nyaaWatchFound: 'Наблюдение «{query}»: найдено новых результатов: {count}.',
    torrentRssNew: 'Новых элементов из {feed}: {count}.',
    ytdlpTitle: 'Pulse · yt-dlp',
    ytdlpBody: 'Доступна версия yt-dlp {version}. Обновите её в «Настройки → Инструменты».'
  }
}

function fillCopy(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) =>
    values[key] !== undefined ? String(values[key]) : _match
  )
}

/** A readable name for a manifest URL that has no page title. */
function manifestTitle(url: string): string {
  try {
    const parsed = new URL(url)
    const base = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '')
      .replace(/\.(m3u8|mpd)$/i, '')
      .trim()
    if (base && !/^(master|index|playlist|manifest|stream|video|main)$/i.test(base)) return base
    return parsed.hostname.replace(/^www\./i, '') || 'video'
  } catch {
    return 'video'
  }
}

/** A readable, stable host label for the usage log. */
function usageHostOf(task: DownloadTask): string {
  if (task.kind === 'torrent') return 'BitTorrent'
  if (task.kind === 'youtube') return 'YouTube'
  if (task.kind === 'ftp') return (task.ftp?.host || 'FTP').toLowerCase()
  if (task.kind === 'lms') return lmsUsageHost(task)
  try {
    return new URL(task.url).hostname.replace(/^www\./i, '').toLowerCase() || 'unknown'
  } catch {
    return 'unknown'
  }
}

function decodeUrlPart(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    })
    .replace(/&#(\d+);/g, (match, decimal: string) => {
      const code = Number(decimal)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
}

function remoteFileName(value: string): string {
  const path = (value || '').replace(/\\/g, '/').replace(/\/+$/, '')
  return path.split('/').filter(Boolean).pop() || 'download'
}

export class DownloadManager implements EngineHost {
  readonly store: Store
  readonly usage: UsageStore
  readonly http: HttpEngine
  readonly youtube: YoutubeEngine
  readonly torrent: TorrentEngine
  readonly ftp: FtpEngine
  readonly lmsEngine: LmsEngine
  readonly lmsAccountStore: LmsAccountStore
  readonly lmsCustomSiteStore: LmsCustomSiteStore
  readonly throttle = new GlobalThrottle()
  readonly laneQuota = new LaneQuotaLedger()
  private emit: (event: MainEvent) => void
  private tasks = new Map<string, DownloadTask>()
  private controllers = new Map<string, AbortController>()
  private runningTasks = new Map<string, Promise<void>>()
  private autoNames = new Set<string>()
  private resumeFlags = new Set<string>()
  private retryTimers = new Map<string, NodeJS.Timeout>()
  private lastDownloaded = new Map<string, number>()
  private lastUploaded = new Map<string, number>()
  private lastTaskLaneBytes = new Map<string, Map<string, number>>()
  private lastOffPeakSig = ''
  private history: SpeedSample[] = []
  private ticker: NodeJS.Timeout | null = null
  private networkWatcher: NodeJS.Timeout | null = null
  private lastNetSignature = ''
  private reconcileRunning = false
  private reconcileQueued = false
  private reconcilePromise: Promise<void> | null = null
  private awakeBlocker: number | null = null
  private toolStatus = {
    ytdlp: { available: false } as { available: boolean; version?: string; path?: string },
    ffmpeg: { available: false } as { available: boolean; path?: string }
  }
  private shuttingDown = false
  private lastStatsEmit = 0
  private torrentPayloads = new Map<string, { data?: Buffer; file?: number[] }>()
  /** Tasks paused by a queue schedule, so they resume when the queue opens. */
  private queueHold = new Set<string>()
  private queueOpenState = new Map<string, boolean>()
  private queueTimer: NodeJS.Timeout | null = null
  private queueArmedAt = 0
  private torrentRssTimers = new Map<string, NodeJS.Timeout>()
  private torrentRssRunning = new Set<string>()
  private quotaHeld = new Set<string>()
  private verifying = new Set<string>()
  private toolsRefreshSeq = 0
  private nyaaWatchTimers = new Map<string, NodeJS.Timeout>()
  private nyaaWatchRunning = new Set<string>()
  private podcastTimers = new Map<string, NodeJS.Timeout>()
  private podcastRunning = new Set<string>()
  private ytdlpAutoTimer: NodeJS.Timeout | null = null
  private ytdlpAutoDelay: NodeJS.Timeout | null = null
  private ytdlpNotified = ''
  private shutdownTimer: NodeJS.Timeout | null = null
  private shutdownSeenCompleted = false
  private autostartApply: Promise<void> = Promise.resolve()

  private quotaMonth(): string {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  }

  private normalizeQuota(): boolean {
    const settings = this.store.settings
    const month = this.quotaMonth()
    if (settings.monthlyDownloadMonth === month) return false
    this.store.patchSettings({ monthlyDownloadMonth: month, monthlyDownloadUsed: 0 })
    return true
  }

  private quotaReached(): boolean {
    const settings = this.store.settings
    return settings.monthlyDownloadLimit > 0 && settings.monthlyDownloadUsed >= settings.monthlyDownloadLimit
  }

  private releaseQuotaHolds(): void {
    if (this.quotaReached() || this.quotaHeld.size === 0) return
    let requeued = false
    for (const id of [...this.quotaHeld]) {
      this.quotaHeld.delete(id)
      const task = this.tasks.get(id)
      if (!task || task.status !== 'paused' || task.queuedForLater || task.heldByQueue) continue
      this.resumeFlags.add(id)
      this.patch(task, {
        status: 'queued',
        error: undefined,
        speed: 0,
        eta: 0,
        connections: 0,
        heldByQueue: false,
        queuedForLater: false
      })
      requeued = true
    }
    if (requeued) {
      this.enforceQueueSchedules()
      this.schedule()
    }
  }

  private enforceQuota(): void {
    if (!this.quotaReached()) {
      this.releaseQuotaHolds()
      return
    }
    const active = [...this.tasks.values()].filter((task) => ACTIVE.includes(task.status))
    if (!active.length) return
    for (const task of active) {
      this.pause(task.id)
      this.quotaHeld.add(task.id)
    }
    const copy = RUNTIME_COPY[this.store.settings.language] || RUNTIME_COPY.en
    this.toast('info', copy.quotaReached)
  }

  constructor(deps: ManagerDeps) {
    this.store = deps.store
    this.usage = deps.usage
    this.emit = deps.emit
    this.http = new HttpEngine(this)
    this.youtube = new YoutubeEngine(this)
    this.torrent = new TorrentEngine(this)
    this.ftp = new FtpEngine(this)
    this.lmsCustomSiteStore = new LmsCustomSiteStore(
      join(app.getPath('userData'), 'lms-custom-sites.json')
    )
    this.lmsAccountStore = new LmsAccountStore(
      join(app.getPath('userData'), 'lms-accounts.json'),
      LMS_SAFE_STORAGE,
      allLmsProfiles()
    )
    this.lmsEngine = new LmsEngine(
      this,
      createLmsResolver({
        findProfile: (profileId) => findLmsProfile(profileId),
        getFields: (profileId, origin) => this.lmsAccountStore.getFields(profileId, origin),
        fetch: proxiedFetch
      }),
      {
        fetch: proxiedFetch,
        resolveFfmpeg: () => this.resolveLmsFfmpeg()
      }
    )
  }

  /** Synchronous ffmpeg lookup for the LMS engine, reusing the tools scan. */
  private resolveLmsFfmpeg(): string | null {
    const status = this.toolStatus.ffmpeg
    if (status.available && status.path && existsSync(status.path)) return status.path
    const configured = (this.store.settings.ffmpegPath || '').trim()
    if (configured && existsSync(configured)) return configured
    return null
  }

  settings(): Settings {
    return this.store.settings
  }

  diagnostics(): { tasks: DownloadTask[]; stats: GlobalStats; settings: Settings } {
    return { tasks: this.list(), stats: this.stats(), settings: this.store.settings }
  }

  usageSnapshot(): UsageSnapshot {
    return this.usage.snapshot()
  }

  async clearUsage(): Promise<UsageSnapshot> {
    return this.usage.clear()
  }

  /** Counts traffic that never becomes a task, such as in-app playback or reading. */
  recordInlineUsage(input: {
    id: string
    name: string
    kind: TaskKind
    host: string
    category: string
    down?: number
    up?: number
  }): void {
    this.usage.record({
      id: input.id,
      name: input.name,
      kind: input.kind,
      host: input.host,
      category: input.category,
      down: input.down ?? 0,
      up: input.up ?? 0,
      at: Date.now()
    })
  }

  queues(): DownloadQueue[] {
    return normalizeQueues(this.store.settings.queues)
  }

  async init(): Promise<void> {
    // The former built-in Classino profile is no longer registered. Remove its
    // saved account so users must add and describe their own course site.
    await this.lmsAccountStore.removeAllForProfile('classino').catch(() => undefined)
    await this.refreshLmsSites().catch(() => undefined)
    const saved = this.store.tasks
    const autoResume = this.store.settings.autoResume
    for (const raw of saved) {
      const task: DownloadTask = {
        ...raw,
        speed: 0,
        eta: 0,
        connections: 0,
        error: raw.status === 'error' ? raw.error : undefined
      }
      const interrupted = !!task.resumeOnStart
      delete task.resumeOnStart
      if (task.status === 'scheduled' && (!task.scheduledAt || task.scheduledAt <= Date.now())) {
        delete task.scheduledAt
        task.status = 'queued'
      } else if (ACTIVE.includes(task.status) || task.status === 'queued') {
        if (task.status === 'queued' || autoResume) {
          task.status = 'queued'
        } else {
          task.status = 'paused'
        }
      } else if (interrupted && autoResume && task.status === 'paused') {
        task.status = 'queued'
      }
      this.tasks.set(task.id, task)
      this.lastDownloaded.set(task.id, task.downloaded)
      this.lastUploaded.set(task.id, task.torrent?.uploaded || 0)
      if (task.lanes && task.lanes.length > 0) {
        const laneMap = new Map<string, number>()
        for (const entry of task.lanes) {
          if (entry.laneId && entry.bytesDownloaded > 0) {
            laneMap.set(entry.laneId, entry.bytesDownloaded)
          }
        }
        if (laneMap.size > 0) this.lastTaskLaneBytes.set(task.id, laneMap)
      }
      if (task.heldByQueue) this.queueHold.add(task.id)
    }
    this.throttle.setLimit(this.store.settings.globalSpeedLimit)
    setNetworkBindingMode(normalizeBindingMode(this.store.settings.networkBindingMode))
    this.laneQuota.load(this.store.settings.laneUsage)
    this.normalizeQuota()
    this.ticker = setInterval(() => this.tick(), 1000)
    // Fast 2s hot-plug & VPN route watcher:
    // - Diffs OS interface signatures every 2s.
    // - On Windows while HTTP downloads are active, calls iphlpapi GetBestInterface (<1 ms, zero PowerShell)
    //   every 2s to catch instant VPN route flips with zero CPU churn (plus a 30s full Get-NetRoute sweep).
    // - On Linux/macOS, polls VPN routing every 2s while HTTP downloads are active.
    let lastVpnPollAt = 0
    let lastWinBestIf1 = 0
    let lastWinBestIf8 = 0
    if (process.platform === 'win32') void probeDeviceBinding()
    this.networkWatcher = setInterval(() => {
      if (this.shuttingDown || !this.store.settings.multiNetwork || this.reconcileRunning) return
      const now = Date.now()
      const sig = Object.entries(networkInterfaces())
        .map(
          ([k, list]) =>
            `${k}:${(list || [])
              .filter((i) => !i.internal)
              .map((i) => `${i.address}/${i.netmask}/${i.mac || ''}`)
              .sort()
              .join(',')}`
        )
        .sort()
        .join('|')
      const sigChanged = sig !== this.lastNetSignature
      const hasActiveHttp = [...this.tasks.values()].some(
        (t) => (t.kind === 'http' || t.kind === 'podcast') && ACTIVE.includes(t.status)
      )
      let routeFlipDetected = false
      if (hasActiveHttp && process.platform === 'win32') {
        const b1 = lookupWindowsBestInterfaceSync('1.1.1.1') ?? 0
        const b8 = lookupWindowsBestInterfaceSync('8.8.8.8') ?? 0
        if ((lastWinBestIf1 !== 0 && b1 !== lastWinBestIf1) || (lastWinBestIf8 !== 0 && b8 !== lastWinBestIf8)) {
          routeFlipDetected = true
        }
        lastWinBestIf1 = b1
        lastWinBestIf8 = b8
      }
      const pollIntervalMs = process.platform === 'win32' ? 30_000 : 2_000
      const vpnPollDue = hasActiveHttp && (routeFlipDetected || now - lastVpnPollAt >= pollIntervalMs)
      if (!sigChanged && !vpnPollDue) return
      this.lastNetSignature = sig
      lastVpnPollAt = now
      void this.reconcileActiveNetworks(true)
    }, 2_000)
    this.armTorrentRss()
    this.armNyaaWatchlist()
    this.armPodcastSubscriptions()
    this.armYtdlpAutoCheck()
    void this.refreshTools()
    void this.torrent.init().catch(() => undefined)
    if (this.store.settings.globalSpeedLimit > 0) {
      this.torrent.setLimit(this.store.settings.globalSpeedLimit)
    }
    this.persistSoon()
    // Give the torrent engine a moment to come up, then apply queue gates.
    setTimeout(() => {
      if (this.shuttingDown) return
      this.enforceQueueSchedules()
      this.schedule()
      this.armQueueTimer()
    }, 700)
  }

  private async refreshTools(): Promise<void> {
    const seq = ++this.toolsRefreshSeq
    let status: Awaited<ReturnType<YoutubeEngine['rescan']>>
    try {
      status = await this.youtube.rescan()
    } catch {
      status = {
        ytdlp: { available: false },
        ffmpeg: { available: false }
      }
    }
    if (seq !== this.toolsRefreshSeq) return
    this.toolStatus = status
    this.emitStats(true)
  }

  list(): DownloadTask[] {
    return [...this.tasks.values()].sort((a, b) => b.order - a.order)
  }

  get(id: string): DownloadTask | undefined {
    return this.tasks.get(id)
  }

  patch(task: DownloadTask, patch: Partial<DownloadTask>): void {
    // Engines may still report progress while unwinding after a task was removed.
    if (this.tasks.get(task.id) !== task) return
    const wasCompleted = task.status === 'completed'
    const previousStatus = task.status
    const wasSeeding = !!task.torrent?.seeding
    Object.assign(task, patch)
    task.updatedAt = Date.now()
    if (patch.fileName && this.autoNames.has(task.id)) task.name = patch.fileName
    if (patch.fileName) task.category = categoryFor(patch.fileName)
    if (wasSeeding && !task.torrent?.seeding && task.status === 'completed' && !this.verifying.has(task.id)) {
      // A torrent can only be organised after WebTorrent has released its
      // files (finished seeding or been removed from the session map).
      void this.organizeCompleted(task)
    }
    if (previousStatus !== task.status) {
      if (task.status === 'completed') {
        task.retryCount = 0
        this.handleCompleted(task)
      } else if (task.status === 'error') {
        if (!this.scheduleAutoRetry(task)) this.notifyResult(task, 'failed')
      }
      // Snapshot & persist lane quota promptly on pause/complete/error/cancel so an abrupt crash
      // right after a download stops cannot lose recorded carrier usage.
      if (
        (task.status === 'paused' ||
          task.status === 'completed' ||
          task.status === 'error' ||
          task.status === 'canceled') &&
        this.laneQuota.isDirty()
      ) {
        const laneUsage = this.laneQuota.snapshot()
        this.laneQuota.clearDirty()
        this.store.patchSettings({ laneUsage })
        this.emit({ type: 'settings', settings: this.store.settings })
        void this.store.flush()
      }
    }
    if ((task.status === 'completed' || task.status === 'error') && this.queueHold.has(task.id)) {
      this.queueHold.delete(task.id)
      task.heldByQueue = false
    }
    this.persistSoon(previousStatus !== task.status ? 250 : 2500)
    this.emit({ type: 'task:update', task })
    if (wasCompleted !== (task.status === 'completed')) this.emitStats(true)
    if (previousStatus !== task.status) {
      if (task.status === 'completed' && this.store.settings.shutdownWhenDone) {
        this.shutdownSeenCompleted = true
      }
      // A checksum failure arrives after a task was briefly marked completed.
      if (previousStatus === 'completed' && task.status === 'error') {
        this.shutdownSeenCompleted = false
        this.cancelShutdown('user')
      }
      this.checkShutdown()
    }
  }

  private clearAutoRetry(id: string): void {
    const timer = this.retryTimers.get(id)
    if (timer) clearTimeout(timer)
    this.retryTimers.delete(id)
  }

  private scheduleAutoRetry(task: DownloadTask): boolean {
    const settings = this.store.settings
    if (!settings.autoRetry || task.linkExpired) return false
    if (task.kind === 'ftp' && task.ftp?.direction === 'upload') return false
    const message = task.error || ''
    if (!/could not reach|connection \d+ failed|incomplete file|network|timed? ?out|timeout|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|unable to download|connection (?:reset|aborted|refused)|name resolution/i.test(message)) return false
    const attempt = (task.retryCount || 0) + 1
    if (attempt > AUTO_RETRY_DELAYS_MS.length) return false
    task.retryCount = attempt
    const delay = AUTO_RETRY_DELAYS_MS[attempt - 1]
    this.retryTimers.set(task.id, setTimeout(() => {
      this.retryTimers.delete(task.id)
      const current = this.tasks.get(task.id)
      if (current && current.status === 'error') void this.resume(task.id)
    }, delay))
    return true
  }

  private notifyResult(task: DownloadTask, outcome: 'complete' | 'failed'): void {
    if (this.store.settings.focusMode) return
    if (!this.store.settings.notifyOnComplete || !Notification.isSupported()) return
    const copy = NOTIFICATION_COPY[this.store.settings.language] || NOTIFICATION_COPY.en
    const upload = task.kind === 'ftp' && task.ftp?.direction === 'upload'
    const detail = outcome === 'failed' ? (task.error || '').replace(/\s+/g, ' ').trim() : ''
    try {
      new Notification({
        title:
          outcome === 'failed'
            ? copy.failed
            : upload
              ? copy.uploadComplete
              : copy.complete,
        body: detail ? `${task.name}\n${detail.slice(0, 180)}` : task.name,
        silent: false
      }).show()
    } catch {
      /* notifications are best effort */
    }
  }

  /** True while a download can still make progress or is waiting for a retry. */
  private shutdownBlocked(): boolean {
    if (this.retryTimers.size > 0 || this.verifying.size > 0) return true
    for (const task of this.tasks.values()) {
      if (task.status === 'queued' || task.status === 'scheduled') return true
      if (ACTIVE.includes(task.status)) return true
      if (task.heldByQueue || this.queueHold.has(task.id)) return true
    }
    return false
  }

  /** Starts the grace period once the last active download is done. */
  private checkShutdown(): void {
    if (this.shuttingDown || this.shutdownTimer) return
    if (!this.store.settings.shutdownWhenDone || !this.shutdownSeenCompleted) return
    if (this.shutdownBlocked()) return
    this.startShutdownCountdown()
  }

  private startShutdownCountdown(): void {
    const copy = RUNTIME_COPY[this.store.settings.language] || RUNTIME_COPY.en
    this.shutdownSeenCompleted = false
    // One shot: the toggle turns off while the countdown runs, so a later
    // launch cannot surprise the user with an unexpected shutdown.
    this.store.patchSettings({ shutdownWhenDone: false })
    this.emit({ type: 'settings', settings: this.store.settings })
    this.emit({ type: 'shutdown:countdown', at: Date.now() + SHUTDOWN_DELAY_MS })
    if (!this.store.settings.focusMode && Notification.isSupported()) {
      try {
        new Notification({ title: copy.shutdownTitle, body: copy.shutdownSoon, silent: false }).show()
      } catch {
        /* notifications are best effort */
      }
    }
    this.shutdownTimer = setTimeout(() => {
      this.shutdownTimer = null
      this.performShutdown()
    }, SHUTDOWN_DELAY_MS)
  }

  cancelShutdown(reason: 'user' | 'new-download' = 'user'): void {
    if (!this.shutdownTimer) return
    clearTimeout(this.shutdownTimer)
    this.shutdownTimer = null
    this.shutdownSeenCompleted = false
    this.emit({ type: 'shutdown:canceled' })
    if (reason === 'new-download') {
      const copy = RUNTIME_COPY[this.store.settings.language] || RUNTIME_COPY.en
      this.toast('info', copy.shutdownCanceledNewDownload)
    }
  }

  private noteNewDownload(): void {
    if (this.shutdownTimer) this.cancelShutdown('new-download')
    this.shutdownSeenCompleted = false
  }

  private performShutdown(): void {
    this.emit({ type: 'shutdown:canceled' })
    const copy = RUNTIME_COPY[this.store.settings.language] || RUNTIME_COPY.en
    const failed = (err: unknown): void => {
      this.toast(
        'error',
        copy.shutdownFailed.replace('{error}', err instanceof Error ? err.message : String(err))
      )
    }
    try {
      if (process.platform === 'win32') {
        const child = spawn('shutdown', ['/s', '/t', '0'], { detached: true, stdio: 'ignore' })
        child.on('error', failed)
        child.unref()
      } else if (process.platform === 'darwin') {
        const child = spawn('osascript', ['-e', 'tell application "System Events" to shut down'], {
          detached: true,
          stdio: 'ignore'
        })
        child.on('error', failed)
        child.unref()
      } else {
        const child = spawn('systemctl', ['poweroff'], { detached: true, stdio: 'ignore' })
        child.on('error', () => {
          const fallback = spawn('shutdown', ['-h', 'now'], { detached: true, stdio: 'ignore' })
          fallback.on('error', failed)
          fallback.unref()
        })
        child.unref()
      }
    } catch (err) {
      failed(err)
    }
  }

  private handleCompleted(task: DownloadTask): void {
    task.speed = 0
    task.eta = 0
    task.connections = 0
    if (/^(sha512|sha256|sha1|md5):[a-f0-9]+$/.test(task.checksum || '')) this.verifying.add(task.id)
    void this.finishCompleted(task)
    void this.store.flush()
  }

  private async finishCompleted(task: DownloadTask): Promise<void> {
    let mismatch: string | undefined
    try {
      mismatch = await this.verifyChecksum(task)
      if (mismatch) {
        this.shutdownSeenCompleted = false
        this.patch(task, { status: 'error', error: mismatch })
        return
      }
      this.notifyResult(task, 'complete')
      await this.organizeCompleted(task)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.shutdownSeenCompleted = false
      this.patch(task, { status: 'error', error: `Could not verify completed file: ${message}` })
    } finally {
      this.verifying.delete(task.id)
      this.checkShutdown()
    }
  }

  private async verifyChecksum(task: DownloadTask): Promise<string | undefined> {
    const match = /^(sha512|sha256|sha1|md5):([a-f0-9]+)$/.exec(task.checksum || '')
    if (!match) return undefined
    const source = task.filePath || join(task.dir, task.fileName)
    if (!existsSync(source)) return undefined
    const hash = createHash(match[1])
    for await (const chunk of createReadStream(source)) hash.update(chunk)
    const actual = hash.digest('hex')
    if (actual === match[2]) return undefined
    return `Checksum mismatch. Expected ${match[1]} ${match[2]}, got ${actual}.`
  }

  private async organizeCompleted(task: DownloadTask): Promise<void> {
    if (task.kind === 'ftp' && task.ftp?.direction === 'upload') return
    // Never move files WebTorrent is still seeding; patch() retries after the
    // seeding session releases them.
    if (task.kind === 'torrent' && task.torrent?.seeding) return
    const source = task.filePath || join(task.dir, task.fileName)
    if (!existsSync(source)) return
    const settings = this.store.settings
    const destinationRoot = settings.postDownloadDir.trim()
    const category = task.category || categoryFor(task.fileName)
    const normalizedName = basename(source).toLocaleLowerCase()
    const rule = settings.organizeRules.find((candidate) => {
      const categoryMatches = !candidate.category || candidate.category === 'any' || candidate.category === category
      const nameMatches = !candidate.contains || normalizedName.includes(candidate.contains.trim().toLocaleLowerCase())
      return categoryMatches && nameMatches
    })
    const rawFolder = rule?.folder.trim()
    const safeFolder = rawFolder && rawFolder !== '.' && rawFolder !== '..'
      ? rawFolder.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.+$/g, '')
      : undefined
    if (!settings.autoOrganize && !destinationRoot && !safeFolder) return
    const folder = safeFolder || (settings.autoOrganize ? category : '')
    const destinationDir = join(destinationRoot || task.dir, folder)
    if (resolve(destinationDir) === resolve(dirname(source))) return
    let destination: string | undefined
    try {
      await ensureDir(destinationDir)
      destination = await uniquePath(destinationDir, basename(source))
      await moveSafe(source, destination)
      this.patch(task, { dir: destinationDir, filePath: destination, fileName: basename(destination) })
      const copy = RUNTIME_COPY[this.store.settings.language] || RUNTIME_COPY.en
      this.toast('success', copy.movedToCategory.replace('{category}', folder || category))
    } catch (err) {
      const copy = RUNTIME_COPY[this.store.settings.language] || RUNTIME_COPY.en
      this.toast('error', copy.organizeFailed.replace('{error}', err instanceof Error ? err.message : String(err)))
    } finally {
      releaseReservedPath(destination)
    }
  }

  toast(level: 'info' | 'success' | 'error', message: string): void {
    this.emit({ type: 'toast', level, message })
  }

  async probe(url: string, headers?: Record<string, string>): Promise<ProbeResult> {
    const probe = await this.http.probe(url, headers || {})
    return {
      url,
      finalUrl: probe.finalUrl,
      fileName: probe.fileName,
      size: probe.size,
      resumable: probe.resumable,
      contentType: probe.contentType,
      headers: probe.headers
    }
  }

  async probeFtp(input: FtpConnectInput): Promise<FtpProbeResult> {
    return this.ftp.probe(input)
  }

  async listFtp(input: FtpConnectInput): Promise<FtpListResult> {
    return this.ftp.list(input)
  }

  private async refreshLmsSites(): Promise<void> {
    const sites = await this.lmsCustomSiteStore.list()
    refreshLmsCustomSites(sites)
    this.lmsAccountStore.setProfiles(allLmsProfiles())
  }

  lmsProfiles(): LmsAuthProfile[] {
    return lmsAuthProfiles()
  }

  async lmsAccounts(): Promise<LmsAccountSummary[]> {
    return this.lmsAccountStore.list()
  }

  async lmsCustomSites(): Promise<LmsCustomSite[]> {
    return this.lmsCustomSiteStore.list()
  }

  async lmsSaveCustomSite(input: LmsCustomSiteInput): Promise<LmsCustomSite> {
    const previous = input.id
      ? (await this.lmsCustomSiteStore.list()).find((site) => site.id === input.id)
      : undefined
    const saved = await this.lmsCustomSiteStore.save(input)
    if (previous) {
      for (const oldOrigin of previous.origins) {
        if (saved.origins.includes(oldOrigin)) continue
        await this.lmsAccountStore
          .remove(`custom:${saved.id}`, oldOrigin)
          .catch(() => undefined)
      }
    }
    await this.refreshLmsSites()
    return saved
  }

  async lmsRemoveCustomSite(id: string): Promise<void> {
    const trimmed = String(id || '').trim()
    if (!trimmed) return
    await this.lmsCustomSiteStore.remove(trimmed)
    await this.lmsAccountStore.removeAllForProfile(`custom:${trimmed}`).catch(() => undefined)
    await this.refreshLmsSites()
  }

  async lmsSaveAccount(input: LmsAccountInput): Promise<LmsAccountSummary> {
    return this.lmsAccountStore.save(input)
  }

  async lmsRemoveAccount(profileId: string, origin: string): Promise<void> {
    return this.lmsAccountStore.remove(profileId, origin)
  }

  /**
   * Verifies saved or provided credentials without ever echoing secrets.
   * A failed sign-in clears the in-memory token so the next attempt logs in
   * again from scratch.
   */
  async lmsTestAccount(input: LmsAccountInput): Promise<LmsAccountTestResult> {
    const profile = findLmsProfile(input.profileId)
    if (!profile) return { ok: false, message: 'Unknown sign-in profile.' }
    let origin = (input.origin || '').trim()
    let fields: Record<string, string> | undefined = input.fields
    const provided =
      !!fields && Object.values(fields).some((value) => String(value || '').trim().length > 0)
    if (!origin && profile.fixedOrigin && profile.origins.length) origin = profile.origins[0]
    if (!provided) {
      if (!origin) return { ok: false, message: 'Enter the account details first.' }
      try {
        fields = (await this.lmsAccountStore.getFields(profile.id, origin)) || undefined
      } catch (err) {
        return { ok: false, message: (err as Error).message || 'The saved account could not be read.' }
      }
      if (!fields) return { ok: false, message: 'No saved account was found for this site.' }
    }
    if (!origin) return { ok: false, message: 'Enter the account details first.' }
    try {
      const result = await profile.login({ origin, fields: fields || {}, fetch: proxiedFetch })
      if (!result.ok) {
        profile.invalidateToken(origin)
        return { ok: false, message: result.message }
      }
      return { ok: true, message: `${profile.name} sign-in succeeded.` }
    } catch (err) {
      profile.invalidateToken(origin)
      return { ok: false, message: (err as Error).message || 'Sign-in failed.' }
    }
  }

  /**
   * Checks a course video page: configured profiles verify a saved account and
   * report the session title and qualities; other recognized sites direct the
   * user to a custom site or the browser extension capture flow.
   */
  async probeLms(url: string): Promise<LmsProbeResult> {
    const info = lmsPageInfo(url, lmsCustomMatchers())
    let host = 'unknown'
    try {
      host = new URL(url).hostname.toLowerCase()
    } catch {
      /* keep the fallback */
    }
    if (!info) {
      return {
        status: 'error',
        host,
        message: 'This is not a recognized course video page.'
      }
    }
    host = info.host
    const found = findLmsProfileForUrl(url)
    if (!found || (info.profileHint && info.profileHint !== found.profile.id)) {
      return {
        status: 'capture-required',
        host,
        pageUrl: url,
        message:
          'No supported course site profile matches this page. Add a custom site in Settings, Accounts or use the Pulse browser extension to capture the stream from the page.'
      }
    }
    const { profile, match } = found
    const base = { profileId: profile.id, profileName: profile.name, host }
    let fields: Record<string, string> | null = null
    try {
      fields = await this.lmsAccountStore.getFields(profile.id, match.origin)
    } catch (err) {
      const classified = classifyLmsError(err)
      if (classified) {
        return { status: 'auth-required', ...base, reason: classified.reason, message: classified.message }
      }
      return {
        status: 'error',
        host,
        message: (err as Error).message || 'The saved account could not be read.'
      }
    }
    if (!fields) {
      return {
        status: 'auth-required',
        ...base,
        reason: 'missing-account',
        message: `Sign in to ${profile.name} in Settings, Accounts to download this session.`
      }
    }
    try {
      const data = await profile.probe({
        origin: match.origin,
        resourceId: match.resourceId,
        pageUrl: match.pageUrl,
        fields,
        fetch: proxiedFetch
      })
      if (!data.qualities.length) {
        return {
          status: 'capture-required',
          profileId: profile.id,
          host,
          pageUrl: url,
          message:
            'No downloadable video qualities were reported for this session. Use the browser extension to capture the stream.'
        }
      }
      const defaultQuality =
        data.qualities.find((quality) => quality.id === '360')?.id || data.qualities[0].id
      return {
        status: 'ready',
        profileId: profile.id,
        profileName: profile.name,
        host,
        resourceId: match.resourceId,
        title: data.title || buildLmsFileName(null, defaultQuality, { prefix: 'course' }),
        pageUrl: match.pageUrl,
        qualities: data.qualities,
        defaultQuality,
        usedSavedAccount: true
      }
    } catch (err) {
      const classified = classifyLmsError(err)
      if (classified) {
        return { status: 'auth-required', ...base, reason: classified.reason, message: classified.message }
      }
      return {
        status: 'error',
        host,
        message: (err as Error).message || 'The course session could not be checked.'
      }
    }
  }

  async addDownload(input: AddDownloadInput): Promise<DownloadTask> {
    const rawUrl = (input.url || '').trim()
    if (!rawUrl) throw new Error('URL is empty')
    if (/^magnet:/i.test(rawUrl)) {
      return this.addTorrent({
        uri: rawUrl,
        dir: input.dir,
        queueId: input.queueId,
        start: input.start
      })
    }
    let url: string
    try {
      url = new URL(rawUrl).toString()
    } catch {
      throw new Error('This does not look like a valid URL')
    }
    const parsed = new URL(url)
    const scheme = parsed.protocol
    if (scheme === 'ftp:' || scheme === 'ftps:') {
      return this.addFtp({
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : undefined,
        secure: scheme === 'ftps:',
        username: decodeUrlPart(parsed.username) || undefined,
        password: decodeUrlPart(parsed.password) || undefined,
        remotePath: decodeUrlPart(parsed.pathname) || '/',
        fileName: input.fileName,
        dir: input.dir,
        queueId: input.queueId,
        start: input.start
      })
    }
    if (!['http:', 'https:'].includes(scheme)) {
      throw new Error(`Unsupported protocol: ${scheme}`)
    }

    const checksum = input.checksum?.trim().toLowerCase() || undefined
    if (checksum && !/^(sha512|sha256|sha1|md5):[a-f0-9]+$/.test(checksum)) {
      throw new Error('Checksum must look like sha256:<hex>.')
    }

    // Course video pages and captured LMS streams never enter the HTTP or
    // yt-dlp engines; they need validated LMS metadata instead.
    if (input.kind === 'lms' || input.lms || isLmsPageUrl(url, lmsCustomMatchers())) {
      return this.addLmsTask(url, input)
    }

    const manifest = manifestKind(url)
    const vod = input.kind === 'vod' || input.youtube?.vod === true || !!manifest
    const isPodcast = Boolean(input.podcast)
    const kind: TaskKind = isPodcast
      ? 'podcast'
      : vod || input.kind === 'youtube' || (input.kind !== 'http' && isYoutubeUrl(url))
        ? 'youtube'
        : 'http'

    const dir = input.dir?.trim() || this.store.settings.downloadDir
    await ensureDir(dir)

    const fallbackName = guessNameFromUrl(url)
    const requestedTitle = (
      input.title ||
      (input.fileName ? input.fileName.replace(/\.[^./\\]+$/, '') : '') ||
      (vod ? manifestTitle(url) : 'video')
    ).trim()
    const fileName = sanitizeFileName(
      isPodcast
        ? sanitizeFileName(input.fileName || fallbackName)
        : vod
        ? `${sanitizeFileName(requestedTitle || 'video')}.${input.youtube?.audioOnly ? 'm4a' : 'mp4'}`
        : input.fileName ||
            (kind === 'youtube'
              ? `${sanitizeFileName(input.title || 'video')}.${input.youtube?.audioOnly ? 'm4a' : 'mp4'}`
              : fallbackName)
    )

    const task: DownloadTask = {
      id: randomUUID(),
      kind,
      url,
      name: input.podcast ? input.podcast.episodeTitle : input.title || (vod ? requestedTitle || fileName : fileName),
      fileName,
      dir,
      status: input.scheduledAt && input.scheduledAt > Date.now() ? 'scheduled' : input.start === false ? 'paused' : 'queued',
      size: 0,
      downloaded: 0,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      headers: input.headers,
      cookieJar:
        kind === 'youtube' && input.cookieJar && input.cookieJar.length
          ? input.cookieJar
          : undefined,
      thumbnail: input.thumbnail,
      podcast: input.podcast,
      checksum,
      maxConnections: input.connections,
      category: categoryFor(fileName),
      order: this.nextOrder(),
      priority: 0,
      queueId: resolveQueueId(this.queues(), input.queueId || this.store.settings.defaultQueueId)
    }
    if (task.status === 'scheduled') task.scheduledAt = input.scheduledAt
    this.autoNames.add(task.id)
    if (kind === 'youtube') {
      this.autoNames.delete(task.id)
      task.name = input.title || fileName
      task.youtube = {
        title: input.title || (vod ? requestedTitle : fileName),
        uploader: input.youtube?.uploader,
        duration: input.youtube?.duration,
        thumbnail: input.thumbnail,
        quality: input.youtube?.quality,
        formatId: input.youtube?.selector || (vod ? 'best' : 'bestvideo*+bestaudio/best'),
        audioOnly: !!input.youtube?.audioOnly,
        audioFormat: input.youtube?.audioFormat,
        subtitles: input.youtube?.subtitles,
        embedThumbnail: input.youtube?.thumbnail,
        videoId: input.youtube?.videoId,
        playlistIndex: input.youtube?.playlistIndex,
        playlistCount: input.youtube?.playlistCount,
        vod: vod || undefined,
        manifest: (manifest || input.youtube?.manifest) as 'hls' | 'dash' | undefined
      }
    }
    this.tasks.set(task.id, task)
    this.lastDownloaded.set(task.id, 0)
    this.lastUploaded.set(task.id, 0)
    this.noteNewDownload()
    this.emit({ type: 'task:add', task })
    this.emitStats(true)
    this.persistSoon()
    this.enforceQueueSchedules()
    if (input.start !== false) this.schedule()
    return task
  }

  /** Creates a course video (LMS) task from validated metadata. */
  private async addLmsTask(url: string, input: AddDownloadInput): Promise<DownloadTask> {
    const validated = validateLmsAddInput(url, input)
    if (!validated.ok) throw new Error(validated.message)
    const dir = input.dir?.trim() || this.store.settings.downloadDir
    await ensureDir(dir)
    const fileName = `${sanitizeFileName(validated.fileName)}.mp4`
    const task: DownloadTask = {
      id: randomUUID(),
      kind: 'lms',
      url: validated.meta.pageUrl,
      name: validated.title,
      fileName,
      dir,
      status:
        input.scheduledAt && input.scheduledAt > Date.now()
          ? 'scheduled'
          : input.start === false
            ? 'paused'
            : 'queued',
      size: 0,
      downloaded: 0,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      // Only captured tasks keep request headers; profile tasks resolve fresh
      // auth headers on every start and never persist them.
      headers: validated.meta.captured ? input.headers : undefined,
      lms: validated.meta,
      category: categoryFor(fileName),
      order: this.nextOrder(),
      priority: 0,
      queueId: resolveQueueId(this.queues(), input.queueId || this.store.settings.defaultQueueId)
    }
    if (task.status === 'scheduled') task.scheduledAt = input.scheduledAt
    this.tasks.set(task.id, task)
    this.lastDownloaded.set(task.id, 0)
    this.lastUploaded.set(task.id, 0)
    this.noteNewDownload()
    this.emit({ type: 'task:add', task })
    this.emitStats(true)
    this.persistSoon()
    this.enforceQueueSchedules()
    if (input.start !== false) this.schedule()
    return task
  }

  async addFtp(input: AddFtpInput): Promise<DownloadTask> {
    const host = (input.host || '').trim()
    if (!host) throw new Error('Enter the FTP server address')
    let remotePath = (input.remotePath || '').trim().replace(/\\/g, '/')
    if (!remotePath) throw new Error('Enter the remote file path')
    const direction = input.direction === 'upload' ? 'upload' : 'download'
    const port =
      input.port && Number.isFinite(input.port) && input.port > 0
        ? Math.min(65535, Math.round(input.port))
        : 21
    const secure = !!input.secure
    const username = input.username?.trim() || 'anonymous'
    const password = input.password || ''

    let dir = input.dir?.trim() || this.store.settings.downloadDir
    let fileName = ''
    let filePath: string | undefined
    let size = 0

    if (direction === 'upload') {
      const localPath = input.localPath?.trim()
      if (!localPath) throw new Error('Choose a local file to upload')
      const stat = await fs.stat(localPath).catch(() => null)
      if (!stat || !stat.isFile()) throw new Error('The selected local file does not exist')
      size = stat.size
      fileName = basename(localPath)
      filePath = localPath
      dir = dirname(localPath)
      if (remotePath.endsWith('/')) remotePath = `${remotePath}${fileName}`
    } else {
      await ensureDir(dir)
      fileName = sanitizeFileName(input.fileName?.trim() || remoteFileName(remotePath))
    }

    const finalRemote = remotePath
    const encodedPath = finalRemote
      .split('/')
      .map((part, index) => (index === 0 ? part : encodeURIComponent(part)))
      .join('/')
    const urlPath = encodedPath.startsWith('/') ? encodedPath : `/${encodedPath}`
    const task: DownloadTask = {
      id: randomUUID(),
      kind: 'ftp',
      url: `${secure ? 'ftps' : 'ftp'}://${host}${port !== 21 ? `:${port}` : ''}${urlPath}`,
      name: fileName,
      fileName,
      dir,
      filePath,
      status: input.scheduledAt && input.scheduledAt > Date.now() ? 'scheduled' : input.start === false ? 'paused' : 'queued',
      size,
      downloaded: 0,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      category: categoryFor(fileName),
      order: this.nextOrder(),
      queueId: resolveQueueId(this.queues(), input.queueId || this.store.settings.defaultQueueId),
      ftp: {
        host,
        port,
        secure,
        username,
        password: password || undefined,
        remotePath: finalRemote,
        direction,
        localPath: direction === 'upload' ? filePath : undefined,
        remoteSize: direction === 'upload' ? size : undefined
      }
    }
    if (task.status === 'scheduled') task.scheduledAt = input.scheduledAt
    this.tasks.set(task.id, task)
    this.lastDownloaded.set(task.id, 0)
    this.lastUploaded.set(task.id, 0)
    this.noteNewDownload()
    this.emit({ type: 'task:add', task })
    this.emitStats(true)
    this.persistSoon()
    this.enforceQueueSchedules()
    if (input.start !== false) this.schedule()
    return task
  }

  async addTorrent(input: AddTorrentInput): Promise<DownloadTask> {
    const dir = input.dir?.trim() || this.store.settings.downloadDir
    await ensureDir(dir)
    let name = input.name?.replace(/\.torrent$/i, '') || 'Torrent'
    let uri = input.uri?.trim() || ''
    if (/^magnet:/i.test(uri)) {
      const dn = /[?&]dn=([^&]+)/.exec(uri)?.[1]
      if (dn) name = decodeUrlPart(dn.replace(/\+/g, ' '))
    }
    if (!uri && !input.data) throw new Error('No torrent source provided')
    if (/^https?:/i.test(uri) && /\.torrent($|\?)/i.test(uri)) name = guessNameFromUrl(uri).replace(/\.torrent$/i, '')

    const id = randomUUID()
    // A dropped .torrent file only arrives as base64. Persist it next to the
    // other torrent metadata so a deferred download survives an app restart.
    let torrentFile: string | undefined
    if (input.data) {
      try {
        const torrentDir = join(app.getPath('userData'), 'torrents')
        await fs.mkdir(torrentDir, { recursive: true })
        torrentFile = join(torrentDir, `pending-${id}.torrent`)
        await fs.writeFile(torrentFile, Buffer.from(input.data, 'base64'))
      } catch {
        torrentFile = undefined
      }
    }

    const task: DownloadTask = {
      id,
      kind: 'torrent',
      url: uri || `file:${input.name || 'torrent'}`,
      name: sanitizeFileName(name),
      fileName: sanitizeFileName(name),
      dir,
      status: input.scheduledAt && input.scheduledAt > Date.now() ? 'scheduled' : input.start === false ? 'paused' : 'queued',
      size: 0,
      downloaded: 0,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      category: 'other',
      order: this.nextOrder(),
      queueId: resolveQueueId(this.queues(), input.queueId || this.store.settings.defaultQueueId),
      torrent: {
        infoHash: '',
        torrentFile,
        peers: 0,
        seeds: 0,
        uploadSpeed: 0,
        uploaded: 0,
        ratio: 0,
        files: [],
        sequential: input.sequential ?? true,
        seeding: false
      }
    }
    if (task.status === 'scheduled') task.scheduledAt = input.scheduledAt
    // Stash the base64 payload / picked path on a transient field consumed by startTask.
    this.torrentPayloads.set(task.id, {
      data: input.data ? Buffer.from(input.data, 'base64') : undefined,
      file: input.fileIndices
    })
    this.tasks.set(task.id, task)
    this.lastDownloaded.set(task.id, 0)
    this.lastUploaded.set(task.id, 0)
    this.noteNewDownload()
    this.emit({ type: 'task:add', task })
    this.emitStats(true)
    this.persistSoon()
    this.enforceQueueSchedules()
    if (input.start !== false) this.schedule()
    return task
  }

  /** Removes the temporary copy of a dropped .torrent file, if one exists. */
  private async deletePendingTorrent(task: DownloadTask): Promise<void> {
    const file = task.torrent?.torrentFile
    if (!file) return
    try {
      const dir = join(app.getPath('userData'), 'torrents')
      const rel = relative(dir, file)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return
      if (!basename(rel).startsWith('pending-')) return
      await fs.unlink(file)
    } catch {
      /* already gone */
    }
  }

  private nextOrder(): number {
    const orders = [...this.tasks.values()].map((t) => t.order)
    return (orders.length ? Math.max(...orders) : 0) + 1
  }

  private persistSoon(delayMs = 700): void {
    this.store.scheduleTasksSave(() => this.list(), delayMs)
  }

  private schedule(): void {
    if (this.shuttingDown || this.quotaReached()) return
    const now = new Date()
    const queues = this.queues()
    const activeByQueue = new Map<string, number>()
    let activeTotal = 0
    for (const task of this.tasks.values()) {
      if (!ACTIVE.includes(task.status)) continue
      activeTotal++
      const queueId = resolveQueueId(queues, task.queueId)
      activeByQueue.set(queueId, (activeByQueue.get(queueId) || 0) + 1)
    }
    const limit = Math.max(1, this.store.settings.maxConcurrent)
    let globalSlots = limit - activeTotal
    if (globalSlots <= 0) return
    // Only queues that are open right now get a slot budget.
    const queueSlots = new Map<string, number>()
    for (const queue of queues) {
      if (!queueWindow(queue, now).open) continue
      const queueLimit =
        queue.maxConcurrent > 0 ? Math.min(limit, queue.maxConcurrent) : limit
      const remaining = queueLimit - (activeByQueue.get(queue.id) || 0)
      queueSlots.set(queue.id, Math.max(0, remaining))
    }
    const queued = [...this.tasks.values()]
      .filter((task) => task.status === 'queued')
      .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.order - b.order)
    for (const task of queued) {
      if (globalSlots <= 0) break
      if (this.controllers.has(task.id)) continue
      const queueId = resolveQueueId(queues, task.queueId)
      const slots = queueSlots.get(queueId)
      if (slots === undefined || slots <= 0) continue
      queueSlots.set(queueId, slots - 1)
      globalSlots--
      void this.startTask(task)
    }
  }

  /**
   * Wakes exactly at the next queue boundary. The one second ticker remains a
   * fallback for system sleep and clock changes.
   */
  private armQueueTimer(): void {
    if (this.queueTimer) {
      clearTimeout(this.queueTimer)
      this.queueTimer = null
    }
    this.queueArmedAt = Date.now()
    if (this.shuttingDown) return
    const now = new Date()
    let next: number | null = null
    for (const queue of this.queues()) {
      const change = queueWindow(queue, now).nextChange
      if (!change) continue
      const time = change.getTime()
      if (time <= now.getTime()) continue
      if (next === null || time < next) next = time
    }
    if (next === null) return
    const delay = Math.max(100, Math.min(next - Date.now() + 100, 2 ** 31 - 1))
    this.queueTimer = setTimeout(() => {
      this.queueTimer = null
      if (this.shuttingDown) return
      if (this.enforceQueueSchedules()) this.schedule()
      this.armQueueTimer()
    }, delay)
    this.queueTimer.unref?.()
  }

  private stopForQueue(task: DownloadTask): void {
    if (!ACTIVE.includes(task.status) && task.status !== 'queued') return
    this.queueHold.add(task.id)
    this.resumeFlags.add(task.id)
    task.heldByQueue = true
    this.controllers.get(task.id)?.abort()
    if (task.kind === 'torrent') this.torrent.pause(task.id)
    if (task.kind === 'youtube') this.youtube.stop(task.id)
    if (task.status === 'queued') {
      this.patch(task, { status: 'paused', speed: 0, eta: 0, connections: 0, heldByQueue: true })
    }
    this.persistSoon()
  }

  /**
   * Stops downloads whose queue schedule closed and requeues downloads that
   * were paused by a schedule once their queue opens again.
   */
  private enforceQueueSchedules(): boolean {
    const now = new Date()
    const queues = this.queues()
    const states = new Map<string, boolean>()
    let changed = false
    for (const queue of queues) {
      const open = queueWindow(queue, now).open
      states.set(queue.id, open)
      if (this.queueOpenState.get(queue.id) !== open) changed = true
    }
    this.queueOpenState = states
    for (const task of this.tasks.values()) {
      if (!ACTIVE.includes(task.status) && task.status !== 'queued') continue
      if (this.queueHold.has(task.id)) continue
      const queueId = resolveQueueId(queues, task.queueId)
      if (states.get(queueId) === false) {
        this.stopForQueue(task)
        changed = true
      }
    }
    for (const task of [...this.tasks.values()]) {
      if (!this.queueHold.has(task.id)) continue
      const queueId = resolveQueueId(queues, task.queueId)
      if (states.get(queueId) !== true) continue
      if (task.status === 'paused') {
        this.queueHold.delete(task.id)
        this.patch(task, {
          status: 'queued',
          error: undefined,
          speed: 0,
          eta: 0,
          connections: 0,
          heldByQueue: false
        })
        changed = true
      } else if (!ACTIVE.includes(task.status) && task.status !== 'queued') {
        this.queueHold.delete(task.id)
        task.heldByQueue = false
      }
    }
    return changed
  }

  private async startTask(task: DownloadTask): Promise<void> {
    if (this.controllers.has(task.id) || this.shuttingDown || this.quotaReached()) return
    const controller = new AbortController()
    this.controllers.set(task.id, controller)
    const run = (async (): Promise<void> => {
      const handle: TaskHandle = {
        task,
        signal: controller.signal,
        patch: (patch) => this.patch(task, patch),
        toast: (level, message) => this.toast(level, message)
      }
      this.patch(task, { status: 'connecting', error: undefined, speed: 0, eta: 0 })
      this.emitStats(true)
      const wantsResume = this.resumeFlags.has(task.id)
      this.resumeFlags.delete(task.id)
      try {
        if (task.kind === 'http' || task.kind === 'podcast') {
          const resume = wantsResume || task.downloaded > 0
          await this.http.start(handle, resume)
        } else if (task.kind === 'youtube') {
          const yt = task.youtube
          await this.youtube.start(handle, {
            audioOnly: !!yt?.audioOnly,
            extractAudio: yt?.audioFormat === 'mp3',
            subtitles: !!yt?.subtitles,
            thumbnail: !!yt?.embedThumbnail
          })
        } else if (task.kind === 'ftp') {
          await this.ftp.start(handle)
        } else if (task.kind === 'lms') {
          const resume = wantsResume || task.downloaded > 0
          await this.lmsEngine.start(handle, resume)
        } else {
          const payload = this.torrentPayloads.get(task.id)
          this.torrentPayloads.delete(task.id)
          await this.torrent.startOrResume(handle, {
            uri: task.url,
            data: payload?.data,
            torrentFile: task.torrent?.torrentFile,
            sequential: task.torrent?.sequential ?? true,
            fileIndices: payload?.file
          })
        }
      } catch (err) {
        if (!controller.signal.aborted && this.tasks.get(task.id) === task) {
          this.patch(task, {
            status: 'error',
            error: (err as Error).message || 'Download failed',
            speed: 0,
            eta: 0,
            connections: 0
          })
        }
      } finally {
        if (this.controllers.get(task.id) === controller) this.controllers.delete(task.id)
        if (this.tasks.get(task.id) === task) {
          if (
            ACTIVE.includes(task.status) &&
            (task.kind !== 'torrent' || controller.signal.aborted || this.torrent.status() !== 'ready')
          ) {
            // Engine returned without an explicit terminal state. An abort from a
            // queue window, pause or cancel must also settle the task as paused so
            // the UI never shows a download with no controller.
            this.patch(task, { status: 'paused', speed: 0, eta: 0, connections: 0 })
          }
          if ((task.status === 'completed' || task.status === 'error') && this.queueHold.has(task.id)) {
            this.queueHold.delete(task.id)
            this.patch(task, { heldByQueue: false })
          }
          // Record any final byte delta + per-lane attribution immediately BEFORE advancing
          // lastDownloaded so sub-second downloads and completion jumps are never dropped.
          this.recordTaskUsage(task, Date.now())
          this.emitStats(true)
        }
        this.schedule()
      }
    })()
    this.runningTasks.set(task.id, run)
    try {
      await run
    } finally {
      if (this.runningTasks.get(task.id) === run) this.runningTasks.delete(task.id)
    }
  }

  private async waitForStop(id: string, timeoutMs = 5000): Promise<void> {
    for (let elapsed = 0; elapsed < timeoutMs && this.controllers.has(id); elapsed += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  pause(id: string): void {
    const task = this.tasks.get(id)
    if (!task) return
    this.clearAutoRetry(id)
    this.quotaHeld.delete(id)
    this.queueHold.delete(id)
    task.heldByQueue = false
    if (!ACTIVE.includes(task.status) && task.status !== 'queued') {
      // Pausing a failed download also cancels its pending auto-retry.
      this.persistSoon()
      this.checkShutdown()
      return
    }
    delete task.scheduledAt
    task.queuedForLater = false
    this.resumeFlags.add(id)
    this.controllers.get(id)?.abort()
    if (task.kind === 'torrent') this.torrent.pause(id)
    if (task.kind === 'youtube') this.youtube.stop(id)
    if (task.status === 'queued') {
      this.patch(task, {
        status: 'paused',
        speed: 0,
        eta: 0,
        connections: 0,
        heldByQueue: false,
        queuedForLater: false
      })
    } else {
      this.persistSoon()
    }
  }

  pauseAll(): number {
    let count = 0
    for (const task of this.tasks.values()) {
      if (ACTIVE.includes(task.status) || task.status === 'queued') {
        this.pause(task.id)
        count++
      }
    }
    return count
  }

  pauseTasks(ids: string[]): number {
    let count = 0
    for (const id of ids) {
      const task = this.tasks.get(id)
      if (!task) continue
      if (!ACTIVE.includes(task.status) && task.status !== 'queued') continue
      this.pause(id)
      count++
    }
    return count
  }

  async resume(id: string): Promise<void> {
    const task = this.tasks.get(id)
    if (!task) return
    if (task.syncNeedsFreshLink) {
      this.toast('error', 'This Pulse Sync download needs a fresh link before it can resume.')
      return
    }
    if (!RESUMABLE.includes(task.status) && task.status !== 'scheduled') return
    // Pressing resume on a scheduled download starts it now and drops the timer.
    delete task.scheduledAt
    this.queueHold.delete(id)
    this.quotaHeld.delete(id)
    this.resumeFlags.add(id)
    this.patch(task, {
      status: 'queued',
      error: undefined,
      speed: 0,
      eta: 0,
      connections: 0,
      heldByQueue: false,
      queuedForLater: false
    })
    this.enforceQueueSchedules()
    this.schedule()
  }

  resumeTasks(ids: string[]): number {
    let count = 0
    for (const id of ids) {
      const task = this.tasks.get(id)
      if (!task || !RESUMABLE.includes(task.status) || task.syncNeedsFreshLink) continue
      delete task.scheduledAt
      this.queueHold.delete(id)
      this.quotaHeld.delete(id)
      this.resumeFlags.add(id)
      this.patch(task, {
        status: 'queued',
        error: undefined,
        speed: 0,
        eta: 0,
        connections: 0,
        heldByQueue: false,
        queuedForLater: false
      })
      count++
    }
    if (count > 0) {
      this.enforceQueueSchedules()
      this.schedule()
    }
    return count
  }

  /**
   * Parks downloads from the browser prompt's Add to queue action. They keep
   * their queue assignment and show as queued, but do not start until the user
   * presses Resume. Download now uses startTasksNow instead.
   */
  queueTasksLater(ids: string[], queueId?: string): number {
    const queues = this.queues()
    const resolved = queueId ? resolveQueueId(queues, queueId) : null
    let count = 0
    for (const id of new Set(ids)) {
      const task = this.tasks.get(id)
      if (!task) continue
      if (!RESUMABLE.includes(task.status) && task.status !== 'queued') continue
      delete task.scheduledAt
      this.queueHold.delete(id)
      this.quotaHeld.delete(id)
      this.resumeFlags.delete(id)
      this.patch(task, {
        status: 'paused',
        error: undefined,
        speed: 0,
        eta: 0,
        connections: 0,
        heldByQueue: false,
        queuedForLater: true,
        ...(resolved ? { queueId: resolved } : {})
      })
      count++
    }
    if (count > 0) this.emitStats(true)
    return count
  }

  /**
   * Starts downloads immediately. Used by the browser prompt's Download now
   * action, which intentionally bypasses queue windows and the concurrency
   * limit.
   */
  startTasksNow(ids: string[]): number {
    if (this.shuttingDown || this.quotaReached()) return 0
    let count = 0
    for (const id of new Set(ids)) {
      const task = this.tasks.get(id)
      if (!task) continue
      if (task.syncNeedsFreshLink) continue
      if (!RESUMABLE.includes(task.status) && task.status !== 'queued') continue
      if (this.controllers.has(id)) continue
      delete task.scheduledAt
      this.quotaHeld.delete(id)
      // Shield the forced start from queue-window enforcement so "Download
      // now" really starts now, even outside the queue's allowed hours.
      this.queueHold.add(id)
      this.resumeFlags.add(id)
      this.patch(task, {
        status: 'queued',
        error: undefined,
        speed: 0,
        eta: 0,
        connections: 0,
        heldByQueue: false,
        queuedForLater: false
      })
      count++
      void this.startTask(task)
    }
    return count
  }

  /**
   * Continue an interrupted HTTP download with a freshly issued URL. Only the
   * source changes: the destination, partial file and byte offsets are kept, so
   * links that expire mid-download can be replaced without losing progress.
   */
  async resumeWithUrl(id: string, rawUrl: string): Promise<ResumeWithUrlResult> {
    const task = this.tasks.get(id)
    if (!task) return { ok: false, error: 'Download not found.' }
    if (task.kind !== 'http' && task.kind !== 'podcast') {
      return { ok: false, error: 'Only direct HTTP downloads can use a new link.' }
    }
    if (task.status === 'completed') {
      return { ok: false, error: 'This download is already complete.' }
    }
    const trimmed = (rawUrl || '').trim()
    let url: string
    try {
      url = new URL(trimmed).toString()
    } catch {
      return { ok: false, error: 'Enter a valid HTTP or HTTPS link.' }
    }
    if (!/^https?:$/.test(new URL(url).protocol)) {
      return { ok: false, error: 'Enter a valid HTTP or HTTPS link.' }
    }
    if (ACTIVE.includes(task.status)) {
      this.controllers.get(id)?.abort()
      // Let the running engine unwind and persist its final sidecar state
      // before the metadata is rewritten for the new link.
      await this.waitForStop(id)
      if (this.controllers.has(id)) {
        return { ok: false, error: 'Could not stop the current download. Pause it first.' }
      }
    }
    const prepared = await this.http.resumeWithUrl(task, url)
    if (!prepared.ok) return { ok: false, error: prepared.error }
    const restarted = !!prepared.restarted
    delete task.scheduledAt
    this.queueHold.delete(id)
    this.quotaHeld.delete(id)
    this.patch(task, {
      url,
      status: 'queued',
      error: undefined,
      linkExpired: false,
      syncNeedsFreshLink: false,
      speed: 0,
      eta: 0,
      connections: 0,
      downloaded: restarted ? 0 : task.downloaded,
      segments: restarted ? undefined : task.segments,
      size: restarted ? prepared.size || 0 : task.size || prepared.size || 0,
      resumable: restarted ? undefined : task.resumable,
      heldByQueue: false,
      queuedForLater: false
    })
    this.resumeFlags.add(id)
    this.enforceQueueSchedules()
    this.schedule()
    return { ok: true, restarted }
  }


  /**
   * Pause a direct HTTP download and snapshot its partial state into a Pulse
   * Sync bundle for the existing Pulse Share transport. The source task stays
   * paused on this device; nothing is deleted when the other device accepts.
   */
  async preparePulseSyncBundle(taskId: string, stagingDir: string): Promise<PulseSyncBundleInfo> {
    const task = this.tasks.get(taskId)
    if (!task) throw new Error('Download not found.')
    if (task.kind !== 'http') {
      throw new Error('Only direct HTTP downloads can continue on another device.')
    }
    if (task.status === 'completed') throw new Error('This download is already complete.')
    if (ACTIVE.includes(task.status) || task.status === 'queued' || task.status === 'scheduled') {
      this.pause(taskId)
      if (this.controllers.has(taskId)) await this.waitForStop(taskId)
      if (this.controllers.has(taskId)) {
        throw new Error('Could not pause this download for Pulse Sync. Pause it first, then retry.')
      }
    }
    if (this.tasks.get(taskId) !== task) throw new Error('Download not found.')
    return createDesktopPulseSyncBundle(task, stagingDir)
  }

  /**
   * Import a Pulse Sync bundle received through Pulse Share. The partial data
   * is reconstructed into the normal .pulse-part/.pulse-meta state and only
   * missing ranges are requested. If the origin link expired, changed, or no
   * longer supports Range, the task is kept paused with its partial data and
   * the existing fresh-link flow is required before it can resume.
   */
  async importPulseSyncBundle(
    bundlePath: string,
    peerAlias: string
  ): Promise<{ task: DownloadTask; blockedReason?: string }> {
    const { manifest } = await readPulseSyncBundle(bundlePath)
    const dir = this.store.settings.downloadDir
    await ensureDir(dir)
    const finalPath = await uniquePath(dir, sanitizeFileName(manifest.fileName))
    const fileName = basename(finalPath)
    const partPath = `${finalPath}.pulse-part`
    const metaPath = `${finalPath}.pulse-meta`

    let probe: Awaited<ReturnType<HttpEngine['probe']>> | null = null
    let blockedReason: string | undefined
    if (manifest.downloadedBytes < manifest.totalSize) {
      const syncSettings = this.store.settings
      const { lanes: resolvedLanes, vpnStatus } = await resolveEffectiveLanes(syncSettings, {
        targetUrl: manifest.url
      }).catch(() => ({ lanes: [] as import('@shared/types').NetworkLane[], vpnStatus: undefined }))
      if (syncSettings.multiNetwork && resolvedLanes.length === 0 && !vpnStatus?.blocksDirectBypass) {
        blockedReason =
          'All network lanes are disabled. Enable at least one adapter or proxy lane before continuing this Pulse Sync download.'
      } else {
        const probeCandidates: Array<import('@shared/types').NetworkLane | null> =
          resolvedLanes.length > 0 ? resolvedLanes : [null]
        let lastProbeErr: unknown = null
        for (const lane of probeCandidates) {
          try {
            probe = await this.http.probe(manifest.url, {}, syncSettings.userAgent, lane)
            break
          } catch (err) {
            lastProbeErr = err
          }
        }
        if (!probe) {
          blockedReason = `The download link could not be reached (${(lastProbeErr as Error)?.message || String(lastProbeErr)}). Add a fresh link to continue without losing the transferred progress.`
        }
      }
      if (probe) {
        if (probe.size > 0 && probe.size !== manifest.totalSize) {
          blockedReason =
            'The file on the server changed size since the other device downloaded it. Add a fresh link for the same file to continue safely.'
        } else if (manifest.downloadedBytes > 0 && !probe.resumable) {
          blockedReason =
            'This link no longer supports resume (Range requests). Add a fresh link to continue without losing the transferred progress.'
        } else if (!pulseSyncValidatorsMatch(manifest, probe)) {
          blockedReason =
            'The file on the server changed since the other device downloaded it. Add a fresh link for the same file to continue safely.'
        }
      }
    }

    try {
      await reconstructPulseSyncPart(bundlePath, partPath)
      const segments = buildDesktopSyncSegments(
        manifest.totalSize,
        manifest.ranges,
        this.store.settings.connections
      )
      const complete = manifest.downloadedBytes >= manifest.totalSize
      if (complete) {
        await fs.rename(partPath, finalPath)
      } else {
        const meta = {
          version: 1,
          finalUrl: probe?.finalUrl || manifest.url,
          size: manifest.totalSize,
          etag: probe?.etag || manifest.etag,
          lastModified: probe?.lastModified || manifest.lastModified,
          resumable: probe?.resumable ?? true,
          segments,
          downloaded: manifest.downloadedBytes,
          savedAt: Date.now()
        }
        await fs.writeFile(metaPath, JSON.stringify(meta), { encoding: 'utf8', flag: 'wx' })
      }

      const now = Date.now()
      const task: DownloadTask = {
        id: randomUUID(),
        kind: 'http',
        url: manifest.url,
        name: fileName,
        fileName,
        dir,
        filePath: finalPath,
        status: complete ? 'completed' : blockedReason ? 'paused' : 'queued',
        size: manifest.totalSize,
        downloaded: manifest.downloadedBytes,
        speed: 0,
        eta: 0,
        connections: 0,
        createdAt: now,
        updatedAt: now,
        completedAt: complete ? now : undefined,
        error: blockedReason,
        linkExpired: blockedReason ? true : undefined,
        syncNeedsFreshLink: blockedReason ? true : undefined,
        syncImported: complete ? undefined : true,
        resumable: probe?.resumable ?? true,
        segments: complete ? undefined : segments,
        category: categoryFor(fileName),
        order: this.nextOrder(),
        priority: 0,
        queueId: resolveQueueId(this.queues(), this.store.settings.defaultQueueId)
      }
      this.tasks.set(task.id, task)
      this.lastDownloaded.set(task.id, task.downloaded)
      this.lastUploaded.set(task.id, 0)
      this.noteNewDownload()
      this.emit({ type: 'task:add', task })
      this.emitStats(true)
      this.persistSoon()
      if (!complete && !blockedReason) {
        this.resumeFlags.add(task.id)
        this.enforceQueueSchedules()
        this.schedule()
      }
      this.toast(
        blockedReason ? 'info' : 'success',
        blockedReason
          ? `"${fileName}" arrived from ${peerAlias} and is paused until a fresh link is added.`
          : `"${fileName}" will continue on this device from ${peerAlias}.`
      )
      return { task, blockedReason }
    } catch (err) {
      await fs.unlink(partPath).catch(() => undefined)
      await fs.unlink(metaPath).catch(() => undefined)
      releaseReservedPath(finalPath)
      throw err
    }
  }

  async cancel(id: string): Promise<void> {
    const task = this.tasks.get(id)
    if (!task) return
    this.clearAutoRetry(id)
    this.queueHold.delete(id)
    this.quotaHeld.delete(id)
    delete task.scheduledAt
    this.controllers.get(id)?.abort()
    if (task.kind === 'youtube') this.youtube.stop(id)
    if (this.controllers.has(id)) await this.waitForStop(id)
    if (this.tasks.get(id) !== task) return
    if (task.kind === 'torrent') {
      this.torrent.pause(id)
      await this.torrent.remove(id)
    }
    if (this.tasks.get(id) !== task) return
    this.patch(task, {
      status: 'paused',
      speed: 0,
      eta: 0,
      connections: 0,
      heldByQueue: false,
      queuedForLater: false
    })
  }

  async remove(id: string, deleteFile: boolean): Promise<void> {
    const task = this.tasks.get(id)
    if (!task) return
    this.clearAutoRetry(id)
    this.queueHold.delete(id)
    this.quotaHeld.delete(id)
    this.resumeFlags.delete(id)
    this.controllers.get(id)?.abort()
    if (task.kind === 'youtube') this.youtube.stop(id)
    // Wait for the engine to finish unwinding before removing the task record
    // and deleting files, otherwise an aborted write can recreate them.
    if (this.controllers.has(id)) await this.waitForStop(id)
    if (this.controllers.get(id)) this.controllers.delete(id)
    if (this.tasks.get(id) !== task) return
    if (task.kind === 'torrent') {
      this.torrent.pause(id)
      await this.torrent.remove(id)
      await this.deletePendingTorrent(task)
    }
    this.tasks.delete(id)
    this.lastDownloaded.delete(id)
    this.lastUploaded.delete(id)
    this.lastTaskLaneBytes.delete(id)
    this.autoNames.delete(id)
    this.queueHold.delete(id)
    this.quotaHeld.delete(id)
    this.torrentPayloads.delete(id)
    this.resumeFlags.delete(id)
    if (deleteFile) await this.deleteFiles(task)
    this.emit({ type: 'task:remove', id })
    this.persistSoon()
    this.emitStats(true)
    this.checkShutdown()
    this.schedule()
  }

  /** Removes several downloads at once and reports how many were removed. */
  async removeTasks(ids: string[], deleteFile: boolean): Promise<number> {
    let removed = 0
    for (const id of new Set(ids)) {
      if (!this.tasks.has(id)) continue
      await this.remove(id, deleteFile)
      removed++
    }
    return removed
  }

  /** Moves downloads to another queue, keeping their running state intact. */
  setTasksQueue(ids: string[], queueId: string): number {
    const queues = this.queues()
    const resolved = resolveQueueId(queues, queueId)
    let count = 0
    for (const id of new Set(ids)) {
      const task = this.tasks.get(id)
      if (!task || task.queueId === resolved) continue
      const wasHeld = this.queueHold.delete(id)
      this.patch(task, {
        queueId: resolved,
        ...(wasHeld
          ? {
              status: 'queued' as TaskStatus,
              error: undefined,
              speed: 0,
              eta: 0,
              connections: 0,
              heldByQueue: false
            }
          : {})
      })
      count++
    }
    if (count > 0) {
      this.enforceQueueSchedules()
      this.schedule()
      this.armQueueTimer()
    }
    return count
  }

  setTaskPriority(id: string, priority: number): void {
    const task = this.tasks.get(id)
    if (!task) return
    this.patch(task, { priority: Math.max(-2, Math.min(2, Math.round(priority))) })
    this.schedule()
  }

  updateTorrentTrackers(id: string, trackers: string[]): void {
    const task = this.tasks.get(id)
    if (!task || task.kind !== 'torrent' || !task.torrent) throw new Error('Torrent task was not found.')
    const normalized = this.torrent.updateTrackers(id, trackers)
    this.patch(task, { torrent: { ...task.torrent, trackers: normalized } })
  }

  updateTorrentFiles(id: string, fileIndices: number[]): void {
    const task = this.tasks.get(id)
    if (!task || task.kind !== 'torrent' || !task.torrent) throw new Error('Torrent task was not found.')
    const files = this.torrent.updateFiles(id, fileIndices)
    this.patch(task, { torrent: { ...task.torrent, files } })
  }

  private safeInside(dir: string, target: string): boolean {
    const rel = relative(dir, target)
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
  }

  private async deleteFiles(task: DownloadTask): Promise<void> {
    // Upload tasks point at the user's source file. Never delete it with the
    // task, even when the user asks to remove the transferred data.
    if (task.kind === 'ftp' && task.ftp?.direction === 'upload') return
    const targets = new Set<string>()
    if (task.filePath) targets.add(task.filePath)
    if (task.kind === 'http' || task.kind === 'ftp' || task.kind === 'podcast') {
      if (task.filePath) {
        targets.add(`${task.filePath}.pulse-part`)
        if (task.kind === 'http' || task.kind === 'podcast') targets.add(`${task.filePath}.pulse-meta`)
      }
      if (!task.filePath) {
        const guess = join(task.dir, task.fileName)
        targets.add(guess)
        targets.add(`${guess}.pulse-part`)
        if (task.kind === 'http' || task.kind === 'podcast') targets.add(`${guess}.pulse-meta`)
      }
    }
    if (task.kind === 'torrent' && task.torrent?.files?.length) {
      const base = task.filePath || task.dir
      for (const file of task.torrent.files) {
        if (!file?.path) continue
        targets.add(join(base, file.path))
      }
    }
    if (task.kind === 'lms') {
      // Course videos can leave partial MP4, HLS state, and temp TS files
      // behind; lmsDeleteTargets covers every sidecar the engine may own.
      for (const target of lmsDeleteTargets(task)) targets.add(target)
    }
    for (const target of targets) {
      if (!this.safeInside(task.dir, target)) continue
      try {
        await fs.rm(target, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }

  async retry(id: string): Promise<void> {
    const task = this.tasks.get(id)
    if (!task) return
    this.clearAutoRetry(id)
    delete task.scheduledAt
    this.queueHold.delete(id)
    this.quotaHeld.delete(id)
    this.resumeFlags.add(id)
    this.patch(task, {
      status: 'queued',
      error: undefined,
      speed: 0,
      eta: 0,
      connections: 0,
      heldByQueue: false,
      queuedForLater: false
    })
    this.enforceQueueSchedules()
    this.schedule()
  }

  reveal(id: string): void {
    const task = this.tasks.get(id)
    if (!task) return
    const target = task.filePath && existsSync(task.filePath) ? task.filePath : task.dir
    if (existsSync(target)) shell.showItemInFolder(target)
    else void shell.openPath(task.dir)
  }

  async open(id: string): Promise<void> {
    const task = this.tasks.get(id)
    if (!task) return
    const target = task.filePath || join(task.dir, task.fileName)
    if (existsSync(target)) {
      const err = await shell.openPath(target)
      if (err) this.toast('error', `Could not open the file: ${err}`)
    } else {
      this.toast('info', 'The file is not on disk yet.')
    }
  }

  clearCompleted(): void {
    for (const task of [...this.tasks.values()]) {
      if (task.status !== 'completed') continue
      this.clearAutoRetry(task.id)
      this.autoNames.delete(task.id)
      this.resumeFlags.delete(task.id)
      this.queueHold.delete(task.id)
      this.quotaHeld.delete(task.id)
      this.torrentPayloads.delete(task.id)
      if (task.kind === 'torrent') void this.torrent.remove(task.id)
      this.tasks.delete(task.id)
      this.lastDownloaded.delete(task.id)
      this.lastUploaded.delete(task.id)
      this.lastTaskLaneBytes.delete(task.id)
      this.emit({ type: 'task:remove', id: task.id })
    }
    this.persistSoon()
    this.emitStats(true)
  }

  updateSettings(patch: Partial<Settings>): Settings {
    validateMcpSettingsPatch(patch)
    const prev = this.store.settings
    let nextPatch = patch
    if (patch.proxy !== undefined) {
      const parsed = parseProxy(patch.proxy)
      if (!parsed.ok) throw new Error('The proxy address is not valid.')
      const nextUrl = parsed.proxy?.url ?? ''
      nextPatch = { ...nextPatch, proxy: nextUrl }
      // Keep an auto-migrated legacy proxy lane synchronized when the global proxy tab changes.
      const baseLanes = Array.isArray(nextPatch.networkLanes)
        ? nextPatch.networkLanes
        : prev.networkLanes
      if (Array.isArray(baseLanes) && baseLanes.some((l) => l.id === 'proxy:legacy')) {
        const synced = nextUrl
          ? baseLanes.map((l) =>
              l.id === 'proxy:legacy'
                ? { ...l, proxyUrl: nextUrl, label: proxyLaneLabel(nextUrl) }
                : l
            )
          : baseLanes.filter((l) => l.id !== 'proxy:legacy')
        nextPatch = { ...nextPatch, networkLanes: synced }
      }
    }
    if ('laneUsage' in nextPatch) {
      const { laneUsage: _ignored, ...rest } = nextPatch
      nextPatch = rest
    }
    let pendingLaneUsage: Settings['laneUsage'] | undefined
    if (nextPatch.networkLanes !== undefined) {
      const normalizedLanes = normalizeNetworkLanes(nextPatch.networkLanes)
      nextPatch = {
        ...nextPatch,
        networkLanes: normalizedLanes
      }
      // Commit billing reset-day changes immediately so next reset never waits on an unrelated settle().
      const prevById = new Map((prev.networkLanes || []).map((l) => [l.id, l]))
      for (const lane of normalizedLanes) {
        const prevDay = prevById.get(lane.id)?.quotaResetDay ?? 1
        const nextDay = lane.quotaResetDay ?? 1
        if (prevDay !== nextDay) {
          this.laneQuota.setBillingResetDay(lane.id, nextDay)
        }
      }
      if (this.laneQuota.isDirty()) {
        pendingLaneUsage = this.laneQuota.snapshot()
        this.laneQuota.clearDirty()
      }
    }
    if (patch.vpnMultiNetworkPolicy !== undefined) {
      nextPatch = {
        ...nextPatch,
        vpnMultiNetworkPolicy: normalizeVpnPolicy(patch.vpnMultiNetworkPolicy)
      }
    }
    if (patch.networkBindingMode !== undefined) {
      const mode = normalizeBindingMode(patch.networkBindingMode)
      nextPatch = { ...nextPatch, networkBindingMode: mode }
      setNetworkBindingMode(mode)
    }
    if (patch.phoneCoolMbps !== undefined) {
      const n = Number(patch.phoneCoolMbps)
      nextPatch = {
        ...nextPatch,
        phoneCoolMbps: Number.isFinite(n) && n >= 1 ? Math.min(1000, Math.round(n)) : 20
      }
    }
    if (patch.maxConcurrent !== undefined) {
      const n = Number(patch.maxConcurrent)
      nextPatch = { ...nextPatch, maxConcurrent: Number.isFinite(n) ? Math.max(1, Math.min(20, Math.round(n))) : 3 }
    }
    if (patch.connections !== undefined) {
      const n = Number(patch.connections)
      nextPatch = { ...nextPatch, connections: Number.isFinite(n) ? Math.max(1, Math.min(32, Math.round(n))) : 8 }
    }
    if (patch.globalSpeedLimit !== undefined) {
      const n = Number(patch.globalSpeedLimit)
      nextPatch = { ...nextPatch, globalSpeedLimit: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0 }
    }
    if (patch.monthlyDownloadLimit !== undefined) {
      const n = Number(patch.monthlyDownloadLimit)
      nextPatch = { ...nextPatch, monthlyDownloadLimit: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0 }
    }
    if (patch.torrentPort !== undefined) {
      const n = Number(patch.torrentPort)
      nextPatch = { ...nextPatch, torrentPort: Number.isInteger(n) && n >= 0 && n <= 65535 ? n : 0 }
    }
    if (patch.torrentUploadLimit !== undefined) {
      const n = Number(patch.torrentUploadLimit)
      nextPatch = { ...nextPatch, torrentUploadLimit: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0 }
    }
    if (patch.torrentSeedRatio !== undefined) {
      const n = Number(patch.torrentSeedRatio)
      nextPatch = { ...nextPatch, torrentSeedRatio: Number.isFinite(n) && n > 0 ? Math.min(100, n) : 0 }
    }
    if (pendingLaneUsage) {
      nextPatch = { ...nextPatch, laneUsage: pendingLaneUsage }
    }
    const settings = this.store.patchSettings(nextPatch)
    if (patch.torrentRssFeeds !== undefined) this.armTorrentRss()
    if (patch.nyaaWatchlist !== undefined) this.armNyaaWatchlist()
    if (patch.podcastSubscriptions !== undefined) this.armPodcastSubscriptions()
    if (patch.ytdlpAutoCheck !== undefined) this.armYtdlpAutoCheck()
    if (nextPatch.proxy !== undefined) {
      configureProxy(settings.proxy)
    }
    if (
      patch.multiNetwork !== undefined ||
      patch.networkAdapters !== undefined ||
      patch.networkLanes !== undefined ||
      patch.vpnMultiNetworkPolicy !== undefined ||
      patch.networkBindingMode !== undefined ||
      nextPatch.proxy !== undefined
    ) {
      this.lastNetSignature = ''
      void this.reconcileActiveNetworks(true)
    }
    if (patch.globalSpeedLimit !== undefined) {
      this.throttle.setLimit(settings.globalSpeedLimit)
      this.torrent.setLimit(settings.globalSpeedLimit)
    }
    if (patch.torrentUploadLimit !== undefined) this.torrent.setUploadLimit(settings.torrentUploadLimit)
    if (patch.maxConcurrent !== undefined) this.schedule()
    if (patch.monthlyDownloadLimit !== undefined) {
      if (this.quotaReached()) this.enforceQuota()
      else {
        this.releaseQuotaHolds()
        this.schedule()
      }
    }
    if (patch.queues !== undefined || patch.defaultQueueId !== undefined) {
      const queues = normalizeQueues(settings.queues)
      settings.queues = queues
      settings.defaultQueueId = resolveQueueId(queues, settings.defaultQueueId)
      for (const task of this.tasks.values()) {
        const next = resolveQueueId(queues, task.queueId)
        if (task.queueId === next) continue
        this.patch(task, { queueId: next })
      }
      this.persistSoon()
      this.queueOpenState.clear()
      this.enforceQueueSchedules()
      this.schedule()
      this.armQueueTimer()
    }
    if (patch.downloadDir && patch.downloadDir !== prev.downloadDir) {
      void ensureDir(settings.downloadDir)
    }
    if (patch.ytDlpPath !== undefined || patch.ffmpegPath !== undefined) {
      void this.refreshTools()
    }
    if (patch.launchAtStartup !== undefined || patch.startMinimized !== undefined) {
      const previous = this.autostartApply
      this.autostartApply = previous
        .catch(() => undefined)
        .then(() => applyLaunchAtStartup(settings.launchAtStartup, settings.startMinimized))
    }
    if (patch.theme !== undefined) {
      nativeTheme.themeSource = settings.theme
    }
    if (patch.shutdownWhenDone !== undefined) {
      if (settings.shutdownWhenDone) {
        // Re-arming always starts a fresh batch and drops any old countdown.
        this.cancelShutdown('user')
        this.shutdownSeenCompleted = false
        const copy = RUNTIME_COPY[settings.language] || RUNTIME_COPY.en
        this.toast('info', copy.shutdownArmed)
      } else {
        this.cancelShutdown('user')
        this.shutdownSeenCompleted = false
      }
    }
    this.emit({ type: 'settings', settings })
    this.emitStats(true)
    return settings
  }

  /**
   * Wait for queued OS autostart changes and write persisted state to disk.
   * IPC handlers use this so a successful response means the setting is durable.
   */
  async persistSettings(): Promise<boolean> {
    await this.autostartApply
    return this.store.flush()
  }

  updateTorrentRss(feeds: Settings['torrentRssFeeds']): void {
    const normalized = feeds.map((feed) => {
      let parsed: URL
      try { parsed = new URL(feed.url.trim()) } catch { throw new Error('Invalid torrent RSS feed URL.') }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Torrent RSS feeds must use HTTP or HTTPS.')
      return {
        ...feed,
        url: parsed.toString(),
        intervalMinutes: Math.max(5, Math.min(1440, Math.round(feed.intervalMinutes || 15))),
        knownItems: (feed.knownItems || []).slice(-500),
        // Older feeds always downloaded automatically, so undefined keeps that behavior.
        autoDownload: feed.autoDownload !== false
      }
    })
    this.store.patchSettings({ torrentRssFeeds: normalized })
    this.emit({ type: 'settings', settings: this.store.settings })
    this.armTorrentRss()
  }

  updateNyaaWatchlist(watches: NyaaWatch[]): void {
    const normalized = watches.map((watch) => ({
      ...watch,
      query: watch.query.trim(),
      intervalMinutes: Math.max(5, Math.min(1440, Math.round(watch.intervalMinutes || 15))),
      knownIds: (watch.knownIds || []).slice(-500),
      autoDownload: watch.autoDownload === true
    })).filter((watch) => watch.query)
    this.store.patchSettings({ nyaaWatchlist: normalized })
    this.emit({ type: 'settings', settings: this.store.settings })
    this.armNyaaWatchlist()
  }

  scheduleTask(id: string, at: number | null): void {
    const task = this.tasks.get(id)
    if (!task || task.status === 'completed') return
    this.clearAutoRetry(id)
    if (at !== null && Number.isFinite(at) && at > Date.now()) {
      if (ACTIVE.includes(task.status)) this.pause(id)
      this.queueHold.delete(id)
      this.quotaHeld.delete(id)
      this.patch(task, {
        status: 'scheduled',
        scheduledAt: Math.round(at),
        queuedForLater: false,
        heldByQueue: false
      })
      this.emitStats(true)
      return
    }
    const pastSchedule = at !== null && Number.isFinite(at)
    if (task.status === 'scheduled' || (pastSchedule && RESUMABLE.includes(task.status))) {
      delete task.scheduledAt
      this.queueHold.delete(id)
      this.quotaHeld.delete(id)
      if (at === null && task.status === 'scheduled') {
        this.patch(task, { status: 'paused', heldByQueue: false })
      } else {
        this.resumeFlags.add(id)
        this.patch(task, {
          status: 'queued',
          error: undefined,
          speed: 0,
          eta: 0,
          connections: 0,
          heldByQueue: false,
          queuedForLater: false
        })
        this.enforceQueueSchedules()
        this.schedule()
      }
      this.emitStats(true)
    }
  }

  private armYtdlpAutoCheck(): void {
    if (this.ytdlpAutoDelay) clearTimeout(this.ytdlpAutoDelay)
    if (this.ytdlpAutoTimer) clearInterval(this.ytdlpAutoTimer)
    this.ytdlpAutoDelay = null
    this.ytdlpAutoTimer = null
    if (!this.store.settings.ytdlpAutoCheck) return
    // Let startup finish before the first network check.
    this.ytdlpAutoDelay = setTimeout(() => {
      void this.autoCheckYtdlp()
      this.ytdlpAutoTimer = setInterval(() => void this.autoCheckYtdlp(), 6 * 60 * 60_000)
    }, 30_000)
  }

  private async autoCheckYtdlp(): Promise<void> {
    if (this.shuttingDown || !this.store.settings.ytdlpAutoCheck) return
    try {
      const info = await this.checkYtdlpUpdate()
      if (!info.hasUpdate || !info.latest || info.latest === this.ytdlpNotified) return
      this.ytdlpNotified = info.latest
      const copy = NOTIFICATION_COPY[this.store.settings.language] || NOTIFICATION_COPY.en
      const body = fillCopy(copy.ytdlpBody, { version: info.latest })
      this.emit({ type: 'toast', level: 'info', message: body })
      if (!this.store.settings.focusMode && this.store.settings.notifyOnComplete && Notification.isSupported()) {
        try {
          const notification = new Notification({ title: copy.ytdlpTitle, body, silent: false })
          notification.on('click', () => this.emit({ type: 'navigate', view: 'all' }))
          notification.show()
        } catch {
          /* notifications are best effort */
        }
      }
    } catch (error) {
      console.warn('[ytdlp-auto] check failed:', (error as Error).message)
    }
  }

  updatePodcastSubscriptions(subscriptions: PodcastSubscription[]): void {
    const existing = new Map((this.store.settings.podcastSubscriptions || []).map((item) => [item.id, item]))
    const normalized = subscriptions.flatMap((sub): PodcastSubscription[] => {
      const feedUrl = sub.feedUrl.trim()
      if (!/^https?:\/\//i.test(feedUrl)) return []
      const previous = existing.get(sub.id)
      const sameFeed = previous?.feedUrl === feedUrl
      return [{
        id: sub.id,
        feedUrl,
        showTitle: sub.showTitle.trim() || feedUrl,
        publisher: sub.publisher?.trim() || undefined,
        imageUrl: sub.imageUrl || undefined,
        enabled: sub.enabled !== false,
        intervalMinutes: Math.max(15, Math.min(1440, Math.round(sub.intervalMinutes || 60))),
        knownIds: sameFeed ? (previous?.knownIds || []).slice(-500) : [],
        primed: sameFeed ? previous?.primed : false
      }]
    })
    this.store.patchSettings({ podcastSubscriptions: normalized })
    this.emit({ type: 'settings', settings: this.store.settings })
    this.armPodcastSubscriptions()
  }

  private armPodcastSubscriptions(): void {
    for (const timer of this.podcastTimers.values()) clearInterval(timer)
    this.podcastTimers.clear()
    for (const sub of this.store.settings.podcastSubscriptions || []) {
      if (!sub.enabled) continue
      const timer = setInterval(() => void this.checkPodcastSubscription(sub.id), sub.intervalMinutes * 60_000)
      this.podcastTimers.set(sub.id, timer)
      void this.checkPodcastSubscription(sub.id)
    }
  }

  private async checkPodcastSubscription(id: string): Promise<void> {
    if (this.podcastRunning.has(id) || this.shuttingDown) return
    this.podcastRunning.add(id)
    try {
      const sub = (this.store.settings.podcastSubscriptions || []).find((item) => item.id === id && item.enabled)
      if (!sub) return
      const feed = await getFeedEpisodes(sub.feedUrl, id, sub.imageUrl || '')
      const known = new Set(sub.knownIds)
      const fresh = feed.episodes.filter((episode) => !known.has(episode.id))
      const current = this.store.settings.podcastSubscriptions.find((item) => item.id === id)
      if (!current) return
      const seen = [...new Set([...feed.episodes.map((episode) => episode.id), ...current.knownIds])].slice(0, 500)
      this.store.patchSettings({
        podcastSubscriptions: this.store.settings.podcastSubscriptions.map((item) => item.id === id ? { ...item, knownIds: seen, primed: true } : item)
      })
      this.emit({ type: 'settings', settings: this.store.settings })
      // The first check only records the current episodes, so subscribing stays quiet.
      if (!sub.primed || !fresh.length) return
      // New episodes are announced, never downloaded automatically: the user may
      // prefer streaming in the player instead of saving the file.
      const copy = NOTIFICATION_COPY[this.store.settings.language] || NOTIFICATION_COPY.en
      const message = fresh.length === 1
        ? fillCopy(copy.podcastNewOne, { show: sub.showTitle, title: fresh[0].title })
        : fillCopy(copy.podcastNewMany, { show: sub.showTitle, count: fresh.length })
      this.emit({ type: 'toast', level: 'info', message })
      if (!this.store.settings.focusMode && this.store.settings.notifyOnComplete && Notification.isSupported()) {
        try {
          const notification = new Notification({ title: copy.podcasts, body: message, silent: false })
          notification.on('click', () => this.emit({ type: 'navigate', view: 'podcast' }))
          notification.show()
        } catch {
          /* notifications are best effort */
        }
      }
    } catch (error) {
      console.warn('[podcast-sub] check failed:', (error as Error).message)
    } finally {
      this.podcastRunning.delete(id)
    }
  }

  private armNyaaWatchlist(): void {
    for (const timer of this.nyaaWatchTimers.values()) clearInterval(timer)
    this.nyaaWatchTimers.clear()
    for (const watch of this.store.settings.nyaaWatchlist || []) {
      if (!watch.enabled) continue
      const timer = setInterval(() => void this.checkNyaaWatch(watch.id), Math.max(5, watch.intervalMinutes || 15) * 60_000)
      this.nyaaWatchTimers.set(watch.id, timer)
      void this.checkNyaaWatch(watch.id)
    }
  }

  private async checkNyaaWatch(id: string): Promise<void> {
    if (this.nyaaWatchRunning.has(id) || this.shuttingDown) return
    this.nyaaWatchRunning.add(id)
    try {
      const watch = this.store.settings.nyaaWatchlist.find((item) => item.id === id && item.enabled)
      if (!watch) return
      const result = await getNyaaFeed(watch.query)
      const known = new Set(watch.knownIds || [])
      const fresh = watch.knownIds?.length ? result.items.filter((item) => !known.has(item.id)) : []
      const updated = this.store.settings.nyaaWatchlist.map((item) => item.id === id ? { ...item, knownIds: [...new Set([...result.items.map((entry) => entry.id), ...item.knownIds])].slice(0, 500) } : item)
      this.store.patchSettings({ nyaaWatchlist: updated })
      this.emit({ type: 'settings', settings: this.store.settings })
      if (fresh.length) {
        if (watch.autoDownload) {
          for (const item of fresh.slice(0, 5)) {
            try {
              const exists = [...this.tasks.values()].some((task) => task.url === item.torrentUrl || task.name === item.title)
              if (!exists) await this.addTorrent({ uri: item.torrentUrl, name: item.title })
            } catch (error) {
              console.warn('[nyaa-watch] auto-download failed:', (error as Error).message)
            }
          }
        }
        const copy = NOTIFICATION_COPY[this.store.settings.language] || NOTIFICATION_COPY.en
        this.emit({ type: 'toast', level: 'info', message: fillCopy(copy.nyaaWatchFound, { query: watch.query, count: fresh.length }) })
        if (!this.store.settings.focusMode && this.store.settings.notifyOnComplete && Notification.isSupported()) {
          try {
            const notification = new Notification({
              title: 'Pulse · Nyaa',
              body: fillCopy(copy.nyaaNew, { query: watch.query, count: fresh.length }),
              silent: false
            })
            notification.on('click', () => this.emit({ type: 'navigate', view: 'nyaa' }))
            notification.show()
          } catch {
            /* notifications are best effort */
          }
        }
      }
    } catch (error) {
      console.warn('[nyaa-watch] check failed:', (error as Error).message)
    } finally {
      this.nyaaWatchRunning.delete(id)
    }
  }

  private armTorrentRss(): void {
    for (const timer of this.torrentRssTimers.values()) clearInterval(timer)
    this.torrentRssTimers.clear()
    for (const feed of this.store.settings.torrentRssFeeds || []) {
      if (!feed.enabled || !feed.url) continue
      const timer = setInterval(() => void this.checkTorrentRss(feed.id), Math.max(5, feed.intervalMinutes || 15) * 60_000)
      this.torrentRssTimers.set(feed.id, timer)
      void this.checkTorrentRss(feed.id)
    }
  }

  private async checkTorrentRss(feedId: string): Promise<void> {
    if (this.torrentRssRunning.has(feedId) || this.shuttingDown) return
    this.torrentRssRunning.add(feedId)
    try {
      const feed = this.store.settings.torrentRssFeeds.find((item) => item.id === feedId && item.enabled)
      if (!feed) return
      const response = await proxiedFetch(feed.url, { signal: AbortSignal.timeout(20_000) })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(`RSS HTTP ${response.status}`)
      }
      const xml = await response.text()
      const entries = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((match) => {
        const block = match[1]
        const pick = (tag: string): string => {
          const raw = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))?.[1] || ''
          return decodeXmlEntities(raw)
        }
        const enclosureTag = block.match(/<enclosure\b[^>]*>/i)?.[0] || ''
        const enclosureUrl = decodeXmlEntities(
          /<enclosure\b[^>]*\burl\s*=\s*["']([^"']+)["']/i.exec(enclosureTag)?.[1] || ''
        )
        const enclosureType = /<enclosure\b[^>]*\btype\s*=\s*["']([^"']+)["']/i.exec(enclosureTag)?.[1] || ''
        const plainLink = pick('link')
        const torrentEnclosure =
          /^(https?:\/\/|magnet:)/i.test(enclosureUrl) &&
          (/\.torrent(?:$|[?#])/i.test(enclosureUrl) ||
            /bittorrent/i.test(enclosureType) ||
            /^magnet:/i.test(enclosureUrl) ||
            !/^(https?:\/\/|magnet:)/i.test(plainLink))
        const link = torrentEnclosure
          ? enclosureUrl
          : /^(https?:\/\/|magnet:)/i.test(plainLink)
            ? plainLink
            : enclosureUrl
        const guid = pick('guid') || link
        return { id: guid, title: pick('title'), link }
      }).filter((item) => item.id && item.link && /^(https?:\/\/|magnet:)/i.test(item.link))
      const known = new Set(feed.knownItems || [])
      const fresh = feed.knownItems?.length ? entries.filter((entry) => !known.has(entry.id)) : []
      const updated = this.store.settings.torrentRssFeeds.map((item) => item.id === feedId ? { ...item, knownItems: [...new Set([...entries.map((entry) => entry.id), ...item.knownItems])].slice(0, 500) } : item)
      this.store.patchSettings({ torrentRssFeeds: updated })
      this.emit({ type: 'settings', settings: this.store.settings })
      const auto = feed.autoDownload !== false
      if (auto) {
        for (const entry of fresh.slice(0, 10)) {
          try {
            const exists = [...this.tasks.values()].some((task) => task.kind === 'torrent' && (task.url === entry.link || task.name === entry.title))
            if (!exists) await this.addTorrent({ uri: entry.link, name: entry.title || undefined })
          } catch (error) {
            console.warn('[torrent-rss] auto-download failed:', (error as Error).message)
          }
        }
      }
      if (fresh.length) {
        const copy = NOTIFICATION_COPY[this.store.settings.language] || NOTIFICATION_COPY.en
        let host = feed.url
        try { host = new URL(feed.url).hostname } catch { /* keep the raw URL */ }
        this.emit({ type: 'toast', level: 'info', message: fillCopy(copy.torrentRssNew, { count: fresh.length, feed: host }) })
        if (!this.store.settings.focusMode && this.store.settings.notifyOnComplete && Notification.isSupported()) {
          try {
            const notification = new Notification({
              title: 'Pulse · RSS',
              body: fillCopy(copy.torrentRssNew, { count: fresh.length, feed: host }),
              silent: false
            })
            notification.on('click', () => this.emit({ type: 'navigate', view: 'torrents' }))
            notification.show()
          } catch {
            /* notifications are best effort */
          }
        }
      }
    } catch (error) {
      console.warn('[torrent-rss] feed check failed:', (error as Error).message)
    } finally {
      this.torrentRssRunning.delete(feedId)
    }
  }

  setSpeedLimit(bytes: number): void {
    this.updateSettings({ globalSpeedLimit: Math.max(0, bytes) })
  }

  /** Expose shared lane quota ledger to IPC handlers such as Test lanes. */
  laneQuotaLedger(): LaneQuotaLedger {
    return this.laneQuota
  }

  /** Reset persistent usage counters for one lane and wake any active download waiting on it. */
  resetLaneUsage(laneId: string, period: LaneQuotaPeriod = 'monthly'): Settings {
    const laneCfg = (this.store.settings.networkLanes || []).find((l) => l.id === laneId)
    this.laneQuota.reset(laneId, period, Date.now(), laneCfg?.quotaResetDay ?? 1)
    const laneUsage = this.laneQuota.snapshot()
    this.laneQuota.clearDirty()
    const settings = this.store.patchSettings({ laneUsage })
    this.emit({ type: 'settings', settings })
    void this.reconcileActiveNetworks(false)
    return settings
  }

  private recordTaskUsage(
    task: DownloadTask,
    now: number,
    updateMonthlyNow = true
  ): { delta: number; isFtpUpload: boolean } {
    const last = this.lastDownloaded.get(task.id) ?? task.downloaded
    // If downloaded dropped (e.g. RANGE_CHANGED restart), clear stale per-lane counters immediately.
    if (task.downloaded < last) {
      this.lastTaskLaneBytes.delete(task.id)
    }
    const delta = Math.max(0, task.downloaded - last)
    const isFtpUpload = task.kind === 'ftp' && task.ftp?.direction === 'upload'
    if (updateMonthlyNow && delta > 0 && !isFtpUpload) {
      const settings = this.store.settings
      this.store.patchSettings({ monthlyDownloadUsed: settings.monthlyDownloadUsed + delta })
    }
    const lastUp = this.lastUploaded.get(task.id) ?? task.torrent?.uploaded ?? 0
    const upDelta =
      task.kind === 'torrent' ? Math.max(0, (task.torrent?.uploaded || 0) - lastUp) : 0
    const usageDown = isFtpUpload ? 0 : delta
    const usageUp = isFtpUpload ? delta : upDelta
    if (usageDown > 0 || usageUp > 0) {
      const category =
        task.category && task.category !== 'other'
          ? task.category
          : categoryFor(task.fileName || task.name || '')
      let laneDeltas: Record<string, { down: number; offPeak?: number }> | undefined
      let laneLabels: Record<string, string> | undefined
      let offPeakTotal = 0
      if (usageDown > 0 && task.lanes && task.lanes.length > 0) {
        const prevMap = this.lastTaskLaneBytes.get(task.id) ?? new Map<string, number>()
        const nextMap = new Map<string, number>()
        const cfgById = new Map((this.store.settings.networkLanes || []).map((l) => [l.id, l]))
        const rawDeltas: Array<{ laneId: string; down: number; offPeak: number; label: string }> = []
        let sumRaw = 0
        for (const entry of task.lanes) {
          const prevBytes = prevMap.get(entry.laneId) ?? 0
          // If the engine restarted (e.g. RANGE_CHANGED), bytesDownloaded resets below prevBytes.
          const laneDelta =
            entry.bytesDownloaded < prevBytes
              ? Math.max(0, entry.bytesDownloaded)
              : Math.max(0, entry.bytesDownloaded - prevBytes)
          nextMap.set(entry.laneId, entry.bytesDownloaded)
          if (laneDelta <= 0) continue
          // Resolve fallback 'default' lane through its quotaTargetId for off-peak & label lookup.
          const cfgLane = cfgById.get(entry.quotaTargetId || entry.laneId)
          const freeBytes = cfgLane && isLaneOffPeak(cfgLane, now) ? laneDelta : 0
          rawDeltas.push({
            laneId: entry.laneId,
            down: laneDelta,
            offPeak: freeBytes,
            label: cfgLane?.label || entry.label || entry.laneId
          })
          sumRaw += laneDelta
        }
        this.lastTaskLaneBytes.set(task.id, nextMap)
        if (rawDeltas.length > 0) {
          const scale = sumRaw > usageDown ? usageDown / sumRaw : 1
          let remainingDown = usageDown
          laneDeltas = {}
          laneLabels = {}
          for (const item of rawDeltas) {
            const d = Math.min(remainingDown, Math.floor(item.down * scale))
            if (d <= 0) continue
            remainingDown -= d
            const free = item.offPeak > 0 ? Math.min(d, Math.floor(item.offPeak * scale)) : 0
            offPeakTotal += free
            laneDeltas[item.laneId] = free > 0 ? { down: d, offPeak: free } : { down: d }
            laneLabels[item.laneId] = item.label
          }
          if (Object.keys(laneDeltas).length === 0) {
            laneDeltas = undefined
            laneLabels = undefined
          }
        }
      }
      this.usage.record({
        id: task.id,
        name: task.name || task.fileName || 'download',
        kind: task.kind,
        host: usageHostOf(task),
        category: category || 'other',
        down: usageDown,
        up: usageUp,
        ...(offPeakTotal > 0 ? { offPeak: Math.min(usageDown, offPeakTotal) } : {}),
        ...(laneDeltas ? { lanes: laneDeltas, laneLabels } : {}),
        at: now
      })
    }
    this.lastDownloaded.set(task.id, task.downloaded)
    if (task.kind === 'torrent') this.lastUploaded.set(task.id, task.torrent?.uploaded || 0)
    return { delta, isFtpUpload }
  }

  private tick(): void {
    const now = Date.now()
    const quotaMonthChanged = this.normalizeQuota()
    if (quotaMonthChanged) {
      this.emit({ type: 'settings', settings: this.store.settings })
      this.releaseQuotaHolds()
    }
    // Detect live transitions into/out of per-lane off-peak night windows (e.g. 02:00 / 07:00)
    // with zero extra timers so exhausted phone lanes wake up at night and stop at morning.
    if (this.store.settings.multiNetwork) {
      const cfgLanes = this.store.settings.networkLanes || []
      const offPeakSig = cfgLanes
        .filter((l) => l.quotaOffPeakEnabled)
        .map((l) => `${l.id}:${isLaneOffPeak(l, now) ? 1 : 0}`)
        .sort()
        .join('|')
      if (this.lastOffPeakSig && offPeakSig !== this.lastOffPeakSig) {
        void this.reconcileActiveNetworks(false)
      }
      this.lastOffPeakSig = offPeakSig
    }
    let releasedScheduled = false
    for (const task of this.tasks.values()) {
      if (task.status === 'scheduled' && (task.scheduledAt || 0) <= now) {
        delete task.scheduledAt
        this.patch(task, { status: 'queued' })
        releasedScheduled = true
      }
    }
    if (releasedScheduled || quotaMonthChanged) this.schedule()
    if (this.enforceQueueSchedules()) {
      this.schedule()
      this.armQueueTimer()
    } else if (now - this.queueArmedAt > 60_000) {
      // Re-arm periodically so DST and manual clock changes do not drift.
      this.armQueueTimer()
    }
    let monthlyDelta = 0
    for (const task of this.tasks.values()) {
      const isActive = task.status === 'downloading'
      const { delta, isFtpUpload } = this.recordTaskUsage(task, now, false)
      // Batch monthly quota writes to at most once per tick (preserving v1.0.83 perf).
      if (delta > 0 && !isFtpUpload) {
        monthlyDelta += delta
      }
      if (isActive) {
        // Exponential smoothing keeps the readout from jumping around.
        task.speed = task.speed ? Math.round(task.speed * 0.55 + delta * 0.45) : delta
        if (task.size > 0) {
          task.eta =
            task.speed > 8
              ? Math.max(0, Math.round((task.size - task.downloaded) / task.speed))
              : 0
        } else {
          task.eta = 0
        }
        this.emit({ type: 'task:update', task })
      } else if (task.speed !== 0 || task.eta !== 0) {
        task.speed = 0
        task.eta = 0
        this.emit({ type: 'task:update', task })
      }
    }
    for (const id of [...this.lastTaskLaneBytes.keys()]) {
      if (!this.tasks.has(id)) this.lastTaskLaneBytes.delete(id)
    }
    if (monthlyDelta > 0) {
      const settings = this.store.settings
      this.store.patchSettings({ monthlyDownloadUsed: settings.monthlyDownloadUsed + monthlyDelta })
    }
    if (this.laneQuota.isDirty()) {
      const laneUsage = this.laneQuota.snapshot()
      this.laneQuota.clearDirty()
      const settings = this.store.patchSettings({ laneUsage })
      this.emit({ type: 'settings', settings })
    }
    this.emitStats(false, now)
    this.enforceQuota()
  }

  stats(): GlobalStats {
    const tasks = [...this.tasks.values()]
    const down = tasks.reduce(
      (acc, t) =>
        acc +
        (t.status === 'downloading' && !(t.kind === 'ftp' && t.ftp?.direction === 'upload')
          ? t.speed
          : 0),
      0
    )
    const up = tasks.reduce(
      (acc, t) =>
        acc +
        (t.kind === 'torrent'
          ? t.torrent?.uploadSpeed || 0
          : t.kind === 'ftp' && t.ftp?.direction === 'upload' && t.status === 'downloading'
            ? t.speed
            : 0),
      0
    )
    return {
      downSpeed: down,
      upSpeed: up,
      activeCount: tasks.filter((t) => ACTIVE.includes(t.status)).length,
      queuedCount: tasks.filter(
        (t) => t.status === 'queued' || (t.status === 'paused' && t.queuedForLater)
      ).length,
      completedCount: tasks.filter((t) => t.status === 'completed').length,
      totalDownloaded: tasks.reduce(
        (acc, t) => acc + (t.kind === 'ftp' && t.ftp?.direction === 'upload' ? 0 : t.downloaded),
        0
      ),
      history: this.history,
      torrentEngine: this.torrent.status(),
      ytdlp: this.toolStatus.ytdlp,
      ffmpeg: this.toolStatus.ffmpeg
    }
  }

  private emitStats(force = false, now = Date.now()): void {
    if (!force && now - this.lastStatsEmit < 900) return
    this.lastStatsEmit = now
    const stats = this.stats()
    this.keepAwake(stats.activeCount)
    this.history.push({ t: now, down: stats.downSpeed, up: stats.upSpeed })
    if (this.history.length > 90) this.history.shift()
    this.emit({ type: 'stats', stats })
  }

  /**
   * Serialized hot-plug & settings reconciliation: refreshes dispatchers, re-evaluates
   * VPN fail-closed routing policy, and updates running HTTP downloads live without pause.
   */
  private async reconcileActiveNetworks(forceVpnCheck: boolean): Promise<void> {
    if (this.shuttingDown) return
    if (this.reconcileRunning) {
      this.reconcileQueued = true
      return
    }
    this.reconcileRunning = true
    let run: Promise<void> | null = null
    run = (async (): Promise<void> => {
      try {
        do {
          this.reconcileQueued = false
          if (this.shuttingDown) return
          const adapters = await refreshNetworkDispatchers().catch(() => [])
          if (this.shuttingDown) return
          const tunnelIfIndexes = new Set<number>()
          for (const a of adapters) {
            if (a.virtualTunnel && a.interfaceIndex && a.interfaceIndex > 0) {
              tunnelIfIndexes.add(a.interfaceIndex)
            }
          }
          const settings = this.store.settings
          const { lanes, vpnStatus } = await resolveEffectiveLanes(settings, { forceVpnCheck })
          if (this.shuttingDown) return
          let defaultQuotaLane: import('@shared/types').NetworkLane | undefined
          if (lanes.length === 0 && vpnStatus.blocksDirectBypass) {
            const quotaId = await resolveDefaultQuotaLaneId(settings.networkLanes || [])
            if (this.shuttingDown) return
            if (quotaId) {
              const matched = (settings.networkLanes || []).find((l) => l.id === quotaId)
              defaultQuotaLane = {
                id: 'default',
                kind: settings.proxy ? 'proxy' : 'direct',
                transport: settings.proxy ? 'unknown' : 'physical',
                label: settings.proxy ? 'Proxy' : 'Default',
                enabled: true,
                metered: matched?.metered ?? false,
                maxSpeedBps: 0,
                maxBytesPerTask: 0,
                quotaTargetId: quotaId,
                quotaLimitBytes: matched?.quotaLimitBytes,
                quotaPeriod: matched?.quotaPeriod,
                quotaResetDay: matched?.quotaResetDay,
                quotaOffPeakEnabled: matched?.quotaOffPeakEnabled,
                quotaOffPeakStart: matched?.quotaOffPeakStart,
                quotaOffPeakEnd: matched?.quotaOffPeakEnd
              }
            }
          }
          if (!this.shuttingDown) {
            // Under 'respect-vpn' + 'split-tunnel', evaluate each active HTTP download's destination
            // route BEFORE pushing direct adapters so VPN-routed URLs never see a brief bypass window.
            if (
              settings.multiNetwork &&
              settings.vpnMultiNetworkPolicy === 'respect-vpn' &&
              vpnStatus.state === 'split-tunnel' &&
              vpnStatus.tunnelInterfaces.length > 0
            ) {
              const proxyOnly = lanes.filter((l) => l.kind === 'proxy')
              const activeHttp = [...this.tasks.values()].filter(
                (t) => (t.kind === 'http' || t.kind === 'podcast') && ACTIVE.includes(t.status)
              )
              for (const task of activeHttp) {
                const targetUrls = [...new Set([task.url, ...this.http.getActiveResolvedUrls(task.id)])]
                let viaTunnel = false
                for (const u of targetUrls) {
                  const blocked = await isDestinationViaTunnel(
                    u,
                    vpnStatus.tunnelInterfaces,
                    tunnelIfIndexes
                  ).catch(() => true)
                  if (blocked) {
                    viaTunnel = true
                    break
                  }
                }
                if (!this.shuttingDown) {
                  this.http.reconcileTask(task.id, viaTunnel ? proxyOnly : lanes, {
                    multiNetworkEnabled: true,
                    vpnBlockedBypass: viaTunnel,
                    defaultQuotaLane
                  })
                }
              }
            } else {
              this.http.reconcileAllActive(lanes, {
                multiNetworkEnabled: settings.multiNetwork,
                vpnBlockedBypass: vpnStatus.blocksDirectBypass,
                defaultQuotaLane
              })
            }
          }
        } while (this.reconcileQueued && !this.shuttingDown)
      } catch {
        /* best effort */
      } finally {
        this.reconcileRunning = false
        if (this.reconcilePromise === run) this.reconcilePromise = null
      }
    })()
    this.reconcilePromise = run
    return run
  }

  /** Called after OS sleep/wake: destroy stale keep-alive sockets and wake stalled HTTP lanes. */
  onSystemResume(): void {
    this.lastNetSignature = ''
    void resetAllLanePools()
      .then(() => this.reconcileActiveNetworks(true))
      .catch(() => undefined)
    this.http.wakeAllActive()
  }

  private keepAwake(activeCount: number): void {
    try {
      if (activeCount > 0 && this.awakeBlocker === null) {
        this.awakeBlocker = powerSaveBlocker.start('prevent-app-suspension')
      } else if (activeCount === 0 && this.awakeBlocker !== null) {
        powerSaveBlocker.stop(this.awakeBlocker)
        this.awakeBlocker = null
      }
    } catch {
      /* ignore headless / unsupported */
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    this.keepAwake(0)
    if (this.shutdownTimer) clearTimeout(this.shutdownTimer)
    this.shutdownTimer = null
    this.queueHold.clear()
    this.quotaHeld.clear()
    this.verifying.clear()
    if (this.queueTimer) clearTimeout(this.queueTimer)
    this.queueTimer = null
    if (this.ticker) clearInterval(this.ticker)
    this.ticker = null
    for (const timer of this.torrentRssTimers.values()) clearInterval(timer)
    this.torrentRssTimers.clear()
    for (const timer of this.nyaaWatchTimers.values()) clearInterval(timer)
    this.nyaaWatchTimers.clear()
    for (const timer of this.podcastTimers.values()) clearInterval(timer)
    this.podcastTimers.clear()
    for (const id of [...this.retryTimers.keys()]) this.clearAutoRetry(id)
    if (this.ytdlpAutoDelay) clearTimeout(this.ytdlpAutoDelay)
    if (this.ytdlpAutoTimer) clearInterval(this.ytdlpAutoTimer)
    if (this.networkWatcher) clearInterval(this.networkWatcher)
    this.networkWatcher = null
    this.ytdlpAutoDelay = null
    this.ytdlpAutoTimer = null
    // Remember transfers that were running so autoResume can continue them
    // after the next launch instead of leaving them paused.
    for (const task of this.tasks.values()) {
      if (ACTIVE.includes(task.status)) task.resumeOnStart = true
    }
    for (const controller of this.controllers.values()) controller.abort()
    // Wait for every running engine promise (and its finally settlement, fsync, meta write,
    // handle close, and usage recording) to settle BEFORE tearing down pools or disposing stores.
    if (this.runningTasks.size > 0) {
      await Promise.allSettled([...this.runningTasks.values()])
    }
    for (const task of this.tasks.values()) {
      if (ACTIVE.includes(task.status)) task.status = 'paused'
      task.speed = 0
      task.eta = 0
      task.connections = 0
    }
    this.persistSoon()
    if (this.reconcilePromise) {
      await this.reconcilePromise.catch(() => undefined)
    }
    await this.torrent.destroy()
    await disposeProxy()
    // Re-snapshot lane quota AFTER all task finalizers have completed and pools are torn down.
    if (this.laneQuota.isDirty()) {
      this.store.patchSettings({ laneUsage: this.laneQuota.snapshot() })
      this.laneQuota.clearDirty()
    }
    await this.store.dispose()
    await this.usage.dispose()
  }

  async readClipboardUrl(): Promise<string> {
    const text = (await clipboard.readText()).trim()
    if (/^(https?:\/\/|magnet:)/i.test(text) && text.length < 4096) return text
    return ''
  }

  async listLocalDir(dir: string): Promise<LocalDirResult> {
    const target = (dir || '').trim()
    if (!target) throw new Error('Enter a local folder path')
    const path = resolve(target)
    const stat = await fs.stat(path).catch(() => null)
    if (!stat || !stat.isDirectory()) throw new Error('This local folder does not exist')
    const dirents = await fs.readdir(path, { withFileTypes: true })
    const entries: LocalDirEntry[] = []
    for (const item of dirents) {
      const full = join(path, item.name)
      const info = await fs.stat(full).catch(() => null)
      if (!info) continue
      const directory = info.isDirectory()
      if (!directory && !info.isFile()) continue
      entries.push({
        name: item.name,
        path: full,
        type: directory ? 'directory' : 'file',
        size: directory ? 0 : info.size,
        modifiedAt: info.mtimeMs
      })
    }
    entries.sort((a, b) => {
      const rank = (entry: LocalDirEntry): number => (entry.type === 'directory' ? 0 : 1)
      return rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true })
    })
    const parentPath = dirname(path)
    return { path, parent: parentPath === path ? null : parentPath, entries }
  }

  revealDir(dir: string): void {
    if (existsSync(dir)) void shell.openPath(dir)
  }
  async installYtdlp(): Promise<{ ok: boolean; message: string }> {
    const result = await this.youtube.install()
    if (result.ok) await this.refreshTools()
    return result
  }

  async checkYtdlpUpdate(): Promise<YtdlpUpdateInfo> {
    const bin = await this.youtube.resolveBin()
    const current = bin?.version || this.toolStatus.ytdlp.version || ''
    const latest = await this.youtube.latestVersion()
    return {
      current: current || undefined,
      latest: latest || undefined,
      hasUpdate: !!latest && !!current && compareVersions(latest, current) > 0
    }
  }

  async rescanTools(): Promise<void> {
    await this.refreshTools()
  }

  taskTitle(task: DownloadTask): string {
    return task.youtube?.title || task.name || basename(task.fileName || 'download')
  }
}
