import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUp,
  Asterisk,
  Check,
  ChevronDown,
  ClipboardPaste,
  Clock,
  ExternalLink,
  File as FileIcon,
  FileUp,
  Film,
  Folder,
  FolderOpen,
  Globe,
  GraduationCap,
  KeyRound,
  Link2,
  List,
  ListChecks,
  ListPlus,
  Loader2,
  Magnet,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Upload,
  Video as Youtube,
  X,
  Zap
} from 'lucide-react'
import type {
  FtpConnectInput,
  FtpEntry,
  LocalDirEntry,
  LmsProbeResult,
  ProbeResult,
  YoutubeFormatOption,
  YoutubeProbe
} from '@shared/types'
import { DEFAULT_QUEUE_ID } from '@shared/queues'
import {
  MAX_BATCH_URLS,
  expandUrlPattern,
  isDirectBatchUrl,
  isLmsPageUrl,
  manifestKind,
  type LmsSiteMatcher,
  type UrlPatternKind
} from '@shared/urls'
import { useApp } from '../state'
import { queueCopy } from '../queueI18n'
import { Modal } from './Modal'
import { cleanIpcError, cn, formatBytes, formatDuration, hostOf } from '../lib/format'

type Tab = 'link' | 'video' | 'vod' | 'torrent' | 'batch' | 'ftp'
type BatchMode = 'list' | 'pattern'

interface BatchParsed {
  entered: number
  valid: string[]
  invalid: number
  duplicates: number
}

/** Split a pasted list into unique direct links, counting invalid and duplicate lines. */
function parseBatch(text: string): BatchParsed {
  const seen = new Set<string>()
  const valid: string[] = []
  let entered = 0
  let invalid = 0
  let duplicates = 0
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim()
    if (!value) continue
    entered++
    if (seen.has(value)) {
      duplicates++
      continue
    }
    seen.add(value)
    if (isDirectBatchUrl(value)) valid.push(value)
    else invalid++
  }
  return { entered, valid, invalid, duplicates }
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

function splitRemoteFile(value: string): { parent: string; name: string } {
  const path = (value || '').replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  if (path === '/') return { parent: '/', name: '' }
  const index = path.lastIndexOf('/')
  return {
    parent: index <= 0 ? '/' : path.slice(0, index),
    name: path.slice(index + 1)
  }
}

function joinRemotePath(dir: string, name: string): string {
  const base = (dir || '/').replace(/\\/g, '/').replace(/\/+$/, '')
  return `${base}/${name}`.replace(/\/{2,}/g, '/')
}

function formatListingDate(value?: number): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Format a Date for <input type="datetime-local"> in the user's local timezone. */
function localDateTimeInput(date: Date): string {
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function sanitizeLmsName(value: string): string {
  return String(value || '')
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, '-')
    .trim()
}

/** Default course video name, matching the main process `<title>_<quality>` rule. */
function lmsDefaultName(title: string, qualityLabel: string): string {
  const base = sanitizeLmsName(title) || 'course-video'
  const suffix = sanitizeLmsName(qualityLabel) || 'video'
  return `${base}_${suffix}`
}

function videoIdFrom(url: string): string | undefined {
  try {
    const u = new URL(url)
    if (u.hostname.includes('youtu.be')) return u.pathname.slice(1) || undefined
    const v = u.searchParams.get('v')
    if (v) return v
    const parts = u.pathname.split('/').filter(Boolean)
    const idx = parts.findIndex((p) => ['shorts', 'embed', 'live'].includes(p))
    if (idx >= 0) return parts[idx + 1]
    return undefined
  } catch {
    return undefined
  }
}

