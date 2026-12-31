import { randomBytes } from 'node:crypto'

const UNSAFE_RUN = /[/\\:*?"<>|\u0000-\u001f]+/g

/** Replace characters that are unsafe in file names with a single hyphen. */
export function sanitizeLmsTitle(title: string | null | undefined): string {
  return String(title ?? '')
    .replace(UNSAFE_RUN, '-')
    .trim()
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** Generate a short fallback base name such as course-a1b2c3d4. */
export function fallbackLmsName(prefix = 'course'): string {
  const bytes = randomBytes(8)
  let suffix = ''
  for (let index = 0; index < 8; index++) {
    suffix += ALPHABET[bytes[index] % ALPHABET.length]
  }
  return `${prefix}-${suffix}`
}

export interface LmsFileNameOptions {
  prefix?: string
  fallback?: string
}

/** Build the default `<sanitized title>_<quality>` name used for LMS downloads. */
export function buildLmsFileName(
  title: string | null | undefined,
  quality: string | null | undefined,
  options: LmsFileNameOptions = {}
): string {
  const safeTitle = sanitizeLmsTitle(title)
  const safePrefix = sanitizeLmsTitle(options.prefix || '')
  const base = safeTitle || options.fallback || fallbackLmsName(safePrefix || undefined)
  const safeQuality = sanitizeLmsTitle(quality) || 'video'
  return `${base}_${safeQuality}`
}
