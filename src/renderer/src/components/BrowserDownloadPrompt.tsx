import { useEffect, useMemo, useRef, useState } from 'react'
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

const IGNORED_PAGE_EXTS = new Set([
  'html',
  'htm',
  'php',
  'aspx',
  'asp',
  'jsp',
  'cgi',
  'do',
  'action'
])

const PRIORITY_EXTS = [
  'pdf',
  'zip',
  'rar',
  '7z',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'mp4',
  'mkv',
  'mp3',
  'exe',
  'msi',
  'iso',
  'apk',
  'png',
  'jpg',
  'jpeg'
]

function extFromText(raw: string): string {
  if (!raw) return ''
  let target = raw
  try {
    if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw)
      target = u.pathname
      // Catch query-parameter file names such as ?file=exam.pdf or ?name=archive.zip
      for (const value of u.searchParams.values()) {
        const m = /\.([a-z0-9]{2,6})$/i.exec(value.trim())
        if (m && !IGNORED_PAGE_EXTS.has(m[1].toLowerCase())) {
          return m[1].toLowerCase()
        }
      }
    }
  } catch {
    /* fallback to raw */
  }
  const base = target.split(/[\\/]/).pop() || ''
  const clean = base.split(/[?#]/)[0]
  const dot = clean.lastIndexOf('.')
  if (dot <= 0 || dot >= clean.length - 1) return ''
  const ext = clean.slice(dot + 1).toLowerCase()
  if (!/^[a-z0-9]{1,8}$/.test(ext) || IGNORED_PAGE_EXTS.has(ext)) return ''
  return ext
}

function taskExtOf(task: DownloadTask): string {
  return extFromText(task.fileName) || extFromText(task.name) || extFromText(task.url) || 'other'
}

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
  const [selectedExts, setSelectedExts] = useState<Set<string>>(() => new Set())
  const [discardOthers, setDiscardOthers] = useState(true)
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

  const extGroups = useMemo(() => {
    const counts = new Map<string, number>()
    for (const task of tasks) {
      const ext = taskExtOf(task)
      counts.set(ext, (counts.get(ext) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => {
        if (a[0] === 'other') return 1
        if (b[0] === 'other') return -1
        const pa = PRIORITY_EXTS.indexOf(a[0])
        const pb = PRIORITY_EXTS.indexOf(b[0])
        if (pa >= 0 && pb >= 0) return pa - pb
        if (pa >= 0) return -1
        if (pb >= 0) return 1
        return b[1] - a[1]
      })
      .map(([ext, count]) => ({ ext, count }))
  }, [tasks])

  const hasFilterOptions = tasks.length > 1 && extGroups.length > 1

  // Drop selected extensions that no longer exist in the active batch.
  useEffect(() => {
    if (selectedExts.size === 0) return
    const available = new Set(extGroups.map((g) => g.ext))
    const next = new Set([...selectedExts].filter((e) => available.has(e)))
    if (next.size !== selectedExts.size) setSelectedExts(next)
  }, [extGroups])

  const activeTasks = useMemo(() => {
    if (!hasFilterOptions || selectedExts.size === 0) return tasks
    return tasks.filter((task) => selectedExts.has(taskExtOf(task)))
  }, [tasks, hasFilterOptions, selectedExts])

  const filtering = hasFilterOptions && selectedExts.size > 0
  const unselectedCount = Math.max(0, tasks.length - activeTasks.length)

  useEffect(() => {
    const element = contentRef.current
    if (!element) return
    const report = (): void => window.pulse.browserPromptResize(element.offsetHeight)
    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [tasks.length, activeTasks.length, lang, error, settings, pickingQueue, hasFilterOptions])

  const toggleExt = (ext: string): void => {
    setSelectedExts((prev) => {
      const next = new Set(prev)
      if (next.has(ext)) next.delete(ext)
      else next.add(ext)
      return next
    })
  }

  const run = async (action: BrowserPromptAction, queueId?: string): Promise<void> => {
    if (busy) return
    const targetIds =
      action === 'later' ? tasks.map((task) => task.id) : activeTasks.map((task) => task.id)
    if (!targetIds.length) return
    const targetSet = new Set(targetIds)
    const discardIds =
      (action === 'now' || action === 'queue') && filtering && discardOthers
        ? tasks.filter((task) => !targetSet.has(task.id)).map((task) => task.id)
        : []
    setBusy(action)
    setError(null)
    try {
      const result = await window.pulse.browserPromptAction(
        action,
        targetIds,
        action === 'queue' ? queueId : undefined
      )
      if (!result.ok) {
        setError(result.error || t.browserPrompt.actionFailed)
        return
      }
      if (discardIds.length > 0) {
        await window.pulse.browserPromptAction('cancel', discardIds)
      }
      setPickingQueue(false)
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

  if (!settings || !tasks.length) {
    return <div className="h-screen w-screen bg-panel" />
  }

  const multiple = activeTasks.length > 1
  const title =
    tasks.length > 1
      ? t.browserPrompt.batchTitle.replace('{count}', String(tasks.length))
      : t.browserPrompt.title
  const hint = tasks.length > 1 ? t.browserPrompt.batchHint : t.browserPrompt.hint
  const visible = activeTasks.slice(0, tasks.length > 1 ? 8 : 1)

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

        {hasFilterOptions ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedExts(new Set())}
              aria-pressed={!filtering}
              className={cn(
                'chip cursor-pointer py-0.5! text-[10px]! transition',
                !filtering
                  ? 'border-brand/45! bg-brand/12! font-semibold text-brand!'
                  : 'hover:border-line2!'
              )}
            >
              {t.browserPrompt.filterAll} ({tasks.length})
            </button>
            {extGroups.map(({ ext, count }) => {
              const active = selectedExts.has(ext)
              const label = ext === 'other' ? t.browserPrompt.filterOther : ext.toUpperCase()
              return (
                <button
                  key={ext}
                  type="button"
                  onClick={() => toggleExt(ext)}
                  aria-pressed={active}
                  className={cn(
                    'chip cursor-pointer py-0.5! text-[10px]! tabular transition',
                    active
                      ? 'border-brand/45! bg-brand/12! font-semibold text-brand!'
                      : 'hover:border-line2!'
                  )}
                  dir="ltr"
                >
                  {label} ({count})
                </button>
              )
            })}
            {filtering ? (
              <span className="ms-auto text-[10px] font-medium text-brand tabular">
                {t.browserPrompt.filterCount.replace('{count}', String(activeTasks.length))}
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="mt-2.5 max-h-44 overflow-y-auto rounded-xl border border-line bg-elev/30 p-2.5">
          {visible.map((task) => {
            const ext = taskExtOf(task)
            return (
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
                {ext !== 'other' ? (
                  <span className="chip shrink-0 py-0! text-[8.5px]! uppercase" dir="ltr">
                    {ext}
                  </span>
                ) : null}
              </div>
            )
          })}
          {activeTasks.length > visible.length ? (
            <div className="pt-1.5 text-[9.5px] text-faint">
              {t.browserPrompt.more.replace('{count}', String(activeTasks.length - visible.length))}
            </div>
          ) : null}
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[9.5px] text-faint">
          <span className="flex items-center gap-1.5">
            <Clock size={11} />
            {t.browserPrompt.waiting}
          </span>
          {filtering && unselectedCount > 0 ? (
            <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-muted">
              <input
                type="checkbox"
                checked={discardOthers}
                onChange={(e) => setDiscardOthers(e.target.checked)}
                className="h-3 w-3 accent-[var(--c-brand)]"
              />
              <span>
                {t.browserPrompt.discardUnselected.replace('{count}', String(unselectedCount))}
              </span>
            </label>
          ) : null}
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
                {filtering
                  ? `${t.browserPrompt.addAllToQueue} (${activeTasks.length})`
                  : multiple
                    ? t.browserPrompt.addAllToQueue
                    : t.browserPrompt.addToQueue}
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
              {filtering
                ? `${t.browserPrompt.cancel} (${activeTasks.length})`
                : multiple
                  ? t.browserPrompt.cancelAll
                  : t.browserPrompt.cancel}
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
              {filtering
                ? `${t.browserPrompt.addToQueue} (${activeTasks.length})`
                : multiple
                  ? t.browserPrompt.addAllToQueue
                  : t.browserPrompt.addToQueue}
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
              {filtering
                ? `${t.browserPrompt.startNow} (${activeTasks.length})`
                : multiple
                  ? t.browserPrompt.startAll
                  : t.browserPrompt.startNow}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
