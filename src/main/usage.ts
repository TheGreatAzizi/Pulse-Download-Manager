import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from './engines/httpValidation'
import type {
  TaskKind,
  UsageAmount,
  UsageHour,
  UsageLaneAmount,
  UsageSnapshot,
  UsageTaskRecord
} from '@shared/types'

interface PersistedUsage {
  version: number
  hours: UsageHour[]
  tasks: UsageTaskRecord[]
  laneLabels?: Record<string, string>
}

export interface UsageRecordInput {
  id: string
  name: string
  kind: TaskKind
  host: string
  category: string
  down: number
  up: number
  /** Optional download bytes recorded during an off-peak free night window. */
  offPeak?: number
  /** Optional per-lane download byte deltas (with optional off-peak subset). */
  lanes?: Record<string, UsageLaneAmount>
  /** Optional latest display label per lane id. */
  laneLabels?: Record<string, string>
  at: number
}

/** Rolling 12-month hourly history so day/week/month/year views work offline. */
export const USAGE_RETENTION_DAYS = 366
const RETENTION_MS = USAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000
const MAX_TASKS = 2000
const MAX_HOSTS_PER_HOUR = 80
const MAX_LANES_PER_HOUR = 16
const MAX_TASK_DETAILS_PER_HOUR = 40
const SAVE_DELAY_MS = 4000
const KINDS: TaskKind[] = ['http', 'youtube', 'podcast', 'torrent', 'ftp', 'lms']

/**
 * Buckets use the local wall-clock hour at record time so "today" and
 * "what hour was it" stay accurate in half-hour time zones such as Iran.
 */
function localHourStart(at: number): number {
  const date = new Date(at)
  date.setMinutes(0, 0, 0)
  return date.getTime()
}

function positive(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0
}

function totalOf(amount: UsageAmount): number {
  return amount.down + amount.up
}

function cleanAmounts(raw: unknown): Record<string, UsageAmount> {
  const out: Record<string, UsageAmount> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !value || typeof value !== 'object') continue
    const source = value as Partial<UsageAmount>
    const down = positive(source.down)
    const up = positive(source.up)
    if (down > 0 || up > 0) out[key] = { down, up }
  }
  return out
}

function cloneAmounts(raw: Record<string, UsageAmount>): Record<string, UsageAmount> {
  const out: Record<string, UsageAmount> = {}
  for (const [key, value] of Object.entries(raw)) {
    out[key] = { down: value.down, up: value.up }
  }
  return out
}

function addAmount(
  map: Record<string, UsageAmount>,
  key: string,
  down: number,
  up: number
): void {
  let item = map[key]
  if (!item) {
    item = { down: 0, up: 0 }
    map[key] = item
  }
  if (down > 0) item.down += down
  if (up > 0) item.up += up
}

/** Collapses the rare hour with dozens of hosts so storage stays bounded. */
function trimHosts(bucket: UsageHour): void {
  const entries = Object.entries(bucket.hosts)
  if (entries.length <= MAX_HOSTS_PER_HOUR) return
  entries.sort((a, b) => totalOf(b[1]) - totalOf(a[1]))
  const kept = entries.slice(0, MAX_HOSTS_PER_HOUR - 1)
  const rest = entries.slice(MAX_HOSTS_PER_HOUR - 1)
  const merged: UsageAmount = { down: 0, up: 0 }
  for (const [, value] of rest) {
    merged.down += value.down
    merged.up += value.up
  }
  const hosts: Record<string, UsageAmount> = {}
  for (const [key, value] of kept) hosts[key] = value
  if (merged.down > 0 || merged.up > 0) addAmount(hosts, 'other', merged.down, merged.up)
  bucket.hosts = hosts
}

/**
 * Deterministically scale integer values down so their sum never exceeds `cap`,
 * using floor + largest-remainder distribution (tie-break by key name).
 */