export function AddDownloadModal(): React.JSX.Element {
  const {
    addOpen,
    closeAdd,
    addInitial,
    t,
    settings,
    lang,
    pushToast,
    setSelectedId,
    setView,
    tasks,
    openSettings
  } = useApp()
  const copy = queueCopy[lang]

  const [tab, setTab] = useState<Tab>('link')
  const [url, setUrl] = useState('')
  const [magnet, setMagnet] = useState('')
  const [dir, setDir] = useState(settings.downloadDir)
  const [queueId, setQueueId] = useState(settings.defaultQueueId)
  const [scheduleDate, setScheduleDate] = useState('')
  const [fileName, setFileName] = useState('')
  const [probe, setProbe] = useState<ProbeResult | null>(null)
  const [lms, setLms] = useState<LmsProbeResult | null>(null)
  const [lmsSites, setLmsSites] = useState<LmsSiteMatcher[]>([])
  const [lmsQuality, setLmsQuality] = useState('')
  const [lmsNameEdited, setLmsNameEdited] = useState(false)
  const [yt, setYt] = useState<YoutubeProbe | null>(null)
  const [selectedFormat, setSelectedFormat] = useState('best')
  const [analyzing, setAnalyzing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connections, setConnections] = useState(settings.connections)
  const [advanced, setAdvanced] = useState(false)
  const [referer, setReferer] = useState('')
  const [ua, setUa] = useState('')
  const [cookie, setCookie] = useState('')
  const [subtitles, setSubtitles] = useState(false)
  const [embedThumb, setEmbedThumb] = useState(false)
  const [torrentPath, setTorrentPath] = useState<string | null>(null)
  const [torrentData, setTorrentData] = useState<string | null>(null)
  const [torrentName, setTorrentName] = useState('')
  const [sequential, setSequential] = useState(true)
  const [dragOver, setDragOver] = useState(false)
  const [batchText, setBatchText] = useState('')
  const [batchMode, setBatchMode] = useState<BatchMode>('list')
  const [patternUrl, setPatternUrl] = useState('')
  const [patternKind, setPatternKind] = useState<UrlPatternKind>('numbers')
  const [patternFrom, setPatternFrom] = useState('1')
  const [patternTo, setPatternTo] = useState('10')
  const [patternStep, setPatternStep] = useState('1')
  const [patternDigits, setPatternDigits] = useState('1')
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)
  const [ftpMode, setFtpMode] = useState<'download' | 'upload'>('download')
  const [ftpHost, setFtpHost] = useState('')
  const [ftpPort, setFtpPort] = useState('21')
  const [ftpSecure, setFtpSecure] = useState(false)
  const [ftpUser, setFtpUser] = useState('')
  const [ftpPass, setFtpPass] = useState('')
  const [ftpConnected, setFtpConnected] = useState(false)
  const [ftpRemotePath, setFtpRemotePath] = useState('/')
  const [ftpRemoteParent, setFtpRemoteParent] = useState<string | null>(null)
  const [ftpRemoteEntries, setFtpRemoteEntries] = useState<FtpEntry[] | null>(null)
  const [ftpRemoteSelected, setFtpRemoteSelected] = useState<FtpEntry | null>(null)
  const [ftpRemoteLoading, setFtpRemoteLoading] = useState(false)
  const [ftpLocalPath, setFtpLocalPath] = useState(settings.downloadDir)
  const [ftpLocalParent, setFtpLocalParent] = useState<string | null>(null)
  const [ftpLocalEntries, setFtpLocalEntries] = useState<LocalDirEntry[] | null>(null)
  const [ftpLocalSelected, setFtpLocalSelected] = useState<LocalDirEntry | null>(null)
  const [ftpLocalLoading, setFtpLocalLoading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const skipAuto = useRef(false)

  const batchParsed = useMemo(() => parseBatch(batchText), [batchText])
  const patternResult = useMemo(() => {
    const step = /^\d+$/.test(patternStep.trim()) ? Number.parseInt(patternStep.trim(), 10) : Number.NaN
    const padding = /^\d+$/.test(patternDigits.trim()) ? Number.parseInt(patternDigits.trim(), 10) : Number.NaN
    return expandUrlPattern({
      pattern: patternUrl,
      kind: patternKind,
      from: patternFrom,
      to: patternTo,
      step,
      padding,
      limit: MAX_BATCH_URLS
    })
  }, [patternUrl, patternKind, patternFrom, patternTo, patternStep, patternDigits])
  const activeBatchUrls = batchMode === 'pattern' ? (patternResult.ok ? patternResult.urls : []) : batchParsed.valid
  const patternErrorText = patternResult.error
    ? patternResult.error === 'tooMany'
      ? t.add.batch.patternErrors.tooMany
          .replace('{count}', String(patternResult.count))
          .replace('{limit}', String(MAX_BATCH_URLS))
      : t.add.batch.patternErrors[patternResult.error]
    : null

  const requestClose = (): void => {
    if (busy) return
    closeAdd()
  }

  const loadLmsSites = async (): Promise<LmsSiteMatcher[]> => {
    try {
      const profiles = await window.pulse.lmsProfiles()
      const sites: LmsSiteMatcher[] = profiles.map((profile) => ({
        id: profile.id,
        origins: profile.origins,
        pagePattern: profile.pagePattern
      }))
      setLmsSites(sites)
      return sites
    } catch {
      return lmsSites
    }
  }

  useEffect(() => {
    if (!addOpen) return
    setLmsSites([])
    void loadLmsSites()
    setError(null)
    setProbe(null)
    setLms(null)
    setLmsQuality('')
    setLmsNameEdited(false)
    setYt(null)
    setBusy(false)
    setAnalyzing(false)
    setFileName('')
    setScheduleDate('')
    setAdvanced(false)
    setReferer('')
    setUa('')
    setCookie('')
    setSubtitles(false)
    setEmbedThumb(false)
    setTorrentPath(null)
    setTorrentData(null)
    setTorrentName('')
    setSequential(true)
    setBatchText(addInitial?.batchUrls?.join('\n') || '')
    setBatchMode('list')
    setPatternUrl('')
    setPatternKind('numbers')
    setPatternFrom('1')
    setPatternTo('10')
    setPatternStep('1')
    setPatternDigits('1')
    setBatchProgress(null)
    setFtpMode('download')
    setFtpHost('')
    setFtpPort('21')
    setFtpSecure(false)
    setFtpUser('')
    setFtpPass('')
    setFtpConnected(false)
    setFtpRemotePath('/')
    setFtpRemoteParent(null)
    setFtpRemoteEntries(null)
    setFtpRemoteSelected(null)
    setFtpRemoteLoading(false)
    setFtpLocalPath(settings.downloadDir)
    setFtpLocalParent(null)
    setFtpLocalSelected(null)
    setFtpLocalLoading(false)
    setDir(settings.downloadDir)
    setQueueId(settings.defaultQueueId)
    setConnections(settings.connections)
    const initialUrl = addInitial?.url || ''
    const isMagnet = /^magnet:/i.test(initialUrl)
    const manifest = manifestKind(initialUrl)
    const nextTab: Tab =
      addInitial?.tab ||
      (isMagnet ? 'torrent' : manifest ? 'vod' : addInitial?.batchUrls?.length ? 'batch' : 'link')
    setTab(nextTab)
    setUrl(initialUrl)
    setMagnet(isMagnet ? initialUrl : '')
    if (String(nextTab) === 'ftp') {
      setFtpLocalPath(settings.downloadDir)
      void window.pulse.listLocalDir(settings.downloadDir).then((result) => {
        setFtpLocalPath(result.path)
        setFtpLocalParent(result.parent)
        setFtpLocalEntries(result.entries)
      }).catch(() => setFtpLocalEntries(null))
    }
    setSelectedFormat('best')
    if (initialUrl && nextTab === 'link') void analyzeLink(initialUrl)
    if (initialUrl && nextTab === 'video') void analyzeVideo(initialUrl, false)
    if (initialUrl && nextTab === 'vod') void analyzeVideo(initialUrl, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addOpen])

  const analyzeLink = async (raw?: string): Promise<void> => {
    const target = (raw ?? url).trim()
    if (/^ftps?:\/\//i.test(target)) {
      openFtpUrl(target)
      return
    }
    if (!/^https?:\/\//i.test(target)) {
      setError(t.add.errorUrl)
      return
    }
    const sites = await loadLmsSites()
    const coursePage = isLmsPageUrl(target, sites)
    setAnalyzing(true)
    setError(null)
    setProbe(null)
    setLms(null)
    setLmsQuality('')
    setLmsNameEdited(false)
    try {
      if (coursePage) {
        const result = await window.pulse.probeLms(target)
        setLms(result)
        if (result.status === 'ready') {
          const quality =
            result.qualities.find((item) => item.id === result.defaultQuality) || result.qualities[0]
          setLmsQuality(quality?.id || result.defaultQuality)
          setFileName(lmsDefaultName(result.title, quality?.id || result.defaultQuality))
        }
        return
      }
      const result = await window.pulse.probe(target)
      setProbe(result)
      setFileName(result.fileName)
      if (!/^magnet:/i.test(target)) setUrl(result.finalUrl || target)
    } catch (err) {
      const message = cleanIpcError(err, t.add.errorProbe)
      if (coursePage) {
        setLms({ status: 'error', host: hostOf(target), message })
      } else {
        setError(message)
      }
    } finally {
      setAnalyzing(false)
    }
  }

  const analyzeVideo = async (raw?: string, forceVod?: boolean): Promise<void> => {
    const target = (raw ?? url).trim()
    const vod = forceVod ?? tab === 'vod'
    if (!/^https?:\/\//i.test(target)) {
      setError(t.add.errorUrl)
      return
    }
    setAnalyzing(true)
    setError(null)
    try {
      const headers: Record<string, string> = {}
      if (vod) {
        if (referer.trim()) headers.Referer = referer.trim()
        if (ua.trim()) headers['User-Agent'] = ua.trim()
        if (cookie.trim()) headers.Cookie = cookie.trim()
      }
      const result = await window.pulse.probeYoutube(
        target,
        Object.keys(headers).length ? headers : undefined
      )
      setYt(result)
      if (result.isPlaylist) {
        setSelectedFormat('best')
      } else {
        const videos = result.formats.filter((f) => !f.audioOnly && f.height > 0)
        const best = videos.slice().sort((a, b) => b.height - a.height)[0]
        setSelectedFormat(best?.id || result.formats[0]?.id || 'best')
      }
    } catch (err) {
      setYt(null)
      setError(cleanIpcError(err, t.add.errorProbe))
    } finally {
      setAnalyzing(false)
    }
  }

  const paste = async (): Promise<void> => {
    const text = await window.pulse.readClipboard()
    if (!text) {
      pushToast('info', t.toast.clipboard)
      return
    }
    if (/^magnet:/i.test(text)) {
      setMagnet(text)
      setTab('torrent')
      return
    }
    if (/^ftps?:\/\//i.test(text)) {
      openFtpUrl(text)
      return
    }
    setUrl(text)
    if (tab === 'video') void analyzeVideo(text)
    else if (tab === 'vod') void analyzeVideo(text, true)
    else {
      const manifest = manifestKind(text)
      if (manifest) {
        setTab('vod')
        void analyzeVideo(text, true)
      } else {
        setTab('link')
        void analyzeLink(text)
      }
    }
  }

  const chooseDir = async (): Promise<void> => {
    const chosen = await window.pulse.chooseDir(dir, t.add.chooseFolder, t.add.selectFolder)
    if (chosen) setDir(chosen)
  }

  const ftpPortNumber = (): number | undefined => {
    const port = Number(ftpPort)
    return Number.isFinite(port) && port > 0 ? Math.min(65535, Math.round(port)) : undefined
  }

  const ftpInput = (remotePath = ftpRemotePath): FtpConnectInput => ({
    host: ftpHost.trim(),
    port: ftpPortNumber(),
    secure: ftpSecure,
    username: ftpUser.trim() || undefined,
    password: ftpPass || undefined,
    remotePath
  })

  const browseRemote = async (path = ftpRemotePath, keepSelection = false): Promise<void> => {
    if (!ftpHost.trim()) {
      setError(t.add.ftp.errorHost)
      return
    }
    setFtpRemoteLoading(true)
    setError(null)
    try {
      const result = await window.pulse.listFtp(ftpInput(path))
      setFtpRemotePath(result.path)
      setFtpRemoteParent(result.parent)
      setFtpRemoteEntries(result.entries)
      setFtpConnected(true)
      if (!keepSelection) setFtpRemoteSelected(null)
    } catch (err) {
      setFtpConnected(false)
      setFtpRemoteEntries(null)
      setFtpRemoteSelected(null)
      setError(cleanIpcError(err, t.add.ftp.errorRemoteList))
    } finally {
      setFtpRemoteLoading(false)
    }
  }

  const browseLocal = async (path = ftpLocalPath): Promise<void> => {
    setFtpLocalLoading(true)
    setError(null)
    try {
      const result = await window.pulse.listLocalDir(path)
      setFtpLocalPath(result.path)
      setFtpLocalParent(result.parent)
      setFtpLocalEntries(result.entries)
      setFtpLocalSelected(null)
    } catch (err) {
      setFtpLocalEntries(null)
      setFtpLocalSelected(null)
      setError(cleanIpcError(err, t.add.ftp.errorLocalList))
    } finally {
      setFtpLocalLoading(false)
    }
  }

  useEffect(() => {
    if (addOpen && tab === 'ftp' && !ftpLocalEntries && !ftpLocalLoading) {
      void browseLocal(ftpLocalPath)
    }
    // The FTP local panel is initialized lazily when its tab is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addOpen, tab])

  const chooseRemote = (entry: FtpEntry): void => {
    setFtpRemoteSelected(entry)
    if (entry.type === 'file') setFileName(entry.name)
    setError(null)
  }

  const chooseLocalEntry = (entry: LocalDirEntry): void => {
    setFtpLocalSelected(entry)
    setError(null)
  }

  const openRemoteEntry = (entry: FtpEntry): void => {
    if (entry.type === 'directory') {
      setError(null)
      void browseRemote(joinRemotePath(ftpRemotePath, entry.name))
    } else if (entry.type === 'file') {
      chooseRemote(entry)
    }
  }

  const openLocalEntry = (entry: LocalDirEntry): void => {
    if (entry.type === 'directory') {
      setError(null)
      void browseLocal(entry.path)
    } else {
      chooseLocalEntry(entry)
    }
  }

  const openFtpUrl = (raw: string): void => {
    try {
      const parsed = new URL(raw.trim())
      const path = decodeURIComponent(parsed.pathname || '/')
      setFtpMode('download')
      setFtpHost(parsed.hostname)
      setFtpPort(parsed.port || '21')
      setFtpSecure(parsed.protocol === 'ftps:')
      setFtpUser(decodeURIComponent(parsed.username || ''))
      setFtpPass(decodeURIComponent(parsed.password || ''))
      const remote = splitRemoteFile(path)
      setFtpRemotePath(remote.parent)
      setFtpConnected(false)
      setFtpRemoteEntries(null)
      setFtpRemoteSelected(remote.name ? { name: remote.name, type: 'file', size: 0 } : null)
      setUrl('')
      setTab('ftp')
      setError(null)
      if (remote.name) void browseRemote(remote.parent, true)
      else void browseRemote(path)
    } catch {
      setError(t.add.errorUrl)
    }
  }

  const chooseFtpFile = async (): Promise<void> => {
    const chosen = await window.pulse.chooseFile()
    if (!chosen) return
    setFtpLocalSelected({ path: chosen, name: baseName(chosen), type: 'file', size: 0 })
    setError(null)
  }

  const chooseFtpDownloadDir = async (): Promise<void> => {
    const chosen = await window.pulse.chooseDir(ftpLocalPath, t.add.chooseFolder, t.add.selectFolder)
    if (!chosen) return
    setFtpLocalPath(chosen)
    void browseLocal(chosen)
  }

  const pasteBatch = async (): Promise<void> => {
    const text = (await window.pulse.readClipboard()).trim()
    if (!text) {
      pushToast('info', t.toast.clipboard)
      return
    }
    setBatchText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${text}` : text))
  }

  const pastePattern = async (): Promise<void> => {
    const text = (await window.pulse.readClipboard()).trim()
    if (!text) {
      pushToast('info', t.toast.clipboard)
      return
    }
    setPatternUrl(text.split(/\r?\n/)[0].trim())
    setError(null)
  }

  const switchPatternKind = (next: UrlPatternKind): void => {
    if (next === patternKind) return
    setPatternKind(next)
    setPatternFrom(next === 'numbers' ? '1' : 'a')
    setPatternTo(next === 'numbers' ? '10' : 'f')
    setPatternStep('1')
    setPatternDigits('1')
    setError(null)
  }

  const sendPatternToList = (): void => {
    if (!patternResult.ok) return
    setBatchText(patternResult.urls.join('\n'))
    setBatchMode('list')
    setError(null)
  }

  const onTorrentFile = async (file: File): Promise<void> => {
    const name = file.name.replace(/\.torrent$/i, '')
    setTorrentName(name)
    const anyWindow = window as unknown as {
      pulsePath?: { pathForFile: (f: File) => string }
    }
    const path = anyWindow.pulsePath?.pathForFile(file)
    if (path && path.length > 0) {
      setTorrentPath(path)
      setTorrentData(null)
      const existing = tasks.find((x) => x.kind === 'torrent' && x.name === name)
      if (existing) setError(null)
      return
    }
    const buffer = await file.arrayBuffer()
    setTorrentData(toBase64(buffer))
    setTorrentPath(null)
  }

  const onDrop = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file && /\.torrent$/i.test(file.name)) {
      setTab('torrent')
      await onTorrentFile(file)
      return
    }
    const text = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list')
    if (text) {
      if (/^magnet:/i.test(text)) {
        setTab('torrent')
        setMagnet(text)
      } else if (/^ftps?:\/\//i.test(text)) {
        openFtpUrl(text)
      } else if (/^https?:/i.test(text)) {
        setUrl(text)
        const manifest = manifestKind(text)
        setTab(manifest ? 'vod' : 'link')
        if (manifest) void analyzeVideo(text, true)
        else void analyzeLink(text)
      }
    }
  }

  const finish = (id: string, start = true): void => {
    pushToast('success', start ? t.toast.added : t.toast.savedForLater)
    setSelectedId(id)
    setView('all')
    closeAdd()
  }

  const submitFtp = async (start: boolean): Promise<void> => {
    if (!ftpHost.trim()) {
      setError(t.add.ftp.errorHost)
      return
    }
    const remotePath = ftpMode === 'download'
      ? (ftpRemoteSelected?.type === 'file' ? joinRemotePath(ftpRemotePath, ftpRemoteSelected.name) : '')
      : ftpRemotePath
    if (!remotePath.trim() || remotePath.endsWith('/')) {
      setError(t.add.ftp.errorPath)
      return
    }
    if (ftpMode === 'download' && ftpRemoteSelected?.type !== 'file') {
      setError(t.add.ftp.errorRemoteFile)
      return
    }
    if (ftpMode === 'upload' && ftpLocalSelected?.type !== 'file') {
      setError(t.add.ftp.errorLocal)
      return
    }
    setError(null)
    setBusy(true)
    try {
      const task = await window.pulse.addFtp({
        host: ftpHost.trim(),
        port: ftpPortNumber(),
        secure: ftpSecure,
        username: ftpUser.trim() || undefined,
        password: ftpPass || undefined,
        remotePath,
        direction: ftpMode,
        localPath: ftpMode === 'upload' ? ftpLocalSelected?.path : undefined,
        fileName: ftpMode === 'download' ? fileName.trim() || undefined : undefined,
        dir: ftpMode === 'download' ? ftpLocalPath || dir : dir,
        queueId,
        start,
        scheduledAt: scheduleDate ? new Date(scheduleDate).getTime() : undefined
      })
      finish(task.id, start)
    } catch (err) {
      setError(cleanIpcError(err, t.add.ftp.errorProbe))
    } finally {
      setBusy(false)
    }
  }

  const submitPlaylist = async (start = true): Promise<void> => {
    const entries = yt?.entries || []
    if (!yt || !entries.length) {
      setError(t.add.errorProbe)
      return
    }
    setError(null)
    setBusy(true)
    try {
      let lastId = ''
      let added = 0
      for (const entry of entries.slice(0, 150)) {
        try {
          const task = await window.pulse.addDownload({
            url: entry.url,
            kind: 'youtube',
            dir,
            queueId,
            title: entry.title,
            thumbnail: entry.thumbnail,
            youtube: {
              selector: 'bestvideo*+bestaudio/best',
              quality: t.add.best,
              videoId: videoIdFrom(entry.url),
              duration: entry.duration,
              playlistIndex: entry.index,
            playlistCount: yt.playlistCount
            },
            start,
            scheduledAt: scheduleDate ? new Date(scheduleDate).getTime() : undefined
          })
          lastId = task.id
          added++
        } catch {
          // Skip individual episodes that cannot be queued.
        }
      }
      if (!added) throw new Error(t.add.errorProbe)
      if (lastId) setSelectedId(lastId)
      setView('all')
      pushToast('success', `${added} ${t.add.items} · ${start ? t.toast.added : t.toast.savedForLater}`)
      closeAdd()
    } catch (err) {
      setError(cleanIpcError(err, t.add.errorProbe))
    } finally {
      setBusy(false)
    }
  }

  const submitBatch = async (start = true): Promise<void> => {
    if (batchMode === 'pattern' && !patternResult.ok) {
      setError(patternErrorText || t.add.batch.emptyError)
      return
    }
    const valid = activeBatchUrls
    if (!valid.length) {
      setError(t.add.batch.emptyError)
      return
    }
    if (valid.length > MAX_BATCH_URLS) {
      setError(t.add.batch.tooManyError.replace('{count}', String(MAX_BATCH_URLS)))
      return
    }
    setError(null)
    setBusy(true)
    setBatchProgress({ done: 0, total: valid.length })
    let added = 0
    let skipped = 0
    let firstError: string | null = null
    let lastId = ''
    for (let i = 0; i < valid.length; i++) {
      try {
        const task = await window.pulse.addDownload({
          url: valid[i],
          kind: 'http',
          dir,
          queueId,
          connections,
          start,
          scheduledAt: scheduleDate ? new Date(scheduleDate).getTime() : undefined
        })
        lastId = task.id
        added++
      } catch (err) {
        skipped++
        if (!firstError) firstError = cleanIpcError(err, t.add.batch.unknownError)
      }
      setBatchProgress({ done: i + 1, total: valid.length })
    }
    setBusy(false)
    setBatchProgress(null)
    if (!added) {
      setError(firstError || t.add.batch.noneAddedError)
      return
    }
    if (lastId) setSelectedId(lastId)
    setView('all')
    if (skipped) {
      pushToast(
        'info',
        t.add.batch.addedPartial.replace('{added}', String(added)).replace('{skipped}', String(skipped))
      )
    } else if (!start) {
      pushToast('success', `${added} ${t.add.items} · ${t.toast.savedForLater}`)
    } else {
      pushToast('success', t.add.batch.added.replace('{count}', String(added)))
    }
    closeAdd()
  }

  const submit = async (start = true): Promise<void> => {
    if (tab === 'ftp') {
      await submitFtp(start)
      return
    }
    if (tab === 'batch') {
      await submitBatch(start)
      return
    }
    if (tab === 'video' && yt?.isPlaylist) {
      await submitPlaylist(start)
      return
    }
    setError(null)
    setBusy(true)
    try {
      if (tab === 'link') {
        const target = url.trim()
        if (!/^https?:\/\//i.test(target) && !/^ftps?:\/\//i.test(target)) {
          setError(t.add.errorUrl)
          setBusy(false)
          return
        }
        const sites = await loadLmsSites()
        if (isLmsPageUrl(target, sites)) {
          if (!lms || lms.status !== 'ready') {
            setError(t.add.lms.probeRequired)
            setBusy(false)
            return
          }
          const quality =
            lms.qualities.find((item) => item.id === lmsQuality) ||
            lms.qualities.find((item) => item.id === lms.defaultQuality) ||
            lms.qualities[0]
          if (!quality) {
            setError(t.add.selectQuality)
            setBusy(false)
            return
          }
          const customName = fileName.trim().replace(/\.mp4$/i, '')
          const task = await window.pulse.addDownload({
            url: target,
            kind: 'lms',
            title: lms.title,
            fileName: customName || undefined,
            dir,
            queueId,
            lms: {
              profileId: lms.profileId,
              pageUrl: lms.pageUrl,
              host: lms.host,
              resourceId: lms.resourceId,
              quality: quality.id,
              qualityLabel: quality.label
            },
            start,
            scheduledAt: scheduleDate ? new Date(scheduleDate).getTime() : undefined
          })
          finish(task.id, start)
          return
        }
        const headers: Record<string, string> = {}
        if (referer.trim()) headers.Referer = referer.trim()
        if (ua.trim()) headers['User-Agent'] = ua.trim()
        if (cookie.trim()) headers.Cookie = cookie.trim()
        const task = await window.pulse.addDownload({
          url: target,
          kind: 'http',
          fileName: fileName.trim() || undefined,
          dir,
          queueId,
          connections,
          headers: Object.keys(headers).length ? headers : undefined,
          start,
          scheduledAt: scheduleDate ? new Date(scheduleDate).getTime() : undefined
        })
        finish(task.id, start)
      } else if (tab === 'video' || tab === 'vod') {
        const vod = tab === 'vod'
        if (!yt || (!vod && yt.isPlaylist)) {
          setError(yt?.isPlaylist ? t.add.playlistNote : t.add.errorProbe)
          setBusy(false)
          return
        }
        const option: YoutubeFormatOption =
          yt.formats.find((f) => f.id === selectedFormat) || yt.formats[0]
        if (!option) {
          setError(t.add.selectQuality)
          setBusy(false)
          return
        }
        const audioOnly = !!option.audioOnly
        const headers: Record<string, string> = {}
        if (vod) {
          if (referer.trim()) headers.Referer = referer.trim()
          if (ua.trim()) headers['User-Agent'] = ua.trim()
          if (cookie.trim()) headers.Cookie = cookie.trim()
        }
        const task = await window.pulse.addDownload({
          url: yt.url,
          kind: vod ? 'vod' : 'youtube',
          dir,
          queueId,
          title: yt.title,
          thumbnail: yt.thumbnail,
          headers: Object.keys(headers).length ? headers : undefined,
          youtube: {
            selector: option.selector,
            quality: option.label,
            audioOnly,
            audioFormat: audioOnly && option.ext === 'mp3' ? 'mp3' : undefined,
            subtitles: vod ? false : subtitles,
            thumbnail: vod ? false : embedThumb,
            videoId: vod ? undefined : videoIdFrom(yt.url),
            duration: yt.duration,
            uploader: yt.uploader,
            vod: vod || undefined,
            manifest: vod ? manifestKind(yt.url) || undefined : undefined
          },
          start,
          scheduledAt: scheduleDate ? new Date(scheduleDate).getTime() : undefined
        })
        finish(task.id, start)
      } else {
        const source = torrentPath || magnet.trim()
        if (!source && !torrentData) {
          setError(t.add.errorTorrent)
          setBusy(false)
          return
        }
        const task = await window.pulse.addTorrent({
          uri: torrentPath || magnet.trim() || undefined,
          data: !torrentPath && !magnet.trim() ? torrentData || undefined : undefined,
          name: torrentName || undefined,
          dir,
          queueId,
          sequential,
          start,
          scheduledAt: scheduleDate ? new Date(scheduleDate).getTime() : undefined
        })
        finish(task.id, start)
      }
    } catch (err) {
      setError(
        cleanIpcError(
          err,
          tab === 'video' || tab === 'vod' ? t.add.errorProbe : t.add.errorTorrent
        )
      )
    } finally {
      setBusy(false)
    }
  }

  const tabs: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: 'link', label: t.add.tabs.link, icon: <Globe size={14} /> },
    { id: 'video', label: t.add.tabs.video, icon: <Youtube size={14} /> },
    { id: 'vod', label: t.add.tabs.vod, icon: <Film size={14} /> },
    { id: 'torrent', label: t.add.tabs.torrent, icon: <Magnet size={14} /> },
    { id: 'ftp', label: t.add.tabs.ftp, icon: <Server size={14} /> },
    { id: 'batch', label: t.add.tabs.batch, icon: <ListPlus size={14} /> }
  ]

  const selectedOption = yt?.formats.find((f) => f.id === selectedFormat)
  const videoFormats = yt?.formats.filter((f) => !f.audioOnly) || []
  const audioFormats = yt?.formats.filter((f) => f.audioOnly) || []
  const courseUrl = isLmsPageUrl(url.trim(), lmsSites)
  const courseReady = lms?.status === 'ready'
  const courseFormVisible = !courseUrl || courseReady
  const ftpInvalid = !ftpHost.trim() ||
    (ftpMode === 'download'
      ? ftpRemoteSelected?.type !== 'file'
      : ftpLocalSelected?.type !== 'file')

  return (
    <Modal open={addOpen} onClose={requestClose} width={800} className="flex max-h-[90vh] flex-col" label={t.add.title}>
      <div
        className="relative shrink-0 overflow-hidden px-6 pb-4 pt-5"
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => void onDrop(e)}
      >
        <div className="relative flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-lg bg-brand/12 text-brand">
            <ArrowDownToLine size={19} />
          </div>
          <div>
            <h2 className="text-[16px] font-extrabold tracking-tight">{t.add.title}</h2>
            <p className="text-[10.5px] text-muted">{t.add.subtitle}</p>
          </div>
        </div>

        <div className="relative mt-4 grid grid-cols-2 gap-1 rounded-xl border border-line bg-elev/50 p-1 sm:grid-cols-6">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={busy}
              onClick={() => {
                setTab(item.id)
                setError(null)
              }}
              className={cn(
                'flex items-center justify-center gap-2 rounded-lg py-2 text-[11.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-60',
                tab === item.id
                  ? 'bg-panel text-ink ring-1 ring-line2'
                  : 'text-muted hover:text-ink'
              )}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
        {dragOver ? (
          <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center rounded-t-xl2 border-2 border-dashed border-brand/60 bg-brand/10">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-brand">
              <FileUp size={18} />
              {t.add.dropTorrent}
            </div>
          </div>
        ) : null}
      </div>

      <div className="scroll-y min-h-0 flex-1 border-t border-line/70 px-6 py-4">
        {error ? (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-bad/25 bg-bad/8 px-3 py-2 text-[11px] text-bad">
            <AlertCircle size={14} className="mt-[1px] shrink-0" />
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-bad/70 hover:text-bad"
              aria-label={t.common.close}
            >
              <X size={13} />
            </button>
          </div>
        ) : null}

        {tab === 'link' ? (
          <div className="space-y-3.5">
            <Labeled label={t.add.url} hint={t.add.urlHint}>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search size={14} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
                  <input
                    value={url}
                    autoFocus
                    onChange={(e) => {
                      setUrl(e.target.value)
                      setProbe(null)
                      setLms(null)
                      setLmsQuality('')
                      setLmsNameEdited(false)
                      setFileName('')
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void analyzeLink()
                    }}
                    placeholder="https://example.com/file.zip"
                    aria-label={t.add.url}
                    className="field h-10 w-full ps-9 pe-2 text-[12px]"
                    dir="ltr"
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-ghost h-10 px-3 text-[11px]"
                  onClick={() => void paste()}
                  title={t.add.pasteClipboard}
                >
                  <ClipboardPaste size={14} />
                </button>
                <button
                  type="button"
                  className="btn btn-soft h-10 px-3.5 text-[11px]"
                  onClick={() => void analyzeLink()}
                  disabled={analyzing}
                >
                  {analyzing ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />}
                  {analyzing ? t.add.analyzing : t.add.analyze}
                </button>
              </div>
            </Labeled>

            {courseUrl && analyzing ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-line bg-elev/30 py-6 text-[11px] text-muted">
                <Loader2 size={15} className="animate-spin text-brand" />
                {t.add.lms.probing}
              </div>
            ) : null}

            {!analyzing && courseUrl && !lms ? (
              <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[10px] leading-relaxed text-muted">
                <GraduationCap size={14} className="mt-[1px] shrink-0 text-brand" />
                <span className="min-w-0 flex-1">{t.add.lms.pageHint}</span>
              </div>
            ) : null}

            {!analyzing && lms?.status === 'ready' ? (
              <div className="anim-rise rounded-xl border border-line bg-elev/45 p-3">
                <div className="flex items-start gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/12 text-brand">
                    <GraduationCap size={18} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="chip border-brand/25! py-0! text-[9px]! text-brand!">
                        {t.add.lms.badge}
                      </span>
                      <span className="chip py-0! text-[9px]!">{lms.profileName}</span>
                      {lms.usedSavedAccount ? (
                        <span className="chip py-0! text-[9px]!">
                          <ShieldCheck size={9} />
                          {t.add.lms.savedAccount}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1.5 text-[12px] font-semibold leading-snug" dir="auto">
                      {lms.title}
                    </div>
                    <div className="mt-1 text-[10px] text-muted" dir="ltr">{lms.host}</div>
                  </div>
                </div>
                {lms.qualities.length ? (
                  <div className="mt-3">
                    <div className="mb-1.5 text-[10.5px] font-semibold text-muted">
                      {t.add.lms.quality}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {lms.qualities.map((option) => {
                        const active = option.id === lmsQuality
                        return (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() => {
                              setLmsQuality(option.id)
                              if (!lmsNameEdited) setFileName(lmsDefaultName(lms.title, option.id))
                            }}
                            className={cn(
                              'flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[10.5px] transition',
                              active
                                ? 'border-brand/50 bg-brand/10 font-semibold text-brand'
                                : 'border-line bg-elev/25 text-muted hover:border-line2 hover:text-ink'
                            )}
                          >
                            {active ? <Check size={11} strokeWidth={3} /> : null}
                            {option.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {!analyzing && lms?.status === 'auth-required' ? (
              <div className="anim-rise space-y-3 rounded-xl border border-warn/30 bg-warn/8 p-3">
                <div className="flex items-start gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-warn/15 text-warn">
                    <KeyRound size={18} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
                      <span>{t.add.lms.authRequired}</span>
                      <span className="chip py-0! text-[9px]!">{lms.profileName}</span>
                    </div>
                    <div className="mt-1 text-[10.5px] leading-relaxed text-muted">
                      {t.add.lms.reason[lms.reason] || lms.message}
                    </div>
                    <div className="mt-1 text-[9.5px] text-faint" dir="ltr">{lms.host}</div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-primary h-8 px-3 text-[10.5px]"
                    onClick={() => openSettings('accounts')}
                  >
                    <KeyRound size={13} />
                    {t.add.lms.openSettings}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost h-8 px-3 text-[10.5px]"
                    onClick={() => void window.pulse.openExternal(url.trim())}
                  >
                    <ExternalLink size={13} />
                    {t.add.lms.openInBrowser}
                  </button>
                </div>
              </div>
            ) : null}

            {!analyzing && lms?.status === 'capture-required' ? (
              <div className="anim-rise space-y-3 rounded-xl border border-line bg-elev/40 p-3">
                <div className="flex items-start gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/12 text-brand">
                    <GraduationCap size={18} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-semibold">{t.add.lms.captureRequired}</div>
                    <div className="mt-1 text-[10.5px] leading-relaxed text-muted">
                      {t.add.lms.captureSteps}
                    </div>
                    <div className="mt-1.5 text-[9.5px] leading-relaxed text-faint">
                      {t.add.lms.extensionRequired}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-primary h-8 px-3 text-[10.5px]"
                    onClick={() => void window.pulse.openExternal(lms.pageUrl || url.trim())}
                  >
                    <ExternalLink size={13} />
                    {t.add.lms.capturePage}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost h-8 px-3 text-[10.5px]"
                    onClick={() => void analyzeLink()}
                  >
                    <RefreshCw size={13} />
                    {t.add.lms.retry}
                  </button>
                </div>
              </div>
            ) : null}

            {!analyzing && lms?.status === 'error' ? (
              <div className="anim-rise rounded-xl border border-bad/25 bg-bad/8 p-3">
                <div className="flex items-start gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-bad/12 text-bad">
                    <AlertCircle size={18} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-semibold text-bad">{t.add.lms.errorTitle}</div>
                    <div className="mt-1 text-[10.5px] leading-relaxed text-muted">{lms.message}</div>
                    <button
                      type="button"
                      className="btn btn-ghost mt-2 h-8 px-3 text-[10.5px]"
                      onClick={() => void analyzeLink()}
                    >
                      <RefreshCw size={13} />
                      {t.add.lms.retry}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {!courseUrl && probe ? (
              <div className="anim-rise rounded-xl border border-line bg-elev/45 p-3">
                <div className="flex items-center gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/12 text-brand">
                    <Globe size={17} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-semibold" dir="auto">
                      {probe.fileName}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-muted">
                      <span>{hostOf(probe.finalUrl)}</span>
                      <span>·</span>
                      <span className="tabular" dir="ltr">{probe.size ? formatBytes(probe.size) : t.row.unknownSize}</span>
                      <span className="chip py-0! text-[9px]!">
                        <ShieldCheck size={9} />
                        {probe.resumable ? t.add.resumable : t.add.noResume}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {courseFormVisible ? (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Labeled
                    label={courseUrl ? t.add.lms.fileName : t.add.fileName}
                    hint={courseUrl ? t.add.lms.fileNameHint : undefined}
                  >
                    <input
                      value={fileName}
                      onChange={(e) => {
                        setFileName(e.target.value)
                        if (courseUrl) setLmsNameEdited(true)
                      }}
                      placeholder={probe?.fileName || 'file.zip'}
                      aria-label={courseUrl ? t.add.lms.fileName : t.add.fileName}
                      className="field h-9 w-full px-3 text-[11.5px]"
                      dir="auto"
                    />
                  </Labeled>
                  <Labeled label={t.add.saveTo}>
                    <div className="flex gap-1.5">
                      <input
                        value={dir}
                        onChange={(e) => setDir(e.target.value)}
                        aria-label={t.add.saveTo}
                        className="field h-9 min-w-0 flex-1 px-3 text-[10.5px]"
                        dir="ltr"
                      />
                      <button type="button" className="icon-btn h-9! w-9! border border-line" onClick={() => void chooseDir()} aria-label={t.add.browse}>
                        <FolderOpen size={14} />
                      </button>
                    </div>
                  </Labeled>
                </div>

                <Labeled label={t.add.scheduleOnce} hint={t.add.scheduleOnceHint}>
                  <input
                    type="datetime-local"
                    value={scheduleDate}
                    min={localDateTimeInput(new Date(Date.now() + 60_000))}
                    onChange={(event) => setScheduleDate(event.target.value)}
                    aria-label={t.add.scheduleOnce}
                    className="field h-9 w-full px-3 text-[11.5px] sm:w-72"
                    dir="ltr"
                  />
                  {scheduleDate ? <button type="button" onClick={() => setScheduleDate('')} className="mt-1 text-[10px] text-muted hover:text-ink">{t.add.clearSchedule}</button> : null}
                </Labeled>

                {!courseUrl ? (
                  <>
                    <div className="rounded-xl border border-line bg-elev/30 px-3.5 py-3">
                      <div className="flex items-center justify-between">
                        <div className="text-[11px] font-semibold">{t.add.connections}</div>
                        <div className="chip text-[10px]! text-brand! tabular">{connections}</div>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={32}
                        value={connections}
                        onChange={(e) => setConnections(Number(e.target.value))}
                        aria-label={t.add.connections}
                        className="mt-2.5 w-full accent-[var(--c-brand)]"
                        disabled={!!probe && !probe.resumable}
                      />
                      <div className="mt-0.5 text-[9.5px] text-faint">{t.add.connectionsHint}</div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setAdvanced((v) => !v)}
                      className="flex w-full items-center gap-1.5 text-[10.5px] font-medium text-muted transition hover:text-ink"
                    >
                      <ChevronDown size={13} className={cn('transition', advanced && 'rotate-180')} />
                      {t.add.advanced}
                    </button>
                    {advanced ? (
                      <div className="anim-rise grid grid-cols-1 gap-2.5 rounded-xl border border-line bg-elev/25 p-3 sm:grid-cols-3">
                        <Labeled label={t.add.referer} small>
                          <input value={referer} onChange={(e) => setReferer(e.target.value)} aria-label={t.add.referer} className="field h-8 w-full px-2 text-[10.5px]" dir="ltr" />
                        </Labeled>
                        <Labeled label={t.add.userAgent} small>
                          <input value={ua} onChange={(e) => setUa(e.target.value)} aria-label={t.add.userAgent} className="field h-8 w-full px-2 text-[10.5px]" dir="ltr" />
                        </Labeled>
                        <Labeled label={t.add.cookie} small>
                          <input value={cookie} onChange={(e) => setCookie(e.target.value)} aria-label={t.add.cookie} className="field h-8 w-full px-2 text-[10.5px]" dir="ltr" />
                        </Labeled>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}

        {tab === 'video' || tab === 'vod' ? (
          <div className="space-y-3.5">
            <Labeled
              label={tab === 'vod' ? t.add.vodUrl : t.add.videoUrl}
              hint={tab === 'vod' ? t.add.vodHint : t.add.videoHint}
            >
              <div className="flex gap-2">
                <div className="relative flex-1">
                  {tab === 'vod' ? (
                    <Film size={15} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-brand" />
                  ) : (
                    <Youtube size={15} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-bad/80" />
                  )}
                  <input
                    value={url}
                    autoFocus
                    onChange={(e) => {
                      setUrl(e.target.value)
                      setYt(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void analyzeVideo()
                    }}
                    placeholder={tab === 'vod' ? 'https://example.com/master.m3u8' : 'https://www.youtube.com/watch?v=…'}
                    aria-label={tab === 'vod' ? t.add.vodUrl : t.add.videoUrl}
                    className="field h-10 w-full ps-9 pe-2 text-[12px]"
                    dir="ltr"
                  />
                </div>
                <button type="button" className="btn btn-ghost h-10 px-3" onClick={() => void paste()} title={t.add.pasteClipboard}>
                  <ClipboardPaste size={14} />
                </button>
                <button
                  type="button"
                  className="btn btn-soft h-10 px-3.5 text-[11px]"
                  onClick={() => void analyzeVideo()}
                  disabled={analyzing}
                >
                  {analyzing ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
                  {analyzing ? t.add.analyzing : t.add.analyze}
                </button>
              </div>
            </Labeled>

            {analyzing && !yt ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-line bg-elev/30 py-10 text-[11px] text-muted">
                <Loader2 size={16} className="animate-spin text-brand" />
                {t.add.analyzing}
              </div>
            ) : null}

            {tab === 'video' && yt && yt.isPlaylist ? (
              <div className="anim-rise">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="truncate text-[11px] font-semibold">{yt.title}</div>
                  <span className="chip text-[9.5px]!">
                    {yt.playlistCount} {t.add.items}
                  </span>
                </div>
                <div className="scroll-y max-h-[260px] space-y-1.5 pe-1">
                  {(yt.entries || []).map((entry) => (
                    <button
                      key={`${entry.index}-${entry.url}`}
                      type="button"
                      onClick={() => {
                        setUrl(entry.url)
                        void analyzeVideo(entry.url)
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg border border-line/70 bg-elev/25 p-2 text-start transition hover:border-brand/30 hover:bg-brand/5"
                    >
                      {entry.thumbnail ? (
                        <img src={entry.thumbnail} alt="" className="h-9 w-16 shrink-0 rounded object-cover" />
                      ) : (
                        <div className="grid h-9 w-16 shrink-0 place-items-center rounded bg-elev2 text-faint">
                          <Youtube size={14} />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11px] font-medium" dir="auto">
                          {entry.title}
                        </div>
                        <div className="text-[9.5px] text-faint">
                          {entry.index} · {formatDuration(entry.duration)}
                        </div>
                      </div>
                      <Plus size={14} className="text-faint" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {yt && !yt.isPlaylist ? (
              <div className="anim-rise space-y-3">
                <div className="flex gap-3 rounded-xl border border-line bg-elev/40 p-3">
                  {yt.thumbnail ? (
                    <div className="relative h-[74px] w-[130px] shrink-0 overflow-hidden rounded-lg bg-black/30">
                      <img src={yt.thumbnail} alt="" className="h-full w-full object-cover" />
                      {yt.duration ? (
                        <span className="absolute bottom-1 end-1 rounded bg-black/75 px-1 py-[1px] text-[9px] font-medium text-white">
                          {formatDuration(yt.duration)}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <div className="line-clamp-2 text-[12px] font-semibold leading-snug" dir="auto">
                      {yt.title}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[10px] text-muted">
                      {tab === 'vod' ? (
                        <Film size={10} className="text-brand/80" />
                      ) : (
                        <Youtube size={10} className="text-bad/70" />
                      )}
                      <span className="truncate">{yt.uploader || yt.extractor}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {yt.extractor ? <span className="chip py-0! text-[9px]!">{yt.extractor}</span> : null}
                      {tab === 'vod' ? (
                        <span className="chip border-brand/25! py-0! text-[9px]! text-brand!">
                          {(yt.manifest || manifestKind(yt.url) || 'hls').toUpperCase()}
                        </span>
                      ) : null}
                      {yt.duration ? (
                        <span className="chip py-0! text-[9px]!">{formatDuration(yt.duration)}</span>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 text-[10.5px] font-semibold text-muted">
                    {t.add.selectQuality}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {videoFormats.map((option) => {
                      const active = option.id === selectedFormat
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => setSelectedFormat(option.id)}
                          className={cn(
                            'relative flex flex-col items-start rounded-lg border px-2.5 py-2 text-start transition',
                            active
                              ? 'border-brand/50 bg-brand/10'
                              : 'border-line bg-elev/25 hover:border-line2 hover:bg-elev2/60'
                          )}
                        >
                          <span className={cn('text-[11px] font-semibold', active && 'text-brand')}>
                            {option.id === 'best' ? t.add.best : option.label}
                          </span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-[9px] text-faint">
                            <span className="uppercase">{option.ext}</span>
                            {option.filesize ? <span dir="ltr">· {formatBytes(option.filesize)}</span> : null}
                          </span>
                          {active ? (
                            <span className="absolute end-1.5 top-1.5 grid h-4 w-4 place-items-center rounded-full bg-brand text-white">
                              <Check size={10} strokeWidth={3} />
                            </span>
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {audioFormats.length ? (
                  <div>
                    <div className="mb-1.5 text-[10.5px] font-semibold text-muted">
                      {t.add.audioTrack}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {audioFormats.map((option) => {
                        const active = option.id === selectedFormat
                        return (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() => setSelectedFormat(option.id)}
                            className={cn(
                              'flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[10.5px] transition',
                              active
                                ? 'border-brand/50 bg-brand/10 font-semibold text-brand'
                                : 'border-line bg-elev/25 text-muted hover:border-line2 hover:text-ink'
                            )}
                          >
                            <span className="uppercase">{option.label}</span>
                            {option.filesize ? <span className="text-[9px] opacity-70" dir="ltr">{formatBytes(option.filesize)}</span> : null}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : null}

                {tab === 'vod' ? (
                  <>
                    <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[9.5px] leading-relaxed text-muted">
                      <ShieldCheck size={13} className="mt-[1px] shrink-0 text-ok" />
                      {t.add.vodNote}
                    </div>
                    <button
                      type="button"
                      onClick={() => setAdvanced((v) => !v)}
                      className="flex w-full items-center gap-1.5 text-[10.5px] font-medium text-muted transition hover:text-ink"
                    >
                      <ChevronDown size={13} className={cn('transition', advanced && 'rotate-180')} />
                      {t.add.advanced}
                    </button>
                    {advanced ? (
                      <div className="anim-rise grid grid-cols-1 gap-2.5 rounded-xl border border-line bg-elev/25 p-3 sm:grid-cols-3">
                        <Labeled label={t.add.referer} small>
                          <input value={referer} onChange={(e) => setReferer(e.target.value)} aria-label={t.add.referer} className="field h-8 w-full px-2 text-[10.5px]" dir="ltr" />
                        </Labeled>
                        <Labeled label={t.add.userAgent} small>
                          <input value={ua} onChange={(e) => setUa(e.target.value)} aria-label={t.add.userAgent} className="field h-8 w-full px-2 text-[10.5px]" dir="ltr" />
                        </Labeled>
                        <Labeled label={t.add.cookie} small>
                          <input value={cookie} onChange={(e) => setCookie(e.target.value)} aria-label={t.add.cookie} className="field h-8 w-full px-2 text-[10.5px]" dir="ltr" />
                        </Labeled>
                      </div>
                    ) : null}
                  </>
                ) : null}

                {tab === 'video' ? (
                  <div className="flex flex-wrap items-center gap-4 rounded-xl border border-line bg-elev/25 px-3 py-2">
                    <label className="flex cursor-pointer items-center gap-2 text-[10.5px] text-muted">
                      <input
                        type="checkbox"
                        checked={subtitles}
                        onChange={(e) => setSubtitles(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--c-brand)]"
                      />
                      {t.add.subtitles}
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-[10.5px] text-muted">
                      <input
                        type="checkbox"
                        checked={embedThumb}
                        onChange={(e) => setEmbedThumb(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--c-brand)]"
                      />
                      {t.add.thumbnail}
                    </label>
                    {selectedOption?.audioOnly ? (
                      <span className="chip border-warn/25! text-[9px]! text-warn!">{t.add.audioOnly}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            <Labeled label={t.add.saveTo}>
              <div className="flex gap-1.5">
                <input value={dir} onChange={(e) => setDir(e.target.value)} aria-label={t.add.saveTo} className="field h-9 min-w-0 flex-1 px-3 text-[10.5px]" dir="ltr" />
                <button type="button" className="icon-btn h-9! w-9! border border-line" onClick={() => void chooseDir()} aria-label={t.add.browse}>
                  <FolderOpen size={14} />
                </button>
              </div>
            </Labeled>
          </div>
        ) : null}

        {tab === 'torrent' ? (
          <div className="space-y-3.5">
            <div>
              <button
                type="button"
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragOver(true)
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => void onDrop(e)}
                onClick={() => fileInputRef.current?.click()}
                className={cn(
                  'flex w-full cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-7 text-center transition',
                  dragOver ? 'border-brand/60 bg-brand/10' : 'border-line2 bg-elev/20 hover:border-brand/40 hover:bg-elev/40'
                )}
              >
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-brand/12 text-brand">
                  <Magnet size={20} />
                </span>
                <span className="text-[11.5px] font-semibold">
                  {torrentPath ? torrentPath.split(/[\\/]/).pop() : t.add.dropTorrent}
                </span>
                <span className="text-[9.5px] text-faint">BitTorrent · DHT · magnet</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".torrent"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void onTorrentFile(file)
                }}
              />
            </div>

            <Labeled label={t.add.magnet} hint={t.add.magnetHint}>
              <input
                value={magnet}
                onChange={(e) => {
                  setMagnet(e.target.value)
                  setTorrentPath(null)
                  setTorrentData(null)
                  setTorrentName('')
                }}
                placeholder="magnet:?xt=urn:btih:…"
                aria-label={t.add.magnet}
                className="field h-10 w-full px-3 text-[11px]"
                dir="ltr"
              />
            </Labeled>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Labeled label={t.add.saveTo}>
                <div className="flex gap-1.5">
                  <input value={dir} onChange={(e) => setDir(e.target.value)} aria-label={t.add.saveTo} className="field h-9 min-w-0 flex-1 px-3 text-[10.5px]" dir="ltr" />
                  <button type="button" className="icon-btn h-9! w-9! border border-line" onClick={() => void chooseDir()} aria-label={t.add.browse}>
                    <FolderOpen size={14} />
                  </button>
                </div>
              </Labeled>
              <div className="flex items-end pb-1">
                <button
                  type="button"
                  onClick={() => setSequential((v) => !v)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-[10.5px] transition',
                    sequential ? 'border-brand/40 bg-brand/10 text-ink' : 'border-line bg-elev/25 text-muted'
                  )}
                >
                  <span
                    className={cn(
                      'grid h-4 w-4 place-items-center rounded border',
                      sequential ? 'border-brand bg-brand text-white' : 'border-line2'
                    )}
                  >
                    {sequential ? <Check size={10} strokeWidth={3} /> : null}
                  </span>
                  {t.add.sequential}
                </button>
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[9.5px] leading-relaxed text-muted">
              <ShieldCheck size={13} className="mt-[1px] shrink-0 text-ok" />
              {t.add.torrentNote}
            </div>
          </div>
        ) : null}

        {tab === 'ftp' ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-line bg-elev/40 p-1">
              {(['download', 'upload'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setFtpMode(mode)
                    setFtpRemoteSelected(null)
                    setFtpLocalSelected(null)
                    setError(null)
                  }}
                  className={cn(
                    'flex items-center justify-center gap-2 rounded-lg py-2 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-60',
                    ftpMode === mode
                      ? 'bg-panel text-ink ring-1 ring-line2'
                      : 'text-muted hover:text-ink'
                  )}
                >
                  {mode === 'download' ? <ArrowDownToLine size={13} /> : <Upload size={13} />}
                  {mode === 'download' ? t.add.ftp.download : t.add.ftp.upload}
                </button>
              ))}
            </div>

            <div className="rounded-xl border border-line bg-elev/35 p-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_72px_1fr] sm:items-end">
                <Labeled label={t.add.ftp.server}>
                  <input value={ftpHost} onChange={(e) => { setFtpHost(e.target.value); setFtpConnected(false); setFtpRemoteEntries(null) }} placeholder="ftp.example.com" aria-label={t.add.ftp.server} className="field h-9 w-full px-3 text-[11px]" dir="ltr" />
                </Labeled>
                <Labeled label={t.add.ftp.port}>
                  <input value={ftpPort} onChange={(e) => { setFtpPort(e.target.value.replace(/[^\d]/g, '')); setFtpConnected(false) }} inputMode="numeric" placeholder="21" aria-label={t.add.ftp.port} className="field h-9 w-full px-3 text-[11px]" dir="ltr" />
                </Labeled>
                <div className="flex items-end gap-2">
                  <Labeled label={t.add.ftp.username}>
                    <input value={ftpUser} onChange={(e) => { setFtpUser(e.target.value); setFtpConnected(false) }} autoComplete="username" placeholder="anonymous" aria-label={t.add.ftp.username} className="field h-9 w-full px-3 text-[11px]" dir="ltr" />
                  </Labeled>
                  <Labeled label={t.add.ftp.password}>
                    <input value={ftpPass} onChange={(e) => { setFtpPass(e.target.value); setFtpConnected(false) }} type="password" autoComplete="current-password" aria-label={t.add.ftp.password} className="field h-9 w-full px-3 text-[11px]" dir="ltr" />
                  </Labeled>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={() => { setFtpSecure((v) => !v); setFtpConnected(false) }} className={cn('flex h-7 items-center gap-1.5 rounded-md border px-2 text-[9.5px] font-semibold', ftpSecure ? 'border-ok/40 bg-ok/10 text-ok' : 'border-line text-muted')} aria-pressed={ftpSecure}>
                  <ShieldCheck size={12} />{t.add.ftp.secure}
                </button>
                <div className="flex items-center gap-2">
                  <span className={cn('text-[9.5px]', ftpConnected ? 'text-ok' : 'text-muted')}>{ftpConnected ? t.add.ftp.connected : t.add.ftp.notConnected}</span>
                  <button type="button" className="btn btn-primary h-8 px-3 text-[10px]" onClick={() => void browseRemote(ftpRemotePath || '/')} disabled={ftpRemoteLoading || busy}>
                    {ftpRemoteLoading ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}{ftpRemoteLoading ? t.add.ftp.connecting : t.add.ftp.connect}
                  </button>
                </div>
              </div>
              <span className="sr-only">{t.add.ftp.remoteFile}</span>
            </div>

            <div className="grid min-h-[300px] grid-cols-1 gap-3 md:grid-cols-2">
              <FtpBrowserPanel
                title={t.add.ftp.localSite}
                path={ftpLocalPath}
                parent={ftpLocalParent}
                entries={ftpLocalEntries}
                selectedPath={ftpLocalSelected?.path || ''}
                loading={ftpLocalLoading}
                emptyText={t.add.ftp.emptyFolder}
                nameLabel={t.add.ftp.nameColumn}
                sizeLabel={t.add.ftp.sizeColumn}
                modifiedLabel={t.add.ftp.modifiedColumn}
                pathLabel={t.add.ftp.localPath}
                refreshLabel={t.add.ftp.refresh}
                upLabel={t.add.ftp.up}
                onNavigate={(path) => { setFtpLocalPath(path); void browseLocal(path) }}
                onUp={() => ftpLocalParent && void browseLocal(ftpLocalParent)}
                onSelect={chooseLocalEntry}
                onOpenFile={openLocalEntry}
                onOpenDirectory={openLocalEntry}
                renderEntry={(entry) => ({ path: entry.path, name: entry.name, type: entry.type, size: entry.size, modifiedAt: entry.modifiedAt })}
                icon={<Monitor size={13} />}
              />
              <FtpBrowserPanel
                title={t.add.ftp.remoteSite}
                path={ftpRemotePath}
                parent={ftpRemoteParent}
                entries={ftpRemoteEntries}
                selectedPath={ftpRemoteSelected?.type === 'file' ? joinRemotePath(ftpRemotePath, ftpRemoteSelected.name) : ''}
                loading={ftpRemoteLoading}
                emptyText={t.add.ftp.emptyFolder}
                nameLabel={t.add.ftp.nameColumn}
                sizeLabel={t.add.ftp.sizeColumn}
                modifiedLabel={t.add.ftp.modifiedColumn}
                pathLabel={t.add.ftp.remotePathLabel}
                refreshLabel={t.add.ftp.refresh}
                upLabel={t.add.ftp.up}
                onNavigate={(path) => { setFtpRemotePath(path); void browseRemote(path) }}
                onUp={() => ftpRemoteParent && void browseRemote(ftpRemoteParent)}
                onSelect={chooseRemote}
                onOpenFile={openRemoteEntry}
                onOpenDirectory={openRemoteEntry}
                renderEntry={(entry) => ({ path: joinRemotePath(ftpRemotePath, entry.name), name: entry.name, type: entry.type, size: entry.size, modifiedAt: entry.modifiedAt })}
                icon={<Server size={13} />}
              />
            </div>

            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2 text-[9.5px]">
              <div className="min-w-0 truncate" dir="ltr">{ftpMode === 'download' ? (ftpRemoteSelected?.type === 'file' ? joinRemotePath(ftpRemotePath, ftpRemoteSelected.name) : t.add.ftp.pickRemote) : (ftpLocalSelected?.type === 'file' ? ftpLocalSelected.path : t.add.ftp.pickLocal)}</div>
              <div className="flex items-center gap-1 text-brand" aria-hidden="true"><ArrowDownToLine size={12} /><ArrowUp size={12} /></div>
              <div className="min-w-0 truncate text-end" dir="ltr">{ftpMode === 'download' ? ftpLocalPath : ftpRemotePath}</div>
            </div>

            {ftpMode === 'download' ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                <Labeled label={t.add.fileName}><input value={fileName} onChange={(e) => setFileName(e.target.value)} placeholder={ftpRemoteSelected?.name || 'file.zip'} aria-label={t.add.fileName} className="field h-9 w-full px-3 text-[10.5px]" dir="auto" /></Labeled>
                <Labeled label={t.add.saveTo}>
                  <div className="flex gap-1.5">
                    <input value={ftpLocalPath} onChange={(e) => setFtpLocalPath(e.target.value)} aria-label={t.add.saveTo} className="field h-9 min-w-0 flex-1 px-3 text-[10px]" dir="ltr" />
                    <button type="button" className="icon-btn h-9! w-9! border border-line" onClick={() => void chooseFtpDownloadDir()} aria-label={t.add.browse} title={t.add.browse}><FolderOpen size={13} /></button>
                  </div>
                </Labeled>
                <button type="button" className="btn btn-soft h-9 px-2.5 text-[9.5px]" onClick={() => void browseLocal(ftpLocalPath)} disabled={ftpLocalLoading}><RefreshCw size={12} />{t.add.ftp.refresh}</button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <Labeled label={t.add.ftp.remoteFolder}>
                  <div className="flex gap-1.5">
                    <input value={ftpRemotePath} onChange={(e) => setFtpRemotePath(e.target.value)} aria-label={t.add.ftp.remoteFolder} className="field h-9 min-w-0 flex-1 px-3 text-[10px]" dir="ltr" />
                    <button type="button" className="btn btn-soft h-9 px-2.5 text-[9px]" onClick={() => void browseRemote(ftpRemotePath)} disabled={ftpRemoteLoading}><RefreshCw size={12} />{t.add.ftp.refresh}</button>
                  </div>
                </Labeled>
                <div className="flex min-w-0 items-end gap-2">
                  <span className="min-w-0 flex-1 truncate pb-2 text-[9px] text-muted" dir="ltr">{ftpLocalSelected?.type === 'file' ? ftpLocalSelected.path : t.add.ftp.noFile}</span>
                  <button type="button" className="btn btn-soft h-9 shrink-0 px-2.5 text-[9.5px]" onClick={() => void chooseFtpFile()}><FolderOpen size={12} />{t.add.ftp.chooseFile}</button>
                </div>
              </div>
            )}

            <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[9.5px] leading-relaxed text-muted">
              <ShieldCheck size={13} className="mt-[1px] shrink-0 text-ok" />
              {t.add.ftp.note}
            </div>
          </div>
        ) : null}

        {tab === 'batch' ? (
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-line bg-elev/40 p-1">
              {(['list', 'pattern'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={busy}
                  aria-pressed={batchMode === mode}
                  onClick={() => {
                    setBatchMode(mode)
                    setError(null)
                  }}
                  className={cn(
                    'flex items-center justify-center gap-2 rounded-lg py-2 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-60',
                    batchMode === mode
                      ? 'bg-panel text-ink ring-1 ring-line2'
                      : 'text-muted hover:text-ink'
                  )}
                >
                  {mode === 'list' ? <List size={13} /> : <Asterisk size={13} />}
                  {mode === 'list' ? t.add.batch.modeList : t.add.batch.modePattern}
                </button>
              ))}
            </div>

            {batchMode === 'list' ? (
              <>
                <Labeled label={t.add.batch.linksLabel} hint={t.add.batch.linksHint}>
                  <textarea
                    value={batchText}
                    autoFocus
                    onChange={(e) => setBatchText(e.target.value)}
                    placeholder={'https://example.com/file-1.zip\nhttps://example.com/file-2.iso'}
                    aria-label={t.add.batch.linksLabel}
                    className="field min-h-[128px] w-full resize-y px-3 py-2 font-mono text-[11px] leading-relaxed"
                    dir="ltr"
                    disabled={busy}
                  />
                </Labeled>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-soft h-9 px-3 text-[11px]"
                    onClick={() => void pasteBatch()}
                    disabled={busy}
                  >
                    <ClipboardPaste size={14} />
                    {t.add.batch.paste}
                  </button>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="chip py-0! text-[9px]!">
                      {t.add.batch.entered.replace('{count}', String(batchParsed.entered))}
                    </span>
                    <span className="chip border-ok/25! py-0! text-[9px]! text-ok!">
                      {t.add.batch.valid.replace('{count}', String(batchParsed.valid.length))}
                    </span>
                    {batchParsed.invalid ? (
                      <span className="chip border-bad/25! py-0! text-[9px]! text-bad!">
                        {t.add.batch.invalid.replace('{count}', String(batchParsed.invalid))}
                      </span>
                    ) : null}
                    {batchParsed.duplicates ? (
                      <span className="chip border-warn/25! py-0! text-[9px]! text-warn!">
                        {t.add.batch.duplicatesRemoved.replace('{count}', String(batchParsed.duplicates))}
                      </span>
                    ) : null}
                  </div>
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <Labeled label={t.add.batch.patternLabel} hint={t.add.batch.patternHint}>
                  <div className="flex gap-1.5">
                    <input
                      value={patternUrl}
                      autoFocus
                      onChange={(e) => {
                        setPatternUrl(e.target.value)
                        setError(null)
                      }}
                      placeholder="https://example.com/files/part-*.zip"
                      aria-label={t.add.batch.patternLabel}
                      className="field h-9 min-w-0 flex-1 px-3 font-mono text-[11px]"
                      dir="ltr"
                      disabled={busy}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost h-9 shrink-0 px-3 text-[11px]"
                      onClick={() => void pastePattern()}
                      aria-label={t.add.pasteClipboard}
                      title={t.add.pasteClipboard}
                      disabled={busy}
                    >
                      <ClipboardPaste size={14} />
                    </button>
                  </div>
                </Labeled>

                <div className="rounded-xl border border-line bg-elev/30 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold text-muted">{t.add.batch.patternType}</span>
                    <div className="inline-grid grid-cols-2 gap-1 rounded-lg border border-line bg-elev/50 p-0.5">
                      {(['numbers', 'letters'] as const).map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          disabled={busy}
                          aria-pressed={patternKind === kind}
                          onClick={() => switchPatternKind(kind)}
                          className={cn(
                            'rounded-md px-3 py-1 text-[10.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-60',
                            patternKind === kind
                              ? 'bg-panel text-ink ring-1 ring-line2'
                              : 'text-muted hover:text-ink'
                          )}
                        >
                          {kind === 'numbers' ? t.add.batch.patternNumbers : t.add.batch.patternLetters}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div
                    className={cn(
                      'mt-3 grid grid-cols-2 gap-2.5',
                      patternKind === 'numbers' ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
                    )}
                  >
                    <Labeled label={t.add.batch.patternFrom}>
                      <input
                        value={patternFrom}
                        onChange={(e) => {
                          setPatternFrom(e.target.value)
                          setError(null)
                        }}
                        inputMode={patternKind === 'numbers' ? 'numeric' : 'text'}
                        maxLength={patternKind === 'letters' ? 1 : 12}
                        aria-label={t.add.batch.patternFrom}
                        className="field h-9 w-full px-3 text-[11px] tabular"
                        dir="ltr"
                        disabled={busy}
                      />
                    </Labeled>
                    <Labeled label={t.add.batch.patternTo}>
                      <input
                        value={patternTo}
                        onChange={(e) => {
                          setPatternTo(e.target.value)
                          setError(null)
                        }}
                        inputMode={patternKind === 'numbers' ? 'numeric' : 'text'}
                        maxLength={patternKind === 'letters' ? 1 : 12}
                        aria-label={t.add.batch.patternTo}
                        className="field h-9 w-full px-3 text-[11px] tabular"
                        dir="ltr"
                        disabled={busy}
                      />
                    </Labeled>
                    <Labeled label={t.add.batch.patternStep}>
                      <input
                        value={patternStep}
                        onChange={(e) => {
                          setPatternStep(e.target.value)
                          setError(null)
                        }}
                        inputMode="numeric"
                        maxLength={6}
                        aria-label={t.add.batch.patternStep}
                        className="field h-9 w-full px-3 text-[11px] tabular"
                        dir="ltr"
                        disabled={busy}
                      />
                    </Labeled>
                    {patternKind === 'numbers' ? (
                      <Labeled label={t.add.batch.patternDigits}>
                        <input
                          value={patternDigits}
                          onChange={(e) => {
                            setPatternDigits(e.target.value)
                            setError(null)
                          }}
                          inputMode="numeric"
                          maxLength={1}
                          aria-label={t.add.batch.patternDigits}
                          className="field h-9 w-full px-3 text-[11px] tabular"
                          dir="ltr"
                          disabled={busy}
                        />
                      </Labeled>
                    ) : null}
                  </div>
                </div>

                <div className="rounded-xl border border-line bg-elev/25 px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-semibold text-muted">{t.add.batch.patternPreview}</span>
                      {patternResult.ok ? (
                        <span className="chip border-ok/25! py-0! text-[9px]! text-ok! tabular">
                          {t.add.batch.valid.replace('{count}', String(patternResult.urls.length))}
                        </span>
                      ) : null}
                      {patternResult.wildcards > 1 ? (
                        <span className="text-[9.5px] text-faint">
                          {t.add.batch.patternMultiHint.replace('{count}', String(patternResult.wildcards))}
                        </span>
                      ) : null}
                    </div>
                    {patternResult.ok ? (
                      <button
                        type="button"
                        className="btn btn-ghost h-7 px-2 text-[10px]"
                        onClick={sendPatternToList}
                        disabled={busy}
                      >
                        <Pencil size={11} />
                        {t.add.batch.patternEditList}
                      </button>
                    ) : null}
                  </div>

                  {patternResult.ok ? (
                    <div className="mt-2 space-y-1 font-mono text-[10.5px] leading-snug text-ink" dir="ltr">
                      {patternResult.urls.slice(0, patternResult.urls.length > 4 ? 2 : 4).map((item) => (
                        <div key={item} className="truncate">{item}</div>
                      ))}
                      {patternResult.urls.length > 4 ? (
                        <>
                          <div className="font-sans text-[9.5px] text-faint tabular" dir="auto">
                            {t.add.batch.patternMore.replace('{count}', String(patternResult.urls.length - 3))}
                          </div>
                          <div className="truncate">{patternResult.urls[patternResult.urls.length - 1]}</div>
                        </>
                      ) : null}
                    </div>
                  ) : patternResult.error === 'empty' ? (
                    <p className="mt-1.5 text-[10px] leading-relaxed text-faint">{t.add.batch.patternEmpty}</p>
                  ) : (
                    <div className="mt-1.5 space-y-1">
                      <div className="flex items-start gap-1.5 text-[10px] text-bad">
                        <AlertCircle size={12} className="mt-[2px] shrink-0" />
                        <span>{patternErrorText}</span>
                      </div>
                      {patternResult.sample ? (
                        <div className="truncate font-mono text-[10px] text-faint" dir="ltr">
                          {patternResult.sample}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Labeled label={t.add.saveTo} hint={t.add.batch.saveHint}>
                <div className="flex gap-1.5">
                  <input
                    value={dir}
                    onChange={(e) => setDir(e.target.value)}
                    aria-label={t.add.saveTo}
                    className="field h-9 min-w-0 flex-1 px-3 text-[10.5px]"
                    dir="ltr"
                  />
                  <button
                    type="button"
                    className="icon-btn h-9! w-9! border border-line"
                    onClick={() => void chooseDir()}
                    aria-label={t.add.browse}
                  >
                    <FolderOpen size={14} />
                  </button>
                </div>
              </Labeled>
              <div className="rounded-xl border border-line bg-elev/30 px-3.5 py-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-[11px] font-semibold">{t.add.connections}</div>
                  <div className="chip text-[10px]! text-brand! tabular">{connections}</div>
                </div>
                <input
                  type="range"
                  min={1}
                  max={32}
                  value={connections}
                  onChange={(e) => setConnections(Number(e.target.value))}
                  aria-label={t.add.connections}
                  className="mt-2 w-full accent-[var(--c-brand)]"
                  disabled={busy}
                />
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[9.5px] leading-relaxed text-muted">
              <ShieldCheck size={13} className="mt-[1px] shrink-0 text-ok" />
              {t.add.batch.limit.replace('{count}', String(MAX_BATCH_URLS))}
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-line/70 bg-panel/60 px-6 py-3">
        <div className="hidden min-w-0 items-center gap-1.5 text-[9.5px] text-faint xl:flex">
          {tab === 'batch' ? (
            <>
              <ListPlus size={11} />
              {t.add.batch.validLinks.replace('{count}', String(activeBatchUrls.length))}
            </>
          ) : (
            <>
              {tab === 'torrent' ? <Magnet size={11} /> : tab === 'ftp' ? <Server size={11} /> : tab === 'video' ? <Youtube size={11} /> : tab === 'vod' ? <Film size={11} /> : <Globe size={11} />}
              {tab === 'ftp' ? (ftpHost || t.add.ftp.server) : hostOf(tab === 'torrent' ? magnet || torrentPath || '' : url)}
            </>
          )}
        </div>
        <div className="ms-auto flex shrink-0 items-center gap-2">
          <label className="hidden items-center gap-1.5 text-[10.5px] text-muted sm:flex">
            <ListChecks size={13} className="text-faint" />
            <span className="hidden md:inline">{copy.assignTo}</span>
            <select
              value={queueId}
              onChange={(e) => setQueueId(e.target.value)}
              aria-label={copy.assignTo}
              className="field h-8 max-w-[150px] cursor-pointer px-2 text-[11px]"
            >
              {settings.queues.map((queue) => (
                <option key={queue.id} value={queue.id} className="bg-panel text-ink">
                  {queue.id === DEFAULT_QUEUE_ID ? copy.defaultQueue : queue.name || copy.defaultQueue}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-ghost h-9 px-3.5 text-[11.5px]" onClick={requestClose} disabled={busy}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            onClick={() => void submit(false)}
            disabled={
              busy ||
              (tab === 'link' && !url.trim()) ||
              (tab === 'video' && (!yt || analyzing || (yt.isPlaylist && !(yt.entries || []).length))) ||
              (tab === 'vod' && (!yt || analyzing)) ||
              (tab === 'torrent' && !magnet.trim() && !torrentPath && !torrentData) ||
              (tab === 'batch' && !activeBatchUrls.length) ||
              (tab === 'ftp' && ftpInvalid)
            }
            className="btn btn-soft h-9 px-3.5 text-[11.5px]"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Clock size={14} />}
            {tab === 'ftp' && ftpMode === 'upload' ? t.add.ftp.uploadLater : t.add.startLater}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={
              busy ||
              (tab === 'link' && !url.trim()) ||
              (tab === 'video' && (!yt || analyzing || (yt.isPlaylist && !(yt.entries || []).length))) ||
              (tab === 'vod' && (!yt || analyzing)) ||
              (tab === 'torrent' && !magnet.trim() && !torrentPath && !torrentData) ||
              (tab === 'batch' && !activeBatchUrls.length) ||
              (tab === 'ftp' && ftpInvalid)
            }
            className="btn btn-primary h-9 min-w-[132px] px-4 text-[11.5px]"
          >
            {busy ? (
              <Loader2 size={14} className="animate-spin" />
            ) : tab === 'ftp' && ftpMode === 'upload' ? (
              <Upload size={14} />
            ) : (
              <ArrowDownToLine size={14} />
            )}
            {tab === 'batch'
              ? busy && batchProgress
                ? t.add.batch.addingCount
                    .replace('{done}', String(batchProgress.done))
                    .replace('{total}', String(batchProgress.total))
                : t.add.batch.addCount.replace('{count}', String(activeBatchUrls.length))
              : tab === 'torrent'
                ? t.add.addToQueue
                : tab === 'ftp'
                  ? ftpMode === 'upload'
                    ? t.add.ftp.upload
                    : t.add.start
                  : tab === 'video' && yt?.isPlaylist
                    ? t.add.downloadAll
                    : t.add.start}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function Labeled({
  label,
  hint,
  children,
  small
}: {
  label: string
  hint?: string
  children: React.ReactNode
  small?: boolean
}): React.JSX.Element {
  return (
    <div>
      <div className={cn('mb-1 flex items-center justify-between gap-2', small ? 'text-[9px]' : 'text-[10px]')}>
        <span className="font-semibold text-muted">{label}</span>
        {hint ? <span className="hidden truncate text-[9px] text-faint sm:block">{hint}</span> : null}
      </div>
      {children}
    </div>
  )
}

interface FtpBrowserRow {
  path: string
  name: string
  type: 'file' | 'directory' | 'link'
  size: number
  modifiedAt?: number
}

function FtpBrowserPanel<T>({
  title,
  path,
  parent,
  entries,
  selectedPath,
  loading,
  emptyText,
  nameLabel,
  sizeLabel,
  modifiedLabel,
  pathLabel,
  refreshLabel,
  upLabel,
  onNavigate,
  onUp,
  onSelect,
  onOpenFile,
  onOpenDirectory,
  renderEntry,
  icon
}: {
  title: string
  path: string
  parent: string | null
  entries: T[] | null
  selectedPath: string
  loading: boolean
  emptyText: string
  nameLabel: string
  sizeLabel: string
  modifiedLabel: string
  pathLabel: string
  refreshLabel: string
  upLabel: string
  onNavigate: (path: string) => void
  onUp: () => void
  onSelect: (entry: T) => void
  onOpenFile: (entry: T) => void
  onOpenDirectory: (entry: T) => void
  renderEntry: (entry: T) => FtpBrowserRow
  icon: ReactNode
}): React.JSX.Element {
  const [pathDraft, setPathDraft] = useState(path)
  useEffect(() => setPathDraft(path), [path])
  const rows = (entries || []).map(renderEntry)
  const displayPath = path.length > 38 ? `...${path.slice(-35)}` : path
  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-panel/65">
      <header className="flex h-9 shrink-0 items-center justify-between border-b border-line bg-elev/45 px-3">
        <span className="flex items-center gap-2 text-[10px] font-bold"><span className="text-brand">{icon}</span>{title}</span>
        <span className="flex items-center gap-1 text-[9px] text-muted">
          <button type="button" className="icon-btn h-6! w-6!" onClick={onUp} disabled={!parent || loading} aria-label={upLabel} title={upLabel}><ArrowUp size={12} /></button>
          <button type="button" className="icon-btn h-6! w-6!" onClick={() => onNavigate(path)} disabled={loading} aria-label={refreshLabel} title={refreshLabel}>{loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={11} />}</button>
        </span>
      </header>
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2.5">
        <span className="shrink-0 text-[8.5px] font-semibold text-muted">{pathLabel}</span>
          <input value={pathDraft} title={pathDraft} onChange={(event) => setPathDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') onNavigate(pathDraft) }} className="field h-6 min-w-0 flex-1 px-2 font-mono text-[9px]" dir="ltr" aria-label={pathLabel} />
      </div>
      <div className="grid h-7 shrink-0 grid-cols-[minmax(0,1fr)_65px_92px] items-center border-b border-line bg-elev/25 px-2.5 text-[8px] font-semibold text-muted">
        <span>{nameLabel}</span><span className="text-end">{sizeLabel}</span><span className="text-end">{modifiedLabel}</span>
      </div>
      <div className="min-h-[190px] flex-1 overflow-auto p-1">
        {loading && !entries ? <div className="flex h-full min-h-[150px] items-center justify-center gap-2 text-[10px] text-muted"><Loader2 size={13} className="animate-spin" />{title}</div> : null}
        {!loading && entries && rows.length === 0 ? <div className="grid h-full min-h-[150px] place-items-center text-[10px] text-faint">{emptyText}</div> : null}
        {rows.map((row, index) => {
          const entry = entries![index]
          const selected = selectedPath === row.path
          const folder = row.type === 'directory'
          return (
            <button key={row.path} type="button" onClick={() => onSelect(entry)} onDoubleClick={() => { if (folder) onOpenDirectory(entry) }} className={cn('grid h-8 w-full grid-cols-[minmax(0,1fr)_65px_92px] items-center gap-1 rounded px-1.5 text-start text-[9px] transition', selected ? 'bg-brand/15 text-ink ring-1 ring-brand/30' : 'text-muted hover:bg-elev/70 hover:text-ink')}>
              <span className="flex min-w-0 items-center gap-1.5"><span className={folder ? 'shrink-0 text-amber-400' : 'shrink-0 text-faint'}>{folder ? <Folder size={13} /> : <FileIcon size={12} />}</span><span className="truncate" dir="auto">{row.name}</span></span>
              <span className="truncate text-end tabular" dir="ltr">{folder ? '' : row.size ? formatBytes(row.size) : '-'}</span>
              <span className="truncate text-end tabular text-faint" dir="ltr">{formatListingDate(row.modifiedAt)}</span>
            </button>
          )
        })}
      </div>
      <footer className="flex h-6 shrink-0 items-center justify-between gap-2 border-t border-line px-2.5 text-[8px] text-faint" dir="ltr"><span className="truncate" title={path}>{displayPath}</span><span className="shrink-0">{rows.length} items</span></footer>
    </section>
  )
}
