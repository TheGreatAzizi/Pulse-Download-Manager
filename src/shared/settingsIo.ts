import type { Settings } from './types'
import { normalizeBindingMode, normalizeNetworkLanes, normalizeVpnPolicy } from './network'
import { parseProxy } from './proxy'

/** Strict allowlist for imported settings JSON (excludes executables, paths, secrets, and usage ledgers). */
export const IMPORTABLE_SETTING_KEYS: ReadonlySet<string> = new Set([
  'maxConcurrent',
  'connections',
  'globalSpeedLimit',
  'language',
  'theme',
  'clipboardWatch',
  'notifyOnComplete',
  'ytdlpAutoCheck',
  'torrentPort',
  'seedAfterComplete',
  'torrentUploadLimit',
  'torrentSeedRatio',
  'torrentRssFeeds',
  'nyaaWatchlist',
  'podcastSubscriptions',
  'proxy',
  'userAgent',
  'autoResume',
  'autoRetry',
  'launchAtStartup',
  'startMinimized',
  'browserIntegration',
  'browserAutoStart',
  'browserAutoStartMaxMb',
  'browserAutoStartExts',
  'multiNetwork',
  'networkAdapters',
  'networkLanes',
  'vpnMultiNetworkPolicy',
  'networkBindingMode',
  'autoConcurrency',
  'phoneCooling',
  'phoneCoolMbps',
  'showIspNames',
  'queues',
  'defaultQueueId',
  'focusMode',
  'shutdownWhenDone',
  'autoOrganize',
  'organizeRules',
  'monthlyDownloadLimit',
  'mcpPort'
])

const SECRET_EXPORT_KEYS = [
  'cookiesFile',
  'githubToken',
  'lmsAccounts',
  'lmsAccount',
  'accounts',
  'passwords',
  'password',
  'lmsPassword',
  'token',
  'mcpToken',
  'encrypted',
  'laneUsage'
]

/**
 * Strip embedded credentials from a proxy URL while normalizing IPv6 brackets exactly once
 * (prevents `[[::1]]` double-bracketing on export).
 */
export function formatRedactedProxyUrl(raw: string | null | undefined): string {
  const parsed = parseProxy(raw)
  if (!parsed.ok || !parsed.proxy) return ''
  let host = parsed.proxy.host.trim()
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1)
  }
  const hostPart = host.includes(':') ? `[${host}]` : host
  return `${parsed.proxy.scheme}://${hostPart}:${parsed.proxy.port}`
}

/** Return a copy of `Settings` safe to export (strips tokens, credentials, cookiesFile, laneUsage, and proxy auth). */
export function sanitizeSettingsForExport(source: Settings): Partial<Settings> {
  const settings = { ...source } as Record<string, unknown>
  for (const key of SECRET_EXPORT_KEYS) delete settings[key]
  if (typeof settings.proxy === 'string' && settings.proxy) {
    settings.proxy = formatRedactedProxyUrl(settings.proxy)
  }
  if (Array.isArray(settings.networkLanes)) {
    settings.networkLanes = settings.networkLanes.map((lane) => {
      if (!lane || typeof lane !== 'object') return lane
      const l = lane as Settings['networkLanes'][number]
      if (l.kind !== 'proxy' || !l.proxyUrl) return l
      return { ...l, proxyUrl: formatRedactedProxyUrl(l.proxyUrl) }
    })
  }
  return settings as Partial<Settings>
}

/** Filter parsed JSON settings through `IMPORTABLE_SETTING_KEYS`. */
export function filterImportableSettings(raw: Record<string, unknown>): Partial<Settings> {
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (IMPORTABLE_SETTING_KEYS.has(key)) safe[key] = value
  }
  return safe as Partial<Settings>
}

export interface LaneTestDraftSettings {
  multiNetwork: Settings['multiNetwork']
  networkAdapters: Settings['networkAdapters']
  networkLanes: Settings['networkLanes']
  vpnMultiNetworkPolicy: Settings['vpnMultiNetworkPolicy']
  networkBindingMode: Settings['networkBindingMode']
  showIspNames: Settings['showIspNames']
  proxy: Settings['proxy']
  testUrl?: string
}

/**
 * Validate and normalize an IPC `testNetworkLanes` draft without silently falling
 * back to `base.proxy` on an invalid proxy or dropping an invalid custom `testUrl`.
 */
export function resolveLaneTestDraft(base: Settings, draft: unknown): LaneTestDraftSettings {
  if (!draft || typeof draft !== 'object') {
    return {
      multiNetwork: base.multiNetwork,
      networkAdapters: base.networkAdapters,
      networkLanes: base.networkLanes,
      vpnMultiNetworkPolicy: base.vpnMultiNetworkPolicy,
      networkBindingMode: base.networkBindingMode,
      showIspNames: base.showIspNames,
      proxy: base.proxy
    }
  }
  const d = draft as Partial<Settings> & { testUrl?: unknown }
  let proxy = base.proxy
  if (d.proxy !== undefined) {
    if (typeof d.proxy !== 'string') {
      throw new Error('The proxy address is not valid.')
    }
    const parsedProxy = parseProxy(d.proxy)
    if (!parsedProxy.ok) {
      throw new Error('The proxy address is not valid.')
    }
    proxy = parsedProxy.proxy?.url ?? ''
  }
  if (d.testUrl !== undefined && d.testUrl !== null && typeof d.testUrl !== 'string') {
    throw new Error('The test URL is not valid.')
  }
  const rawTestUrl = typeof d.testUrl === 'string' ? d.testUrl.trim() : ''
  return {
    multiNetwork: typeof d.multiNetwork === 'boolean' ? d.multiNetwork : base.multiNetwork,
    networkAdapters: Array.isArray(d.networkAdapters)
      ? d.networkAdapters.filter((x): x is string => typeof x === 'string')
      : base.networkAdapters,
    networkLanes:
      d.networkLanes !== undefined ? normalizeNetworkLanes(d.networkLanes) : base.networkLanes,
    vpnMultiNetworkPolicy:
      d.vpnMultiNetworkPolicy !== undefined
        ? normalizeVpnPolicy(d.vpnMultiNetworkPolicy)
        : base.vpnMultiNetworkPolicy,
    networkBindingMode:
      d.networkBindingMode !== undefined
        ? normalizeBindingMode(d.networkBindingMode)
        : base.networkBindingMode,
    showIspNames:
      typeof d.showIspNames === 'boolean' ? d.showIspNames : base.showIspNames,
    proxy,
    // Pass any non-empty custom testUrl through unchanged so testNetworkLanes()
    // fails closed with INVALID_LANE_TEST_URL instead of pinging public echo hosts.
    testUrl: rawTestUrl || undefined
  }
}