function capIntegerMap(entries: Array<[string, number]>, cap: number): Map<string, number> {
  const result = new Map<string, number>()
  const limit = positive(cap)
  if (limit <= 0 || entries.length === 0) return result
  let sum = 0
  for (const [, v] of entries) sum += v
  if (sum <= limit) {
    for (const [k, v] of entries) result.set(k, v)
    return result
  }
  const scaled = entries.map(([k, v]) => {
    const exact = (v * limit) / sum
    const floored = Math.floor(exact)
    return { k, floored, rem: exact - floored }
  })
  let assigned = 0
  for (const s of scaled) assigned += s.floored
  let leftover = limit - assigned
  scaled.sort((a, b) => (b.rem !== a.rem ? b.rem - a.rem : a.k.localeCompare(b.k)))
  for (let i = 0; i < scaled.length && leftover > 0; i++, leftover--) {
    scaled[i].floored += 1
  }
  for (const s of scaled) {
    if (s.floored > 0) result.set(s.k, s.floored)
  }
  return result
}

/**
 * Reconcile per-lane byte amounts so that:
 * - sum(lane.down) <= maxDown
 * - lane.offPeak <= lane.down for every lane
 * - sum(lane.offPeak) <= maxOffPeak <= maxDown
 */
function reconcileLaneAmounts(
  raw: Record<string, UsageLaneAmount> | undefined,
  maxDown: number,
  maxOffPeak: number
): Record<string, UsageLaneAmount> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const boundedDown = positive(maxDown)
  const boundedOffPeak = Math.min(boundedDown, positive(maxOffPeak))
  if (boundedDown <= 0) return undefined

  const downById = new Map<string, number>()
  const rawOffPeak = new Map<string, number>()
  for (const [rawKey, value] of Object.entries(raw)) {
    const key = rawKey.trim()
    if (!key || !value || typeof value !== 'object') continue
    const down = positive(value.down)
    if (down <= 0) continue
    downById.set(key, (downById.get(key) ?? 0) + down)
    const offPeak = Math.min(down, positive(value.offPeak))
    if (offPeak > 0) rawOffPeak.set(key, (rawOffPeak.get(key) ?? 0) + offPeak)
  }
  if (downById.size === 0) return undefined

  const finalDown = capIntegerMap([...downById], boundedDown)
  const offPeakEntries: Array<[string, number]> = []
  for (const [k, d] of finalDown.entries()) {
    const rawFree = rawOffPeak.get(k) ?? 0
    const clamped = Math.min(d, rawFree)
    if (clamped > 0) offPeakEntries.push([k, clamped])
  }
  const finalOffPeak = capIntegerMap(offPeakEntries, boundedOffPeak)

  const out: Record<string, UsageLaneAmount> = {}
  let count = 0
  for (const [k, d] of finalDown.entries()) {
    if (d <= 0) continue
    const free = finalOffPeak.get(k) ?? 0
    out[k] = free > 0 ? { down: d, offPeak: free } : { down: d }
    count++
  }
  return count > 0 ? out : undefined
}

function cleanLaneAmounts(raw: unknown): Record<string, UsageLaneAmount> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, UsageLaneAmount> = {}
  let count = 0
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !value || typeof value !== 'object') continue
    const src = value as Partial<UsageLaneAmount>
    const down = positive(src.down)
    const offPeak = Math.min(down, positive(src.offPeak))
    if (down > 0) {
      out[key] = offPeak > 0 ? { down, offPeak } : { down }
      count++
    }
  }
  return count > 0 ? out : undefined
}

function cloneLaneAmounts(raw?: Record<string, UsageLaneAmount>): Record<string, UsageLaneAmount> | undefined {
  if (!raw) return undefined
  const out: Record<string, UsageLaneAmount> = {}
  let hasAny = false
  for (const [key, value] of Object.entries(raw)) {
    out[key] = value.offPeak && value.offPeak > 0
      ? { down: value.down, offPeak: value.offPeak }
      : { down: value.down }
    hasAny = true
  }
  return hasAny ? out : undefined
}

function addLaneAmount(
  bucket: UsageHour,
  laneId: string,
  down: number,
  offPeak = 0
): void {
  if (!laneId || down <= 0) return
  if (!bucket.lanes) bucket.lanes = {}
  let item = bucket.lanes[laneId]
  if (!item) {
    item = { down: 0 }
    bucket.lanes[laneId] = item
  }
  item.down += down
  const free = Math.min(down, positive(offPeak))
  if (free > 0) item.offPeak = (item.offPeak ?? 0) + free
}

