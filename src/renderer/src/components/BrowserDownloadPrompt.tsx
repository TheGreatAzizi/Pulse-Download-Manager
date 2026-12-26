import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  Check,
  ChevronRight,
  Clock,
  Globe,
  ListPlus,
  Loader2,
  Trash2,
  X
} from 'lucide-react'
import type { BrowserPromptAction, DownloadTask, Settings } from '@shared/types'
import { DEFAULT_QUEUE_ID } from '@shared/queues'
import { dictionaries, type Dict, type Lang } from '../i18n'
import { queueCopy } from '../queueI18n'
import { cleanIpcError, cn, hostOf } from '../lib/format'
import { applyTheme } from '../theme'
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
  const [pickingQueue, setPickingQueue] = useState(false)
  const [queueChoice, setQueueChoice] = useState(DEFAULT_QUEUE_ID)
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
  const q = queueCopy[lang] ?? queueCopy.en
  const dir = lang === 'fa' ? 'rtl' : 'ltr'
  const queues = settings?.queues?.length ? settings.queues : []
  const defaultQueueId = settings?.defaultQueueId || queues[0]?.id || DEFAULT_QUEUE_ID
  const queueLabel = (id: string, name: string): string =>
    id === DEFAULT_QUEUE_ID ? q.defaultQueue : name || q.defaultQueue

  useEffect(() => {
    if (settings) setQueueChoice(settings.defaultQueueId || DEFAULT_QUEUE_ID)
  }, [settings?.defaultQueueId])

  useEffect(() => {
    document.documentElement.lang = lang
    document.documentElement.dir = dir
    return applyTheme(settings?.theme ?? 'light')
  }, [lang, dir, settings?.theme])

  useEffect(() => {
    const element = contentRef.current
    if (!element) return
    const report = (): void => window.pulse.browserPromptResize(element.offsetHeight)
    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [tasks.length, lang, error, settings, pickingQueue])

  const ids = tasks.map((task) => task.id)
  const multiple = tasks.length > 1
  const title = multiple
    ? t.browserPrompt.batchTitle.replace('{count}', String(tasks.length))
    : t.browserPrompt.title
  const hint = multiple ? t.browserPrompt.batchHint : t.browserPrompt.hint

  const run = async (action: BrowserPromptAction, queueId?: string): Promise<void> => {
    if (busy) return
    setBusy(action)
    setError(null)
    try {
      const result = await window.pulse.browserPromptAction(
        action,
        ids,
        action === 'queue' ? queueId : undefined
      )
      if (!result.ok) setError(result.error || t.browserPrompt.actionFailed)
    } catch (err) {
      setError(cleanIpcError(err, t.browserPrompt.actionFailed))
    } finally {
      setBusy(null)
    }
  }

  const runRef = useRef(run)
  runRef.current = run

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (pickingQueue) {
        setPickingQueue(false)
        return
      }
      void runRef.current('later')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pickingQueue])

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

        {pickingQueue ? (
          <div className="mt-3.5 rounded-xl border border-brand/25 bg-brand/5 p-2.5">
            <div className="flex items-center gap-1.5 text-[10.5px] font-semibold">
              <ListPlus size={13} className="text-brand" />
              {t.browserPrompt.chooseQueue}
            </div>
            <p className="mt-0.5 text-[9.5px] leading-relaxed text-faint">
              {t.browserPrompt.chooseQueueHint}
            </p>
            <div className="mt-2 space-y-1">
              {queues.map((queue) => {
                const active = queueChoice === queue.id
                return (
                  <button
                    key={queue.id}
                    type="button"
                    onClick={() => setQueueChoice(queue.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-start transition',
                      active
                        ? 'border-brand/45 bg-brand/10 text-ink'
                        : 'border-line bg-elev/40 text-muted hover:text-ink'
                    )}
                  >
                    <span
                      className={cn(
                        'grid h-4 w-4 shrink-0 place-items-center rounded-full border',
                        active ? 'border-brand bg-brand text-white' : 'border-line'
                      )}
                    >
                      {active ? <Check size={10} /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[10.5px] font-semibold">
                      {queueLabel(queue.id, queue.name)}
                    </span>
                    {queue.id === defaultQueueId ? (
                      <span className="shrink-0 rounded-full bg-brand/10 px-1.5 py-0.5 text-[8.5px] font-semibold text-brand">
                        {q.defaultBadge}
                      </span>
                    ) : null}
                    <ChevronRight size={11} className="shrink-0 text-faint rtl:rotate-180" />
                  </button>
                )
              })}
            </div>
            <div className="mt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPickingQueue(false)}
                disabled={!!busy}
                className="btn btn-ghost h-8 px-3 text-[10.5px]"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                onClick={() => void run('queue', queueChoice)}
                disabled={!!busy}
                className="btn btn-primary h-8 px-3.5 text-[10.5px]"
              >
                {busy === 'queue' ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <ListPlus size={13} />
                )}
                {multiple ? t.browserPrompt.addAllToQueue : t.browserPrompt.addToQueue}
              </button>
            </div>
          </div>
        ) : (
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
              onClick={() => {
                setError(null)
                setPickingQueue(true)
              }}
              disabled={!!busy}
              className="btn btn-soft h-8 px-3 text-[10.5px]"
            >
              <ListPlus size={13} />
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
        )}
      </div>
    </div>
  )
}
