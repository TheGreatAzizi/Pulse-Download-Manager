import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  describeFetchError,
  ipv4Subnet,
  isInOffPeakWindow,
  isLaneOffPeak,
  normalizeNetworkLanes,
  proxyLaneLabel
} from '@shared/network'
import {
  LaneQuotaLedger,
  localBillingCycleKey,
  nextBillingResetDate,
  normalizeLaneUsage
} from '../src/main/laneQuota'

function localTs(y: number, m: number, d: number, h: number, min = 0): number {
  return new Date(y, m - 1, d, h, min, 0, 0).getTime()
}

describe('off-peak night window helpers', () => {
  it('handles same-day and overnight wrap windows and rejects equal start/end', () => {
    assert.equal(isInOffPeakWindow(localTs(2026, 12, 27, 2, 0), '02:00', '07:00'), true)
    assert.equal(isInOffPeakWindow(localTs(2026, 12, 27, 6, 59), '02:00', '07:00'), true)
    assert.equal(isInOffPeakWindow(localTs(2026, 12, 27, 7, 0), '02:00', '07:00'), false)
    assert.equal(isInOffPeakWindow(localTs(2026, 12, 27, 1, 59), '02:00', '07:00'), false)

    assert.equal(isInOffPeakWindow(localTs(2026, 12, 27, 23, 30), '23:00', '06:00'), true)
    assert.equal(isInOffPeakWindow(localTs(2026, 12, 27, 5, 59), '23:00', '06:00'), true)
    assert.equal(isInOffPeakWindow(localTs(2026, 12, 27, 6, 0), '23:00', '06:00'), false)

    assert.equal(isInOffPeakWindow(localTs(2026, 12, 27, 3, 0), '02:00', '02:00'), false)
    assert.equal(isLaneOffPeak({ quotaOffPeakEnabled: false, quotaOffPeakStart: '02:00', quotaOffPeakEnd: '07:00' }, localTs(2026, 12, 27, 3, 0)), false)
    assert.equal(isLaneOffPeak({ quotaOffPeakEnabled: true, quotaOffPeakStart: '02:00', quotaOffPeakEnd: '07:00' }, localTs(2026, 12, 27, 3, 0)), true)
  })
})

