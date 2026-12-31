import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Cable,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Globe,
  Loader2,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Signal,
  Smartphone,
  Trash2,
  Wifi
} from 'lucide-react'
import type {
  BindingStatusInfo,
  LaneQuotaPeriod,
  LaneTestResult,
  LaneUsageRecord,
  NetworkAdapter,
  NetworkLane,
  Settings,
  VpnStatus
} from '@shared/types'
import { parseProxy, proxyEndpoint } from '@shared/proxy'
import {
  DEFAULT_OFFPEAK_END,
  DEFAULT_OFFPEAK_START,
  friendlyAdapterDescription,
  isLaneOffPeak,
  proxyLaneLabel
} from '@shared/network'
import type { Dict } from '../i18n'
import { normalizeDecimalInput } from '../lib/decimalInput'
import { cn, formatBytes } from '../lib/format'

interface MultiNetworkSettingsProps {
  t: Dict
  merged: Settings
  adapters: NetworkAdapter[]
  refreshAdapters: () => Promise<void>
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void
  pushToast: (level: 'info' | 'success' | 'error', message: string) => void
}

/** Binary units (1024-based) matching upstream Pulse `formatBytes` / `formatSpeed`. */
const MB = 1024 * 1024
const GB = 1024 * 1024 * 1024
const BYTES_PER_MBIT = 125_000

function localDayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function localMonthKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function daysInMonth(year: number, monthZeroIdx: number): number {
  return new Date(year, monthZeroIdx + 1, 0).getDate()
}

function normalizeResetDayClient(raw: unknown): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 31 ? raw : 1
}

function localBillingCycleKeyClient(resetDay = 1): string {
  const dayOpt = normalizeResetDayClient(resetDay)
  if (dayOpt === 1) return localMonthKey()
  const d = new Date()
  let year = d.getFullYear()
  let month = d.getMonth()
  const anchor = Math.min(dayOpt, daysInMonth(year, month))
  if (d.getDate() < anchor) {
    month -= 1
    if (month < 0) {
      month = 11
      year -= 1
    }
  }
  const startDay = Math.min(dayOpt, daysInMonth(year, month))
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(startDay).padStart(2, '0')}`
}

function nextBillingResetDateClient(resetDay = 1): string {
  const d = new Date()
  let year = d.getFullYear()
  let month = d.getMonth()
  const dayOpt = normalizeResetDayClient(resetDay)
  const anchor = Math.min(dayOpt, daysInMonth(year, month))
  if (d.getDate() >= anchor) {
    month += 1
    if (month > 11) {
      month = 0
      year += 1
    }
  }
  const nextDay = Math.min(dayOpt, daysInMonth(year, month))
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`
}

function isWithinActiveCycleClient(prevMonthlyKey: string, prevResetDay: number, now = Date.now()): boolean {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(prevMonthlyKey.trim())
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2]) - 1
  const day = m[3] ? Number(m[3]) : 1
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 0 || month > 11) return false
  const clampedStart = Math.min(Math.max(1, day), daysInMonth(year, month))
  const startTs = new Date(year, month, clampedStart, 0, 0, 0, 0).getTime()
  let endYear = year
  let endMonth = month + 1
  if (endMonth > 11) {
    endMonth = 0
    endYear += 1
  }
  const endDay = Math.min(normalizeResetDayClient(prevResetDay), daysInMonth(endYear, endMonth))
  const endTs = new Date(endYear, endMonth, endDay, 0, 0, 0, 0).getTime()
  return now >= startTs && now < endTs
}

function localWeekKeyClient(now = Date.now()): string {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  const offset = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function nextWeeklyResetDateClient(now = Date.now()): string {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  const offset = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - offset + 7)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function usageForPeriodClient(
  rec: LaneUsageRecord | undefined,
  period: LaneQuotaPeriod,
  resetDay = 1
): number {
  if (!rec) return 0
  if (period === 'daily') return rec.dailyKey === localDayKey() ? rec.daily || 0 : 0
  if (period === 'weekly') return rec.weeklyKey === localWeekKeyClient() ? rec.weekly || 0 : 0
  const normDay = normalizeResetDayClient(resetDay)
  const cycleKey = localBillingCycleKeyClient(normDay)
  if (rec.monthlyKey === cycleKey) return rec.monthly || 0
  const inferredDay =
    rec.monthlyResetDay ??
    (rec.monthlyKey.length === 10 ? Number(rec.monthlyKey.slice(8, 10)) : 1)
  const prevResetDay = normalizeResetDayClient(inferredDay)
  if (
    (prevResetDay !== normDay || rec.monthlyKey.length !== cycleKey.length) &&
    isWithinActiveCycleClient(rec.monthlyKey, prevResetDay)
  ) {
    return rec.monthly || 0
  }
  return 0
}

function DecimalLimitInput({
  valueBytes,
  factor,
  placeholder,
  className,
  onCommit
}: {
  valueBytes: number
  factor: number
  placeholder: string
  className: string
  onCommit: (bytes: number) => void
}): React.JSX.Element {
  // Lossless representation so small positive limits (e.g. 4096 B) never display as "0"
  // and Tab-in/Tab-out without editing never overwrites them to 0.
  const formatted = valueBytes > 0 ? String(valueBytes / factor) : ''
  const [draft, setDraft] = useState(formatted)
  const [focused, setFocused] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const dirtyRef = useRef(false)

  useEffect(() => {
    if (!focused) {
      setDraft(formatted)
      setInvalid(false)
    }
  }, [formatted, focused])

  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft}
      aria-invalid={invalid || undefined}
      onFocus={() => {
        dirtyRef.current = false
        setFocused(true)
      }}
      onChange={(e) => {
        dirtyRef.current = true
        setInvalid(false)
        setDraft(e.target.value)
      }}
      onBlur={() => {
        setFocused(false)
        if (!dirtyRef.current) return
        dirtyRef.current = false
        const trimmed = normalizeDecimalInput(draft)
        if (!trimmed) {
          setInvalid(false)
          onCommit(0)
          setDraft('')
          return
        }
        const n = Number(trimmed)
        if (!Number.isFinite(n) || n < 0) {
          setInvalid(true)
          setDraft(formatted)
          return
        }
        const next = n > 0 ? Math.round(n * factor) : 0
        if (!Number.isSafeInteger(next) || next < 0) {
          setInvalid(true)
          setDraft(formatted)
          return
        }
        setInvalid(false)
        onCommit(next)
        setDraft(next > 0 ? String(next / factor) : '')
      }}
      placeholder={placeholder}
      title={placeholder}
      aria-label={placeholder}
      className={cn(className, invalid && 'border-bad/60')}
      dir="ltr"
    />
  )
}

