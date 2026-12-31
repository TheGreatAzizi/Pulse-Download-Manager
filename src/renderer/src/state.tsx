import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import type {
  AppSnapshot,
  BrowserStatus,
  DownloadTask,
  GlobalStats,
  MainEvent,
  NetworkAdapter,
  Settings,
  ShareState,
  UpdateInfo
} from '@shared/types'
import { DEFAULT_QUEUE_ID, makeDefaultQueue } from '@shared/queues'
import type { Lang } from './i18n'
import { getDict, loadDict, type Dict } from './i18n'
import { cleanIpcError } from './lib/format'
import { applyTheme } from './theme'

export type ViewId =
  | 'all'
  | 'active'
  | 'completed'
  | 'paused'
  | 'error'
  | 'youtube'
  | 'torrents'
  | 'direct'
  | 'lms'
  | 'ftp'
  | 'github'
  | 'manga'
  | 'podcast'
  | 'nyaa'
  | 'share'
  | 'video'
  | 'audio'
  | 'image'
  | 'archive'
  | 'document'
  | 'app'
  | 'other'
  | 'usage'
  | 'os'

export type SortId = 'newest' | 'oldest' | 'size' | 'name' | 'progress' | 'priority'

export type UpdatePhase = 'idle' | 'checking' | 'downloading' | 'ready' | 'error'

export type SettingsTab =
  | 'general'
  | 'speed'
  | 'proxy'
  | 'appearance'
  | 'tools'
  | 'mcp'
  | 'accounts'
  | 'about'

export type ToastLevel = 'info' | 'success' | 'error'

export interface ToastItem {
  id: string
  level: ToastLevel
  message: string
  actionLabel?: string
  action?: () => void
  ttl: number
}

export interface AddInitial {
  tab?: 'link' | 'video' | 'vod' | 'torrent' | 'batch'
  url?: string
  batchUrls?: string[]
}

interface AppContextValue {
  ready: boolean
  loadError: string | null
  tasks: DownloadTask[]
  settings: Settings
  stats: GlobalStats | null
  browser: BrowserStatus | null
  shareState: ShareState | null
  adapters: NetworkAdapter[]
  refreshAdapters: () => Promise<void>
  system: AppSnapshot['system'] | null
  lang: Lang
  t: Dict
  dir: 'rtl' | 'ltr'
  view: ViewId
  setView: (v: ViewId) => void
  query: string
  setQuery: (q: string) => void
  sort: SortId
  setSort: (s: SortId) => void
  selectedId: string | null
  setSelectedId: (id: string | null) => void
  selected: DownloadTask | null
  addOpen: boolean
  addInitial: AddInitial | null
  openAdd: (initial?: AddInitial) => void
  closeAdd: () => void
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
  settingsTab: SettingsTab
  openSettings: (tab?: SettingsTab) => void
  /** Queue used to filter the download list; null shows every queue. */
  queueFilter: string | null
  setQueueFilter: (id: string | null) => void
  queuesOpen: boolean
  setQueuesOpen: (open: boolean) => void
  toasts: ToastItem[]
  pushToast: (level: ToastLevel, message: string, opts?: { actionLabel?: string; action?: () => void; ttl?: number }) => void
  dismissToast: (id: string) => void
  maximized: boolean
  refreshTools: () => void
  patchSettings: (patch: Partial<Settings>) => Promise<boolean>
  /** Unix ms when Pulse will shut down the computer, or null. */
  shutdownAt: number | null
  cancelShutdown: () => void
  updateInfo: UpdateInfo | null
  updatePhase: UpdatePhase
  updateProgress: { received: number; total: number } | null
  updateError: string | null
  updatePath: string | null
  updateOpen: boolean
  setUpdateOpen: (open: boolean) => void
  checkUpdates: (opts?: { silent?: boolean }) => Promise<void>
  downloadUpdate: () => Promise<void>
  installUpdate: () => Promise<void>
  revealUpdate: () => Promise<void>
  newLinkId: string | null
  openNewLink: (id: string) => void
  closeNewLink: () => void
  pendingSyncTaskId: string | null
  setPendingSyncTaskId: (id: string | null) => void
}

const fallbackSettings: Settings = {
  downloadDir: '',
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
  torrentPort: 51413,
  seedAfterComplete: false,
  torrentUploadLimit: 0,
  torrentSeedRatio: 0,
  torrentRssFeeds: [],
  nyaaWatchlist: [],
  podcastSubscriptions: [],
  proxy: '',
  userAgent: '',
  autoResume: true,
  autoRetry: true,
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
  mcpPort: 47831,
  mcpToken: '',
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
  autoOrganize: false,
  postDownloadDir: '',
  organizeRules: [],
  monthlyDownloadLimit: 0,
  monthlyDownloadUsed: 0,
  monthlyDownloadMonth: '',
  supportPromptSeen: true
}

