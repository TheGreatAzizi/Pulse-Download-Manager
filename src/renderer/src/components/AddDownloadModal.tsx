import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  ChevronDown,
  ClipboardPaste,
  Clock,
  FileUp,
  Film,
  FolderOpen,
  Globe,
  ListChecks,
  ListPlus,
  Loader2,
  Magnet,
  Plus,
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
  FtpProbeResult,
  ProbeResult,
  YoutubeFormatOption,
  YoutubeProbe
} from '@shared/types'
import { DEFAULT_QUEUE_ID } from '@shared/queues'
import { MAX_BATCH_URLS, isDirectBatchUrl, manifestKind } from '@shared/urls'
import { useApp } from '../state'
import { queueCopy } from '../queueI18n'
import { Modal } from './Modal'
import { cleanIpcError, cn, formatBytes, formatDuration, hostOf } from '../lib/format'

type Tab = 'link' | 'video' | 'vod' | 'torrent' | 'batch' | 'ftp'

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
  const { addOpen, closeAdd, addInitial, t, settings, lang, pushToast, setSelectedId, setView, tasks } =
    useApp()
  const copy = queueCopy[lang]

  const [tab, setTab] = useState<Tab>('link')
  const [url, setUrl] = useState('')
  const [magnet, setMagnet] = useState('')
  const [dir, setDir] = useState(settings.downloadDir)
  const [queueId, setQueueId] = useState(settings.defaultQueueId)
  const [fileName, setFileName] = useState('')
  const [probe, setProbe] = useState<ProbeResult | null>(null)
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
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)
  const [ftpMode, setFtpMode] = useState<'download' | 'upload'>('download')
  const [ftpHost, setFtpHost] = useState('')
  const [ftpPort, setFtpPort] = useState('21')
  const [ftpSecure, setFtpSecure] = useState(false)
  const [ftpUser, setFtpUser] = useState('')
  const [ftpPass, setFtpPass] = useState('')
  const [ftpRemote, setFtpRemote] = useState('')
  const [ftpProbe, setFtpProbe] = useState<FtpProbeResult | null>(null)
  const [ftpLocal, setFtpLocal] = useState('')
  const [ftpTesting, setFtpTesting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const skipAuto = useRef(false)

  const batchParsed = useMemo(() => parseBatch(batchText), [batchText])

  const requestClose = (): void => {
    if (busy) return
    closeAdd()
  }

  useEffect(() => {
    if (!addOpen) return
    setError(null)
    setProbe(null)
    setYt(null)
    setBusy(false)
    setAnalyzing(false)
    setFileName('')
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
    setBatchProgress(null)
    setFtpMode('download')
    setFtpHost('')
    setFtpPort('21')
    setFtpSecure(false)
    setFtpUser('')
    setFtpPass('')
    setFtpRemote('')
    setFtpProbe(null)
    setFtpLocal('')
    setFtpTesting(false)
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
    setAnalyzing(true)
    setError(null)
    try {
      const result = await window.pulse.probe(target)
      setProbe(result)
      setFileName(result.fileName)
      if (!/^magnet:/i.test(target)) setUrl(result.finalUrl || target)
    } catch (err) {
      setProbe(null)
      setError(cleanIpcError(err, t.add.errorProbe))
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

  const probeFtp = async (input: FtpConnectInput): Promise<void> => {
    setFtpTesting(true)
    setError(null)
    try {
      const result = await window.pulse.probeFtp(input)
      setFtpProbe(result)
      setFileName(result.fileName)
      setFtpRemote(result.remotePath)
    } catch (err) {
      setFtpProbe(null)
      setError(cleanIpcError(err, t.add.ftp.errorProbe))
    } finally {
      setFtpTesting(false)
    }
  }

  const analyzeFtp = async (): Promise<void> => {
    if (!ftpHost.trim()) {
      setError(t.add.ftp.errorHost)
      return
    }
    if (!ftpRemote.trim()) {
      setError(t.add.ftp.errorPath)
      return
    }
    await probeFtp({
      host: ftpHost.trim(),
      port: ftpPortNumber(),
      secure: ftpSecure,
      username: ftpUser.trim() || undefined,
      password: ftpPass || undefined,
      remotePath: ftpRemote.trim()
    })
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
      setFtpRemote(path)
      setFtpProbe(null)
      setUrl('')
      setTab('ftp')
      setError(null)
      void probeFtp({
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : undefined,
        secure: parsed.protocol === 'ftps:',
        username: decodeURIComponent(parsed.username || '') || undefined,
        password: decodeURIComponent(parsed.password || '') || undefined,
        remotePath: path
      })
    } catch {
      setError(t.add.errorUrl)
    }
  }

  const chooseFtpFile = async (): Promise<void> => {
    const chosen = await window.pulse.chooseFile()
    if (!chosen) return
    setFtpLocal(chosen)
    setError(null)
  }

  const pasteBatch = async (): Promise<void> => {
    const text = (await window.pulse.readClipboard()).trim()
    if (!text) {
      pushToast('info', t.toast.clipboard)
      return
    }
    setBatchText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${text}` : text))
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
    if (!ftpRemote.trim()) {
      setError(t.add.ftp.errorPath)
      return
    }
    if (ftpMode === 'upload' && !ftpLocal) {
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
        remotePath: ftpRemote.trim(),
        direction: ftpMode,
        localPath: ftpMode === 'upload' ? ftpLocal : undefined,
        fileName: ftpMode === 'download' ? fileName.trim() || undefined : undefined,
        dir,
        queueId,
        start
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
            start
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
    const { valid } = batchParsed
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
          start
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
          start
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
          start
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
          start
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
  const ftpInvalid = !ftpHost.trim() || !ftpRemote.trim() || (ftpMode === 'upload' && !ftpLocal)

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

            {probe ? (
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Labeled label={t.add.fileName}>
                <input
                  value={fileName}
                  onChange={(e) => setFileName(e.target.value)}
                  placeholder={probe?.fileName || 'file.zip'}
                  aria-label={t.add.fileName}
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
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-line bg-elev/40 p-1">
              {(['download', 'upload'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setFtpMode(mode)
                    setFtpProbe(null)
                    setFtpRemote('')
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_92px_auto] sm:items-end">
              <Labeled label={t.add.ftp.server}>
                <input
                  value={ftpHost}
                  autoFocus
                  onChange={(e) => {
                    setFtpHost(e.target.value)
                    setFtpProbe(null)
                  }}
                  placeholder="ftp.example.com"
                  aria-label={t.add.ftp.server}
                  className="field h-10 w-full px-3 text-[11.5px]"
                  dir="ltr"
                />
              </Labeled>
              <Labeled label={t.add.ftp.port}>
                <input
                  value={ftpPort}
                  onChange={(e) => setFtpPort(e.target.value.replace(/[^\d]/g, ''))}
                  inputMode="numeric"
                  placeholder="21"
                  aria-label={t.add.ftp.port}
                  className="field h-10 w-full px-3 text-[11.5px]"
                  dir="ltr"
                />
              </Labeled>
              <button
                type="button"
                onClick={() => setFtpSecure((value) => !value)}
                className={cn(
                  'flex h-10 items-center gap-2 rounded-lg border px-3 text-[10.5px] font-semibold transition',
                  ftpSecure
                    ? 'border-ok/40 bg-ok/10 text-ok'
                    : 'border-line bg-elev/25 text-muted hover:text-ink'
                )}
                aria-pressed={ftpSecure}
              >
                <span
                  className={cn(
                    'grid h-4 w-4 place-items-center rounded border',
                    ftpSecure ? 'border-ok bg-ok text-white' : 'border-line2'
                  )}
                >
                  {ftpSecure ? <Check size={10} strokeWidth={3} /> : null}
                </span>
                {t.add.ftp.secure}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Labeled label={t.add.ftp.username} hint={t.add.ftp.anonymousHint}>
                <input
                  value={ftpUser}
                  onChange={(e) => setFtpUser(e.target.value)}
                  autoComplete="username"
                  placeholder="anonymous"
                  aria-label={t.add.ftp.username}
                  className="field h-9 w-full px-3 text-[11.5px]"
                  dir="ltr"
                />
              </Labeled>
              <Labeled label={t.add.ftp.password}>
                <input
                  value={ftpPass}
                  onChange={(e) => setFtpPass(e.target.value)}
                  type="password"
                  autoComplete="current-password"
                  aria-label={t.add.ftp.password}
                  className="field h-9 w-full px-3 text-[11.5px]"
                  dir="ltr"
                />
              </Labeled>
            </div>

            {ftpMode === 'download' ? (
              <>
                <Labeled label={t.add.ftp.remoteFile} hint={t.add.ftp.remoteFileHint}>
                  <div className="flex gap-2">
                    <input
                      value={ftpRemote}
                      onChange={(e) => {
                        setFtpRemote(e.target.value)
                        setFtpProbe(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void analyzeFtp()
                      }}
                      placeholder="/folder/file.zip"
                      aria-label={t.add.ftp.remoteFile}
                      className="field h-10 min-w-0 flex-1 px-3 text-[11.5px]"
                      dir="ltr"
                    />
                    <button
                      type="button"
                      className="btn btn-soft h-10 px-3.5 text-[11px]"
                      onClick={() => void analyzeFtp()}
                      disabled={ftpTesting || busy}
                    >
                      {ftpTesting ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />}
                      {ftpTesting ? t.add.analyzing : t.add.analyze}
                    </button>
                  </div>
                </Labeled>

                {ftpProbe ? (
                  <div className="anim-rise rounded-xl border border-line bg-elev/45 p-3">
                    <div className="flex items-center gap-3">
                      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/12 text-brand">
                        <Server size={17} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-semibold" dir="auto">
                          {ftpProbe.fileName}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-muted">
                          <span dir="ltr">{ftpHost}</span>
                          <span>·</span>
                          <span className="tabular" dir="ltr">
                            {ftpProbe.size ? formatBytes(ftpProbe.size) : t.row.unknownSize}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Labeled label={t.add.fileName}>
                    <input
                      value={fileName}
                      onChange={(e) => setFileName(e.target.value)}
                      placeholder={ftpProbe?.fileName || 'file.zip'}
                      aria-label={t.add.fileName}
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
                </div>
              </>
            ) : (
              <>
                <Labeled label={t.add.ftp.chooseFile} hint={t.add.ftp.uploadNote}>
                  <button
                    type="button"
                    onClick={() => void chooseFtpFile()}
                    disabled={busy}
                    className="flex w-full items-center gap-3 rounded-xl border border-dashed border-line2 bg-elev/20 px-3 py-3 text-start transition hover:border-brand/40 hover:bg-elev/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand/12 text-brand">
                      <FileUp size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11.5px] font-semibold" dir="auto">
                        {ftpLocal ? baseName(ftpLocal) : t.add.ftp.noFile}
                      </span>
                      {ftpLocal ? (
                        <span className="mt-0.5 block truncate text-[9.5px] text-faint" dir="ltr">
                          {ftpLocal}
                        </span>
                      ) : null}
                    </span>
                    <FolderOpen size={15} className="shrink-0 text-faint" />
                  </button>
                </Labeled>

                <Labeled label={t.add.ftp.remoteFolder} hint={t.add.ftp.remoteFolderHint}>
                  <input
                    value={ftpRemote}
                    onChange={(e) => setFtpRemote(e.target.value)}
                    placeholder="/uploads/"
                    aria-label={t.add.ftp.remoteFolder}
                    className="field h-10 w-full px-3 text-[11.5px]"
                    dir="ltr"
                  />
                </Labeled>
              </>
            )}

            <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[9.5px] leading-relaxed text-muted">
              <ShieldCheck size={13} className="mt-[1px] shrink-0 text-ok" />
              {t.add.ftp.note}
            </div>
          </div>
        ) : null}

        {tab === 'batch' ? (
          <div className="space-y-3.5">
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
              {t.add.batch.validLinks.replace('{count}', String(batchParsed.valid.length))}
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
              (tab === 'batch' && !batchParsed.valid.length) ||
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
              (tab === 'batch' && !batchParsed.valid.length) ||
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
                : t.add.batch.addCount.replace('{count}', String(batchParsed.valid.length))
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
