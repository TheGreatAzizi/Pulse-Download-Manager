import type { Settings } from '../shared/types.js'
import { parseProxy } from '../shared/proxy.js'

/**
 * Strict allowlist for imported settings files. Never add account data,
 * passwords, tokens, credential files, or executable paths.
 */
export const IMPORTABLE_SETTING_KEYS = new Set([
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
  'lmsCustomSites',
  'customSites',
  'accounts',
  'passwords',
  'password',
  'lmsPassword',
  'token',
  'mcpToken',
  'encrypted',
  'laneUsage'
]

function formatRedactedProxyUrl(raw: string): string {
  const parsed = parseProxy(raw)
  if (!parsed.ok || !parsed.proxy) return ''
  let host = parsed.proxy.host.trim()
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1)
  }
  const hostPart = host.includes(':') ? `[${host}]` : host
  return `${parsed.proxy.scheme}://${hostPart}:${parsed.proxy.port}`
}

export interface SettingsExportPayload {
  format: 'pulse-settings'
  version: 1
  exportedAt: string
  settings: Settings
}

export function buildSettingsExportPayload(settings: Settings): SettingsExportPayload {
  const exported = { ...settings } as Record<string, unknown>
  for (const key of SECRET_EXPORT_KEYS) delete exported[key]
  if (typeof exported.proxy === 'string' && exported.proxy) {
    exported.proxy = formatRedactedProxyUrl(exported.proxy)
  }
  if (Array.isArray(exported.networkLanes)) {
    exported.networkLanes = exported.networkLanes.map((lane) => {
      if (!lane || typeof lane !== 'object') return lane
      const l = lane as Settings['networkLanes'][number]
      if (l.kind !== 'proxy' || !l.proxyUrl) return l
      return { ...l, proxyUrl: formatRedactedProxyUrl(l.proxyUrl) }
    })
  }
  return {
    format: 'pulse-settings',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: exported as unknown as Settings
  }
}

export function pickImportableSettings(raw: Record<string, unknown>): Partial<Settings> {
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (IMPORTABLE_SETTING_KEYS.has(key)) safe[key] = value
  }
  return safe as Partial<Settings>
}
