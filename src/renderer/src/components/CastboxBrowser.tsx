import { useState } from 'react'
import { Download, ExternalLink, Loader2, Podcast, Search } from 'lucide-react'
import type { PodcastEpisode, PodcastSearchResult, PodcastShow } from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError } from '../lib/format'

export function CastboxBrowser(): React.JSX.Element {
  const { t, settings, pushToast } = useApp()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<PodcastSearchResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState<string[]>([])

  const search = async (): Promise<void> => {
    setLoading(true)
    setError('')
    try { setResult(await window.pulse.castboxSearch(query)) }
    catch (err) { setError(cleanIpcError(err, t.podcast.error)) }
    finally { setLoading(false) }
  }

  const download = async (show: PodcastShow, episode: PodcastEpisode): Promise<void> => {
    setDownloading((items) => [...items, episode.id])
    try {
      await window.pulse.addDownload({
        url: episode.audioUrl,
        fileName: `${safeName(episode.title)}${extension(episode.audioUrl)}`,
      dir: `${settings.downloadDir.replace(/[\\/]$/, '')}/Podcasts/${safeName(show.title)}`,
        title: `${episode.title} · ${show.title}`,
        thumbnail: episode.imageUrl || show.imageUrl,
        podcast: {
          showTitle: show.title,
          episodeTitle: episode.title,
          publisher: show.publisher,
          publishedAt: episode.publishedAt,
          duration: episode.duration,
          feedUrl: show.feedUrl
        }
      })
      pushToast('success', t.podcast.queued)
    } catch (err) { pushToast('error', cleanIpcError(err, t.podcast.downloadError)) }
    finally { setDownloading((items) => items.filter((id) => id !== episode.id)) }
  }

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="shrink-0 border-b border-line/60 px-5 py-3">
      <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void search() }}>
        <div className="relative min-w-0 flex-1"><Search size={15} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.podcast.searchPlaceholder} aria-label={t.podcast.searchPlaceholder} className="field h-10 w-full ps-9 pe-3 text-[12px]" /></div>
        <button type="submit" disabled={loading || !query.trim()} className="btn btn-primary h-10 px-4 text-[12px]">{loading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}{t.podcast.search}</button>
      </form>
      <p className="mt-2 text-[10.5px] leading-relaxed text-muted">{t.podcast.searchHint}</p>
    </div>
    <div className="scroll-y min-h-0 flex-1 space-y-3 px-5 py-4">
      {error ? <div role="alert" className="rounded-xl border border-bad/30 bg-bad/8 p-4 text-[12px] text-bad">{error}</div> : null}
      {loading && !result ? <Loader2 size={28} className="mx-auto mt-16 animate-spin text-brand" /> : null}
      {result?.items.map((show) => <ShowCard key={show.id} show={show} t={t.podcast} downloading={downloading} onDownload={(episode) => void download(show, episode)} />)}
      {result && result.items.length === 0 ? <p className="py-12 text-center text-[12px] text-faint">{t.podcast.empty}</p> : null}
      {!result && !loading && !error ? <p className="mt-16 text-center text-[12px] text-faint">{t.podcast.empty}</p> : null}
    </div>
  </div>
}

function ShowCard({ show, t, downloading, onDownload }: { show: PodcastShow; t: any; downloading: string[]; onDownload: (episode: PodcastEpisode) => void }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  return <article className="overflow-hidden rounded-xl border border-line/70 bg-panel/45">
    <div className="flex items-center gap-3 p-3">
      {show.imageUrl ? <img src={show.imageUrl} alt="" className="h-14 w-14 rounded-lg object-cover" loading="lazy" /> : <div className="grid h-14 w-14 place-items-center rounded-lg bg-brand/10 text-brand"><Podcast size={22} /></div>}
      <div className="min-w-0 flex-1"><h2 className="truncate text-[13px] font-semibold" dir="auto">{show.title}</h2><p className="truncate text-[10.5px] text-muted" dir="auto">{show.publisher}</p><p className="mt-0.5 line-clamp-2 text-[10px] text-faint">{show.description}</p></div>
      <button type="button" onClick={() => setExpanded(!expanded)} className="btn btn-soft h-8 px-2.5 text-[10px]">{t.episode} ({show.episodes.length})</button>
      <button type="button" onClick={() => void window.pulse.openExternal(show.castboxUrl)} className="icon-btn h-8 w-8" title={t.open} aria-label={t.open}><ExternalLink size={14} /></button>
    </div>
    {expanded ? <div className="border-t border-line/60 px-3 py-2">
      {show.episodes.length ? <div className="space-y-1.5">{show.episodes.map((episode) => <div key={episode.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-elev/50">
        <div className="min-w-0 flex-1"><div className="truncate text-[11px] font-medium" dir="auto">{episode.title}</div><div className="truncate text-[9.5px] text-faint">{episode.publishedAt || ''}{episode.duration ? ` · ${duration(episode.duration)}` : ''}</div></div>
        <button type="button" onClick={() => onDownload(episode)} disabled={downloading.includes(episode.id)} className="btn btn-primary h-7 px-2 text-[9.5px]">{downloading.includes(episode.id) ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}{t.download}</button>
      </div>)}</div> : <p className="py-3 text-center text-[10.5px] text-faint">{t.noEpisodes}</p>}
    </div> : null}
  </article>
}

function safeName(value: string): string { return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) }
function extension(url: string): string { try { const ext = new URL(url).pathname.match(/\.(mp3|m4a|m4b|aac|ogg|opus|wav|flac)(?:$|\/)/i)?.[1]; return ext ? `.${ext.toLowerCase()}` : '.mp3' } catch { return '.mp3' } }
function duration(value: number): string { return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}` }
