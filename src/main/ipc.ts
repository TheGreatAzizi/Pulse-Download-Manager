import { BrowserWindow, app, clipboard, dialog, ipcMain, shell } from 'electron'
import { rm, statfs, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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
  LmsAccountInput,
  LmsCustomSiteInput,
  MainEvent,
  McpClientConfigs,
  McpStatus,
  Settings,
  UpdateInfo
} from '@shared/types'
import { IP } from '@shared/ipc'
import type { DownloadManager } from './manager'
import { generateMcpToken } from './mcp/tokens'
import { redactText } from './mcp/redact'
import { buildSettingsExportPayload, pickImportableSettings } from './settingsTransfer'
import { resolveLaneTestDraft } from '@shared/settingsIo'
import { isAutoStartSupported } from './autostart'
import { probeDeviceBinding } from './deviceBinding'
import { listNetworkAdaptersDetailed, testNetworkLanes } from './network'
import { detectVpnStatus } from './vpnDetector'
import { getGithubRepo, searchGithubRepos } from './github'
import { getMangaChapterPages, getMangaDetails, searchManga } from './manga'
import { getNyaaFeed } from './nyaa'
import {
  getPodcastChapters,
  getPodcastEpisodes,
  getPodcastSuggestions,
  getPodcastTranscript,
  podcastArtwork,
  podcastAudioResponse,
  searchPodcasts
} from './podcasts'
import * as updater from './updater'
import { PulseShare, statPickedFiles } from './share'
import { getOsCatalog } from './osCatalog'

interface BrowserIpc {
  status: () => BrowserStatus
  openFolder: () => Promise<void>
  openFirefoxFolder: () => Promise<void>
  onSettings: (settings: Settings) => void
  promptTasks: () => DownloadTask[]
  promptAction: (
    action: BrowserPromptAction,
    ids: string[],
    queueId?: string
  ) => Promise<BrowserPromptResult>
  promptResize: (height: number) => void
}

interface McpIpc {
  status(): McpStatus
  configs(): McpClientConfigs
  onSettings(settings: Settings): Promise<void>
}

