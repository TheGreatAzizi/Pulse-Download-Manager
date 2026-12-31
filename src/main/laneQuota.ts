import type { LaneQuotaPeriod, LaneUsageRecord, NetworkLane } from '@shared/types'
import { isLaneOffPeak } from '@shared/network'

/**
 * Shared persistent per-lane data usage & quota ledger (zero I/O, zero globals).
 *
 * Unlike `ByteBudget` (which tracks one download's `maxBytesPerTask`), `LaneQuotaLedger`
 * tracks cumulative bytes across ALL downloads and sessions, automatically rolling over
 * local daily (`YYYY-MM-DD`) and monthly (`YYYY-MM`) counters. Reservations prevent
 * concurrent downloads sharing a capped tether (e.g. 80 GB phone plan) from overshooting.
 */

export const DEFAULT_QUOTA_PERIOD: LaneQuotaPeriod = 'monthly'

export function normalizeQuotaPeriod(raw: unknown): LaneQuotaPeriod {
  return raw === 'daily' || raw === 'weekly' || raw === 'monthly' ? raw : DEFAULT_QUOTA_PERIOD
}

export function localDayKey(now = Date.now()): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Local calendar week key: YYYY-MM-DD of the Monday (00:00 local) starting the week containing `now`. */
export function localWeekKey(now = Date.now()): string {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  const offset = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - offset)
  return localDayKey(d.getTime())
}

/** Next local weekly reset date string (`YYYY-MM-DD`, upcoming Monday) for display in Settings. */
export function nextWeeklyResetDate(now = Date.now()): string {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  const offset = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - offset + 7)
  return localDayKey(d.getTime())
}

export function normalizeResetDay(raw: unknown): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 31 ? raw : 1
}

function daysInMonth(year: number, monthZeroIdx: number): number {
  return new Date(year, monthZeroIdx + 1, 0).getDate()
}

function clampResetDay(year: number, monthZeroIdx: number, resetDay: number): number {
  return Math.min(normalizeResetDay(resetDay), daysInMonth(year, monthZeroIdx))
}

export function localMonthKey(now = Date.now()): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/**
 * Billing cycle key for a monthly lane quota:
 * - `resetDay === 1` -> `YYYY-MM` (100% compatible with legacy records).
 * - `resetDay > 1` -> `YYYY-MM-DD` start date of the active cycle, clamping short months.
 */
export function localBillingCycleKey(now = Date.now(), resetDay = 1): string {
  const dayOpt = normalizeResetDay(resetDay)
  if (dayOpt === 1) return localMonthKey(now)
  const d = new Date(now)
  let year = d.getFullYear()
  let month = d.getMonth()
  const anchor = clampResetDay(year, month, dayOpt)
  if (d.getDate() < anchor) {
    month -= 1
    if (month < 0) {
      month = 11
      year -= 1
    }
  }
  const startDay = clampResetDay(year, month, dayOpt)
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(startDay).padStart(2, '0')}`
}

/** Next local reset date string (`YYYY-MM-DD`) for display in Settings. */
export function nextBillingResetDate(now = Date.now(), resetDay = 1): string {
  const d = new Date(now)
  let year = d.getFullYear()
  let month = d.getMonth()
  const dayOpt = normalizeResetDay(resetDay)
  const anchorThisMonth = clampResetDay(year, month, dayOpt)
  if (d.getDate() >= anchorThisMonth) {
    month += 1
    if (month > 11) {
      month = 0
      year += 1
    }
  }
  const nextDay = clampResetDay(year, month, dayOpt)
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`
}

function emptyRecord(now = Date.now()): LaneUsageRecord {
  return {
    total: 0,
    daily: 0,
    dailyKey: localDayKey(now),
    weekly: 0,
    weeklyKey: localWeekKey(now),
    monthly: 0,
    monthlyKey: localMonthKey(now)
  }
}

function parseCycleStart(key: string): { year: number; month: number; day: number; ts: number } | null {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(key.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2]) - 1
  const day = m[3] ? Number(m[3]) : 1
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 0 || month > 11) return null
  const clampedDay = Math.min(Math.max(1, day), daysInMonth(year, month))
  const ts = new Date(year, month, clampedDay, 0, 0, 0, 0).getTime()
  return { year, month, day: clampedDay, ts }
}

/**
 * True when `now` falls strictly inside the billing cycle started by `prevMonthlyKey`
 * (calendar-month aware for 28/29-day February and 30-day months).
 */
