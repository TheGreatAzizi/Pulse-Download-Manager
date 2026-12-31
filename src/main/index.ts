import { app, BrowserWindow, Menu, clipboard, nativeTheme, powerMonitor, shell, Tray, nativeImage } from 'electron'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { app as electronApp } from 'electron'
import { Store } from './store'
import { UsageStore } from './usage'
import { DownloadManager } from './manager'
import { BrowserBridge } from './browserBridge'
import { BrowserPromptWindow } from './browserPrompt'
import { registerIpc } from './ipc'
import { PulseShare } from './share'
import { applyLaunchAtStartup } from './autostart'
import { configureProxy } from './proxy'
import { registerMediaProtocol, registerMediaScheme } from './media'
import { McpService } from './mcp/service'
import { createMcpManager } from './mcp/wiring'
import { resolveMcpBridgePath } from './mcp/config'
import { IP } from '@shared/ipc'
import type { MainEvent } from '@shared/types'
import { isLocalUrl, scanClipboardUrls } from '@shared/urls'

let mainWindow: BrowserWindow | null = null
let manager: DownloadManager
let store: Store
let browserBridge: BrowserBridge | null = null
let shareService: PulseShare | null = null
let mcpService: McpService | null = null
let browserPrompt: BrowserPromptWindow | null = null
let clipboardTimer: NodeJS.Timeout | null = null
let lastClipboard = ''
let tray: Tray | null = null
let launchHidden = false

// Windows reads the taskbar name and icon from the AppUserModelID at process
// start. Setting these before `ready` is what makes the taskbar show "Pulse"
// and the Pulse icon instead of Electron's defaults. The explicit userData
// path keeps existing profiles at %APPDATA%\pulse-download-manager.
electronApp.setName('Pulse')
electronApp.setAppUserModelId('com.pulse.downloadmanager.app')
electronApp.setPath(
  'userData',
  join(electronApp.getPath('appData'), 'pulse-download-manager')
)
registerMediaScheme()

const gotLock = electronApp.requestSingleInstanceLock()
if (!gotLock) {
  electronApp.quit()
}
function send(event: MainEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (event.type === 'navigate') {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
    mainWindow.webContents.send(IP.event, event)
  }
}

/**
 * Early development builds could leave an "Electron.lnk" in the Start Menu
 * that points at node_modules\electron\dist\electron.exe but carries Pulse's
 * AppUserModelID. Windows then uses that shortcut's name and Electron icon for
 * the taskbar button, even when the packaged Pulse.exe is running.
 */
function removeStaleElectronShortcut(): void {
  if (process.platform !== 'win32') return
  const programs = join(
    electronApp.getPath('appData'),
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs'
  )
  const aumids = ['com.pulse.downloadmanager', 'com.pulse.downloadmanager.app'].map((id) =>
    Buffer.from(id, 'utf16le')
  )
  const electronExe = Buffer.from('electron.exe', 'utf16le')
  for (const name of ['Electron.lnk', 'Pulse.lnk']) {
    const file = join(programs, name)
    try {
      if (!existsSync(file)) continue
      const data = readFileSync(file)
      if (aumids.some((id) => data.includes(id)) && data.includes(electronExe)) {
        unlinkSync(file)
      }
    } catch {
      /* The shortcut may be locked; the window icon still applies. */
    }
  }
}

function appIconPath(): string {
  return electronApp.isPackaged
    ? join(process.resourcesPath, process.platform === 'win32' ? 'icon.ico' : 'icon.png')
    : join(__dirname, '../../resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png')
}

function createWindow(): void {
  const darkTheme =
    store?.settings.theme === 'dark' ||
    (store?.settings.theme !== 'light' && nativeTheme.shouldUseDarkColors)
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 1040,
    minHeight: 640,
    show: false,
    frame: false,
    backgroundColor: darkTheme ? '#0a0c12' : '#f4f6fb',
    title: 'Pulse',
    icon: appIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
      backgroundThrottling: false
    }
  })

  if (process.platform === 'win32') {
    // The taskbar button keeps its own app details. Without this, Windows can
    // fall back to Electron's name/icon even though the window icon is Pulse.
    mainWindow.setAppDetails({
      appId: 'com.pulse.downloadmanager.app',
      appIconPath: appIconPath(),
      appIconIndex: 0,
      relaunchCommand: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
      relaunchDisplayName: 'Pulse'
    })
  }

  mainWindow.once('ready-to-show', () => {
    if (launchHidden) {
      launchHidden = false
      return
    }
    mainWindow?.show()
  })

  mainWindow.on('maximize', () => send({ type: 'window:state', maximized: true }))
  mainWindow.on('unmaximize', () => send({ type: 'window:state', maximized: false }))

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    if (url.startsWith('file://')) return
    event.preventDefault()
    if (/^https?:/i.test(url)) void shell.openExternal(url)
  })

  // Keep useful keyboard shortcuts even though the native menu is hidden.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const ctrl = input.control || input.meta
    if (input.key === 'F12' || (ctrl && input.shift && input.key.toLowerCase() === 'i')) {
      mainWindow?.webContents.toggleDevTools()
      event.preventDefault()
    }
    if (ctrl && input.key.toLowerCase() === 'r' && input.shift) {
      mainWindow?.webContents.reload()
      event.preventDefault()
    }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function startClipboardWatcher(): void {
  if (clipboardTimer) clearInterval(clipboardTimer)
  clipboardTimer = setInterval(async () => {
    if (!manager.settings().clipboardWatch) return
    const text = (await clipboard.readText()).trim()
    if (!text || text === lastClipboard) return
    lastClipboard = text
    const scan = scanClipboardUrls(text)
    if (scan.direct.length >= 2) {
      send({ type: 'clipboard:batch', urls: scan.urls })
      return
    }
    if (scan.direct.length === 1) {
      send({ type: 'clipboard:url', url: scan.direct[0] })
      return
    }
    if (scan.urls.length === 1 && !isLocalUrl(scan.urls[0])) {
      send({ type: 'clipboard:url', url: scan.urls[0] })
    }
  }, 1600)
}

