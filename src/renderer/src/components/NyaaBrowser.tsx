import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ExternalLink, Heart, Loader2, Magnet, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import type { NyaaItem, NyaaResult } from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError, cn } from '../lib/format'

export function NyaaBrowser(): React.JSX.Element {
  const { t, settings, pushToast } = useApp()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<NyaaResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [minSeeders, setMinSeeders] = useState(0)
  const [trustedOnly, setTrustedOnly] = useState(false)
  const [category, setCategory] = useState('')
  const [sortBy, setSortBy] = useState<'newest' | 'seeders' | 'downloads'>('newest')
  const [showSavedOnly, setShowSavedOnly] = useState(false)
  const [watching, setWatching] = useState(false)
  const [watchInterval, setWatchInterval] = useState(15)
  const [watchlistOpen, setWatchlistOpen] = useState(false)
  const [favorites, setFavorites] = useState<NyaaItem[]>(() => {
    try { return JSON.parse(localStorage.getItem('pulse-nyaa-favorites') || '[]') as NyaaItem[] } catch { return [] }
  })

  const categories = useMemo(() => [...new Set((result?.items || []).map((item) => item.category).filter(Boolean))].sort(), [result])
  const visibleItems = useMemo(() => {
    const source = showSavedOnly ? favorites : result?.items || []
    const items = source.filter((item) =>
      item.seeders >= minSeeders && (!trustedOnly || item.trusted) && (!category || item.category === category)
    )
    return items.sort((a, b) => sortBy === 'seeders' ? b.seeders - a.seeders : sortBy === 'downloads' ? b.downloads - a.downloads : Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
  }, [result, favorites, showSavedOnly, minSeeders, trustedOnly, category, sortBy])

  const toggleFavorite = (item: NyaaItem): void => {
    setFavorites((previous) => {
      const next = previous.some((favorite) => favorite.id === item.id)
        ? previous.filter((favorite) => favorite.id !== item.id)
        : [item, ...previous].slice(0, 300)
      localStorage.setItem('pulse-nyaa-favorites', JSON.stringify(next))
      return next
    })
  }

  const refresh = useCallback(async (value = query): Promise<void> => {
    setLoading(true); setError(null)
    try { setResult(await window.pulse.nyaaFeed(value)) }
    catch (err) { setError(cleanIpcError(err, t.nyaa.error)) }
    finally { setLoading(false) }
  }, [query, t.nyaa.error])

  useEffect(() => { void refresh('') }, [refresh])

  const saveWatch = async (): Promise<void> => {
    if (!query.trim()) return
    const current = settings.nyaaWatchlist || []
    const existing = current.find((watch) => watch.query.toLocaleLowerCase() === query.trim().toLocaleLowerCase())
    const next = existing
      ? current.map((watch) => watch.id === existing.id ? { ...watch, enabled: watching, intervalMinutes: watchInterval } : watch)
      : [...current, { id: crypto.randomUUID(), query: query.trim(), enabled: watching, intervalMinutes: watchInterval, knownIds: [], autoDownload: false }]
    await window.pulse.updateNyaaWatchlist(next)
    pushToast('success', t.nyaa.watchSaved)
  }

  const removeWatch = async (id: string): Promise<void> => {
    await window.pulse.updateNyaaWatchlist((settings.nyaaWatchlist || []).filter((watch) => watch.id !== id))
    pushToast('success', t.nyaa.watchSaved)
  }

  const setWatchAutoDownload = async (id: string, autoDownload: boolean): Promise<void> => {
    await window.pulse.updateNyaaWatchlist((settings.nyaaWatchlist || []).map((watch) => watch.id === id ? { ...watch, autoDownload } : watch))
  }

  const add = async (item: NyaaItem): Promise<void> => {
    try {
      await window.pulse.addTorrent({ uri: item.torrentUrl, name: item.title, dir: settings.downloadDir, start: true })
      pushToast('success', t.nyaa.added)
    } catch (err) { pushToast('error', cleanIpcError(err, t.nyaa.error)) }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line/60 px-5 py-3">
        <div className="mb-3 flex items-center gap-2 rounded-xl border border-warn/30 bg-warn/10 px-3 py-2 text-[11px] text-warn" role="note">
          <AlertTriangle size={14} className="shrink-0" />
          <span dir="auto">{t.nyaa.vpnHint}</span>
        </div>
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void refresh() }}>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.nyaa.searchPlaceholder} className="field h-10 min-w-0 flex-1 px-3 text-[12px]" />
          <button type="submit" className="btn btn-primary h-10 px-4 text-[12px]" disabled={loading}>{loading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}{t.nyaa.search}</button>
          <button type="button" className="icon-btn h-10 w-10" onClick={() => void refresh()} disabled={loading} title={t.nyaa.refresh}><RefreshCw size={15} /></button>
        </form>
        <div className="mt-2 text-[11px] text-muted">{t.nyaa.note}</div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="text-[11px] text-muted">{t.nyaa.minSeeders} <input type="number" min="0" value={minSeeders || ''} onChange={(event) => setMinSeeders(Math.max(0, Number(event.target.value) || 0))} className="field h-8 w-20 px-2 text-[11px]" /></label>
          <label className="flex items-center gap-2 text-[11px] text-muted"><input type="checkbox" checked={trustedOnly} onChange={(event) => setTrustedOnly(event.target.checked)} />{t.nyaa.trustedOnly}</label>
          <select value={category} onChange={(event) => setCategory(event.target.value)} aria-label={t.nyaa.allCategories} className="field h-8 max-w-48 px-2 text-[11px]"><option value="">{t.nyaa.allCategories}</option>{categories.map((item) => <option key={item} value={item}>{item}</option>)}</select>
          <select value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)} aria-label={t.nyaa.sortLabel} className="field h-8 px-2 text-[11px]"><option value="newest">{t.nyaa.sortNewest}</option><option value="seeders">{t.nyaa.sortSeeders}</option><option value="downloads">{t.nyaa.sortDownloads}</option></select>
          <button type="button" className={cn('btn h-8 px-2.5 text-[11px]', showSavedOnly ? 'btn-primary' : 'btn-ghost')} onClick={() => setShowSavedOnly((value) => !value)}>{t.nyaa.saved}</button>
          <label className="flex items-center gap-1.5 text-[10px] text-muted"><input type="checkbox" checked={watching} disabled={!query.trim()} onChange={(event) => setWatching(event.target.checked)} />{t.nyaa.watch}</label>
          <select value={watchInterval} onChange={(event) => setWatchInterval(Number(event.target.value))} aria-label={t.nyaa.watchInterval} className="field h-8 px-2 text-[10px]"><option value={5}>5 min</option><option value={15}>15 min</option><option value={30}>30 min</option><option value={60}>60 min</option></select>
          <button type="button" className="btn btn-ghost h-8 px-2.5 text-[11px]" onClick={() => void saveWatch()} disabled={!query.trim()}>{t.nyaa.watchSave}</button>
          <button type="button" className="btn btn-ghost h-8 px-2.5 text-[11px]" onClick={() => setWatchlistOpen((value) => !value)}>{t.nyaa.watchlist}</button>
          <span className="ms-auto text-[10px] text-faint">{t.nyaa.savedCount.replace('{count}', String(favorites.length))}</span>
        </div>
        {watchlistOpen ? <div className="mt-3 space-y-1.5 rounded-xl border border-line/60 bg-elev/20 p-2">{(settings.nyaaWatchlist || []).map((watch) => <div key={watch.id} className="flex items-center gap-2 text-[10px]"><button type="button" className="truncate text-start text-muted hover:text-ink" onClick={() => { setQuery(watch.query); setWatchInterval(watch.intervalMinutes); setWatching(watch.enabled); void refresh(watch.query) }}>{watch.query}</button><label className="ms-auto flex shrink-0 items-center gap-1 text-faint"><input type="checkbox" checked={watch.autoDownload === true} onChange={(event) => void setWatchAutoDownload(watch.id, event.target.checked)} aria-label={t.nyaa.autoDownload} />{t.nyaa.autoDownload}</label><span className="shrink-0 text-faint">{watch.intervalMinutes}m</span><button type="button" className="text-bad" onClick={() => void removeWatch(watch.id)} aria-label={t.nyaa.removeWatch}>×</button></div>)}</div> : null}
      </div>
      <div className="scroll-y min-h-0 flex-1 px-5 py-4">
        {error ? <div className="rounded-xl border border-bad/30 bg-bad/8 p-4 text-[12px] text-bad">{error}</div> : null}
        {loading && !result && !showSavedOnly ? <Loader2 size={28} className="mx-auto mt-16 animate-spin text-brand" /> : result || showSavedOnly ? <>
          <div className="mb-3 flex items-baseline gap-2"><h2 className="text-[15px] font-bold">{showSavedOnly ? t.nyaa.saved : 'Nyaa RSS'}</h2><span className="text-[11px] text-faint">{visibleItems.length} {t.nyaa.results}</span></div>
          <div className="space-y-2.5">{visibleItems.map((item) => <NyaaCard key={item.id} item={item} t={t.nyaa} onAdd={() => void add(item)} favorite={favorites.some((saved) => saved.id === item.id)} onFavorite={() => toggleFavorite(item)} />)}</div>
          {visibleItems.length === 0 ? <p className="py-8 text-center text-[12px] text-faint">{t.nyaa.noFilterResults}</p> : null}
        </> : null}
      </div>
    </div>
  )
}

