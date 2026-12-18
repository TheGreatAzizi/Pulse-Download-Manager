import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRight,
  Check,
  CircleCheck,
  Disc3,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Usb,
  X
} from 'lucide-react'
import type {
  DownloadTask,
  IsoDownload,
  IsoInfo,
  OsCatalog,
  OsEdition,
  OsEntry,
  UsbDrive,
  UsbJobPhase,
  UsbJobState,
  UsbSupport
} from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError, cn, formatBytes, formatSpeed } from '../lib/format'

let rememberedJobId: string | null = null

const TERMINAL_PHASES: UsbJobPhase[] = ['done', 'error', 'canceled']
const isTerminalPhase = (phase: UsbJobPhase): boolean => TERMINAL_PHASES.includes(phase)

function statusTone(status: DownloadTask['status']): string {
  if (status === 'error') return 'border-bad/40! bg-bad/10! text-bad!'
  if (status === 'completed') return 'border-ok/40! bg-ok/10! text-ok!'
  if (status === 'paused' || status === 'queued' || status === 'scheduled') {
    return 'border-warn/40! bg-warn/10! text-warn!'
  }
  return 'border-brand/40! bg-brand/10! text-brand!'
}

export function OsUsbPage(): React.JSX.Element {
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
  const [savedIsos, setSavedIsos] = useState<IsoDownload[]>([])
  const [isoPath, setIsoPath] = useState<string | null>(null)
  const [isoInfo, setIsoInfo] = useState<IsoInfo | null>(null)
  const [isoBusy, setIsoBusy] = useState(false)
  const [isoError, setIsoError] = useState<string | null>(null)
  const [usb, setUsb] = useState<UsbSupport | null>(null)
  const [drivesLoading, setDrivesLoading] = useState(true)
  const [selectedDriveNumber, setSelectedDriveNumber] = useState<number | null>(null)
  const [usbError, setUsbError] = useState<string | null>(null)
  const [confirmText, setConfirmText] = useState('')
  const [job, setJob] = useState<UsbJobState | null>(null)
  const [starting, setStarting] = useState(false)
  const [canceling, setCanceling] = useState(false)
  const usbRef = useRef<HTMLDivElement>(null)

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

  const refreshDrives = useCallback(async (): Promise<void> => {
    setDrivesLoading(true)
    setUsbError(null)
    try {
      const support = await window.pulse.usbSupport()
      setUsb(support)
      setUsbError(support.error || null)
      setSelectedDriveNumber((current) =>
        current !== null && support.drives.some((drive) => drive.number === current) ? current : null
      )
    } catch (err) {
      setUsbError(cleanIpcError(err, t.os.usbError))
    } finally {
      setDrivesLoading(false)
    }
  }, [t.os.usbError])

  useEffect(() => {
    void refreshDrives()
  }, [refreshDrives])

  const completedIsoKey = useMemo(
    () =>
      tasks
        .filter((task) => task.status === 'completed' && /\.iso$/i.test(task.fileName))
        .map((task) => `${task.id}:${task.updatedAt}`)
        .join('|'),
    [tasks]
  )

  useEffect(() => {
    let cancelled = false
    window.pulse
      .isoDownloads()
      .then((list) => {
        if (!cancelled) setSavedIsos(list)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [completedIsoKey])

  useEffect(() => {
    if (rememberedJobId) {
      void window.pulse
        .usbJob(rememberedJobId)
        .then((snapshot) => {
          if (snapshot) setJob(snapshot)
        })
        .catch(() => undefined)
    }
    const unsubscribe = window.pulse.subscribe((event) => {
      if (event.type !== 'usb:job') return
      rememberedJobId = event.job.id
      setJob(event.job)
      setCanceling(false)
      if (isTerminalPhase(event.job.phase)) void refreshDrives()
    })
    return unsubscribe
  }, [refreshDrives])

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

  const selectedDrive: UsbDrive | null =
    usb?.drives.find((drive) => drive.number === selectedDriveNumber) || null
  const jobActive = Boolean(job && !isTerminalPhase(job.phase))
  const confirmWord = t.os.usbConfirmWord
  const requiredBytes = isoInfo
    ? isoInfo.isWindows
      ? Math.ceil(isoInfo.size * 1.04) + 256 * 1024 * 1024
      : isoInfo.size + 1024 * 1024
    : 0
  const driveTooSmall = Boolean(selectedDrive && requiredBytes > 0 && selectedDrive.size < requiredBytes)
  const canCreate = Boolean(
    isoInfo &&
      selectedDrive &&
      !driveTooSmall &&
      !starting &&
      !jobActive &&
      confirmText.trim().toUpperCase() === confirmWord.toUpperCase()
  )

  const pickIso = async (path: string): Promise<void> => {
    setIsoBusy(true)
    setIsoError(null)
    setIsoPath(path)
    setIsoInfo(null)
    try {
      setIsoInfo(await window.pulse.inspectIso(path))
    } catch {
      setIsoError(t.os.isoReadError)
      setIsoPath(null)
    } finally {
      setIsoBusy(false)
    }
  }

  const chooseIso = async (): Promise<void> => {
    try {
      const path = await window.pulse.chooseIsoFile()
      if (path) await pickIso(path)
    } catch {
      setIsoError(t.os.isoReadError)
    }
  }

  const useIsoForUsb = async (path: string): Promise<void> => {
    usbRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    await pickIso(path)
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
      pushToast('error', cleanIpcError(err, t.os.loadFailed))
    }
  }

  const startJob = async (): Promise<void> => {
    if (!isoInfo || !selectedDrive || !canCreate) return
    setStarting(true)
    setUsbError(null)
    try {
      const created = await window.pulse.usbCreate({
        isoPath: isoInfo.path,
        diskNumber: selectedDrive.number,
        serial: selectedDrive.serial,
        mode: 'auto'
      })
      rememberedJobId = created.id
      setJob(created)
      setConfirmText('')
    } catch (err) {
      const message = cleanIpcError(err, t.os.usbFailed)
      setUsbError(message)
      pushToast('error', message)
    } finally {
      setStarting(false)
    }
  }

  const cancelJob = async (): Promise<void> => {
    if (!job || isTerminalPhase(job.phase)) return
    setCanceling(true)
    try {
      await window.pulse.usbCancel(job.id)
    } catch (err) {
      setCanceling(false)
      pushToast('error', cleanIpcError(err, t.os.usbFailed))
    }
  }

  const activeTask = (task: DownloadTask): void => {
    setSelectedId(task.id)
    setView('all')
  }

  const entryText = (entry: OsEntry): string => {
    const copy = t.os.entries[entry.id as keyof typeof t.os.entries]
    return copy || entry.description
  }

  const windowsIso = Boolean(isoInfo?.isWindows)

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
                    const completedPath = completed
                      ? task.filePath || `${task.dir}/${task.fileName}`
                      : ''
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
                          ) : completed && completedPath ? (
                            <>
                              <span className="chip border-ok/40! bg-ok/10! text-ok!">
                                <CircleCheck size={11} />
                                {t.os.downloaded}
                              </span>
                              <button
                                type="button"
                                onClick={() => void useIsoForUsb(completedPath)}
                                className="btn btn-primary h-8 px-2.5 text-[11px]"
                              >
                                <Usb size={13} />
                                {t.os.useForUsb}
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

        <section ref={usbRef} className="panel rounded-xl2 p-4">
          <div className="flex flex-wrap items-start gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-line/70 bg-elev2 text-ink">
              <Usb size={21} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-[14px] font-bold">{t.os.usbTitle}</h2>
              <p className="mt-1 max-w-[760px] text-[11px] leading-relaxed text-muted">{t.os.usbSubtitle}</p>
            </div>
            {usb?.supported ? (
              <button
                type="button"
                onClick={() => void refreshDrives()}
                disabled={drivesLoading || jobActive}
                className="btn btn-ghost h-9 px-3 text-[11px]"
              >
                {drivesLoading ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <RefreshCw size={14} />
                )}
                {t.os.usbRefresh}
              </button>
            ) : null}
          </div>

          {usb && !usb.supported ? (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-warn/30 bg-warn/8 p-3.5">
              <ShieldAlert size={17} className="mt-0.5 shrink-0 text-warn" />
              <div className="min-w-0">
                <div className="text-[11.5px] font-semibold text-warn">{t.os.unsupportedTitle}</div>
                <p className="mt-1 text-[10.5px] leading-relaxed text-muted">{t.os.unsupportedBody}</p>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-col gap-3">
              <div className="grid gap-3 lg:grid-cols-2">
                <div className="flex flex-col rounded-xl border border-line/60 bg-elev/35 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[11.5px] font-bold">{t.os.usbPickIso}</h3>
                    {isoPath ? (
                      <button
                        type="button"
                        onClick={() => {
                          setIsoPath(null)
                          setIsoInfo(null)
                          setIsoError(null)
                        }}
                        disabled={jobActive}
                        className="icon-btn h-7 w-7"
                        title={t.common.close}
                        aria-label={t.common.close}
                      >
                        <X size={13} />
                      </button>
                    ) : null}
                  </div>

                  {isoBusy ? (
                    <div className="mt-3 flex items-center gap-2 rounded-lg border border-line/60 bg-elev/50 p-2.5 text-[11px] text-muted">
                      <Loader2 size={14} className="animate-spin" />
                      {t.os.isoInspecting}
                    </div>
                  ) : isoInfo ? (
                    <div className="mt-2.5 rounded-lg border border-brand/30 bg-brand/8 p-2.5">
                      <div className="flex items-start gap-2">
                        <Disc3 size={15} className="mt-0.5 shrink-0 text-brand" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[11.5px] font-semibold" title={isoInfo.path}>
                            {isoInfo.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                            <span dir="ltr">{formatBytes(isoInfo.size)}</span>
                            <span className="chip border-brand/35! bg-brand/10! text-brand!">
                              {isoInfo.isWindows ? t.os.isoWindows : t.os.isoLinux}
                            </span>
                            {isoInfo.isUefi ? <span className="chip">{t.os.isoUefi}</span> : null}
                            {isoInfo.isBios ? <span className="chip">{t.os.isoBios}</span> : null}
                            {isoInfo.installImage ? (
                              <span className="chip" dir="ltr">
                                install.{isoInfo.installImage}
                              </span>
                            ) : null}
                          </div>
                          {isoInfo.detection === 'name' ? (
                            <div className="mt-1.5 flex items-center gap-1 text-[10px] text-warn">
                              <AlertTriangle size={11} />
                              {t.os.isoDetectionName}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2.5 rounded-lg border border-dashed border-line2/70 bg-elev/30 p-2.5 text-[10.5px] leading-relaxed text-faint">
                      {t.os.isoEmpty}
                    </div>
                  )}

                  {isoError ? (
                    <div className="mt-2 flex items-start gap-1.5 text-[10.5px] text-bad">
                      <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                      <span>{isoError}</span>
                    </div>
                  ) : null}

                  <div className="mt-3 text-[10px] font-semibold text-faint">{t.os.downloadedIsos}</div>
                  {savedIsos.length ? (
                    <div className="scroll-y mt-1.5 max-h-[144px] space-y-1 pe-1">
                      {savedIsos.map((iso) => {
                        const active = isoPath === iso.path
                        return (
                          <button
                            key={iso.id}
                            type="button"
                            disabled={isoBusy || jobActive}
                            onClick={() => void pickIso(iso.path)}
                            className={cn(
                              'flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-start transition disabled:opacity-60',
                              active
                                ? 'border-brand/50 bg-brand/10'
                                : 'border-line/60 bg-elev/40 hover:border-line2 hover:bg-elev2/60'
                            )}
                          >
                            <Disc3 size={14} className={cn('shrink-0', active ? 'text-brand' : 'text-faint')} />
                            <span className="min-w-0 flex-1 truncate text-[11px] font-medium" title={iso.name}>
                              {iso.name}
                            </span>
                            <span className="shrink-0 text-[10px] text-faint" dir="ltr">
                              {formatBytes(iso.size)}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="mt-1.5 text-[10.5px] leading-relaxed text-faint">{t.os.noIsos}</div>
                  )}

                  <button
                    type="button"
                    onClick={() => void chooseIso()}
                    disabled={isoBusy || jobActive}
                    className="btn btn-ghost mt-2.5 h-8 self-start px-2.5 text-[11px]"
                  >
                    <HardDrive size={13} />
                    {t.os.chooseIso}
                  </button>
                </div>

                <div className="flex flex-col rounded-xl border border-line/60 bg-elev/35 p-3.5">
                  <h3 className="text-[11.5px] font-bold">{t.os.usbPickDrive}</h3>
                  {drivesLoading && !usb ? (
                    <div className="mt-3 flex items-center gap-2 text-[11px] text-muted">
                      <Loader2 size={14} className="animate-spin" />
                      {t.os.usbLoading}
                    </div>
                  ) : null}
                  {usbError ? (
                    <div className="mt-2.5 flex items-start gap-1.5 rounded-lg border border-bad/30 bg-bad/8 p-2.5 text-[10.5px] text-bad">
                      <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                      <span>{usbError}</span>
                    </div>
                  ) : null}
                  <div className="mt-2.5 space-y-1.5">
                    {(usb?.drives || []).map((drive) => {
                      const selected = selectedDriveNumber === drive.number
                      const tooSmall = requiredBytes > 0 && drive.size < requiredBytes
                      return (
                        <button
                          key={drive.number}
                          type="button"
                          disabled={jobActive || drivesLoading || (tooSmall && !selected)}
                          title={tooSmall && !selected ? t.os.usbRequired.replace('{size}', formatBytes(requiredBytes)) : undefined}
                          onClick={() => setSelectedDriveNumber(selected ? null : drive.number)}
                          className={cn(
                            'flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-start transition disabled:cursor-not-allowed disabled:opacity-60',
                            selected
                              ? 'border-brand/50 bg-brand/8'
                              : 'border-line/60 bg-elev/40 hover:border-line2 hover:bg-elev2/60'
                          )}
                        >
                          <span
                            className={cn(
                              'mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border',
                              selected ? 'border-brand bg-brand text-white' : 'border-line2'
                            )}
                          >
                            {selected ? <Check size={11} strokeWidth={3} /> : null}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-[11.5px] font-semibold">{drive.model || 'USB'}</span>
                              <span className="chip" dir="ltr">
                                #{drive.number}
                              </span>
                              <span className="chip" dir="ltr">
                                {formatBytes(drive.size)}
                              </span>
                              {tooSmall ? (
                                <span className="chip border-bad/40! bg-bad/10! text-bad!">
                                  {t.os.usbTooSmall}
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                              {drive.volumes.length ? (
                                drive.volumes.map((volume) => (
                                  <span key={volume.letter} className="chip" dir="ltr">
                                    {volume.letter}: {volume.label || volume.fileSystem}
                                  </span>
                                ))
                              ) : (
                                <span>{t.os.noLetter}</span>
                              )}
                            </div>
                            {selected && !tooSmall ? (
                              <div className="mt-1.5 flex items-center gap-1 text-[10px] font-medium text-warn">
                                <ShieldAlert size={12} />
                                {t.os.eraseWarning}
                              </div>
                            ) : null}
                            {tooSmall ? (
                              <div className="mt-1.5 flex items-center gap-1 text-[10px] font-medium text-bad">
                                <AlertTriangle size={11} />
                                {t.os.usbRequired.replace('{size}', formatBytes(requiredBytes))}
                              </div>
                            ) : null}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                  {!drivesLoading && usb && !usb.error && !(usb.drives || []).length ? (
                    <div className="mt-2.5 rounded-lg border border-dashed border-line2/70 bg-elev/30 p-3 text-[10.5px] leading-relaxed text-faint">
                      {t.os.usbNoDrives}
                    </div>
                  ) : null}
                  {drivesLoading && usb ? (
                    <div className="mt-2 flex items-center gap-1.5 text-[10px] text-faint">
                      <Loader2 size={11} className="animate-spin" />
                      {t.os.usbLoading}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="rounded-xl border border-line/60 bg-elev/35 p-3.5">
                <h3 className="text-[11.5px] font-bold">{t.os.usbConfirm}</h3>
                {isoInfo && selectedDrive ? (
                  <div className="mt-2.5 flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted">
                      <span className="chip border-brand/35! bg-brand/10! text-brand!" dir="ltr">
                        {isoInfo.name}
                      </span>
                      <ArrowRight size={13} className="shrink-0 text-faint rtl:rotate-180" />
                      <span className="chip" dir="ltr">
                        #{selectedDrive.number} · {selectedDrive.model || 'USB'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-faint">
                      <span>{windowsIso ? t.os.usbWindowsNote : t.os.usbRawNote}</span>
                      <span dir="ltr">
                        {t.os.usbRequired.replace('{size}', formatBytes(requiredBytes))}
                      </span>
                      {driveTooSmall ? (
                        <span className="font-medium text-bad">{t.os.usbTooSmall}</span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="min-w-[220px] flex-1">
                        <span className="mb-1 block text-[10px] text-faint">
                          {t.os.usbConfirmHint.replace('{word}', confirmWord)}
                        </span>
                        <input
                          value={confirmText}
                          onChange={(event) => setConfirmText(event.target.value)}
                          disabled={jobActive || starting}
                          placeholder={t.os.usbConfirmPlaceholder.replace('{word}', confirmWord)}
                          className="field h-9 w-full px-3 text-[12px]"
                          dir="ltr"
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => void startJob()}
                        disabled={!canCreate}
                        className="btn btn-primary h-9 px-3.5 text-[11.5px]"
                      >
                        {starting ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Usb size={14} />
                        )}
                        {starting ? t.os.usbCreating : t.os.usbCreate}
                      </button>
                    </div>
                    <div className="flex items-start gap-1.5 text-[10px] text-faint">
                      <ShieldAlert size={12} className="mt-0.5 shrink-0 text-warn" />
                      <span>{t.os.usbAdmin}</span>
                    </div>
                  </div>
                ) : (
                  <p className="mt-1.5 text-[10.5px] leading-relaxed text-faint">{t.os.isoEmpty}</p>
                )}
              </div>

              {job ? (
                <div
                  className={cn(
                    'rounded-xl border p-3.5',
                    job.phase === 'done'
                      ? 'border-ok/35 bg-ok/8'
                      : job.phase === 'error'
                        ? 'border-bad/35 bg-bad/8'
                        : 'border-brand/35 bg-brand/6'
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <div
                      className={cn(
                        'grid h-8 w-8 shrink-0 place-items-center rounded-lg',
                        job.phase === 'done'
                          ? 'bg-ok/15 text-ok'
                          : job.phase === 'error'
                            ? 'bg-bad/15 text-bad'
                            : 'bg-brand/12 text-brand'
                      )}
                    >
                      {job.phase === 'done' ? (
                        <CircleCheck size={16} />
                      ) : job.phase === 'error' ? (
                        <AlertTriangle size={16} />
                      ) : jobActive ? (
                        <Loader2 size={16} className="animate-spin" />
                      ) : (
                        <Usb size={16} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'text-[12px] font-bold',
                            job.phase === 'done'
                              ? 'text-ok'
                              : job.phase === 'error'
                                ? 'text-bad'
                                : 'text-ink'
                          )}
                        >
                          {job.phase === 'done'
                            ? t.os.usbDone
                            : job.phase === 'error'
                              ? t.os.usbFailed
                              : t.os.usbPhase[job.phase]}
                        </span>
                        <span className="chip" dir="ltr">
                          {job.mode === 'windows' ? 'Windows' : 'DD'}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-[10px] text-faint" dir="ltr" title={job.isoName}>
                        {job.isoName} → #{job.diskNumber} {job.driveLabel}
                      </div>
                    </div>
                    {jobActive ? (
                      <button
                        type="button"
                        onClick={() => void cancelJob()}
                        disabled={canceling}
                        className="btn btn-ghost h-8 px-2.5 text-[11px]"
                      >
                        {t.os.usbCancel}
                      </button>
                    ) : null}
                  </div>

                  {job.phase !== 'done' && job.phase !== 'error' ? (
                    <div className="mt-3">
                      <div className="h-2 overflow-hidden rounded-full bg-elev2">
                        <div
                          className="h-full rounded-full bg-brand transition-[width] duration-500"
                          style={{
                            width: `${job.total > 0 ? Math.min(100, Math.max(0, (job.written / job.total) * 100)) : 0}%`
                          }}
                        />
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted">
                        <span dir="ltr">
                          {formatBytes(job.written)} / {formatBytes(job.total)}
                        </span>
                        <span className="tabular" dir="ltr">
                          {job.total > 0 ? `${Math.floor((job.written / job.total) * 100)}%` : ''}
                        </span>
                        {job.speed > 0 ? (
                          <span dir="ltr">{formatSpeed(job.speed)}</span>
                        ) : null}
                        {job.message ? <span>{job.message}</span> : null}
                      </div>
                    </div>
                  ) : null}

                  {job.phase === 'done' ? (
                    <p className="mt-2 text-[10.5px] leading-relaxed text-muted">{t.os.usbDoneHint}</p>
                  ) : null}
                  {job.phase === 'error' ? (
                    <p className="mt-2 text-[10.5px] leading-relaxed text-bad">
                      {job.error || t.os.usbFailed}
                    </p>
                  ) : null}
                  {job.phase === 'canceled' ? (
                    <p className="mt-2 text-[10.5px] leading-relaxed text-warn">{t.os.usbCanceled}</p>
                  ) : null}
                  {jobActive ? (
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-faint">
                      <span className="inline-flex items-center gap-1">
                        <Download size={11} />
                        {t.os.keepOpen}
                      </span>
                      <span>{t.os.cancelHint}</span>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
