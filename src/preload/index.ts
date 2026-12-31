import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AddDownloadInput,
  AddFtpInput,
  AddTorrentInput,
  AppSnapshot,
  BindingStatusInfo,
  BrowserPromptAction,
  BrowserPromptResult,
  BrowserStatus,
  DownloadTask,
  FtpConnectInput,
  FtpListResult,
  FtpProbeResult,
  LaneQuotaPeriod,
  LaneTestResult,
  LmsAccountInput,
  LmsAccountSummary,
  LmsAccountTestResult,
  LmsAuthProfile,
  LmsCustomSite,
  LmsCustomSiteInput,
  LmsProbeResult,
  GithubRepoDetails,
  GithubSearchResult,
  MangaDetails,
  MangaSearchResult,
  McpClientConfigs,
  McpStatus,
  OsCatalog,
  PodcastChapter,
  PodcastFeed,
  PodcastSearchResult,
  PodcastSubscription,
  PodcastTranscriptResult,
  NyaaResult,
  LocalDirResult,
  MainEvent,
  NetworkAdapter,
  ProbeResult,
  PulseAPI,
  ResumeWithUrlResult,
  Settings,
  SharePickedFile,
  ShareState,
  UpdateDownloadResult,
  UpdateInfo,
  UsageSnapshot,
  TorrentRssFeed,
  NyaaWatch,
  VpnStatus,
  YtdlpUpdateInfo,
  YoutubeProbe
} from '../shared/types'
import { IP } from '../shared/ipc'

