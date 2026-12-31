import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { UsageHour } from '@shared/types'
import { allocatePercents, formatUnifiedVolumes } from '../src/renderer/src/lib/format'
import { normalizeDecimalInput } from '../src/renderer/src/lib/decimalInput'
import { buildLaneToneMap } from '../src/renderer/src/lib/laneColors'
import {
  aggregateTaskBreakdowns,
  buildTopTaskMetrics,
  calendarDaySpan,
  customRangeMinDate,
  resolveUsageRetentionDays
} from '../src/renderer/src/lib/usageMath'

describe('UsagePage range math & formatters', () => {
  it('derives custom date picker lower bound from retentionDays instead of hardcoded 89 days', () => {
    const anchor = new Date(2026, 11, 27, 12, 0, 0).getTime()
    assert.equal(customRangeMinDate(anchor, 366), '2025-12-27')
    assert.equal(customRangeMinDate(anchor, undefined), '2025-12-27')
    assert.equal(customRangeMinDate(anchor, 90), '2026-09-29')
    assert.equal(customRangeMinDate(anchor, 1), '2026-12-27')
  })

  it('scopes top-task offPeak and laneShares strictly to selected buckets (never lifetime record)', () => {
    const day1: UsageHour = {
      t: new Date(2026, 11, 1, 3, 0).getTime(),
      down: 1000,
      up: 0,
      offPeak: 1000,
      kinds: { http: { down: 1000, up: 0 } },
      categories: { video: { down: 1000, up: 0 } },
      hosts: { 'a.example': { down: 1000, up: 0 } },
      tasks: { t1: { down: 1000, up: 0 } },
      lanes: { wifi: { down: 1000, offPeak: 1000 } },
      taskOffPeak: { t1: 1000 },
      taskLanes: { t1: { wifi: 1000 } }
    }
    const day2: UsageHour = {
      t: new Date(2026, 11, 27, 14, 0).getTime(),
      down: 500,
      up: 0,
      kinds: { http: { down: 500, up: 0 } },
      categories: { video: { down: 500, up: 0 } },
      hosts: { 'a.example': { down: 500, up: 0 } },
      tasks: { t1: { down: 500, up: 0 } },
      lanes: { sim: { down: 500 } },
      taskLanes: { t1: { sim: 500 } }
    }

    const roundPct = (part: number, total: number): number =>
      total > 0 ? Math.round((part / total) * 100) : 0

    // Range containing ONLY day2 (today): must show 0 off-peak and 100% sim, NOT lifetime 1000/1500
    const todayBreakdown = aggregateTaskBreakdowns([day2])
    const todayMetrics = buildTopTaskMetrics('t1', 500, todayBreakdown, { wifi: 'Home Wi-Fi', sim: 'SIM' }, roundPct)
    assert.equal(todayMetrics.offPeak, 0)
    assert.deepEqual(todayMetrics.laneShares, [{ laneId: 'sim', label: 'SIM', bytes: 500, pct: 100 }])

    // Range containing BOTH day1 and day2: combines accurately
    const bothBreakdown = aggregateTaskBreakdowns([day1, day2])
    const bothMetrics = buildTopTaskMetrics('t1', 1500, bothBreakdown, { wifi: 'Home Wi-Fi', sim: 'SIM' }, roundPct)
    assert.equal(bothMetrics.offPeak, 1000)
    assert.deepEqual(bothMetrics.laneShares, [
      { laneId: 'wifi', label: 'Home Wi-Fi', bytes: 1000, pct: 67 },
      { laneId: 'sim', label: 'SIM', bytes: 500, pct: 33 }
    ])
  })

  it('clamps offPeak to rangeDown and formats unified binary volumes & 100%-sum percents', () => {
    const metrics = buildTopTaskMetrics(
      't1',
      200,
      { offPeakByTask: { t1: 999 }, lanesByTask: {} },
      {},
      (p, t) => Math.round((p / t) * 100)
    )
    assert.equal(metrics.offPeak, 200)

    const pcts = allocatePercents([1, 1, 1])
    assert.equal(pcts.reduce((a, b) => a + b, 0), 100)
    assert.deepEqual(allocatePercents([0, 0]), [0, 0])

    const vols = formatUnifiedVolumes([2 * 1024 ** 3, 512 * 1024 ** 2, 10 * 1024 ** 2])
    assert.deepEqual(vols, ['2.0 GB', '0.5 GB', '< 0.1 GB'])
  })

  it('S6-G & S6-J: maps raw "other" lane key via __other__ label and computes DST-safe calendar dates', () => {
    const roundPct = (p: number, t: number): number => (t > 0 ? Math.round((p / t) * 100) : 0)
    const metrics = buildTopTaskMetrics(
      't1',
      100,
      { offPeakByTask: {}, lanesByTask: { t1: { other: 100 } } },
      { __other__: 'سایر' },
      roundPct
    )
    assert.deepEqual(metrics.laneShares, [{ laneId: 'other', label: 'سایر', bytes: 100, pct: 100 }])

    // DST spring-forward / fall-back safe inclusive calendar day counts
    assert.equal(
      calendarDaySpan(new Date(2026, 2, 8, 0, 30).getTime(), new Date(2026, 2, 9, 0, 30).getTime()),
      2
    )
    assert.equal(
      calendarDaySpan(new Date(2026, 10, 1, 0, 30).getTime(), new Date(2026, 10, 2, 0, 30).getTime()),
      2
    )
    // Leap-year date check: 366 days back from 2028-03-01 is 2027-03-02
    assert.equal(customRangeMinDate(new Date(2028, 2, 1, 0, 15).getTime(), 366), '2027-03-02')
  })

  it('S6-A/F/K/L/M: keeps all 4 locales in parity, uses MB/s speed units, and discloses all probe hosts', () => {
    const i18nFiles = [
      'src/renderer/src/i18n.ts',
      'src/renderer/src/locales/fa.ts',
      'src/renderer/src/locales/ja.ts',
      'src/renderer/src/locales/ru.ts'
    ]
    const ts = i18nFiles.map((f) => fs.readFileSync(path.resolve(process.cwd(), f), 'utf8')).join('\n')

    // Parity across all 4 locales for multi-network, accessibility, and loading keys
    const keys = [
      'mnVpnLoading',
      'mnVpnRouteUnknownNote',
      'mnGlobalProxyNote',
      'mnCustomTestNote',
      'mnQuotaUnit',
      'mnQuotaPeriodLabel',
      'mnShowIspNames',
      'mnShowIspNamesHint',
      'mnTestNote',
      'mnEditLabel',
      'mnProxyLabelPlaceholder'
    ]
    for (const k of keys) {
      const count = [...ts.matchAll(new RegExp(`\\b${k}\\s*:`, 'g'))].length
      assert.equal(count, 4, `expected ${k} in all 4 locales, got ${count}`)
    }

    // Speed unit must match binary MB/s math (never Mbps / megabits)
    const speedMbpsLabels = [...ts.matchAll(/\bmbps:\s*'([^']*)'/g)].map((m) => m[1])
    assert.deepEqual(speedMbpsLabels, ['MB/s', 'MB/s', 'MB/s', 'МБ/с'])

    // Persian spelling unified to پروکسی and no unverified "no-log" claim
    assert.equal(ts.includes('پراکسی'), false)
    assert.equal(/no[- ]log/i.test(ts), false)
    assert.equal(ts.includes("'os-bound': 'بایند رابط سیستم‌عامل'"), true)

    // Conditional IP-echo endpoints & ISP lookup endpoint disclosed in all 4 locales
    const testNotes = [...ts.matchAll(/\bmnTestNote:\s*'([^']*)'/g)].map((m) => m[1])
    assert.equal(testNotes.length, 4)
    for (const note of testNotes) {
      for (const host of ['api.ipify.org', '1.1.1.1', 'icanhazip.com', 'ifconfig.me']) {
        assert.equal(note.includes(host), true, `missing ${host} in mnTestNote: ${note}`)
      }
    }
    const ispHints = [...ts.matchAll(/\bmnShowIspNamesHint:\s*'([^']*)'/g)].map((m) => m[1])
    assert.equal(ispHints.length, 4)
    for (const hint of ispHints) {
      assert.equal(hint.includes('isp-api.net-merge.org'), true)
    }

    // Custom test note placeholder parity across all 4 locales
    const customNotes = [...ts.matchAll(/\bmnCustomTestNote:\s*'([^']*)'/g)].map((m) => m[1])
    assert.equal(customNotes.length, 4)
    for (const note of customNotes) {
      assert.equal(note.includes('{host}'), true)
    }

    // Unknown VPN route note must never claim "all traffic goes through VPN"
    const blockedNotes = [...ts.matchAll(/\bmnVpnBlockedNote:\s*'([^']*)'/g)].map((m) => m[1])
    assert.equal(blockedNotes.length, 4)
    for (const note of blockedNotes) {
      assert.equal(/all traffic goes through vpn|همهٔ ترافیک از vpn|весь трафик проходит через vpn/i.test(note), false)
    }
  })

  it('Claude 6 & Astra S6: normalizes Persian/Arabic decimals safely and stabilizes lane colors across reordering', () => {
    assert.equal(Number(normalizeDecimalInput('۵۰۰')), 500)
    assert.equal(Number(normalizeDecimalInput('۲٫۵')), 2.5)
    assert.equal(Number(normalizeDecimalInput('١٢')), 12)
    assert.equal(Number(normalizeDecimalInput('1,5')), 1.5)
    assert.equal(Number(normalizeDecimalInput(' 12.25 ')), 12.25)
    assert.ok(Number.isNaN(Number(normalizeDecimalInput('1,000'))))

    const mapA = buildLaneToneMap(['wifi', 'sim', 'proxy:a'], false)
    const mapB = buildLaneToneMap(['proxy:a', 'wifi'], false)
    assert.deepEqual(mapA.get('wifi'), mapB.get('wifi'))
    assert.deepEqual(mapA.get('proxy:a'), mapB.get('proxy:a'))

    // Distinct active lanes colliding on FNV-1a mod palette length must get distinct colors,
    // deterministically invariant to input ordering.
    const fwd = buildLaneToneMap(['Wi-Fi', 'usb:R5CT12345', 'proxy:de-vps'], false)
    const rev = buildLaneToneMap(['proxy:de-vps', 'usb:R5CT12345', 'Wi-Fi'], false)
    const colors = new Set([...fwd.values()].map((t) => t.solid))
    assert.equal(colors.size, 3)
    assert.deepEqual(fwd.get('Wi-Fi'), rev.get('Wi-Fi'))
    assert.deepEqual(fwd.get('usb:R5CT12345'), rev.get('usb:R5CT12345'))
    assert.deepEqual(fwd.get('proxy:de-vps'), rev.get('proxy:de-vps'))
  })

  it('uses resolveUsageRetentionDays as single source of truth and redacts malformed proxyLaneUrl in UI', () => {
    assert.equal(resolveUsageRetentionDays(undefined), 366)
    assert.equal(resolveUsageRetentionDays(0), 366)
    assert.equal(resolveUsageRetentionDays(Number.NaN), 366)
    assert.equal(resolveUsageRetentionDays(90), 90)
    assert.equal(resolveUsageRetentionDays(180.9), 180)

    const mnSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/src/components/MultiNetworkSettings.tsx'),
      'utf8'
    )
    assert.equal(mnSrc.includes('proxyLaneLabel(lane.proxyUrl'), true)
    assert.equal(mnSrc.includes('parsed.ok && parsed.proxy ? proxyEndpoint(parsed.proxy) : lane.proxyUrl'), false)

    const usageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/src/components/UsagePage.tsx'),
      'utf8'
    )
    assert.equal(usageSrc.includes('resolveUsageRetentionDays(retentionDays)'), true)
    assert.equal(usageSrc.includes('Math.min(366, calendarDaySpan'), false)

    // resetLaneUsage must not reference `g` before `const g = t.settings.general` inside MultiNetworkSettings
    const mnBodyIdx = mnSrc.indexOf('export function MultiNetworkSettings')
    assert.ok(mnBodyIdx >= 0)
    assert.ok(
      mnSrc.indexOf('const g = t.settings.general', mnBodyIdx) <
        mnSrc.indexOf('const resetLaneUsage', mnBodyIdx)
    )

    // DetailPanel must render LaneMonitor for both http and podcast tasks (both run on HttpEngine)
    const detailSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/src/components/DetailPanel.tsx'),
      'utf8'
    )
    assert.equal(detailSrc.includes("(task.kind === 'http' || task.kind === 'podcast') && task.lanes && task.lanes.length > 0"), true)
    assert.equal(detailSrc.includes("task.kind === 'http' && task.lanes && task.lanes.length > 0"), false)
  })
})