function createTray(): void {
  const image = nativeImage.createFromPath(appIconPath())
  tray = new Tray(image.resize({ width: 24, height: 24 }))

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show Pulse',
      click: () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore()
          mainWindow.show()
          mainWindow.focus()
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        electronApp.quit()
      }
    }
  ])

  tray.setToolTip('Pulse Download Manager')
  tray.setContextMenu(contextMenu)
  tray.on('click', () => {
    if (mainWindow?.isVisible()) {
      mainWindow.hide()
    } else {
      mainWindow?.show()
      mainWindow?.focus()
    }
  })
}

async function bootstrap(): Promise<void> {
  await electronApp.whenReady()
  Menu.setApplicationMenu(null)

  store = new Store()
  await store.load()
  const usage = new UsageStore()
  await usage.load()
  configureProxy(store.settings.proxy)
  nativeTheme.themeSource = store.settings.theme
  launchHidden = store.settings.startMinimized && process.argv.includes('--hidden')
  // Reconcile the OS login item with the persisted setting before the UI can
  // show or change it. A saved "off" choice must remove a stale Run entry.
  await applyLaunchAtStartup(store.settings.launchAtStartup, store.settings.startMinimized)

  manager = new DownloadManager({ store, usage, emit: send })
  await manager.init()
  powerMonitor.on('resume', () => {
    manager?.onSystemResume()
  })
  registerMediaProtocol(manager)

  shareService = new PulseShare({
    dir: join(electronApp.getPath('userData')),
    downloadsDir: () => join(manager.settings().downloadDir, 'PulseShared'),
    emit: (state) => send({ type: 'share:state', state }),
    notify: (level, message) => manager.toast(level, message),
    onPulseSyncBundle: async (path, peerAlias) => {
      await manager.importPulseSyncBundle(path, peerAlias)
    },
    bringToFront: () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
      }
    }
  })
  await shareService.init()

  browserPrompt = new BrowserPromptWindow({
    manager,
    getTheme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
    iconPath: appIconPath
  })

  browserBridge = new BrowserBridge(
    {
      manager,
      getWindow: () => mainWindow,
      onStatus: (status) => send({ type: 'browser:status', status }),
      onAdded: (tasks) => browserPrompt?.show(tasks)
    },
    store.settings.browserIntegration
  )

  const mcp = new McpService({
    manager: createMcpManager(manager),
    getSettings: () => store.settings,
    appInfo: { name: 'Pulse', version: electronApp.getVersion(), platform: process.platform },
    browserStatus: () => {
      const status = browserBridge?.status()
      return { enabled: status?.enabled ?? false, running: status?.running ?? false }
    },
    getExecutablePath: () => process.execPath,
    getBridgePath: () =>
      resolveMcpBridgePath(
        electronApp.isPackaged,
        process.resourcesPath,
        electronApp.getAppPath()
      ),
    onError: (message) => console.error(message)
  })
  mcpService = mcp
  try {
    await mcp.onSettings(store.settings)
  } catch {
    console.error('MCP service error.')
  }

  registerIpc(manager, () => mainWindow, {
    status: () => browserBridge!.status(),
    openFolder: () => browserBridge!.openFolder(),
    openFirefoxFolder: () => browserBridge!.openFirefoxFolder(),
    onSettings: (settings) => {
      void browserBridge?.setEnabled(settings.browserIntegration)
    },
    promptTasks: () => browserPrompt?.pending() ?? [],
    promptAction: (action, ids, queueId) =>
      browserPrompt?.resolve(action, ids, queueId) ?? Promise.resolve({ ok: true, count: 0 }),
    promptResize: (height) => browserPrompt?.resize(height)
  }, shareService, mcp)
  void browserBridge.start()
  removeStaleElectronShortcut()
  createWindow()
  nativeTheme.on('updated', () => {
    const theme = store?.settings.theme
    if (theme !== 'system') return
    mainWindow?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0a0c12' : '#f4f6fb')
  })
  createTray()
  startClipboardWatcher()

  electronApp.on('second-instance', (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
    const url = argv.find((a) => /^(https?:\/\/|magnet:)/i.test(a))
    if (url) setTimeout(() => send({ type: 'open-add', url }), 800)
  })

  electronApp.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}

electronApp.on('window-all-closed', () => {
  // Keep app running for tray on Windows/Linux
  if (process.platform !== 'darwin') {
    mainWindow?.hide()
  }
})

let quitting = false
electronApp.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  if (clipboardTimer) clearInterval(clipboardTimer)
  browserBridge?.dispose()
  browserPrompt?.dispose()
  void (async () => {
    try {
      await shareService?.stop().catch(() => undefined)
      await mcpService?.stop().catch(() => undefined)
      await manager?.shutdown()
    } finally {
      electronApp.exit(0)
    }
  })()
})

process.on('uncaughtException', (err) => {
  console.error('[main] uncaught exception:', err)
})

if (gotLock) void bootstrap()
