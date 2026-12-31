import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AutoConcurrencyController } from '../src/main/engines/autoConcurrency'
import { writeAll } from '../src/main/engines/httpErrors'
import {
  HttpScheduler,
  MIN_STEAL_BYTES
} from '../src/main/engines/httpScheduler'
import { ByteBudget, LaneRateLimiter } from '../src/main/engines/httpValidation'
import {
  COOL_BURST_MS,
  FairShareLaneBalancer,
  SUSPECT_MIN_WAIT_MS
} from '../src/main/engines/laneScheduler'

describe('HttpScheduler', () => {
  it('never steals pending/uncommitted bytes, respects metered protection, and keeps bytesByLane invariant', () => {
    const total = 10 * 1024 * 1024
    const sched = new HttpScheduler([
      { id: 'c1', start: 0, end: total - 1, downloaded: 0, pending: 0, bytesByLane: {}, state: 'queued' }
    ])
    assert.equal(sched.chunks.length, 1)

    const w1 = sched.pickWork({
      laneId: 'wifi',
      streamId: 0,
      laneMetered: false,
      laneSpeedBps: 0,
      remainingBudget: Infinity,
      otherLaneIdle: true,
      diskBehind: false,
      speedOfLane: () => 500_000,
      now: 1000
    })
    assert.ok(w1)
    sched.commitBytes(w1.chunk, 'wifi', 2 * 1024 * 1024)
    sched.setPending(w1.chunk, 3 * 1024 * 1024)

    const w2 = sched.pickWork({
      laneId: 'eth',
      streamId: 1,
      laneMetered: false,
      laneSpeedBps: 1_500_000,
      remainingBudget: Infinity,
      otherLaneIdle: false,
      diskBehind: false,
      speedOfLane: (id) => (id === 'wifi' ? 500_000 : 1_500_000),
      now: 5000
    })
    assert.ok(w2 && w2.stolen)
    assert.ok(w2.rangeStart > w1.chunk.start + w1.chunk.downloaded + w1.chunk.pending)
    assert.ok(w2.rangeEnd - w2.rangeStart + 1 >= MIN_STEAL_BYTES)

    sched.commitBytes(w2.chunk, 'eth', w2.rangeEnd - w2.rangeStart + 1)
    const byLane = sched.bytesByLane()
    const sum = [...byLane.values()].reduce((a, b) => a + b, 0)
    assert.equal(sum, sched.totalDownloaded())
  })

  it('locks non-resumable singleChunk downloads and never splits metered owners', () => {
    const single = HttpScheduler.forSingleChunk(8 * 1024 * 1024)
    assert.equal(single.singleChunk, true)
    const a = single.pickWork({
      laneId: 'wifi',
      streamId: 0,
      laneMetered: false,
      laneSpeedBps: 100_000,
      remainingBudget: Infinity,
      otherLaneIdle: true,
      diskBehind: false,
      speedOfLane: () => 100_000,
      now: 0
    })
    assert.ok(a)
    const b = single.pickWork({
      laneId: 'eth',
      streamId: 1,
      laneMetered: false,
      laneSpeedBps: 1_000_000,
      remainingBudget: Infinity,
      otherLaneIdle: false,
      diskBehind: false,
      speedOfLane: () => 100_000,
      now: 10_000
    })
    assert.equal(b, null)

    const totalMetered = 8 * 1024 * 1024
    const meteredSched = new HttpScheduler([
      { id: 'c1', start: 0, end: totalMetered - 1, downloaded: 0, pending: 0, bytesByLane: {}, state: 'queued' }
    ])
    const m1 = meteredSched.pickWork({
      laneId: 'sim',
      streamId: 0,
      laneMetered: true,
      laneSpeedBps: 100_000,
      remainingBudget: totalMetered,
      otherLaneIdle: true,
      diskBehind: false,
      speedOfLane: () => 100_000,
      now: 0
    })
    assert.ok(m1)
    const stolen = meteredSched.pickWork({
      laneId: 'wifi',
      streamId: 1,
      laneMetered: false,
      laneSpeedBps: 2_000_000,
      remainingBudget: Infinity,
      otherLaneIdle: false,
      diskBehind: false,
      speedOfLane: () => 100_000,
      now: 20_000
    })
    assert.equal(stolen, null)
  })

  it('trimActiveChunk puts untouched tail back in queue and migrates legacy segments', () => {
    const sched = HttpScheduler.fromLegacySegments([{ start: 0, end: 4 * 1024 * 1024, position: 1024 }])
    assert.equal(sched.totalDownloaded(), 1024)
    const work = sched.pickWork({
      laneId: 'sim',
      streamId: 0,
      laneMetered: true,
      laneSpeedBps: 0,
      remainingBudget: 4 * 1024 * 1024,
      otherLaneIdle: false,
      diskBehind: false,
      speedOfLane: () => 0,
      now: 0
    })
    assert.ok(work)
    assert.equal(sched.trimActiveChunk(work.chunk, 100_000), true)
    assert.equal(sched.chunks.length, 2)
    assert.equal(sched.chunks[1].state, 'queued')
    assert.equal(sched.chunks[1].start, 1024 + 100_000)
  })
})

