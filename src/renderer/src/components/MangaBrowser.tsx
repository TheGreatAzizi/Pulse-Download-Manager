import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, BookOpen, Check, Download, ExternalLink, ImageOff, Loader2, RefreshCw, Search } from 'lucide-react'
import type { MangaChapter, MangaDetails, MangaSearchItem, MangaSearchResult } from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError, cn } from '../lib/format'

export function MangaBrowser(): React.JSX.Element {
  const { t, settings, pushToast } = useApp()
  const [term, setTerm] = useState('')
  const [result, setResult] = useState<MangaSearchResult | null>(null)
  const [selected, setSelected] = useState<MangaDetails | null>(null)
  const [language, setLanguage] = useState('en')
  const [loading, setLoading] = useState(false)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const requestId = useRef(0)

  const search = useCallback(async (value: string, nextPage = 1): Promise<void> => {
    const query = value.trim()
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const next = await window.pulse.mangaSearch(query, nextPage)
      if (id !== requestId.current) return
      setResult((previous) => nextPage === 1 ? next : previous ? { ...next, items: [...previous.items, ...next.items] } : next)
      setPage(nextPage)
      if (nextPage === 1) setSelected(null)
    } catch (err) {
      if (id === requestId.current) { setError(cleanIpcError(err, t.manga.error)); setResult(null) }
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [t.manga.error])

  useEffect(() => { setTerm(''); void search('') }, [])

  const openManga = async (item: MangaSearchItem): Promise<void> => {
    setDetailsLoading(true)
    try {
      setSelected(await window.pulse.mangaDetails(item.id))
      setChosen(new Set())
    } catch (err) { pushToast('error', cleanIpcError(err, t.manga.error)) }
    finally { setDetailsLoading(false) }
  }

  const addChapter = async (chapter: MangaChapter): Promise<void> => {
    try {
      const pages = await window.pulse.mangaChapterPages(chapter.id)
      await Promise.all(pages.map((url, index) => window.pulse.addDownload({
        url, fileName: `${String(index + 1).padStart(3, '0')}.jpg`, dir: `${settings.downloadDir}/Manga/${safeName(selected?.title || 'Manga')}/${safeName(chapter.name)}`,
        title: `${selected?.title || 'Manga'} - ${chapter.name}`, thumbnail: selected?.coverUrl
      })))
      pushToast('success', t.manga.added)
    } catch (err) { pushToast('error', cleanIpcError(err, t.manga.pageError)) }
  }

  const addSelected = async (): Promise<void> => {
    const chapters = selected?.chapters.filter((chapter) => chosen.has(chapter.id)) || []
    for (const chapter of chapters) await addChapter(chapter)
    setChosen(new Set())
  }

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="shrink-0 border-b border-line/60 px-5 py-3">
      <div className="mb-3 flex items-start gap-2 rounded-lg border border-warn/25 bg-warn/8 px-3 py-2 text-[11.5px] leading-relaxed text-warn"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>{t.manga.networkNote}</span></div>
      <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void search(term) }}>
        <div className="relative min-w-0 flex-1"><Search size={15} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
          <input value={term} onChange={(event) => setTerm(event.target.value)} placeholder={t.manga.searchPlaceholder} aria-label={t.manga.searchPlaceholder} className="field h-10 w-full ps-9 pe-3 text-[12px]" dir="auto" />
        </div><button type="submit" className="btn btn-primary h-10 px-4 text-[12px]" disabled={loading}>{loading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}{t.manga.search}</button>
      </form>
      <div className="mt-2 flex flex-wrap items-center gap-1.5"><span className="text-[10px] font-semibold text-faint">{t.manga.quick}</span>{t.manga.popularQueries.map((query) => <button key={query} type="button" className="chip h-6 rounded-md! px-2.5! text-[9.5px]" onClick={() => { setTerm(query); void search(query) }}>{query}</button>)}</div>
    </div>
    <div className="scroll-y min-h-0 flex-1 px-5 py-4">
      {selected ? <Details details={selected} language={language} setLanguage={(next) => { setLanguage(next); void window.pulse.mangaDetails(selected.id, next).then(setSelected).catch((err) => pushToast('error', cleanIpcError(err, t.manga.error))) }} chosen={chosen} setChosen={setChosen} onBack={() => setSelected(null)} onAdd={addChapter} onAddSelected={() => void addSelected()} t={t.manga} />
        : error ? <div className="mx-auto mt-12 max-w-lg rounded-xl border border-bad/30 bg-bad/8 p-4 text-[11px] text-bad">{error}<button type="button" onClick={() => void search(term)} className="btn btn-soft mt-3 h-8 px-3 text-[10px]"><RefreshCw size={12} />{t.manga.retry}</button></div>
        : loading && !result ? <div className="mt-16 text-center text-muted"><Loader2 size={26} className="mx-auto animate-spin text-brand" /></div>
        : result ? <><div className="mb-3 flex items-baseline gap-2"><h2 className="text-[14px] font-bold">Asura Scans</h2><span className="text-[11px] text-faint">{result.total} {t.manga.results}</span></div><div className="grid grid-cols-1 gap-2.5 2xl:grid-cols-2">{result.items.map((item) => <MangaCard key={item.id} item={item} onOpen={() => void openManga(item)} t={t.manga} />)}</div>{result.items.length < result.total ? <button type="button" disabled={loading} onClick={() => void search(term, page + 1)} className="btn btn-ghost mx-auto mt-4 flex h-9 px-4 text-[12px]"><RefreshCw size={14} />{t.manga.loadMore}</button> : null}</> : null}
    </div>
    {detailsLoading ? <div className="pointer-events-none fixed inset-0 z-30 grid place-items-center bg-app/30"><Loader2 size={28} className="animate-spin text-brand" /></div> : null}
  </div>
}

