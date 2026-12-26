import type { OsCatalog, OsEdition, OsEntry } from '@shared/types'
import { proxiedFetch } from './proxy'

const CACHE_TTL = 30 * 60 * 1000
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Pulse/1.0'

let cache: OsCatalog | null = null
let pending: Promise<OsCatalog> | null = null

async function fetchText(url: string, timeoutMs = 15000): Promise<string> {
  const res = await proxiedFetch(url, {
    headers: { 'user-agent': UA, accept: 'text/html,application/json,text/plain,*/*' },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow'
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error(`The server answered HTTP ${res.status}.`)
  }
  return res.text()
}

function links(html: string): string[] {
  const out: string[] = []
  for (const match of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const href = match[1].replace(/&amp;/g, '&').trim()
    if (href && !out.includes(href)) out.push(href)
  }
  return out
}

function parts(version: string): number[] {
  return version.split(/[.\-_]/).map((part) => Number.parseInt(part, 10) || 0)
}

function compareVersions(a: string, b: string): number {
  const pa = parts(a)
  const pb = parts(b)
  const length = Math.max(pa.length, pb.length)
  for (let i = 0; i < length; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0)
    if (diff !== 0) return diff
  }
  return 0
}

function baseName(url: string): string {
  const clean = url.split(/[?#]/)[0]
  return clean.split('/').filter(Boolean).pop() || ''
}

async function sizeOf(url: string): Promise<number | undefined> {
  try {
    const res = await proxiedFetch(url, {
      method: 'HEAD',
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(10000),
      redirect: 'follow'
    })
    await res.body?.cancel().catch(() => undefined)
    if (!res.ok) return undefined
    const length = Number(res.headers.get('content-length'))
    return Number.isFinite(length) && length > 0 ? length : undefined
  } catch {
    return undefined
  }
}

/** Match `<hex>  <name>` and `<hex> *<name>` checksum lines. */
function digestFromLines(text: string, fileName: string, length: 64 | 32): string | undefined {
  const pattern = length === 64 ? /^([a-f0-9]{64})\s+\*?(.+)$/i : /^([a-f0-9]{32})\s+\*?(.+)$/i
  for (const raw of text.split(/\r?\n/)) {
    const match = pattern.exec(raw.trim())
    if (!match) continue
    const name = match[2].trim().replace(/^\.\//, '').split('/').pop() || ''
    if (name.toLowerCase() === fileName.toLowerCase()) {
      return `${length === 64 ? 'sha256' : 'md5'}:${match[1].toLowerCase()}`
    }
  }
  return undefined
}

/** Match Fedora's `SHA256 (file.iso) = <hex>` checksum lines. */
function fedoraDigest(text: string, fileName: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const match = /^SHA256\s*\((.+)\)\s*=\s*([a-f0-9]{64})$/i.exec(raw.trim())
    if (match && baseName(match[1]) === fileName) return `sha256:${match[2].toLowerCase()}`
  }
  return undefined
}

interface EditionInput {
  id: string
  name: string
  desktop: string
  url: string
  pageUrl: string
  version: string
  recommended?: boolean
  note?: string
  manual?: boolean
  checksum?: string
  size?: number
}

function edition(input: EditionInput): OsEdition {
  return {
    id: input.id,
    name: input.name,
    desktop: input.desktop,
    url: input.url,
    fileName: input.url ? baseName(input.url) : undefined,
    size: input.size,
    checksum: input.checksum,
    pageUrl: input.pageUrl,
    recommended: input.recommended,
    note: input.note,
    manual: input.manual
  }
}

async function resolveUbuntu(): Promise<OsEntry> {
  const root = 'https://releases.ubuntu.com/'
  const html = await fetchText(root)
  const versions = links(html)
    .map((href) => /^(\d{2}\.\d{2}(?:\.\d+)?)\/?$/.exec(href)?.[1])
    .filter((value): value is string => Boolean(value))
  const unique = [...new Set(versions)].sort(compareVersions)
  const lts = unique
    .filter((value) => {
      const [year, month] = parts(value)
      return month === 4 && year % 2 === 0
    })
    .pop()
  const target = unique.pop()
  if (!target) throw new Error('No Ubuntu release was found on the official listing.')

  const resolveVersion = async (
    version: string,
    recommended: boolean
  ): Promise<OsEdition | null> => {
    const pageUrl = `${root}${version}/`
    const page = await fetchText(pageUrl)
    const candidates = links(page)
      .filter((href) => /ubuntu-[\d.]+-desktop-amd64\.iso$/i.test(href))
      .map((href) => baseName(href))
    if (!candidates.length) return null
    const exact = candidates.find((name) => name.startsWith(`ubuntu-${version}-desktop`))
    const fallback = candidates.sort().pop()
    const fileName = exact || fallback
    if (!fileName) return null
    const url = new URL(fileName, pageUrl).toString()
    const sums = await fetchText(new URL('SHA256SUMS', pageUrl).toString()).catch(() => '')
    return edition({
      id: `ubuntu-${version}`,
      name: recommended ? 'Ubuntu LTS' : 'Ubuntu',
      desktop: 'GNOME',
      url,
      pageUrl,
      version,
      recommended,
      checksum: digestFromLines(sums, fileName, 64),
      size: await sizeOf(url)
    })
  }

  const editions: OsEdition[] = []
  if (lts) {
    const ltsEdition = await resolveVersion(lts, true)
    if (ltsEdition) editions.push(ltsEdition)
  }
  if (target && target !== lts) {
    const latestEdition = await resolveVersion(target, false)
    if (latestEdition) editions.push(latestEdition)
  }
  if (!editions.length) throw new Error('No Ubuntu desktop image was listed on the release page.')
  return {
    id: 'ubuntu',
    name: 'Ubuntu',
    vendor: 'Canonical',
    description:
      'The most widely used Linux desktop. Familiar, polished and backed by a huge community with a predictable release cadence.',
    pageUrl: 'https://ubuntu.com/download/desktop',
    version: editions[0].id.replace('ubuntu-', ''),
    editions
  }
}

async function resolveFedora(): Promise<OsEntry> {
  const root = 'https://download.fedoraproject.org/pub/fedora/linux/releases/'
  const html = await fetchText(root)
  const versions = links(html)
    .map((href) => /^(\d+)\/?$/.exec(href)?.[1])
    .filter((value): value is string => Boolean(value))
    .sort((a, b) => Number(a) - Number(b))
  const version = versions.pop()
  if (!version) throw new Error('No Fedora release was found on the official listing.')
  const isoDir = `${root}${version}/Workstation/x86_64/iso/`
  const isoHtml = await fetchText(isoDir)
  const isoLinks = links(isoHtml)
  const fileName = isoLinks
    .map((href) => baseName(href))
    .filter((name) => /^Fedora-Workstation-Live-.*x86_64\.iso$/i.test(name))
    .sort()
    .pop()
  if (!fileName) throw new Error('The Workstation image is not listed in this Fedora release.')
  const url = new URL(fileName, isoDir).toString()
  const checksumHref = isoLinks.find((href) => /-CHECKSUM$/i.test(href))
  const checksums = checksumHref
    ? await fetchText(new URL(checksumHref, isoDir).toString()).catch(() => '')
    : ''
  return {
    id: 'fedora',
    name: 'Fedora Workstation',
    vendor: 'Fedora Project',
    description:
      'A polished GNOME workstation with fresh kernels, modern tooling and a focus on upstream innovation.',
    pageUrl: 'https://fedoraproject.org/workstation/download',
    version,
    editions: [
      edition({
        id: `fedora-${version}`,
        name: `Fedora Workstation ${version}`,
        desktop: 'GNOME',
        url,
        pageUrl: 'https://fedoraproject.org/workstation/download',
        version,
        recommended: true,
        checksum: fedoraDigest(checksums, fileName),
        size: await sizeOf(url)
      })
    ]
  }
}

async function resolveDebian(): Promise<OsEntry> {
  const base = 'https://cdimage.debian.org/debian-cd/current-live/amd64/iso-hybrid/'
  const html = await fetchText(base)
  const isoLinks = links(html)
  const names = isoLinks
    .map((href) => baseName(href))
    .filter((name) => /^debian-live-[\d.]+-amd64-(gnome|kde|xfce|cinnamon|mate)\.iso$/i.test(name))
  const sums = await fetchText(new URL('SHA256SUMS', base).toString()).catch(() => '')
  const find = (desktop: string): string | undefined =>
    names.find((name) => new RegExp(`-amd64-${desktop}\\.iso$`, 'i').test(name))
  const gnome = find('gnome')
  if (!gnome) throw new Error('No Debian live GNOME image was listed.')
  const version = /^debian-live-([\d.]+)-amd64-/i.exec(gnome)?.[1] || ''
  const make = async (
    fileName: string | undefined,
    desktop: string,
    recommended: boolean
  ): Promise<OsEdition | null> => {
    if (!fileName) return null
    const url = new URL(fileName, base).toString()
    return edition({
      id: `debian-${desktop.toLowerCase()}`,
      name: `Debian ${version} Live`,
      desktop,
      url,
      pageUrl: 'https://www.debian.org/CD/live/',
      version,
      recommended,
      checksum: digestFromLines(sums, fileName, 64),
      size: await sizeOf(url)
    })
  }
  const editions = (
    await Promise.all([
      make(gnome, 'GNOME', true),
      make(find('kde'), 'KDE Plasma', false),
      make(find('xfce'), 'XFCE', false)
    ])
  ).filter((value): value is OsEdition => Boolean(value))
  return {
    id: 'debian',
    name: 'Debian',
    vendor: 'Debian Project',
    description:
      'Rock-solid and entirely community-run. The live images include a desktop and an easy installer in the same download.',
    pageUrl: 'https://www.debian.org/CD/live/',
    version,
    editions
  }
}

async function resolveArch(): Promise<OsEntry> {
  const data = JSON.parse(await fetchText('https://archlinux.org/releng/releases/json/')) as {
    releases?: Array<{ version?: string; iso_url?: string; sha256_sum?: string; available?: boolean }>
  }
  const releases = (data.releases || []).filter(
    (release) => release.available !== false && release.version && release.iso_url
  )
  const latest = releases.sort((a, b) => compareVersions(a.version || '', b.version || '')).pop()
  if (!latest?.version || !latest.iso_url) throw new Error('No Arch Linux release was listed.')
  const url = new URL(latest.iso_url, 'https://geo.mirror.pkgbuild.com').toString()
  return {
    id: 'arch',
    name: 'Arch Linux',
    vendor: 'Arch Linux',
    description:
      'A rolling, do-it-yourself distribution. The monthly image boots into a minimal live environment with the installer.',
    pageUrl: 'https://archlinux.org/download/',
    version: latest.version,
    editions: [
      edition({
        id: 'arch',
        name: `Arch Linux ${latest.version}`,
        desktop: 'Installer',
        url,
        pageUrl: 'https://archlinux.org/download/',
        version: latest.version,
        recommended: true,
        checksum: latest.sha256_sum ? `sha256:${latest.sha256_sum.toLowerCase()}` : undefined,
        size: await sizeOf(url)
      })
    ]
  }
}

async function resolveKali(): Promise<OsEntry> {
  const base = 'https://cdimage.kali.org/current/'
  const html = await fetchText(base)
  const isoLinks = links(html)
  const names = isoLinks
    .map((href) => baseName(href))
    .filter((name) => /^kali-linux-[\d.]+-(installer|live)-amd64\.iso$/i.test(name))
    .sort()
  const fileName = names.find((name) => /-installer-amd64\.iso$/i.test(name)) || names[0]
  if (!fileName) throw new Error('No Kali Linux image was listed.')
  const version = /^kali-linux-([\d.]+)-/i.exec(fileName)?.[1] || ''
  const url = new URL(fileName, base).toString()
  const sums = await fetchText(new URL('SHA256SUMS', base).toString()).catch(() => '')
  return {
    id: 'kali',
    name: 'Kali Linux',
    vendor: 'Offensive Security',
    description:
      'A Debian-based distribution prepared for security testing, digital forensics and learning penetration testing.',
    pageUrl: 'https://www.kali.org/get-kali/',
    version,
    editions: [
      edition({
        id: 'kali-installer',
        name: `Kali Linux ${version}`,
        desktop: 'Installer',
        url,
        pageUrl: 'https://www.kali.org/get-kali/',
        version,
        recommended: true,
        checksum: digestFromLines(sums, fileName, 64),
        size: await sizeOf(url)
      })
    ]
  }
}

async function resolveMint(): Promise<OsEntry> {
  const root = 'https://mirrors.edge.kernel.org/linuxmint/stable/'
  const html = await fetchText(root)
  const versions = links(html)
    .map((href) => /^(\d+(?:\.\d+)?)\/?$/.exec(href)?.[1])
    .filter((value): value is string => Boolean(value))
    .sort(compareVersions)
  const version = versions.pop()
  if (!version) throw new Error('No Linux Mint release was found on the mirror listing.')
  const base = `${root}${version}/`
  const page = await fetchText(base)
  const names = links(page)
    .map((href) => baseName(href))
    .filter((name) => new RegExp(`^linuxmint-${version.replace(/\./g, '\\.')}-.+-(64bit|amd64)\\.iso$`, 'i').test(name))
  const sums = await fetchText(new URL('sha256sum.txt', base).toString()).catch(() => '')
  const pick = (flavor: string): string | undefined =>
    names.find((name) => new RegExp(`-${flavor}-(64bit|amd64)\\.iso$`, 'i').test(name))
  const flavors: Array<[string, string, boolean]> = [
    ['cinnamon', 'Cinnamon', true],
    ['mate', 'MATE', false],
    ['xfce', 'XFCE', false]
  ]
  const editions: OsEdition[] = []
  for (const [flavor, desktop, recommended] of flavors) {
    const fileName = pick(flavor)
    if (!fileName) continue
    const url = new URL(fileName, base).toString()
    editions.push(
      edition({
        id: `mint-${flavor}`,
        name: `Linux Mint ${version}`,
        desktop,
        url,
        pageUrl: 'https://linuxmint.com/download.php',
        version,
        recommended,
        checksum: digestFromLines(sums, fileName, 64),
        size: await sizeOf(url)
      })
    )
  }
  if (!editions.length) throw new Error('No Linux Mint ISO was listed for this release.')
  return {
    id: 'mint',
    name: 'Linux Mint',
    vendor: 'Linux Mint Team',
    description:
      'A comfortable, ready-to-use desktop based on Ubuntu LTS. Easy for people switching from Windows or macOS.',
    pageUrl: 'https://linuxmint.com/download.php',
    version,
    editions
  }
}

async function resolveParch(): Promise<OsEntry> {
  const mirror = 'https://mirror.parchlinux.ir'
  const pageUrl = 'https://parchlinux.com/en/download'
  const flavors: Array<{
    id: string
    desktop: string
    path: string
    fileName: string
    recommended?: boolean
  }> = [
    {
      id: 'parch-plasma',
      desktop: 'KDE Plasma',
      path: 'plasma',
      fileName: 'Parchlinux-plasma-latest.iso',
      recommended: true
    },
    {
      id: 'parch-gnome',
      desktop: 'GNOME',
      path: 'gnome',
      fileName: 'Parchlinux-gnome-latest.iso'
    },
    {
      id: 'parch-xfce',
      desktop: 'XFCE',
      path: 'XFCE',
      fileName: 'Parchlinux-XFCE-latest.iso'
    },
    {
      id: 'parch-hyprland',
      desktop: 'Hyprland',
      path: 'hyprland',
      fileName: 'Parchlinux-hyprland-latest.iso'
    }
  ]
  const resolved = await Promise.all(
    flavors.map(async (flavor) => {
      const url = `${mirror}/${flavor.path}/${flavor.fileName}`
      const sumUrl = `${mirror}/${flavor.path}/md5sum.txt`
      const [sumText, size] = await Promise.all([
        fetchText(sumUrl, 10000).catch(() => ''),
        sizeOf(url)
      ])
      return edition({
        id: flavor.id,
        name: `Parch Linux (${flavor.desktop})`,
        desktop: flavor.desktop,
        url,
        pageUrl,
        version: 'latest',
        recommended: flavor.recommended,
        checksum: digestFromLines(sumText, flavor.fileName, 32),
        size
      })
    })
  )
  return {
    id: 'parch',
    name: 'Parch Linux',
    vendor: 'Parch Linux',
    description:
      'An Arch-based Linux distribution with ready-to-use official desktop editions. Recommended for its fast, simple setup and official desktops.',
    pageUrl,
    version: 'latest',
    recommended: true,
    editions: resolved
  }
}

function resolveWindows(): OsEntry {
  const pageUrl = 'https://www.microsoft.com/software-download/windows11'
  return {
    id: 'windows',
    name: 'Windows 11',
    vendor: 'Microsoft',
    description:
      'Microsoft does not publish fixed ISO links. Open the official Microsoft download page to get the Windows 11 image directly from Microsoft.',
    pageUrl,
    editions: [
      edition({
        id: 'windows-11',
        name: 'Windows 11',
        desktop: 'Windows',
        url: '',
        pageUrl,
        version: '11',
        manual: true,
        note: 'Download the Windows 11 image from the official Microsoft page.'
      })
    ]
  }
}

interface Resolver {
  id: string
  resolve: () => Promise<OsEntry>
}

const RESOLVERS: Resolver[] = [
  { id: 'parch', resolve: resolveParch },
  { id: 'ubuntu', resolve: resolveUbuntu },
  { id: 'fedora', resolve: resolveFedora },
  { id: 'mint', resolve: resolveMint },
  { id: 'debian', resolve: resolveDebian },
  { id: 'arch', resolve: resolveArch },
  { id: 'kali', resolve: resolveKali },
  { id: 'windows', resolve: async () => resolveWindows() }
]

const FALLBACKS: Record<string, Pick<OsEntry, 'name' | 'vendor' | 'description' | 'pageUrl'>> = {
  parch: {
    name: 'Parch Linux',
    vendor: 'Parch Linux',
    description: 'An Arch-based Linux distribution with ready-to-use official desktop editions.',
    pageUrl: 'https://parchlinux.com/en/download'
  },
  ubuntu: {
    name: 'Ubuntu',
    vendor: 'Canonical',
    description: 'The most widely used Linux desktop, with long-term support releases.',
    pageUrl: 'https://ubuntu.com/download/desktop'
  },
  fedora: {
    name: 'Fedora Workstation',
    vendor: 'Fedora Project',
    description: 'A polished GNOME workstation with fresh kernels and modern tooling.',
    pageUrl: 'https://fedoraproject.org/workstation/download'
  },
  mint: {
    name: 'Linux Mint',
    vendor: 'Linux Mint Team',
    description: 'A comfortable, ready-to-use desktop based on Ubuntu LTS.',
    pageUrl: 'https://linuxmint.com/download.php'
  },
  debian: {
    name: 'Debian',
    vendor: 'Debian Project',
    description: 'Rock-solid and community-run, with live images that include an installer.',
    pageUrl: 'https://www.debian.org/CD/live/'
  },
  arch: {
    name: 'Arch Linux',
    vendor: 'Arch Linux',
    description: 'A rolling, do-it-yourself distribution with a minimal live environment.',
    pageUrl: 'https://archlinux.org/download/'
  },
  kali: {
    name: 'Kali Linux',
    vendor: 'Offensive Security',
    description: 'A Debian-based distribution prepared for security testing and forensics.',
    pageUrl: 'https://www.kali.org/get-kali/'
  },
  windows: {
    name: 'Windows 11',
    vendor: 'Microsoft',
    description: 'Download the official Windows 11 image from Microsoft.',
    pageUrl: 'https://www.microsoft.com/software-download/windows11'
  }
}

async function buildCatalog(): Promise<OsCatalog> {
  const results = await Promise.allSettled(RESOLVERS.map((resolver) => resolver.resolve()))
  const entries: OsEntry[] = results.map((result, index) => {
    const resolver = RESOLVERS[index]
    if (result.status === 'fulfilled') return result.value
    const fallback = FALLBACKS[resolver.id] || {
      name: resolver.id,
      vendor: '',
      description: '',
      pageUrl: ''
    }
    return {
      ...fallback,
      id: resolver.id,
      recommended: resolver.id === 'parch',
      editions: [],
      error: result.reason instanceof Error ? result.reason.message : String(result.reason)
    }
  })
  return { entries, fetchedAt: Date.now() }
}

/** Resolve the curated OS catalog from official listing pages, with a short cache. */
export async function getOsCatalog(force = false): Promise<OsCatalog> {
  if (!force && cache && Date.now() - cache.fetchedAt < CACHE_TTL) return cache
  if (pending) return pending
  pending = buildCatalog()
    .then((catalog) => {
      cache = catalog
      return catalog
    })
    .finally(() => {
      pending = null
    })
  return pending
}