function trimLanes(bucket: UsageHour): void {
  if (!bucket.lanes) return
  const entries = Object.entries(bucket.lanes)
  if (entries.length <= MAX_LANES_PER_HOUR) return
  // Preserve any pre-existing 'other' bucket and merge newly dropped lanes into it
  // instead of overwriting it if 'other' happens to rank inside the retained top entries.
  let otherDown = 0
  let otherOffPeak = 0
  const regular: Array<[string, UsageLaneAmount]> = []
  for (const [k, v] of entries) {
    if (k === 'other') {
      otherDown += v.down
      otherOffPeak += v.offPeak ?? 0
    } else {
      regular.push([k, v])
    }
  }
  regular.sort((a, b) => b[1].down - a[1].down)
  const next: Record<string, UsageLaneAmount> = {}
  for (const [k, v] of regular.slice(0, MAX_LANES_PER_HOUR - 1)) next[k] = v
  for (const [, v] of regular.slice(MAX_LANES_PER_HOUR - 1)) {
    otherDown += v.down
    otherOffPeak += v.offPeak ?? 0
  }
  if (otherDown > 0) {
    next.other = otherOffPeak > 0 ? { down: otherDown, offPeak: otherOffPeak } : { down: otherDown }
  }
  bucket.lanes = next
}

function cleanTaskLanes(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, number> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const num = positive(v)
    if (k && num > 0) {
      out[k] = num
      count++
    }
  }
  return count > 0 ? out : undefined
}

function cleanTaskOffPeak(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, number> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const num = positive(v)
    if (k && num > 0) {
      out[k] = num
      count++
    }
  }
  return count > 0 ? out : undefined
}

function cleanTaskLanesByTask(raw: unknown): Record<string, Record<string, number>> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, Record<string, number>> = {}
  let count = 0
  for (const [taskId, laneMap] of Object.entries(raw as Record<string, unknown>)) {
    if (!taskId) continue
    const cleaned = cleanTaskLanes(laneMap)
    if (cleaned) {
      out[taskId] = cleaned
      count++
    }
  }
  return count > 0 ? out : undefined
}

function cloneTaskLanesByTask(
  raw?: Record<string, Record<string, number>>
): Record<string, Record<string, number>> | undefined {
  if (!raw) return undefined
  const out: Record<string, Record<string, number>> = {}
  let hasAny = false
  for (const [taskId, laneMap] of Object.entries(raw)) {
    out[taskId] = { ...laneMap }
    hasAny = true
  }
  return hasAny ? out : undefined
}

function trimTaskDetails(bucket: UsageHour): void {
  if (bucket.taskOffPeak) {
    const entries = Object.entries(bucket.taskOffPeak)
    if (entries.length > MAX_TASK_DETAILS_PER_HOUR) {
      entries.sort((a, b) => b[1] - a[1])
      bucket.taskOffPeak = Object.fromEntries(entries.slice(0, MAX_TASK_DETAILS_PER_HOUR))
    }
  }
  if (bucket.taskLanes) {
    const entries = Object.entries(bucket.taskLanes)
    if (entries.length > MAX_TASK_DETAILS_PER_HOUR) {
      entries.sort((a, b) => {
        const sumA = Object.values(a[1]).reduce((s, n) => s + n, 0)
        const sumB = Object.values(b[1]).reduce((s, n) => s + n, 0)
        return sumB - sumA
      })
      bucket.taskLanes = Object.fromEntries(entries.slice(0, MAX_TASK_DETAILS_PER_HOUR))
    }
  }
}

