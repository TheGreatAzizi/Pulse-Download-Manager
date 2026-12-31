import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { LmsAccountStore, type LmsCrypto } from '../src/main/lms/accounts.js'
import { LmsError, type LmsProfile } from '../src/main/lms/types.js'
import { createTestCourseProfile, TEST_COURSE_ORIGIN } from './lms-test-profile.js'

const USERNAME = 'course-user'
const PASSWORD = 'secret-pass-123'
const TOKEN = 'tok-should-never-hit-disk'

function fakeCrypto(available = true): LmsCrypto {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value: string) =>
      Buffer.from('ENC:' + Buffer.from(value, 'utf8').reverse().toString('base64'), 'utf8'),
    decryptString: (buffer: Buffer) => {
      const text = buffer.toString('utf8')
      if (!text.startsWith('ENC:')) throw new Error('bad ciphertext')
      return Buffer.from(text.slice(4), 'base64').reverse().toString('utf8')
    }
  }
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-lms-accounts-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('account store encrypts secrets, lists safe metadata and never writes plaintext', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'lms-accounts.json')
    const store = new LmsAccountStore(file, fakeCrypto(), [createTestCourseProfile()])
    const summary = await store.save({
      profileId: 'test-course',
      fields: { username: USERNAME, password: PASSWORD }
    })
    assert.equal(summary.profileId, 'test-course')
    assert.equal(summary.origin, TEST_COURSE_ORIGIN)
    assert.ok(summary.displayId.includes('***'))
    assert.notEqual(summary.displayId, USERNAME)
    assert.doesNotMatch(JSON.stringify(summary), new RegExp(PASSWORD))
    assert.equal((summary as unknown as Record<string, unknown>).password, undefined)
    assert.equal((summary as unknown as Record<string, unknown>).fields, undefined)

    const raw = await readFile(file, 'utf8')
    assert.doesNotMatch(raw, new RegExp(USERNAME))
    assert.doesNotMatch(raw, new RegExp(PASSWORD))
    assert.doesNotMatch(raw, new RegExp(TOKEN))
    assert.doesNotMatch(raw, /"username"/)
    assert.doesNotMatch(raw, /"password"/)
    const parsed = JSON.parse(raw) as { version: number; accounts: Array<{ encrypted: string }> }
    assert.equal(parsed.version, 1)
    assert.equal(parsed.accounts.length, 1)
    assert.ok(parsed.accounts[0].encrypted.length > 10)

    const list = await store.list()
    assert.deepEqual(list, [summary])
    assert.deepEqual(await store.getFields('test-course', TEST_COURSE_ORIGIN), {
      username: USERNAME,
      password: PASSWORD
    })
    assert.equal(existsSync(join(homedir(), '.test-course_dl_token')), false)
  })
})

test('account store refuses to save without secure storage and leaves no file', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'lms-accounts.json')
    for (const crypto of [fakeCrypto(false), null]) {
      const store = new LmsAccountStore(file, crypto, [createTestCourseProfile()])
      await assert.rejects(
        () =>
          store.save({
            profileId: 'test-course',
            fields: { username: USERNAME, password: PASSWORD }
          }),
        (error: unknown) =>
          error instanceof LmsError && error.kind === 'secure-storage-unavailable'
      )
      assert.equal(existsSync(file), false)
    }
  })
})

test('saving again replaces the one account for a profile and origin, preserving its id', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'lms-accounts.json')
    const store = new LmsAccountStore(file, fakeCrypto(), [createTestCourseProfile()])
    const first = await store.save({
      profileId: 'test-course',
      fields: { username: USERNAME, password: PASSWORD }
    })
    const second = await store.save({
      profileId: 'test-course',
      fields: { username: 'course-user-2', password: 'new-password' }
    })
    assert.equal(second.id, first.id)
    assert.ok(second.updatedAt >= first.updatedAt)
    assert.equal(second.displayId.endsWith('2'), true)
    const list = await store.list()
    assert.equal(list.length, 1)
    assert.deepEqual(await store.getFields('test-course', TEST_COURSE_ORIGIN), {
      username: 'course-user-2',
      password: 'new-password'
    })
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { accounts: unknown[] }
    assert.equal(parsed.accounts.length, 1)
  })
})

test('removing an account deletes it and invalidates profile tokens through the store', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'lms-accounts.json')
    const invalidations: string[] = []
    const base = createTestCourseProfile()
    const profile: LmsProfile = {
      ...base,
      invalidateToken: (origin?: string) => {
        invalidations.push(origin || '*')
        base.invalidateToken(origin)
      }
    }
    const store = new LmsAccountStore(file, fakeCrypto(), [profile])
    await store.save({
      profileId: 'test-course',
      fields: { username: USERNAME, password: PASSWORD }
    })
    assert.equal(invalidations.length, 1)
    await store.remove('test-course', TEST_COURSE_ORIGIN)
    assert.equal(invalidations.length, 2)
    assert.deepEqual(await store.list(), [])
    assert.equal(await store.getFields('test-course', TEST_COURSE_ORIGIN), null)
    await store.remove('test-course', TEST_COURSE_ORIGIN)
  })
})

test('decryption failure is a safe error and never falls back to plaintext', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'lms-accounts.json')
    const good = fakeCrypto()
    const store = new LmsAccountStore(file, good, [createTestCourseProfile()])
    await store.save({
      profileId: 'test-course',
      fields: { username: USERNAME, password: PASSWORD }
    })
    const broken: LmsCrypto = {
      ...good,
      decryptString: () => {
        throw new Error('cannot decrypt')
      }
    }
    const brokenStore = new LmsAccountStore(file, broken, [createTestCourseProfile()])
    await assert.rejects(
      () => brokenStore.getFields('test-course', TEST_COURSE_ORIGIN),
      (error: unknown) => error instanceof LmsError
    )
    const list = await brokenStore.list()
    assert.equal(list.length, 1)
    assert.equal(list[0].displayId, 'saved')
  })
})

test('account store removes accounts for a retired profile id even when no profile is registered', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'lms-accounts.json')
    const store = new LmsAccountStore(file, fakeCrypto(), [createTestCourseProfile()])
    await store.save({
      profileId: 'test-course',
      fields: { username: USERNAME, password: PASSWORD }
    })
    const parsed = JSON.parse(await readFile(file, 'utf8')) as {
      version: number
      accounts: Array<{ profileId: string }>
    }
    parsed.accounts[0].profileId = 'classino'
    await writeFile(file, JSON.stringify(parsed), 'utf8')

    await store.removeAllForProfile('classino')
    assert.deepEqual(await store.list(), [])
  })
})

test('account store rejects unknown profiles, invalid origins and missing fields', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'lms-accounts.json')
    const store = new LmsAccountStore(file, fakeCrypto(), [createTestCourseProfile()])
    await assert.rejects(() =>
      store.save({ profileId: 'unknown', fields: { username: USERNAME, password: PASSWORD } })
    )
    await assert.rejects(() =>
      store.save({
        profileId: 'test-course',
        origin: 'https://evil.example',
        fields: { username: USERNAME, password: PASSWORD }
      })
    )
    await assert.rejects(() =>
      store.save({ profileId: 'test-course', fields: { username: USERNAME } })
    )
    await assert.rejects(() =>
      store.save({ profileId: 'test-course', fields: { username: '   ', password: PASSWORD } })
    )
  })
})