function safeName(value: string): string { return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120) }

function MangaCard({ item, onOpen, t }: { item: MangaSearchItem; onOpen: () => void; t: any }): React.JSX.Element {
  const [imageState, setImageState] = useState<'loading' | 'ready' | 'error'>('loading')
  return <article className="group rounded-xl border border-line/70 bg-panel/45 p-3.5 transition hover:border-brand/35 hover:bg-panel/70"><div className="flex gap-3"><div className="relative h-24 w-16 shrink-0 overflow-hidden rounded-lg border border-line/70 bg-elev2">{imageState !== 'ready' ? <div className="absolute inset-0 grid place-items-center text-faint">{imageState === 'loading' ? <Loader2 size={18} className="animate-spin" /> : <ImageOff size={18} />}</div> : null}{item.coverUrl ? <img src={item.coverUrl} alt="" className={cn('h-full w-full object-cover transition-opacity', imageState === 'ready' ? 'opacity-100' : 'opacity-0')} loading="lazy" onLoad={() => setImageState('ready')} onError={() => setImageState('error')} /> : null}</div><div className="min-w-0 flex-1"><button type="button" onClick={onOpen} className="text-start text-[14px] font-semibold hover:text-brand">{item.title}</button><p className="mt-1 line-clamp-3 text-[12px] leading-relaxed text-muted">{item.description || '-'}</p><div className="mt-1.5 flex flex-wrap gap-1.5 text-[10.5px] text-faint">{item.status ? <span className="chip h-5 rounded-md! px-1.5!">{item.status}</span> : null}{item.year ? <span>{item.year}</span> : null}</div></div></div><button type="button" onClick={onOpen} className="btn btn-soft mt-2.5 h-8 px-3 text-[11px]"><BookOpen size={13} />{t.chapters}</button></article>
}

function Details({ details, language, setLanguage, chosen, setChosen, onBack, onAdd, onAddSelected, t }: { details: MangaDetails; language: string; setLanguage: (value: string) => void; chosen: Set<string>; setChosen: (value: Set<string>) => void; onBack: () => void; onAdd: (chapter: MangaChapter) => void; onAddSelected: () => void; t: any }): React.JSX.Element {
  const toggle = (id: string): void => { const next = new Set(chosen); next.has(id) ? next.delete(id) : next.add(id); setChosen(next) }
  const sourceUrl = `https://asurascans.com/comics/${details.id}`
  return <div className="mx-auto max-w-4xl"><div className="flex items-start gap-3"><button type="button" onClick={onBack} className="icon-btn h-9 w-9"><ArrowLeft size={17} /></button>{details.coverUrl ? <img src={details.coverUrl} alt="" className="h-24 w-16 rounded-lg object-cover" /> : null}<div className="min-w-0 flex-1"><h2 className="text-[17px] font-bold">{details.title}</h2><p className="mt-1.5 text-[13px] leading-relaxed text-muted">{details.description || '-'}</p><div className="mt-2 text-[11px] leading-relaxed text-faint">{details.authors.length ? `${t.authors}: ${details.authors.join(', ')}` : ''}{details.status ? ` · ${details.status}` : ''}{details.year ? ` · ${details.year}` : ''}</div></div><button type="button" onClick={() => void window.pulse.openExternal(sourceUrl)} className="btn btn-ghost h-9 px-3 text-[11px]"><ExternalLink size={14} />{t.openSource}</button></div><div className="mt-5 flex flex-wrap items-center gap-2"><h3 className="text-[14px] font-bold">{t.chapters}</h3><button type="button" onClick={() => setChosen(new Set(details.chapters.map((chapter) => chapter.id)))} className="btn btn-ghost ms-auto h-9 px-3 text-[11px]"><Check size={14} />{t.selectAll}</button>{chosen.size ? <button type="button" onClick={onAddSelected} className="btn btn-primary h-9 px-3 text-[11px]"><Download size={14} />{t.downloadSelected} ({chosen.size})</button> : null}</div><div className="mt-2 space-y-1.5">{details.chapters.length ? details.chapters.map((chapter) => <div key={chapter.id} className="flex items-center gap-2.5 rounded-lg border border-line/70 bg-panel/45 px-3 py-2.5"><button type="button" onClick={() => toggle(chapter.id)} className={cn('grid h-6 w-6 place-items-center rounded border', chosen.has(chapter.id) ? 'border-brand bg-brand text-white' : 'border-line2 text-transparent')}><Check size={14} /></button><span className="min-w-0 flex-1 truncate text-[12.5px]">{chapter.name}</span><span className="text-[11px] text-faint">{chapter.pages} {t.pages}</span><button type="button" onClick={() => onAdd(chapter)} className="btn btn-soft h-8 px-2.5 text-[10.5px]"><Download size={12} />{t.download}</button></div>) : <div className="rounded-xl border border-line/70 p-4 text-[12px] text-faint">{t.noChapters}</div>}</div></div>
}
