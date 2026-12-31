import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Activity,
  AlertTriangle,
  AppWindow,
  ArrowDown,
  ArrowUp,
  ChartColumn,
  Clock,
  FileArchive,
  FileText,
  Film,
  Globe,
  GraduationCap,
  History,
  Image as ImageIcon,
  Loader2,
  Magnet,
  Moon,
  Music,
  Network,
  Podcast,
  Server,
  Trash2,
  Video as Youtube
} from 'lucide-react'
import type {
  TaskKind,
  UsageAmount,
  UsageHour,
  UsageLaneAmount,
  UsageSnapshot,
  UsageTaskRecord
} from '@shared/types'
import type { Lang } from '../i18n'
import { useApp } from '../state'
import {
  allocatePercents,
  cleanIpcError,
  cn,
  formatBytes,
  formatUnifiedVolumes,
  localeOf
} from '../lib/format'
import { buildLaneToneMap, isLightTheme } from '../lib/laneColors'
import {
  aggregateTaskBreakdowns,
  buildTopTaskMetrics,
  calendarDaySpan,
  customRangeMinDate,
  resolveUsageRetentionDays
} from '../lib/usageMath'
import { Modal } from './Modal'

type RangeId = 'today' | '7d' | '30d' | '12m' | 'custom'

const RANGES: RangeId[] = ['today', '7d', '30d', '12m', 'custom']

function toDateInput(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function parseDateInput(value: string, endOfDay = false): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  return endOfDay
    ? new Date(y, mo, d, 23, 59, 59, 999).getTime()
    : new Date(y, mo, d, 0, 0, 0, 0).getTime()
}

interface UsageInterval {
  key: string
  label: string
  fullLabel: string
  showLabel: boolean
  down: number
  up: number
  total: number
  buckets: UsageHour[]
}

interface BreakdownEntry {
  key: string
  down: number
  up: number
  total: number
}

interface BreakdownView {
  key: string
  label: string
  icon?: ReactNode
  down: number
  up: number
  total: number
  ltr?: boolean
  detail?: string
}

interface BarDatum {
  key: string
  label: string
  showLabel: boolean
  down: number
  up: number
  title: string
}

function startOfDay(ts: number): number {
  const date = new Date(ts)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function localDayKey(ts: number): string {
  const date = new Date(ts)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function localMonthKey(ts: number): string {
  const date = new Date(ts)
  return `${date.getFullYear()}-${date.getMonth()}`
}

function hourDate(hour: number, base = Date.now()): number {
  const now = new Date(base)
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0).getTime()
}

function hourOfDay(ts: number): number {
  return new Date(ts).getHours()
}

function formatHourMinute(ts: number, lang: Lang): string {
  try {
    return new Intl.DateTimeFormat(localeOf(lang), {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(new Date(ts))
  } catch {
    return new Date(ts).toTimeString().slice(0, 5)
  }
}

function formatHourAxis(hour: number, lang: Lang): string {
  try {
    return new Intl.NumberFormat(localeOf(lang), {
      minimumIntegerDigits: 2,
      useGrouping: false
    }).format(hour)
  } catch {
    return String(hour).padStart(2, '0')
  }
}

function formatDayLabel(ts: number, lang: Lang, style: 'short' | 'numeric' | 'full'): string {
  const options: Intl.DateTimeFormatOptions =
    style === 'full'
      ? { weekday: 'short', month: 'short', day: 'numeric' }
      : style === 'numeric'
        ? { day: 'numeric' }
        : { month: 'short', day: 'numeric' }
  try {
    return new Intl.DateTimeFormat(localeOf(lang), options).format(new Date(ts))
  } catch {
    return new Date(ts).toLocaleDateString()
  }
}

function formatMonthLabel(ts: number, lang: Lang, style: 'short' | 'full'): string {
  const options: Intl.DateTimeFormatOptions =
    style === 'full' ? { month: 'long', year: 'numeric' } : { month: 'short' }
  try {
    return new Intl.DateTimeFormat(localeOf(lang), options).format(new Date(ts))
  } catch {
    return new Date(ts).toLocaleDateString()
  }
}

function sharePercent(part: number, total: number): number {
  if (!(total > 0) || !(part > 0)) return 0
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)))
}

function formatPercentNumber(part: number, total: number, lang: Lang): string {
  const value = sharePercent(part, total)
  try {
    return new Intl.NumberFormat(localeOf(lang), { maximumFractionDigits: 0 }).format(value)
  } catch {
    return String(value)
  }
}

function formatPercentText(part: number, total: number, lang: Lang): string {
  const ratio = total > 0 ? Math.max(0, Math.min(1, part / total)) : 0
  try {
    return new Intl.NumberFormat(localeOf(lang), {
      style: 'percent',
      maximumFractionDigits: 0
    }).format(ratio)
  } catch {
    return `${Math.round(ratio * 100)}%`
  }
}

function sumBuckets(buckets: UsageHour[]): { down: number; up: number } {
  let down = 0
  let up = 0
  for (const bucket of buckets) {
    down += bucket.down
    up += bucket.up
  }
  return { down, up }
}

function mergeAmounts(source: Record<string, UsageAmount>, target: Record<string, UsageAmount>): void {
  for (const [key, amount] of Object.entries(source)) {
    let current = target[key]
    if (!current) {
      current = { down: 0, up: 0 }
      target[key] = current
    }
    current.down += amount.down
    current.up += amount.up
  }
}

function sortedEntries(map: Record<string, UsageAmount>): BreakdownEntry[] {
  return Object.entries(map)
    .map(([key, amount]) => ({
      key,
      down: amount.down,
      up: amount.up,
      total: amount.down + amount.up
    }))
    .filter((entry) => entry.total > 0)
    .sort((a, b) => b.total - a.total)
}

