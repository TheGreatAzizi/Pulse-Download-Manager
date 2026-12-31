import type {
  AddDownloadInput,
  DownloadQueue,
  DownloadTask,
  GlobalStats,
  LmsProbeResult,
  ProbeResult,
  Settings,
  UsageSnapshot,
  YoutubeProbe
} from '../src/shared/types.js'
import type { McpManager } from '../src/main/mcp/manager.js'
import type { McpToolContext } from '../src/main/mcp/tools.js'

export const SENTINELS = [
  'SENTINEL_MCP_TOKEN',
  'SENTINEL_DOWNLOAD_DIR',
  'SENTINEL_TOOL_PATH',
  'SENTINEL_TASK_URL',
  'SENTINEL_TASK_ERROR',
  'SENTINEL_TASK_HEADER',
  'SENTINEL_TASK_COOKIE',
  'SENTINEL_PROBE_FINAL',
  'SENTINEL_PROBE_HEADER',
  'SENTINEL_PROBE_ERROR',
  'SENTINEL_YT_THUMB',
  'SENTINEL_LMS_PAGE',
  'SENTINEL_LMS_MESSAGE',
  'SENTINEL_MAGNET_TRACKER',
  'SENTINEL_USAGE_NAME'
]

export function assertNoSentinels(value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const sentinel of SENTINELS) {
    if (text.includes(sentinel)) throw new Error(`leaked ${sentinel}`)
  }
}

export function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    downloadDir: 'C:/SENTINEL_DOWNLOAD_DIR/downloads',
    maxConcurrent: 3,
    connections: 8,
    globalSpeedLimit: 0,
    language: 'en',
    theme: 'light',
    clipboardWatch: true,
    notifyOnComplete: true,
    ytDlpPath: 'C:/SENTINEL_TOOL_PATH/yt-dlp.exe',
    ytdlpAutoCheck: true,
    ffmpegPath: 'C:/SENTINEL_TOOL_PATH/ffmpeg.exe',
    torrentPort: 0,
    seedAfterComplete: false,
    torrentUploadLimit: 0,
    torrentSeedRatio: 0,
    torrentRssFeeds: [],
    nyaaWatchlist: [],
    podcastSubscriptions: [],
    proxy: '',
    userAgent: 'PulseTest/1.0',
    autoResume: true,
    autoRetry: true,
    launchAtStartup: false,
    startMinimized: false,
    cookiesBrowser: '',
    cookiesFile: '',
    githubToken: '',
    browserIntegration: true,
    browserAutoStart: false,
    browserAutoStartMaxMb: 100,
    browserAutoStartExts: ['zip'],
    mcpEnabled: true,
    mcpPort: 47831,
    mcpToken: 'SENTINEL_MCP_TOKEN_0123456789abcdef',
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
    queues: makeQueues(),
    defaultQueueId: 'default',
    focusMode: false,
    shutdownWhenDone: false,
    autoOrganize: true,
    postDownloadDir: '',
    organizeRules: [],
    monthlyDownloadLimit: 0,
    monthlyDownloadUsed: 0,
    monthlyDownloadMonth: '2026-12',
    supportPromptSeen: false,
    ...overrides
  }
}

export function makeQueues(): DownloadQueue[] {
  return [
    {
      id: 'default',
      name: '',
      enabled: true,
      schedule: 'always',
      days: [0, 1, 2, 3, 4, 5, 6],
      start: '00:00',
      end: '23:59',
      maxConcurrent: 0,
      order: 0
    },
    {
      id: 'night',
      name: 'Night',
      enabled: true,
      schedule: 'window',
      days: [1, 2, 3, 4, 5],
      start: '01:00',
      end: '06:00',
      maxConcurrent: 2,
      order: 1
    }
  ]
}

