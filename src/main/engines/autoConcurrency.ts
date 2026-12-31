/**
 * Pure per-lane Adaptive Auto-Concurrency Controller (zero I/O, zero globals).
 *
 * Modeled on Plexo's `concurrency.ts` and extended for Pulse:
 * - Starts calmly (`START_STREAMS_PER_LANE = 4`, capped at `2` for metered lanes).
 * - Scales smoothly (`4 -> 8 -> 16 -> 32`, capped by user max & metered cap) whenever
 *   every active stream on the lane is delivering bytes and queued work remains.
 * - Cuts back on per-lane refusal (403/429/503) or silent stream abort, holding steady
 *   for `RECOVER_MS = 60_000` before ramping again.
 * - Halves target under sustained disk backpressure (`DiskWatch`) and recovers cleanly.
 * - Shares a lane's ceiling across concurrent downloads via `concurrentDownloadsOn(laneId)`.
 */

export const START_STREAMS_PER_LANE = 4
export const MAX_STREAMS_PER_LANE = 32
export const METERED_START_STREAMS = 2
export const METERED_MAX_STREAMS = 4
export const AUTO_EVAL_MS = 2_000
export const AUTO_RECOVER_MS = 60_000
export const PRESSURE_COOLDOWN_MS = 3_000
export const DISK_RECOVER_WAIT_MS = 10_000

interface LaneConcurrencyState {
  target: number
  ceiling: number
  lastEvalAt: number
  lastCutAt: number
  lastPressureAt: number
  diskCappedAt: number
  diskOkSince: number
  metered: boolean
}

export interface AutoConcurrencyConfig {
  enabled: boolean
  userMaxConnections: number
  concurrentDownloadsOn?: (laneId: string) => number
}

export class AutoConcurrencyController {
  private states = new Map<string, LaneConcurrencyState>()

  private ensure(laneId: string, metered: boolean, hardMax: number, now: number): LaneConcurrencyState {
    let st = this.states.get(laneId)
    const ceiling = Math.max(1, metered ? Math.min(hardMax, METERED_MAX_STREAMS) : hardMax)
    if (!st) {
      const start = metered
        ? Math.min(ceiling, METERED_START_STREAMS)
        : Math.min(ceiling, START_STREAMS_PER_LANE)
      st = {
        target: Math.max(1, start),
        ceiling,
        lastEvalAt: now,
        lastCutAt: 0,
        lastPressureAt: 0,
        diskCappedAt: 0,
        diskOkSince: 0,
        metered
      }
      this.states.set(laneId, st)
    } else {
      st.ceiling = ceiling
      st.metered = metered
      st.target = Math.min(st.target, ceiling)
    }
    return st
  }

  /** Effective concurrent stream allowance for one lane in this download. */
  targetForLane(
    laneId: string,
    metered: boolean,
    cfg: AutoConcurrencyConfig,
    now = Date.now()
  ): number {
    const share = Math.max(1, cfg.concurrentDownloadsOn?.(laneId) ?? 1)
    const hardMax = Math.max(
      1,
      Math.min(MAX_STREAMS_PER_LANE, Math.floor(Math.max(1, cfg.userMaxConnections) / share))
    )
    if (!cfg.enabled) {
      // When the user explicitly turns Auto-Concurrency off, honor their requested
      // connection count (divided across concurrent downloads) without leaving
      // workers idle behind the automatic 4-stream metered ceiling.
      return hardMax
    }
    return this.ensure(laneId, metered, hardMax, now).target
  }

  /**
   * Periodically evaluate whether a lane can double its concurrency or should yield to disk.
   */
  evaluate(params: {
    laneId: string
    metered: boolean
    activeStreams: number
    streamsReceivingBytes: number
    hasWaitingWork: boolean
    diskBehind: boolean
    cfg: AutoConcurrencyConfig
    now?: number
  }): number {
    const now = params.now ?? Date.now()
    const share = Math.max(1, params.cfg.concurrentDownloadsOn?.(params.laneId) ?? 1)
    const hardMax = Math.max(
      1,
      Math.min(MAX_STREAMS_PER_LANE, Math.floor(Math.max(1, cfgOrUserMax(params.cfg)) / share))
    )
    if (!params.cfg.enabled) {
      return hardMax
    }

    const st = this.ensure(params.laneId, params.metered, hardMax, now)

    if (params.diskBehind) {
      st.diskOkSince = 0
      if ((now < st.diskCappedAt || now - st.diskCappedAt >= AUTO_EVAL_MS) && st.target > 1) {
        st.target = Math.max(1, Math.floor(st.target / 2))
        st.diskCappedAt = now
        st.lastEvalAt = now
      }
      return st.target
    }

    if (st.diskCappedAt > 0) {
      if (st.diskOkSince === 0 || now < st.diskOkSince) st.diskOkSince = now
      if (now - st.diskOkSince >= DISK_RECOVER_WAIT_MS) {
        st.diskCappedAt = 0
        st.diskOkSince = 0
      } else {
        return st.target
      }
    }

    if (now >= st.lastEvalAt && now - st.lastEvalAt < AUTO_EVAL_MS) return st.target
    st.lastEvalAt = now

    // Respect backoff hold after server refusal or silent-stream reset.
    if (st.lastCutAt > 0 && now >= st.lastCutAt && now - st.lastCutAt < AUTO_RECOVER_MS) {
      return st.target
    }

    // Scale up only when every active stream is healthy AND there is still work waiting.
    if (
      params.hasWaitingWork &&
      params.activeStreams > 0 &&
      params.activeStreams >= st.target &&
      params.streamsReceivingBytes >= params.activeStreams &&
      st.target < st.ceiling
    ) {
      st.target = Math.min(st.ceiling, st.target * 2)
    }

    return st.target
  }

  /**
   * Called on per-lane refusal (403/429/503) or silent stream abort.
   * Debounced per lane so a brief outage aborting N concurrent streams only cuts once
   * per `PRESSURE_COOLDOWN_MS` instead of collapsing concurrency straight to 1.
   */
  recordPressure(
    laneId: string,
    metered: boolean,
    cfg: AutoConcurrencyConfig,
    reason: 'refusal' | 'silent',
    now = Date.now()
  ): number {
    const share = Math.max(1, cfg.concurrentDownloadsOn?.(laneId) ?? 1)
    const hardMax = Math.max(
      1,
      Math.min(MAX_STREAMS_PER_LANE, Math.floor(Math.max(1, cfg.userMaxConnections) / share))
    )
    const st = this.ensure(laneId, metered, hardMax, now)
    if (st.lastPressureAt > 0 && now >= st.lastPressureAt && now - st.lastPressureAt < PRESSURE_COOLDOWN_MS) {
      return st.target
    }
    st.lastPressureAt = now
    if (reason === 'refusal') {
      st.target = Math.max(1, Math.floor(st.target / 2))
    } else {
      st.target = Math.max(1, st.target - 1)
    }
    st.lastCutAt = now
    st.lastEvalAt = now
    return st.target
  }

  /** Reset transient timers after OS sleep/wake so lanes ramp freshly. */
  onResume(now = Date.now()): void {
    for (const st of this.states.values()) {
      st.lastEvalAt = now
      st.lastPressureAt = 0
      st.diskOkSince = 0
      st.diskCappedAt = 0
    }
  }
}

function cfgOrUserMax(cfg: AutoConcurrencyConfig): number {
  return cfg.userMaxConnections
}