function cleanHour(raw: unknown): UsageHour | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<UsageHour>
  const t = Number(value.t)
  if (!Number.isFinite(t) || t <= 0) return null
  const down = positive(value.down)
  const up = positive(value.up)
  if (!down && !up) return null
  const offPeak = Math.min(down, positive(value.offPeak))
  const lanes = reconcileLaneAmounts(cleanLaneAmounts(value.lanes), down, offPeak)
  const tasks = cleanAmounts(value.tasks)
  const rawTaskOffPeak = cleanTaskOffPeak(value.taskOffPeak)
  let taskOffPeak: Record<string, number> | undefined
  if (rawTaskOffPeak && offPeak > 0) {
    const boundedEntries: Array<[string, number]> = []
    for (const [taskId, amt] of Object.entries(rawTaskOffPeak)) {
      const taskDown = tasks[taskId]?.down ?? 0
      const clamped = Math.min(amt, taskDown)
      if (clamped > 0) boundedEntries.push([taskId, clamped])
    }
    const capped = capIntegerMap(boundedEntries, offPeak)
    if (capped.size > 0) taskOffPeak = Object.fromEntries(capped)
  }
  const rawTaskLanes = cleanTaskLanesByTask(value.taskLanes)
  let taskLanes: Record<string, Record<string, number>> | undefined
  if (rawTaskLanes) {
    const bounded: Record<string, Record<string, number>> = {}
    for (const [taskId, laneMap] of Object.entries(rawTaskLanes)) {
      const taskDown = tasks[taskId]?.down ?? 0
      if (taskDown <= 0) continue
      const capped = capIntegerMap(Object.entries(laneMap), taskDown)
      if (capped.size > 0) bounded[taskId] = Object.fromEntries(capped)
    }
    if (Object.keys(bounded).length > 0) taskLanes = bounded
  }
  return {
    t,
    down,
    up,
    ...(offPeak > 0 ? { offPeak } : {}),
    kinds: cleanAmounts(value.kinds),
    categories: cleanAmounts(value.categories),
    hosts: cleanAmounts(value.hosts),
    tasks,
    ...(lanes ? { lanes } : {}),
    ...(taskOffPeak ? { taskOffPeak } : {}),
    ...(taskLanes ? { taskLanes } : {})
  }
}

function cleanTaskRecord(raw: unknown): UsageTaskRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<UsageTaskRecord>
  const id = typeof value.id === 'string' ? value.id : ''
  if (!id) return null
  const kind = KINDS.includes(value.kind as TaskKind) ? (value.kind as TaskKind) : 'http'
  const firstAt = Number(value.firstAt)
  const lastAt = Number(value.lastAt)
  const down = positive(value.down)
  const offPeak = Math.min(down, positive(value.offPeak))
  const rawLanes = cleanTaskLanes(value.lanes)
  const cappedLanes = rawLanes ? capIntegerMap(Object.entries(rawLanes), down) : null
  const lanes = cappedLanes && cappedLanes.size > 0 ? Object.fromEntries(cappedLanes) : undefined
  return {
    id,
    name: typeof value.name === 'string' && value.name ? value.name : 'download',
    kind,
    host: typeof value.host === 'string' && value.host ? value.host : 'unknown',
    category: typeof value.category === 'string' && value.category ? value.category : 'other',
    down,
    up: positive(value.up),
    ...(offPeak > 0 ? { offPeak } : {}),
    ...(lanes ? { lanes } : {}),
    firstAt: Number.isFinite(firstAt) ? firstAt : Date.now(),
    lastAt: Number.isFinite(lastAt) ? lastAt : Date.now()
  }
}

/**
 * Local, persistent network usage log. The manager feeds byte deltas once per
 * second; this store aggregates them into hourly buckets with breakdowns by
 * task kind, category, host and download, then flushes atomically to disk.
 */
export class UsageStore {
  private file: string
  private hours: UsageHour[] = []
  private tasks: UsageTaskRecord[] = []
  private laneLabels: Record<string, string> = {}
  private hourIndex = new Map<number, UsageHour>()
  private taskIndex = new Map<string, UsageTaskRecord>()
  private timer: NodeJS.Timeout | null = null
  private dirty = false
  private version = 0
  private writeChain: Promise<void> = Promise.resolve()
  private lastPrune = 0