function isWithinActiveCycle(prevMonthlyKey: string, prevResetDay: number, now: number): boolean {
  const start = parseCycleStart(prevMonthlyKey)
  if (!start) return false
  let endYear = start.year
  let endMonth = start.month + 1
  if (endMonth > 11) {
    endMonth = 0
    endYear += 1
  }
  const endDay = clampResetDay(endYear, endMonth, prevResetDay)
  const endTs = new Date(endYear, endMonth, endDay, 0, 0, 0, 0).getTime()
  return now >= start.ts && now < endTs
}

export function normalizeLaneUsage(raw: unknown, now = Date.now()): Record<string, LaneUsageRecord> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const day = localDayKey(now)
  const week = localWeekKey(now)
  const month = localMonthKey(now)
  const out: Record<string, LaneUsageRecord> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const id = key.trim()
    if (!id || !val || typeof val !== 'object') continue
    const rec = val as Partial<LaneUsageRecord>
    const safeNum = (n: unknown): number =>
      typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
    const rawDailyKey = typeof rec.dailyKey === 'string' ? rec.dailyKey.trim() : ''
    const validDailyKey = /^\d{4}-\d{2}-\d{2}$/.test(rawDailyKey)
    const dailyKey = validDailyKey ? rawDailyKey : day
    const dailySkewedFuture = validDailyKey && day < rawDailyKey
    const dailyActive = validDailyKey && (rawDailyKey === day || dailySkewedFuture)
    const rawWeeklyKey = typeof rec.weeklyKey === 'string' ? rec.weeklyKey.trim() : ''
    const validWeeklyKey = /^\d{4}-\d{2}-\d{2}$/.test(rawWeeklyKey)
    const weeklyKey = validWeeklyKey ? rawWeeklyKey : week
    const weeklySkewedFuture = validWeeklyKey && week < rawWeeklyKey
    const weeklyActive = validWeeklyKey && (rawWeeklyKey === week || weeklySkewedFuture)
    const rawMonthlyKey = typeof rec.monthlyKey === 'string' ? rec.monthlyKey.trim() : ''
    const isCustomCycle = /^\d{4}-\d{2}-\d{2}$/.test(rawMonthlyKey)
    const monthlyResetDay =
      typeof rec.monthlyResetDay === 'number' &&
      Number.isInteger(rec.monthlyResetDay) &&
      rec.monthlyResetDay >= 1 &&
      rec.monthlyResetDay <= 31
        ? rec.monthlyResetDay
        : undefined
    const inferredDay = normalizeResetDay(
      monthlyResetDay ?? (isCustomCycle ? Number(rawMonthlyKey.slice(8, 10)) : 1)
    )
    const cycleKey = localBillingCycleKey(now, inferredDay)
    const existingStart = parseCycleStart(rawMonthlyKey)
    const expectedStart = parseCycleStart(cycleKey)
    const monthlySkewedFuture =
      !!existingStart && !!expectedStart && expectedStart.ts < existingStart.ts
    const customStillActive =
      isCustomCycle &&
      (rawMonthlyKey === cycleKey || isWithinActiveCycle(rawMonthlyKey, inferredDay, now))
    const monthlyKey = isCustomCycle
      ? customStillActive || monthlySkewedFuture
        ? rawMonthlyKey
        : cycleKey
      : existingStart
        ? rawMonthlyKey
        : month
    const monthlyActive = isCustomCycle
      ? customStillActive || monthlySkewedFuture
      : !!existingStart && (rawMonthlyKey === month || monthlySkewedFuture)
    const offPeakTotal = safeNum(rec.offPeakTotal)
    const offPeakDaily = dailyActive ? safeNum(rec.offPeakDaily) : 0
    const offPeakWeekly = weeklyActive ? safeNum(rec.offPeakWeekly) : 0
    const offPeakMonthly = monthlyActive ? safeNum(rec.offPeakMonthly) : 0
    out[id] = {
      total: safeNum(rec.total),
      daily: dailyActive ? safeNum(rec.daily) : 0,
      dailyKey: dailySkewedFuture ? dailyKey : day,
      weekly: weeklyActive ? safeNum(rec.weekly) : 0,
      weeklyKey: weeklySkewedFuture ? weeklyKey : week,
      monthly: monthlyActive ? safeNum(rec.monthly) : 0,
      monthlyKey: monthlyActive ? monthlyKey : cycleKey,
      ...(monthlyResetDay ? { monthlyResetDay } : {}),
      ...(offPeakTotal > 0 ? { offPeakTotal } : {}),
      ...(offPeakDaily > 0 ? { offPeakDaily } : {}),
      ...(offPeakWeekly > 0 ? { offPeakWeekly } : {}),
      ...(offPeakMonthly > 0 ? { offPeakMonthly } : {})
    }
  }
  return out
}

