import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, BookOpen, Check, ChevronLeft, ChevronRight, Download, ExternalLink, ImageOff, Loader2, Maximize2, Minimize2, RefreshCw, Search, X } from 'lucide-react'
import type { MangaChapter, MangaDetails, MangaSearchItem, MangaSearchResult } from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError, cn } from '../lib/format'
import { mediaUrl } from '../media'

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
  const [reading, setReading] = useState<{ chapter: MangaChapter; pages: string[] } | null>(null)
  const [readerLoading, setReaderLoading] = useState(false)
  const [readerPage, setReaderPage] = useState(0)
  const [readingDirection, setReadingDirection] = useState<'ltr' | 'rtl'>('ltr')
  const [fitWidth, setFitWidth] = useState(true)
  const [continuous, setContinuous] = useState(true)
  const [readerFullscreen, setReaderFullscreen] = useState(false)
  const [readerProgress, setReaderProgress] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem('pulse.manhwa.reader-progress') || '{}') as Record<string, number> }
    catch { return {} }
  })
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
      setSelected(await window.pulse.mangaDetails(item.id, item.sourceId))
      setChosen(new Set())
    } catch (err) {
      const message = cleanIpcError(err, t.manga.error)
      pushToast('error', message || t.manga.detailOpenFailed)
    }
    finally { setDetailsLoading(false) }
  }

  const addChapter = async (chapter: MangaChapter): Promise<void> => {
    try {
      const pages = await window.pulse.mangaChapterPages(chapter.id)
      const seriesName = safeName(selected?.title || 'Manhwa')
      const chapterName = safeName(chapter.name)
      await Promise.all(pages.map((url, index) => window.pulse.addDownload({
        url,
        fileName: `${String(index + 1).padStart(3, '0')}.jpg`,
        dir: `${settings.downloadDir}/Manhwa/${seriesName}/${chapterName}`,
        title: `${selected?.title || 'Manhwa'} - ${chapter.name}`,
        thumbnail: selected?.coverUrl
      })))
      pushToast('success', t.manga.added)
    } catch (err) { pushToast('error', cleanIpcError(err, t.manga.pageError)) }
  }

  const openReader = async (chapter: MangaChapter): Promise<void> => {
    setReaderLoading(true)
    setReaderPage(0)
    try {
      const pages = await window.pulse.mangaChapterPages(chapter.id)
      if (!pages.length) throw new Error(t.manga.pageError)
      const savedPage = readerProgress[chapter.id] || 0
      setReaderPage(Math.min(savedPage, pages.length - 1))
      setReading({ chapter, pages })
    } catch (err) {
      pushToast('error', cleanIpcError(err, t.manga.pageError))
    } finally {
      setReaderLoading(false)
    }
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
    </div>
    <div className="scroll-y min-h-0 flex-1 px-5 py-4">
      {selected ? <Details details={selected} language={language} setLanguage={(next) => { setLanguage(next); void window.pulse.mangaDetails(selected.id, selected.sourceId, next).then(setSelected).catch((err) => pushToast('error', cleanIpcError(err, t.manga.error))) }} chosen={chosen} setChosen={setChosen} onBack={() => setSelected(null)} onAdd={addChapter} onRead={openReader} onAddSelected={() => void addSelected()} t={t.manga} />
        : error ? <div className="mx-auto mt-12 max-w-lg rounded-xl border border-bad/30 bg-bad/8 p-4 text-[11px] text-bad">{error}<button type="button" onClick={() => void search(term)} className="btn btn-soft mt-3 h-8 px-3 text-[10px]"><RefreshCw size={12} />{t.manga.retry}</button></div>
        : loading && !result ? <div className="mt-16 text-center text-muted"><Loader2 size={26} className="mx-auto animate-spin text-brand" /></div>
        : result ? <><div className="mb-3 flex items-baseline gap-2"><h2 className="text-[14px] font-bold">Asura Scans</h2><span className="text-[11px] text-faint">{result.total} {t.manga.results}</span></div><div className="grid grid-cols-1 gap-2.5 2xl:grid-cols-2">{result.items.map((item) => <MangaCard key={item.id} item={item} onOpen={() => void openManga(item)} t={t.manga} />)}</div>{result.items.length < result.total ? <button type="button" disabled={loading} onClick={() => void search(term, page + 1)} className="btn btn-ghost mx-auto mt-4 flex h-9 px-4 text-[12px]"><RefreshCw size={14} />{t.manga.loadMore}</button> : null}</> : null}
    </div>
    {detailsLoading || readerLoading ? <div className="pointer-events-none fixed inset-0 z-30 grid place-items-center bg-app/30"><Loader2 size={28} className="animate-spin text-brand" /></div> : null}
    {reading ? <Reader title={selected?.title || ''} chapter={reading.chapter} pages={reading.pages} page={readerPage} setPage={(next) => { setReaderPage(next); setReaderProgress((previous) => { const updated = { ...previous, [reading.chapter.id]: next }; localStorage.setItem('pulse.manhwa.reader-progress', JSON.stringify(updated)); return updated }) }} direction={readingDirection} setDirection={setReadingDirection} fitWidth={fitWidth} setFitWidth={setFitWidth} continuous={continuous} setContinuous={setContinuous} fullscreen={readerFullscreen} setFullscreen={setReaderFullscreen} onClose={() => { setReading(null); setReaderFullscreen(false) }} onChapter={(chapter) => void openReader(chapter)} chapters={selected?.chapters || []} t={t.manga} /> : null}
  </div>
}

