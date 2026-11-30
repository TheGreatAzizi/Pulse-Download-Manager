import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Clock, Globe, ListPlus, Loader2, Trash2, X } from 'lucide-react'
import type { BrowserPromptAction, DownloadTask, Settings } from '@shared/types'
import { dictionaries, type Dict, type Lang } from '../i18n'
import { cleanIpcError, hostOf } from '../lib/format'
import { Logo } from './primitives'

/**
 * Standalone window shown for downloads sent by the browser extension.
 * Tasks arrive paused, so closing the window keeps them for later instead of
 * starting or deleting anything by accident.
 */
export function BrowserPromptWindow(): React.JSX.Element | null {
  const [tasks, setTasks] = useState<DownloadTask[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [busy, setBusy] = useState<BrowserPromptAction | null>(null)
  const [error, setError] = useState<string | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    void window.pulse.snapshot().then((snapshot) => {
      if (!cancelled) setSettings(snapshot.settings)
    })
    void window.pulse.browserPromptTasks().then((items) => {
      if (!cancelled) setTasks(items)
    })
    const unsubscribe = window.pulse.subscribe((event) => {
      if (event.type === 'browser:prompt') setTasks(event.tasks)
      else if (event.type === 'settings') setSettings(event.settings)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const lang: Lang = settings?.language ?? 'en'
  const t: Dict = dictionaries[lang] ?? dictionaries.en
  const dir = lang === 'fa' ? 'rtl' : 'ltr'

  useEffect(() => {
    document.documentElement.lang = lang
    document.documentElement.dir = dir
    document.documentElement.dataset.theme = settings?.theme ?? 'light'
  }, [lang, dir, settings?.theme])

  useEffect(() => {
    const element = contentRef.current
    if (!element) return
    const report = (): void => window.pulse.browserPromptResize(element.offsetHeight)
    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [tasks.length, lang, error, settings])

  const ids = tasks.map((task) => task.id)
  const multiple = tasks.length > 1
  const title = multiple
    ? t.browserPrompt.batchTitle.replace('{count}', String(tasks.length))
    : t.browserPrompt.title
  const hint = multiple ? t.browserPrompt.batchHint : t.browserPrompt.hint

  const run = async (action: BrowserPromptAction): Promise<void> => {
    if (busy) return
    setBusy(action)
    setError(null)
    try {
      const result = await window.pulse.browserPromptAction(action, ids)
      if (!result.ok) setError(result.error || t.browserPrompt.actionFailed)
    } catch (err) {
      setError(cleanIpcError(err, t.browserPrompt.actionFailed))
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') void run('later')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!settings) {
    return <div className="h-screen w-screen bg-panel" />
  }

  if (!tasks.length) {
    return <div className="h-screen w-screen bg-panel" />
  }

  const visible = tasks.slice(0, multiple ? 4 : 1)

  return (
    <div ref={contentRef} className="w-screen overflow-hidden bg-panel text-ink" dir={dir}>
      <div className="drag flex items-center justify-between border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Logo size={20} glow={false} />
          <div className="leading-tight">
            <div className="text-[11.5px] font-extrabold tracking-tight">Pulse</div>
            <div className="text-[9px] text-faint">{t.browserPrompt.title}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void run('later')}
          disabled={!!busy}
          className="no-drag icon-btn h-7 w-7"
          aria-label={t.common.close}
        >
          <X size={14} />
        </button>
      </div>

      <div className="p-4">
        <div className="flex items-start gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/12 text-brand">
            <Globe size={19} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-[14.5px] font-extrabold tracking-tight">{title}</h2>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted">{hint}</p>
          </div>
        </div>

        <div className="mt-3.5 rounded-xl border border-line bg-elev/30 p-2.5">
          {visible.map((task) => (
            <div
              key={task.id}
              className="flex items-center gap-2.5 py-1.5 first:pt-0 last:pb-0"
            >
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand">
                <ArrowDownToLine size={14} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11.5px] font-semibold" dir="auto">
                  {task.fileName || task.name}
                </div>
                <div className="truncate text-[9.5px] text-faint" dir="ltr">
                  {hostOf(task.url)}
                </div>
              </div>
            </div>
          ))}
          {tasks.length > visible.length ? (
            <div className="pt-1.5 text-[9.5px] text-faint">
              {t.browserPrompt.more.replace('{count}', String(tasks.length - visible.length))}
            </div>
          ) : null}
        </div>

        <div className="mt-2 flex items-center gap-1.5 text-[9.5px] text-faint">
          <Clock size={11} />
          {t.browserPrompt.waiting}
        </div>

        {error ? (
          <div className="mt-2 rounded-lg border border-bad/30 bg-bad/10 px-2.5 py-1.5 text-[10px] text-bad">
            {error}
          </div>
        ) : null}

        <div className="mt-3.5 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => void run('cancel')}
            disabled={!!busy}
            className="btn btn-ghost h-8 px-3 text-[10.5px]"
          >
            {busy === 'cancel' ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
            {multiple ? t.browserPrompt.cancelAll : t.browserPrompt.cancel}
          </button>
          <button
            type="button"
            onClick={() => void run('later')}
            disabled={!!busy}
            className="btn btn-soft h-8 px-3 text-[10.5px]"
          >
            {busy === 'later' ? <Loader2 size={13} className="animate-spin" /> : <Clock size={13} />}
            {multiple ? t.browserPrompt.laterAll : t.browserPrompt.later}
          </button>
          <button
            type="button"
            onClick={() => void run('queue')}
            disabled={!!busy}
            className="btn btn-soft h-8 px-3 text-[10.5px]"
          >
            {busy === 'queue' ? <Loader2 size={13} className="animate-spin" /> : <ListPlus size={13} />}
            {multiple ? t.browserPrompt.addAllToQueue : t.browserPrompt.addToQueue}
          </button>
          <button
            type="button"
            onClick={() => void run('now')}
            disabled={!!busy}
            className="btn btn-primary h-8 min-w-[120px] px-3.5 text-[10.5px]"
          >
            {busy === 'now' ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <ArrowDownToLine size={13} />
            )}
            {multiple ? t.browserPrompt.startAll : t.browserPrompt.startNow}
          </button>
        </div>
      </div>
    </div>
  )
}
