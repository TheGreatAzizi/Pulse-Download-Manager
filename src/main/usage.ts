import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  TaskKind,
  UsageAmount,
  UsageHour,
  UsageSnapshot,
  UsageTaskRecord
} from '@shared/types'

interface PersistedUsage {
  version: number
  hours: UsageHour[]
  tasks: UsageTaskRecord[]
}

export interface UsageRecordInput {
  id: string
  name: string
  kind: TaskKind
  host: string
  category: string
  down: number
  up: number
  at: number
}

/** Hourly history is kept for a little over a year. */
export const USAGE_RETENTION_DAYS = 366
const RETENTION_MS = USAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000
const MAX_TASKS = 2000
const MAX_HOSTS_PER_HOUR = 80
const SAVE_DELAY_MS = 4000
const KINDS: TaskKind[] = ['http', 'youtube', 'podcast', 'torrent', 'ftp']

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

function cleanHour(raw: unknown): UsageHour | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<UsageHour>
  const t = Number(value.t)
  if (!Number.isFinite(t) || t <= 0) return null
  const down = positive(value.down)
  const up = positive(value.up)
  if (!down && !up) return null
  return {
    t,
    down,
    up,
    kinds: cleanAmounts(value.kinds),
    categories: cleanAmounts(value.categories),
    hosts: cleanAmounts(value.hosts),
    tasks: cleanAmounts(value.tasks)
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
  return {
    id,
    name: typeof value.name === 'string' && value.name ? value.name : 'download',
    kind,
    host: typeof value.host === 'string' && value.host ? value.host : 'unknown',
    category: typeof value.category === 'string' && value.category ? value.category : 'other',
    down: positive(value.down),
    up: positive(value.up),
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
      this.lastPrune = 0
      this.prune(Date.now())
    } catch {
      this.hours = []
      this.tasks = []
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
    const kind = KINDS.includes(input.kind) ? input.kind : 'http'
    const host = input.host || 'unknown'
    const category = input.category || 'other'
    addAmount(bucket.kinds, kind, down, up)
    addAmount(bucket.categories, category, down, up)
    addAmount(bucket.hosts, host, down, up)
    addAmount(bucket.tasks, input.id, down, up)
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
    if (at < task.firstAt) task.firstAt = at
    if (at > task.lastAt) task.lastAt = at

    this.prune(at)
    this.version++
    this.dirty = true
    this.scheduleSave()
  }

  snapshot(): UsageSnapshot {
    return {
      hours: this.hours.map((hour) => ({
        t: hour.t,
        down: hour.down,
        up: hour.up,
        kinds: cloneAmounts(hour.kinds),
        categories: cloneAmounts(hour.categories),
        hosts: cloneAmounts(hour.hosts),
        tasks: cloneAmounts(hour.tasks)
      })),
      tasks: this.tasks.map((task) => ({ ...task })),
      generatedAt: Date.now()
    }
  }

  async clear(): Promise<UsageSnapshot> {
    this.hours = []
    this.tasks = []
    this.hourIndex.clear()
    this.taskIndex.clear()
    this.lastPrune = 0
    this.version++
    this.dirty = true
    await this.flush()
    return this.snapshot()
  }

  private prune(now: number): void {
    if (now - this.lastPrune < 60_000) return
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
    const payload = JSON.stringify({ version: 1, hours: this.hours, tasks: this.tasks })
    this.writeChain = this.writeChain.then(async () => {
      try {
        await fs.mkdir(dirname(this.file), { recursive: true })
        const tmp = `${this.file}.tmp`
        await fs.writeFile(tmp, payload, 'utf8')
        await fs.rename(tmp, this.file)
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