export function usageForPeriod(
  rec: LaneUsageRecord | undefined,
  period: LaneQuotaPeriod,
  now = Date.now(),
  resetDay = 1
): number {
  if (!rec) return 0
  if (period === 'daily') return rec.dailyKey === localDayKey(now) ? rec.daily : 0
  if (period === 'weekly') return rec.weeklyKey === localWeekKey(now) ? (rec.weekly ?? 0) : 0
  const normDay = normalizeResetDay(resetDay)
  const cycleKey = localBillingCycleKey(now, normDay)
  if (rec.monthlyKey === cycleKey) return rec.monthly
  // If the user changed resetDay while the previous cycle was still open, keep its usage.
  // Calendar-aware end check ensures a completed 28-day February cycle never leaks into March.
  const inferredDay =
    rec.monthlyResetDay ??
    (rec.monthlyKey.length === 10 ? Number(rec.monthlyKey.slice(8, 10)) : 1)
  const prevResetDay = normalizeResetDay(inferredDay)
  if (
    (prevResetDay !== normDay || rec.monthlyKey.length !== cycleKey.length) &&
    isWithinActiveCycle(rec.monthlyKey, prevResetDay, now)
  ) {
    return rec.monthly
  }
  return 0
}

function safeLimit(raw: number | undefined): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0
}

export class LaneQuotaLedger {
  private committed = new Map<string, LaneUsageRecord>()
  private inFlight = new Map<string, number>()
  private dirty = false

  constructor(initial?: Record<string, LaneUsageRecord>, now = Date.now()) {
    if (initial) this.load(initial, now)
  }

  load(raw: Record<string, LaneUsageRecord> | undefined, now = Date.now()): void {
    if (this.inFlight.size !== 0) {
      throw new Error('Cannot replace quota state with outstanding reservations')
    }
    this.committed.clear()
    const normalized = normalizeLaneUsage(raw, now)
    for (const [id, rec] of Object.entries(normalized)) {
      this.committed.set(id, rec)
    }
    this.dirty = false
  }

  /** Commit a billing reset-day change immediately so next reset never depends on a later settle(). */
  setBillingResetDay(laneId: string, resetDay: number, at = Date.now()): void {
    this.ensure(laneId, at, resetDay)
  }

  private ensure(
    laneId: string,
    now = Date.now(),
    resetDay = 1
  ): { rec: LaneUsageRecord; applyDaily: boolean; applyWeekly: boolean; applyMonthly: boolean } {
    const day = localDayKey(now)
    const week = localWeekKey(now)
    const normDay = normalizeResetDay(resetDay)
    const cycleKey = localBillingCycleKey(now, normDay)
    let rec = this.committed.get(laneId)
    if (!rec) {
      rec = {
        ...emptyRecord(now),
        monthlyKey: cycleKey,
        ...(normDay > 1 ? { monthlyResetDay: normDay } : {})
      }
      this.committed.set(laneId, rec)
      return { rec, applyDaily: true, applyWeekly: true, applyMonthly: true }
    }
    let applyDaily = true
    if (day > rec.dailyKey) {
      rec.daily = 0
      rec.offPeakDaily = 0
      rec.dailyKey = day
      this.dirty = true
    } else if (day < rec.dailyKey) {
      // Late callback or backward clock skew must never rewind or zero today's counter.
      applyDaily = false
    }
    let applyWeekly = true
    if (!rec.weeklyKey || week > rec.weeklyKey) {
      rec.weekly = 0
      rec.offPeakWeekly = 0
      rec.weeklyKey = week
      this.dirty = true
    } else if (week < rec.weeklyKey) {
      // Late callback or backward clock skew must never rewind or zero the active week.
      applyWeekly = false
    }
    let applyMonthly = true
    if (rec.monthlyKey !== cycleKey) {
      // Preserve in-progress usage when the user changes resetDay inside an open billing cycle.
      // Calendar-aware cycle boundary clears completed 28-day February cycles immediately.
      const inferredPrevDay =
        rec.monthlyResetDay ??
        (rec.monthlyKey.length === 10 ? Number(rec.monthlyKey.slice(8, 10)) : 1)
      const prevDay = normalizeResetDay(inferredPrevDay)
      const userChangedResetDay =
        prevDay !== normDay ||
        (rec.monthlyKey.length === 7 && cycleKey.length === 10) ||
        (rec.monthlyKey.length === 10 && cycleKey.length === 7)
      const existingStart = parseCycleStart(rec.monthlyKey)
      const incomingStart = parseCycleStart(cycleKey)
      if (userChangedResetDay && isWithinActiveCycle(rec.monthlyKey, prevDay, now)) {
        rec.monthlyKey = cycleKey
        rec.monthlyResetDay = normDay > 1 ? normDay : undefined
        this.dirty = true
      } else if (
        !userChangedResetDay &&
        existingStart &&
        incomingStart &&
        incomingStart.ts < existingStart.ts
      ) {
        // Stale event from a previous billing cycle must not overwrite the current cycle.
        applyMonthly = false
      } else {
        rec.monthly = 0
        rec.offPeakMonthly = 0
        rec.monthlyKey = cycleKey
        rec.monthlyResetDay = normDay > 1 ? normDay : undefined
        this.dirty = true
      }
    } else if (normDay > 1 && rec.monthlyResetDay !== normDay) {
      rec.monthlyResetDay = normDay
      this.dirty = true
    }
    return { rec, applyDaily, applyWeekly, applyMonthly }
  }

