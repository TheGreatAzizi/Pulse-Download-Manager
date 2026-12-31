import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import type {
  LmsAccountInput,
  LmsAccountSummary
} from '../../shared/types.js'
import { LmsError, type LmsProfile } from './types.js'

export interface LmsCrypto {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

interface StoredAccount {
  id: string
  profileId: string
  origin: string
  updatedAt: number
  /** base64 of the platform-encrypted JSON fields. */
  encrypted: string
}

interface AccountFile {
  version: 1
  accounts: StoredAccount[]
}

function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin.toLowerCase()
  } catch {
    return null
  }
}

function maskIdentifier(value: string): string {
  const clean = value.trim()
  if (!clean) return 'saved'
  if (clean.includes('@')) {
    const [local, domain] = clean.split('@')
    return `${local.slice(0, 1)}***@${domain}`
  }
  if (clean.length <= 4) return '*'.repeat(clean.length)
  if (clean.length >= 7) return `${clean.slice(0, 3)}***${clean.slice(-4)}`
  return `${clean.slice(0, 1)}***${clean.slice(-1)}`
}

function displayIdFromFields(fields: Record<string, string>): string {
  const preferred =
    fields.mobile || fields.username || fields.email || fields.login || Object.values(fields)[0] || ''
  return maskIdentifier(preferred)
}

export class LmsAccountStore {
  private readonly file: string
  private readonly crypto: LmsCrypto | null
  private profiles: LmsProfile[]

  constructor(filePath: string, crypto: LmsCrypto | null, profiles: LmsProfile[]) {
    this.file = filePath
    this.crypto = crypto
    this.profiles = profiles
  }

  /** Refresh the live profile list after custom course sites change. */
  setProfiles(profiles: LmsProfile[]): void {
    this.profiles = profiles
  }

  private profileById(profileId: string): LmsProfile | undefined {
    return this.profiles.find((profile) => profile.id === profileId)
  }

  private resolveOrigin(profile: LmsProfile, requested?: string): string {
    const allowed = profile.origins
      .map(normalizeOrigin)
      .filter((value): value is string => Boolean(value))
    if (requested) {
      const origin = normalizeOrigin(requested)
      if (!origin) throw new Error('Account origin is invalid.')
      if (profile.fixedOrigin && allowed.length && !allowed.includes(origin)) {
        throw new Error('This account origin is not supported for this profile.')
      }
      return origin
    }
    if (profile.fixedOrigin && allowed.length) return allowed[0]
    throw new Error('Account origin is required.')
  }

  private sanitizeFields(profile: LmsProfile, input: Record<string, string>): Record<string, string> {
    const fields: Record<string, string> = {}
    for (const field of profile.fields) {
      const raw = input?.[field.key]
      const value = typeof raw === 'string' ? (field.type === 'text' ? raw.trim() : raw) : ''
      if (!value || !value.trim()) {
        if (field.optional) continue
        throw new Error('Fill in all required account fields.')
      }
      fields[field.key] = value
    }
    return fields
  }

