import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AddDownloadInput,
  AddFtpInput,
  AddTorrentInput,
  AppSnapshot,
  BrowserPromptAction,
  BrowserPromptResult,
  BrowserStatus,
  DownloadTask,
  FtpConnectInput,
  FtpListResult,
  FtpProbeResult,
  GithubRepoDetails,
  GithubSearchResult,
  MangaDetails,
  MangaSource,
  MangaSearchResult,
  LocalDirResult,
  MainEvent,
  NetworkAdapter,
  ProbeResult,
  PulseAPI,
  ResumeWithUrlResult,
  Settings,
  UpdateDownloadResult,
  UpdateInfo,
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
  retryTask: (id: string) => ipcRenderer.invoke(IP.retry, id) as Promise<void>,
  revealTask: (id: string) => ipcRenderer.invoke(IP.reveal, id) as Promise<void>,
  openTask: (id: string) => ipcRenderer.invoke(IP.open, id) as Promise<void>,
  clearCompleted: () => ipcRenderer.invoke(IP.clearCompleted) as Promise<void>,
  updateSettings: (patch: Partial<Settings>) =>
    ipcRenderer.invoke(IP.updateSettings, patch) as Promise<Settings>,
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
  mangaSources: () => ipcRenderer.invoke(IP.mangaSources) as Promise<MangaSource[]>,
  mangaSearch: (source: 'mangadex' | 'asura', query: string, page?: number) =>
    ipcRenderer.invoke(IP.mangaSearch, source, query, page) as Promise<MangaSearchResult>,
  mangaDetails: (source: 'mangadex' | 'asura', id: string, language?: string, offset?: number) =>
    ipcRenderer.invoke(IP.mangaDetails, source, id, language, offset) as Promise<MangaDetails>,
  mangaChapterPages: (source: 'mangadex' | 'asura', chapterId: string) =>
    ipcRenderer.invoke(IP.mangaChapterPages, source, chapterId) as Promise<string[]>,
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
  networkAdapters: () => ipcRenderer.invoke(IP.networkAdapters) as Promise<NetworkAdapter[]>,
  openExtensionFolder: () => ipcRenderer.invoke(IP.openExtensionFolder) as Promise<void>,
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
