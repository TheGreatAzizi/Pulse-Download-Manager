import { useState } from 'react'
import { Download, ExternalLink, Loader2, Search, SkipForward } from 'lucide-react'
import type { JamendoSearchResult, JamendoTrack } from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError } from '../lib/format'

export function JamendoBrowser(): React.JSX.Element {
  const { t, settings, pushToast } = useApp()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<JamendoSearchResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [index, setIndex] = useState(0)
  const [downloading, setDownloading] = useState<string[]>([])

  const search = async (nextIndex = 0): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const data = await window.pulse.jamendoSearch(query, nextIndex)
      setResult(nextIndex ? { ...data, items: [...(result?.items || []), ...data.items] } : data)
      setIndex(nextIndex)
    } catch (err) {
      setError(cleanIpcError(err, t.jamendo.error))
    } finally {
      setLoading(false)
    }
  }

  const download = async (track: JamendoTrack): Promise<void> => {
    setDownloading((items) => [...items, track.id])
    try {
      await window.pulse.addDownload({
        url: track.downloadUrl,
        fileName: `${safeName(track.artist)} - ${safeName(track.title)}.mp3`,
        dir: `${settings.downloadDir}/Jamendo`,
        title: `${track.title} - ${track.artist} · Jamendo`,
        thumbnail: track.coverUrl || undefined
      })
      pushToast('success', t.jamendo.queued)
    } catch (err) {
      pushToast('error', cleanIpcError(err, t.jamendo.downloadError))
    } finally {
      setDownloading((items) => items.filter((id) => id !== track.id))
    }
  }

  const seconds = (value: number): string => `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="shrink-0 border-b border-line/60 px-5 py-3">
      <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void search(0) }}>
        <div className="relative min-w-0 flex-1"><Search size={15} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.jamendo.searchPlaceholder} aria-label={t.jamendo.searchPlaceholder} className="field h-10 w-full ps-9 pe-3 text-[12px]" /></div>
        <button type="submit" className="btn btn-primary h-10 px-4 text-[12px]" disabled={loading || !query.trim()}>{loading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}{t.jamendo.search}</button>
      </form>
      <p className="mt-2 text-[10.5px] leading-relaxed text-muted">{t.jamendo.licenseNote}</p>
    </div>
    <div className="scroll-y min-h-0 flex-1 px-5 py-4">
      {error ? <div role="alert" className="rounded-xl border border-bad/30 bg-bad/8 p-4 text-[12px] text-bad">{error}</div> : null}
      {loading && !result ? <Loader2 size={28} className="mx-auto mt-16 animate-spin text-brand" /> : null}
      {result ? <>
        <div className="mb-3 flex items-baseline gap-2"><h2 className="text-[14px] font-bold">Jamendo</h2><span className="text-[11px] text-faint">{result.total} {t.jamendo.results}</span></div>
        <div className="space-y-2">{result.items.map((track) => <article key={track.id} className="flex items-center gap-3 rounded-xl border border-line/70 bg-panel/45 p-3">
          {track.coverUrl ? <img src={track.coverUrl} alt="" className="h-12 w-12 rounded-lg object-cover" loading="lazy" /> : <div className="grid h-12 w-12 place-items-center rounded-lg bg-brand/10 text-brand"><Download size={18} /></div>}
          <div className="min-w-0 flex-1"><h3 className="truncate text-[12px] font-semibold" dir="auto">{track.title}</h3><p className="truncate text-[10.5px] text-muted" dir="auto">{track.artist} · {track.album}</p></div>
          <span className="hidden text-[10px] text-faint sm:inline">{seconds(track.duration)}</span>
          <button type="button" onClick={() => void download(track)} disabled={downloading.includes(track.id)} className="btn btn-primary h-8 px-2.5 text-[10px]">{downloading.includes(track.id) ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}{t.jamendo.download}</button>
          <button type="button" onClick={() => void window.pulse.openExternal(track.licenseUrl || track.pageUrl)} className="icon-btn h-8 w-8" title={t.jamendo.license} aria-label={t.jamendo.license}><ExternalLink size={14} /></button>
          <button type="button" onClick={() => void window.pulse.openExternal(track.pageUrl)} className="icon-btn h-8 w-8" title={t.jamendo.open} aria-label={t.jamendo.open}><ExternalLink size={14} /></button>
        </article>)}</div>
        {result.items.length < result.total ? <button type="button" disabled={loading} onClick={() => void search(index + 25)} className="btn btn-ghost mx-auto mt-4 flex h-9 px-4 text-[12px]">{loading ? <Loader2 size={14} className="animate-spin" /> : <SkipForward size={14} />}{t.jamendo.next}</button> : null}
        {result.items.length === 0 ? <p className="py-10 text-center text-[12px] text-faint">{t.jamendo.empty}</p> : null}
      </> : !loading && !error ? <div className="mt-16 text-center text-[12px] text-faint">{t.jamendo.empty}</div> : null}
    </div>
  </div>
}

function safeName(value: string): string { return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) }