function safeName(value: string): string { return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120) }

function MangaCard({ item, onOpen, t }: { item: MangaSearchItem; onOpen: () => void; t: any }): React.JSX.Element {
  const [imageState, setImageState] = useState<'loading' | 'ready' | 'error'>('loading')
  return <article className="group rounded-xl border border-line/70 bg-panel/45 p-4 transition hover:border-brand/35 hover:bg-panel/70"><div className="flex gap-3.5"><div className="relative h-28 w-[74px] shrink-0 overflow-hidden rounded-lg border border-line/70 bg-elev2">{imageState !== 'ready' ? <div className="absolute inset-0 grid place-items-center text-faint">{imageState === 'loading' ? <Loader2 size={20} className="animate-spin" /> : <ImageOff size={20} />}</div> : null}{item.coverUrl ? <img src={item.coverUrl} alt="" className={cn('h-full w-full object-cover transition-opacity', imageState === 'ready' ? 'opacity-100' : 'opacity-0')} loading="lazy" onLoad={() => setImageState('ready')} onError={() => setImageState('error')} /> : null}</div><div className="min-w-0 flex-1"><button type="button" onClick={onOpen} className="text-start text-[15px] font-semibold leading-snug hover:text-brand">{item.title}</button><p className="mt-1.5 line-clamp-4 text-[13px] leading-relaxed text-muted">{item.description || '-'}</p><div className="mt-2 flex flex-wrap gap-1.5 text-[11.5px] text-faint">{item.status ? <span className="chip h-6 rounded-md! px-2!">{item.status}</span> : null}{item.year ? <span>{item.year}</span> : null}</div></div></div><button type="button" onClick={onOpen} className="btn btn-soft mt-3 h-9 px-3.5 text-[12px]"><BookOpen size={14} />{t.chapters}</button></article>
}