describe('FairShareLaneBalancer', () => {
  it('enters and exits phone thermal cool-down cleanly without locking forever', () => {
    const bal = new FairShareLaneBalancer(() => 0)
    const coolMbps = 20
    const capBps = coolMbps * 125_000
    for (let i = 0; i < 200; i++) {
      bal.tick(
        [{ laneId: 'phone', rateBps: capBps * 2, activeBusyStreams: 2, isPhone: true, userCapBps: 0, eligible: true }],
        1_000,
        { phoneCooling: true, coolMbps }
      )
    }
    assert.equal(bal.isCooling('phone'), true)
    assert.equal(bal.effectiveCapBps('phone', true, coolMbps), capBps)

    // Even while running right AT the cool cap (above 80%), heat must drain until cooling ends
    const drainSteps = Math.ceil((COOL_BURST_MS / 2) * 2 / 1_000) + 5
    for (let i = 0; i < drainSteps; i++) {
      bal.tick(
        [{ laneId: 'phone', rateBps: capBps, activeBusyStreams: 2, isPhone: true, userCapBps: 0, eligible: true }],
        1_000,
        { phoneCooling: true, coolMbps }
      )
    }
    assert.equal(bal.isCooling('phone'), false)
  })

  it('escalates suspect probe backoff and preserves phone/cap metadata on resetLane', () => {
    const bal = new FairShareLaneBalancer(() => 0)
    bal.tick(
      [{ laneId: 'phone', rateBps: 1_000_000, activeBusyStreams: 1, isPhone: true, userCapBps: 500_000, eligible: true }],
      1_000,
      { phoneCooling: false }
    )
    assert.equal(bal.shouldSuspectProbe('phone', 100_000), true)
    assert.equal(bal.shouldSuspectProbe('phone', 100_000 + SUSPECT_MIN_WAIT_MS - 1), false)
    bal.recordSuspectResult('phone', true)
    assert.ok(bal.suspectWaitOf('phone') >= SUSPECT_MIN_WAIT_MS * 2)

    bal.resetLane('phone')
    assert.equal(bal.effectiveCapBps('phone', false), 500_000)
    assert.equal(bal.peakOf('phone'), 0)
  })

  it('keeps phone on standby when faster non-phone lanes are quiet', () => {
    const bal = new FairShareLaneBalancer(() => 0)
    bal.tick(
      [
        { laneId: 'wifi', rateBps: 5_000_000, activeBusyStreams: 1, isPhone: false, userCapBps: 0, eligible: true },
        { laneId: 'phone', rateBps: 1_000_000, activeBusyStreams: 1, isPhone: true, userCapBps: 0, eligible: true }
      ],
      1_000,
      { phoneCooling: false }
    )
    bal.tick(
      [
        { laneId: 'wifi', rateBps: 50_000, activeBusyStreams: 0, isPhone: false, userCapBps: 0, eligible: true },
        { laneId: 'phone', rateBps: 50_000, activeBusyStreams: 0, isPhone: true, userCapBps: 0, eligible: true }
      ],
      1_000,
      { phoneCooling: false }
    )
    const chosen = bal.pickLane([
      { id: 'phone', activeBusy: 0, isPhone: true },
      { id: 'wifi', activeBusy: 0, isPhone: false }
    ])
    assert.equal(chosen?.id, 'wifi')
  })
})