const api: PulseAPI = {
  snapshot: () => ipcRenderer.invoke(IP.snapshot) as Promise<AppSnapshot>,
  probe: (url: string, headers?: Record<string, string>) =>
    ipcRenderer.invoke(IP.probe, url, headers) as Promise<ProbeResult>,
  probeYoutube: (url: string, headers?: Record<string, string>) =>
    ipcRenderer.invoke(IP.probeYoutube, url, headers) as Promise<YoutubeProbe>,
  probeLms: (url: string) => ipcRenderer.invoke(IP.probeLms, url) as Promise<LmsProbeResult>,
  lmsProfiles: () => ipcRenderer.invoke(IP.lmsProfiles) as Promise<LmsAuthProfile[]>,
  lmsAccounts: () => ipcRenderer.invoke(IP.lmsAccounts) as Promise<LmsAccountSummary[]>,
  lmsSaveAccount: (input: LmsAccountInput) =>
    ipcRenderer.invoke(IP.lmsSaveAccount, input) as Promise<LmsAccountSummary>,
  lmsRemoveAccount: (profileId: string, origin: string) =>
    ipcRenderer.invoke(IP.lmsRemoveAccount, profileId, origin) as Promise<void>,
  lmsTestAccount: (input: LmsAccountInput) =>
    ipcRenderer.invoke(IP.lmsTestAccount, input) as Promise<LmsAccountTestResult>,
  lmsCustomSites: () =>
    ipcRenderer.invoke(IP.lmsCustomSites) as Promise<LmsCustomSite[]>,
  lmsSaveCustomSite: (input: LmsCustomSiteInput) =>
    ipcRenderer.invoke(IP.lmsSaveCustomSite, input) as Promise<LmsCustomSite>,
  lmsRemoveCustomSite: (id: string) =>
    ipcRenderer.invoke(IP.lmsRemoveCustomSite, id) as Promise<void>,
  addDownload: (input: AddDownloadInput) => ipcRenderer.invoke(IP.addDownload, input),
  addTorrent: (input: AddTorrentInput) => ipcRenderer.invoke(IP.addTorrent, input),
  probeFtp: (input: FtpConnectInput) =>
    ipcRenderer.invoke(IP.probeFtp, input) as Promise<FtpProbeResult>,
  listFtp: (input: FtpConnectInput) =>
    ipcRenderer.invoke(IP.listFtp, input) as Promise<FtpListResult>,
  listLocalDir: (dir: string) =>
    ipcRenderer.invoke(IP.listLocalDir, dir) as Promise<LocalDirResult>,
  addFtp: (input: AddFtpInput) => ipcRenderer.invoke(IP.addFtp, input) as Promise<DownloadTask>,
  chooseFile: () => ipcRenderer.invoke(IP.chooseFile) as Promise<string | null>,
  pauseTask: (id: string) => ipcRenderer.invoke(IP.pause, id) as Promise<void>,
  pauseAll: () => ipcRenderer.invoke(IP.pauseAll) as Promise<number>,
  pauseTasks: (ids: string[]) => ipcRenderer.invoke(IP.pauseTasks, ids) as Promise<number>,
  resumeTask: (id: string) => ipcRenderer.invoke(IP.resume, id) as Promise<void>,
  resumeTasks: (ids: string[]) => ipcRenderer.invoke(IP.resumeTasks, ids) as Promise<number>,
  cancelTask: (id: string) => ipcRenderer.invoke(IP.cancel, id) as Promise<void>,
  removeTask: (id: string, deleteFile: boolean) =>
    ipcRenderer.invoke(IP.remove, id, deleteFile) as Promise<void>,
  removeTasks: (ids: string[], deleteFile: boolean) =>
    ipcRenderer.invoke(IP.removeTasks, ids, deleteFile) as Promise<number>,
  setTasksQueue: (ids: string[], queueId: string) =>
    ipcRenderer.invoke(IP.setTasksQueue, ids, queueId) as Promise<number>,
  setTaskPriority: (id: string, priority: number) =>
    ipcRenderer.invoke(IP.setTaskPriority, id, priority) as Promise<void>,
  updateTorrentTrackers: (id: string, trackers: string[]) =>
    ipcRenderer.invoke(IP.updateTorrentTrackers, id, trackers) as Promise<void>,
  updateTorrentFiles: (id: string, fileIndices: number[]) =>
    ipcRenderer.invoke(IP.updateTorrentFiles, id, fileIndices) as Promise<void>,
  updateTorrentRss: (feeds: TorrentRssFeed[]) =>
    ipcRenderer.invoke(IP.updateTorrentRss, feeds) as Promise<void>,
  updateNyaaWatchlist: (watches: NyaaWatch[]) =>
    ipcRenderer.invoke(IP.updateNyaaWatchlist, watches) as Promise<void>,
  updatePodcastSubscriptions: (subscriptions: PodcastSubscription[]) =>
    ipcRenderer.invoke(IP.updatePodcastSubscriptions, subscriptions) as Promise<void>,
  scheduleTask: (id: string, at: number | null) =>
    ipcRenderer.invoke(IP.scheduleTask, id, at) as Promise<void>,
  retryTask: (id: string) => ipcRenderer.invoke(IP.retry, id) as Promise<void>,
  revealTask: (id: string) => ipcRenderer.invoke(IP.reveal, id) as Promise<void>,
  openTask: (id: string) => ipcRenderer.invoke(IP.open, id) as Promise<void>,
  clearCompleted: () => ipcRenderer.invoke(IP.clearCompleted) as Promise<void>,
  updateSettings: (patch: Partial<Settings>) =>
    ipcRenderer.invoke(IP.updateSettings, patch) as Promise<Settings>,
  mcpStatus: () => ipcRenderer.invoke(IP.mcpStatus) as Promise<McpStatus>,
  mcpConfigs: () => ipcRenderer.invoke(IP.mcpConfigs) as Promise<McpClientConfigs>,
  mcpRotateToken: () => ipcRenderer.invoke(IP.mcpRotateToken) as Promise<Settings>,
  cancelShutdown: () => ipcRenderer.invoke(IP.cancelShutdown) as Promise<void>,
  exportSettings: () => ipcRenderer.invoke(IP.exportSettings) as Promise<boolean>,
  importSettings: () => ipcRenderer.invoke(IP.importSettings) as Promise<Settings | null>,
  diagnostics: () => ipcRenderer.invoke(IP.diagnostics),
  chooseDir: (current?: string, title?: string, buttonLabel?: string) =>
    ipcRenderer.invoke(IP.chooseDir, current, title, buttonLabel) as Promise<string | null>,
  chooseTorrentFile: () => ipcRenderer.invoke(IP.chooseTorrent) as Promise<string | null>,
  chooseCookiesFile: () => ipcRenderer.invoke(IP.chooseCookies) as Promise<string | null>,
  setSpeedLimit: (bytes: number) => ipcRenderer.invoke(IP.setSpeedLimit, bytes) as Promise<void>,
  installYtDlp: () => ipcRenderer.invoke(IP.installYtDlp) as Promise<{ ok: boolean; message: string }>,
  checkYtdlpUpdate: () =>
    ipcRenderer.invoke(IP.checkYtdlpUpdate) as Promise<YtdlpUpdateInfo>,
  rescanTools: () => ipcRenderer.invoke(IP.rescanTools) as Promise<void>,
  githubSearch: (query: string, page?: number) =>
    ipcRenderer.invoke(IP.githubSearch, query, page) as Promise<GithubSearchResult>,
  githubRepo: (fullName: string) =>
    ipcRenderer.invoke(IP.githubRepo, fullName) as Promise<GithubRepoDetails>,
  mangaSearch: (query: string, page?: number) =>
    ipcRenderer.invoke(IP.mangaSearch, query, page) as Promise<MangaSearchResult>,
  mangaDetails: (id: string, sourceId?: string, language?: string, offset?: number) =>
    ipcRenderer.invoke(IP.mangaDetails, id, sourceId, language, offset) as Promise<MangaDetails>,
  mangaChapterPages: (chapterId: string) =>
    ipcRenderer.invoke(IP.mangaChapterPages, chapterId) as Promise<string[]>,
  podcastSearch: (query: string) =>
    ipcRenderer.invoke(IP.podcastSearch, query) as Promise<PodcastSearchResult>,
  podcastSuggestions: () => ipcRenderer.invoke(IP.podcastSuggestions) as Promise<PodcastSearchResult>,
  podcastEpisodes: (feedUrl: string, showId: string, imageUrl: string) =>
    ipcRenderer.invoke(IP.podcastEpisodes, feedUrl, showId, imageUrl) as Promise<PodcastFeed>,
  podcastArtwork: (url: string) => ipcRenderer.invoke(IP.podcastArtwork, url) as Promise<string | undefined>,
  podcastAudioPreview: (url: string, meta?: { id?: string; title?: string }) =>
    ipcRenderer.invoke(IP.podcastAudioPreview, url, meta) as Promise<{ data: string; type: string; bytes: number }>,
  podcastTranscript: (url: string, type?: string) =>
    ipcRenderer.invoke(IP.podcastTranscript, url, type) as Promise<PodcastTranscriptResult>,
  podcastChapters: (url: string, type?: string) =>
    ipcRenderer.invoke(IP.podcastChapters, url, type) as Promise<PodcastChapter[]>,
  nyaaFeed: (query?: string) => ipcRenderer.invoke(IP.nyaaFeed, query) as Promise<NyaaResult>,
  openExternal: (url: string) => ipcRenderer.invoke(IP.openExternal, url) as Promise<void>,
  revealDir: (dir: string) => ipcRenderer.invoke(IP.revealDir, dir) as Promise<void>,
  windowControl: (action: 'minimize' | 'maximize' | 'close') =>
    ipcRenderer.invoke(IP.windowControl, action) as Promise<void>,
  readClipboard: () => ipcRenderer.invoke(IP.readClipboard) as Promise<string>,
  writeClipboard: (text: string) => ipcRenderer.invoke(IP.writeClipboard, text) as Promise<void>,
  checkUpdate: () => ipcRenderer.invoke(IP.checkUpdate) as Promise<UpdateInfo>,
  downloadUpdate: (info: UpdateInfo) =>
    ipcRenderer.invoke(IP.downloadUpdate, info) as Promise<UpdateDownloadResult>,
  installUpdate: () => ipcRenderer.invoke(IP.installUpdate) as Promise<void>,
  revealUpdate: () => ipcRenderer.invoke(IP.revealUpdate) as Promise<void>,
  resumeWithUrl: (id: string, url: string) =>
    ipcRenderer.invoke(IP.resumeWithUrl, id, url) as Promise<ResumeWithUrlResult>,
  browserStatus: () => ipcRenderer.invoke(IP.browserStatus) as Promise<BrowserStatus>,
  browserPromptTasks: () =>
    ipcRenderer.invoke(IP.browserPromptTasks) as Promise<DownloadTask[]>,
  browserPromptAction: (action: BrowserPromptAction, ids: string[], queueId?: string) =>
    ipcRenderer.invoke(IP.browserPromptAction, action, ids, queueId) as Promise<BrowserPromptResult>,
  browserPromptResize: (height: number) => {
    ipcRenderer.send(IP.browserPromptResize, height)
  },
  shareState: () => ipcRenderer.invoke(IP.shareState) as Promise<ShareState>,
  shareDiscover: () => ipcRenderer.invoke(IP.shareDiscover) as Promise<void>,
  shareProbe: (ip: string) => ipcRenderer.invoke(IP.shareProbe, ip) as Promise<boolean>,
  shareRespond: (promptId: string, accept: boolean) =>
    ipcRenderer.invoke(IP.shareRespond, promptId, accept) as Promise<boolean>,
  shareChooseFiles: () => ipcRenderer.invoke(IP.shareChooseFiles) as Promise<SharePickedFile[]>,
  shareSend: (deviceId: string, paths: string[]) =>
    ipcRenderer.invoke(IP.shareSend, deviceId, paths) as Promise<void>,
  shareSendSync: (deviceId: string, taskId: string) =>
    ipcRenderer.invoke(IP.shareSendSync, deviceId, taskId) as Promise<void>,
  shareCancel: (transferId: string) => ipcRenderer.invoke(IP.shareCancel, transferId) as Promise<void>,
  shareSetAlias: (alias: string) => ipcRenderer.invoke(IP.shareSetAlias, alias) as Promise<void>,
  shareOpen: (path: string) => ipcRenderer.invoke(IP.shareOpen, path) as Promise<void>,
  shareOpenFolder: () => ipcRenderer.invoke(IP.shareOpenFolder) as Promise<void>,
  networkAdapters: () => ipcRenderer.invoke(IP.networkAdapters) as Promise<NetworkAdapter[]>,
  bindingStatus: () => ipcRenderer.invoke(IP.bindingStatus) as Promise<BindingStatusInfo>,
  vpnStatus: (force?: boolean) => ipcRenderer.invoke(IP.vpnStatus, force === true) as Promise<VpnStatus>,
  resetLaneUsage: (laneId: string, period?: LaneQuotaPeriod) =>
    ipcRenderer.invoke(IP.resetLaneUsage, laneId, period) as Promise<Settings>,
  testNetworkLanes: (draft) =>
    ipcRenderer.invoke(IP.testNetworkLanes, draft) as Promise<LaneTestResult>,
  usage: () => ipcRenderer.invoke(IP.usage) as Promise<UsageSnapshot>,
  clearUsage: () => ipcRenderer.invoke(IP.clearUsage) as Promise<UsageSnapshot>,
  openExtensionFolder: () => ipcRenderer.invoke(IP.openExtensionFolder) as Promise<void>,
  openFirefoxExtensionFolder: () =>
    ipcRenderer.invoke(IP.openFirefoxExtensionFolder) as Promise<void>,
  osCatalog: (force?: boolean) => ipcRenderer.invoke(IP.osCatalog, force) as Promise<OsCatalog>,
  subscribe: (cb: (event: MainEvent) => void) => {
    const listener = (_event: unknown, payload: MainEvent): void => cb(payload)
    ipcRenderer.on(IP.event, listener)
    return () => ipcRenderer.removeListener(IP.event, listener)
  }
}

// Exposed for drag & drop of local .torrent files. Electron resolves the real
// path from a File object inside the isolated world.
const pathForFile = (file: File): string => {
  try {
    return webUtils.getPathForFile(file)
  } catch {
    return ''
  }
}

contextBridge.exposeInMainWorld('pulse', api)
contextBridge.exposeInMainWorld('pulsePath', { pathForFile })