export function makeTask(overrides: Partial<DownloadTask> = {}): DownloadTask {
  return {
    id: 'task-1',
    kind: 'http',
    url: 'https://files.example.test/archive.zip?token=SENTINEL_TASK_URL',
    name: 'Archive',
    fileName: 'archive.zip',
    dir: 'C:/Downloads',
    filePath: 'C:/Downloads/archive.zip',
    status: 'downloading',
    size: 1000,
    downloaded: 400,
    speed: 50,
    eta: 12,
    connections: 4,
    maxConnections: 8,
    networkCount: 2,
    resumable: true,
    createdAt: 100,
    updatedAt: 200,
    category: 'other',
    order: 1,
    queueId: 'default',
    priority: 1,
    error: 'Failed at https://files.example.test/archive.zip?token=SENTINEL_TASK_ERROR',
    headers: { Authorization: 'Bearer SENTINEL_TASK_HEADER' },
    cookieJar: [
      {
        name: 'sid',
        value: 'SENTINEL_TASK_COOKIE',
        domain: 'example.test',
        path: '/',
        expires: 0,
        httpOnly: true,
        secure: true
      }
    ],
    ...overrides
  }
}

export function makeTasks(): DownloadTask[] {
  return [
    makeTask({
      id: 't2',
      kind: 'youtube',
      url: 'https://www.youtube.com/watch?v=beta&token=SENTINEL_TASK_URL',
      name: 'Beta Song',
      fileName: 'beta.mp3',
      status: 'completed',
      size: 500,
      downloaded: 500,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: 200,
      updatedAt: 210,
      completedAt: 210,
      category: 'audio',
      order: 4,
      queueId: 'night',
      priority: 0,
      error: undefined,
      headers: undefined,
      cookieJar: undefined,
      youtube: {
        title: 'Beta Song',
        uploader: 'Singer',
        duration: 120,
        thumbnail: 'https://i.ytimg.com/SENTINEL_YT_THUMB.jpg',
        quality: 'audio',
        formatId: '140',
        audioOnly: true,
        audioFormat: 'mp3'
      }
    }),
    makeTask({
      id: 't1',
      name: 'Alpha Movie',
      fileName: 'alpha.mkv',
      status: 'downloading',
      createdAt: 300,
      updatedAt: 320,
      category: 'video',
      order: 3,
      queueId: 'default',
      priority: 2
    }),
    makeTask({
      id: 't4',
      kind: 'lms',
      url: 'https://courses.example.test/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video?token=SENTINEL_TASK_URL',
      name: 'Delta Lesson',
      fileName: 'delta.mp4',
      status: 'error',
      size: 2000,
      downloaded: 100,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: 400,
      updatedAt: 420,
      category: 'video',
      order: 2,
      queueId: 'default',
      priority: -1,
      error: 'Expired at https://cdn.example.test/stream?token=SENTINEL_TASK_ERROR',
      headers: undefined,
      cookieJar: undefined,
      lms: {
        profileId: 'course',
        pageUrl: 'https://courses.example.test/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video?token=SENTINEL_LMS_PAGE',
        host: 'courses.example.test',
        resourceId: '12345678-1234-1234-1234-123456789abc',
        quality: '720',
        qualityLabel: '720p',
        streamUrl: 'https://cdn.example.test/stream.m3u8?token=SENTINEL_LMS_PAGE',
        manifest: 'hls'
      }
    }),
    makeTask({
      id: 't3',
      kind: 'torrent',
      url: 'magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&tr=https://tracker.example.test/SENTINEL_MAGNET_TRACKER',
      name: 'Gamma Pack',
      fileName: 'gamma.iso',
      status: 'paused',
      size: 4000,
      downloaded: 1000,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: 100,
      updatedAt: 150,
      category: 'other',
      order: 1,
      queueId: 'night',
      priority: 0,
      error: undefined,
      headers: undefined,
      cookieJar: undefined,
      torrent: {
        infoHash: 'a'.repeat(40),
        magnet: 'magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&tr=https://tracker.example.test/SENTINEL_MAGNET_TRACKER',
        peers: 2,
        seeds: 3,
        uploadSpeed: 10,
        uploaded: 20,
        ratio: 1.5,
        files: [{ name: 'gamma.iso', path: 'C:/SENTINEL_DOWNLOAD_DIR/gamma.iso', length: 4000, downloaded: 1000, selected: true }],
        sequential: true,
        seeding: false,
        trackers: ['https://tracker.example.test/SENTINEL_MAGNET_TRACKER/announce']
      }
    })
  ]
}

