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
  'encrypted'
]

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
    const parsed = parseProxy(exported.proxy)
    exported.proxy =
      parsed.ok && parsed.proxy
        ? `${parsed.proxy.scheme}://${parsed.proxy.host.includes(':') ? `[${parsed.proxy.host}]` : parsed.proxy.host}:${parsed.proxy.port}`
        : ''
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