export function registerIpc(
  manager: DownloadManager,
  getWindow: () => BrowserWindow | null,
  browser: BrowserIpc,
  share: PulseShare,
  mcp: McpIpc
): void {
  const handle = (channel: string, fn: (...args: any[]) => any): void => {
    ipcMain.handle(channel, async (_event, ...args) => {
      try {
        return await fn(...args)
      } catch (err) {
        const message = (err as Error)?.message || String(err)
        manager.toast('error', message)
        throw new Error(message)
      }
    })
  }

  // Update calls report their own errors in the UI, so avoid an extra toast.
  const handleQuiet = (channel: string, fn: (...args: any[]) => any): void => {
    ipcMain.handle(channel, async (_event, ...args) => fn(...args))
  }

  const inlineHost = (raw: string): string => {
    try {
      return new URL(raw).hostname.replace(/^www\./i, '').toLowerCase() || 'unknown'
    } catch {
      return 'unknown'
    }
  }

  const send = (event: MainEvent): void => {
    getWindow()?.webContents.send(IP.event, event)
  }

  handle(IP.snapshot, async (): Promise<AppSnapshot> => {
    const settings = manager.settings()
    let freeDisk = 0
    try {
      const info = await statfs(settings.downloadDir)
      freeDisk = info.bavail * info.bsize
    } catch {
      freeDisk = 0
    }
    return {
      tasks: manager.list(),
      settings,
      stats: manager.stats(),
      browser: browser.status(),
      system: {
        platform: process.platform,
        version: process.getSystemVersion?.() || '',
        appVersion: app.getVersion(),
        freeDisk,
        downloadDir: settings.downloadDir,
        defaultDir: settings.downloadDir,
        runtime: {
          electron: process.versions.electron || '',
          chrome: process.versions.chrome || '',
          node: process.versions.node || ''
        },
        maximized: getWindow()?.isMaximized() ?? false,
        autoStartSupported: isAutoStartSupported()
      }
    }
  })

  handle(IP.diagnostics, async () => {
    const data = manager.diagnostics()
    let freeDisk = 0
    try { const info = await statfs(data.settings.downloadDir); freeDisk = info.bavail * info.bsize } catch { /* unavailable */ }
    return {
      appVersion: app.getVersion(), platform: `${process.platform} ${process.getSystemVersion?.() || ''}`.trim(),
      electron: process.versions.electron || '', node: process.versions.node || '',
      statePath: join(app.getPath('userData'), 'pulse-state.json'), downloadDir: data.settings.downloadDir, freeDisk,
      tasks: data.tasks.length, active: data.tasks.filter((task) => ['connecting', 'downloading', 'verifying'].includes(task.status)).length,
      queued: data.tasks.filter((task) => ['queued', 'scheduled'].includes(task.status)).length,
      errors: data.tasks.filter((task) => task.status === 'error').slice(0, 30).map(({ name, error, updatedAt }) => ({ name, error: redactText(error || ''), updatedAt })),
      torrentEngine: data.stats.torrentEngine, ytdlp: data.stats.ytdlp, ffmpeg: data.stats.ffmpeg,
      proxyConfigured: !!data.settings.proxy
    }
  })

  handle(IP.probe, (url: string, headers?: Record<string, string>) => manager.probe(url, headers))

  handle(IP.probeYoutube, (url: string, headers?: Record<string, string>) =>
    manager.youtube.probe(url, headers)
  )

  handle(IP.probeLms, (url: string) => manager.probeLms(url))

  handle(IP.lmsProfiles, () => manager.lmsProfiles())

  handle(IP.lmsAccounts, () => manager.lmsAccounts())

  handle(IP.lmsSaveAccount, (input: LmsAccountInput) => manager.lmsSaveAccount(input))

  handle(IP.lmsRemoveAccount, (profileId: string, origin: string) =>
    manager.lmsRemoveAccount(profileId, origin)
  )

  handle(IP.lmsTestAccount, (input: LmsAccountInput) => manager.lmsTestAccount(input))

  handle(IP.lmsCustomSites, () => manager.lmsCustomSites())

  handle(IP.lmsSaveCustomSite, (input: LmsCustomSiteInput) => manager.lmsSaveCustomSite(input))

  handle(IP.lmsRemoveCustomSite, (id: string) => manager.lmsRemoveCustomSite(id))

  handle(IP.addDownload, (input: AddDownloadInput) => manager.addDownload(input))

  handle(IP.addTorrent, (input: AddTorrentInput) => manager.addTorrent(input))

  handle(IP.probeFtp, (input: FtpConnectInput) => manager.probeFtp(input))

  handle(IP.listFtp, (input: FtpConnectInput) => manager.listFtp(input))

  handle(IP.listLocalDir, (dir: string) => manager.listLocalDir(dir))

  handle(IP.addFtp, (input: AddFtpInput) => manager.addFtp(input))

  handle(IP.pause, (id: string) => manager.pause(id))

  handle(IP.pauseAll, () => manager.pauseAll())

  handle(IP.pauseTasks, (ids: string[]) => manager.pauseTasks(ids))

  handle(IP.resume, (id: string) => manager.resume(id))

  handle(IP.resumeTasks, (ids: string[]) => manager.resumeTasks(ids))

  handle(IP.cancel, (id: string) => manager.cancel(id))

  handle(IP.remove, (id: string, deleteFile: boolean) => manager.remove(id, deleteFile))

  handle(IP.removeTasks, (ids: string[], deleteFile: boolean) =>
    manager.removeTasks(ids, deleteFile)
  )

  handle(IP.setTasksQueue, (ids: string[], queueId: string) =>
    manager.setTasksQueue(ids, queueId)
  )

  handle(IP.setTaskPriority, (id: string, priority: number) => manager.setTaskPriority(id, priority))
  handle(IP.updateTorrentTrackers, (id: string, trackers: string[]) => manager.updateTorrentTrackers(id, trackers))
  handle(IP.updateTorrentFiles, (id: string, fileIndices: number[]) => manager.updateTorrentFiles(id, fileIndices))
  handle(IP.updateTorrentRss, (feeds: Settings['torrentRssFeeds']) => manager.updateTorrentRss(feeds))
  handle(IP.updateNyaaWatchlist, (watches: Settings['nyaaWatchlist']) => manager.updateNyaaWatchlist(watches))
  handle(IP.updatePodcastSubscriptions, (subscriptions: Settings['podcastSubscriptions']) => manager.updatePodcastSubscriptions(subscriptions))
  handle(IP.scheduleTask, (id: string, at: number | null) => manager.scheduleTask(id, at))

  handle(IP.retry, (id: string) => manager.retry(id))

  handle(IP.reveal, (id: string) => manager.reveal(id))

  handle(IP.open, (id: string) => manager.open(id))

  handle(IP.clearCompleted, () => manager.clearCompleted())

  handle(IP.usage, () => manager.usageSnapshot())

  handle(IP.clearUsage, () => manager.clearUsage())

  handle(IP.updateSettings, async (patch: Partial<Settings>) => {
    const settings = manager.updateSettings(patch)
    let saved = true
    try {
      browser.onSettings(settings)
      await mcp.onSettings(settings)
    } finally {
      saved = await manager.persistSettings()
    }
    if (!saved) throw new Error('Settings could not be saved on this device.')
    return settings
  })

  handleQuiet(IP.mcpStatus, () => mcp.status())

  handleQuiet(IP.mcpConfigs, () => mcp.configs())

  handle(IP.mcpRotateToken, async () => {
    const settings = manager.updateSettings({ mcpToken: generateMcpToken() })
    let saved = true
    try {
      await mcp.onSettings(settings)
    } finally {
      saved = await manager.persistSettings()
    }
    if (!saved) throw new Error('Settings could not be saved on this device.')
    return settings
  })

  handleQuiet(IP.cancelShutdown, () => manager.cancelShutdown())

  handle(IP.setSpeedLimit, async (bytes: number) => {
    manager.updateSettings({ globalSpeedLimit: Math.max(0, bytes) })
    if (!(await manager.persistSettings())) {
      throw new Error('Settings could not be saved on this device.')
    }
  })

  handle(IP.installYtDlp, () => manager.installYtdlp())

  handle(IP.checkYtdlpUpdate, () => manager.checkYtdlpUpdate())

  handle(IP.rescanTools, () => manager.rescanTools())

  handle(IP.githubSearch, (query: string, page?: number) =>
    searchGithubRepos(manager.settings().githubToken, query, page)
  )

  handle(IP.githubRepo, (fullName: string) =>
    getGithubRepo(manager.settings().githubToken, fullName)
  )

  handle(IP.mangaSearch, (query: string, page?: number) => searchManga(query, page))

  handle(IP.mangaDetails, (id: string, sourceId?: string, language?: string, offset?: number) =>
    getMangaDetails(id, sourceId, language, offset)
  )

  handle(IP.mangaChapterPages, (chapterId: string) => getMangaChapterPages(chapterId))
  handleQuiet(IP.podcastSearch, (query: string) => searchPodcasts(query))
  handleQuiet(IP.podcastSuggestions, () => getPodcastSuggestions())
  handleQuiet(IP.podcastEpisodes, (feedUrl: string, showId: string, imageUrl: string) => getPodcastEpisodes(feedUrl, showId, imageUrl))
  handleQuiet(IP.podcastArtwork, (url: string) => podcastArtwork(url))
  handleQuiet(IP.podcastAudioPreview, async (url: string, meta?: { id?: string; title?: string }) => {
    const result = await podcastAudioResponse(url)
    const host = inlineHost(url)
    const id = typeof meta?.id === 'string' && meta.id ? meta.id : host
    manager.recordInlineUsage({
      id: `inline:podcast:${id}`.slice(0, 200),
      name: (typeof meta?.title === 'string' && meta.title ? meta.title : 'Podcast audio').slice(0, 200),
      kind: 'podcast',
      host,
      category: 'audio',
      down: result.bytes
    })
    return result
  })

  handleQuiet(IP.podcastTranscript, (url: string, type?: unknown) =>
    getPodcastTranscript(url, typeof type === 'string' ? type : '')
  )

  handleQuiet(IP.podcastChapters, (url: string, type?: unknown) =>
    getPodcastChapters(url, typeof type === 'string' ? type : '')
  )
  handle(IP.nyaaFeed, (query?: string) => getNyaaFeed(query))

  handle(IP.readClipboard, () => manager.readClipboardUrl())
  handle(IP.writeClipboard, (text: string) => clipboard.writeText(text))

  handle(IP.chooseDir, async (current?: string, title?: string, buttonLabel?: string) => {
    const win = getWindow()
    const result = await dialog.showOpenDialog(win!, {
      title: title || 'Choose download folder',
      buttonLabel,
      defaultPath: current || manager.settings().downloadDir,
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0] || null
  })

  handle(IP.chooseTorrent, async () => {
    const win = getWindow()
    const result = await dialog.showOpenDialog(win!, {
      title: 'Open torrent file',
      properties: ['openFile'],
      filters: [
        { name: 'Torrent files', extensions: ['torrent'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return result.canceled ? null : result.filePaths[0] || null
  })

  handle(IP.chooseCookies, async () => {
    const win = getWindow()
    const result = await dialog.showOpenDialog(win!, {
      title: 'Select a cookies.txt file',
      properties: ['openFile'],
      filters: [
        { name: 'Cookies file', extensions: ['txt'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return result.canceled ? null : result.filePaths[0] || null
  })

  handle(IP.chooseFile, async () => {
    const win = getWindow()
    const result = await dialog.showOpenDialog(win!, {
      title: 'Choose a file to upload',
      properties: ['openFile'],
      filters: [{ name: 'All files', extensions: ['*'] }]
    })
    return result.canceled ? null : result.filePaths[0] || null
  })

  handle(IP.exportSettings, async () => {
    const win = getWindow()
    const result = await dialog.showSaveDialog(win!, {
      title: 'Export Pulse settings',
      defaultPath: 'pulse-settings.json',
      filters: [{ name: 'JSON files', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return false
    const payload = buildSettingsExportPayload(manager.settings())
    await writeFile(result.filePath, JSON.stringify(payload, null, 2), 'utf8')
    return true
  })

  handle(IP.importSettings, async () => {
    const win = getWindow()
    const result = await dialog.showOpenDialog(win!, {
      title: 'Import Pulse settings',
      properties: ['openFile'],
      filters: [{ name: 'JSON files', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePaths[0]) return null
    const parsed = JSON.parse(await readFile(result.filePaths[0], 'utf8')) as { format?: string; settings?: Record<string, unknown> }
    if (parsed.format !== 'pulse-settings' || !parsed.settings || typeof parsed.settings !== 'object') {
      throw new Error('This is not a valid Pulse settings file.')
    }
    // Strict allowlist: never import executable paths (ytDlpPath, ffmpegPath), credential files,
    // GitHub tokens, or destination directories from untrusted JSON.
    const settings = manager.updateSettings(pickImportableSettings(parsed.settings))
    let saved = true
    try {
      browser.onSettings(settings)
      await mcp.onSettings(settings)
    } finally {
      saved = await manager.persistSettings()
    }
    if (!saved) throw new Error('Settings could not be saved on this device.')
    return settings
  })

  handle(IP.revealDir, (dir: string) => manager.revealDir(dir))

  handle(IP.openExternal, async (url: string) => {
    if (!/^(https?:|mailto:)/i.test(url)) throw new Error('Blocked external URL')
    await shell.openExternal(url)
  })

  handleQuiet(IP.checkUpdate, () => updater.check(manager.settings().githubToken))

  handleQuiet(IP.downloadUpdate, (info: UpdateInfo) =>
    updater.download(info, (received, total) => send({ type: 'update:progress', received, total }))
  )

  handleQuiet(IP.installUpdate, async () => {
    // The installer replaces files as soon as the app exits. Persist the latest
    // settings before spawning it so an update can never roll them back.
    if (!(await manager.persistSettings())) {
      throw new Error('Settings could not be saved before the update.')
    }
    await updater.install()
  })

  handleQuiet(IP.revealUpdate, () => updater.reveal())

  handleQuiet(IP.resumeWithUrl, (id: string, url: string) => manager.resumeWithUrl(id, url))

  handleQuiet(IP.browserStatus, () => browser.status())

  handleQuiet(IP.browserPromptTasks, () => browser.promptTasks())

  handleQuiet(IP.browserPromptAction, (action: BrowserPromptAction, ids: unknown, queueId: unknown) => {
    const list = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
    return browser.promptAction(action, list, typeof queueId === 'string' ? queueId : undefined)
  })

  ipcMain.on(IP.browserPromptResize, (_event, height: unknown) => {
    if (typeof height === 'number' && Number.isFinite(height)) browser.promptResize(height)
  })

  handleQuiet(IP.networkAdapters, () => listNetworkAdaptersDetailed())
  handleQuiet(IP.bindingStatus, () => probeDeviceBinding())
  handleQuiet(IP.vpnStatus, async (force: unknown) => {
    const adapters = await listNetworkAdaptersDetailed().catch(() => [])
    const tunnelSet = new Set(adapters.filter((a) => a.virtualTunnel).map((a) => a.device))
    const descriptions = new Map<string, string>()
    for (const a of adapters) {
      if (a.description) descriptions.set(a.device, a.description)
    }
    return detectVpnStatus(manager.settings().vpnMultiNetworkPolicy, {
      force: force === true,
      knownTunnelInterfaces: tunnelSet,
      adapterDescriptions: descriptions
    })
  })
  handle(IP.resetLaneUsage, async (laneId: unknown, period?: unknown) => {
    if (typeof laneId !== 'string' || !laneId.trim()) return manager.settings()
    const validPeriod =
      period === 'daily' || period === 'weekly' || period === 'monthly' ? period : 'monthly'
    const settings = manager.resetLaneUsage(laneId.trim(), validPeriod)
    if (!(await manager.persistSettings())) {
      throw new Error('Settings could not be saved on this device.')
    }
    return settings
  })
  handle(IP.testNetworkLanes, (draft: unknown) => {
    const resolved = resolveLaneTestDraft(manager.settings(), draft)
    return testNetworkLanes(resolved, { laneQuota: manager.laneQuotaLedger() })
  })

  // Operating system catalog.
  handleQuiet(IP.osCatalog, (force: unknown) => getOsCatalog(force === true))

  handle(IP.openExtensionFolder, () => browser.openFolder())

  handle(IP.openFirefoxExtensionFolder, () => browser.openFirefoxFolder())

  // Pulse Share (LocalSend-compatible LAN transfer). sendFiles runs in the
  // background; progress and failures arrive through share:state events.
  handleQuiet(IP.shareState, () => share.state())

  handleQuiet(IP.shareDiscover, () => share.discover())

  handleQuiet(IP.shareProbe, (ip: unknown) => share.probeIp(typeof ip === 'string' ? ip : ''))

  handleQuiet(IP.shareRespond, (promptId: unknown, accept: unknown) =>
    share.respond(typeof promptId === 'string' ? promptId : '', accept === true)
  )

  handle(IP.shareChooseFiles, async () => {
    const win = getWindow()
    const result = await dialog.showOpenDialog(win!, {
      title: 'Choose files to send',
      properties: ['openFile', 'multiSelections']
    })
    if (result.canceled || !result.filePaths.length) return []
    return statPickedFiles(result.filePaths)
  })

  handle(IP.shareSend, async (deviceId: unknown, paths: unknown) => {
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : []
    const id = typeof deviceId === 'string' ? deviceId : ''
    if (!id || !list.length) throw new Error('Choose a device and at least one file.')
    void share.sendFiles(id, list).catch((err) => {
      manager.toast('error', (err as Error)?.message || String(err))
    })
  })

  handle(IP.shareSendSync, async (deviceId: unknown, taskId: unknown) => {
    const id = typeof deviceId === 'string' ? deviceId : ''
    const downloadId = typeof taskId === 'string' ? taskId : ''
    if (!id || !downloadId) throw new Error('Choose a device and a download to continue.')
    const bundle = await manager.preparePulseSyncBundle(
      downloadId,
      join(app.getPath('userData'), 'pulse-sync-out')
    )
    const bundleDir = dirname(bundle.path)
    void share
      .sendFiles(id, [bundle.path], { cleanupPaths: [bundleDir] })
      .catch(async (err) => {
        await rm(bundleDir, { recursive: true, force: true }).catch(() => undefined)
        manager.toast('error', (err as Error)?.message || String(err))
      })
  })

  handleQuiet(IP.shareCancel, (transferId: unknown) => {
    if (typeof transferId === 'string') share.cancelTransfer(transferId)
  })

  handleQuiet(IP.shareSetAlias, (alias: unknown) => {
    share.setAlias(typeof alias === 'string' ? alias : '')
  })

  handle(IP.shareOpen, async (path: unknown) => {
    const target = typeof path === 'string' ? path : ''
    if (!target) throw new Error('Nothing to open.')
    const error = await shell.openPath(target)
    if (error) throw new Error(error)
  })

  handle(IP.shareOpenFolder, async () => {
    const dir = await share.receivedDir()
    const error = await shell.openPath(dir)
    if (error) throw new Error(error)
  })

  handle(IP.windowControl, (action: 'minimize' | 'maximize' | 'close') => {
    const win = getWindow()
    if (!win) return
    if (action === 'minimize') win.minimize()
    else if (action === 'maximize') {
      if (win.isMaximized()) win.unmaximize()
      else win.maximize()
    } else win.close()
  })
}