export function makeStats(overrides: Partial<GlobalStats> = {}): GlobalStats {
  return {
    downSpeed: 1234,
    upSpeed: 99,
    activeCount: 1,
    queuedCount: 1,
    completedCount: 1,
    totalDownloaded: 987654,
    history: [{ t: 1, down: 100, up: 10 }],
    torrentEngine: 'idle',
    ytdlp: { available: true, version: '2026.01.01', path: 'C:/SENTINEL_TOOL_PATH/yt-dlp.exe' },
    ffmpeg: { available: false, path: 'C:/SENTINEL_TOOL_PATH/ffmpeg.exe' },
    ...overrides
  }
}

export function makeUsageSnapshot(overrides: Partial<UsageSnapshot> = {}): UsageSnapshot {
  return {
    generatedAt: 5000,
    hours: [],
    tasks: [],
    ...overrides
  }
}

export function makeDirectProbe(overrides: Partial<ProbeResult> = {}): ProbeResult {
  return {
    url: 'https://files.example.test/archive.zip',
    finalUrl: 'https://files.example.test/archive.zip?token=SENTINEL_PROBE_FINAL',
    fileName: 'archive.zip',
    size: 1234,
    resumable: true,
    contentType: 'application/zip',
    headers: { Authorization: 'Bearer SENTINEL_PROBE_HEADER' },
    ...overrides
  }
}

export function makeYoutubeProbe(overrides: Partial<YoutubeProbe> = {}): YoutubeProbe {
  return {
    url: 'https://www.youtube.com/watch?v=abc123',
    title: 'Clip Title',
    uploader: 'Channel Name',
    duration: 95,
    thumbnail: 'https://i.ytimg.com/SENTINEL_YT_THUMB.jpg',
    extractor: 'youtube',
    isPlaylist: false,
    formats: [
      {
        id: '137',
        height: 1080,
        ext: 'mp4',
        fps: 30,
        vcodec: 'avc1',
        acodec: 'none',
        filesize: 5000,
        tbr: 2500,
        selector: '137+140',
        label: '1080p',
        note: 'with token=SENTINEL_PROBE_HEADER'
      },
      {
        id: '140',
        height: 0,
        ext: 'm4a',
        audioOnly: true,
        selector: '140',
        label: 'Audio'
      }
    ],
    ...overrides
  }
}

export function makeLmsReady(overrides: Partial<Extract<LmsProbeResult, { status: 'ready' }>> = {}): LmsProbeResult {
  return {
    status: 'ready',
    profileId: 'course',
    profileName: 'Test course',
    host: 'courses.example.test',
    resourceId: '12345678-1234-1234-1234-123456789abc',
    title: 'Lesson One',
    pageUrl: 'https://courses.example.test/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video?token=SENTINEL_LMS_PAGE',
    qualities: [
      { id: '720', label: '720p' },
      { id: '1080', label: '1080p' }
    ],
    defaultQuality: '720',
    usedSavedAccount: true,
    ...overrides
  }
}

export class FakeMcpManager implements McpManager {
  settingsValue: Settings
  statsValue: GlobalStats
  tasks: DownloadTask[]
  queuesValue: DownloadQueue[]
  usageValue: UsageSnapshot
  probeResult: ProbeResult | Error
  youtubeProbeResult: YoutubeProbe | Error
  lmsProbeResult: LmsProbeResult | Error
  addResult: DownloadTask | Error

  probeCalls: string[] = []
  youtubeProbeCalls: string[] = []
  lmsProbeCalls: string[] = []
  addedInputs: AddDownloadInput[] = []
  pausedIds: string[] = []
  resumedIds: string[] = []
  canceledIds: string[] = []
  retriedIds: string[] = []
  removedCalls: Array<{ id: string; deleteFile: boolean }> = []
  queueMoves: Array<{ ids: string[]; queueId: string }> = []
  priorityChanges: Array<{ id: string; priority: number }> = []

