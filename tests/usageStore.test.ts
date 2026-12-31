import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { USAGE_RETENTION_DAYS, UsageStore } from '../src/main/usage'

describe('UsageStore', () => {
  it('records hourly per-lane, taskOffPeak, and taskLanes breakdowns and persists atomically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-usage-test-'))
    try {
      const store = new UsageStore(dir)
      const now = Date.now()
      store.record({
        id: 't1',
        name: 'ubuntu.iso',
        kind: 'http',
        host: 'releases.ubuntu.com',
        category: 'other',
        down: 1000,
        up: 0,
        offPeak: 400,
        lanes: {
          wifi: { down: 700, offPeak: 400 },
          sim: { down: 300 }
        },
        laneLabels: {
          wifi: 'Home Wi-Fi',
          sim: 'Phone Tether'
        },
        at: now
      })
      await store.flush()

      const reloaded = new UsageStore(dir)
      await reloaded.load()
      const snap = reloaded.snapshot()
      assert.equal(snap.retentionDays, USAGE_RETENTION_DAYS)
      assert.equal(snap.retentionDays, 366)
      assert.equal(snap.hours.length, 1)
      assert.equal(snap.hours[0].down, 1000)
      assert.equal(snap.hours[0].offPeak, 400)
      assert.deepEqual(snap.hours[0].taskOffPeak, { t1: 400 })
      assert.deepEqual(snap.hours[0].taskLanes, { t1: { wifi: 700, sim: 300 } })
      assert.equal(snap.laneLabels?.wifi, 'Home Wi-Fi')

      const cleared = await reloaded.clear()
      assert.equal(cleared.hours.length, 0)
      assert.equal(cleared.tasks.length, 0)
      assert.deepEqual(cleared.laneLabels, {})
      await store.dispose()
      await reloaded.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('prunes records older than 366 days and drops orphaned lane labels', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-usage-prune-'))
    try {
      const now = Date.now()
      const oldTs = now - 380 * 24 * 60 * 60 * 1000
      const freshTs = now - 2 * 24 * 60 * 60 * 1000
      const raw = {
        version: 2,
        hours: [
          {
            t: oldTs,
            down: 500,
            up: 0,
            kinds: { http: { down: 500, up: 0 } },
            categories: { other: { down: 500, up: 0 } },
            hosts: { 'old.example': { down: 500, up: 0 } },
            tasks: { oldTask: { down: 500, up: 0 } },
            lanes: { oldLane: { down: 500 } }
          },
          {
            t: freshTs,
            down: 300,
            up: 0,
            kinds: { http: { down: 300, up: 0 } },
            categories: { other: { down: 300, up: 0 } },
            hosts: { 'new.example': { down: 300, up: 0 } },
            tasks: { newTask: { down: 300, up: 0 } },
            lanes: { freshLane: { down: 300 } }
          }
        ],
        tasks: [
          { id: 'oldTask', name: 'old', kind: 'http', host: 'old.example', category: 'other', down: 500, up: 0, lanes: { oldLane: 500 }, firstAt: oldTs, lastAt: oldTs },
          { id: 'newTask', name: 'new', kind: 'http', host: 'new.example', category: 'other', down: 300, up: 0, lanes: { freshLane: 300 }, firstAt: freshTs, lastAt: freshTs }
        ],
        laneLabels: { oldLane: 'Gone', freshLane: 'Active' }
      }
      await writeFile(join(dir, 'pulse-usage.json'), JSON.stringify(raw), 'utf8')

      const store = new UsageStore(dir)
      await store.load()
      const snap = store.snapshot()
      assert.equal(snap.hours.length, 1)
      assert.equal(snap.tasks.length, 1)
      assert.equal(snap.laneLabels?.oldLane, undefined)
      assert.equal(snap.laneLabels?.freshLane, 'Active')

      await store.flush()
      const disk = JSON.parse(await readFile(join(dir, 'pulse-usage.json'), 'utf8'))
      assert.equal(disk.hours.length, 1)
      assert.equal(disk.laneLabels.oldLane, undefined)

      // Fresh nested directory that does not exist yet must be created before writeFileAtomic
      const nestedDir = join(dir, 'nested', 'profile')
      const fresh = new UsageStore(nestedDir)
      fresh.record({
        id: 't2',
        name: 'fresh.bin',
        kind: 'http',
        host: 'example.com',
        category: 'other',
        down: 128,
        up: 0,
        at: now
      })
      await fresh.flush()
      const nestedDisk = JSON.parse(await readFile(join(nestedDir, 'pulse-usage.json'), 'utf8'))
      assert.equal(nestedDisk.hours[0].down, 128)
      await store.dispose()
      await fresh.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S3-A: reconciles lane down/offPeak sums so lanes never exceed task down or offPeak', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-usage-reconcile-'))
    try {
      const store = new UsageStore(dir)
      const now = Date.now()
      store.record({
        id: 'over',
        name: 'over.bin',
        kind: 'http',
        host: 'example.com',
        category: 'other',
        down: 100,
        up: 0,
        offPeak: 40,
        lanes: {
          a: { down: 80, offPeak: 80 },
          b: { down: 80, offPeak: 30 },
          bad: { down: Number.NaN, offPeak: 10 },
          neg: { down: -50, offPeak: 0 }
        },
        at: now
      })
      const snap = store.snapshot()
      const h = snap.hours[0]
      assert.equal(h.down, 100)
      assert.equal(h.offPeak, 40)
      const sumLaneDown = Object.values(h.lanes ?? {}).reduce((s, v) => s + v.down, 0)
      const sumLaneOffPeak = Object.values(h.lanes ?? {}).reduce((s, v) => s + (v.offPeak ?? 0), 0)
      assert.equal(sumLaneDown, 100)
      assert.equal(sumLaneOffPeak, 40)
      for (const v of Object.values(h.lanes ?? {})) {
        assert.ok((v.offPeak ?? 0) <= v.down)
      }
      assert.equal(h.lanes?.bad, undefined)
      assert.equal(h.lanes?.neg, undefined)

      // Exact taskLanes sum must also respect down
      const taskLaneSum = Object.values(h.taskLanes?.over ?? {}).reduce((s, n) => s + n, 0)
      assert.equal(taskLaneSum, 100)

      // Empty lanes map adds no lane object
      store.record({
        id: 'empty',
        name: 'empty.bin',
        kind: 'http',
        host: 'example.com',
        category: 'other',
        down: 50,
        up: 0,
        lanes: {},
        at: now + 3_600_000
      })
      assert.equal(store.snapshot().hours[1].lanes, undefined)

      // Astra S3 #4: whitespace-distinct keys that trim to the same ID must sum, never overwrite
      store.record({
        id: 'trimdup',
        name: 'dup.bin',
        kind: 'http',
        host: 'example.com',
        category: 'other',
        down: 100,
        up: 0,
        lanes: {
          sim: { down: 60 },
          ' sim ': { down: 40 }
        },
        at: now + 7_200_000
      })
      assert.equal(store.snapshot().hours[2].lanes?.sim?.down, 100)
      await store.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S3-B: trimLanes merges into existing large "other" bucket without overwriting bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-usage-trim-'))
    try {
      const now = Date.now()
      const lanes: Record<string, { down: number; offPeak?: number }> = {
        other: { down: 10_000, offPeak: 2_000 }
      }
      let expectedTotal = 10_000
      let expectedOffPeak = 2_000
      for (let i = 1; i <= 15; i++) {
        const d = 1000 - i * 10
        const o = i % 2 === 0 ? 50 : 0
        lanes[`lane-${i}`] = o > 0 ? { down: d, offPeak: o } : { down: d }
        expectedTotal += d
        expectedOffPeak += o
      }
      // Write 16 lanes (with 'other' ranked #1) to disk, then record a 17th lane to trigger trimLanes.
      await writeFile(
        join(dir, 'pulse-usage.json'),
        JSON.stringify({
          version: 2,
          hours: [
            {
              t: new Date(now).setMinutes(0, 0, 0),
              down: expectedTotal,
              up: 0,
              offPeak: expectedOffPeak,
              kinds: { http: { down: expectedTotal, up: 0 } },
              categories: { other: { down: expectedTotal, up: 0 } },
              hosts: { 'example.com': { down: expectedTotal, up: 0 } },
              tasks: { t0: { down: expectedTotal, up: 0 } },
              lanes
            }
          ],
          tasks: [],
          laneLabels: {}
        }),
        'utf8'
      )

      const store = new UsageStore(dir)
      await store.load()
      store.record({
        id: 't17',
        name: 'extra.bin',
        kind: 'http',
        host: 'example.com',
        category: 'other',
        down: 500,
        up: 0,
        offPeak: 100,
        lanes: { 'lane-16': { down: 500, offPeak: 100 } },
        at: now
      })
      expectedTotal += 500
      expectedOffPeak += 100

      const h = store.snapshot().hours[0]
      assert.equal(Object.keys(h.lanes ?? {}).length, 16)
      const actualTotal = Object.values(h.lanes ?? {}).reduce((s, v) => s + v.down, 0)
      const actualOffPeak = Object.values(h.lanes ?? {}).reduce((s, v) => s + (v.offPeak ?? 0), 0)
      assert.equal(actualTotal, expectedTotal)
      assert.equal(actualOffPeak, expectedOffPeak)
      assert.ok((h.lanes?.other?.down ?? 0) > 10_000, 'existing other bucket must grow, not be overwritten')
      assert.ok((h.lanes?.other?.offPeak ?? 0) >= 2_000)
      await store.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('S3-E: loads legacy JSON without taskOffPeak/taskLanes, sequences flush/clear/dispose, and handles backward clock skew', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-usage-legacy-'))
    try {
      const now = Date.now()
      const legacy = {
        version: 1,
        hours: [
          {
            t: now - 1000,
            down: 400,
            up: 10,
            kinds: { http: { down: 400, up: 10 } },
            categories: { other: { down: 400, up: 10 } },
            hosts: { 'legacy.example': { down: 400, up: 10 } },
            tasks: { legacyTask: { down: 400, up: 10 } }
          }
        ],
        tasks: [
          {
            id: 'legacyTask',
            name: 'old.zip',
            kind: 'http',
            host: 'legacy.example',
            category: 'other',
            down: 400,
            up: 10,
            firstAt: now - 1000,
            lastAt: now - 1000
          }
        ]
      }
      await writeFile(join(dir, 'pulse-usage.json'), JSON.stringify(legacy), 'utf8')
      const store = new UsageStore(dir)
      await store.load()
      assert.equal(store.snapshot().hours[0].taskOffPeak, undefined)
      assert.equal(store.snapshot().hours[0].taskLanes, undefined)

      // Backward clock skew: record at future time, then at earlier time (prune must not stall)
      store.record({
        id: 'future',
        name: 'f.bin',
        kind: 'http',
        host: 'example.com',
        category: 'other',
        down: 100,
        up: 0,
        at: now + 300_000
      })
      store.record({
        id: 'skew',
        name: 's.bin',
        kind: 'http',
        host: 'example.com',
        category: 'other',
        down: 100,
        up: 0,
        at: now
      })

      // Concurrent flush followed immediately by clear must leave empty persisted file
      const f1 = store.flush()
      const cleared = await store.clear()
      await f1
      assert.equal(cleared.hours.length, 0)
      await store.dispose()
      const onDisk = JSON.parse(await readFile(join(dir, 'pulse-usage.json'), 'utf8'))
      assert.equal(onDisk.hours.length, 0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('Astra S3 #5 & #6: enforces disk load task invariants and preserves labels referenced in hour.taskLanes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulse-usage-invariants-'))
    let store: UsageStore | undefined
    try {
      const now = Date.now()
      await writeFile(
        join(dir, 'pulse-usage.json'),
        JSON.stringify({
          version: 2,
          hours: [
            {
              t: new Date(now).setMinutes(0, 0, 0),
              down: 100,
              up: 0,
              offPeak: 40,
              kinds: { http: { down: 100, up: 0 } },
              categories: { other: { down: 100, up: 0 } },
              hosts: { 'example.com': { down: 100, up: 0 } },
              tasks: { t1: { down: 100, up: 0 } },
              lanes: { other: { down: 100, offPeak: 40 } },
              taskOffPeak: { t1: 150, ghost: 20 },
              taskLanes: { t1: { keptOnlyHere: 160 }, ghost: { gLane: 10 } }
            }
          ],
          tasks: [
            {
              id: 't1',
              name: 'file.bin',
              kind: 'http',
              host: 'example.com',
              category: 'other',
              down: 100,
              up: 0,
              lanes: { a: 80, b: 80 },
              firstAt: now,
              lastAt: now
            }
          ],
          laneLabels: { keptOnlyHere: 'Kept Label', gLane: 'Ghost Label' }
        }),
        'utf8'
      )
      store = new UsageStore(dir)
      await store.load()
      const snap = store.snapshot()
      const h = snap.hours[0]
      assert.deepEqual(h.taskOffPeak, { t1: 40 })
      assert.deepEqual(h.taskLanes, { t1: { keptOnlyHere: 100 } })
      assert.equal(Object.values(snap.tasks[0].lanes ?? {}).reduce((s, n) => s + n, 0), 100)
      assert.equal(snap.laneLabels?.keptOnlyHere, 'Kept Label')
      assert.equal(snap.laneLabels?.gLane, undefined)
    } finally {
      try {
        await store?.dispose()
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  })
})
