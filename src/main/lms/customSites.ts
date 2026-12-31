import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import type {
  LmsCustomSite,
  LmsCustomSiteField,
  LmsCustomSiteInput
} from '../../shared/types.js'
import { LmsError } from './types.js'

interface CustomSiteFile {
  version: 1
  sites: LmsCustomSite[]
}

const FIELD_NAME = /^[A-Za-z0-9_.\-[\]$:]+$/
const MAX_FIELD_NAME = 100
const MAX_EXTRA_FIELDS = 12

function cloneSite(site: LmsCustomSite): LmsCustomSite {
  return {
    ...site,
    origins: [...site.origins],
    extraFields: site.extraFields.map((field) => ({ ...field }))
  }
}

function normalizeHttpUrl(value: string, label: string): URL {
  const trimmed = String(value || '').trim()
  if (!trimmed || trimmed.length > 2048) throw new Error(`${label} is not valid.`)
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error(`${label} is not valid.`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must use http or https.`)
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not include a username or password.`)
  }
  return url
}

function normalizeFieldName(value: string, label: string): string {
  const trimmed = String(value || '').trim()
  if (
    !trimmed ||
    trimmed.length > MAX_FIELD_NAME ||
    !FIELD_NAME.test(trimmed)
  ) {
    throw new Error(`${label} is not valid.`)
  }
  return trimmed
}

function normalizeExtraFields(
  input: Array<{ key: string; optional?: boolean }> | undefined,
  reserved: Set<string>
): LmsCustomSiteField[] {
  const seen = new Set(reserved)
  const extraFields: LmsCustomSiteField[] = []
  for (const raw of input || []) {
    const key = String(raw?.key || '').trim()
    if (!key) continue
    if (!FIELD_NAME.test(key) || key.length > MAX_FIELD_NAME) {
      throw new Error('An extra field name is not valid.')
    }
    if (seen.has(key)) throw new Error('Field names must be unique.')
    seen.add(key)
    extraFields.push({ key, optional: raw.optional === true })
    if (extraFields.length > MAX_EXTRA_FIELDS) {
      throw new Error('Too many extra fields.')
    }
  }
  return extraFields
}

/**
 * Validate and normalize user-defined site input. Definitions contain no
 * secrets; credentials are stored separately by the encrypted account store.
 */
export function normalizeCustomSiteInput(input: LmsCustomSiteInput): {
  name: string
  origins: string[]
  pagePattern?: string
  loginUrl: string
  usernameField: string
  passwordField: string
  extraFields: LmsCustomSiteField[]
} {
  const name = String(input?.name || '').trim().replace(/\s+/g, ' ')
  if (!name || name.length > 80) throw new Error('Site name is required.')
  const pageUrl = normalizeHttpUrl(input.pageUrl, 'Page URL')
  const login = normalizeHttpUrl(input.loginUrl, 'Login URL')
  const usernameField = normalizeFieldName(input.usernameField, 'Username field')
  const passwordField = normalizeFieldName(input.passwordField, 'Password field')
  if (usernameField === passwordField) {
    throw new Error('Username and password fields must be different.')
  }
  const extraFields = normalizeExtraFields(
    input.extraFields,
    new Set([usernameField, passwordField])
  )
  let pagePattern: string | undefined
  const rawPath = pageUrl.pathname
  if (rawPath && rawPath !== '/') {
    const trimmed = rawPath.replace(/\/+$/, '')
    if (trimmed && trimmed !== '/') pagePattern = trimmed
  }
  return {
    name,
    origins: [pageUrl.origin.toLowerCase()],
    pagePattern,
    loginUrl: login.toString(),
    usernameField,
    passwordField,
    extraFields
  }
}

function isStoredSite(value: unknown): value is LmsCustomSite {
  if (!value || typeof value !== 'object') return false
  const site = value as Partial<LmsCustomSite>
  return (
    typeof site.id === 'string' &&
    typeof site.name === 'string' &&
    Array.isArray(site.origins) &&
    site.origins.every((origin) => typeof origin === 'string') &&
    (site.pagePattern === undefined || typeof site.pagePattern === 'string') &&
    typeof site.loginUrl === 'string' &&
    typeof site.usernameField === 'string' &&
    typeof site.passwordField === 'string' &&
    Array.isArray(site.extraFields) &&
    site.extraFields.every(
      (field) =>
        !!field &&
        typeof field.key === 'string' &&
        typeof field.optional === 'boolean'
    ) &&
    typeof site.createdAt === 'number' &&
    typeof site.updatedAt === 'number'
  )
}

export class LmsCustomSiteStore {
  private readonly file: string

  constructor(filePath: string) {
    this.file = filePath
  }

  private async load(): Promise<CustomSiteFile> {
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { version: 1, sites: [] }
      }
      throw error
    }
    try {
      const parsed = JSON.parse(raw) as Partial<CustomSiteFile>
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.sites)) {
        throw new Error('invalid custom site file')
      }
      return {
        version: 1,
        sites: parsed.sites.filter(isStoredSite).map(cloneSite)
      }
    } catch {
      throw new LmsError('bad-response', 'The saved course sites file is invalid.')
    }
  }

  private async write(data: CustomSiteFile): Promise<void> {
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

  async list(): Promise<LmsCustomSite[]> {
    const data = await this.load()
    return data.sites.map(cloneSite)
  }

  async save(input: LmsCustomSiteInput): Promise<LmsCustomSite> {
    const normalized = normalizeCustomSiteInput(input)
    const data = await this.load()
    const id = typeof input.id === 'string' ? input.id.trim() : ''
    const existingIndex = id
      ? data.sites.findIndex((site) => site.id === id)
      : -1
    if (id && existingIndex < 0) throw new Error('Unknown custom site.')
    const now = Date.now()
    const existing = existingIndex >= 0 ? data.sites[existingIndex] : undefined
    const record: LmsCustomSite = {
      id: existing?.id || randomUUID(),
      ...normalized,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    }
    if (existingIndex >= 0) data.sites[existingIndex] = record
    else data.sites.push(record)
    await this.write(data)
    return cloneSite(record)
  }

  async remove(id: string): Promise<void> {
    const trimmed = String(id || '').trim()
    if (!trimmed) return
    const data = await this.load()
    const next = data.sites.filter((site) => site.id !== trimmed)
    if (next.length === data.sites.length) return
    await this.write({ version: 1, sites: next })
  }
}
