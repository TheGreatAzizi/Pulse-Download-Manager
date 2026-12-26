import type { ChunkVisual, SegmentState } from '@shared/types'

/**
 * Pure Hybrid Adaptive Chunk Queue & Work-Stealing Scheduler (zero I/O, zero clocks).
 * Combines:
 * - Gopeed's `pending` tracking (bytes read/buffered but not yet committed to disk are NEVER stolen).
 * - Plexo's `bytesByLane` attribution invariant, `writeWaiting` guard, and `avoidLaneByChunk`.
 * - aria2's explicit chunk ownership & clean cancellation handover.
 * - Speed-weighted adaptive splitting (avoids repeated 50/50 cuts on asymmetric links).
 * - Strict metered-lane protection (never splits/aborts an active metered chunk).
 */

export const MIN_STEAL_BYTES = 512 * 1024 // 512 KiB per half
export const MIN_CHUNK_BYTES = 2 * 1024 * 1024 // 2 MiB
export const MAX_CHUNK_BYTES = 32 * 1024 * 1024 // 32 MiB
export const DEFAULT_INITIAL_CHUNK_BYTES = 4 * 1024 * 1024 // 4 MiB
export const STEAL_THRESHOLD_MS = 3_000
export const TARGET_CHUNK_DURATION_SEC = 10

export interface DownloadChunk {
  id: string
  /** Inclusive start byte offset in file. */
  start: number
  /** Inclusive end byte offset in file. */
  end: number
  /** Disk-committed bytes ONLY (safe to persist for resume). */
  downloaded: number
  /** In-memory / coalesced bytes not yet committed to disk (NEVER persisted, NEVER stolen). */
  pending: number
  /** Per-lane breakdown of committed `downloaded` bytes. Always sums to `downloaded`. */
  bytesByLane: Record<string, number>
  ownerLaneId?: string
  ownerStreamId?: number
  ownerKind?: 'primary' | 'split'
  ownerMetered?: boolean
  ownerStartedAt?: number
  writeWaiting?: boolean
  crawlRefreshes?: number
  state: 'queued' | 'active' | 'completed'
}

export interface PersistedChunk {
  id: string
  start: number
  end: number
  downloaded: number
  bytesByLane?: Record<string, number>
  state: 'queued' | 'active' | 'completed'
}

export interface PickWorkOptions {
  laneId: string
  streamId: number
  laneMetered: boolean
  laneSpeedBps: number
  /** Remaining metered budget for this lane (Infinity if unlimited). */
  remainingBudget: number
  /** True when another healthy lane is currently idle (enables avoidLaneByChunk handover). */
  otherLaneIdle: boolean
  /** True when disk write backpressure is high (disables aggressive work-stealing). */
  diskBehind: boolean
  /** Lookup of current speed for any active owner lane. */
  speedOfLane: (laneId: string) => number
  now: number
}

export interface AssignedWork {
  chunk: DownloadChunk
  /** Inclusive start offset to request (`chunk.start + chunk.downloaded`). */
  rangeStart: number
  /** Inclusive end offset to request (`chunk.end`). */
  rangeEnd: number
  /** True when this chunk was carved out by work-stealing an active non-metered chunk. */
  stolen: boolean
  /** Total bytes reserved against metered budget for this assignment (0 if unlimited). */
  reservedBytes: number
}

export function chunkLength(chunk: DownloadChunk): number {
  return chunk.end - chunk.start + 1
}

