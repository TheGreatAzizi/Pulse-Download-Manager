import { BrowserWindow, app, clipboard, dialog, ipcMain, shell } from 'electron'
import { statfs } from 'node:fs/promises'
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
  MainEvent,
  Settings,
  UpdateInfo
} from '@shared/types'
import { IP } from '@shared/ipc'
import type { DownloadManager } from './manager'
import { isAutoStartSupported } from './autostart'
import { listNetworkAdapters } from './network'
import { getGithubRepo, searchGithubRepos } from './github'
import { getMangaChapterPages, getMangaDetails, mangaSources, searchManga } from './manga'
import * as updater from './updater'

interface BrowserIpc {
  status: () => BrowserStatus
  openFolder: () => Promise<void>
  onSettings: (settings: Settings) => void
  promptTasks: () => DownloadTask[]
  promptAction: (
    action: BrowserPromptAction,
    ids: string[],
    queueId?: string
  ) => Promise<BrowserPromptResult>
  promptResize: (height: number) => void
}

export function registerIpc(
  manager: DownloadManager,
  getWindow: () => BrowserWindow | null,
  browser: BrowserIpc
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

  handle(IP.probe, (url: string, headers?: Record<string, string>) => manager.probe(url, headers))

  handle(IP.probeYoutube, (url: string, headers?: Record<string, string>) =>
    manager.youtube.probe(url, headers)
  )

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

  handle(IP.retry, (id: string) => manager.retry(id))

  handle(IP.reveal, (id: string) => manager.reveal(id))

  handle(IP.open, (id: string) => manager.open(id))

  handle(IP.clearCompleted, () => manager.clearCompleted())

  handle(IP.updateSettings, (patch: Partial<Settings>) => {
    const settings = manager.updateSettings(patch)
    browser.onSettings(settings)
    return settings
  })

  handle(IP.setSpeedLimit, (bytes: number) => manager.setSpeedLimit(bytes))

  handle(IP.installYtDlp, () => manager.installYtdlp())

  handle(IP.checkYtdlpUpdate, () => manager.checkYtdlpUpdate())

  handle(IP.rescanTools, () => manager.rescanTools())

  handle(IP.githubSearch, (query: string, page?: number) =>
    searchGithubRepos(manager.settings().githubToken, query, page)
  )

  handle(IP.githubRepo, (fullName: string) =>
    getGithubRepo(manager.settings().githubToken, fullName)
  )

  handle(IP.mangaSources, () => mangaSources())

  handle(IP.mangaSearch, (source: 'mangadex' | 'asura', query: string, page?: number) => searchManga(source, query, page))

  handle(IP.mangaDetails, (source: 'mangadex' | 'asura', id: string, language?: string, offset?: number) =>
    getMangaDetails(source, id, language, offset)
  )

  handle(IP.mangaChapterPages, (source: 'mangadex' | 'asura', chapterId: string) => getMangaChapterPages(source, chapterId))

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

  handle(IP.revealDir, (dir: string) => manager.revealDir(dir))

  handle(IP.openExternal, async (url: string) => {
    if (!/^(https?:|mailto:)/i.test(url)) throw new Error('Blocked external URL')
    await shell.openExternal(url)
  })

  handleQuiet(IP.checkUpdate, () => updater.check(manager.settings().githubToken))

  handleQuiet(IP.downloadUpdate, (info: UpdateInfo) =>
    updater.download(info, (received, total) => send({ type: 'update:progress', received, total }))
  )

  handleQuiet(IP.installUpdate, () => updater.install())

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

  handleQuiet(IP.networkAdapters, () => listNetworkAdapters())

  handle(IP.openExtensionFolder, () => browser.openFolder())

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