describe('AutoConcurrencyController & rate/budget helpers', () => {
  it('ramps healthy lanes, debounces refusal cuts, honors disk backpressure and disabled mode', () => {
    const ctrl = new AutoConcurrencyController()
    const cfg = { enabled: true, userMaxConnections: 16 }
    assert.equal(ctrl.targetForLane('wifi', false, cfg, 0), 4)
    assert.equal(ctrl.targetForLane('sim', true, cfg, 0), 2)

    assert.equal(
      ctrl.evaluate({
        laneId: 'wifi',
        metered: false,
        activeStreams: 4,
        streamsReceivingBytes: 4,
        hasWaitingWork: true,
        diskBehind: false,
        cfg,
        now: 3_000
      }),
      8
    )
    // Debounced refusal cut: two rapid failures cut 8 -> 4 once, not straight to 2
    assert.equal(ctrl.recordPressure('wifi', false, cfg, 'refusal', 4_000), 4)
    assert.equal(ctrl.recordPressure('wifi', false, cfg, 'refusal', 4_500), 4)
    assert.equal(ctrl.targetForLane('wifi', false, { enabled: false, userMaxConnections: 12 }, 5_000), 12)
  })

  it('enforces ByteBudget reservations, LaneRateLimiter pacing, and writeAll 0-byte guard', async () => {
    const budget = new ByteBudget()
    assert.equal(budget.reserve('sim', 1000, 600), 600)
    assert.equal(budget.reserve('sim', 1000, 600), 400)
    budget.settle('sim', 600, 500)
    assert.equal(budget.remaining('sim', 1000), 100)

    const limiter = new LaneRateLimiter()
    assert.equal(limiter.takeWaitMs('lane', 1000, 1000, 0), 0)
    assert.ok(limiter.takeWaitMs('lane', 1000, 500, 0) > 0)

    const fakeHandle = {
      async write() {
        return { bytesWritten: 0 }
      }
    } as unknown as Parameters<typeof writeAll>[0]
    await assert.rejects(() => writeAll(fakeHandle, Buffer.from('abc'), 0), /Short write/)
  })

  it('S5-J: preserves non-overlapping chunk ranges and exact byte conservation under repeated work-stealing and trims', () => {
    const total = 16 * 1024 * 1024
    const sched = HttpScheduler.forFileSize(total, 2)
    const budget = new ByteBudget()
    const lanes = ['wifi', 'eth', 'sim']

    // Deterministic interleaving: assign, buffer pending bytes, attempt steals, commit partial, trim, release.
    const active: Array<{ chunk: (typeof sched.chunks)[number]; laneId: string; reserved: number }> = []
    for (let step = 0; step < 60 && !sched.isComplete(); step++) {
      const laneId = lanes[step % lanes.length]
      const laneMetered = laneId === 'sim'
      const remainingBudget = laneMetered ? budget.remaining(laneId, 4 * 1024 * 1024) : Infinity
      const work = sched.pickWork({
        laneId,
        streamId: step,
        laneMetered,
        laneSpeedBps: laneId === 'wifi' ? 2_000_000 : laneId === 'eth' ? 1_000_000 : 500_000,
        remainingBudget,
        otherLaneIdle: step % 2 === 0,
        diskBehind: false,
        speedOfLane: (id) => (id === 'wifi' ? 2_000_000 : 400_000),
        now: step * 4_000
      })
      if (work) {
        const len = work.rangeEnd - work.rangeStart + 1
        const reserved = laneMetered ? budget.reserve(laneId, 4 * 1024 * 1024, len) : 0
        if (laneMetered && reserved < len && reserved > 0) {
          sched.trimActiveChunk(work.chunk, reserved)
        }
        sched.setPending(work.chunk, Math.min(256 * 1024, work.chunk.end - (work.chunk.start + work.chunk.downloaded) + 1))
        active.push({ chunk: work.chunk, laneId, reserved })
      }
      // Verify hard non-overlap invariant across ALL chunks every step
      const sorted = [...sched.chunks].sort((a, b) => a.start - b.start)
      for (let i = 1; i < sorted.length; i++) {
        assert.equal(sorted[i].start, sorted[i - 1].end + 1, 'chunks must partition [0, total-1] with zero overlap or gap')
      }
      if (active.length > 0 && (step % 2 === 1 || !work)) {
        const item = active.shift()!
        const rem = item.chunk.end - (item.chunk.start + item.chunk.downloaded) + 1
        const commitNow = Math.max(0, Math.min(rem, item.chunk.pending > 0 ? item.chunk.pending : rem))
        const gained = sched.commitBytes(item.chunk, item.laneId, commitNow)
        if (item.reserved > 0) budget.settle(item.laneId, item.reserved, Math.min(item.reserved, gained))
        sched.releaseChunk(item.chunk)
      }
    }
    // Drain any remaining active items cleanly
    while (active.length > 0) {
      const item = active.shift()!
      const rem = item.chunk.end - (item.chunk.start + item.chunk.downloaded) + 1
      const gained = sched.commitBytes(item.chunk, item.laneId, rem)
      if (item.reserved > 0) budget.settle(item.laneId, item.reserved, Math.min(item.reserved, gained))
      sched.releaseChunk(item.chunk)
    }
    const sumByLane = [...sched.bytesByLane().values()].reduce((a, b) => a + b, 0)
    assert.equal(sumByLane, sched.totalDownloaded())
    assert.equal(budget.inFlight('sim'), 0, 'all metered reservations must be refunded/settled exactly once')
    assert.ok(budget.used('sim') <= 4 * 1024 * 1024)
  })

  it('recovers cleanly from backward clock skew in FairShareLaneBalancer and AutoConcurrencyController', () => {
    const balancer = new FairShareLaneBalancer(() => 0)
    assert.equal(balancer.shouldSuspectProbe('wifi', 100_000), true)
    assert.equal(balancer.shouldSuspectProbe('wifi', 100_000 + SUSPECT_MIN_WAIT_MS - 1), false)
    // Backward clock jump must not deadlock suspect probes until clock catches back up
    assert.equal(balancer.shouldSuspectProbe('wifi', 50_000), true)

    const auto = new AutoConcurrencyController()
    const cfg = { enabled: true, userMaxConnections: 8 }
    assert.equal(auto.recordPressure('wifi', false, cfg, 'refusal', 100_000), 2)
    // Debounce must not stall forever after backward clock jump
    assert.equal(auto.recordPressure('wifi', false, cfg, 'refusal', 50_000), 1)
    // Evaluation & recovery must not stall forever after backward clock jump
    const scaled = auto.evaluate({
      laneId: 'wifi',
      metered: false,
      activeStreams: 1,
      streamsReceivingBytes: 1,
      hasWaitingWork: true,
      diskBehind: false,
      cfg,
      now: 40_000
    })
    assert.equal(scaled, 2)
  })
})