function Details({ details, language, setLanguage, chosen, setChosen, onBack, onAdd, onRead, onAddSelected, t }: { details: MangaDetails; language: string; setLanguage: (value: string) => void; chosen: Set<string>; setChosen: (value: Set<string>) => void; onBack: () => void; onAdd: (chapter: MangaChapter) => void; onRead: (chapter: MangaChapter) => void; onAddSelected: () => void; t: any }): React.JSX.Element {
  const toggle = (id: string): void => { const next = new Set(chosen); next.has(id) ? next.delete(id) : next.add(id); setChosen(next) }
  const sourceUrl = `https://asurascans.com/comics/${details.id}`
  return <div className="mx-auto max-w-4xl"><div className="flex items-start gap-3"><button type="button" onClick={onBack} className="icon-btn h-9 w-9"><ArrowLeft size={17} /></button>{details.coverUrl ? <img src={details.coverUrl} alt="" className="h-24 w-16 rounded-lg object-cover" /> : null}<div className="min-w-0 flex-1"><h2 className="text-[17px] font-bold">{details.title}</h2><p className="mt-1.5 text-[13px] leading-relaxed text-muted">{details.description || '-'}</p><div className="mt-2 text-[11px] leading-relaxed text-faint">{details.authors.length ? `${t.authors}: ${details.authors.join(', ')}` : ''}{details.status ? ` · ${details.status}` : ''}{details.year ? ` · ${details.year}` : ''}</div></div><button type="button" onClick={() => void window.pulse.openExternal(sourceUrl)} className="btn btn-ghost h-9 px-3 text-[11px]"><ExternalLink size={14} />{t.openSource}</button></div><div className="mt-5 flex flex-wrap items-center gap-2"><h3 className="text-[14px] font-bold">{t.chapters}</h3><button type="button" onClick={() => setChosen(new Set(details.chapters.map((chapter) => chapter.id)))} className="btn btn-ghost ms-auto h-9 px-3 text-[11px]"><Check size={14} />{t.selectAll}</button>{chosen.size ? <button type="button" onClick={onAddSelected} className="btn btn-primary h-9 px-3 text-[11px]"><Download size={14} />{t.downloadSelected} ({chosen.size})</button> : null}</div><div className="mt-2 space-y-1.5">{details.chapters.length ? details.chapters.map((chapter) => <div key={chapter.id} className="flex items-center gap-2.5 rounded-lg border border-line/70 bg-panel/45 px-3 py-2.5"><button type="button" onClick={() => toggle(chapter.id)} aria-label={t.selectChapter} className={cn('grid h-6 w-6 place-items-center rounded border', chosen.has(chapter.id) ? 'border-brand bg-brand text-white' : 'border-line2 text-transparent')}><Check size={14} /></button><span className="min-w-0 flex-1 truncate text-[12.5px]">{chapter.name}</span><span className="text-[11px] text-faint">{chapter.pages} {t.pages}</span><button type="button" onClick={() => onRead(chapter)} className="btn btn-primary h-8 px-2.5 text-[10.5px]"><BookOpen size={12} />{t.read}</button><button type="button" onClick={() => onAdd(chapter)} className="btn btn-soft h-8 px-2.5 text-[10.5px]"><Download size={12} />{t.download}</button></div>) : <div className="rounded-xl border border-line/70 p-4 text-[12px] text-faint">{t.noChapters}</div>}</div></div>
}

