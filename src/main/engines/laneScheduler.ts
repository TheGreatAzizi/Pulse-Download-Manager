/**
 * Anti-starvation fair-share lane selector & phone hotspot care (ported from net-merge's
 * `internal/engine/sched.go` and `internal/engine/phone.go`).
 *
 * Pure state machine (zero I/O, zero globals):
 * - Fair-share peak estimation: falling samples only decay `peak` when a lane is carrying
 *   at least its fair share of active streams (`busy * liveCount >= busySum`), preventing
 *   one unlucky slow sample from starving a healthy adapter forever.
 * - Weight floor (`MIN_LANE_WEIGHT = 0.5`): a slower/quiet link still receives traffic so
 *   its true capacity is continuously re-measured (capped links stay capped via `capPeak`).
 * - Idle recovery: quiet links recover +3% per tick up to 50% of the fastest link.
 * - Phone standby: keeps tiny/single requests off a phone hotspot when faster non-phone
 *   lanes are idle (`busy < 3` and `rate < 125 KB/s`), at zero speed cost.
 * - Optional phone cool-down: after 3 minutes above `coolMbps`, holds phone at `coolMbps`
 *   until half the accumulated heat drains (2s rest pays back 1s work).
 * - Random tie-break start avoids lock-step arrival patterns starving one adapter.
 */

export const MIN_MEASURED_PEAK_BPS = 50_000 // ~0.4 Mbit/s
export const MIN_LANE_WEIGHT = 0.5
export const STANDBY_FLOWS = 3
export const STANDBY_RATE_BPS = 125_000 // 1 Mbit/s
export const DEFAULT_COOL_MBPS = 20
export const COOL_BURST_MS = 3 * 60_000
export const COOL_REST_FACTOR = 2
export const COOL_WORKING_RATIO = 0.8
export const BYTES_PER_MBIT = 1_000_000 / 8
export const BUSY_CARRYING_BPS = MIN_MEASURED_PEAK_BPS
export const SUSPECT_MIN_WAIT_MS = 15_000
export const SUSPECT_MAX_WAIT_MS = 2 * 60_000

export interface LaneBalancerState {
  laneId: string
  peakBps: number
  weight: number
  isPhone: boolean
  userCapBps: number
  heatMs: number
  cooling: boolean
  lastRateBps: number
  suspectWaitMs: number
  lastSuspectAt: number
}

export interface LaneSampleInput {
  laneId: string
  rateBps: number
  activeBusyStreams: number
  isPhone: boolean
  userCapBps: number
  eligible: boolean
}

export class FairShareLaneBalancer {
  private states = new Map<string, LaneBalancerState>()
  private rand: () => number

  constructor(rand: () => number = Math.random) {
    this.rand = rand
  }

  private ensure(laneId: string, isPhone?: boolean, userCapBps?: number): LaneBalancerState {
    let st = this.states.get(laneId)
    if (!st) {
      st = {
        laneId,
        peakBps: 0,
        weight: 1,
        isPhone: isPhone ?? false,
        userCapBps: userCapBps ?? 0,
        heatMs: 0,
        cooling: false,
        lastRateBps: 0,
        suspectWaitMs: 0,
        lastSuspectAt: -Infinity
      }
      this.states.set(laneId, st)
    } else {
      // Only overwrite metadata when explicitly supplied; callers like shouldSuspectProbe()
      // omit these args and must never wipe a phone flag or user speed cap.
      if (isPhone !== undefined) st.isPhone = isPhone
      if (userCapBps !== undefined) st.userCapBps = userCapBps
    }
    return st
  }

  /**
   * Effective byte/sec cap for a lane (lowest of user cap and active phone cool-down cap).
   * When `liveUserCapBps` is supplied, it overrides any cached cap so clearing a lane limit
   * back to 0 (unlimited) takes effect immediately across all downloads.
   */
  effectiveCapBps(
    laneId: string,
    phoneCooling: boolean,
    coolMbps = DEFAULT_COOL_MBPS,
    liveUserCapBps?: number
  ): number {
    const st = this.states.get(laneId)
    const userCap = liveUserCapBps !== undefined ? Math.max(0, liveUserCapBps) : (st?.userCapBps ?? 0)
    const coolBps = st && phoneCooling && st.cooling && coolMbps > 0 ? coolMbps * BYTES_PER_MBIT : 0
    if (userCap > 0 && coolBps > 0) return Math.min(userCap, coolBps)
    return userCap > 0 ? userCap : coolBps
  }

  isCooling(laneId: string): boolean {
    return this.states.get(laneId)?.cooling === true
  }

