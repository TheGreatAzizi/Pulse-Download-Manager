import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, Loader2, Magnet, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import type { NyaaItem, NyaaResult } from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError, cn } from '../lib/format'

export function NyaaBrowser(): React.JSX.Element {
  const { t, settings, pushToast } = useApp()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<NyaaResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (value = query): Promise<void> => {
    setLoading(true); setError(null)
    try { setResult(await window.pulse.nyaaFeed(value)) }
    catch (err) { setError(cleanIpcError(err, t.nyaa.error)) }
    finally { setLoading(false) }
  }, [query, t.nyaa.error])

  useEffect(() => { void refresh('') }, [refresh])

  const add = async (item: NyaaItem): Promise<void> => {
    try {
      await window.pulse.addTorrent({ uri: item.torrentUrl, name: item.title, dir: settings.downloadDir, start: true })
      pushToast('success', t.nyaa.added)
    } catch (err) { pushToast('error', cleanIpcError(err, t.nyaa.error)) }
  }

  return <div className="flex min-h-0 flex-1 flex-col"><div className="shrink-0 border-b border-line/60 px-5 py-3"><form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void refresh() }}><div className="relative min-w-0 flex-1"><Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.nyaa.searchPlaceholder} className="field h-10 w-full ps-9 pe-3 text-[12px]" /></div><button type="submit" className="btn btn-primary h-10 px-4 text-[12px]" disabled={loading}>{loading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}{t.nyaa.search}</button><button type="button" className="icon-btn h-10 w-10" onClick={() => void refresh()} disabled={loading} title={t.nyaa.refresh}><RefreshCw size={15} /></button></form><div className="mt-2 text-[11px] leading-relaxed text-muted">{t.nyaa.note}</div></div><div className="scroll-y min-h-0 flex-1 px-5 py-4">{error ? <div className="rounded-xl border border-bad/30 bg-bad/8 p-4 text-[12px] text-bad">{error}</div> : null}{loading && !result ? <div className="mt-16 text-center"><Loader2 size={28} className="mx-auto animate-spin text-brand" /></div> : result ? <><div className="mb-3 flex items-baseline gap-2"><h2 className="text-[15px] font-bold">Nyaa RSS</h2><span className="text-[11px] text-faint">{result.items.length} {t.nyaa.results}</span></div><div className="space-y-2.5">{result.items.map((item) => <NyaaCard key={item.id} item={item} t={t.nyaa} onAdd={() => void add(item)} />)}</div></> : null}</div></div>
}

function NyaaCard({ item, t, onAdd }: { item: NyaaItem; t: any; onAdd: () => void }): React.JSX.Element {
  return <article className="rounded-xl border border-line/70 bg-panel/45 p-3.5"><div className="flex items-start gap-3"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand"><Magnet size={19} /></div><div className="min-w-0 flex-1"><h3 className="text-[13px] font-semibold leading-relaxed" dir="auto">{item.title}</h3><div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[10.5px] text-faint"><span>{item.size}</span><span className="text-ok">↑ {item.seeders}</span><span className="text-warn">↓ {item.leechers}</span><span>{item.category}</span>{item.trusted ? <span className="flex items-center gap-1 text-ok"><ShieldCheck size={12} />{t.trusted}</span> : null}</div></div></div><div className="mt-3 flex items-center gap-2"><button type="button" onClick={onAdd} className="btn btn-primary h-8 px-3 text-[10.5px]"><Magnet size={13} />{t.download}</button><button type="button" onClick={() => void window.pulse.openExternal(item.viewUrl)} className="btn btn-ghost h-8 px-3 text-[10.5px]"><ExternalLink size={13} />{t.open}</button><span className="ms-auto text-[10px] text-faint">{item.downloads} {t.downloads}</span></div></article>
}