  used(
    laneId: string,
    period: LaneQuotaPeriod = DEFAULT_QUOTA_PERIOD,
    now = Date.now(),
    resetDay = 1
  ): number {
    return usageForPeriod(this.committed.get(laneId), period, now, resetDay)
  }

  reservedOf(laneId: string): number {
    return this.inFlight.get(laneId) ?? 0
  }

  remaining(
    lane: Pick<
      NetworkLane,
      | 'id'
      | 'quotaLimitBytes'
      | 'quotaPeriod'
      | 'quotaResetDay'
      | 'quotaOffPeakEnabled'
      | 'quotaOffPeakStart'
      | 'quotaOffPeakEnd'
    >,
    now = Date.now()
  ): number {
    const limit = safeLimit(lane.quotaLimitBytes)
    if (limit <= 0) return Infinity
    if (isLaneOffPeak(lane, now)) return Infinity
    const period = normalizeQuotaPeriod(lane.quotaPeriod)
    const used = this.used(lane.id, period, now, normalizeResetDay(lane.quotaResetDay))
    const inflight = this.reservedOf(lane.id)
    return Math.max(0, limit - used - inflight)
  }

  isReached(
    lane: Pick<
      NetworkLane,
      | 'id'
      | 'quotaLimitBytes'
      | 'quotaPeriod'
      | 'quotaResetDay'
      | 'quotaOffPeakEnabled'
      | 'quotaOffPeakStart'
      | 'quotaOffPeakEnd'
    >,
    now = Date.now()
  ): boolean {
    const limit = safeLimit(lane.quotaLimitBytes)
    if (limit <= 0) return false
    if (isLaneOffPeak(lane, now)) return false
    return this.remaining(lane, now) <= 0
  }

  /** Atomically reserve up to `wanted` bytes against a lane's persistent quota (0 when off-peak free). */
  reserve(
    lane: Pick<
      NetworkLane,
      | 'id'
      | 'quotaLimitBytes'
      | 'quotaPeriod'
      | 'quotaResetDay'
      | 'quotaOffPeakEnabled'
      | 'quotaOffPeakStart'
      | 'quotaOffPeakEnd'
    >,
    wanted: number,
    now = Date.now()
  ): number {
    const limit = safeLimit(lane.quotaLimitBytes)
    if (limit <= 0 || wanted <= 0) return 0
    if (isLaneOffPeak(lane, now)) return 0
    const grant = Math.min(wanted, this.remaining(lane, now))
    if (grant <= 0) return 0
    this.inFlight.set(lane.id, this.reservedOf(lane.id) + grant)
    return grant
  }

  /**
   * Release reservation and record actual bytes downloaded on `laneId` (even when uncapped).
   * When `offPeak === true`, bytes are tracked separately in `offPeak*` counters and do NOT
   * count against the lane's paid quota limit.
   */
  settle(
    laneId: string,
    reservedBytes: number,
    actualBytes: number,
    now = Date.now(),
    resetDay = 1,
    offPeak = false
  ): void {
    if (reservedBytes > 0) {
      const next = Math.max(0, this.reservedOf(laneId) - reservedBytes)
      if (next > 0) this.inFlight.set(laneId, next)
      else this.inFlight.delete(laneId)
    }
    if (actualBytes > 0) {
      const { rec, applyDaily, applyWeekly, applyMonthly } = this.ensure(laneId, now, resetDay)
      if (offPeak) {
        rec.offPeakTotal = (rec.offPeakTotal ?? 0) + actualBytes
        if (applyDaily) rec.offPeakDaily = (rec.offPeakDaily ?? 0) + actualBytes
        if (applyWeekly) rec.offPeakWeekly = (rec.offPeakWeekly ?? 0) + actualBytes
        if (applyMonthly) rec.offPeakMonthly = (rec.offPeakMonthly ?? 0) + actualBytes
      } else {
        rec.total += actualBytes
        if (applyDaily) rec.daily += actualBytes
        if (applyWeekly) rec.weekly = (rec.weekly ?? 0) + actualBytes
        if (applyMonthly) rec.monthly += actualBytes
      }
      this.dirty = true
    }
  }