const AppCtx = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [ready, setReady] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tasks, setTasks] = useState<DownloadTask[]>([])
  const [settings, setSettings] = useState<Settings>(fallbackSettings)
  const [stats, setStats] = useState<GlobalStats | null>(null)
  const [browser, setBrowser] = useState<BrowserStatus | null>(null)
  const [shareState, setShareState] = useState<ShareState | null>(null)
  const [adapters, setAdapters] = useState<NetworkAdapter[]>([])
  const [system, setSystem] = useState<AppSnapshot['system'] | null>(null)
  const [view, setView] = useState<ViewId>('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortId>('newest')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addInitial, setAddInitial] = useState<AddInitial | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general')
  const [queueFilter, setQueueFilter] = useState<string | null>(null)
  const [queuesOpen, setQueuesOpen] = useState(false)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [shutdownAt, setShutdownAt] = useState<number | null>(null)
  const [maximized, setMaximized] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>('idle')
  const [updateProgress, setUpdateProgress] = useState<{ received: number; total: number } | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [updatePath, setUpdatePath] = useState<string | null>(null)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [newLinkId, setNewLinkId] = useState<string | null>(null)
  const [pendingSyncTaskId, setPendingSyncTaskId] = useState<string | null>(null)
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const langRef = useRef<Lang>(settings.language)
  langRef.current = settings.language
  const [, setDictRevision] = useState(0)

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((x) => x.id !== id))
    const timer = timers.current.get(id)
    if (timer) clearTimeout(timer)
    timers.current.delete(id)
  }, [])

  const pushToast = useCallback<AppContextValue['pushToast']>(
    (level, message, opts) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      const item: ToastItem = {
        id,
        level,
        message,
        actionLabel: opts?.actionLabel,
        action: opts?.action,
        ttl: opts?.ttl ?? 4600
      }
      setToasts((prev) => [...prev.slice(-4), item])
      const timer = setTimeout(() => dismissToast(id), item.ttl)
      timers.current.set(id, timer)
    },
    [dismissToast]
  )

  const openAdd = useCallback((initial?: AddInitial) => {
    setAddInitial(initial ?? null)
    setAddOpen(true)
  }, [])

  const closeAdd = useCallback(() => setAddOpen(false), [])

  const openSettings = useCallback((tab: SettingsTab = 'general') => {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }, [])

  const updateSettingsOpen = useCallback((open: boolean) => {
    if (open) setSettingsTab('general')
    setSettingsOpen(open)
  }, [])

  const patchSettings = useCallback(async (patch: Partial<Settings>): Promise<boolean> => {
    setSettings((prev) => ({ ...prev, ...patch }))
    try {
      await window.pulse.updateSettings(patch)
      return true
    } catch {
      pushToast('error', getDict(langRef.current).toast.settingsSaveFailed)
      return false
    }
  }, [pushToast])

  const cancelShutdown = useCallback((): void => {
    setShutdownAt(null)
    void window.pulse.cancelShutdown()
  }, [])

  useEffect(() => {
    let cancelled = false
    const pendingTasks = new Map<string, DownloadTask>()
    const pendingRemovals = new Set<string>()
    let rafId: number | null = null

    const flushTasks = (): void => {
      rafId = null
      if (cancelled || (pendingTasks.size === 0 && pendingRemovals.size === 0)) return
      const updates = new Map(pendingTasks)
      const removals = new Set(pendingRemovals)
      pendingTasks.clear()
      pendingRemovals.clear()
      setTasks((prev) => {
        let next = removals.size ? prev.filter((x) => !removals.has(x.id)) : prev
        if (updates.size === 0) return next
        const indexById = new Map<string, number>()
        for (let i = 0; i < next.length; i++) indexById.set(next[i].id, i)
        if (next === prev) next = prev.slice()
        const prepended: DownloadTask[] = []
        for (const [id, task] of updates) {
          const idx = indexById.get(id)
          if (idx === undefined) prepended.push(task)
          else next[idx] = task
        }
        return prepended.length ? [...prepended, ...next] : next
      })
    }

    const scheduleFlush = (): void => {
      if (rafId !== null) return
      rafId = window.requestAnimationFrame(flushTasks)
    }

    const upsert = (task: DownloadTask): void => {
      pendingRemovals.delete(task.id)
      pendingTasks.set(task.id, task)
      scheduleFlush()
    }

    const handleEvent = (event: MainEvent): void => {
      if (cancelled) return
      switch (event.type) {
        case 'task:update':
        case 'task:add':
          upsert(event.task)
          break
        case 'task:remove':
          pendingTasks.delete(event.id)
          pendingRemovals.add(event.id)
          scheduleFlush()
          setSelectedId((current) => (current === event.id ? null : current))
          break
        case 'stats':
          setStats(event.stats)
          break
        case 'settings':
          setSettings(event.settings)
          break
        case 'shutdown:countdown':
          setShutdownAt(event.at)
          break
        case 'shutdown:canceled':
          setShutdownAt(null)
          break
        case 'browser:status':
          setBrowser(event.status)
          break
        case 'share:state':
          setShareState(event.state)
          break
        case 'toast':
          pushToast(event.level, event.message)
          break
        case 'update:progress':
          setUpdateProgress({ received: event.received, total: event.total })
          break
        case 'clipboard:url': {
          const dictionary = getDict(langRef.current)
          pushToast('info', dictionary.toast.clipboard, {
            ttl: 9000,
            actionLabel: dictionary.toast.addThis,
            action: () => openAdd({ url: event.url, tab: /^magnet:/i.test(event.url) ? 'torrent' : undefined })
          })
          break
        }
        case 'clipboard:batch': {
          const dictionary = getDict(langRef.current)
          pushToast(
            'info',
            dictionary.toast.clipboardBatch.replace('{count}', String(event.urls.length)),
            {
              ttl: 9000,
              actionLabel: dictionary.toast.addBatch,
              action: () => openAdd({ tab: 'batch', batchUrls: event.urls })
            }
          )
          break
        }
        case 'open-add':
          openAdd({ url: event.url })
          break
        case 'navigate': {
          const views: ViewId[] = ['all', 'active', 'completed', 'paused', 'error', 'youtube', 'torrents', 'direct', 'lms', 'ftp', 'github', 'manga', 'podcast', 'nyaa', 'share', 'video', 'audio', 'image', 'archive', 'document', 'app', 'other', 'usage', 'os']
          if (views.includes(event.view as ViewId)) setView(event.view as ViewId)
          break
        }
        case 'window:state':
          setMaximized(event.maximized)
          break
        default:
          break
      }
    }

    const unsubscribe = window.pulse.subscribe(handleEvent)
    window.pulse
      .snapshot()
      .then(async (snap) => {
        await loadDict(snap.settings.language).catch(() => undefined)
        if (cancelled) return
        setTasks(snap.tasks)
        setSettings(snap.settings)
        setStats(snap.stats)
        setBrowser(snap.browser)
        setSystem(snap.system)
        setMaximized(Boolean(snap.system.maximized))
        setReady(true)
        void window.pulse.shareState().then(setShareState).catch(() => setShareState(null))
        void window.pulse.networkAdapters().then(setAdapters).catch(() => setAdapters([]))
      })
      .catch((err: Error) => {
        if (cancelled) return
        setLoadError(err.message)
        setReady(true)
      })
    return () => {
      cancelled = true
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      unsubscribe()
    }
  }, [openAdd, pushToast])

  const lang = settings.language
  useEffect(() => {
    let active = true
    void loadDict(lang).then(() => {
      if (active) setDictRevision((v) => v + 1)
    })
    return () => {
      active = false
    }
  }, [lang])
  const t = getDict(lang)
  const dir = lang === 'fa' ? 'rtl' : 'ltr'

  const checkUpdates = useCallback(
    async (opts?: { silent?: boolean }): Promise<void> => {
      setUpdatePhase('checking')
      setUpdateError(null)
      try {
        const info = await window.pulse.checkUpdate()
        setUpdateInfo(info)
        setUpdatePhase('idle')
        if (!info.hasUpdate) {
          if (!opts?.silent) pushToast('success', t.settings.about.upToDate)
          return
        }
        setUpdatePath(null)
        if (opts?.silent) {
          pushToast('info', t.toast.updateAvailable.replace('{version}', info.latest), {
            ttl: 12000,
            actionLabel: t.toast.viewUpdate,
            action: () => setUpdateOpen(true)
          })
        } else {
          setUpdateOpen(true)
        }
      } catch (err) {
        setUpdatePhase('error')
        const message = cleanIpcError(err, t.settings.about.updateFailed)
        setUpdateError(message)
        if (!opts?.silent) pushToast('error', message)
      }
    },
    [pushToast, t]
  )

  const downloadUpdate = useCallback(async (): Promise<void> => {
    if (!updateInfo) return
    setUpdatePhase('downloading')
    setUpdateError(null)
    setUpdateProgress({ received: 0, total: updateInfo.asset?.size ?? 0 })
    try {
      const result = await window.pulse.downloadUpdate(updateInfo)
      if (!result.ok) {
        setUpdatePhase('error')
        setUpdateError(result.error || t.settings.about.updateFailed)
        return
      }
      setUpdatePath(result.path || null)
      setUpdatePhase('ready')
    } catch (err) {
      setUpdatePhase('error')
      setUpdateError(cleanIpcError(err, t.settings.about.updateFailed))
    }
  }, [updateInfo, t])

  const installUpdate = useCallback(async (): Promise<void> => {
    try {
      await window.pulse.installUpdate()
    } catch (err) {
      setUpdatePhase('error')
      setUpdateError(cleanIpcError(err, t.settings.about.updateFailed))
    }
  }, [t])

  const revealUpdate = useCallback(async (): Promise<void> => {
    try {
      await window.pulse.revealUpdate()
    } catch (err) {
      pushToast('error', cleanIpcError(err, t.settings.about.updateFailed))
    }
  }, [pushToast, t])

  const openNewLink = useCallback((id: string): void => setNewLinkId(id), [])
  const closeNewLink = useCallback((): void => setNewLinkId(null), [])

  const startupChecked = useRef(false)
  useEffect(() => {
    if (!ready || startupChecked.current) return
    startupChecked.current = true
    void checkUpdates({ silent: true })
  }, [ready, checkUpdates])

  useEffect(() => {
    document.documentElement.lang = lang
    document.documentElement.dir = dir
    try {
      localStorage.setItem('pulse.lang', lang)
      localStorage.setItem('pulse.theme', settings.theme)
    } catch {
      // Storage can be unavailable in hardened environments; it only prevents startup flash.
    }
  }, [lang, dir, settings.theme])

  useEffect(() => {
    if (!queueFilter) return
    if (settings.queues.some((queue) => queue.id === queueFilter)) return
    setQueueFilter(null)
  }, [queueFilter, settings.queues])

  useEffect(() => applyTheme(settings.theme), [settings.theme])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const ctrl = e.ctrlKey || e.metaKey
      if (ctrl && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        openAdd()
      }
      if (e.key === 'Escape') {
        // Escape closes the topmost overlay; components handle their own too.
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openAdd])

  const selected = useMemo(
    () => tasks.find((x) => x.id === selectedId) ?? null,
    [tasks, selectedId]
  )

  const refreshAdapters = useCallback(async (): Promise<void> => {
    try {
      setAdapters(await window.pulse.networkAdapters())
    } catch {
      setAdapters([])
    }
  }, [])

  const refreshTools = useCallback(() => {
    void window.pulse.rescanTools().then(async () => {
      const snap = await window.pulse.snapshot()
      setStats(snap.stats)
      setSettings(snap.settings)
      setSystem(snap.system)
    })
  }, [])

  const value = useMemo<AppContextValue>(
    () => ({
      ready,
      loadError,
      tasks,
      settings,
      stats,
      browser,
      shareState,
      adapters,
      refreshAdapters,
      system,
      lang,
      t,
      dir,
      view,
      setView,
      query,
      setQuery,
      sort,
      setSort,
      selectedId,
      setSelectedId,
      selected,
      addOpen,
      addInitial,
      openAdd,
      closeAdd,
      settingsOpen,
      setSettingsOpen: updateSettingsOpen,
      settingsTab,
      openSettings,
      queueFilter,
      setQueueFilter,
      queuesOpen,
      setQueuesOpen,
      toasts,
      pushToast,
      dismissToast,
      maximized,
      refreshTools,
      patchSettings,
      shutdownAt,
      cancelShutdown,
      updateInfo,
      updatePhase,
      updateProgress,
      updateError,
      updatePath,
      updateOpen,
      setUpdateOpen,
      checkUpdates,
      downloadUpdate,
      installUpdate,
      revealUpdate,
      newLinkId,
      openNewLink,
      closeNewLink,
      pendingSyncTaskId,
      setPendingSyncTaskId
    }),
    [
      ready,
      loadError,
      tasks,
      settings,
      stats,
      browser,
      shareState,
      adapters,
      refreshAdapters,
      system,
      lang,
      t,
      dir,
      view,
      query,
      sort,
      selectedId,
      selected,
      addOpen,
      addInitial,
      openAdd,
      closeAdd,
      settingsOpen,
      settingsTab,
      updateSettingsOpen,
      openSettings,
      queueFilter,
      queuesOpen,
      toasts,
      pushToast,
      dismissToast,
      maximized,
      refreshTools,
      patchSettings,
      shutdownAt,
      cancelShutdown,
      updateInfo,
      updatePhase,
      updateProgress,
      updateError,
      updatePath,
      updateOpen,
      checkUpdates,
      downloadUpdate,
      installUpdate,
      revealUpdate,
      newLinkId,
      openNewLink,
      closeNewLink,
      pendingSyncTaskId
    ]
  )

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppCtx)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}
