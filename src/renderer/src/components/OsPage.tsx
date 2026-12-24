import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  CircleCheck,
  Disc3,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles
} from 'lucide-react'
import type { DownloadTask, OsCatalog, OsEdition, OsEntry } from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError, cn, formatBytes } from '../lib/format'

function statusTone(status: DownloadTask['status']): string {
  if (status === 'error') return 'border-bad/40! bg-bad/10! text-bad!'
  if (status === 'completed') return 'border-ok/40! bg-ok/10! text-ok!'
  if (status === 'paused' || status === 'queued' || status === 'scheduled') {
    return 'border-warn/40! bg-warn/10! text-warn!'
  }
  return 'border-brand/40! bg-brand/10! text-brand!'
}

export function OsPage(): React.JSX.Element {
  const {
    t,
    tasks,
    settings,
    pushToast,
    setView,
    setSelectedId
  } = useApp()
  const [catalog, setCatalog] = useState<OsCatalog | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState<string | null>(null)

  const loadCatalog = useCallback(
    async (force = false): Promise<void> => {
      setCatalogLoading(true)
      setCatalogError(null)
      try {
        setCatalog(await window.pulse.osCatalog(force))
      } catch (err) {
        setCatalogError(cleanIpcError(err, t.os.loadFailed))
      } finally {
        setCatalogLoading(false)
      }
    },
    [t.os.loadFailed]
  )

  useEffect(() => {
    void loadCatalog(false)
  }, [loadCatalog])

  const taskByUrl = useMemo(() => {
    const map = new Map<string, DownloadTask>()
    for (const task of tasks) {
      const previous = map.get(task.url)
      if (!previous || (task.updatedAt || 0) >= (previous.updatedAt || 0)) map.set(task.url, task)
    }
    return map
  }, [tasks])

  const entries = useMemo(() => {
    const list = catalog?.entries ? [...catalog.entries] : []
    return list.sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)))
  }, [catalog])

  const activeTask = (task: DownloadTask): void => {
    setSelectedId(task.id)
    setView('all')
  }

  const entryText = (entry: OsEntry): string => {
    const copy = t.os.entries[entry.id as keyof typeof t.os.entries]
    return copy || entry.description
  }

  const downloadEdition = async (entry: OsEntry, edition: OsEdition): Promise<void> => {
    if (!edition.url) return
    try {
      await window.pulse.addDownload({
        url: edition.url,
        fileName: edition.fileName,
        dir: settings.downloadDir,
        checksum: edition.checksum,
        title: `${entry.name} · ${edition.desktop}`
      })
      pushToast('success', t.toast.added)
    } catch (err) {
      pushToast('error', cleanIpcError(err, t.os.downloadFailed))
    }
  }

  return (
    <div className="os-page scroll-y min-h-0 flex-1">
      <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 p-5">
        <section className="panel rounded-xl2 p-4">
          <div className="flex flex-wrap items-start gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-brand/25 bg-brand/10 text-brand">
              <Disc3 size={21} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-[14px] font-bold">{t.os.title}</h2>
              <p className="mt-1 max-w-[760px] text-[11px] leading-relaxed text-muted">{t.os.intro}</p>
            </div>
            <button
              type="button"
              onClick={() => void loadCatalog(true)}
              disabled={catalogLoading}
              className="btn btn-ghost h-9 px-3 text-[11px]"
            >
              {catalogLoading ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <RefreshCw size={14} />
              )}
              {catalogLoading ? t.os.refreshing : t.os.refresh}
            </button>
          </div>
        </section>

        {catalogError ? (
          <div className="flex items-start gap-2.5 rounded-xl2 border border-bad/30 bg-bad/8 p-3.5">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-bad" />
            <div className="min-w-0 flex-1 text-[11px]">
              <div className="font-semibold text-bad">{t.os.loadFailed}</div>
              <div className="mt-0.5 text-muted">{catalogError}</div>
            </div>
            <button
              type="button"
              onClick={() => void loadCatalog(true)}
              className="btn btn-soft h-8 px-2.5 text-[11px]"
            >
              {t.os.retry}
            </button>
          </div>
        ) : null}

        {catalogLoading && !catalog ? (
          <div className="panel flex items-center justify-center gap-2 rounded-xl2 p-8 text-[11.5px] text-muted">
            <Loader2 size={16} className="animate-spin" />
            {t.os.loading}
          </div>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {entries.map((entry) => (
              <article
                key={entry.id}
                className={cn(
                  'flex flex-col rounded-xl2 border bg-panel p-4',
                  entry.recommended
                    ? 'border-brand/45 ring-1 ring-brand/15 lg:col-span-2'
                    : 'border-line/70'
                )}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={cn(
                      'grid h-10 w-10 shrink-0 place-items-center rounded-xl border',
                      entry.recommended
                        ? 'border-brand/30 bg-brand/12 text-brand'
                        : 'border-line/70 bg-elev2 text-muted'
                    )}
                  >
                    <Disc3 size={19} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-[13.5px] font-bold">{entry.name}</h3>
                      {entry.recommended ? (
                        <span className="chip border-brand/40! bg-brand/10! text-brand!">
                          <Sparkles size={10} />
                          {t.os.recommended}
                        </span>
                      ) : null}
                      {entry.version ? (
                        <span className="chip" dir="ltr">
                          {entry.version === 'latest' ? t.os.latest : entry.version}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-faint">
                      <span>{entry.vendor}</span>
                      <span>·</span>
                      <span>{t.os.official}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void window.pulse.openExternal(entry.pageUrl)}
                    className="icon-btn h-7 w-7 shrink-0"
                    title={t.os.openPage}
                    aria-label={t.os.openPage}
                  >
                    <ExternalLink size={13} />
                  </button>
                </div>

                <p className="mt-2.5 text-[11px] leading-relaxed text-muted">{entryText(entry)}</p>

                <div
                  className={cn(
                    'mt-3 flex-1',
                    entry.recommended ? 'grid gap-1.5 sm:grid-cols-2' : 'flex flex-col gap-1.5'
                  )}
                >
                  {entry.editions.map((edition) => {
                    const task = edition.url ? taskByUrl.get(edition.url) : undefined
                    const completed = task?.status === 'completed'
                    return (
                      <div
                        key={edition.id}
                        className="rounded-lg border border-line/60 bg-elev/40 px-2.5 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11.5px] font-semibold">{edition.desktop}</span>
                          {edition.recommended ? (
                            <span className="chip border-brand/35! bg-brand/10! text-brand!">
                              {t.os.recommended}
                            </span>
                          ) : null}
                          {edition.size ? (
                            <span className="text-[10px] text-faint" dir="ltr">
                              {formatBytes(edition.size)}
                            </span>
                          ) : null}
                          {edition.manual ? (
                            <span className="chip">{t.os.manual}</span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 text-[10px] text-faint">{edition.name}</div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {edition.manual || !edition.url ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void window.pulse.openExternal(edition.pageUrl)}
                                className="btn btn-primary h-8 px-2.5 text-[11px]"
                              >
                                <ExternalLink size={13} />
                                {t.os.openPage}
                              </button>
                              <span className="text-[10px] text-faint">{t.os.manualHint}</span>
                            </>
                          ) : completed && task ? (
                            <>
                              <span className="chip border-ok/40! bg-ok/10! text-ok!">
                                <CircleCheck size={11} />
                                {t.os.downloaded}
                              </span>
                              <button
                                type="button"
                                onClick={() => activeTask(task)}
                                className="btn btn-ghost h-8 px-2.5 text-[11px]"
                              >
                                {t.os.viewDownload}
                              </button>
                            </>
                          ) : task ? (
                            <>
                              <span className={cn('chip', statusTone(task.status))}>
                                {t.status[task.status]}
                              </span>
                              <button
                                type="button"
                                onClick={() => activeTask(task)}
                                className="btn btn-ghost h-8 px-2.5 text-[11px]"
                              >
                                {t.os.viewDownload}
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => void downloadEdition(entry, edition)}
                                className="btn btn-primary h-8 px-2.5 text-[11px]"
                              >
                                <ArrowDownToLine size={13} />
                                {t.os.download}
                              </button>
                              {edition.note && entry.id === 'windows' ? (
                                <span className="text-[10px] leading-snug text-faint">{edition.note}</span>
                              ) : null}
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {!entry.editions.length && entry.error ? (
                    <div className="flex items-start gap-1.5 rounded-lg border border-warn/30 bg-warn/8 px-2.5 py-2 text-[10.5px] text-warn">
                      <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                      <span>{entry.error}</span>
                    </div>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
