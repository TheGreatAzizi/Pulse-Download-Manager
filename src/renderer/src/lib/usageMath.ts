import type { UsageAmount, UsageHour } from '@shared/types'

/**
 * Pure range-scoped helpers for UsagePage (no React/DOM imports so unit tests run directly).
 */

export const DEFAULT_USAGE_RETENTION_DAYS = 366

/** Normalize a snapshot retention window in days, falling back to `DEFAULT_USAGE_RETENTION_DAYS`. */
export function resolveUsageRetentionDays(retentionDays?: number): number {
  return typeof retentionDays === 'number' && Number.isFinite(retentionDays) && retentionDays >= 1
    ? Math.floor(retentionDays)
    : DEFAULT_USAGE_RETENTION_DAYS
}

/** Compute YYYY-MM-DD lower bound for the custom date picker using DST-safe calendar arithmetic. */
export function customRangeMinDate(now: number, retentionDays?: number): string {
  const days = resolveUsageRetentionDays(retentionDays)
  const anchor = new Date(now)
  const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - (days - 1))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** DST-safe inclusive calendar day count between two timestamps in local time. */
export function calendarDaySpan(startTs: number, endTs: number): number {
  const s = new Date(startTs)
  const e = new Date(endTs)
  const startUtc = Date.UTC(s.getFullYear(), s.getMonth(), s.getDate())
  const endUtc = Date.UTC(e.getFullYear(), e.getMonth(), e.getDate())
  return Math.max(1, Math.round((endUtc - startUtc) / 86_400_000) + 1)
}

export interface RangeTaskBreakdown {
  offPeakByTask: Record<string, number>
  lanesByTask: Record<string, Record<string, number>>
}

/**
 * Aggregate per-task off-peak and per-lane download bytes strictly from the selected
 * hourly buckets so "Free %" and lane badges always match the chosen date/hour range.
 */
export function aggregateTaskBreakdowns(buckets: readonly UsageHour[]): RangeTaskBreakdown {
  const offPeakByTask: Record<string, number> = {}
  const lanesByTask: Record<string, Record<string, number>> = {}
  for (const bucket of buckets) {
    if (bucket.taskOffPeak) {
      for (const [taskId, bytes] of Object.entries(bucket.taskOffPeak)) {
        if (bytes > 0) offPeakByTask[taskId] = (offPeakByTask[taskId] ?? 0) + bytes
      }
    }
    if (bucket.taskLanes) {
      for (const [taskId, laneMap] of Object.entries(bucket.taskLanes)) {
        if (!laneMap || typeof laneMap !== 'object') continue
        let target = lanesByTask[taskId]
        if (!target) {
          target = {}
          lanesByTask[taskId] = target
        }
        for (const [laneId, bytes] of Object.entries(laneMap)) {
          if (bytes > 0) target[laneId] = (target[laneId] ?? 0) + bytes
        }
      }
    }
  }
  return { offPeakByTask, lanesByTask }
}

/** Build range-scoped off-peak bytes and sorted lane share entries for one top-download row. */
export function buildTopTaskMetrics(
  taskId: string,
  rangeDown: number,
  rangeTaskBreakdown: RangeTaskBreakdown,
  laneLabels: Readonly<Record<string, string>>,
  roundPercent: (part: number, total: number) => number,
  maxLanes = 4
): {
  offPeak: number
  laneShares: Array<{ laneId: string; label: string; bytes: number; pct: number }>
} {
  const safeDown = Math.max(0, rangeDown)
  const rawOffPeak = rangeTaskBreakdown.offPeakByTask[taskId] ?? 0
  const offPeak = safeDown > 0 ? Math.min(safeDown, rawOffPeak) : 0
  const laneMap = rangeTaskBreakdown.lanesByTask[taskId] ?? {}
  const laneTotal = Object.values(laneMap).reduce((sum, v) => sum + (v > 0 ? v : 0), 0)
  const laneShares =
    laneTotal > 0
      ? Object.entries(laneMap)
          .filter(([, bytes]) => bytes > 0)
          .sort((a, b) => b[1] - a[1])
          .slice(0, maxLanes)
          .map(([laneId, bytes]) => ({
            laneId,
            label: laneLabels[laneId] || (laneId === 'other' ? laneLabels.__other__ || 'Other' : laneId),
            bytes,
            pct: roundPercent(bytes, laneTotal)
          }))
      : []
  return { offPeak, laneShares }
}

export function sumBucketTotals(buckets: readonly UsageHour[]): UsageAmount {
  let down = 0
  let up = 0
  for (const bucket of buckets) {
    down += bucket.down
    up += bucket.up
  }
  return { down, up }
}