function Reader({ title, chapter, pages, page, setPage, direction, setDirection, fitWidth, setFitWidth, continuous, setContinuous, fullscreen, setFullscreen, onClose, onChapter, chapters, t }: { title: string; chapter: MangaChapter; pages: string[]; page: number; setPage: (value: number) => void; direction: 'ltr' | 'rtl'; setDirection: (value: 'ltr' | 'rtl') => void; fitWidth: boolean; setFitWidth: (value: boolean) => void; continuous: boolean; setContinuous: (value: boolean) => void; fullscreen: boolean; setFullscreen: (value: boolean) => void; onClose: () => void; onChapter: (chapter: MangaChapter) => void; chapters: MangaChapter[]; t: any }): React.JSX.Element {
  const [zoom, setZoom] = useState(1)
  const [showControls, setShowControls] = useState(true)
  const orderedChapters = [...chapters].reverse()
  const orderedIndex = orderedChapters.findIndex((entry) => entry.id === chapter.id)
  const adjacentChapter = (step: number): MangaChapter | undefined => orderedChapters[orderedIndex + step]
  const pageElements = useRef<(HTMLImageElement | null)[]>([])
  const mainRef = useRef<HTMLElement | null>(null)

  // Reader pages are fetched through the counted media scheme, one record per chapter.
  const pageSources = useMemo(
    () =>
      pages.map((url) =>
        mediaUrl({
          url,
          id: `inline:manga:${chapter.id}`,
          name: `${title} - ${chapter.name}`,
          kind: 'http',
          category: 'image'
        })
      ),
    [pages, chapter.id, chapter.name, title]
  )

  const jumpToPage = (target: number): void => {
    const normalized = Math.max(0, Math.min(pages.length - 1, target))
    setPage(normalized)
    if (continuous) pageElements.current[normalized]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const next = (): void => jumpToPage(page + (direction === 'rtl' ? -1 : 1))
  const previous = (): void => jumpToPage(page + (direction === 'rtl' ? 1 : -1))

  useEffect(() => {
    if (!continuous || !mainRef.current) return
    const observer = new IntersectionObserver((entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0]
      if (!visible) return
      const index = Number((visible.target as HTMLElement).dataset.pageIndex)
      if (Number.isFinite(index)) setPage(index)
    }, { root: mainRef.current, threshold: [0.1, 0.35, 0.6, 0.85] })
    for (const image of pageElements.current) if (image) observer.observe(image)
    return () => observer.disconnect()
  }, [continuous, pages])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return
      if (event.key === 'Escape') onClose()
      if (event.key === 'f' || event.key === 'F') setFullscreen(!fullscreen)
      if (event.key === 'c' || event.key === 'C') setContinuous(!continuous)
      if (event.key === '+' || event.key === '=') setZoom((current) => Math.min(2.5, current + 0.1))
      if (event.key === '-') setZoom((current) => Math.max(0.5, current - 0.1))
      if (event.key === '0') setZoom(1)
      if (event.key === 'Home') jumpToPage(0)
      if (event.key === 'End') jumpToPage(pages.length - 1)
      if (event.key === 'ArrowRight') direction === 'rtl' ? previous() : next()
      if (event.key === 'ArrowLeft') direction === 'rtl' ? next() : previous()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [direction, page, pages.length, fullscreen, continuous])

  useEffect(() => {
    if (!continuous) pageElements.current[page]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [continuous, page])

  const onWheel = (event: React.WheelEvent<HTMLElement>): void => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      setZoom((current) => Math.max(0.5, Math.min(2.5, current + (event.deltaY < 0 ? 0.1 : -0.1))))
    }
  }

  return <div className={`fixed inset-0 z-50 flex flex-col bg-[#08090d] text-white ${fullscreen ? '' : 'p-3 sm:p-6'}`} role="dialog" aria-modal="true" aria-label={t.reader} onMouseMove={() => setShowControls(true)}>
    <header className={`z-10 flex min-h-14 items-center gap-2 border-b border-white/10 bg-[#101116]/95 px-3 transition-opacity sm:gap-3 sm:px-4 ${showControls ? 'opacity-100' : 'pointer-events-none opacity-0'}`}><button type="button" onClick={onClose} className="icon-btn h-9 w-9 text-white/80" aria-label={t.close}><X size={18} /></button><div className="min-w-0 flex-1"><div className="truncate text-[13px] font-semibold">{title}</div><div className="truncate text-[11px] text-white/55">{chapter.name}</div></div><select aria-label={t.chapters} value={chapter.id} onChange={(event) => { const selectedChapter = chapters.find((entry) => entry.id === event.target.value); if (selectedChapter) onChapter(selectedChapter) }} className="field h-8 max-w-36 bg-[#101116] px-2 text-[10px] text-white sm:max-w-56 sm:text-[11px]">{chapters.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select><button type="button" onClick={() => setDirection(direction === 'ltr' ? 'rtl' : 'ltr')} className="btn btn-ghost h-8 px-2 text-[10px] text-white/80 sm:px-2.5 sm:text-[11px]">{direction === 'ltr' ? t.leftToRight : t.rightToLeft}</button><button type="button" onClick={() => setFitWidth(!fitWidth)} className="btn btn-ghost h-8 px-2 text-[10px] text-white/80 sm:px-2.5 sm:text-[11px]">{fitWidth ? t.fitWidth : t.originalSize}</button><button type="button" onClick={() => setZoom((current) => Math.max(0.5, current - 0.1))} className="btn btn-ghost h-8 px-2 text-[11px] text-white/80">−</button><button type="button" onClick={() => setZoom((current) => Math.min(2.5, current + 0.1))} className="btn btn-ghost h-8 px-2 text-[11px] text-white/80">{Math.round(zoom * 100)}%</button><button type="button" onClick={() => setZoom(1)} className="btn btn-ghost hidden h-8 px-2 text-[10px] text-white/80 sm:inline-flex">{t.resetZoom}</button><button type="button" onClick={() => setContinuous(!continuous)} className="btn btn-ghost hidden h-8 px-2.5 text-[11px] text-white/80 sm:inline-flex">{continuous ? t.singlePage : t.continuous}</button><button type="button" onClick={() => setFullscreen(!fullscreen)} className="icon-btn h-8 w-8 text-white/80" aria-label={fullscreen ? t.exitFullscreen : t.fullscreen}>{fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button><span className="min-w-12 text-center text-[10px] text-white/65 sm:min-w-16 sm:text-[11px]">{page + 1} / {pages.length}</span></header>
    <main ref={mainRef} className="scroll-y min-h-0 flex-1 text-center" onClick={() => setShowControls(!showControls)} onWheel={onWheel}>{continuous ? pages.map((url, index) => <img ref={(element) => { pageElements.current[index] = element }} data-page-index={index} key={url} src={pageSources[index]} loading={index < page + 3 ? 'eager' : 'lazy'} alt={`${chapter.name} — ${index + 1}`} className={`mx-auto block h-auto ${fitWidth ? 'w-auto max-w-full' : 'max-w-none'}`} style={{ transform: `scale(${zoom})`, transformOrigin: 'top center', marginBottom: zoom > 1 ? `${(zoom - 1) * 100}%` : undefined }} />) : <img ref={(element) => { pageElements.current[page] = element }} data-page-index={page} key={pages[page]} src={pageSources[page]} alt={`${chapter.name} — ${page + 1}`} className={`mx-auto block h-auto ${fitWidth ? 'w-auto max-w-full' : 'max-w-none'}`} style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }} />}</main>
    <footer className={`z-10 flex min-h-14 items-center justify-center gap-2 border-t border-white/10 bg-[#101116]/95 px-2 transition-opacity sm:gap-4 sm:px-4 ${showControls ? 'opacity-100' : 'pointer-events-none opacity-0'}`}><button type="button" onClick={() => adjacentChapter(-1) && onChapter(adjacentChapter(-1)!)} disabled={!adjacentChapter(-1)} className="btn btn-ghost h-9 px-2 text-[10px] text-white/80 disabled:opacity-40 sm:px-3 sm:text-[11px]">{t.previousChapter}</button><button type="button" onClick={previous} disabled={direction === 'rtl' ? page === pages.length - 1 : page === 0} className="btn btn-ghost h-9 px-2 text-[10px] text-white/80 disabled:opacity-40 sm:px-3 sm:text-[11px]">{t.previousPage}</button><input aria-label={t.pageNumber} type="range" min="0" max={Math.max(0, pages.length - 1)} value={page} onChange={(event) => jumpToPage(Number(event.target.value))} className="w-20 accent-brand sm:w-64" /><button type="button" onClick={next} disabled={direction === 'rtl' ? page === 0 : page === pages.length - 1} className="btn btn-ghost h-9 px-2 text-[10px] text-white/80 disabled:opacity-40 sm:px-3 sm:text-[11px]">{t.nextPage}<ChevronRight size={16} /></button><button type="button" onClick={() => adjacentChapter(1) && onChapter(adjacentChapter(1)!)} disabled={!adjacentChapter(1)} className="btn btn-ghost h-9 px-2 text-[10px] text-white/80 disabled:opacity-40 sm:px-3 sm:text-[11px]">{t.nextChapter}</button></footer>
  </div>
}