function NyaaCard({ item, t, onAdd, favorite, onFavorite }: { item: NyaaItem; t: any; onAdd: () => void; favorite: boolean; onFavorite: () => void }): React.JSX.Element {
  return <article className="rounded-xl border border-line/70 bg-panel/45 p-3.5"><div className="flex items-start gap-3"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand"><Magnet size={19} /></div><div className="min-w-0 flex-1"><h3 className="text-[13px] font-semibold leading-relaxed" dir="auto">{item.title}</h3><div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[10.5px] text-faint"><span>{item.size}</span><span className="text-ok">↑ {item.seeders}</span><span className="text-warn">↓ {item.leechers}</span><span>{item.category}</span>{item.trusted ? <span className="flex items-center gap-1 text-ok"><ShieldCheck size={12} />{t.trusted}</span> : null}</div></div><button type="button" onClick={onFavorite} className={cn('icon-btn h-8 w-8', favorite && 'text-rose-400')} title={favorite ? t.unsave : t.save} aria-label={favorite ? t.unsave : t.save}><Heart size={15} fill={favorite ? 'currentColor' : 'none'} /></button></div><div className="mt-3 flex items-center gap-2"><button type="button" onClick={onAdd} className="btn btn-primary h-8 px-3 text-[10.5px]"><Magnet size={13} />{t.download}</button><button type="button" onClick={() => void window.pulse.openExternal(item.viewUrl)} className="btn btn-ghost h-8 px-3 text-[10.5px]"><ExternalLink size={13} />{t.open}</button><span className="ms-auto text-[10px] text-faint">{item.downloads} {t.downloads}</span></div></article>
}
