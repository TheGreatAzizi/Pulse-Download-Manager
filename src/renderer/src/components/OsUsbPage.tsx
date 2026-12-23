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
  ImageChecksumResult,
  IsoDownload,
  IsoInfo,
  OsCatalog,
  OsEdition,
  OsEntry,
  UsbChecksumAlgorithm,
  UsbDrive,
  UsbFileSystem,
  UsbJobPhase,
  UsbJobState,
  UsbPartitionScheme,
  UsbSupport,
  UsbTargetSystem,
  UsbWindowsImage,
  UsbWindowsLookupInput,
  UsbWriteMode
} from '@shared/types'
import {
  computeUsbLayout,
  isUsbTargetCombinationValid,
  normalizeVolumeLabel,
  requiresUefiNtfs,
  supportsUefiNtfs,
  resolveUsbWriteMode,
  sanitizeVolumeLabel,
  USB_CLUSTER_SIZES,
  USB_DEFAULT_LABEL,
  USB_FAT32_MAX_BYTES,
  USB_LABEL_LIMITS,
  USB_PERSISTENCE_MAX_MB,
  USB_PERSISTENCE_MIN_MB,
  WINDOWS_LOOKUP_ARCHES,
  WINDOWS_LOOKUP_EDITIONS_BY_VERSION,
  WINDOWS_LOOKUP_LANGUAGES,
  WINDOWS_LOOKUP_VERSIONS,
  usbMinimumDriveBytes,
  usbRequiredBytes,
  type UsbRequestedMode
} from '@shared/usb'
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
  const [requestedMode, setRequestedMode] = useState<UsbRequestedMode>('auto')
  const [partitionScheme, setPartitionScheme] = useState<UsbPartitionScheme>('gpt')
  const [targetSystem, setTargetSystem] = useState<UsbTargetSystem>('uefi')
  const [fileSystem, setFileSystem] = useState<UsbFileSystem>('fat32')
  const [clusterSize, setClusterSize] = useState(0)
  const [volumeLabel, setVolumeLabel] = useState(USB_DEFAULT_LABEL)
  const [labelTouched, setLabelTouched] = useState(false)
  const [quickFormat, setQuickFormat] = useState(true)
  const [checkBadBlocks, setCheckBadBlocks] = useState<0 | 1 | 2>(0)
  const [createExtras, setCreateExtras] = useState(false)
  const [uefiNtfs, setUefiNtfs] = useState(true)
  const [persistenceMb, setPersistenceMb] = useState(0)
  const [windowsImages, setWindowsImages] = useState<UsbWindowsImage[]>([])
  const [windowsImagesLoading, setWindowsImagesLoading] = useState(false)
  const [windowsImagesError, setWindowsImagesError] = useState<string | null>(null)
  const [windowsImagesReload, setWindowsImagesReload] = useState(0)
  const [imageIndex, setImageIndex] = useState<number | null>(null)
  const [winVersion, setWinVersion] = useState<UsbWindowsLookupInput['version']>('windows11')
  const [winEdition, setWinEdition] = useState('Home/Pro/Edu')
  const [winLanguage, setWinLanguage] = useState('English')
  const [winArch, setWinArch] = useState<UsbWindowsLookupInput['arch']>('x64')
  const [winLookupBusy, setWinLookupBusy] = useState(false)
  const [winLookupError, setWinLookupError] = useState<string | null>(null)
  const [showHdd, setShowHdd] = useState(false)
  const [checksumAlgorithm, setChecksumAlgorithm] = useState<UsbChecksumAlgorithm>('sha256')
  const [checksumBusy, setChecksumBusy] = useState(false)
  const [checksumResult, setChecksumResult] = useState<ImageChecksumResult | null>(null)
  const [checksumExpected, setChecksumExpected] = useState('')
  const [checksumError, setChecksumError] = useState<string | null>(null)
  const [checksumCopied, setChecksumCopied] = useState(false)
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
      const support = await window.pulse.usbSupport(showHdd)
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
  }, [showHdd, t.os.usbError])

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
  const effectiveMode = resolveUsbWriteMode(isoInfo, requestedMode)
  useEffect(() => {
    if (effectiveMode !== 'wtg') return
    if (fileSystem !== 'ntfs') {
      setFileSystem('ntfs')
      setClusterSize(0)
      setVolumeLabel(
        (current) => sanitizeVolumeLabel(current).slice(0, USB_LABEL_LIMITS.ntfs) || USB_DEFAULT_LABEL
      )
    }
    if (partitionScheme === 'gpt') setTargetSystem('uefi')
    setUefiNtfs(true)
  }, [effectiveMode, fileSystem, partitionScheme])

  const wtgIsoPath =
    effectiveMode === 'wtg' && isoInfo?.isWindows && isoInfo.installImage ? isoInfo.path : ''

  useEffect(() => {
    setWindowsImages([])
    setWindowsImagesError(null)
    setImageIndex(null)
    if (!wtgIsoPath) {
      setWindowsImagesLoading(false)
      return
    }
    let cancelled = false
    setWindowsImagesLoading(true)
    window.pulse
      .usbWindowsImages(wtgIsoPath)
      .then((list) => {
        if (cancelled) return
        setWindowsImages(list)
        setImageIndex((previous) =>
          previous && list.some((image) => image.index === previous) ? previous : (list[0]?.index ?? null)
        )
      })
      .catch((err) => {
        if (!cancelled) setWindowsImagesError(cleanIpcError(err, t.os.usbWtgImagesError))
      })
      .finally(() => {
        if (!cancelled) setWindowsImagesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [wtgIsoPath, windowsImagesReload, t.os.usbWtgImagesError])

  const canUseWindowsMode = Boolean(isoInfo?.isWindows && isoInfo.mediaKind === 'iso')
  const canUseExtractMode = Boolean(isoInfo && isoInfo.mediaKind === 'iso' && !isoInfo.isWindows)
  const canUseWtgMode = Boolean(canUseWindowsMode && isoInfo?.installImage)
  const selectedWindowsImage =
    effectiveMode === 'wtg'
      ? windowsImages.find((image) => image.index === imageIndex) || null
      : null
  const payloadBytes = usbRequiredBytes(isoInfo, effectiveMode, selectedWindowsImage?.size)
  const persistenceActive = Boolean(
    effectiveMode === 'extract' && isoInfo?.persistence && persistenceMb >= USB_PERSISTENCE_MIN_MB
  )
  const persistenceInvalid = Boolean(
    effectiveMode === 'extract' &&
      isoInfo?.persistence &&
      persistenceMb > 0 &&
      (persistenceMb < USB_PERSISTENCE_MIN_MB || persistenceMb > USB_PERSISTENCE_MAX_MB)
  )
  const layoutOptions =
    effectiveMode && effectiveMode !== 'raw' && effectiveMode !== 'format'
      ? {
          scheme: partitionScheme,
          target: targetSystem,
          fileSystem,
          mode: effectiveMode,
          uefiNtfs,
          persistenceMb: persistenceActive ? persistenceMb : 0,
          persistenceKind: isoInfo?.persistence
        }
      : null
  const requiredBytes =
    effectiveMode === 'raw'
      ? payloadBytes
      : layoutOptions
        ? usbMinimumDriveBytes({ ...layoutOptions, requiredBytes: payloadBytes })
        : 0
  const targetComboValid =
    effectiveMode && effectiveMode !== 'raw'
      ? isUsbTargetCombinationValid(partitionScheme, targetSystem, fileSystem, effectiveMode, { uefiNtfs })
      : true
  const showUefiNtfsOption = Boolean(
    effectiveMode &&
      effectiveMode !== 'raw' &&
      effectiveMode !== 'format' &&
      supportsUefiNtfs({ mode: effectiveMode, scheme: partitionScheme, target: targetSystem, fileSystem })
  )
  const uefiNtfsActive = Boolean(layoutOptions?.uefiNtfs && showUefiNtfsOption)
  const uefiNtfsRequired = Boolean(
    effectiveMode &&
      effectiveMode !== 'raw' &&
      requiresUefiNtfs({ mode: effectiveMode, scheme: partitionScheme, target: targetSystem, fileSystem })
  )
  const payloadReady = effectiveMode !== 'wtg' || selectedWindowsImage !== null
  const driveFitsLayout = (drive: UsbDrive): boolean => {
    if (!effectiveMode || effectiveMode === 'format') return true
    if (effectiveMode === 'raw') return drive.size >= payloadBytes
    if (!layoutOptions) return true
    if (drive.size < requiredBytes) return false
    const layout = computeUsbLayout({
      ...layoutOptions,
      driveSize: drive.size,
      requiredBytes: payloadBytes
    })
    return Boolean(layout && layout.fits && layout.mainBytes >= payloadBytes)
  }
  const driveTooSmall = Boolean(selectedDrive && payloadReady && !driveFitsLayout(selectedDrive))
  const fat32LimitHit = Boolean(
    effectiveMode &&
      effectiveMode !== 'raw' &&
      effectiveMode !== 'format' &&
      fileSystem === 'fat32' &&
      payloadBytes > USB_FAT32_MAX_BYTES
  )
  const hasOperation = effectiveMode === 'format' || Boolean(isoInfo)
  const canCreate = Boolean(
    hasOperation &&
      effectiveMode !== null &&
      selectedDrive &&
      !driveTooSmall &&
      targetComboValid &&
      payloadReady &&
      !persistenceInvalid &&
      !windowsImagesLoading &&
      !starting &&
      !jobActive &&
      confirmText.trim().toUpperCase() === confirmWord.toUpperCase()
  )
  const modeLabel = (mode: UsbWriteMode): string => {
    if (mode === 'windows') return t.os.usbModeWindowsShort
    if (mode === 'extract') return t.os.usbModeExtractShort
    if (mode === 'wtg') return t.os.usbModeWtgShort
    if (mode === 'format') return t.os.usbFormatChip
    return t.os.usbModeRawShort
  }
  const modeNote =
    effectiveMode === 'raw'
      ? t.os.usbRawNote
      : effectiveMode === 'windows'
        ? t.os.usbWindowsNote
        : effectiveMode === 'extract'
          ? t.os.usbExtractNote
          : effectiveMode === 'wtg'
            ? t.os.usbWtgNote
            : t.os.usbFormatNote

  const resetChecksum = (): void => {
    setChecksumResult(null)
    setChecksumExpected('')
    setChecksumError(null)
    setChecksumCopied(false)
  }

  const pickIso = async (path: string): Promise<void> => {
    setIsoBusy(true)
    setIsoError(null)
    setIsoPath(path)
    setIsoInfo(null)
    setRequestedMode('auto')
    setPersistenceMb(0)
    setImageIndex(null)
    setWindowsImages([])
    setWindowsImagesError(null)
    resetChecksum()
    try {
      const info = await window.pulse.inspectIso(path)
      setIsoInfo(info)
      if (!labelTouched) setVolumeLabel(normalizeVolumeLabel(info.volumeLabel, fileSystem))
    } catch {
      setIsoError(t.os.isoReadError)
      setIsoPath(null)
    } finally {
      setIsoBusy(false)
    }
  }

  const clearIso = (): void => {
    setIsoPath(null)
    setIsoInfo(null)
    setIsoError(null)
    setRequestedMode('auto')
    setPersistenceMb(0)
    setImageIndex(null)
    setWindowsImages([])
    setWindowsImagesError(null)
    resetChecksum()
    setConfirmText('')
  }

  const calculateChecksum = async (): Promise<void> => {
    if (!isoInfo) return
    setChecksumBusy(true)
    setChecksumError(null)
    setChecksumCopied(false)
    try {
      setChecksumResult(await window.pulse.usbChecksum(isoInfo.path, checksumAlgorithm))
    } catch (err) {
      setChecksumResult(null)
      setChecksumError(cleanIpcError(err, t.os.checksumError))
    } finally {
      setChecksumBusy(false)
    }
  }

  const copyChecksum = async (): Promise<void> => {
    if (!checksumResult) return
    try {
      await navigator.clipboard.writeText(checksumResult.digest)
      setChecksumCopied(true)
    } catch {
      setChecksumCopied(false)
    }
  }

  const changeFileSystem = (next: UsbFileSystem): void => {
    setFileSystem(next)
    setClusterSize(0)
    const limit = USB_LABEL_LIMITS[next]
    setVolumeLabel((current) => sanitizeVolumeLabel(current).slice(0, limit) || USB_DEFAULT_LABEL)
    if (next !== 'fat32') setUefiNtfs(true)
  }

  const changePartitionScheme = (next: UsbPartitionScheme): void => {
    setPartitionScheme(next)
    if (next === 'gpt') setTargetSystem('uefi')
  }

  const changeTargetSystem = (next: UsbTargetSystem): void => {
    setTargetSystem(next)
    if (next === 'bios') {
      setPartitionScheme('mbr')
      return
    }
    if (fileSystem !== 'fat32') setUefiNtfs(true)
  }

  const checksumExpectedClean = checksumExpected.trim().toLowerCase().replace(/\s+/g, '')
  const checksumMatches = checksumResult && checksumExpectedClean
    ? checksumResult.digest.toLowerCase() === checksumExpectedClean
    : null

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

  const lookupWindowsDownload = async (): Promise<void> => {
    if (winLookupBusy) return
    setWinLookupBusy(true)
    setWinLookupError(null)
    try {
      const result = await window.pulse.usbWindowsLookup({
        version: winVersion,
        edition: winEdition,
        language: winLanguage,
        arch: winArch
      })
      await window.pulse.addDownload({
        url: result.url,
        fileName: result.fileName,
        dir: settings.downloadDir,
        title: `Windows · ${winEdition} · ${winLanguage} · ${winArch}`
      })
      pushToast('success', t.toast.added)
    } catch (err) {
      setWinLookupError(cleanIpcError(err, t.os.usbWinFailed))
    } finally {
      setWinLookupBusy(false)
    }
  }

  const startJob = async (): Promise<void> => {
    if (!effectiveMode || !selectedDrive || !canCreate) return
    const mode = effectiveMode
    setStarting(true)
    setUsbError(null)
    try {
      const created = await window.pulse.usbCreate({
        isoPath: mode === 'format' ? undefined : isoInfo?.path,
        diskNumber: selectedDrive.number,
        serial: selectedDrive.serial,
        mode,
        checkBadBlocks,
        ...(mode === 'raw'
          ? {}
          : {
              partitionScheme,
              ...(mode === 'format' ? {} : { targetSystem }),
              fileSystem,
              clusterSize: clusterSize || undefined,
              volumeLabel: volumeLabel.trim() || USB_DEFAULT_LABEL,
              quickFormat,
              createExtras,
              ...(mode === 'format' ? {} : { uefiNtfs }),
              ...(mode === 'extract' && persistenceActive ? { persistenceMb } : {}),
              ...(mode === 'wtg' && imageIndex ? { imageIndex } : {})
            })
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
                  {entry.id === 'windows' ? (
                    <div className="rounded-lg border border-brand/25 bg-brand/5 px-2.5 py-2.5">
                      <div className="text-[11px] font-semibold">{t.os.usbWinDownloadTitle}</div>
                      <p className="mt-0.5 text-[9.5px] leading-snug text-faint">
                        {t.os.usbWinDownloadHint}
                      </p>
                      <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                        <select
                          value={winVersion}
                          onChange={(event) => {
                            const next = event.target.value as UsbWindowsLookupInput['version']
                            setWinVersion(next)
                            if (
                              !(
                                WINDOWS_LOOKUP_EDITIONS_BY_VERSION[next] as readonly string[]
                              ).includes(winEdition)
                            ) {
                              setWinEdition('Home/Pro/Edu')
                            }
                          }}
                          disabled={winLookupBusy || jobActive}
                          aria-label={t.os.usbWinVersion}
                          className="field h-8 w-full px-2 text-[10.5px]"
                        >
                          {(Object.keys(WINDOWS_LOOKUP_VERSIONS) as UsbWindowsLookupInput['version'][]).map(
                            (value) => (
                              <option key={value} value={value}>
                                {WINDOWS_LOOKUP_VERSIONS[value]}
                              </option>
                            )
                          )}
                        </select>
                        <select
                          value={winEdition}
                          onChange={(event) => setWinEdition(event.target.value)}
                          disabled={winLookupBusy || jobActive}
                          aria-label={t.os.usbWinEdition}
                          className="field h-8 w-full px-2 text-[10.5px]"
                        >
                          {WINDOWS_LOOKUP_EDITIONS_BY_VERSION[winVersion].map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </select>
                        <select
                          value={winLanguage}
                          onChange={(event) => setWinLanguage(event.target.value)}
                          disabled={winLookupBusy || jobActive}
                          aria-label={t.os.usbWinLanguage}
                          className="field h-8 w-full px-2 text-[10.5px]"
                        >
                          {WINDOWS_LOOKUP_LANGUAGES.map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </select>
                        <select
                          value={winArch}
                          onChange={(event) =>
                            setWinArch(event.target.value as UsbWindowsLookupInput['arch'])
                          }
                          disabled={winLookupBusy || jobActive}
                          aria-label={t.os.usbWinArch}
                          className="field h-8 w-full px-2 text-[10.5px]"
                        >
                          {WINDOWS_LOOKUP_ARCHES.map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void lookupWindowsDownload()}
                          disabled={winLookupBusy || jobActive}
                          className="btn btn-primary h-8 px-2.5 text-[10.5px]"
                        >
                          {winLookupBusy ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <ArrowDownToLine size={13} />
                          )}
                          {winLookupBusy ? t.os.usbWinLookupBusy : t.os.usbWinDownloadButton}
                        </button>
                        <span className="min-w-[180px] flex-1 text-[9.5px] leading-snug text-faint">
                          {t.os.usbWinDownloadNote}
                        </span>
                      </div>
                      {winLookupError ? (
                        <div className="mt-1.5 flex items-start gap-1.5 text-[10px] text-bad">
                          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                          <span>{winLookupError}</span>
                        </div>
                      ) : null}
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
                        onClick={() => clearIso()}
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
                    <>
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
                                {isoInfo.isWindows
                                  ? t.os.isoWindows
                                  : isoInfo.mediaKind === 'raw'
                                    ? t.os.isoRawImage
                                    : isoInfo.bootable
                                      ? t.os.isoLinux
                                      : t.os.isoDataImage}
                              </span>
                              {isoInfo.isUefi ? <span className="chip">{t.os.isoUefi}</span> : null}
                              {isoInfo.isBios ? <span className="chip">{t.os.isoBios}</span> : null}
                              {isoInfo.isHybrid ? <span className="chip">{t.os.isoHybrid}</span> : null}
                              {isoInfo.installImage ? (
                                <span className="chip" dir="ltr">
                                  install.{isoInfo.installImage}
                                </span>
                              ) : null}
                            </div>
                            {!isoInfo.bootable ? (
                              <div className="mt-1.5 flex items-start gap-1 text-[10px] text-warn">
                                <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                                <span>{t.os.isoNotBootable}</span>
                              </div>
                            ) : null}
                            {isoInfo.detection === 'name' ? (
                              <div className="mt-1.5 flex items-center gap-1 text-[10px] text-warn">
                                <AlertTriangle size={11} />
                                {t.os.isoDetectionName}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      <div className="mt-2 rounded-lg border border-line/60 bg-elev/40 p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold text-faint">{t.os.checksumTitle}</span>
                          <select
                            value={checksumAlgorithm}
                            onChange={(event) => {
                              setChecksumAlgorithm(event.target.value as UsbChecksumAlgorithm)
                              resetChecksum()
                            }}
                            disabled={jobActive || checksumBusy}
                            className="field h-7 px-2 text-[10px]"
                            aria-label={t.os.checksumAlgorithm}
                          >
                            <option value="sha256">SHA-256</option>
                            <option value="sha1">SHA-1</option>
                            <option value="sha512">SHA-512</option>
                            <option value="md5">MD5</option>
                          </select>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <input
                            value={checksumExpected}
                            onChange={(event) => {
                              setChecksumExpected(event.target.value)
                              setChecksumCopied(false)
                            }}
                            disabled={jobActive || checksumBusy}
                            placeholder={t.os.checksumExpectedPlaceholder}
                            aria-label={t.os.checksumExpected}
                            className="field h-8 min-w-[180px] flex-1 px-2.5 text-[10px]"
                            dir="ltr"
                            autoComplete="off"
                            spellCheck={false}
                          />
                          <button
                            type="button"
                            onClick={() => void calculateChecksum()}
                            disabled={jobActive || checksumBusy}
                            className="btn btn-ghost h-8 px-2.5 text-[10.5px]"
                          >
                            {checksumBusy ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <Disc3 size={12} />
                            )}
                            {checksumBusy ? t.os.checksumCalculating : t.os.checksumCalculate}
                          </button>
                        </div>
                        {checksumResult ? (
                          <div className="mt-1.5 rounded-md border border-line/60 bg-elev/60 p-2" dir="ltr">
                            <div className="flex items-start gap-1.5">
                              <code className="min-w-0 flex-1 break-all font-mono text-[9.5px] leading-snug text-ink">
                                {checksumResult.digest}
                              </code>
                              <button
                                type="button"
                                onClick={() => void copyChecksum()}
                                className="btn btn-ghost h-6 shrink-0 px-2 text-[9.5px]"
                              >
                                {checksumCopied ? t.os.checksumCopied : t.os.checksumCopy}
                              </button>
                            </div>
                            <div className="mt-1 text-[9.5px] text-faint">
                              {checksumResult.algorithm.toUpperCase()} · {formatBytes(checksumResult.size)} ·{' '}
                              {(checksumResult.elapsedMs / 1000).toFixed(1)}s
                            </div>
                          </div>
                        ) : null}
                        {checksumError ? (
                          <div className="mt-1.5 flex items-start gap-1.5 text-[10px] text-bad">
                            <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                            <span>{checksumError}</span>
                          </div>
                        ) : null}
                        {checksumMatches !== null ? (
                          <div
                            className={cn(
                              'mt-1.5 flex items-center gap-1 text-[10px] font-medium',
                              checksumMatches ? 'text-ok' : 'text-bad'
                            )}
                          >
                            {checksumMatches ? <Check size={12} /> : <AlertTriangle size={12} />}
                            {checksumMatches ? t.os.checksumMatch : t.os.checksumMismatch}
                          </div>
                        ) : null}
                        <div className="mt-1.5 text-[9.5px] leading-relaxed text-faint">
                          {t.os.checksumHint}
                        </div>
                      </div>
                    </>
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
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[11.5px] font-bold">{t.os.usbPickDrive}</h3>
                    <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-faint">
                      <input
                        type="checkbox"
                        checked={showHdd}
                        onChange={(event) => setShowHdd(event.target.checked)}
                        disabled={jobActive || drivesLoading}
                        className="accent-brand"
                      />
                      {t.os.usbShowHdd}
                    </label>
                  </div>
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
                      const driveIsHdd = /^(HDD|SSD)$/i.test((drive.mediaType || '').trim())
                      const driveTooSmallForLayout = !driveFitsLayout(drive)
                      return (
                        <button
                          key={drive.number}
                          type="button"
                          disabled={jobActive || drivesLoading || (driveTooSmallForLayout && !selected)}
                          title={
                            driveTooSmallForLayout && !selected
                              ? t.os.usbRequired.replace('{size}', formatBytes(requiredBytes))
                              : undefined
                          }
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
                              {drive.mediaType && drive.mediaType !== 'Unspecified' ? (
                                <span className="chip" dir="ltr">
                                  {drive.mediaType}
                                </span>
                              ) : null}
                              {driveTooSmallForLayout ? (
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
                            {selected && driveIsHdd ? (
                              <div className="mt-1.5 flex items-start gap-1 text-[10px] font-medium text-bad">
                                <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                                {t.os.usbHddWarning}
                              </div>
                            ) : null}
                            {selected && !driveTooSmallForLayout ? (
                              <div className="mt-1.5 flex items-center gap-1 text-[10px] font-medium text-warn">
                                <ShieldAlert size={12} />
                                {t.os.eraseWarning}
                              </div>
                            ) : null}
                            {driveTooSmallForLayout ? (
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
                  {usb && usb.hiddenHdd && usb.hiddenHdd > 0 ? (
                    <div className="mt-2 rounded-lg border border-line/60 bg-elev/30 px-2.5 py-2 text-[10px] leading-relaxed text-faint">
                      {t.os.usbHddHidden.replace('{count}', String(usb.hiddenHdd))}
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
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[11.5px] font-bold">{t.os.usbOptions}</h3>
                    <p className="mt-0.5 text-[10px] text-faint">{t.os.usbMode}</p>
                  </div>
                  {requestedMode === 'auto' && effectiveMode ? (
                    <span className="chip border-brand/35! bg-brand/10! text-brand!">
                      {t.os.usbModeAutoResult.replace('{mode}', modeLabel(effectiveMode))}
                    </span>
                  ) : null}
                </div>

                <div className="mt-2.5 grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
                  {(
                    [
                      {
                        id: 'auto' as UsbRequestedMode,
                        label: t.os.usbModeAuto,
                        hint: t.os.usbModeAutoHint,
                        disabled: false
                      },
                      {
                        id: 'raw' as UsbRequestedMode,
                        label: t.os.usbModeRaw,
                        hint: t.os.usbModeRawHint,
                        disabled: false
                      },
                      {
                        id: 'windows' as UsbRequestedMode,
                        label: t.os.usbModeWindows,
                        hint: canUseWindowsMode ? t.os.usbModeWindowsHint : t.os.usbModeUnavailable,
                        disabled: !canUseWindowsMode
                      },
                      {
                        id: 'extract' as UsbRequestedMode,
                        label: t.os.usbModeExtract,
                        hint: canUseExtractMode ? t.os.usbModeExtractHint : t.os.usbModeUnavailable,
                        disabled: !canUseExtractMode
                      },
                      {
                        id: 'wtg' as UsbRequestedMode,
                        label: t.os.usbModeWtg,
                        hint: canUseWtgMode ? t.os.usbModeWtgHint : t.os.usbModeUnavailable,
                        disabled: !canUseWtgMode
                      },
                      {
                        id: 'format' as UsbRequestedMode,
                        label: t.os.usbModeFormat,
                        hint: t.os.usbModeFormatHint,
                        disabled: false
                      }
                    ] as const
                  ).map((option) => {
                    const selected = requestedMode === option.id
                    const disabled = option.disabled || jobActive || starting
                    return (
                      <button
                        key={option.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => setRequestedMode(option.id)}
                        className={cn(
                          'rounded-lg border p-2.5 text-start transition disabled:cursor-not-allowed disabled:opacity-45',
                          selected
                            ? 'border-brand/50 bg-brand/8'
                            : 'border-line/60 bg-elev/40 hover:border-line2 hover:bg-elev2/60'
                        )}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-semibold">{option.label}</span>
                          {selected ? <Check size={12} className="ms-auto shrink-0 text-brand" /> : null}
                        </div>
                        <div className="mt-0.5 text-[9.5px] leading-snug text-faint">{option.hint}</div>
                      </button>
                    )
                  })}
                </div>

                {effectiveMode === null ? (
                  <div className="mt-2.5 rounded-lg border border-line/60 bg-elev/40 px-3 py-2.5 text-[10.5px] leading-relaxed text-muted">
                    {isoInfo ? t.os.usbModeUnavailable : t.os.usbOptionsNeedIso}
                  </div>
                ) : null}

                {effectiveMode === 'raw' ? (
                  <div className="mt-2.5 rounded-lg border border-line/60 bg-elev/40 px-3 py-2.5 text-[10.5px] leading-relaxed text-muted">
                    {t.os.usbRawOptionsNote}
                  </div>
                ) : null}

                {effectiveMode !== null && effectiveMode !== 'raw' ? (
                  <div
                    className={cn(
                      'mt-2.5 grid gap-2.5 md:grid-cols-2',
                      effectiveMode === 'format' ? 'xl:grid-cols-4' : 'xl:grid-cols-5'
                    )}
                  >
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-faint">{t.os.usbPartitionScheme}</span>
                      <select
                        value={partitionScheme}
                        onChange={(event) => changePartitionScheme(event.target.value as UsbPartitionScheme)}
                        disabled={jobActive || starting}
                        className="field h-8 w-full px-2 text-[11px]"
                      >
                        <option value="mbr">{t.os.usbSchemeMbr}</option>
                        <option value="gpt">{t.os.usbSchemeGpt}</option>
                      </select>
                    </label>
                    {effectiveMode !== 'format' ? (
                      <label className="block">
                        <span className="mb-1 block text-[10px] text-faint">{t.os.usbTargetSystem}</span>
                        <select
                          value={targetSystem}
                          onChange={(event) => changeTargetSystem(event.target.value as UsbTargetSystem)}
                          disabled={jobActive || starting}
                          className="field h-8 w-full px-2 text-[11px]"
                        >
                          <option value="bios">{t.os.usbTargetBios}</option>
                          <option value="uefi">{t.os.usbTargetUefi}</option>
                        </select>
                      </label>
                    ) : null}
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-faint">{t.os.usbFileSystem}</span>
                      <select
                        value={fileSystem}
                        onChange={(event) => changeFileSystem(event.target.value as UsbFileSystem)}
                        disabled={jobActive || starting}
                        className="field h-8 w-full px-2 text-[11px]"
                      >
                        <option value="fat32">FAT32</option>
                        <option value="ntfs">NTFS</option>
                        <option value="exfat">exFAT</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-faint">{t.os.usbClusterSize}</span>
                      <select
                        value={clusterSize}
                        onChange={(event) => setClusterSize(Number(event.target.value) || 0)}
                        disabled={jobActive || starting}
                        className="field h-8 w-full px-2 text-[11px]"
                      >
                        <option value={0}>{t.os.usbClusterDefault}</option>
                        {USB_CLUSTER_SIZES[fileSystem].map((size) => (
                          <option key={size} value={size}>
                            {formatBytes(size, 0)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-faint">{t.os.usbVolumeLabel}</span>
                      <input
                        value={volumeLabel}
                        onChange={(event) => {
                          setLabelTouched(true)
                          setVolumeLabel(event.target.value)
                        }}
                        onBlur={() =>
                          setVolumeLabel(
                            (current) =>
                              sanitizeVolumeLabel(current).slice(0, USB_LABEL_LIMITS[fileSystem]) ||
                              USB_DEFAULT_LABEL
                          )
                        }
                        disabled={jobActive || starting}
                        maxLength={USB_LABEL_LIMITS[fileSystem]}
                        placeholder={USB_DEFAULT_LABEL}
                        className="field h-8 w-full px-2.5 text-[11px]"
                        dir="ltr"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                  </div>
                ) : null}

                {effectiveMode === 'wtg' && isoInfo ? (
                  <div className="mt-2.5 rounded-lg border border-line/60 bg-elev/40 p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold text-faint">{t.os.usbWtgImage}</span>
                      <button
                        type="button"
                        onClick={() => setWindowsImagesReload((value) => value + 1)}
                        disabled={windowsImagesLoading || jobActive || starting}
                        className="btn btn-ghost h-7 px-2 text-[10px]"
                      >
                        <RefreshCw size={11} className={windowsImagesLoading ? 'animate-spin' : ''} />
                        {t.os.usbWtgImageReload}
                      </button>
                    </div>
                    {windowsImagesLoading ? (
                      <div className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-muted">
                        <Loader2 size={12} className="animate-spin" />
                        {t.os.usbWtgImagesLoading}
                      </div>
                    ) : windowsImages.length ? (
                      <select
                        value={imageIndex ?? ''}
                        onChange={(event) => setImageIndex(Number(event.target.value) || null)}
                        disabled={jobActive || starting}
                        aria-label={t.os.usbWtgImage}
                        className="field mt-1.5 h-8 w-full px-2 text-[11px]"
                      >
                        {windowsImages.map((image) => (
                          <option key={image.index} value={image.index}>
                            {`${image.index}. ${image.name}${image.size ? ` · ${formatBytes(image.size)}` : ''}`}
                          </option>
                        ))}
                      </select>
                    ) : windowsImagesError ? (
                      <div className="mt-1.5 flex items-start gap-1.5 text-[10px] text-bad">
                        <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                        <span>{windowsImagesError}</span>
                      </div>
                    ) : (
                      <div className="mt-1.5 text-[10px] text-faint">{t.os.usbWtgImageEmpty}</div>
                    )}
                  </div>
                ) : null}

                {effectiveMode === 'extract' && isoInfo?.persistence ? (
                  <div className="mt-2.5 rounded-lg border border-line/60 bg-elev/40 p-2.5">
                    <div className="flex flex-wrap items-end gap-2.5">
                      <label className="block min-w-[170px] flex-1">
                        <span className="mb-1 block text-[10px] text-faint">{t.os.usbPersistence}</span>
                        <input
                          type="number"
                          min={0}
                          max={USB_PERSISTENCE_MAX_MB}
                          step={64}
                          value={persistenceMb === 0 ? '' : persistenceMb}
                          onChange={(event) => {
                            const value = Math.floor(Number(event.target.value) || 0)
                            setPersistenceMb(Math.max(0, value))
                          }}
                          disabled={jobActive || starting}
                          placeholder="0"
                          aria-label={t.os.usbPersistence}
                          className="field h-8 w-full px-2.5 text-[11px]"
                          dir="ltr"
                          autoComplete="off"
                        />
                      </label>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {[0, 1024, 4096, 8192].map((value) => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => setPersistenceMb(value)}
                            disabled={jobActive || starting}
                            className={cn(
                              'btn h-8 px-2 text-[10px]',
                              persistenceMb === value ? 'btn-primary' : 'btn-ghost'
                            )}
                          >
                            {value === 0
                              ? t.os.usbPersistenceOff
                              : `${value >= 1024 ? `${value / 1024} GB` : `${value} MB`}`}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="mt-1.5 text-[9.5px] leading-snug text-faint">
                      {t.os.usbPersistenceHint.replace(
                        '{label}',
                        isoInfo.persistence === 'casper' ? 'casper-rw' : 'persistence'
                      )}
                    </div>
                    {persistenceInvalid ? (
                      <div className="mt-1.5 flex items-start gap-1.5 text-[10px] font-medium text-bad">
                        <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                        <span>
                          {t.os.usbPersistenceRange
                            .replace('{min}', String(USB_PERSISTENCE_MIN_MB))
                            .replace('{max}', String(USB_PERSISTENCE_MAX_MB))}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {showUefiNtfsOption ? (
                  <>
                    <label className="mt-2.5 flex items-start gap-2 rounded-lg border border-line/60 bg-elev/40 px-2.5 py-2 text-[10.5px] text-muted">
                      <input
                        type="checkbox"
                        checked={uefiNtfs}
                        onChange={(event) => setUefiNtfs(event.target.checked)}
                        disabled={jobActive || starting}
                        className="mt-0.5 accent-brand"
                      />
                      <span>
                        <span className="font-semibold text-ink">{t.os.usbUefiNtfs}</span>
                        <span className="mt-0.5 block text-[9.5px] leading-snug text-faint">
                          {t.os.usbUefiNtfsHint}
                        </span>
                      </span>
                    </label>
                    {uefiNtfsRequired && !uefiNtfs ? (
                      <div className="mt-2 flex items-start gap-1.5 text-[10px] font-medium leading-relaxed text-bad">
                        <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                        <span>{t.os.usbUefiNtfsRequired}</span>
                      </div>
                    ) : null}
                  </>
                ) : null}

                {effectiveMode !== null ? (
                  <div
                    className={cn(
                      'mt-2.5 grid gap-2.5',
                      effectiveMode === 'raw' ? 'md:grid-cols-1' : 'md:grid-cols-3'
                    )}
                  >
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-faint">{t.os.usbCheckBadBlocks}</span>
                      <select
                        value={checkBadBlocks}
                        onChange={(event) => setCheckBadBlocks(Number(event.target.value) as 0 | 1 | 2)}
                        disabled={jobActive || starting}
                        className="field h-8 w-full px-2 text-[11px]"
                      >
                        <option value={0}>{t.os.usbBadBlocksOff}</option>
                        <option value={1}>{t.os.usbBadBlocks1}</option>
                        <option value={2}>{t.os.usbBadBlocks2}</option>
                      </select>
                    </label>
                    {effectiveMode !== 'raw' ? (
                      <>
                        <label className="flex items-start gap-2 rounded-lg border border-line/60 bg-elev/40 px-2.5 py-2 text-[10.5px] text-muted">
                          <input
                            type="checkbox"
                            checked={quickFormat}
                            onChange={(event) => setQuickFormat(event.target.checked)}
                            disabled={jobActive || starting}
                            className="mt-0.5 accent-brand"
                          />
                          <span>
                            <span className="font-semibold text-ink">{t.os.usbQuickFormat}</span>
                            <span className="mt-0.5 block text-[9.5px] leading-snug text-faint">
                              {t.os.usbQuickFormatHint}
                            </span>
                          </span>
                        </label>
                        <label className="flex items-start gap-2 rounded-lg border border-line/60 bg-elev/40 px-2.5 py-2 text-[10.5px] text-muted">
                          <input
                            type="checkbox"
                            checked={createExtras}
                            onChange={(event) => setCreateExtras(event.target.checked)}
                            disabled={jobActive || starting}
                            className="mt-0.5 accent-brand"
                          />
                          <span>
                            <span className="font-semibold text-ink">{t.os.usbCreateExtras}</span>
                            <span className="mt-0.5 block text-[9.5px] leading-snug text-faint">
                              {t.os.usbCreateExtrasHint}
                            </span>
                          </span>
                        </label>
                      </>
                    ) : null}
                  </div>
                ) : null}

                {effectiveMode !== null && checkBadBlocks > 0 ? (
                  <div className="mt-2 flex items-start gap-1.5 text-[10px] leading-relaxed text-faint">
                    <ShieldAlert size={12} className="mt-0.5 shrink-0 text-warn" />
                    <span>{t.os.usbCheckingNote}</span>
                  </div>
                ) : null}
                {fat32LimitHit ? (
                  <div className="mt-2 flex items-start gap-1.5 text-[10px] font-medium leading-relaxed text-bad">
                    <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                    <span>{t.os.usbFat32Limit}</span>
                  </div>
                ) : null}
                {effectiveMode === 'windows' ? (
                  <div className="mt-2 rounded-lg border border-line/60 bg-elev/40 px-3 py-2.5 text-[10px] leading-relaxed text-muted">
                    {t.os.usbWindowsModeNote}
                  </div>
                ) : null}
                {effectiveMode === 'extract' ? (
                  <div className="mt-2 rounded-lg border border-warn/30 bg-warn/8 px-3 py-2.5 text-[10px] leading-relaxed text-warn">
                    {t.os.usbExtractNote}
                  </div>
                ) : null}
                {effectiveMode === 'wtg' ? (
                  <div className="mt-2 rounded-lg border border-line/60 bg-elev/40 px-3 py-2.5 text-[10px] leading-relaxed text-muted">
                    {t.os.usbWtgNote}
                  </div>
                ) : null}
                {effectiveMode === 'format' ? (
                  <div className="mt-2 rounded-lg border border-line/60 bg-elev/40 px-3 py-2.5 text-[10px] leading-relaxed text-muted">
                    {t.os.usbFormatNote}
                  </div>
                ) : null}
              </div>

              <div className="rounded-xl border border-line/60 bg-elev/35 p-3.5">
                <h3 className="text-[11.5px] font-bold">{t.os.usbConfirm}</h3>
                {(isoInfo || effectiveMode === 'format') && selectedDrive ? (
                  <div className="mt-2.5 flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted">
                      {effectiveMode === 'format' || !isoInfo ? (
                        <span className="chip border-brand/35! bg-brand/10! text-brand!">
                          {t.os.usbModeFormat}
                        </span>
                      ) : (
                        <span className="chip border-brand/35! bg-brand/10! text-brand!" dir="ltr">
                          {isoInfo.name}
                        </span>
                      )}
                      <ArrowRight size={13} className="shrink-0 text-faint rtl:rotate-180" />
                      <span className="chip" dir="ltr">
                        #{selectedDrive.number} · {selectedDrive.model || 'USB'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="chip border-brand/35! bg-brand/10! text-brand!">
                        {effectiveMode ? modeLabel(effectiveMode) : ''}
                      </span>
                      {effectiveMode && effectiveMode !== 'raw' ? (
                        <>
                          <span className="chip" dir="ltr">
                            {partitionScheme.toUpperCase()}
                          </span>
                          {effectiveMode !== 'format' ? (
                            <span className="chip" dir="ltr">
                              {targetSystem.toUpperCase()}
                            </span>
                          ) : null}
                          <span className="chip" dir="ltr">
                            {fileSystem === 'exfat' ? 'exFAT' : fileSystem.toUpperCase()}
                          </span>
                          <span className="chip" dir="ltr">
                            {volumeLabel.trim() || USB_DEFAULT_LABEL}
                          </span>
                          {uefiNtfsActive ? (
                            <span className="chip" dir="ltr">
                              UEFI:NTFS
                            </span>
                          ) : null}
                          {persistenceActive ? (
                            <span className="chip" dir="ltr">
                              {`persistence ${persistenceMb} MB`}
                            </span>
                          ) : null}
                          {effectiveMode === 'wtg' && selectedWindowsImage ? (
                            <span className="chip" dir="ltr">
                              {selectedWindowsImage.name}
                            </span>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-faint">
                      <span>{modeNote}</span>
                      {requiredBytes > 0 ? (
                        <span dir="ltr">
                          {t.os.usbRequired.replace('{size}', formatBytes(requiredBytes))}
                        </span>
                      ) : null}
                      {driveTooSmall ? <span className="font-medium text-bad">{t.os.usbTooSmall}</span> : null}
                    </div>
                    {fat32LimitHit ? (
                      <div className="text-[10px] font-medium text-bad">{t.os.usbFat32Limit}</div>
                    ) : null}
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
                        {starting
                          ? t.os.usbCreating
                          : effectiveMode === 'format'
                            ? t.os.usbFormatButton
                            : t.os.usbCreate}
                      </button>
                    </div>
                    <div className="flex items-start gap-1.5 text-[10px] text-faint">
                      <ShieldAlert size={12} className="mt-0.5 shrink-0 text-warn" />
                      <span>{t.os.usbAdmin}</span>
                    </div>
                  </div>
                ) : (
                  <p className="mt-1.5 text-[10.5px] leading-relaxed text-faint">
                    {!selectedDrive && (isoInfo || effectiveMode === 'format')
                      ? t.os.usbPickDriveFirst
                      : t.os.usbOptionsNeedIso}
                  </p>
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
                            ? job.mode === 'format'
                              ? t.os.usbFormatDone
                              : t.os.usbDone
                            : job.phase === 'error'
                              ? t.os.usbFailed
                              : t.os.usbPhase[job.phase]}
                        </span>
                        <span className="chip" dir="ltr">
                          {modeLabel(job.mode)}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 truncate text-[10px] text-faint"
                        dir="ltr"
                        title={job.isoName || job.volumeLabel || ''}
                      >
                        {job.mode === 'format'
                          ? `#${job.diskNumber} ${job.driveLabel}`
                          : `${job.isoName} → #${job.diskNumber} ${job.driveLabel}`}
                      </div>
                      {job.mode !== 'raw' && job.fileSystem ? (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {job.partitionScheme ? (
                            <span className="chip" dir="ltr">
                              {job.partitionScheme.toUpperCase()}
                            </span>
                          ) : null}
                          {job.mode !== 'format' && job.targetSystem ? (
                            <span className="chip" dir="ltr">
                              {job.targetSystem.toUpperCase()}
                            </span>
                          ) : null}
                          <span className="chip" dir="ltr">
                            {job.fileSystem === 'exfat' ? 'exFAT' : job.fileSystem.toUpperCase()}
                          </span>
                          {job.volumeLabel ? (
                            <span className="chip" dir="ltr">
                              {job.volumeLabel}
                            </span>
                          ) : null}
                          {job.uefiNtfs ? (
                            <span className="chip" dir="ltr">
                              UEFI:NTFS
                            </span>
                          ) : null}
                          {job.persistenceMb ? (
                            <span className="chip" dir="ltr">
                              {`persistence ${job.persistenceMb} MB`}
                            </span>
                          ) : null}
                          {job.imageIndex && job.mode === 'wtg' ? (
                            <span className="chip" dir="ltr">
                              {`index ${job.imageIndex}`}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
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

                  {job.phase !== 'done' && job.phase !== 'error' && job.phase !== 'canceled' ? (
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
                    <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
                      {job.mode === 'format' ? t.os.usbFormatDoneHint : t.os.usbDoneHint}
                    </p>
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