  constructor(dir = app.getPath('userData')) {
    this.file = join(dir, 'pulse-usage.json')
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.file, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PersistedUsage>
      const hours = (Array.isArray(parsed.hours) ? parsed.hours : [])
        .map(cleanHour)
        .filter((hour): hour is UsageHour => !!hour)
        .sort((a, b) => a.t - b.t)
      this.hours = []
      this.hourIndex.clear()
      for (const hour of hours) {
        if (this.hourIndex.has(hour.t)) continue
        this.hourIndex.set(hour.t, hour)
        this.hours.push(hour)
      }
      const records = (Array.isArray(parsed.tasks) ? parsed.tasks : [])
        .map(cleanTaskRecord)
        .filter((task): task is UsageTaskRecord => !!task)
      this.tasks = []
      this.taskIndex.clear()
      for (const record of records) {
        if (this.taskIndex.has(record.id)) continue
        this.taskIndex.set(record.id, record)
        this.tasks.push(record)
      }
      this.laneLabels = {}
      if (parsed.laneLabels && typeof parsed.laneLabels === 'object') {
        for (const [k, v] of Object.entries(parsed.laneLabels)) {
          if (k && typeof v === 'string' && v.trim()) this.laneLabels[k] = v.trim().slice(0, 80)
        }
      }
      this.lastPrune = 0
      this.prune(Date.now())
    } catch {
      this.hours = []
      this.tasks = []
      this.laneLabels = {}
      this.hourIndex.clear()
      this.taskIndex.clear()
    }
  }

  record(input: UsageRecordInput): void {
    const down = positive(input.down)
    const up = positive(input.up)
    if (!down && !up) return
    const at = Number.isFinite(input.at) ? input.at : Date.now()
    const key = localHourStart(at)
    let bucket = this.hourIndex.get(key)
    if (!bucket) {
      bucket = { t: key, down: 0, up: 0, kinds: {}, categories: {}, hosts: {}, tasks: {} }
      this.hourIndex.set(key, bucket)
      const last = this.hours[this.hours.length - 1]
      if (!last || last.t <= key) this.hours.push(bucket)
      else {
        this.hours.push(bucket)
        this.hours.sort((a, b) => a.t - b.t)
      }
    }
    bucket.down += down
    bucket.up += up
    const offPeak = Math.min(down, positive(input.offPeak))
    if (offPeak > 0) {
      bucket.offPeak = (bucket.offPeak ?? 0) + offPeak
      if (!bucket.taskOffPeak) bucket.taskOffPeak = {}
      bucket.taskOffPeak[input.id] = (bucket.taskOffPeak[input.id] ?? 0) + offPeak
    }
    const kind = KINDS.includes(input.kind) ? input.kind : 'http'
    const host = input.host || 'unknown'
    const category = input.category || 'other'
    addAmount(bucket.kinds, kind, down, up)
    addAmount(bucket.categories, category, down, up)
    addAmount(bucket.hosts, host, down, up)
    addAmount(bucket.tasks, input.id, down, up)
    const reconciledLanes = reconcileLaneAmounts(input.lanes, down, offPeak)
    if (reconciledLanes) {
      for (const [laneId, amount] of Object.entries(reconciledLanes)) {
        addLaneAmount(bucket, laneId, amount.down, amount.offPeak ?? 0)
        if (!bucket.taskLanes) bucket.taskLanes = {}
        if (!bucket.taskLanes[input.id]) bucket.taskLanes[input.id] = {}
        bucket.taskLanes[input.id][laneId] = (bucket.taskLanes[input.id][laneId] ?? 0) + amount.down
      }
      trimLanes(bucket)
    }
    trimTaskDetails(bucket)
    if (input.laneLabels) {
      for (const [rawLaneId, label] of Object.entries(input.laneLabels)) {
        const laneId = rawLaneId.trim()
        if (laneId && label && label.trim()) {
          this.laneLabels[laneId] = label.trim().slice(0, 80)
        }
      }
    }
    trimHosts(bucket)

    let task = this.taskIndex.get(input.id)
    if (!task) {
      task = {
        id: input.id,
        name: input.name || 'download',
        kind,
        host,
        category,
        down: 0,
        up: 0,
        firstAt: at,
        lastAt: at
      }
      this.tasks.push(task)
      this.taskIndex.set(task.id, task)
    }
    task.name = input.name || task.name
    task.kind = kind
    task.host = host
    task.category = category
    task.down += down
    task.up += up
    if (offPeak > 0) task.offPeak = (task.offPeak ?? 0) + offPeak
    if (reconciledLanes) {
      if (!task.lanes) task.lanes = {}
      for (const [laneId, amount] of Object.entries(reconciledLanes)) {
        task.lanes[laneId] = (task.lanes[laneId] ?? 0) + amount.down
      }
    }
    if (at < task.firstAt) task.firstAt = at
    if (at > task.lastAt) task.lastAt = at

    this.prune(at)
    this.version++
    this.dirty = true
    this.scheduleSave()
  }

  snapshot(): UsageSnapshot {
    return {
      hours: this.hours.map((hour) => {
        const lanes = cloneLaneAmounts(hour.lanes)
        const taskLanes = cloneTaskLanesByTask(hour.taskLanes)
        return {
          t: hour.t,
          down: hour.down,
          up: hour.up,
          ...(hour.offPeak && hour.offPeak > 0 ? { offPeak: hour.offPeak } : {}),
          kinds: cloneAmounts(hour.kinds),
          categories: cloneAmounts(hour.categories),
          hosts: cloneAmounts(hour.hosts),
          tasks: cloneAmounts(hour.tasks),
          ...(lanes ? { lanes } : {}),
          ...(hour.taskOffPeak ? { taskOffPeak: { ...hour.taskOffPeak } } : {}),
          ...(taskLanes ? { taskLanes } : {})
        }
      }),
      tasks: this.tasks.map((task) => ({
        ...task,
        ...(task.lanes ? { lanes: { ...task.lanes } } : {})
      })),
      laneLabels: { ...this.laneLabels },
      retentionDays: USAGE_RETENTION_DAYS,
      generatedAt: Date.now()
    }
  }

  async clear(): Promise<UsageSnapshot> {
    this.hours = []
    this.tasks = []
    this.laneLabels = {}
    this.hourIndex.clear()
    this.taskIndex.clear()
    this.lastPrune = 0
    this.version++
    this.dirty = true
    await this.flush()
    return this.snapshot()
  }

  private prune(now: number): void {
    // Allow immediate prune if the system clock jumped backward so pruning cannot stall.
    if (now >= this.lastPrune && now - this.lastPrune < 60_000) return
    this.lastPrune = now
    const cutoff = now - RETENTION_MS
    if (this.hours.length && this.hours[0].t < cutoff) {
      while (this.hours.length && this.hours[0].t < cutoff) {
        const old = this.hours.shift()
        if (old) this.hourIndex.delete(old.t)
      }
      this.dirty = true
    }
    let tasksChanged = false
    if (this.tasks.some((task) => task.lastAt < cutoff)) {
      this.tasks = this.tasks.filter((task) => task.lastAt >= cutoff)
      this.taskIndex.clear()
      for (const task of this.tasks) this.taskIndex.set(task.id, task)
      tasksChanged = true
    }
    if (this.tasks.length > MAX_TASKS) {
      const sorted = this.tasks.slice().sort((a, b) => a.lastAt - b.lastAt)
      const remove = new Set(sorted.slice(0, this.tasks.length - MAX_TASKS).map((task) => task.id))
      this.tasks = this.tasks.filter((task) => !remove.has(task.id))
      for (const id of remove) this.taskIndex.delete(id)
      tasksChanged = true
    }
    if (tasksChanged) this.dirty = true
    // Drop orphaned lane labels no longer referenced by any bucket or task in the retention window.
    const activeLanes = new Set<string>()
    for (const h of this.hours) {
      if (h.lanes) for (const k of Object.keys(h.lanes)) activeLanes.add(k)
      if (h.taskLanes) {
        for (const laneMap of Object.values(h.taskLanes)) {
          for (const k of Object.keys(laneMap)) activeLanes.add(k)
        }
      }
    }
    for (const t of this.tasks) {
      if (t.lanes) for (const k of Object.keys(t.lanes)) activeLanes.add(k)
    }
    for (const k of Object.keys(this.laneLabels)) {
      if (!activeLanes.has(k)) {
        delete this.laneLabels[k]
        this.dirty = true
      }
    }
  }

  private scheduleSave(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, SAVE_DELAY_MS)
    this.timer.unref?.()
  }

  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.dirty) return this.writeChain
    this.dirty = false
    const version = this.version
    const payload = JSON.stringify({
      version: 2,
      hours: this.hours,
      tasks: this.tasks,
      laneLabels: this.laneLabels
    })
    this.writeChain = this.writeChain.then(async () => {
      try {
        await fs.mkdir(dirname(this.file), { recursive: true })
        await writeFileAtomic(this.file, payload)
      } catch (err) {
        console.error('[usage] save failed', err)
        if (this.version === version) {
          this.dirty = true
          this.scheduleSave()
        }
      }
    })
    return this.writeChain
  }

  async dispose(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await this.flush()
  }
}
