import type { LmsAuthField, LmsQualityOption } from '../../shared/types.js'

export type LmsErrorKind =
  | 'missing-account'
  | 'invalid-credentials'
  | 'secure-storage-unavailable'
  | 'network'
  | 'not-found'
  | 'server'
  | 'no-stream'
  | 'bad-response'

export class LmsError extends Error {
  readonly kind: LmsErrorKind
  readonly status?: number

  constructor(kind: LmsErrorKind, message: string, status?: number) {
    super(message)
    this.name = 'LmsError'
    this.kind = kind
    this.status = status
  }
}

export type LmsFetch = (url: string, init?: RequestInit) => Promise<Response>

export interface LmsLoginInput {
  origin: string
  fields: Record<string, string>
  fetch: LmsFetch
  signal?: AbortSignal
}

export type LmsLoginResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'invalid-credentials' | 'network'; message: string }

export interface LmsMatchedPage {
  origin: string
  resourceId: string
  pageUrl: string
}

export interface LmsProfileContext {
  origin: string
  resourceId: string
  pageUrl: string
  fields: Record<string, string>
  fetch: LmsFetch
  signal?: AbortSignal
}

export interface LmsProbeData {
  title: string
  qualities: LmsQualityOption[]
  defaultQuality: string
}

export interface LmsStreamResolution {
  url: string
  headers: Record<string, string>
  manifest: 'hls' | 'mp4'
  /** Origins allowed to receive the session Cookie header during playback fetches. */
  cookieOrigins?: string[]
}

export interface LmsProfile {
  id: string
  name: string
  origins: string[]
  fixedOrigin: boolean
  fields: LmsAuthField[]
  /** Path glob for user-defined site profiles. */
  pagePattern?: string
  /** True for user-defined site profiles. */
  isCustom?: boolean
  /** Hide the site address in built-in profile cards to avoid branding. */
  hideOrigin?: boolean
  match(raw: string): LmsMatchedPage | null
  login(input: LmsLoginInput): Promise<LmsLoginResult>
  probe(ctx: LmsProfileContext): Promise<LmsProbeData>
  resolveStream(ctx: LmsProfileContext & { quality: string }): Promise<LmsStreamResolution>
  invalidateToken(origin?: string): void
}