export function chunkRemainingUncommitted(chunk: DownloadChunk): number {
  return Math.max(0, chunkLength(chunk) - chunk.downloaded - chunk.pending)
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** Compute an adaptive initial chunk size for a file of `totalBytes` across `targetWorkers`. */
export function initialChunkSize(totalBytes: number, targetWorkers: number): number {
  if (totalBytes <= 0) return DEFAULT_INITIAL_CHUNK_BYTES
  const workers = Math.max(1, targetWorkers)
  // For smaller files (1-16 MiB), allow chunks down to 512 KiB so multiple lanes still aggregate.
  if (totalBytes <= workers * MIN_CHUNK_BYTES) {
    return Math.max(MIN_STEAL_BYTES, Math.ceil(totalBytes / workers))
  }
  const perWorker = Math.ceil(totalBytes / (workers * 2))
  return clamp(perWorker, MIN_CHUNK_BYTES, Math.min(MAX_CHUNK_BYTES, DEFAULT_INITIAL_CHUNK_BYTES * 2))
}

/** Compute target chunk bytes for a lane based on its measured speed (~10s per HTTP request). */
export function adaptiveChunkBytesForLane(speedBps: number): number {
  if (!(speedBps > 0)) return DEFAULT_INITIAL_CHUNK_BYTES
  return clamp(Math.round(speedBps * TARGET_CHUNK_DURATION_SEC), MIN_CHUNK_BYTES, MAX_CHUNK_BYTES)
}

export class HttpScheduler {
  readonly chunks: DownloadChunk[] = []
  private nextId = 1
  private avoidLaneByChunk = new Map<string, string>()
  /** Locked to a single indivisible chunk `[0, size - 1]` for non-resumable servers. */
  readonly singleChunk: boolean

  constructor(chunks: DownloadChunk[] = [], opts?: { singleChunk?: boolean }) {
    this.singleChunk = opts?.singleChunk === true
    for (const c of chunks) {
      this.chunks.push({
        ...c,
        pending: 0,
        bytesByLane: { ...(c.bytesByLane || {}) },
        state: c.downloaded >= c.end - c.start + 1 ? 'completed' : 'queued',
        ownerLaneId: undefined,
        ownerStreamId: undefined,
        ownerMetered: undefined,
        ownerStartedAt: undefined,
        writeWaiting: false
      })
      const num = /^c(\d+)$/.exec(c.id)?.[1]
      if (num) this.nextId = Math.max(this.nextId, Number(num) + 1)
    }
  }

  /**
   * Build a scheduler for a non-resumable known-size download.
   * Always uses a single indivisible chunk `[0, totalBytes - 1]` so workers never
   * split or request non-zero offsets against a server that sends bytes from offset 0.
   */
  static forSingleChunk(totalBytes: number): HttpScheduler {
    const end = Math.max(0, totalBytes - 1)
    return new HttpScheduler(
      [
        {
          id: 'c1',
          start: 0,
          end,
          downloaded: 0,
          pending: 0,
          bytesByLane: {},
          state: 'queued'
        }
      ],
      { singleChunk: true }
    )
  }

  static forFileSize(totalBytes: number, targetWorkers: number): HttpScheduler {
    const size = initialChunkSize(totalBytes, targetWorkers)
    const chunks: DownloadChunk[] = []
    let id = 1
    for (let start = 0; start < totalBytes; start += size) {
      const end = Math.min(totalBytes - 1, start + size - 1)
      chunks.push({
        id: `c${id++}`,
        start,
        end,
        downloaded: 0,
        pending: 0,
        bytesByLane: {},
        state: 'queued'
      })
    }
    return new HttpScheduler(chunks)
  }

  /** Migrate legacy v1 SegmentState[] (`[start, end)` exclusive) into v2 DownloadChunk[]. */
  static fromLegacySegments(segments: readonly SegmentState[]): HttpScheduler {
    const chunks: DownloadChunk[] = []
    let id = 1
    for (const seg of segments) {
      if (seg.end <= seg.start) continue
      const endInclusive = seg.end - 1
      const length = seg.end - seg.start
      const downloaded = clamp(seg.position - seg.start, 0, length)
      chunks.push({
        id: `c${id++}`,
        start: seg.start,
        end: endInclusive,
        downloaded,
        pending: 0,
        bytesByLane: {},
        state: downloaded >= length ? 'completed' : 'queued'
      })
    }
    return new HttpScheduler(chunks)
  }

  static fromPersisted(chunks: readonly PersistedChunk[]): HttpScheduler {
    return new HttpScheduler(
      chunks.map((c) => ({
        id: c.id,
        start: c.start,
        end: c.end,
        downloaded: clamp(c.downloaded, 0, Math.max(0, c.end - c.start + 1)),
        pending: 0,
        bytesByLane: { ...(c.bytesByLane || {}) },
        state: c.state === 'completed' ? 'completed' : 'queued'
      }))
    )
  }

  private createId(): string {
    return `c${this.nextId++}`
  }

  totalDownloaded(): number {
    let sum = 0
    for (const c of this.chunks) sum += c.downloaded
    return sum
  }

  isComplete(): boolean {
    return this.chunks.length > 0 && this.chunks.every((c) => c.state === 'completed')
  }

  hasPendingWork(): boolean {
    return this.chunks.some((c) => c.state === 'queued' || c.state === 'active')
  }

  hasQueuedChunks(): boolean {
    return this.chunks.some((c) => c.state === 'queued')
  }

  activeCount(): number {
    let count = 0
    for (const c of this.chunks) if (c.state === 'active') count++
    return count
  }

  bytesByLane(): Map<string, number> {
    const totals = new Map<string, number>()
    for (const c of this.chunks) {
      for (const [laneId, bytes] of Object.entries(c.bytesByLane)) {
        totals.set(laneId, (totals.get(laneId) ?? 0) + bytes)
      }
    }
    return totals
  }

  /** Split a queued chunk at `absoluteSplitOffset` (the first byte of the second chunk). */
  private splitQueued(index: number, absoluteSplitOffset: number): DownloadChunk {
    const orig = this.chunks[index]
    const tail: DownloadChunk = {
      id: this.createId(),
      start: absoluteSplitOffset,
      end: orig.end,
      downloaded: 0,
      pending: 0,
      bytesByLane: {},
      state: 'queued'
    }
    orig.end = absoluteSplitOffset - 1
    this.chunks.splice(index + 1, 0, tail)
    return orig
  }

  pickWork(opts: PickWorkOptions): AssignedWork | null {
    if (opts.remainingBudget <= 0) return null

    // 1. Prefer queued chunks (never steal while unstarted work remains).
    let idx = this.chunks.findIndex(
      (c) =>
        c.state === 'queued' &&
        !(opts.otherLaneIdle && this.avoidLaneByChunk.get(c.id) === opts.laneId)
    )
    if (idx === -1) {
      idx = this.chunks.findIndex((c) => c.state === 'queued')
    }
    if (idx !== -1) {
      const chunk = this.chunks[idx]
      const rem = chunkLength(chunk) - chunk.downloaded
      if (rem <= 0) {
        chunk.state = 'completed'
        return this.pickWork(opts)
      }

      // If this lane is metered and its remaining budget cannot cover the whole chunk,
      // split the chunk cleanly before dispatching so the tail stays queued for other lanes.
      // Never split a non-resumable singleChunk download.
      if (!this.singleChunk && Number.isFinite(opts.remainingBudget) && rem > opts.remainingBudget) {
        const grant = Math.floor(opts.remainingBudget)
        if (grant <= 0) return null
        const splitAt = chunk.start + chunk.downloaded + grant
        this.splitQueued(idx, splitAt)
      } else if (
        !this.singleChunk &&
        opts.laneSpeedBps > 0 &&
        !opts.laneMetered &&
        rem > adaptiveChunkBytesForLane(opts.laneSpeedBps) * 1.5
      ) {
        // Keep chunk sizes balanced when a single chunk is much larger than optimal.
        const desired = adaptiveChunkBytesForLane(opts.laneSpeedBps)
        const splitAt = chunk.start + chunk.downloaded + desired
        if (chunk.end - splitAt + 1 >= MIN_CHUNK_BYTES) {
          this.splitQueued(idx, splitAt)
        }
      }

      this.assign(chunk, opts)
      const reservedBytes = opts.laneMetered && Number.isFinite(opts.remainingBudget)
        ? chunkLength(chunk) - chunk.downloaded
        : 0
      return {
        chunk,
        rangeStart: chunk.start + chunk.downloaded,
        rangeEnd: chunk.end,
        stolen: false,
        reservedBytes
      }
    }

    // 2. Work-stealing: only when no queued work exists, server is resumable, and disk is keeping up.
    if (this.singleChunk || opts.diskBehind) return null
    return this.trySteal(opts)
  }

  private assign(chunk: DownloadChunk, opts: PickWorkOptions, kind: 'primary' | 'split' = 'primary'): void {
    chunk.state = 'active'
    chunk.ownerLaneId = opts.laneId
    chunk.ownerStreamId = opts.streamId
    chunk.ownerKind = kind
    chunk.ownerMetered = opts.laneMetered
    chunk.ownerStartedAt = opts.now
    chunk.writeWaiting = false
    chunk.pending = 0
    this.avoidLaneByChunk.delete(chunk.id)
  }

  private trySteal(opts: PickWorkOptions): AssignedWork | null {
    let bestIdx = -1
    let bestScore = 0
    let bestSplitAt = -1

    for (let i = 0; i < this.chunks.length; i++) {
      const c = this.chunks[i]
      if (c.state !== 'active') continue
      // Protect metered owners from mid-stream abort / wasted TCP in-flight bytes.
      if (c.ownerMetered) continue
      // Do not steal from a worker whose disk writer is backed up.
      if (c.writeWaiting) continue
      // Avoid racing chunks that previously gave this lane 0 bytes when other lanes exist.
      if (opts.otherLaneIdle && this.avoidLaneByChunk.get(c.id) === opts.laneId) continue

      const remaining = chunkRemainingUncommitted(c)
      if (remaining < MIN_STEAL_BYTES * 2) continue

      const ownerSpeed = c.ownerLaneId ? opts.speedOfLane(c.ownerLaneId) : 0
      const elapsedMs = c.ownerStartedAt ? Math.max(0, opts.now - c.ownerStartedAt) : 0
      const etaMs = ownerSpeed > 0 ? (remaining / ownerSpeed) * 1000 : elapsedMs >= STEAL_THRESHOLD_MS ? Infinity : 0
      if (etaMs < STEAL_THRESHOLD_MS) continue

      // Speed-weighted split: let a faster lane take proportionally more (clamped to [0.25, 0.85])
      // so asymmetric links don't trigger repeated 50 -> 25 -> 12.5 -> 6.25 aborts.
      let stealFraction = 0.5
      if (opts.laneSpeedBps > 0 && ownerSpeed > 0) {
        stealFraction = clamp(opts.laneSpeedBps / (opts.laneSpeedBps + ownerSpeed), 0.25, 0.85)
      }

      let stealBytes = Math.floor(remaining * stealFraction)
      if (Number.isFinite(opts.remainingBudget)) {
        stealBytes = Math.min(stealBytes, Math.floor(opts.remainingBudget))
      }
      // Keep both owner tail and stolen tail >= MIN_STEAL_BYTES.
      stealBytes = Math.min(stealBytes, remaining - MIN_STEAL_BYTES)
      if (stealBytes < MIN_STEAL_BYTES) continue

      const splitAt = c.end - stealBytes + 1
      const committedEnd = c.start + c.downloaded + c.pending
      // Hard mathematical invariant: never steal any byte already downloaded or pending write.
      if (splitAt <= committedEnd) continue

      if (remaining > bestScore) {
        bestScore = remaining
        bestIdx = i
        bestSplitAt = splitAt
      }
    }

    if (bestIdx === -1 || bestSplitAt === -1) return null

    const owner = this.chunks[bestIdx]
    const stolenChunk: DownloadChunk = {
      id: this.createId(),
      start: bestSplitAt,
      end: owner.end,
      downloaded: 0,
      pending: 0,
      bytesByLane: {},
      state: 'queued'
    }
    owner.end = bestSplitAt - 1
    this.chunks.splice(bestIdx + 1, 0, stolenChunk)
    this.assign(stolenChunk, opts, 'split')

    const reservedBytes = opts.laneMetered && Number.isFinite(opts.remainingBudget)
      ? chunkLength(stolenChunk)
      : 0
    return {
      chunk: stolenChunk,
      rangeStart: stolenChunk.start,
      rangeEnd: stolenChunk.end,
      stolen: true,
      reservedBytes
    }
  }

  setPending(chunk: DownloadChunk, pendingBytes: number): void {
    chunk.pending = Math.max(0, pendingBytes)
  }

  /**
   * Shrink an active resumable chunk down to `allowedBytes` (e.g. when a concurrent download
   * consumes part of a shared quota between `pickWork` and `laneQuota.reserve`), placing the
   * untouched tail back in the queue for another lane.
   */
  trimActiveChunk(chunk: DownloadChunk, allowedBytes: number): boolean {
    if (this.singleChunk || chunk.state !== 'active') return false
    const idx = this.chunks.indexOf(chunk)
    if (idx === -1) return false
    const startRemaining = chunk.start + chunk.downloaded
    const currentRemaining = chunk.end - startRemaining + 1
    if (allowedBytes <= 0 || allowedBytes >= currentRemaining) return false
    const splitAt = startRemaining + allowedBytes
    const tail: DownloadChunk = {
      id: this.createId(),
      start: splitAt,
      end: chunk.end,
      downloaded: 0,
      pending: 0,
      bytesByLane: {},
      state: 'queued'
    }
    chunk.end = splitAt - 1
    this.chunks.splice(idx + 1, 0, tail)
    return true
  }

  setWriteWaiting(chunk: DownloadChunk, waiting: boolean): void {
    chunk.writeWaiting = waiting
  }

  /**
   * Commit bytes that have FINISHED writing to disk for `chunk`.
   * Decrements `pending` by the same amount and updates per-lane attribution.
   */
  commitBytes(chunk: DownloadChunk, laneId: string, bytes: number): number {
    if (bytes <= 0) return 0
    const room = Math.max(0, chunkLength(chunk) - chunk.downloaded)
    const gained = Math.min(bytes, room)
    if (gained <= 0) return 0
    chunk.downloaded += gained
    chunk.pending = Math.max(0, chunk.pending - gained)
    chunk.bytesByLane[laneId] = (chunk.bytesByLane[laneId] ?? 0) + gained
    if (chunk.downloaded >= chunkLength(chunk)) {
      chunk.state = 'completed'
      chunk.pending = 0
      chunk.ownerLaneId = undefined
      chunk.ownerStreamId = undefined
      chunk.ownerKind = undefined
      chunk.ownerMetered = undefined
      chunk.writeWaiting = false
    }
    return gained
  }

  /** Release an active chunk back to 'queued' (or 'completed' if all bytes are already on disk). */
  releaseChunk(chunk: DownloadChunk, opts?: { deliveredNothing?: boolean; laneId?: string }): void {
    chunk.pending = 0
    chunk.ownerLaneId = undefined
    chunk.ownerStreamId = undefined
    chunk.ownerKind = undefined
    chunk.ownerMetered = undefined
    chunk.ownerStartedAt = undefined
    chunk.writeWaiting = false
    if (chunk.downloaded >= chunkLength(chunk)) {
      chunk.state = 'completed'
      this.avoidLaneByChunk.delete(chunk.id)
    } else {
      chunk.state = 'queued'
      if (opts?.deliveredNothing && opts.laneId) {
        this.avoidLaneByChunk.set(chunk.id, opts.laneId)
      }
    }
  }

  /** Build a bucketed chunk completion & dominant-lane map for the interactive ChunkGrid. */
  buildChunkVisuals(maxCells = 96): ChunkVisual[] {
    if (this.chunks.length === 0) return []
    const out: ChunkVisual[] = []
    const perCell = Math.max(1, Math.ceil(this.chunks.length / Math.max(1, maxCells)))
    let idx = 0
    for (let i = 0; i < this.chunks.length; i += perCell) {
      const slice = this.chunks.slice(i, i + perCell)
      const start = slice[0].start
      const end = slice[slice.length - 1].end
      const length = Math.max(1, end - start + 1)
      let downloaded = 0
      let hasActive = false
      const lanes: Record<string, number> = {}
      for (const c of slice) {
        downloaded += c.downloaded
        if (c.state === 'active') hasActive = true
        for (const [laneId, bytes] of Object.entries(c.bytesByLane)) {
          if (bytes > 0) lanes[laneId] = (lanes[laneId] ?? 0) + bytes
        }
      }
      let dominantLaneId: string | undefined
      let maxBytes = 0
      for (const [laneId, bytes] of Object.entries(lanes)) {
        if (bytes > maxBytes) {
          maxBytes = bytes
          dominantLaneId = laneId
        }
      }
      const state: ChunkVisual['state'] =
        downloaded >= length ? 'completed' : hasActive ? 'active' : 'queued'
      out.push({
        index: idx++,
        start,
        end,
        downloaded,
        length,
        dominantLaneId,
        lanes,
        state
      })
    }
    return out
  }

  /** Snapshot safe to persist to .pulse-meta (excludes `pending` and transient owners). */
  toPersisted(): PersistedChunk[] {
    return this.chunks.map((c) => ({
      id: c.id,
      start: c.start,
      end: c.end,
      downloaded: c.downloaded,
      bytesByLane: Object.keys(c.bytesByLane).length ? { ...c.bytesByLane } : undefined,
      state: c.state === 'completed' ? 'completed' : 'queued'
    }))
  }

  /** Project chunks onto Pulse's classic SegmentState[] (capped cleanly for UI rendering). */
  toLegacySegments(maxBuckets = 32): SegmentState[] {
    if (this.chunks.length === 0) return []
    if (this.chunks.length <= maxBuckets) {
      return this.chunks.map((c) => ({
        start: c.start,
        end: c.end + 1,
        position: c.start + c.downloaded
      }))
    }
    // Merge adjacent chunks evenly into `maxBuckets` slots so DetailPanel stays crisp.
    const out: SegmentState[] = []
    const perBucket = Math.ceil(this.chunks.length / maxBuckets)
    for (let i = 0; i < this.chunks.length; i += perBucket) {
      const slice = this.chunks.slice(i, i + perBucket)
      const start = slice[0].start
      const end = slice[slice.length - 1].end + 1
      let done = 0
      for (const c of slice) done += c.downloaded
      out.push({ start, end, position: start + done })
    }
    return out
  }
}