function buildIntervals(
  hours: UsageHour[],
  range: RangeId,
  lang: Lang,
  now: number,
  customFrom: string,
  customTo: string,
  retentionDays?: number
): UsageInterval[] {
  const nowDate = new Date(now)
  const intervals: UsageInterval[] = []

  if (range === 'today') {
    const byHour: UsageHour[][] = Array.from({ length: 24 }, () => [])
    const todayKey = localDayKey(now)
    for (const hour of hours) {
      if (localDayKey(hour.t) !== todayKey) continue
      const slot = hourOfDay(hour.t)
      if (slot >= 0 && slot < 24) byHour[slot].push(hour)
    }
    for (let h = 0; h < 24; h++) {
      const start = hourDate(h, now)
      const end = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), h + 1, 0, 0, 0).getTime()
      const buckets = byHour[h]
      const { down, up } = sumBuckets(buckets)
      intervals.push({
        key: `h-${h}`,
        label: formatHourAxis(h, lang),
        fullLabel: `${formatDayLabel(start, lang, 'full')} · ${formatHourMinute(start, lang)} - ${formatHourMinute(end, lang)}`,
        showLabel: h % 3 === 0,
        down,
        up,
        total: down + up,
        buckets
      })
    }
    return intervals
  }

  if (range === '12m') {
    const byMonth = new Map<string, UsageHour[]>()
    const startTs = new Date(nowDate.getFullYear(), nowDate.getMonth() - 11, 1).getTime()
    for (const hour of hours) {
      if (hour.t < startTs) continue
      const key = localMonthKey(hour.t)
      const list = byMonth.get(key)
      if (list) list.push(hour)
      else byMonth.set(key, [hour])
    }
    for (let i = 11; i >= 0; i--) {
      const date = new Date(nowDate.getFullYear(), nowDate.getMonth() - i, 1)
      const key = localMonthKey(date.getTime())
      const buckets = byMonth.get(key) ?? []
      const { down, up } = sumBuckets(buckets)
      intervals.push({
        key,
        label: formatMonthLabel(date.getTime(), lang, 'short'),
        fullLabel: formatMonthLabel(date.getTime(), lang, 'full'),
        showLabel: true,
        down,
        up,
        total: down + up,
        buckets
      })
    }
    return intervals
  }

  let rangeStartTs: number
  let rangeEndTs: number
  if (range === 'custom') {
    const parsedFrom = parseDateInput(customFrom, false)
    const parsedTo = parseDateInput(customTo, true)
    const fallbackStart = startOfDay(new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 29).getTime())
    const fallbackEnd = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 23, 59, 59, 999).getTime()
    rangeStartTs = parsedFrom ?? fallbackStart
    rangeEndTs = parsedTo ?? fallbackEnd
    if (rangeEndTs < rangeStartTs) {
      const tmp = rangeStartTs
      rangeStartTs = startOfDay(rangeEndTs)
      rangeEndTs = new Date(tmp).setHours(23, 59, 59, 999)
    }
  } else {
    const days = range === '7d' ? 7 : 30
    rangeStartTs = startOfDay(new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - (days - 1)).getTime())
    rangeEndTs = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 23, 59, 59, 999).getTime()
  }

  const dayCount = Math.max(
    1,
    Math.min(resolveUsageRetentionDays(retentionDays), calendarDaySpan(rangeStartTs, rangeEndTs))
  )
  if (dayCount > 92) {
    const byMonth = new Map<string, UsageHour[]>()
    for (const hour of hours) {
      if (hour.t < rangeStartTs || hour.t > rangeEndTs) continue
      const key = localMonthKey(hour.t)
      const list = byMonth.get(key)
      if (list) list.push(hour)
      else byMonth.set(key, [hour])
    }
    const startD = new Date(startOfDay(rangeStartTs))
    const endD = new Date(startOfDay(rangeEndTs))
    const cursor = new Date(startD.getFullYear(), startD.getMonth(), 1)
    const endMonth = new Date(endD.getFullYear(), endD.getMonth(), 1)
    while (cursor.getTime() <= endMonth.getTime()) {
      const key = localMonthKey(cursor.getTime())
      const buckets = byMonth.get(key) ?? []
      const { down, up } = sumBuckets(buckets)
      intervals.push({
        key,
        label: formatMonthLabel(cursor.getTime(), lang, 'short'),
        fullLabel: formatMonthLabel(cursor.getTime(), lang, 'full'),
        showLabel: true,
        down,
        up,
        total: down + up,
        buckets
      })
      cursor.setMonth(cursor.getMonth() + 1)
    }
    return intervals
  }
  const byDay = new Map<string, UsageHour[]>()
  for (const hour of hours) {
    if (hour.t < rangeStartTs || hour.t > rangeEndTs) continue
    const key = localDayKey(hour.t)
    const list = byDay.get(key)
    if (list) list.push(hour)
    else byDay.set(key, [hour])
  }
  const labelStride = dayCount <= 10 ? 1 : dayCount <= 31 ? 5 : 15
  const startDate = new Date(startOfDay(rangeStartTs))
  for (let i = 0; i < dayCount; i++) {
    const date = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i)
    const key = localDayKey(date.getTime())
    const buckets = byDay.get(key) ?? []
    const { down, up } = sumBuckets(buckets)
    intervals.push({
      key,
      label: formatDayLabel(date.getTime(), lang, dayCount <= 14 ? 'short' : 'numeric'),
      fullLabel: formatDayLabel(date.getTime(), lang, 'full'),
      showLabel: i % labelStride === 0 || i === dayCount - 1,
      down,
      up,
      total: down + up,
      buckets
    })
  }
  return intervals
}

function isHourInWindow(hour: number, start: number, end: number): boolean {
  if (start === end) return true
  if (start < end) return hour >= start && hour < end
  return hour >= start || hour < end
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => h)