  weightOf(laneId: string): number {
    return this.states.get(laneId)?.weight ?? 1
  }

  peakOf(laneId: string): number {
    return this.states.get(laneId)?.peakBps ?? 0
  }

  /** Whether recent traffic proves the link is busy carrying real data (ignore saturated probe timeouts). */
  busyCarrying(laneId: string): boolean {
    return (this.states.get(laneId)?.lastRateBps ?? 0) >= BUSY_CARRYING_BPS
  }

  /**
   * Escalate backoff on false-alarm timeout probes (doubles up to 2 minutes) so phone radios rest.
   * Returns true if a suspect probe should be launched now.
   */
  shouldSuspectProbe(laneId: string, now = Date.now()): boolean {
    const st = this.ensure(laneId)
    const minWait = Math.max(SUSPECT_MIN_WAIT_MS, st.suspectWaitMs)
    if (now >= st.lastSuspectAt && now - st.lastSuspectAt < minWait) return false
    st.lastSuspectAt = now
    return true
  }

  recordSuspectResult(laneId: string, up: boolean): void {
    const st = this.ensure(laneId)
    if (up) {
      st.suspectWaitMs = Math.min(
        SUSPECT_MAX_WAIT_MS,
        Math.max(SUSPECT_MIN_WAIT_MS * 2, st.suspectWaitMs * 2)
      )
    } else {
      st.suspectWaitMs = 0
    }
  }

  private capPeak(st: LaneBalancerState, phoneCooling: boolean, coolMbps: number): void {
    const cap = this.effectiveCapBps(st.laneId, phoneCooling, coolMbps)
    if (cap > 0) st.peakBps = Math.min(st.peakBps, cap)
  }

  /**
   * Periodic tick updating peak capacity estimates, anti-starvation weights, and phone heat.
   */
  tick(
    samples: readonly LaneSampleInput[],
    dtMs: number,
    opts: { phoneCooling: boolean; coolMbps?: number }
  ): void {
    if (dtMs <= 0) return
    const sec = dtMs / 1000
    const coolMbps = Math.max(0, opts.coolMbps ?? DEFAULT_COOL_MBPS)
    const coolRateBps = coolMbps * BYTES_PER_MBIT

    let busySum = 0
    let busyCount = 0
    for (const s of samples) {
      if (!s.eligible) continue
      busySum += Math.max(0, s.activeBusyStreams)
      busyCount++
    }

    const idle = new Set<LaneBalancerState>()
    let maxPeak = 0
    let liveCount = 0
    let allMeasured = true

    for (const s of samples) {
      const st = this.ensure(s.laneId, s.isPhone, s.userCapBps)
      st.lastRateBps = Math.max(0, s.rateBps)
      const fairShare = busyCount === 0 || s.activeBusyStreams * busyCount >= busySum

      if (
        st.lastRateBps >= MIN_MEASURED_PEAK_BPS &&
        st.lastRateBps >= 0.05 * st.peakBps &&
        (st.lastRateBps >= st.peakBps || fairShare)
      ) {
        if (st.peakBps === 0) {
          st.peakBps = st.lastRateBps
        } else {
          // Fast rise (tau = 2s), slow decay (tau = 30s) so bursts/dips never flip lanes abruptly.
          const tau = st.lastRateBps < st.peakBps ? 30 : 2
          st.peakBps += (st.lastRateBps - st.peakBps) * (1 - Math.exp(-sec / tau))
        }
      } else if (s.eligible) {
        idle.add(st)
      }

      // Phone thermal cool-down (opt-in; net-merge internal/engine/phone.go).
      if (!s.eligible || !st.isPhone || !opts.phoneCooling || coolRateBps <= 0) {
        st.heatMs = 0
        st.cooling = false
      } else {
        // Once cooling has started, ALWAYS drain heat until rested — otherwise a coolRateBps
        // cap (e.g. 20 Mbps) stays >= COOL_WORKING_RATIO * coolRateBps (16 Mbps) and locks
        // the phone lane in cooling forever.
        if (st.cooling) {
          st.heatMs = Math.max(0, st.heatMs - dtMs / COOL_REST_FACTOR)
        } else if (st.lastRateBps >= COOL_WORKING_RATIO * coolRateBps) {
          st.heatMs = Math.min(COOL_BURST_MS, st.heatMs + dtMs)
        } else {
          st.heatMs = Math.max(0, st.heatMs - dtMs / COOL_REST_FACTOR)
        }
        if (!st.cooling && st.heatMs >= COOL_BURST_MS) {
          st.cooling = true
          st.peakBps = Math.min(st.peakBps, coolRateBps)
        } else if (st.cooling && st.heatMs <= COOL_BURST_MS / 2) {
          st.cooling = false
        }
      }

      this.capPeak(st, opts.phoneCooling, coolMbps)
      if (!s.eligible) continue
      liveCount++
      if (st.peakBps > maxPeak) maxPeak = st.peakBps
    }

    // Idle recovery: slowly lift pessimistic estimates up to half the best link's peak.
    for (const st of idle) {
      if (st.peakBps > 0 && maxPeak > 0) {
        st.peakBps = Math.min(st.peakBps * 1.03, Math.max(st.peakBps, 0.5 * maxPeak))
        this.capPeak(st, opts.phoneCooling, coolMbps)
      }
    }

    for (const s of samples) {
      if (!s.eligible) continue
      const st = this.states.get(s.laneId)!
      if (st.peakBps < MIN_MEASURED_PEAK_BPS) allMeasured = false
    }

    for (const s of samples) {
      if (!s.eligible) continue
      const st = this.states.get(s.laneId)!
      if (liveCount < 2 || !allMeasured || maxPeak <= 0) {
        st.weight = 1
      } else {
        let floor = MIN_LANE_WEIGHT
        const cap = this.effectiveCapBps(st.laneId, opts.phoneCooling, coolMbps)
        if (cap > 0) {
          floor = Math.max(0.05, Math.min(MIN_LANE_WEIGHT, cap / maxPeak))
        }
        st.weight = Math.max(floor, st.peakBps / maxPeak)
      }
    }
  }