  private async load(): Promise<AccountFile> {
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { version: 1, accounts: [] }
      }
      throw error
    }
    try {
      const parsed = JSON.parse(raw) as Partial<AccountFile>
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.accounts)) {
        throw new Error('invalid account file')
      }
      const accounts = parsed.accounts.filter(
        (account): account is StoredAccount =>
          !!account &&
          typeof account.id === 'string' &&
          typeof account.profileId === 'string' &&
          typeof account.origin === 'string' &&
          typeof account.updatedAt === 'number' &&
          typeof account.encrypted === 'string'
      )
      return { version: 1, accounts }
    } catch {
      throw new LmsError('bad-response', 'The saved account file is invalid.')
    }
  }

  private async write(data: AccountFile): Promise<void> {
    const dir = dirname(this.file)
    await fs.mkdir(dir, { recursive: true })
    const temp = `${this.file}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, JSON.stringify(data, null, 2), {
        encoding: 'utf8',
        mode: 0o600
      })
      await fs.rename(temp, this.file)
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
  }

  private summary(record: StoredAccount, displayId: string): LmsAccountSummary {
    return {
      id: record.id,
      profileId: record.profileId,
      origin: record.origin,
      displayId,
      updatedAt: record.updatedAt
    }
  }

  async list(): Promise<LmsAccountSummary[]> {
    const data = await this.load()
    return data.accounts.map((record) => {
      let displayId = 'saved'
      if (this.crypto && this.crypto.isEncryptionAvailable()) {
        try {
          const decrypted = this.crypto.decryptString(Buffer.from(record.encrypted, 'base64'))
          const fields = JSON.parse(decrypted) as Record<string, string>
          displayId = displayIdFromFields(fields)
        } catch {
          displayId = 'saved'
        }
      }
      return this.summary(record, displayId)
    })
  }

  async getFields(profileId: string, origin: string): Promise<Record<string, string> | null> {
    const profile = this.profileById(profileId)
    if (!profile) return null
    const normalized = normalizeOrigin(origin)
    if (!normalized) return null
    const data = await this.load()
    const record = data.accounts.find(
      (account) => account.profileId === profileId && account.origin === normalized
    )
    if (!record) return null
    if (!this.crypto || !this.crypto.isEncryptionAvailable()) {
      throw new LmsError(
        'secure-storage-unavailable',
        'Secure storage is unavailable. Saved accounts require OS encryption.'
      )
    }
    try {
      const decrypted = this.crypto.decryptString(Buffer.from(record.encrypted, 'base64'))
      const parsed = JSON.parse(decrypted) as Record<string, unknown>
      const fields: Record<string, string> = {}
      for (const field of profile.fields) {
        const value = parsed[field.key]
        if (typeof value === 'string') fields[field.key] = value
      }
      return fields
    } catch {
      throw new LmsError('bad-response', 'The saved account could not be decrypted.')
    }
  }

  async save(input: LmsAccountInput): Promise<LmsAccountSummary> {
    const profile = this.profileById(input.profileId)
    if (!profile) throw new Error('Unknown sign-in profile.')
    const origin = this.resolveOrigin(profile, input.origin)
    const fields = this.sanitizeFields(profile, input.fields)
    if (!this.crypto || !this.crypto.isEncryptionAvailable()) {
      throw new LmsError(
        'secure-storage-unavailable',
        'Secure storage is unavailable. Saved accounts require OS encryption.'
      )
    }
    const encrypted = Buffer.from(this.crypto.encryptString(JSON.stringify(fields))).toString(
      'base64'
    )
    const data = await this.load()
    const index = data.accounts.findIndex(
      (account) => account.profileId === profile.id && account.origin === origin
    )
    const now = Date.now()
    const record: StoredAccount = {
      id: index >= 0 ? data.accounts[index].id : randomUUID(),
      profileId: profile.id,
      origin,
      updatedAt: now,
      encrypted
    }
    if (index >= 0) data.accounts[index] = record
    else data.accounts.push(record)
    await this.write(data)
    profile.invalidateToken(origin)
    return this.summary(record, displayIdFromFields(fields))
  }

  async remove(profileId: string, origin: string): Promise<void> {
    const profile = this.profileById(profileId)
    if (!profile) return
    const normalized = this.resolveOrigin(profile, origin)
    const data = await this.load()
    const before = data.accounts.length
    data.accounts = data.accounts.filter(
      (account) => !(account.profileId === profileId && account.origin === normalized)
    )
    if (data.accounts.length === before) return
    await this.write(data)
    profile.invalidateToken(normalized)
  }

  /** Remove every saved account belonging to a profile, such as a deleted custom site. */
  async removeAllForProfile(profileId: string): Promise<void> {
    const data = await this.load()
    const before = data.accounts.length
    data.accounts = data.accounts.filter((account) => account.profileId !== profileId)
    if (data.accounts.length === before) return
    await this.write(data)
    this.profileById(profileId)?.invalidateToken()
  }
}
