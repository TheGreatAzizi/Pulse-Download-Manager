import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { Store } from '../src/main/store'
import { DownloadManager } from '../src/main/manager'
import { UsageStore } from '../src/main/usage'

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-settings-durability-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

test('Store defaults auto-start off so a lost state file cannot re-enable login start', () => {
  const store = new Store({ file: join(process.cwd(), 'unused-settings-durability-state.json') })
  assert.equal(store.settings.launchAtStartup, false)
})

test('Store round-trips an explicit auto-start choice and keeps a settings backup', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'pulse-state.json')
    const store = new Store({ file })
    await store.load()
    store.patchSettings({ launchAtStartup: false })
    assert.equal(await store.flush(), true)

    const disk = JSON.parse(await readFile(file, 'utf8')) as {
      settings: { launchAtStartup: boolean }
    }
    assert.equal(disk.settings.launchAtStartup, false)
    const backup = JSON.parse(await readFile(`${file}.bak`, 'utf8')) as {
      settings: { launchAtStartup: boolean }
    }
    assert.equal(backup.settings.launchAtStartup, false)

    const reloaded = new Store({ file })
    await reloaded.load()
    assert.equal(reloaded.settings.launchAtStartup, false)
  })
})

test('Store recovers saved settings when the primary state file is corrupt', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'pulse-state.json')
    const store = new Store({ file })
    await store.load()
    store.patchSettings({ launchAtStartup: false })
    await store.flush()

    await writeFile(file, '{"version":1,"tasks":[', 'utf8')
    const reloaded = new Store({ file })
    await reloaded.load()
    assert.equal(reloaded.settings.launchAtStartup, false)
  })
})

test('Store keeps retrying a failed save beyond the old five-attempt limit', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'pulse-state.json')
    let failures = 6
    const store = new Store({
      file,
      retryBaseMs: 1,
      maxRetryDelayMs: 5,
      writeFile: async (path, data) => {
        if (path === file && failures-- > 0) throw new Error('simulated disk failure')
        await writeFile(path, data, 'utf8')
      }
    })
    store.patchSettings({ launchAtStartup: false })
    assert.equal(await store.flush(), false)

    const deadline = Date.now() + 2_000
    while (!existsSync(file) && Date.now() < deadline) await delay(10)
    assert.equal(existsSync(file), true)
    const disk = JSON.parse(await readFile(file, 'utf8')) as {
      settings: { launchAtStartup: boolean }
    }
    assert.equal(disk.settings.launchAtStartup, false)
    await store.dispose()
  })
})

test('Store flush waits for a change made while another write is in flight', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'pulse-state.json')
    let release!: () => void
    let enteredWrite = false
    const store = new Store({
      file,
      writeFile: async (path, data) => {
        if (!enteredWrite) {
          enteredWrite = true
          await new Promise<void>((done) => {
            release = done
          })
        }
        await writeFile(path, data, 'utf8')
      }
    })
    store.patchSettings({ launchAtStartup: true })
    const first = store.flush()
    await delay(10)
    store.patchSettings({ launchAtStartup: false })
    release()
    await first
    await store.flush()
    const disk = JSON.parse(await readFile(file, 'utf8')) as {
      settings: { launchAtStartup: boolean }
    }
    assert.equal(disk.settings.launchAtStartup, false)
  })
})

test('DownloadManager can persist and acknowledge an autostart change before the UI closes', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'pulse-state.json')
    const store = new Store({ file })
    await store.load()
    const usage = new UsageStore(dir)
    const manager = new DownloadManager({ store, usage, emit: () => undefined })
    manager.updateSettings({ launchAtStartup: false })
    assert.equal(await manager.persistSettings(), true)
    const disk = JSON.parse(await readFile(file, 'utf8')) as {
      settings: { launchAtStartup: boolean }
    }
    assert.equal(disk.settings.launchAtStartup, false)
    await manager.shutdown()
  })
})

test('NSIS uninstall hook preserves the Windows Run entry during an update', async () => {
  const text = await readFile(resolve(process.cwd(), 'resources/installer.nsh'), 'utf8')
  assert.match(text, /\$\{ifNot\}\s+\$\{isUpdated\}[\s\S]*DeleteRegValue[\s\S]*\$\{endIf\}/)
})