  constructor(overrides: Partial<FakeMcpManager> = {}) {
    this.settingsValue = overrides.settingsValue ?? makeSettings()
    this.statsValue = overrides.statsValue ?? makeStats()
    this.tasks = overrides.tasks ?? makeTasks()
    this.queuesValue = overrides.queuesValue ?? makeQueues()
    this.usageValue = overrides.usageValue ?? makeUsageSnapshot()
    this.probeResult = overrides.probeResult ?? makeDirectProbe()
    this.youtubeProbeResult = overrides.youtubeProbeResult ?? makeYoutubeProbe()
    this.lmsProbeResult = overrides.lmsProbeResult ?? makeLmsReady()
    this.addResult = overrides.addResult ?? makeTask({ id: 'added-task' })
  }

  settings(): Settings {
    return this.settingsValue
  }

  stats(): GlobalStats {
    return this.statsValue
  }

  list(): DownloadTask[] {
    return this.tasks
  }

  get(id: string): DownloadTask | undefined {
    return this.tasks.find((task) => task.id === id)
  }

  queues(): DownloadQueue[] {
    return this.queuesValue
  }

  usageSnapshot(): UsageSnapshot {
    return this.usageValue
  }

  async probe(url: string): Promise<ProbeResult> {
    this.probeCalls.push(url)
    if (this.probeResult instanceof Error) throw this.probeResult
    return this.probeResult
  }

  async probeYoutube(url: string): Promise<YoutubeProbe> {
    this.youtubeProbeCalls.push(url)
    if (this.youtubeProbeResult instanceof Error) throw this.youtubeProbeResult
    return this.youtubeProbeResult
  }

  async probeLms(url: string): Promise<LmsProbeResult> {
    this.lmsProbeCalls.push(url)
    if (this.lmsProbeResult instanceof Error) throw this.lmsProbeResult
    return this.lmsProbeResult
  }

  async addDownload(input: AddDownloadInput): Promise<DownloadTask> {
    this.addedInputs.push(input)
    if (this.addResult instanceof Error) throw this.addResult
    return this.addResult
  }

  pause(id: string): void {
    this.pausedIds.push(id)
    const task = this.get(id)
    if (task) task.status = 'paused'
  }

  async resume(id: string): Promise<void> {
    this.resumedIds.push(id)
    const task = this.get(id)
    if (task) task.status = 'queued'
  }

  async cancel(id: string): Promise<void> {
    this.canceledIds.push(id)
    const task = this.get(id)
    if (task) task.status = 'paused'
  }

  async retry(id: string): Promise<void> {
    this.retriedIds.push(id)
    const task = this.get(id)
    if (task) task.status = 'queued'
  }

  async remove(id: string, deleteFile: boolean): Promise<void> {
    this.removedCalls.push({ id, deleteFile })
    this.tasks = this.tasks.filter((task) => task.id !== id)
  }

  setTasksQueue(ids: string[], queueId: string): number {
    this.queueMoves.push({ ids: [...ids], queueId })
    let changed = 0
    for (const id of ids) {
      const task = this.get(id)
      if (!task || task.queueId === queueId) continue
      task.queueId = queueId
      changed++
    }
    return changed
  }

  setTaskPriority(id: string, priority: number): void {
    this.priorityChanges.push({ id, priority })
    const task = this.get(id)
    if (task) task.priority = priority
  }
}

export function makeToolContext(
  manager: FakeMcpManager = new FakeMcpManager(),
  overrides: Partial<Omit<McpToolContext, 'manager'>> = {}
): McpToolContext & { manager: FakeMcpManager } {
  return {
    manager,
    appInfo: { name: 'Pulse', version: '1.0.84', platform: 'win32' },
    browserStatus: () => ({ enabled: true, running: true }),
    mcpStatus: () => ({ running: true }),
    ...overrides
  }
}