export function UsagePage(): React.JSX.Element {
  const { t, lang, pushToast, settings } = useApp()
  const [range, setRange] = useState<RangeId>('today')
  const [customFrom, setCustomFrom] = useState(() => {
    const now = new Date()
    return toDateInput(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13).getTime())
  })
  const [customTo, setCustomTo] = useState(() => toDateInput(Date.now()))
  const [hourFilterOn, setHourFilterOn] = useState(false)
  const [hourStart, setHourStart] = useState(2)
  const [hourEnd, setHourEnd] = useState(7)
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [light, setLight] = useState<boolean>(() => isLightTheme())
  const nowAnchor = snapshot?.generatedAt ?? Date.now()
  const minDateStr = customRangeMinDate(nowAnchor, snapshot?.retentionDays)
  const maxDateStr = toDateInput(nowAnchor)

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const sync = (): void => setLight(isLightTheme())
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    const fetchUsage = async (): Promise<void> => {
      try {
        const next = await window.pulse.usage()
        if (cancelled) return
        setSnapshot(next)
        setLoadError(null)
      } catch (err) {
        if (cancelled) return
        setLoadError(cleanIpcError(err, 'Could not load usage history.'))
      }
    }
    void fetchUsage()
    const timer = window.setInterval(() => void fetchUsage(), 4000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [reload])

  useEffect(() => {
    setSelectedKey(null)
  }, [range, hourFilterOn, hourStart, hourEnd, customFrom, customTo])

  const filteredHours = useMemo(() => {
    const raw = snapshot?.hours ?? []
    if (!hourFilterOn) return raw
    return raw.filter((bucket) => isHourInWindow(hourOfDay(bucket.t), hourStart, hourEnd))
  }, [snapshot, hourFilterOn, hourStart, hourEnd])

  const intervals = useMemo(
    () =>
      buildIntervals(
        filteredHours,
        range,
        lang,
        snapshot?.generatedAt ?? Date.now(),
        customFrom,
        customTo,
        snapshot?.retentionDays
      ),
    [filteredHours, snapshot?.generatedAt, snapshot?.retentionDays, range, lang, customFrom, customTo]
  )

  const allBuckets = useMemo(() => intervals.flatMap((interval) => interval.buckets), [intervals])

  const summary = useMemo(() => {
    const kinds: Record<string, UsageAmount> = {}
    const categories: Record<string, UsageAmount> = {}
    const hosts: Record<string, UsageAmount> = {}
    const tasks: Record<string, UsageAmount> = {}
    const lanes: Record<string, UsageLaneAmount> = {}
    const hourProfile: UsageAmount[] = Array.from({ length: 24 }, () => ({ down: 0, up: 0 }))
    let down = 0
    let up = 0
    let offPeak = 0
    for (const bucket of allBuckets) {
      down += bucket.down
      up += bucket.up
      offPeak += bucket.offPeak ?? 0
      mergeAmounts(bucket.kinds, kinds)
      mergeAmounts(bucket.categories, categories)
      mergeAmounts(bucket.hosts, hosts)
      mergeAmounts(bucket.tasks, tasks)
      if (bucket.lanes) {
        for (const [laneId, amount] of Object.entries(bucket.lanes)) {
          let cur = lanes[laneId]
          if (!cur) {
            cur = { down: 0, offPeak: 0 }
            lanes[laneId] = cur
          }
          cur.down += amount.down
          cur.offPeak = (cur.offPeak ?? 0) + (amount.offPeak ?? 0)
        }
      }
      const slot = hourOfDay(bucket.t)
      if (slot >= 0 && slot < 24) {
        hourProfile[slot].down += bucket.down
        hourProfile[slot].up += bucket.up
      }
    }
    const laneList = Object.entries(lanes)
      .map(([key, amount]) => ({
        key,
        down: amount.down,
        offPeak: amount.offPeak ?? 0,
        regular: Math.max(0, amount.down - (amount.offPeak ?? 0))
      }))
      .filter((entry) => entry.down > 0)
      .sort((a, b) => b.down - a.down)
    const taskBreakdown = aggregateTaskBreakdowns(allBuckets)
    let peakHour: number | null = null
    let peakTotal = 0
    hourProfile.forEach((amount, hour) => {
      const total = amount.down + amount.up
      if (total > peakTotal) {
        peakTotal = total
        peakHour = hour
      }
    })
    return {
      down,
      up,
      total: down + up,
      offPeak: Math.min(down, offPeak),
      regularDown: Math.max(0, down - Math.min(down, offPeak)),
      lanes: laneList,
      taskBreakdown,
      kinds: sortedEntries(kinds),
      categories: sortedEntries(categories),
      hosts: sortedEntries(hosts),
      tasks: sortedEntries(tasks),
      hourProfile,
      peakHour: peakHour as number | null,
      peakTotal
    }
  }, [allBuckets])

  // Prefer the user's live custom label from General -> Multi-Network over older saved labels.
  const laneLabels = useMemo(() => {
    const merged: Record<string, string> = {
      ...(snapshot?.laneLabels ?? {}),
      __other__: t.usage.byLane.other
    }
    for (const cfg of settings.networkLanes || []) {
      if (cfg.id && cfg.label) merged[cfg.id] = cfg.label
    }
    return merged
  }, [snapshot?.laneLabels, settings.networkLanes, t.usage.byLane.other])

  const laneRows = useMemo(() => {
    const trackedDown = summary.lanes.reduce((acc, item) => acc + item.down, 0)
    const untrackedDown = Math.max(0, summary.down - trackedDown)
    const rows = summary.lanes.map((item) => ({
      ...item,
      label: laneLabels[item.key] || (item.key === 'other' ? t.usage.byLane.other : item.key),
      isUntracked: false
    }))
    if (rows.length > 0 && untrackedDown > 0) {
      const trackedFree = summary.lanes.reduce((acc, item) => acc + item.offPeak, 0)
      const missingFree = Math.max(0, Math.min(untrackedDown, summary.offPeak - trackedFree))
      rows.push({
        key: '__untracked__',
        label: t.usage.byLane.other,
        down: untrackedDown,
        offPeak: missingFree,
        regular: untrackedDown - missingFree,
        isUntracked: true
      })
    }
    const percents = allocatePercents(rows.map((r) => r.down))
    const volumes = formatUnifiedVolumes(rows.map((r) => r.down))
    return rows.map((row, idx) => ({
      ...row,
      pct: percents[idx],
      volume: volumes[idx]
    }))
  }, [summary.lanes, summary.down, summary.offPeak, laneLabels, t.usage.byLane.other])
  const laneToneMap = useMemo(
    () =>
      buildLaneToneMap(
        summary.lanes.map((l) => l.key),
        light
      ),
    [summary.lanes, light]
  )

  const taskRecords = useMemo(() => {
    const map = new Map<string, UsageTaskRecord>()
    for (const record of snapshot?.tasks ?? []) map.set(record.id, record)
    return map
  }, [snapshot])

  const maxIntervalTotal = useMemo(
    () => intervals.reduce((max, item) => Math.max(max, item.total), 0),
    [intervals]
  )

  const peakInterval = useMemo(
    () =>
      intervals.reduce<UsageInterval | null>(
        (best, item) => (!best || item.total > best.total ? item : best),
        null
      ),
    [intervals]
  )

  const activeKey = selectedKey ?? (peakInterval && peakInterval.total > 0 ? peakInterval.key : null)
  const selectedInterval = intervals.find((item) => item.key === activeKey) ?? null

  const selectedSummary = useMemo(() => {
    if (!selectedInterval) return null
    const categories: Record<string, UsageAmount> = {}
    const tasks: Record<string, UsageAmount> = {}
    for (const bucket of selectedInterval.buckets) {
      mergeAmounts(bucket.categories, categories)
      mergeAmounts(bucket.tasks, tasks)
    }
    return {
      categories: sortedEntries(categories),
      tasks: sortedEntries(tasks)
    }
  }, [selectedInterval])

  const kindLabel = (kind: string): string => {
    switch (kind) {
      case 'http':
        return t.nav.direct
      case 'youtube':
        return t.nav.youtube
      case 'podcast':
        return t.nav.podcast
      case 'torrent':
        return t.nav.torrents
      case 'lms':
        return t.nav.lms
      case 'ftp':
        return t.nav.ftp
      default:
        return kind
    }
  }

  const kindIcon = (kind: string, size = 13): React.JSX.Element => {
    switch (kind) {
      case 'youtube':
        return <Youtube size={size} />
      case 'podcast':
        return <Podcast size={size} />
      case 'torrent':
        return <Magnet size={size} />
      case 'lms':
        return <GraduationCap size={size} />
      case 'ftp':
        return <Server size={size} />
      default:
        return <Globe size={size} />
    }
  }

  const categoryLabel = (category: string): string => {
    switch (category) {
      case 'video':
        return t.nav.video
      case 'audio':
        return t.nav.audio
      case 'image':
        return t.nav.image
      case 'archive':
        return t.nav.archive
      case 'document':
        return t.nav.document
      case 'app':
        return t.nav.app
      case 'other':
        return t.nav.other
      default:
        return category
    }
  }

  const categoryIcon = (category: string, size = 13): React.JSX.Element => {
    switch (category) {
      case 'video':
        return <Film size={size} />
      case 'audio':
        return <Music size={size} />
      case 'image':
        return <ImageIcon size={size} />
      case 'archive':
        return <FileArchive size={size} />
      case 'document':
        return <FileText size={size} />
      case 'app':
        return <AppWindow size={size} />
      default:
        return <Globe size={size} />
    }
  }

  const rangeLabels: Record<RangeId, string> = {
    today: t.usage.range.today,
    '7d': t.usage.range.week,
    '30d': t.usage.range.month,
    '12m': t.usage.range.year,
    custom: t.usage.range.custom
  }

  const clearHistory = async (): Promise<void> => {
    setClearing(true)
    try {
      const next = await window.pulse.clearUsage()
      setSnapshot(next)
      setSelectedKey(null)
      setClearOpen(false)
      pushToast('success', t.usage.cleared)
    } catch (err) {
      pushToast('error', cleanIpcError(err, t.usage.clearFailed))
    } finally {
      setClearing(false)
    }
  }

  const makeBarTitle = (fullLabel: string, down: number, up: number): string =>
    `${fullLabel}\n${t.usage.chart.download}: ${formatBytes(down)}\n${t.usage.chart.upload}: ${formatBytes(up)}`

  const timelineBars: BarDatum[] = intervals.map((item) => ({
    key: item.key,
    label: item.label,
    showLabel: item.showLabel,
    down: item.down,
    up: item.up,
    title: makeBarTitle(item.fullLabel, item.down, item.up)
  }))

  const hourBars: BarDatum[] = summary.hourProfile.map((amount, hour) => {
    const start = hourDate(hour)
    const end = new Date(start)
    end.setHours(hour + 1, 0, 0, 0)
    const fullLabel = `${formatHourMinute(start, lang)} - ${formatHourMinute(end.getTime(), lang)}`
    return {
      key: `hour-${hour}`,
      label: formatHourAxis(hour, lang),
      showLabel: hour % 3 === 0,
      down: amount.down,
      up: amount.up,
      title: makeBarTitle(fullLabel, amount.down, amount.up)
    }
  })

  const selectedTaskItems = (selectedSummary?.tasks ?? []).slice(0, 5).map((entry) => {
    const record = taskRecords.get(entry.key)
    return {
      id: entry.key,
      name: record?.name || t.usage.unknownDownload,
      kind: record?.kind || ('http' as TaskKind),
      total: entry.total,
      down: entry.down,
      up: entry.up
    }
  })

  const categoryEntries: BreakdownView[] = summary.categories.map((entry) => ({
    key: entry.key,
    label: categoryLabel(entry.key),
    icon: categoryIcon(entry.key),
    down: entry.down,
    up: entry.up,
    total: entry.total
  }))

  const sourceEntries: BreakdownView[] = summary.kinds.map((entry) => ({
    key: entry.key,
    label: kindLabel(entry.key),
    icon: kindIcon(entry.key),
    down: entry.down,
    up: entry.up,
    total: entry.total,
    detail:
      entry.up > 0
        ? `${t.usage.chart.download} ${formatBytes(entry.down)} · ${t.usage.chart.upload} ${formatBytes(entry.up)}`
        : undefined
  }))

  const hostEntries: BreakdownView[] = summary.hosts.slice(0, 8).map((entry) => ({
    key: entry.key,
    label: entry.key === 'unknown' ? t.usage.unknownHost : entry.key,
    icon: <Globe size={12} />,
    down: entry.down,
    up: entry.up,
    total: entry.total,
    ltr: entry.key !== 'unknown'
  }))

  const topTasks = summary.tasks.slice(0, 10).map((entry) => {
    const record = taskRecords.get(entry.key)
    const { offPeak, laneShares } = buildTopTaskMetrics(
      entry.key,
      entry.down,
      summary.taskBreakdown,
      laneLabels,
      sharePercent
    )
    return {
      id: entry.key,
      name: record?.name || t.usage.unknownDownload,
      kind: record?.kind || ('http' as TaskKind),
      host: record?.host || t.usage.unknownHost,
      category: record?.category || 'other',
      down: entry.down,
      up: entry.up,
      total: entry.total,
      offPeak,
      laneShares
    }
  })

  const peakHourValue =
    summary.peakHour !== null
      ? formatHourMinute(hourDate(summary.peakHour), lang)
      : '-'

  const hasData = Boolean(snapshot && snapshot.hours.length > 0)
  const showContent = Boolean(snapshot && summary.total > 0)

  return (
    <div className="scroll-y min-h-0 flex-1">
      <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex rounded-lg border border-line bg-elev p-0.5"
            aria-label={t.usage.rangeLabel}
          >
            {RANGES.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={range === id}
                onClick={() => setRange(id)}
                className={cn(
                  'rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition',
                  range === id ? 'bg-elev2 text-ink' : 'text-muted hover:text-ink'
                )}
              >
                {rangeLabels[id]}
              </button>
            ))}
          </div>
          {range === 'custom' ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted">
              <label className="flex items-center gap-1">
                <span>{t.usage.customFrom}</span>
                <input
                  type="date"
                  min={minDateStr}
                  max={maxDateStr}
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value || minDateStr)}
                  className="field h-7 px-2 text-[10.5px] tabular"
                  dir="ltr"
                />
              </label>
              <label className="flex items-center gap-1">
                <span>{t.usage.customTo}</span>
                <input
                  type="date"
                  min={minDateStr}
                  max={maxDateStr}
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value || maxDateStr)}
                  className="field h-7 px-2 text-[10.5px] tabular"
                  dir="ltr"
                />
              </label>
            </div>
          ) : null}
          <div className="inline-flex rounded-lg border border-line bg-elev p-0.5">
            <button
              type="button"
              aria-pressed={!hourFilterOn}
              onClick={() => setHourFilterOn(false)}
              className={cn(
                'rounded-md px-2 py-1 text-[10.5px] font-semibold transition',
                !hourFilterOn ? 'bg-elev2 text-ink' : 'text-muted hover:text-ink'
              )}
            >
              {t.usage.hours.all}
            </button>
            <button
              type="button"
              aria-pressed={hourFilterOn}
              onClick={() => setHourFilterOn(true)}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-semibold transition',
                hourFilterOn ? 'bg-ok/15 text-ok' : 'text-muted hover:text-ink'
              )}
            >
              <Moon size={11} />
              {t.usage.hours.filter}
            </button>
          </div>
          {hourFilterOn ? (
            <div className="flex items-center gap-1.5 text-[10.5px] text-muted" dir="ltr">
              <select
                value={hourStart}
                onChange={(e) => setHourStart(Number(e.target.value))}
                aria-label={t.usage.hours.filter}
                className="field h-7 px-1.5 text-[10.5px] tabular"
              >
                {HOUR_OPTIONS.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
              <span className="text-faint">{t.usage.hours.to}</span>
              <select
                value={hourEnd}
                onChange={(e) => setHourEnd(Number(e.target.value))}
                aria-label={t.usage.hours.to}
                className="field h-7 px-1.5 text-[10.5px] tabular"
              >
                {HOUR_OPTIONS.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="ms-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => setClearOpen(true)}
              disabled={!hasData || clearing}
              className="btn btn-ghost h-8 px-2.5 text-[11px] hover:border-bad/40 hover:text-bad disabled:opacity-40"
            >
              <Trash2 size={13} />
              {t.usage.clear}
            </button>
          </div>
        </div>

        {!snapshot && loadError ? (
          <div className="panel mx-auto mt-8 flex w-full max-w-md items-start gap-3 rounded-xl2 p-4">
            <AlertTriangle size={18} className="mt-0.5 shrink-0 text-bad" />
            <div className="min-w-0">
              <div className="text-[12px] font-semibold text-ink">{t.usage.loadFailed}</div>
              <p className="mt-1 break-words text-[10.5px] leading-relaxed text-faint">{loadError}</p>
              <button
                type="button"
                onClick={() => setReload((value) => value + 1)}
                className="btn btn-ghost mt-3 h-8 px-3 text-[11px]"
              >
                {t.usage.retry}
              </button>
            </div>
          </div>
        ) : !snapshot ? (
          <div className="panel flex items-center justify-center gap-2.5 rounded-xl2 px-4 py-12 text-[11.5px] text-muted">
            <Loader2 size={15} className="animate-spin text-faint" />
            {t.usage.loading}
          </div>
        ) : !hasData ? (
          <div className="panel mx-auto mt-4 flex w-full max-w-md flex-col items-center rounded-xl2 px-6 py-10 text-center">
            <div className="grid h-12 w-12 place-items-center rounded-xl bg-elev2 text-muted">
              <ChartColumn size={22} />
            </div>
            <h2 className="mt-3 text-[13px] font-bold text-ink">{t.usage.emptyTitle}</h2>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{t.usage.emptyDesc}</p>
          </div>
        ) : !showContent ? (
          <div className="panel mx-auto mt-4 flex w-full max-w-md flex-col items-center rounded-xl2 px-6 py-10 text-center">
            <div className="grid h-12 w-12 place-items-center rounded-xl bg-elev2 text-muted">
              <ChartColumn size={22} />
            </div>
            <h2 className="mt-3 text-[13px] font-bold text-ink">{t.usage.emptyRangeTitle}</h2>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{t.usage.emptyRangeDesc}</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {hourFilterOn ? (
                <button
                  type="button"
                  onClick={() => setHourFilterOn(false)}
                  className="btn btn-soft h-8 px-3 text-[11px]"
                >
                  {t.usage.hours.all}
                </button>
              ) : null}
              {range !== '12m' ? (
                <button
                  type="button"
                  onClick={() => setRange('12m')}
                  className="btn btn-ghost h-8 px-3 text-[11px]"
                >
                  {t.usage.showWider}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
              <SummaryTile
                icon={<ArrowDown size={17} className="text-brand" />}
                label={t.usage.summary.download}
                value={formatBytes(summary.down)}
                hint={t.usage.summary.share.replace(
                  '{percent}',
                  formatPercentNumber(summary.down, summary.total, lang)
                )}
              />
              <SummaryTile
                icon={<ArrowUp size={17} className="text-muted" />}
                label={t.usage.summary.upload}
                value={formatBytes(summary.up)}
                hint={t.usage.summary.share.replace(
                  '{percent}',
                  formatPercentNumber(summary.up, summary.total, lang)
                )}
              />
              <SummaryTile
                icon={<Activity size={17} className="text-muted" />}
                label={t.usage.summary.total}
                value={formatBytes(summary.total)}
                hint={t.usage.summary.totalHint}
              />
              <SummaryTile
                icon={<Clock size={17} className="text-muted" />}
                label={t.usage.summary.peakHour}
                value={peakHourValue}
                hint={
                  summary.peakHour !== null
                    ? t.usage.summary.peakHint.replace('{size}', formatBytes(summary.peakTotal))
                    : t.usage.summary.noActivity
                }
              />
              <SummaryTile
                icon={<Moon size={17} className="text-ok" />}
                label={t.usage.offPeak.title}
                value={formatBytes(summary.offPeak)}
                hint={t.usage.offPeak.hint.replace(
                  '{percent}',
                  formatPercentNumber(summary.offPeak, summary.down, lang)
                )}
              />
            </div>

            {/* By Network Lane + Off-Peak Share Monitor */}
            <section className="panel rounded-xl2 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-1.5 text-[12px] font-bold text-ink">
                    <Network size={13} className="text-brand" />
                    {t.usage.byLane.title}
                  </h2>
                  <p className="mt-0.5 text-[10.5px] text-faint">{t.usage.byLane.subtitle}</p>
                </div>
                {summary.down > 0 && summary.offPeak > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted tabular">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-[2px] bg-brand" />
                      <span>{t.usage.offPeak.regular}:</span>{' '}
                      <span dir="ltr">{formatBytes(summary.regularDown)}</span>{' '}
                      <span>({formatPercentText(summary.regularDown, summary.down, lang)})</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-ok">
                      <span className="h-2 w-2 rounded-[2px] bg-ok" />
                      <span>{t.usage.offPeak.free}:</span>{' '}
                      <span dir="ltr">{formatBytes(summary.offPeak)}</span>{' '}
                      <span>({formatPercentText(summary.offPeak, summary.down, lang)})</span>
                    </span>
                  </div>
                ) : null}
              </div>
              {laneRows.length > 0 ? (
                <div className="mt-3 space-y-2.5">
                  {laneRows.map((lane) => {
                    const tone = lane.isUntracked ? undefined : laneToneMap.get(lane.key)
                    const totalDown = Math.max(1, summary.down)
                    return (
                      <div key={lane.key}>
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span
                            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: lane.isUntracked
                                ? 'var(--c-faint)'
                                : tone?.solid || 'var(--c-brand)'
                            }}
                          />
                          <span className="min-w-0 flex-1 truncate font-medium text-ink">
                            <bdi>{lane.label}</bdi>
                          </span>
                          {lane.offPeak > 0 ? (
                            <span className="chip border-ok/30! py-0! text-[9px]! text-ok! tabular">
                              {t.usage.byLane.freeShare
                                .replace('{size}', `\u2066${formatBytes(lane.offPeak)}\u2069`)
                                .replace('{percent}', formatPercentNumber(lane.offPeak, lane.down, lang))}
                            </span>
                          ) : null}
                          <span className="shrink-0 font-semibold tabular" dir="ltr">
                            {lane.volume}
                          </span>
                          <span className="w-10 shrink-0 text-end text-[10px] text-faint tabular">
                            {lane.pct}%
                          </span>
                        </div>
                        <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-elev2">
                          <div
                            className="h-full"
                            style={{
                              width: `${(lane.regular / totalDown) * 100}%`,
                              backgroundColor: lane.isUntracked
                                ? 'var(--c-faint)'
                                : tone?.solid || 'var(--c-brand)'
                            }}
                          />
                          {lane.offPeak > 0 ? (
                            <div
                              className="h-full bg-ok"
                              style={{
                                width: `${(lane.offPeak / totalDown) * 100}%`
                              }}
                            />
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="mt-3 text-[11px] text-faint">{t.usage.byLane.empty}</p>
              )}
            </section>

            <section className="panel rounded-xl2 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-[12px] font-bold text-ink">{t.usage.chart.title}</h2>
                  <p className="mt-0.5 text-[10.5px] text-faint">{t.usage.chart.subtitle}</p>
                </div>
                <div className="flex items-center gap-3 text-[10.5px] text-muted">
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-[2px] bg-brand" />
                    {t.usage.chart.download}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-[2px] bg-faint" />
                    {t.usage.chart.upload}
                  </span>
                </div>
              </div>

              {maxIntervalTotal > 0 ? (
                <BarChart
                  bars={timelineBars}
                  selectedKey={selectedInterval?.key ?? null}
                  onSelect={setSelectedKey}
                  height={128}
                />
              ) : (
                <p className="mt-4 text-[11px] text-faint">{t.usage.chart.empty}</p>
              )}

              {selectedInterval ? (
                <div className="mt-3 border-t border-line/70 pt-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[10px] font-medium text-faint">
                        {t.usage.selected.title}
                      </div>
                      <div className="mt-0.5 text-[11.5px] font-semibold text-ink">
                        {selectedInterval.fullLabel}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 text-[10.5px] tabular text-muted">
                      <span className="flex items-center gap-1">
                        <ArrowDown size={11} className="text-brand" />
                        <span dir="ltr">{formatBytes(selectedInterval.down)}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <ArrowUp size={11} className="text-faint" />
                        <span dir="ltr">{formatBytes(selectedInterval.up)}</span>
                      </span>
                    </div>
                  </div>

                  {selectedInterval.total === 0 || !selectedSummary ? (
                    <p className="mt-2 text-[10.5px] text-faint">{t.usage.selected.none}</p>
                  ) : (
                    <div className="mt-2.5 grid gap-3 md:grid-cols-2">
                      <div className="min-w-0">
                        <div className="text-[10px] font-medium text-faint">
                          {t.usage.selected.items}
                        </div>
                        <div className="mt-1.5 space-y-1.5">
                          {selectedTaskItems.length ? (
                            selectedTaskItems.map((item) => (
                              <div key={item.id} className="flex items-center gap-2 text-[10.5px]">
                                <span className="shrink-0 text-muted">
                                  {kindIcon(item.kind, 12)}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-muted">
                                  {item.name}
                                </span>
                                <span className="shrink-0 tabular text-faint" dir="ltr">
                                  {formatBytes(item.total)}
                                </span>
                              </div>
                            ))
                          ) : (
                            <p className="text-[10.5px] text-faint">{t.usage.selected.none}</p>
                          )}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] font-medium text-faint">
                          {t.usage.selected.categories}
                        </div>
                        <div className="mt-1.5 space-y-2">
                          {selectedSummary.categories.slice(0, 5).map((item) => (
                            <div key={item.key}>
                              <div className="flex items-center gap-2 text-[10px]">
                                <span className="min-w-0 flex-1 truncate text-muted">
                                  {categoryLabel(item.key)}
                                </span>
                                <span className="shrink-0 tabular text-faint" dir="ltr">
                                  {formatBytes(item.total)}
                                </span>
                              </div>
                              <div className="mt-1 h-1 overflow-hidden rounded-full bg-elev2">
                                <div
                                  className="h-full rounded-full bg-brand"
                                  style={{
                                    width: `${sharePercent(item.total, selectedInterval.total)}%`
                                  }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </section>

            {range !== 'today' ? (
              <section className="panel rounded-xl2 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-[12px] font-bold text-ink">{t.usage.timeOfDay.title}</h2>
                    <p className="mt-0.5 text-[10.5px] text-faint">{t.usage.timeOfDay.subtitle}</p>
                  </div>
                  {summary.peakHour !== null ? (
                    <span className="chip tabular">
                      {t.usage.timeOfDay.peak.replace('{hour}', peakHourValue)}
                    </span>
                  ) : null}
                </div>
                <BarChart bars={hourBars} selectedKey={null} height={84} />
              </section>
            ) : null}

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <BreakdownCard
                title={t.usage.byCategory.title}
                subtitle={t.usage.byCategory.subtitle}
                entries={categoryEntries}
                total={summary.total}
                empty={t.usage.chart.empty}
                lang={lang}
              />
              <BreakdownCard
                title={t.usage.bySource.title}
                subtitle={t.usage.bySource.subtitle}
                entries={sourceEntries}
                total={summary.total}
                empty={t.usage.chart.empty}
                lang={lang}
              />
              <BreakdownCard
                title={t.usage.byHost.title}
                subtitle={t.usage.byHost.subtitle}
                entries={hostEntries}
                total={summary.total}
                empty={t.usage.chart.empty}
                lang={lang}
                footer={
                  summary.hosts.length > hostEntries.length
                    ? t.usage.byHost.more.replace(
                        '{count}',
                        String(summary.hosts.length - hostEntries.length)
                      )
                    : null
                }
              />
            </div>

            <section className="panel rounded-xl2 p-4">
              <div>
                <h2 className="text-[12px] font-bold text-ink">{t.usage.top.title}</h2>
                <p className="mt-0.5 text-[10.5px] text-faint">{t.usage.top.subtitle}</p>
              </div>
              {topTasks.length ? (
                <div className="mt-2 divide-y divide-line/60">
                  {topTasks.map((item, index) => (
                    <div key={item.id} className="flex items-center gap-3 py-2.5">
                      <span className="w-4 shrink-0 text-end text-[10px] tabular text-faint">
                        {index + 1}
                      </span>
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-elev2 text-muted">
                        {kindIcon(item.kind, 15)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11.5px] font-medium text-ink">
                          {item.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                          <span className="shrink-0">{kindLabel(item.kind)}</span>
                          <span>·</span>
                          <span className="truncate" dir="ltr">
                            {item.host}
                          </span>
                          <span>·</span>
                          <span className="shrink-0">{categoryLabel(item.category)}</span>
                          {item.offPeak > 0 ? (
                            <span className="chip border-ok/30! py-0! text-[8.5px]! text-ok! tabular">
                              {t.usage.offPeak.free} {formatPercentText(item.offPeak, item.down, lang)}
                            </span>
                          ) : null}
                          {item.laneShares.map((ls) => (
                            <span key={ls.laneId} className="chip inline-flex items-center gap-1 py-0! text-[8.5px]! tabular">
                              <bdi>{ls.label}</bdi>
                              <span dir="ltr">{ls.pct}%</span>
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="shrink-0 text-end">
                        <div className="text-[11.5px] font-semibold tabular" dir="ltr">
                          {formatBytes(item.total)}
                        </div>
                        <div className="text-[10px] tabular text-faint" dir="ltr">
                          ↓ {formatBytes(item.down)}
                          {item.up > 0 ? ` · ↑ ${formatBytes(item.up)}` : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-3 text-[11px] text-faint">{t.usage.top.empty}</p>
              )}
            </section>
          </>
        )}

        <p className="flex items-center gap-1.5 text-[10px] text-faint">
          <History size={12} className="shrink-0" />
          {t.usage.retention}
        </p>
      </div>

      <Modal
        open={clearOpen}
        onClose={() => {
          if (!clearing) setClearOpen(false)
        }}
        width={430}
        label={t.usage.clearTitle}
      >
        <div className="p-5">
          <div className="flex items-start gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-bad/10 text-bad">
              <Trash2 size={17} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[13px] font-bold text-ink">{t.usage.clearTitle}</h2>
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
                {t.usage.clearBody}
              </p>
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              disabled={clearing}
              onClick={() => setClearOpen(false)}
              className="btn btn-ghost h-9 px-3.5 text-[11.5px]"
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => void clearHistory()}
              className="btn h-9 border-bad/40 bg-bad/12 px-3.5 text-[11.5px] text-bad hover:bg-bad/20 disabled:opacity-50"
            >
              {clearing ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Trash2 size={14} />
              )}
              {t.usage.clearConfirm}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

function SummaryTile({
  icon,
  label,
  value,
  hint
}: {
  icon: ReactNode
  label: string
  value: ReactNode
  hint?: ReactNode
}): React.JSX.Element {
  return (
    <div className="panel flex items-center gap-3 rounded-xl2 px-4 py-3">
      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-elev2">
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-muted">{label}</div>
        <div className="mt-0.5 truncate text-[18px] font-semibold leading-tight tabular">
          <span dir="ltr" className="inline-block">
            {value}
          </span>
        </div>
        {hint ? <div className="mt-0.5 truncate text-[10.5px] text-faint">{hint}</div> : null}
      </div>
    </div>
  )
}

function BreakdownCard({
  title,
  subtitle,
  entries,
  total,
  empty,
  footer,
  lang
}: {
  title: string
  subtitle: string
  entries: BreakdownView[]
  total: number
  empty: string
  footer?: string | null
  lang: Lang
}): React.JSX.Element {
  const max = entries.reduce((value, entry) => Math.max(value, entry.total), 0)
  return (
    <section className="panel rounded-xl2 p-4">
      <div>
        <h2 className="text-[12px] font-bold text-ink">{title}</h2>
        <p className="mt-0.5 text-[10.5px] text-faint">{subtitle}</p>
      </div>
      {entries.length ? (
        <div className="mt-3 space-y-2.5">
          {entries.map((entry) => (
            <div key={entry.key}>
              <div className="flex items-center gap-2 text-[11px]">
                {entry.icon ? <span className="shrink-0 text-muted">{entry.icon}</span> : null}
                <span
                  className="min-w-0 flex-1 truncate font-medium text-ink/90"
                  dir={entry.ltr ? 'ltr' : undefined}
                >
                  {entry.label}
                </span>
                <span className="shrink-0 tabular font-semibold" dir="ltr">
                  {formatBytes(entry.total)}
                </span>
                <span className="w-9 shrink-0 text-end text-[10px] tabular text-faint">
                  {formatPercentText(entry.total, total, lang)}
                </span>
              </div>
              {entry.detail ? (
                <div className="mt-0.5 truncate text-[9.5px] text-faint" dir="ltr">
                  {entry.detail}
                </div>
              ) : null}
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-elev2">
                <div
                  className="h-full rounded-full bg-brand"
                  style={{
                    width: `${max > 0 ? Math.max(2, (entry.total / max) * 100) : 0}%`
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-[11px] text-faint">{empty}</p>
      )}
      {footer ? <p className="mt-3 text-[10px] text-faint">{footer}</p> : null}
    </section>
  )
}

function BarChart({
  bars,
  selectedKey,
  onSelect,
  height = 128
}: {
  bars: BarDatum[]
  selectedKey: string | null
  onSelect?: (key: string) => void
  height?: number
}): React.JSX.Element {
  const max = bars.reduce((value, bar) => Math.max(value, bar.down + bar.up), 0)
  return (
    <div dir="ltr" className="mt-4">
      <div className="flex items-end gap-[2px] sm:gap-[3px]">
        {bars.map((bar) => {
          const total = bar.down + bar.up
          const barHeight = total > 0 && max > 0 ? Math.max(3, Math.round((total / max) * height)) : 0
          const downHeight =
            bar.down > 0
              ? bar.up > 0
                ? Math.max(1, Math.min(barHeight - 1, Math.round((bar.down / total) * barHeight)))
                : barHeight
              : 0
          const upHeight = barHeight - downHeight
          const selected = onSelect ? selectedKey === bar.key : false
          const className = cn(
            'group flex min-w-0 flex-1 flex-col items-center justify-end rounded-md px-[1px] pb-0.5 pt-1 transition',
            onSelect && 'hover:bg-elev2/60 focus-visible:bg-elev2/60',
            selected && 'bg-elev2/80'
          )
          const inner = (
            <>
              <div className="flex w-full items-end justify-center" style={{ height }}>
                {barHeight > 0 ? (
                  <div
                    className={cn(
                      'flex w-full max-w-[22px] flex-col-reverse overflow-hidden rounded-[2px] transition',
                      onSelect && !selected && 'opacity-80 group-hover:opacity-100'
                    )}
                    style={{ height: barHeight }}
                  >
                    {downHeight > 0 ? (
                      <div style={{ height: downHeight, background: 'var(--c-brand)' }} />
                    ) : null}
                    {upHeight > 0 ? (
                      <div style={{ height: upHeight, background: 'var(--c-faint)' }} />
                    ) : null}
                  </div>
                ) : (
                  <div className="h-[2px] w-full max-w-[22px] rounded-[2px] bg-line" />
                )}
              </div>
              <span className="mt-1.5 h-3.5 w-full truncate text-center text-[9px] leading-none tabular text-faint">
                {bar.showLabel ? bar.label : ''}
              </span>
            </>
          )
          if (!onSelect) {
            return (
              <div key={bar.key} className={className} title={bar.title}>
                {inner}
              </div>
            )
          }
          return (
            <button
              key={bar.key}
              type="button"
              onClick={() => onSelect(bar.key)}
              title={bar.title}
              aria-label={bar.title}
              aria-pressed={selected}
              className={className}
            >
              {inner}
            </button>
          )
        })}
      </div>
    </div>
  )
}