  /** Record mid-stream bytes directly (used when crossing an off-peak boundary mid-chunk). */
  recordDirect(
    laneId: string,
    bytes: number,
    now = Date.now(),
    resetDay = 1,
    offPeak = false
  ): void {
    if (bytes <= 0) return
    this.settle(laneId, 0, bytes, now, resetDay, offPeak)
  }

  /** Reset recorded usage for a single quota period (`daily`, `weekly`, or `monthly`). */
  reset(laneId: string, period: LaneQuotaPeriod = 'monthly', now = Date.now(), resetDay = 1): void {
    const { rec } = this.ensure(laneId, now, resetDay)
    if (period === 'daily') {
      rec.daily = 0
      rec.offPeakDaily = 0
    } else if (period === 'weekly') {
      rec.weekly = 0
      rec.offPeakWeekly = 0
    } else {
      rec.monthly = 0
      rec.offPeakMonthly = 0
    }
    this.dirty = true
  }

  isDirty(): boolean {
    return this.dirty
  }

  clearDirty(): void {
    this.dirty = false
  }

  snapshot(now = Date.now()): Record<string, LaneUsageRecord> {
    const day = localDayKey(now)
    const week = localWeekKey(now)
    const month = localMonthKey(now)
    const out: Record<string, LaneUsageRecord> = {}
    for (const [id, rec] of this.committed.entries()) {
      const isCustomCycle = /^\d{4}-\d{2}-\d{2}$/.test(rec.monthlyKey)
      const resetDay = normalizeResetDay(
        rec.monthlyResetDay ?? (isCustomCycle ? Number(rec.monthlyKey.slice(8, 10)) : 1)
      )
      const expectedKey = isCustomCycle ? localBillingCycleKey(now, resetDay) : month
      const existingStart = parseCycleStart(rec.monthlyKey)
      const expectedStart = parseCycleStart(expectedKey)
      const monthlySkewedFuture =
        !!existingStart && !!expectedStart && expectedStart.ts < existingStart.ts
      const active =
        rec.monthlyKey === expectedKey ||
        monthlySkewedFuture ||
        (isCustomCycle && isWithinActiveCycle(rec.monthlyKey, resetDay, now))
      const dailySkewedFuture = day < rec.dailyKey
      const dailyActive = rec.dailyKey === day || dailySkewedFuture
      const validWeeklyKey = typeof rec.weeklyKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rec.weeklyKey)
      const weeklySkewedFuture = validWeeklyKey && week < rec.weeklyKey!
      const weeklyActive = validWeeklyKey && (rec.weeklyKey === week || weeklySkewedFuture)
      const offPeakTotal = rec.offPeakTotal ?? 0
      const offPeakDaily = dailyActive ? (rec.offPeakDaily ?? 0) : 0
      const offPeakWeekly = weeklyActive ? (rec.offPeakWeekly ?? 0) : 0
      const offPeakMonthly = active ? (rec.offPeakMonthly ?? 0) : 0
      out[id] = {
        total: rec.total,
        daily: dailyActive ? rec.daily : 0,
        dailyKey: dailySkewedFuture ? rec.dailyKey : day,
        weekly: weeklyActive ? (rec.weekly ?? 0) : 0,
        weeklyKey: weeklySkewedFuture ? rec.weeklyKey! : week,
        monthly: active ? rec.monthly : 0,
        monthlyKey: active ? rec.monthlyKey : expectedKey,
        ...(rec.monthlyResetDay ? { monthlyResetDay: rec.monthlyResetDay } : {}),
        ...(offPeakTotal > 0 ? { offPeakTotal } : {}),
        ...(offPeakDaily > 0 ? { offPeakDaily } : {}),
        ...(offPeakWeekly > 0 ? { offPeakWeekly } : {}),
        ...(offPeakMonthly > 0 ? { offPeakMonthly } : {})
      }
    }
    return out
  }
}