  /**
   * Pick the best lane using phone standby + weighted least-busy with random tie-break start.
   */
  pickLane<T extends { id: string; activeBusy: number; isPhone: boolean }>(
    candidates: readonly T[],
    opts?: { allowPhoneStandby?: boolean }
  ): T | null {
    if (candidates.length === 0) return null
    if (candidates.length === 1) return candidates[0]

    let pool: readonly T[] = candidates

    // Phone standby: keep small/initial flows off phones while faster non-phone links have room.
    if (opts?.allowPhoneStandby !== false) {
      let maxPhonePeak = 0
      let phoneCount = 0
      for (const c of candidates) {
        if (!c.isPhone) continue
        phoneCount++
        maxPhonePeak = Math.max(maxPhonePeak, this.peakOf(c.id))
      }
      if (phoneCount > 0 && phoneCount < candidates.length && maxPhonePeak >= MIN_MEASURED_PEAK_BPS) {
        const others: T[] = []
        let otherBusy = 0
        let otherRate = 0
        for (const c of candidates) {
          if (c.isPhone || this.peakOf(c.id) < maxPhonePeak) continue
          others.push(c)
          otherBusy += c.activeBusy
          otherRate += this.states.get(c.id)?.lastRateBps ?? 0
        }
        if (others.length > 0 && otherBusy < STANDBY_FLOWS && otherRate < STANDBY_RATE_BPS) {
          pool = others
        }
      }
    }

    const start = Math.floor(this.rand() * pool.length)
    let best = pool[start]
    let bestScore = Infinity
    for (let i = 0; i < pool.length; i++) {
      const cand = pool[(start + i) % pool.length]
      const w = Math.max(0.05, this.weightOf(cand.id))
      const score = (cand.activeBusy + 1) / w
      if (score < bestScore) {
        best = cand
        bestScore = score
      }
    }
    return best
  }

  onResume(): void {
    for (const st of this.states.values()) {
      st.suspectWaitMs = 0
      st.lastSuspectAt = -Infinity
    }
  }

  /**
   * Reset a lane's learned peak/backoff state after DHCP IP swap or reconnect.
   * Preserves `isPhone`, `userCapBps`, and active thermal heat so a suspect probe
   * or transient flap cannot silently wipe a phone lane's cap or cool-down state.
   */
  resetLane(laneId: string, opts?: { resetThermal?: boolean }): void {
    const st = this.states.get(laneId)
    if (!st) return
    st.peakBps = 0
    st.weight = 1
    st.lastRateBps = 0
    st.suspectWaitMs = 0
    st.lastSuspectAt = -Infinity
    if (opts?.resetThermal) {
      st.heatMs = 0
      st.cooling = false
    }
  }

  /** Current suspect-probe backoff delay in milliseconds (useful for telemetry/tests). */
  suspectWaitOf(laneId: string): number {
    return this.states.get(laneId)?.suspectWaitMs ?? 0
  }
}