describe('LaneQuotaLedger & billing cycles', () => {
  it('computes calendar-aware billing cycle keys and clamps short months (Feb 28/29)', () => {
    assert.equal(localBillingCycleKey(localTs(2026, 12, 15, 12), 1), '2026-12')
    assert.equal(localBillingCycleKey(localTs(2026, 12, 14, 12), 15), '2026-11-15')
    assert.equal(localBillingCycleKey(localTs(2026, 12, 15, 12), 15), '2026-12-15')

    // Non-leap February 2026 has 28 days
    assert.equal(localBillingCycleKey(localTs(2026, 3, 1, 12), 31), '2026-02-28')
    assert.equal(nextBillingResetDate(localTs(2026, 2, 10, 12), 31), '2026-02-28')

    // Leap February 2028 has 29 days
    assert.equal(localBillingCycleKey(localTs(2028, 3, 1, 12), 31), '2028-02-29')
    assert.equal(nextBillingResetDate(localTs(2028, 2, 10, 12), 31), '2028-02-29')
  })

  it('prevents concurrent reservation overshoot and rolls over daily/monthly counters', () => {
    const day1 = localTs(2026, 12, 27, 12)
    const day2 = localTs(2026, 12, 28, 12)
    const nextMonth = localTs(2027, 1, 2, 12)
    const ledger = new LaneQuotaLedger({}, day1)
    const lane = {
      id: 'wifi',
      quotaLimitBytes: 1000,
      quotaPeriod: 'daily' as const,
      quotaResetDay: 1
    }

    const r1 = ledger.reserve(lane, 700, day1)
    const r2 = ledger.reserve(lane, 700, day1)
    assert.equal(r1, 700)
    assert.equal(r2, 300)
    assert.equal(ledger.reserve(lane, 100, day1), 0)

    ledger.settle('wifi', r1, 650, day1)
    ledger.settle('wifi', r2, 300, day1)
    assert.equal(ledger.used('wifi', 'daily', day1), 950)
    assert.equal(ledger.remaining(lane, day1), 50)

    // Next day resets daily, keeps monthly & total
    assert.equal(ledger.used('wifi', 'daily', day2), 0)
    assert.equal(ledger.used('wifi', 'monthly', day2), 950)
    assert.equal(ledger.remaining(lane, day2), 1000)

    // Next month resets monthly, keeps total
    assert.equal(ledger.used('wifi', 'monthly', nextMonth), 0)
    assert.equal(ledger.snapshot(nextMonth).wifi?.total, 950)
  })

  it('exempts off-peak bytes from paid quota and tracks them separately', () => {
    const night = localTs(2026, 12, 27, 3, 30)
    const morning = localTs(2026, 12, 27, 9, 0)
    const ledger = new LaneQuotaLedger({}, morning)
    const lane = {
      id: 'sim',
      quotaLimitBytes: 500,
      quotaPeriod: 'monthly' as const,
      quotaResetDay: 1,
      quotaOffPeakEnabled: true,
      quotaOffPeakStart: '02:00',
      quotaOffPeakEnd: '07:00'
    }

    ledger.settle('sim', 0, 500, morning, 1, false)
    assert.equal(ledger.isReached(lane, morning), true)
    assert.equal(ledger.isReached(lane, night), false)
    assert.equal(ledger.remaining(lane, night), Infinity)
    assert.equal(ledger.reserve(lane, 1000, night), 0)

    ledger.settle('sim', 0, 2000, night, 1, true)
    const snap = ledger.snapshot(morning)
    assert.equal(snap.sim.monthly, 500)
    assert.equal(snap.sim.offPeakMonthly, 2000)
    assert.equal(snap.sim.offPeakTotal, 2000)
  })

  it('preserves active cycle usage when resetDay changes mid-cycle and clears completed Feb cycle', () => {
    const midDec = localTs(2026, 12, 20, 12)
    const ledger = new LaneQuotaLedger({}, midDec)
    ledger.settle('lan', 0, 4000, midDec, 1, false)
    assert.equal(ledger.used('lan', 'monthly', midDec, 15), 4000)

    // Completed 28-day February cycle (resetDay 31 -> 2026-01-31..2026-02-28) must NOT leak into March 1
    const normalized = normalizeLaneUsage(
      {
        lan: {
          total: 9000,
          daily: 1000,
          dailyKey: '2026-02-27',
          monthly: 5000,
          monthlyKey: '2026-01-31',
          monthlyResetDay: 31
        }
      },
      localTs(2026, 3, 1, 10)
    )
    assert.equal(normalized.lan.monthly, 0)
    assert.equal(normalized.lan.total, 9000)
  })

  it('migrates legacy proxy to proxy:legacy and preserves quotaResetDay even when limit is cleared', () => {
    const migrated = normalizeNetworkLanes([], 'socks5://127.0.0.1:1080')
    assert.equal(migrated.length, 1)
    assert.equal(migrated[0].id, 'proxy:legacy')

    const preserved = normalizeNetworkLanes([
      {
        id: 'wifi',
        kind: 'direct',
        label: 'Home',
        quotaLimitBytes: 0,
        quotaPeriod: 'daily',
        quotaResetDay: 17,
        quotaOffPeakEnabled: true,
        quotaOffPeakStart: '02:00',
        quotaOffPeakEnd: '07:00'
      }
    ])
    assert.equal(preserved[0].quotaResetDay, 17)
    assert.equal(preserved[0].quotaOffPeakEnabled, true)

    const ledger = new LaneQuotaLedger()
    assert.equal(ledger.remaining({ id: 'x', quotaLimitBytes: Number.NaN }), Infinity)
    assert.equal(ledger.isReached({ id: 'x', quotaLimitBytes: Number.NaN }), false)
    assert.equal(ledger.reserve({ id: 'x', quotaLimitBytes: Number.POSITIVE_INFINITY }, 100), 0)
  })

  it('S3-C: load() rejects while in-flight reservations exist so stale settles cannot corrupt new ones', () => {
    const t = localTs(2026, 12, 27, 12)
    const ledger = new LaneQuotaLedger({}, t)
    const lane = { id: 'sim', quotaLimitBytes: 1000, quotaPeriod: 'monthly' as const, quotaResetDay: 1 }
    assert.equal(ledger.reserve(lane, 600, t), 600)
    assert.equal(ledger.remaining(lane, t), 400)

    assert.throws(
      () =>
        ledger.load(
          {
            sim: {
              total: 200,
              daily: 200,
              dailyKey: '2026-12-27',
              monthly: 200,
              monthlyKey: '2026-12'
            }
          },
          t
        ),
      /outstanding reservations/
    )
    assert.equal(ledger.reservedOf('sim'), 600)
    assert.equal(ledger.remaining(lane, t), 400)
    ledger.settle('sim', 600, 0, t)
    assert.equal(ledger.reservedOf('sim'), 0)
    ledger.load(
      {
        sim: {
          total: 200,
          daily: 200,
          dailyKey: '2026-12-27',
          monthly: 200,
          monthlyKey: '2026-12'
        }
      },
      t
    )
    assert.equal(ledger.remaining(lane, t), 800)
  })

  it('Astra S3: commits reset-day changes immediately and protects current period from late callbacks', () => {
    const dec20 = localTs(2026, 12, 20, 12)
    const jan2 = localTs(2027, 1, 2, 12)
    const jan15 = localTs(2027, 1, 15, 0)
    const ledger = new LaneQuotaLedger({}, dec20)
    ledger.settle('lan', 0, 4000, dec20, 1, false)
    ledger.setBillingResetDay('lan', 15, dec20)
    const reloaded = new LaneQuotaLedger(ledger.snapshot(dec20), dec20)
    assert.equal(reloaded.used('lan', 'monthly', jan2, 15), 4000)
    assert.equal(reloaded.used('lan', 'monthly', jan15, 15), 0)

    // Late callback from yesterday/previous month must NOT zero today's or current month's usage
    const today = localTs(2027, 1, 2, 0, 1)
    const yesterday = localTs(2027, 1, 1, 23, 59)
    const prevMonth = localTs(2026, 12, 20, 12)
    const l2 = new LaneQuotaLedger({}, today)
    l2.settle('sim', 0, 300, today, 1, false)
    l2.settle('sim', 0, 20, yesterday, 1, false)
    l2.settle('sim', 0, 50, prevMonth, 1, false)
    assert.equal(l2.used('sim', 'daily', today, 1), 300)
    assert.equal(l2.used('sim', 'monthly', today, 1), 320)
    assert.equal(l2.snapshot(today).sim?.total, 370)
  })

  it('S3-D: handles 1 -> 15 -> 25 -> 1 reset transitions, short months, and year rollover accurately', () => {
    const dec20 = localTs(2026, 12, 20, 12)
    const ledger = new LaneQuotaLedger({}, dec20)
    // With downloads on each transition: usage must neither be lost nor double-counted.
    ledger.settle('lan', 0, 1000, dec20, 1, false)
    assert.equal(ledger.used('lan', 'monthly', dec20, 15), 1000)
    ledger.settle('lan', 0, 500, dec20, 15, false)
    assert.equal(ledger.used('lan', 'monthly', dec20, 25), 1500)
    ledger.settle('lan', 0, 250, dec20, 25, false)
    assert.equal(ledger.used('lan', 'monthly', dec20, 1), 1750)
    ledger.settle('lan', 0, 50, dec20, 1, false)
    assert.equal(ledger.used('lan', 'monthly', dec20, 1), 1800)

    // Without intervening downloads across resetDay = 1 -> 15 -> 25 -> 1
    const noDl = new LaneQuotaLedger(
      {
        lan: { total: 4000, daily: 0, dailyKey: '2026-12-19', monthly: 4000, monthlyKey: '2026-12' }
      },
      dec20
    )
    assert.equal(noDl.used('lan', 'monthly', dec20, 15), 4000)
    assert.equal(noDl.used('lan', 'monthly', dec20, 25), 4000)
    assert.equal(noDl.used('lan', 'monthly', dec20, 1), 4000)

    // Custom monthly cycle crossing year boundary (Dec 15 -> Jan 5 stays active; Jan 15 resets!)
    const yearRoll = normalizeLaneUsage(
      {
        sim: {
          total: 7000,
          daily: 500,
          dailyKey: '2026-12-20',
          monthly: 3000,
          monthlyKey: '2026-12-15',
          monthlyResetDay: 15
        }
      },
      localTs(2027, 1, 5, 9)
    )
    assert.equal(yearRoll.sim.monthly, 3000)
    assert.equal(yearRoll.sim.monthlyKey, '2026-12-15')

    const yearRollReset = normalizeLaneUsage(
      {
        sim: {
          total: 7000,
          daily: 500,
          dailyKey: '2026-12-20',
          monthly: 3000,
          monthlyKey: '2026-12-15',
          monthlyResetDay: 15
        }
      },
      localTs(2027, 1, 15, 0)
    )
    assert.equal(yearRollReset.sim.monthly, 0)
    assert.equal(yearRollReset.sim.monthlyKey, '2027-01-15')

    // Leap Feb 29 (2028) and April 30 (2026) clamping
    assert.equal(localBillingCycleKey(localTs(2028, 2, 28, 23, 59), 29), '2028-01-29')
    assert.equal(localBillingCycleKey(localTs(2028, 2, 29, 0, 0), 29), '2028-02-29')
    assert.equal(localBillingCycleKey(localTs(2026, 4, 29, 23, 59), 31), '2026-03-31')
    assert.equal(localBillingCycleKey(localTs(2026, 4, 30, 0, 0), 31), '2026-04-30')
    assert.equal(localBillingCycleKey(localTs(2026, 5, 1, 12), 30), '2026-04-30')
  })

  it('Astra S3 #8/#9/#10: distinguishes AbortError vs TimeoutError, unwraps AggregateError IPv6, and rejects malformed IPv4 subnets', () => {
    assert.equal(describeFetchError(Object.assign(new Error('aborted'), { name: 'AbortError' }), 30_000), 'Request cancelled')
    assert.equal(describeFetchError(Object.assign(new Error('timeout'), { name: 'TimeoutError' }), 30_000), 'Timeout (30s)')
    const agg = new AggregateError(
      [
        Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED', address: '2001:db8::1', port: 443 })
      ],
      'all failed'
    )
    const wrapped = new TypeError('fetch failed', { cause: agg })
    assert.equal(describeFetchError(wrapped), 'ECONNREFUSED ([2001:db8::1]:443)')
    assert.equal(ipv4Subnet('192.168..5', '255.255.255.0'), undefined)
    assert.equal(ipv4Subnet('192.168.1.5', '255.255.255.0'), '192.168.1.0/24')
  })

  it('redacts embedded credentials in malformed proxyLaneLabel inputs and preserves future counters on backward clock skew in snapshot()', () => {
    const redacted1 = proxyLaneLabel('socks5://alice:s3cr3t@badhost:99999')
    assert.equal(redacted1.includes('s3cr3t'), false)
    assert.equal(redacted1.includes('alice'), false)
    const redacted2 = proxyLaneLabel('http://bob:hunter2@proxy.example:8080/path')
    assert.equal(redacted2.includes('hunter2'), false)
    assert.equal(redacted2.includes('bob'), false)
    for (const tricky of [
      'http://alice:p/w0rd@badhost:99999',
      'http://alice:p?s=1@badhost:99999',
      'http://alice:p#1@badhost:99999',
      'http://alice:p@ss/w0rd@badhost:99999',
      'http://alice:s3cr3t@badhost:99999?token=tok999'
    ]) {
      const label = proxyLaneLabel(tricky)
      assert.equal(label.includes('alice'), false, tricky)
      assert.equal(label.includes('w0rd'), false, tricky)
      assert.equal(label.includes('s3cr3t'), false, tricky)
      assert.equal(label.includes('tok999'), false, tricky)
      assert.equal(label.includes('badhost:99999'), true, tricky)
    }
    assert.equal(proxyLaneLabel('http://bob:s3cr3t@'), 'Proxy')
    assert.equal(proxyLaneLabel('bob:s3cr3t@'), 'Proxy')
    assert.equal(proxyLaneLabel('http://badhost:99999?token=tok999'), 'http://badhost:99999')
    assert.equal(proxyLaneLabel('http://bob:hunter2@127.0.0.1:8080'), 'HTTP 127.0.0.1:8080')

    const ledger = new LaneQuotaLedger()
    ledger.settle('wifi', 0, 5000, localTs(2026, 12, 20, 12), 1, false)
    ledger.settle('wifi', 0, 1200, localTs(2026, 12, 20, 3), 1, true)
    // System clock jumps backward to previous month & day
    const snap = ledger.snapshot(localTs(2026, 11, 15, 9))
    assert.equal(snap.wifi.dailyKey, '2026-12-20')
    assert.equal(snap.wifi.daily, 5000)
    assert.equal(snap.wifi.offPeakDaily, 1200)
    assert.equal(snap.wifi.monthlyKey, '2026-12')
    assert.equal(snap.wifi.monthly, 5000)
    assert.equal(snap.wifi.offPeakMonthly, 1200)

    // Restarting via normalizeLaneUsage() under backward clock skew must preserve future counters
    // just like snapshot(), while resetting malformed keys.
    const reloaded = normalizeLaneUsage(
      {
        wifi: snap.wifi,
        sim: {
          total: 9000,
          daily: 400,
          dailyKey: '2026-12-20',
          monthly: 3000,
          monthlyKey: '2026-12-15',
          monthlyResetDay: 15,
          offPeakDaily: 100,
          offPeakMonthly: 800
        },
        bad: {
          total: 500,
          daily: 200,
          dailyKey: 'not-a-date',
          monthly: 300,
          monthlyKey: 'invalid-key'
        }
      },
      localTs(2026, 11, 15, 9)
    )
    assert.equal(reloaded.wifi.dailyKey, '2026-12-20')
    assert.equal(reloaded.wifi.daily, 5000)
    assert.equal(reloaded.wifi.offPeakDaily, 1200)
    assert.equal(reloaded.wifi.monthlyKey, '2026-12')
    assert.equal(reloaded.wifi.monthly, 5000)
    assert.equal(reloaded.wifi.offPeakMonthly, 1200)
    assert.equal(reloaded.sim.dailyKey, '2026-12-20')
    assert.equal(reloaded.sim.daily, 400)
    assert.equal(reloaded.sim.monthlyKey, '2026-12-15')
    assert.equal(reloaded.sim.monthly, 3000)
    assert.equal(reloaded.sim.offPeakMonthly, 800)
    assert.equal(reloaded.bad.dailyKey, '2026-11-15')
    assert.equal(reloaded.bad.daily, 0)
    assert.equal(reloaded.bad.monthlyKey, '2026-11')
    assert.equal(reloaded.bad.monthly, 0)
  })

  it('tracks weekly quotas on Monday-start calendar weeks, isolates off-peak/reset, guards clock skew, and migrates legacy total', () => {
    const wed = localTs(2026, 12, 30, 12) // Wednesday Dec 30, 2026 (week starts Mon 2026-12-28)
    const sun = localTs(2027, 1, 3, 23, 59) // Same week across year boundary
    const nextMon = localTs(2027, 1, 4, 0, 1) // Next week starts Mon 2027-01-04
    const prevWeek = localTs(2026, 12, 27, 23, 59) // Backward clock skew

    const lane = {
      id: 'sim',
      quotaLimitBytes: 1000,
      quotaPeriod: 'weekly' as const,
      quotaResetDay: 1
    }
    const ledger = new LaneQuotaLedger({}, wed)
    ledger.settle('sim', 0, 600, wed, 1, false)
    ledger.settle('sim', 0, 250, sun, 1, false)
    ledger.settle('sim', 0, 500, sun, 1, true) // off-peak exempt
    assert.equal(ledger.used('sim', 'weekly', sun), 850)
    assert.equal(ledger.remaining(lane, sun), 150)
    assert.equal(ledger.snapshot(sun).sim?.weeklyKey, '2026-12-28')
    assert.equal(ledger.snapshot(sun).sim?.offPeakWeekly, 500)

    // Late callback from previous week must never rewind active week
    ledger.settle('sim', 0, 90, prevWeek, 1, false)
    assert.equal(ledger.used('sim', 'weekly', sun), 850)

    // Snapshot on backward clock skew preserves future week counter
    assert.equal(ledger.snapshot(prevWeek).sim?.weeklyKey, '2026-12-28')
    assert.equal(ledger.snapshot(prevWeek).sim?.weekly, 850)

    // Next Monday resets weekly counter cleanly while preserving lifetime total
    assert.equal(ledger.used('sim', 'weekly', nextMon), 0)
    assert.equal(ledger.remaining(lane, nextMon), 1000)
    assert.equal(ledger.snapshot(nextMon).sim?.total, 940)

    // Resetting weekly clears only weekly/offPeakWeekly, leaving daily & monthly intact
    const resetLedger = new LaneQuotaLedger({}, wed)
    resetLedger.settle('sim', 0, 400, wed, 1, false)
    resetLedger.settle('sim', 0, 120, wed, 1, true)
    resetLedger.reset('sim', 'weekly', wed, 1)
    assert.equal(resetLedger.used('sim', 'weekly', wed), 0)
    assert.equal(resetLedger.snapshot(wed).sim?.offPeakWeekly, undefined)
    assert.equal(resetLedger.used('sim', 'daily', wed), 400)
    assert.equal(resetLedger.used('sim', 'monthly', wed), 400)

    // Legacy quotaPeriod: 'total' falls back safely to 'monthly'
    const normalized = normalizeNetworkLanes([
      {
        id: 'legacy',
        kind: 'proxy',
        transport: 'unknown',
        label: 'Legacy',
        enabled: true,
        proxyUrl: 'http://127.0.0.1:8080',
        metered: false,
        maxSpeedBps: 0,
        maxBytesPerTask: 0,
        quotaLimitBytes: 5000,
        quotaPeriod: 'total' as never
      }
    ])
    assert.equal(normalized[0].quotaPeriod, 'monthly')
  })
})