function AdapterIcon({
  kind,
  isPhone
}: {
  kind: NetworkAdapter['kind'] | 'proxy'
  isPhone?: boolean
}): React.JSX.Element {
  if (kind === 'proxy') return <Globe size={13} />
  if (kind === 'cellular') return <Signal size={13} />
  if (isPhone || kind === 'usb') return <Smartphone size={13} />
  if (kind === 'wifi') return <Wifi size={13} />
  if (kind === 'ethernet') return <Cable size={13} />
  return <Network size={13} />
}

function LaneLimitsRow({
  t,
  lane,
  usageRecord,
  onChange,
  onResetUsage
}: {
  t: Dict
  lane: NetworkLane
  usageRecord?: LaneUsageRecord
  onChange: (next: NetworkLane) => void
  onResetUsage: (laneId: string, period: LaneQuotaPeriod) => void
}): React.JSX.Element {
  const g = t.settings.general
  const period: LaneQuotaPeriod = lane.quotaPeriod || 'monthly'
  const resetDay = normalizeResetDayClient(lane.quotaResetDay)
  const limitBytes = lane.quotaLimitBytes ?? 0
  const [unit, setUnit] = useState<'MB' | 'GB'>(() => (limitBytes >= GB || limitBytes === 0 ? 'GB' : 'MB'))
  const factor = unit === 'GB' ? GB : MB
  const formattedLimit = limitBytes > 0 ? String(+(limitBytes / factor).toFixed(2)) : ''
  const [quotaDraft, setQuotaDraft] = useState(formattedLimit)

  useEffect(() => {
    const trimmed = quotaDraft.trim()
    // Do not snap back while the user is actively typing "0" or a trailing decimal like "0.".
    if (trimmed.endsWith('.') || (trimmed !== '' && Number(trimmed) === 0 && limitBytes === 0)) return
    const parsed = Number(quotaDraft)
    const draftBytes = trimmed === '' ? 0 : Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * factor) : -1
    if (draftBytes !== limitBytes) setQuotaDraft(formattedLimit)
  }, [limitBytes, factor, formattedLimit])

  const usedBytes = usageForPeriodClient(usageRecord, period, resetDay)
  const monthlyActive = (() => {
    if (!usageRecord) return false
    const cycleKey = localBillingCycleKeyClient(resetDay)
    if (usageRecord.monthlyKey === cycleKey) return true
    const inferredDay =
      usageRecord.monthlyResetDay ??
      (usageRecord.monthlyKey.length === 10 ? Number(usageRecord.monthlyKey.slice(8, 10)) : 1)
    const prevResetDay = normalizeResetDayClient(inferredDay)
    return (
      (prevResetDay !== resetDay || usageRecord.monthlyKey.length !== cycleKey.length) &&
      isWithinActiveCycleClient(usageRecord.monthlyKey, prevResetDay)
    )
  })()
  const offPeakUsedBytes =
    period === 'daily'
      ? usageRecord?.dailyKey === localDayKey()
        ? usageRecord?.offPeakDaily || 0
        : 0
      : period === 'weekly'
        ? usageRecord?.weeklyKey === localWeekKeyClient()
          ? usageRecord?.offPeakWeekly || 0
          : 0
        : monthlyActive
          ? usageRecord?.offPeakMonthly || 0
          : 0
  const offPeakNow = isLaneOffPeak(lane)
  const pct = limitBytes > 0 ? Math.min(100, (usedBytes / limitBytes) * 100) : 0
  const reached = limitBytes > 0 && usedBytes >= limitBytes && !offPeakNow

  const commitQuota = (raw: string, nextUnit: 'MB' | 'GB'): void => {
    setQuotaDraft(raw)
    const trimmed = normalizeDecimalInput(raw)
    if (!trimmed) {
      onChange({ ...lane, quotaLimitBytes: 0 })
      return
    }
    const n = Number(trimmed)
    if (!Number.isFinite(n) || n < 0) return
    const bytes = n > 0 ? Math.round(n * (nextUnit === 'GB' ? GB : MB)) : 0
    if (!Number.isSafeInteger(bytes) || bytes < 0) return
    onChange({
      ...lane,
      quotaLimitBytes: bytes
    })
  }

  return (
    <div className="mt-2 space-y-1.5 border-t border-line/50 pt-2">
      <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
        <label className="flex items-center gap-1.5 text-muted">
          <span>{g.mnQuotaLabel}</span>
          <input
            type="number"
            min={0}
            step={unit === 'GB' ? 0.5 : 10}
            value={quotaDraft}
            onChange={(e) => commitQuota(e.target.value, unit)}
            onBlur={() => {
              if (quotaDraft.trim() !== '' && !(Number(quotaDraft) >= 0)) setQuotaDraft(formattedLimit)
            }}
            placeholder={g.mnQuotaUnlimited}
            aria-label={g.mnQuotaLabel}
            className="field h-6 w-20 px-1.5 text-[10.5px] tabular"
            dir="ltr"
          />
        </label>
        <select
          value={unit}
          onChange={(e) => {
            const nextUnit = e.target.value === 'MB' ? 'MB' : 'GB'
            setUnit(nextUnit)
            if (limitBytes > 0) {
              setQuotaDraft(String(+(limitBytes / (nextUnit === 'GB' ? GB : MB)).toFixed(2)))
            }
          }}
          aria-label={g.mnQuotaUnit}
          className="field h-6 px-1.5 text-[10px]"
        >
          <option value="GB">GB</option>
          <option value="MB">MB</option>
        </select>
        <select
          value={period}
          onChange={(e) => {
            const nextPeriod =
              e.target.value === 'daily' || e.target.value === 'weekly' ? e.target.value : 'monthly'
            onChange({ ...lane, quotaPeriod: nextPeriod })
          }}
          aria-label={g.mnQuotaPeriodLabel}
          className="field h-6 px-1.5 text-[10px]"
        >
          <option value="daily">{g.mnQuotaPeriods.daily}</option>
          <option value="weekly">{g.mnQuotaPeriods.weekly}</option>
          <option value="monthly">{g.mnQuotaPeriods.monthly}</option>
        </select>
        {period === 'monthly' && limitBytes > 0 ? (
          <label className="flex items-center gap-1 text-[10px] text-faint">
            <span>{g.mnQuotaResetDay}</span>
            <select
              value={resetDay}
              onChange={(e) => {
                const day = normalizeResetDayClient(Number(e.target.value))
                onChange({ ...lane, quotaResetDay: day > 1 ? day : undefined })
              }}
              aria-label={g.mnQuotaResetDay}
              className="field h-6 px-1 text-[10px] tabular"
              dir="ltr"
            >
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {limitBytes > 0 && period === 'monthly' ? (
          <span className="text-[9.5px] text-faint tabular" dir="auto">
            {g.mnQuotaResetsOn.replace('{date}', nextBillingResetDateClient(resetDay))}
          </span>
        ) : limitBytes > 0 && period === 'weekly' ? (
          <span className="text-[9.5px] text-faint tabular" dir="auto">
            {g.mnQuotaResetsOn.replace('{date}', nextWeeklyResetDateClient())}
          </span>
        ) : limitBytes > 0 && period === 'daily' ? (
          <span className="text-[9.5px] text-faint" dir="auto">
            {g.mnQuotaResetsMidnight}
          </span>
        ) : null}
        <span className="ms-auto flex items-center gap-1.5 text-[10px] tabular">
          {reached ? (
            <span className="chip border-warn/35! py-0! text-[9px]! text-warn!">
              {g.mnQuotaReached}
            </span>
          ) : null}
          <span className={cn(reached ? 'text-warn' : 'text-faint')} dir="ltr">
            {limitBytes > 0
              ? g.mnQuotaUsedOf
                  .replace('{used}', formatBytes(usedBytes))
                  .replace('{limit}', formatBytes(limitBytes))
              : g.mnQuotaUsed.replace('{used}', formatBytes(usedBytes))}
          </span>
          {usedBytes > 0 ? (
            <button
              type="button"
              onClick={() => onResetUsage(lane.id, period)}
              title={g.mnQuotaReset}
              aria-label={g.mnQuotaReset}
              className="btn btn-ghost h-5 px-1.5 text-[9.5px] text-muted hover:text-ink"
            >
              <RotateCcw size={10} />
              <span>{g.mnQuotaReset}</span>
            </button>
          ) : null}
        </span>
      </div>
      {limitBytes > 0 ? (
        <div className="h-1 w-full overflow-hidden rounded-full bg-elev2">
          <div
            className={cn(
              'h-full rounded-full transition-[width]',
              reached ? 'bg-bad' : pct >= 85 ? 'bg-warn' : 'bg-brand'
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted">
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            checked={lane.quotaOffPeakEnabled === true}
            onChange={(e) =>
              onChange({
                ...lane,
                quotaOffPeakEnabled: e.target.checked,
                quotaOffPeakStart: lane.quotaOffPeakStart || DEFAULT_OFFPEAK_START,
                quotaOffPeakEnd: lane.quotaOffPeakEnd || DEFAULT_OFFPEAK_END
              })
            }
            className="h-3 w-3 accent-[var(--c-brand)]"
          />
          <span>{g.mnOffPeak}</span>
        </label>
        {lane.quotaOffPeakEnabled ? (
          <>
            <label className="flex items-center gap-1 text-faint">
              <span>{g.mnOffPeakStart}</span>
              <input
                type="time"
                value={lane.quotaOffPeakStart || DEFAULT_OFFPEAK_START}
                onChange={(e) =>
                  onChange({
                    ...lane,
                    quotaOffPeakStart: e.target.value || DEFAULT_OFFPEAK_START
                  })
                }
                aria-label={g.mnOffPeakStart}
                className="field h-6 px-1.5 text-[10px] tabular"
                dir="ltr"
              />
            </label>
            <label className="flex items-center gap-1 text-faint">
              <span>{g.mnOffPeakEnd}</span>
              <input
                type="time"
                value={lane.quotaOffPeakEnd || DEFAULT_OFFPEAK_END}
                onChange={(e) =>
                  onChange({
                    ...lane,
                    quotaOffPeakEnd: e.target.value || DEFAULT_OFFPEAK_END
                  })
                }
                aria-label={g.mnOffPeakEnd}
                className="field h-6 px-1.5 text-[10px] tabular"
                dir="ltr"
              />
            </label>
            {offPeakNow ? (
              <span className="chip border-ok/35! py-0! text-[9px]! text-ok!">
                {g.mnOffPeakActive}
              </span>
            ) : null}
          </>
        ) : null}
        {offPeakUsedBytes > 0 ? (
          <span className="ms-auto text-[9.5px] text-ok tabular" dir="ltr">
            {g.mnOffPeakUsed.replace('{used}', formatBytes(offPeakUsedBytes))}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export function MultiNetworkSettings({
  t,
  merged,
  adapters,
  refreshAdapters,
  set,
  pushToast
}: MultiNetworkSettingsProps): React.JSX.Element {
  const [vpnStatus, setVpnStatus] = useState<VpnStatus | null>(null)
  const [vpnLoaded, setVpnLoaded] = useState(false)
  const [bindingInfo, setBindingInfo] = useState<BindingStatusInfo | null>(null)
  const [newLabel, setNewLabel] = useState('')
  const [newProxyUrl, setNewProxyUrl] = useState('')
  const [editingLaneId, setEditingLaneId] = useState<string | null>(null)
  const [editingLabel, setEditingLabel] = useState('')
  const [editingProxyUrl, setEditingProxyUrl] = useState('')
  const [customTestUrl, setCustomTestUrl] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ rev: string; data: LaneTestResult } | null>(null)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const statusSeqRef = useRef(0)
  const coolMbsFromMbps = (mbps: number): number =>
    Math.max(0.1, +((mbps * BYTES_PER_MBIT) / MB).toFixed(1))
  const [phoneCoolDraft, setPhoneCoolDraft] = useState(String(coolMbsFromMbps(merged.phoneCoolMbps || 20)))
  const [phoneCoolFocused, setPhoneCoolFocused] = useState(false)

  useEffect(() => {
    if (phoneCoolFocused) return
    const cur = coolMbsFromMbps(merged.phoneCoolMbps || 20)
    setPhoneCoolDraft((prev) => (Number(prev) === cur ? prev : String(cur)))
  }, [merged.phoneCoolMbps, phoneCoolFocused])

  const g = t.settings.general
  const resetLaneUsage = (laneId: string, period: LaneQuotaPeriod): void => {
    void window.pulse.resetLaneUsage(laneId, period).catch((err) => {
      pushToast('error', (err as Error).message || g.mnQuotaReset)
    })
  }
  const physicalAdapters = useMemo(() => adapters.filter((a) => !a.virtualTunnel), [adapters])
  const proxyLanes = useMemo(
    () => (merged.networkLanes || []).filter((l) => l.kind === 'proxy'),
    [merged.networkLanes]
  )
  const parsedNewProxy = useMemo(() => parseProxy(newProxyUrl), [newProxyUrl])
  const testInputRev = useMemo(
    () =>
      JSON.stringify({
        multiNetwork: merged.multiNetwork,
        networkAdapters: merged.networkAdapters,
        networkLanes: merged.networkLanes,
        vpnMultiNetworkPolicy: merged.vpnMultiNetworkPolicy,
        networkBindingMode: merged.networkBindingMode,
        proxy: merged.proxy,
        testUrl: customTestUrl.trim()
      }),
    [
      merged.multiNetwork,
      merged.networkAdapters,
      merged.networkLanes,
      merged.vpnMultiNetworkPolicy,
      merged.networkBindingMode,
      merged.proxy,
      customTestUrl
    ]
  )
  const visibleTestResult = testResult && testResult.rev === testInputRev ? testResult.data : null

  useEffect(() => {
    if (!merged.multiNetwork) return
    const seq = ++statusSeqRef.current
    Promise.all([
      window.pulse.vpnStatus(false).catch(() => null),
      window.pulse.bindingStatus().catch(() => null)
    ]).then(([s, info]) => {
      if (seq !== statusSeqRef.current) return
      setVpnStatus(s)
      setVpnLoaded(true)
      setBindingInfo(info)
    })
  }, [merged.multiNetwork, merged.vpnMultiNetworkPolicy])

  const refreshAll = async (): Promise<void> => {
    const seq = ++statusSeqRef.current
    try {
      await refreshAdapters()
    } catch {
      /* keep showing last known list */
    }
    const [status, bind] = await Promise.all([
      window.pulse.vpnStatus(true).catch(() => null),
      window.pulse.bindingStatus().catch(() => null)
    ])
    if (seq !== statusSeqRef.current) return
    setVpnStatus(status)
    setVpnLoaded(true)
    setBindingInfo(bind)
  }

  const getDirectLaneConfig = (adapter: NetworkAdapter): NetworkLane => {
    const savedLanes = merged.networkLanes || []
    // Mirror resolveEffectiveLanes() strictly so two USB-tethered phones sharing Windows
    // name "Ethernet 3" (usb:AAA vs usb:BBB) never display or overwrite each other's settings.
    const byExactId = savedLanes.find((l) => l.kind === 'direct' && l.id === adapter.id)
    const exactDevice = savedLanes.find((l) => l.kind === 'direct' && l.id === adapter.device)
    const byDevice =
      !byExactId &&
      exactDevice &&
      !(adapter.usbSerial && exactDevice.id.startsWith('usb:'))
        ? exactDevice
        : undefined
    const byIface =
      !byExactId && !byDevice
        ? savedLanes.find((l) => {
            if (l.kind !== 'direct' || l.interfaceName !== adapter.device) return false
            if (adapter.usbSerial && l.id.startsWith('usb:') && l.id !== adapter.id) return false
            if (!adapter.usbSerial && l.id.startsWith('usb:')) return false
            return true
          })
        : undefined
    const existing = byExactId ?? byDevice ?? byIface
    if (existing) return existing
    const legacy = merged.networkAdapters || []
    const legacyEnabled =
      legacy.length === 0 ||
      legacy.includes(adapter.id) ||
      legacy.includes(adapter.device) ||
      legacy.includes(adapter.address)
    return {
      id: adapter.id,
      kind: 'direct',
      transport:
        adapter.kind === 'usb' || adapter.kind === 'cellular' ? 'cellular' : 'physical',
      label: adapter.device,
      enabled: legacyEnabled,
      interfaceName: adapter.device,
      interfaceIndex: adapter.interfaceIndex,
      localAddress: adapter.address,
      family: adapter.family === 'IPv6' ? 6 : 4,
      // Default phones and SIM modems to metered so carrier data is protected out of the box.
      metered: adapter.isPhone === true || adapter.kind === 'usb' || adapter.kind === 'cellular',
      phone: adapter.isPhone === true,
      maxSpeedBps: 0,
      maxBytesPerTask: 0
    }
  }

  const upsertLane = (nextLane: NetworkLane): void => {
    const list = [...(merged.networkLanes || [])]
    const idx = list.findIndex((l) => l.id === nextLane.id)
    if (idx >= 0) list[idx] = nextLane
    else list.push(nextLane)
    set('networkLanes', list)
  }

  const addProxyLane = (): void => {
    if (!newProxyUrl.trim()) return
    if (!parsedNewProxy.ok || !parsedNewProxy.proxy) {
      pushToast(
        'error',
        parsedNewProxy.ok
          ? t.settings.proxy.errors.invalid
          : t.settings.proxy.errors[parsedNewProxy.error]
      )
      return
    }
    const id = `proxy:${crypto.randomUUID().slice(0, 8)}`
    upsertLane({
      id,
      kind: 'proxy',
      transport: 'unknown',
      label: newLabel.trim() || proxyEndpoint(parsedNewProxy.proxy),
      enabled: true,
      proxyUrl: parsedNewProxy.proxy.url,
      metered: false,
      maxSpeedBps: 0,
      maxBytesPerTask: 0
    })
    setNewLabel('')
    setNewProxyUrl('')
  }

  const duplicateLane = (lane: NetworkLane): void => {
    const copy: NetworkLane = {
      ...lane,
      id: `proxy:${crypto.randomUUID().slice(0, 8)}`,
      label: `${lane.label} (${g.mnDuplicateLane})`
    }
    upsertLane(copy)
  }

  const commitLabelEdit = (lane: NetworkLane): void => {
    const next = editingLabel.trim().slice(0, 80)
    if (lane.kind === 'proxy') {
      const nextUrlRaw = editingProxyUrl.trim()
      if (!nextUrlRaw) {
        pushToast('error', t.settings.proxy.errors.invalid)
        return
      }
      const parsed = parseProxy(nextUrlRaw)
      if (!parsed.ok || !parsed.proxy) {
        pushToast(
          'error',
          parsed.ok ? t.settings.proxy.errors.invalid : t.settings.proxy.errors[parsed.error]
        )
        return
      }
      upsertLane({
        ...lane,
        label: next || proxyEndpoint(parsed.proxy),
        proxyUrl: parsed.proxy.url
      })
    } else if (next && next !== lane.label) {
      upsertLane({ ...lane, label: next })
    }
    setEditingLaneId(null)
    setEditingLabel('')
    setEditingProxyUrl('')
  }

  const removeLane = (id: string): void => {
    if (editingLaneId === id) {
      setEditingLaneId(null)
      setEditingLabel('')
      setEditingProxyUrl('')
    }
    set(
      'networkLanes',
      (merged.networkLanes || []).filter((l) => l.id !== id)
    )
  }

  const runTest = async (): Promise<void> => {
    const rev = testInputRev
    setTesting(true)
    setTestResult(null)
    try {
      const result = await window.pulse.testNetworkLanes({
        multiNetwork: merged.multiNetwork,
        networkAdapters: merged.networkAdapters,
        networkLanes: merged.networkLanes,
        vpnMultiNetworkPolicy: merged.vpnMultiNetworkPolicy,
        networkBindingMode: merged.networkBindingMode,
        showIspNames: merged.showIspNames === true,
        proxy: merged.proxy,
        testUrl: customTestUrl.trim() || undefined
      })
      setTestResult({ rev, data: result })
    } catch (err) {
      pushToast('error', (err as Error).message || g.mnTestVerdicts.failed)
    } finally {
      setTesting(false)
    }
  }

  const vpnLoading = !vpnLoaded && vpnStatus === null
  const vpnState = vpnStatus?.state ?? 'unknown'
  const vpnPolicy = merged.vpnMultiNetworkPolicy || 'respect-vpn'
  const strictVpnActive = vpnPolicy === 'strict-vpn'
  const bypassActive = vpnPolicy === 'allow-direct-bypass'
  const isVpnRestricted =
    vpnState === 'full-tunnel' ||
    vpnState === 'unknown' ||
    (strictVpnActive && vpnState === 'split-tunnel')
  const strictMode = merged.networkBindingMode !== 'source-ip'
  const strictAvailable = bindingInfo?.supported === true
  const autoEnabled = merged.autoConcurrency !== false

  return (
    <div className="space-y-4 border-t border-line/60 px-4 pb-4 pt-3">
      {/* VPN Route Status & Policy */}
      <div className="rounded-lg border border-line/70 bg-elev/25 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11.5px] font-semibold text-muted">
            <ShieldCheck size={13} className="text-faint" />
            <span>{g.mnVpnStatus}</span>
            <span
              className={cn(
                'chip py-0! text-[10px]!',
                !vpnLoading && vpnState === 'full-tunnel' && 'border-warn/35! text-warn!',
                !vpnLoading && vpnState === 'no-vpn-route' && 'border-ok/35! text-ok!',
                !vpnLoading && vpnState === 'split-tunnel' && 'border-brand/35! text-brand!'
              )}
            >
              {vpnLoading ? g.mnVpnLoading : g.mnVpnStates[vpnState]}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-panel/40 p-0.5" role="group" aria-label={g.mnVpnPolicy}>
            <button
              type="button"
              aria-pressed={!bypassActive && !strictVpnActive}
              onClick={() => set('vpnMultiNetworkPolicy', 'respect-vpn')}
              className={cn(
                'rounded-md px-2 py-1 text-[10.5px] font-medium transition',
                !bypassActive && !strictVpnActive ? 'bg-brand/12 text-brand' : 'text-muted hover:text-ink'
              )}
            >
              {g.mnPolicyRespect}
            </button>
            <button
              type="button"
              aria-pressed={strictVpnActive}
              onClick={() => set('vpnMultiNetworkPolicy', 'strict-vpn')}
              className={cn(
                'rounded-md px-2 py-1 text-[10.5px] font-medium transition',
                strictVpnActive ? 'bg-brand/12 text-brand' : 'text-muted hover:text-ink'
              )}
            >
              {g.mnPolicyStrict}
            </button>
            <button
              type="button"
              aria-pressed={bypassActive}
              onClick={() => set('vpnMultiNetworkPolicy', 'allow-direct-bypass')}
              className={cn(
                'rounded-md px-2 py-1 text-[10.5px] font-medium transition',
                bypassActive ? 'bg-warn/14 text-warn' : 'text-muted hover:text-ink'
              )}
            >
              {g.mnPolicyBypass}
            </button>
          </div>
        </div>

        {vpnStatus?.systemProxy.enabled ? (
          <p className="mt-2 text-[10.5px] text-muted" dir="auto">
            {g.mnSystemProxy.replace('{server}', vpnStatus.systemProxy.server || '')}
          </p>
        ) : null}

        {merged.multiNetwork && merged.proxy?.trim() ? (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-warn/30 bg-warn/8 px-2.5 py-2 text-[10.5px] leading-relaxed text-warn">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span>{g.mnGlobalProxyNote}</span>
          </div>
        ) : null}

        {!vpnLoading && isVpnRestricted && !bypassActive ? (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-brand/30 bg-brand/8 px-2.5 py-2 text-[10.5px] font-medium leading-relaxed text-brand">
            <ShieldCheck size={13} className="mt-0.5 shrink-0" />
            <span>{vpnState === 'unknown' ? g.mnVpnRouteUnknownNote : g.mnVpnBlockedNote}</span>
          </div>
        ) : null}

        {!vpnLoading && vpnState === 'split-tunnel' && !strictVpnActive && !bypassActive ? (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-brand/25 bg-brand/6 px-2.5 py-2 text-[10.5px] leading-relaxed text-muted">
            <ShieldCheck size={13} className="mt-0.5 shrink-0 text-brand" />
            <span>{g.mnVpnSplitNote}</span>
          </div>
        ) : null}

        {bypassActive ? (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-warn/30 bg-warn/8 px-2.5 py-2 text-[10.5px] leading-relaxed text-warn">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span>{g.mnVpnBypassWarn}</span>
          </div>
        ) : null}
      </div>

      {/* Collapsible Advanced Technical Controls */}
      <div className="rounded-lg border border-line/70 bg-elev/20">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-[11px] font-medium text-muted transition hover:text-ink"
        >
          <span className="flex items-center gap-1.5">
            {showAdvanced ? <ChevronDown size={13} /> : <ChevronRight size={13} className="rtl:rotate-180" />}
            <Cpu size={13} className="text-faint" />
            <span>{showAdvanced ? g.mnSimple : g.mnAdvanced}</span>
          </span>
          <span
            className={cn(
              'chip py-0! text-[9.5px]!',
              strictAvailable && strictMode
                ? 'border-ok/35! text-ok!'
                : 'border-warn/35! text-warn!'
            )}
            title={bindingInfo?.reason}
          >
            {strictAvailable && strictMode
              ? g.mnBindingActive.replace('{method}', bindingInfo.method)
              : g.mnBindingFallback}
          </span>
        </button>

        {showAdvanced ? (
          <div className="space-y-3 border-t border-line/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted">{g.mnBindingTitle}</span>
              <div className="flex items-center gap-1 rounded-lg border border-line bg-panel/40 p-0.5" role="group" aria-label={g.mnBindingTitle}>
                <button
                  type="button"
                  aria-pressed={strictMode}
                  onClick={() => set('networkBindingMode', 'strict')}
                  className={cn(
                    'rounded-md px-2 py-1 text-[10.5px] font-medium transition',
                    strictMode ? 'bg-brand/12 text-brand' : 'text-muted hover:text-ink'
                  )}
                >
                  {g.mnBindingStrict}
                </button>
                <button
                  type="button"
                  aria-pressed={!strictMode}
                  onClick={() => set('networkBindingMode', 'source-ip')}
                  className={cn(
                    'rounded-md px-2 py-1 text-[10.5px] font-medium transition',
                    !strictMode ? 'bg-brand/12 text-brand' : 'text-muted hover:text-ink'
                  )}
                >
                  {g.mnBindingSourceIp}
                </button>
              </div>
            </div>

            <div className="grid gap-2 border-t border-line/50 pt-2.5 sm:grid-cols-2">
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line/60 bg-panel/30 px-2.5 py-2">
                <input
                  type="checkbox"
                  checked={autoEnabled}
                  onChange={(e) => set('autoConcurrency', e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--c-brand)]"
                />
                <span className="min-w-0">
                  <span className="block text-[11px] font-medium text-ink">{g.mnAutoConcurrency}</span>
                  <span className="block text-[9.5px] leading-relaxed text-faint">
                    {g.mnAutoConcurrencyHint}
                  </span>
                </span>
              </label>
              <div className="flex items-start gap-2 rounded-lg border border-line/60 bg-panel/30 px-2.5 py-2">
                <input
                  type="checkbox"
                  checked={merged.phoneCooling === true}
                  onChange={(e) => set('phoneCooling', e.target.checked)}
                  aria-label={g.mnPhoneCooling}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--c-brand)]"
                />
                <div className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[11px] font-medium text-ink">{g.mnPhoneCooling}</span>
                    {merged.phoneCooling ? (
                      <input
                        type="number"
                        min={0.1}
                        max={120}
                        step={0.5}
                        value={phoneCoolDraft}
                        onFocus={() => setPhoneCoolFocused(true)}
                        onChange={(e) => {
                          const raw = e.target.value
                          setPhoneCoolDraft(raw)
                          const trimmed = raw.trim()
                          if (trimmed === '' || trimmed.endsWith('.')) return
                          const n = Number(trimmed)
                          if (Number.isFinite(n) && n >= 0.1) {
                            const mbps = Math.max(1, Math.min(1000, Math.round((n * MB) / BYTES_PER_MBIT)))
                            set('phoneCoolMbps', mbps)
                          }
                        }}
                        onBlur={() => {
                          setPhoneCoolFocused(false)
                          const trimmed = phoneCoolDraft.trim()
                          const n = Number(trimmed)
                          if (trimmed === '' || !Number.isFinite(n) || n < 0.1) {
                            setPhoneCoolDraft(String(coolMbsFromMbps(merged.phoneCoolMbps || 20)))
                          } else {
                            const mbps = Math.max(1, Math.min(1000, Math.round((n * MB) / BYTES_PER_MBIT)))
                            set('phoneCoolMbps', mbps)
                            setPhoneCoolDraft(String(coolMbsFromMbps(mbps)))
                          }
                        }}
                        aria-label={g.mnPhoneCoolMbps}
                        placeholder={g.mnPhoneCoolMbps}
                        className="field h-6 w-20 px-1.5 text-[10px] tabular"
                        dir="ltr"
                      />
                    ) : null}
                  </span>
                  <span className="block text-[9.5px] leading-relaxed text-faint">
                    {g.mnPhoneCoolingHint}
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Direct Adapters */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11.5px] font-semibold text-muted">{g.multiNetworkAdapters}</div>
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="btn btn-ghost h-7 px-2 text-[10.5px]"
          >
            <RefreshCw size={11} />
            {g.refreshAdapters}
          </button>
        </div>

        {physicalAdapters.length ? (
          <div className="mt-2 space-y-1.5">
            {physicalAdapters.map((adapter) => {
              const cfg = getDirectLaneConfig(adapter)
              const adapterStrict = strictMode && strictAvailable
              const isEditing = editingLaneId === cfg.id
              const isPhone = cfg.phone ?? adapter.isPhone === true
              return (
                <div
                  key={adapter.id}
                  className={cn(
                    'rounded-lg border px-3 py-2 transition',
                    cfg.enabled
                      ? 'border-brand/35 bg-brand/6'
                      : 'border-line bg-elev/20 text-muted'
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="checkbox"
                      checked={cfg.enabled}
                      onChange={() => upsertLane({ ...cfg, enabled: !cfg.enabled })}
                      aria-label={cfg.label || adapter.device}
                      className="h-3.5 w-3.5 accent-[var(--c-brand)]"
                    />
                    <span
                      className={cn(
                        'grid h-7 w-7 shrink-0 place-items-center rounded-md',
                        cfg.enabled ? 'bg-brand/12 text-brand' : 'bg-elev2 text-faint'
                      )}
                    >
                      <AdapterIcon kind={adapter.kind} isPhone={isPhone} />
                    </span>
                    <span className="min-w-0 flex-1">
                      {isEditing ? (
                        <span className="flex items-center gap-1">
                          <input
                            value={editingLabel}
                            onChange={(e) => setEditingLabel(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing) return
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                e.stopPropagation()
                                commitLabelEdit(cfg)
                              }
                              if (e.key === 'Escape') {
                                e.preventDefault()
                                e.stopPropagation()
                                setEditingLaneId(null)
                                setEditingLabel('')
                              }
                            }}
                            aria-label={g.mnEditLabel}
                            autoFocus
                            className="field h-6 w-full max-w-[200px] px-2 text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => commitLabelEdit(cfg)}
                            aria-label={g.mnSaveLabel}
                            className="icon-btn h-6 w-6 text-ok"
                          >
                            <Check size={12} />
                          </button>
                        </span>
                      ) : (
                        <span className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-medium text-ink">
                          <span className="truncate"><bdi>{cfg.label || adapter.device}</bdi></span>
                          {cfg.label && cfg.label !== adapter.device ? (
                            <span className="text-[9.5px] font-normal text-faint">(<bdi>{adapter.device}</bdi>)</span>
                          ) : null}
                          {adapter.ssid ? (
                            <span className="chip border-brand/30! py-0! text-[9.5px]! text-brand!">
                              {g.mnWifiNetwork}: <bdi>{adapter.ssid}</bdi>
                            </span>
                          ) : null}
                          <span
                            className={cn(
                              'chip py-0! text-[9.5px]!',
                              adapterStrict && 'border-ok/30! text-ok!'
                            )}
                          >
                            {adapterStrict
                              ? t.detail.laneBinding['os-bound']
                              : t.detail.laneBinding['source-ip']}
                          </span>
                          {adapter.kind === 'cellular' ? (
                            <span className="chip border-brand/25! py-0! text-[9.5px]! text-brand!">
                              {g.mnSimLabel}
                            </span>
                          ) : isPhone ? (
                            <span className="chip border-brand/25! py-0! text-[9.5px]! text-brand!">
                              {adapter.kind === 'usb' ? g.mnUsbTether : t.detail.lanePhone}
                            </span>
                          ) : null}
                          {adapter.hasGateway === false ? (
                            <span className="chip border-warn/35! py-0! text-[9.5px]! text-warn!">
                              {g.mnNoGateway}
                            </span>
                          ) : null}
                          {adapter.sameSubnetCollision ? (
                            <span className="chip border-warn/35! py-0! text-[9.5px]! text-warn!">
                              {g.mnSameSubnet}
                            </span>
                          ) : null}
                        </span>
                      )}
                      {adapter.modelName || adapter.description ? (
                        <span
                          className="block truncate text-[10px] text-muted"
                          title={adapter.description || adapter.modelName}
                          dir="ltr"
                        >
                          {adapter.modelName ||
                            friendlyAdapterDescription(adapter.description, adapter.kind, isPhone)}
                        </span>
                      ) : null}
                      <span className="block font-mono text-[10px] text-faint" dir="ltr">
                        {adapter.address}
                        {adapter.subnet ? ` (${adapter.subnet})` : ''}
                        {adapter.interfaceIndex ? ` #${adapter.interfaceIndex}` : ''}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingLaneId(cfg.id)
                        setEditingLabel(cfg.label || adapter.device)
                      }}
                      aria-label={g.mnEditLabel}
                      className="icon-btn h-7 w-7 text-muted"
                    >
                      <Pencil size={11} />
                    </button>
                    <label className="flex cursor-pointer items-center gap-1.5 text-[10.5px] text-muted">
                      <input
                        type="checkbox"
                        checked={isPhone}
                        onChange={() => upsertLane({ ...cfg, phone: !isPhone })}
                        className="h-3 w-3 accent-[var(--c-brand)]"
                      />
                      <span>{g.mnPhoneLabel}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5 text-[10.5px] text-muted">
                      <input
                        type="checkbox"
                        checked={cfg.metered}
                        onChange={() => upsertLane({ ...cfg, metered: !cfg.metered })}
                        className="h-3 w-3 accent-[var(--c-brand)]"
                      />
                      <span>{g.mnMetered}</span>
                    </label>
                    <DecimalLimitInput
                      valueBytes={cfg.maxSpeedBps}
                      factor={MB}
                      placeholder={g.mnSpeedCap}
                      className="field h-7 w-24 px-2 text-[10.5px] tabular"
                      onCommit={(bps) => upsertLane({ ...cfg, maxSpeedBps: bps })}
                    />
                    {cfg.metered ? (
                      <DecimalLimitInput
                        valueBytes={cfg.maxBytesPerTask}
                        factor={MB}
                        placeholder={g.mnTaskCap}
                        className="field h-7 w-28 px-2 text-[10.5px] tabular"
                        onCommit={(bytes) => upsertLane({ ...cfg, maxBytesPerTask: bytes })}
                      />
                    ) : null}
                  </div>
                  <LaneLimitsRow
                    t={t}
                    lane={cfg}
                    usageRecord={merged.laneUsage?.[cfg.id]}
                    onChange={upsertLane}
                    onResetUsage={resetLaneUsage}
                  />
                </div>
              )
            })}
          </div>
        ) : (
          <p className="mt-2 text-[10.5px] leading-relaxed text-faint">{g.multiNetworkNone}</p>
        )}
        <p className="mt-2 text-[10px] leading-relaxed text-faint">{g.mnDirectNote}</p>
      </div>

      {/* Proxy Lanes */}
      <div className="border-t border-line/60 pt-3">
        <div className="text-[11.5px] font-semibold text-muted">{g.mnProxyLanes}</div>
        <p className="mt-0.5 text-[10px] leading-relaxed text-faint">{g.mnProxyLanesHint}</p>

        {proxyLanes.length > 0 ? (
          <div className="mt-2 space-y-1.5">
            {proxyLanes.map((lane) => {
              const endpoint = proxyLaneLabel(lane.proxyUrl || '')
              const isEditing = editingLaneId === lane.id
              return (
                <div
                  key={lane.id}
                  className={cn(
                    'rounded-lg border px-3 py-2',
                    lane.enabled ? 'border-brand/35 bg-brand/6' : 'border-line bg-elev/20 text-muted'
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    checked={lane.enabled}
                    onChange={() => upsertLane({ ...lane, enabled: !lane.enabled })}
                    aria-label={lane.label}
                    className="h-3.5 w-3.5 accent-[var(--c-brand)]"
                  />
                  <span
                    className={cn(
                      'grid h-7 w-7 shrink-0 place-items-center rounded-md',
                      lane.enabled ? 'bg-brand/12 text-brand' : 'bg-elev2 text-faint'
                    )}
                  >
                    <AdapterIcon kind="proxy" />
                  </span>
                  <span className="min-w-0 flex-1">
                    {isEditing ? (
                      <span className="flex flex-col gap-1">
                        <span className="flex items-center gap-1">
                          <input
                            value={editingLabel}
                            onChange={(e) => setEditingLabel(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing) return
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                e.stopPropagation()
                                commitLabelEdit(lane)
                              }
                              if (e.key === 'Escape') {
                                e.preventDefault()
                                e.stopPropagation()
                                setEditingLaneId(null)
                                setEditingLabel('')
                                setEditingProxyUrl('')
                              }
                            }}
                            placeholder={g.mnProxyLabelPlaceholder}
                            aria-label={g.mnProxyLabelPlaceholder}
                            autoFocus
                            className="field h-6 w-full max-w-[200px] px-2 text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => commitLabelEdit(lane)}
                            aria-label={g.mnSaveLabel}
                            className="icon-btn h-6 w-6 text-ok"
                          >
                            <Check size={12} />
                          </button>
                        </span>
                        <input
                          value={editingProxyUrl}
                          onChange={(e) => setEditingProxyUrl(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing) return
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              e.stopPropagation()
                              commitLabelEdit(lane)
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              e.stopPropagation()
                              setEditingLaneId(null)
                              setEditingLabel('')
                              setEditingProxyUrl('')
                            }
                          }}
                          placeholder={g.mnProxyUrlPlaceholder}
                          aria-label={g.mnProxyUrlPlaceholder}
                          className="field h-6 w-full max-w-[300px] px-2 font-mono text-[10.5px]"
                          dir="ltr"
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </span>
                    ) : (
                      <>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[11.5px] font-medium text-ink">
                            <bdi>{lane.label}</bdi>
                          </span>
                          <span className="chip py-0! text-[9.5px]!">
                            {t.detail.laneBinding['proxy-tunnel']}
                          </span>
                        </span>
                        <span className="block truncate font-mono text-[10px] text-faint" dir="ltr">
                          {endpoint}
                        </span>
                      </>
                    )}
                  </span>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[10.5px] text-muted">
                    <input
                      type="checkbox"
                      checked={lane.metered}
                      onChange={() => upsertLane({ ...lane, metered: !lane.metered })}
                      className="h-3 w-3 accent-[var(--c-brand)]"
                    />
                    <span>{g.mnMetered}</span>
                  </label>
                  <DecimalLimitInput
                    valueBytes={lane.maxSpeedBps}
                    factor={MB}
                    placeholder={g.mnSpeedCap}
                    className="field h-7 w-24 px-2 text-[10.5px] tabular"
                    onCommit={(bps) => upsertLane({ ...lane, maxSpeedBps: bps })}
                  />
                  {lane.metered ? (
                    <DecimalLimitInput
                      valueBytes={lane.maxBytesPerTask}
                      factor={MB}
                      placeholder={g.mnTaskCap}
                      className="field h-7 w-28 px-2 text-[10.5px] tabular"
                      onCommit={(bytes) => upsertLane({ ...lane, maxBytesPerTask: bytes })}
                    />
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingLaneId(lane.id)
                      setEditingLabel(lane.label)
                      setEditingProxyUrl(lane.proxyUrl || '')
                    }}
                    aria-label={g.mnEditLabel}
                    className="icon-btn h-7 w-7 text-muted"
                  >
                    <Pencil size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={() => duplicateLane(lane)}
                    aria-label={g.mnDuplicateLane}
                    className="icon-btn h-7 w-7 text-muted"
                  >
                    <Copy size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeLane(lane.id)}
                    aria-label={g.mnRemoveLane}
                    className="icon-btn h-7 w-7 text-bad"
                  >
                    <Trash2 size={12} />
                  </button>
                  </div>
                  <LaneLimitsRow
                    t={t}
                    lane={lane}
                    usageRecord={merged.laneUsage?.[lane.id]}
                    onChange={upsertLane}
                    onResetUsage={resetLaneUsage}
                  />
                </div>
              )
            })}
          </div>
        ) : null}

        <div className="mt-2 grid gap-1.5 sm:grid-cols-[160px_1fr_auto]">
          <input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder={g.mnProxyLabelPlaceholder}
            aria-label={g.mnProxyLabelPlaceholder}
            className="field h-8 px-2.5 text-[11px]"
          />
          <input
            value={newProxyUrl}
            onChange={(e) => setNewProxyUrl(e.target.value)}
            placeholder={g.mnProxyUrlPlaceholder}
            aria-label={g.mnProxyUrlPlaceholder}
            className={cn(
              'field h-8 px-2.5 font-mono text-[11px]',
              newProxyUrl.trim() && !parsedNewProxy.ok && 'border-bad/60'
            )}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            onClick={addProxyLane}
            disabled={!newProxyUrl.trim() || !parsedNewProxy.ok}
            className="btn btn-soft h-8 px-3 text-[11px] disabled:opacity-40"
          >
            <Plus size={12} />
            {g.mnAddLane}
          </button>
        </div>
      </div>

      {/* Opt-in Test Lanes (no background ping) */}
      <div className="border-t border-line/60 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={customTestUrl}
            onChange={(e) => setCustomTestUrl(e.target.value)}
            placeholder={g.mnTestUrlPlaceholder}
            aria-label={g.mnTestUrlPlaceholder}
            className="field h-7 min-w-[180px] flex-1 px-2 font-mono text-[10.5px]"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            onClick={() => void runTest()}
            disabled={testing}
            className="btn btn-ghost h-7 shrink-0 px-2.5 text-[11px]"
          >
            {testing ? <Loader2 size={11} className="animate-spin" /> : <Activity size={11} />}
            {testing ? g.mnTesting : g.mnTestLanes}
          </button>
        </div>
        <p className="mt-1.5 text-[10px] leading-relaxed text-faint">
          {(() => {
            const raw = customTestUrl.trim()
            if (!raw) return g.mnTestNote
            let host = raw
            try {
              host = new URL(raw).host
            } catch {
              /* show raw input until validated */
            }
            return g.mnCustomTestNote.replace('{host}', host)
          })()}
        </p>
        <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg border border-line/60 bg-panel/30 px-2.5 py-2">
          <input
            type="checkbox"
            checked={merged.showIspNames === true}
            onChange={(e) => set('showIspNames', e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--c-brand)]"
          />
          <span className="min-w-0">
            <span className="block text-[11px] font-medium text-ink">{g.mnShowIspNames}</span>
            <span className="block text-[9.5px] leading-relaxed text-faint">
              {g.mnShowIspNamesHint}
            </span>
          </span>
        </label>
        {visibleTestResult ? (
          <div className="mt-2 rounded-lg border border-line/70 bg-panel/40 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span
                className={cn(
                  'chip py-0! text-[10px]!',
                  visibleTestResult.verdict === 'distinct-egress' && 'border-ok/35! text-ok!',
                  visibleTestResult.verdict === 'possible-shared-wan' && 'border-warn/35! text-warn!',
                  visibleTestResult.verdict === 'failed' && 'border-bad/35! text-bad!'
                )}
              >
                {g.mnTestVerdicts[visibleTestResult.verdict]}
              </span>
            </div>
            <div className="mt-2 space-y-1">
              {visibleTestResult.entries.map((entry) => (
                <div
                  key={entry.laneId}
                  className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium text-ink"><bdi>{entry.label}</bdi></span>
                    {merged.showIspNames === true && entry.ispName ? (
                      <span className="chip border-brand/30! py-0! text-[9px]! text-brand!">
                        <bdi>{entry.ispName}</bdi>
                      </span>
                    ) : null}
                    {entry.bindingMode ? (
                      <span className="chip py-0! text-[9px]!">
                        {t.detail.laneBinding[entry.bindingMode]}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className="flex shrink-0 items-center gap-2 font-mono text-[10px] text-muted tabular"
                    dir="ltr"
                  >
                    {entry.ok ? (
                      <>
                        <span>{entry.egressIp || g.mnTestReachable}</span>
                        {entry.endpoint ? <span className="text-faint">{entry.endpoint}</span> : null}
                        <span className="text-faint">{entry.latencyMs} ms</span>
                      </>
                    ) : (
                      <span className="text-bad">{entry.error || g.mnTestVerdicts.failed}</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
