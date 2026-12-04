import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import type {
  BrowserPromptAction,
  BrowserPromptResult,
  DownloadTask,
  MainEvent
} from '@shared/types'
import { IP } from '@shared/ipc'
import type { DownloadManager } from './manager'

const WIDTH = 560
const MIN_HEIGHT = 280
const MAX_HEIGHT = 720

interface PromptOptions {
  manager: DownloadManager
  getTheme: () => 'light' | 'dark'
  iconPath: () => string
}

/**
 * A small always-on-top window that asks what to do with downloads sent by the
 * browser extension. It is deliberately separate from the main window so the
 * user does not have to open Pulse to answer the prompt.
 */
export class BrowserPromptWindow {
  private readonly manager: DownloadManager
  private readonly getTheme: () => 'light' | 'dark'
  private readonly iconPath: () => string
  private win: BrowserWindow | null = null
  private tasks: DownloadTask[] = []
  private shown = false
  private showTimer: NodeJS.Timeout | null = null

  constructor(options: PromptOptions) {
    this.manager = options.manager
    this.getTheme = options.getTheme
    this.iconPath = options.iconPath
  }

  /** Tasks that still need a decision. */
  pending(): DownloadTask[] {
    this.tasks = this.tasks.filter((task) => {
      const current = this.manager.get(task.id)
      return current?.status === 'paused'
    })
    return this.tasks.slice()
  }

  show(tasks: DownloadTask[]): void {
    const known = new Set(this.pending().map((task) => task.id))
    const fresh = tasks.filter((task) => {
      if (known.has(task.id)) return false
      const current = this.manager.get(task.id)
      return current?.status === 'paused'
    })
    if (!fresh.length) {
      if (this.win && this.shown) this.reveal()
      return
    }
    this.tasks = [...this.pending(), ...fresh]
    if (!this.win) {
      this.create()
      return
    }
    this.send()
    if (this.shown) this.reveal()
  }

  async resolve(
    action: BrowserPromptAction,
    ids: string[],
    queueId?: string
  ): Promise<BrowserPromptResult> {
    const wanted = new Set(ids)
    const targets = this.pending().filter((task) => wanted.has(task.id))
    if (!targets.length) {
      this.send()
      return { ok: true, count: 0 }
    }
    const targetIds = targets.map((task) => task.id)
    let count = 0
    try {
      if (action === 'now') count = this.manager.startTasksNow(targetIds)
      else if (action === 'queue') count = this.manager.queueTasksLater(targetIds, queueId)
      else if (action === 'cancel') count = await this.manager.removeTasks(targetIds, false)
      else count = targetIds.length
    } catch (err) {
      return { ok: false, count: 0, error: (err as Error).message || 'Could not complete the action.' }
    }
    const handled = new Set(targetIds)
    this.tasks = this.tasks.filter((task) => !handled.has(task.id))
    if (this.tasks.length) {
      this.send()
    } else {
      this.closeSoon()
    }
    return { ok: true, count }
  }

  resize(height: number): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    const next = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(height)))
    const [width, current] = win.getContentSize()
    if (width !== WIDTH || current !== next) win.setContentSize(WIDTH, next)
    if (!this.shown) {
      // The renderer has measured its real content, so show the finished
      // prompt instead of flashing an empty window at the initial size.
      this.shown = true
      this.clearShowTimer()
      this.center()
      this.reveal()
      return
    }
    this.keepOnScreen()
  }

  close(): void {
    const win = this.win
    this.win = null
    this.tasks = []
    this.shown = false
    this.clearShowTimer()
    if (win && !win.isDestroyed()) win.close()
  }

  /**
   * Lets the action's IPC reply reach the renderer before the window closes,
   * and keeps the prompt open if another download arrives in the meantime.
   */
  private closeSoon(): void {
    const win = this.win
    if (!win) return
    const timer = setTimeout(() => {
      if (this.win !== win || this.tasks.length) return
      this.close()
    }, 150)
    timer.unref?.()
  }

  dispose(): void {
    const win = this.win
    this.win = null
    this.tasks = []
    this.shown = false
    this.clearShowTimer()
    if (win && !win.isDestroyed()) win.destroy()
  }

  private create(): void {
    const win = new BrowserWindow({
      width: WIDTH,
      height: 430,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: false,
      roundedCorners: true,
      title: 'Pulse',
      icon: this.iconPath(),
      backgroundColor: this.getTheme() === 'dark' ? '#0d1017' : '#ffffff',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
        webSecurity: true,
        backgroundThrottling: false
      }
    })
    this.win = win
    this.shown = false
    win.setMenuBarVisibility(false)

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const area = display.workArea
    win.setPosition(
      Math.round(area.x + (area.width - WIDTH) / 2),
      Math.round(area.y + (area.height - 430) / 2)
    )

    win.once('ready-to-show', () => {
      if (this.win === win) this.send()
    })
    win.webContents.on('did-finish-load', () => {
      if (this.win === win) this.send()
    })

    // Safety net for a renderer that never reports its content height.
    this.clearShowTimer()
    this.showTimer = setTimeout(() => {
      this.showTimer = null
      if (this.win !== win || this.shown) return
      this.shown = true
      this.center()
      this.reveal()
    }, 1200)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event, url) => {
      const devUrl = process.env['ELECTRON_RENDERER_URL']
      if (devUrl && url.startsWith(devUrl)) return
      if (url.startsWith('file://')) return
      event.preventDefault()
    })
    win.on('closed', () => {
      if (this.win !== win) return
      this.win = null
      this.tasks = []
      this.shown = false
      this.clearShowTimer()
    })

    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl) {
      const url = new URL(devUrl)
      url.hash = 'browser-prompt'
      void win.loadURL(url.toString())
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'browser-prompt' })
    }
  }

  private send(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    const event: MainEvent = { type: 'browser:prompt', tasks: this.tasks }
    win.webContents.send(IP.event, event)
  }

  private clearShowTimer(): void {
    if (!this.showTimer) return
    clearTimeout(this.showTimer)
    this.showTimer = null
  }

  private center(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    const bounds = win.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    win.setPosition(
      Math.round(area.x + (area.width - bounds.width) / 2),
      Math.round(area.y + (area.height - bounds.height) / 2)
    )
  }

  private reveal(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  private keepOnScreen(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    const bounds = win.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width))
    const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height))
    if (x !== bounds.x || y !== bounds.y) win.setPosition(x, y)
  }
}
