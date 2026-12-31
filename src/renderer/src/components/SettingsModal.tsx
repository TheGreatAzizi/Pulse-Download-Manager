import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Gauge,
  Globe2,
  Heart,
  Info,
  KeyRound,
  Loader2,
  Monitor,
  Moon,
  Network,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sun,
  Trash2,
  Wrench
} from 'lucide-react'
import type {
  LmsAccountSummary,
  LmsAuthProfile,
  LmsCustomSite,
  McpStatus,
  OrganizeRule,
  Settings,
  YtdlpUpdateInfo
} from '@shared/types'
import { DEFAULT_MCP_PORT, isValidMcpPort, mcpEndpoint } from '@shared/mcp'
import { parseProxy, proxyEndpoint } from '@shared/proxy'
import { useApp, type SettingsTab } from '../state'
import { loadDict } from '../i18n'
import { Modal } from './Modal'
import { DonationCard } from './DonationCard'
import { Logo, Toggle } from './primitives'
import { cn } from '../lib/format'

type Tab = SettingsTab

interface CustomSiteFormState {
  id?: string
  name: string
  pageUrl: string
  loginUrl: string
  usernameField: string
  passwordField: string
  extraFields: Array<{ key: string; optional: boolean }>
}

function emptyCustomSiteForm(): CustomSiteFormState {
  return {
    name: '',
    pageUrl: '',
    loginUrl: '',
    usernameField: '',
    passwordField: '',
    extraFields: []
  }
}

function originKey(value: string): string {
  try {
    return new URL(value.trim()).origin.toLowerCase()
  } catch {
    return value.trim().toLowerCase().replace(/\/+$/, '')
  }
}

export function SettingsModal(): React.JSX.Element {
  const {
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    t,
    settings,
    stats,
    browser,
    system,
    adapters,
    refreshAdapters,
    patchSettings,
    pushToast,
    refreshTools,
    updateInfo,
    updatePhase,
    checkUpdates,
    setUpdateOpen
  } = useApp()
  const [tab, setTab] = useState<Tab>('general')
  const [draft, setDraft] = useState<Partial<Settings>>({})
  const [installing, setInstalling] = useState(false)
  const [ytdlpUpdate, setYtdlpUpdate] = useState<YtdlpUpdateInfo | null>(null)
  const [checkingYtdlp, setCheckingYtdlp] = useState(false)
  const [customLimit, setCustomLimit] = useState('')
  const [monthlyQuota, setMonthlyQuota] = useState('')
  const [diagnosticText, setDiagnosticText] = useState('')
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false)
  const [rssFeeds, setRssFeeds] = useState<Settings['torrentRssFeeds']>([])
  const [autoExtDraft, setAutoExtDraft] = useState('')
  const [accountProfiles, setAccountProfiles] = useState<LmsAuthProfile[]>([])
  const [accounts, setAccounts] = useState<LmsAccountSummary[]>([])
  const [accountsLoading, setAccountsLoading] = useState(false)
  const [accountsLoadError, setAccountsLoadError] = useState(false)
  const [accountFields, setAccountFields] = useState<Record<string, Record<string, string>>>({})
  const [accountOrigins, setAccountOrigins] = useState<Record<string, string>>({})
  const [accountBusy, setAccountBusy] = useState<
    Record<string, 'save' | 'test' | 'remove' | undefined>
  >({})
  const [accountMessages, setAccountMessages] = useState<
    Record<string, { level: 'ok' | 'error'; text: string } | undefined>
  >({})
  const [customSites, setCustomSites] = useState<LmsCustomSite[]>([])
  const [siteForm, setSiteForm] = useState<CustomSiteFormState | null>(null)
  const [siteSaving, setSiteSaving] = useState(false)
  const [siteRemovingId, setSiteRemovingId] = useState<string | null>(null)
  const [siteMessage, setSiteMessage] = useState<{
    level: 'ok' | 'error'
    text: string
  } | null>(null)
  const [mcpStatus, setMcpStatus] = useState<McpStatus | null>(null)
  const [mcpStatusLoading, setMcpStatusLoading] = useState(false)
  const [mcpStatusFailed, setMcpStatusFailed] = useState(false)
  const [mcpTokenVisible, setMcpTokenVisible] = useState(false)
  const [mcpBusy, setMcpBusy] = useState<
    'copyToken' | 'rotateToken' | 'httpConfig' | 'stdioConfig' | null
  >(null)

  useEffect(() => {
    if (!settingsOpen) return
    setDraft({})
    setRssFeeds(settings.torrentRssFeeds || [])
    setAutoExtDraft((settings.browserAutoStartExts ?? ['pdf', 'doc', 'docx', 'zip', 'rar']).join(', '))
    setTab(settingsTab)
    setMcpTokenVisible(false)
    setMcpBusy(null)
    setCustomLimit(
      settings.globalSpeedLimit ? String(+(settings.globalSpeedLimit / (1024 * 1024)).toFixed(2)) : ''
    )
    setMonthlyQuota(settings.monthlyDownloadLimit ? String(+(settings.monthlyDownloadLimit / (1024 * 1024 * 1024)).toFixed(2)) : '')
  }, [settingsOpen, settingsTab])

  useEffect(() => {
    if (!settingsOpen || tab !== 'accounts') return
    let alive = true
    setAccountsLoading(true)
    setAccountsLoadError(false)
    setSiteForm(null)
    setSiteMessage(null)
    Promise.all([
      window.pulse.lmsProfiles(),
      window.pulse.lmsAccounts(),
      window.pulse.lmsCustomSites().catch(() => [] as LmsCustomSite[])
    ])
      .then(([profiles, list, sites]) => {
        if (!alive) return
        setAccountProfiles(profiles)
        setAccounts(list)
        setCustomSites(sites)
        setAccountOrigins((prev) => {
          const next = { ...prev }
          for (const profile of profiles) {
            if (next[profile.id] === undefined) next[profile.id] = profile.origins[0] || ''
          }
          return next
        })
      })
      .catch(() => {
        if (alive) setAccountsLoadError(true)
      })
      .finally(() => {
        if (alive) setAccountsLoading(false)
      })
    return () => {
      alive = false
    }
  }, [settingsOpen, tab])

  useEffect(() => {
    if (!settingsOpen || tab !== 'mcp') return
    let alive = true
    setMcpStatus(null)
    setMcpStatusFailed(false)
    setMcpStatusLoading(true)
    window.pulse
      .mcpStatus()
      .then((status) => {
        if (alive) setMcpStatus(status)
      })
      .catch(() => {
        if (alive) setMcpStatusFailed(true)
      })
      .finally(() => {
        if (alive) setMcpStatusLoading(false)
      })
    return () => {
      alive = false
    }
  }, [settingsOpen, tab])

  useEffect(() => {
    if (!settingsOpen || tab !== 'tools') return
    let alive = true
    setCheckingYtdlp(true)
    window.pulse
      .checkYtdlpUpdate()
      .then((info) => {
        if (alive) setYtdlpUpdate(info)
      })
      .catch(() => {
        if (alive) setYtdlpUpdate(null)
      })
      .finally(() => {
        if (alive) setCheckingYtdlp(false)
      })
    return () => {
      alive = false
    }
  }, [settingsOpen, tab])

  const merged = useMemo<Settings>(() => ({ ...settings, ...draft }), [settings, draft])
  const proxy = useMemo(() => parseProxy(String(merged.proxy || '')), [merged.proxy])

  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void => {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  const updateRule = (index: number, patch: Partial<OrganizeRule>): void => {
    set('organizeRules', merged.organizeRules.map((rule, i) => i === index ? { ...rule, ...patch } : rule))
  }

  const proxyActive = proxy.ok && !!proxy.proxy
  const selectedAdapters = useMemo(() => {
    if (!adapters.length) return []
    const chosen = merged.networkAdapters
    if (!chosen.length) return adapters.map((adapter) => adapter.address)
    return adapters.filter((adapter) => chosen.includes(adapter.address)).map((adapter) => adapter.address)
  }, [adapters, merged.networkAdapters])

  const toggleAdapter = (address: string): void => {
    const current = selectedAdapters
    const next = current.includes(address)
      ? current.filter((value) => value !== address)
      : [...current, address]
    if (!next.length) {
      pushToast('info', t.settings.general.multiNetworkKeep)
      return
    }
    set('networkAdapters', next.length === adapters.length ? [] : next)
  }

  const save = (): void => {
    if (!proxy.ok) {
      pushToast('error', t.settings.proxy.errors[proxy.error])
      setTab('proxy')
      return
    }
    if (merged.organizeRules.some((rule) => !rule.folder.trim())) {
      pushToast('error', t.settings.general.invalidRule)
      return
    }
    if (!isValidMcpPort(merged.mcpPort)) {
      pushToast('error', t.settings.mcp.invalidPort)
      setTab('mcp')
      return
    }
    patchSettings({ ...draft, proxy: proxy.proxy?.url ?? '' })
    void loadDict(merged.language).then((d) => pushToast('success', d.toast.settingsSaved))
    setSettingsOpen(false)
  }

  const chooseDir = async (): Promise<void> => {
    const chosen = await window.pulse.chooseDir(
      merged.downloadDir,
      t.add.chooseFolder,
      t.add.selectFolder
    )
    if (chosen) set('downloadDir', chosen)
  }

  const choosePostDownloadDir = async (): Promise<void> => {
    const chosen = await window.pulse.chooseDir(
      merged.postDownloadDir || merged.downloadDir,
      t.settings.general.destinationLabel,
      t.add.selectFolder
    )
    if (chosen) set('postDownloadDir', chosen)
  }

  const chooseCookies = async (): Promise<void> => {
    const chosen = await window.pulse.chooseCookiesFile()
    if (chosen) set('cookiesFile', chosen)
  }

  const copyExtensionPath = async (): Promise<void> => {
    const path = browser?.extensionPath
    if (!path) return
    await window.pulse.writeClipboard(path)
    pushToast('success', t.settings.tools.browserCopied)
  }

  const copyFirefoxExtensionPath = async (): Promise<void> => {
    const path = browser?.firefoxExtensionPath
    if (!path || !browser?.firefoxExtensionAvailable) return
    await window.pulse.writeClipboard(path)
    pushToast('success', t.settings.tools.browserFirefoxCopied)
  }

  const installYtdlp = async (): Promise<void> => {
    setInstalling(true)
    const wasInstalled = !!stats?.ytdlp.available
    try {
      const result = await window.pulse.installYtDlp()
      pushToast(
        result.ok ? 'success' : 'error',
        result.ok
          ? wasInstalled
            ? t.toast.ytdlpUpdated
            : t.toast.ytdlpInstalled
          : result.message
      )
      refreshTools()
      if (result.ok) {
        setYtdlpUpdate(null)
        setCheckingYtdlp(true)
        window.pulse
          .checkYtdlpUpdate()
          .then(setYtdlpUpdate)
          .catch(() => setYtdlpUpdate(null))
          .finally(() => setCheckingYtdlp(false))
      }
    } finally {
      setInstalling(false)
    }
  }

  const loadDiagnostics = async (): Promise<string | null> => {
    setDiagnosticsLoading(true)
    try {
      const data = await window.pulse.diagnostics()
      const text = JSON.stringify({ ...data, generatedAt: new Date().toISOString() }, null, 2)
      setDiagnosticText(text)
      return text
    } catch {
      pushToast('error', t.settings.tools.diagnosticsFailed)
      return null
    } finally {
      setDiagnosticsLoading(false)
    }
  }

  const copyDiagnostics = async (): Promise<void> => {
    const text = diagnosticText || (await loadDiagnostics())
    if (!text) return
    await window.pulse.writeClipboard(text)
    pushToast('success', t.settings.tools.diagnosticsCopied)
  }

  const copyMcpToken = async (): Promise<void> => {
    if (!merged.mcpToken) return
    setMcpBusy('copyToken')
    try {
      await window.pulse.writeClipboard(merged.mcpToken)
      pushToast('success', t.settings.mcp.tokenCopied)
    } catch {
      pushToast('error', t.settings.mcp.tokenCopyFailed)
    } finally {
      setMcpBusy(null)
    }
  }

  const rotateMcpToken = async (): Promise<void> => {
    setMcpBusy('rotateToken')
    try {
      const next = await window.pulse.mcpRotateToken()
      set('mcpToken', next.mcpToken)
      pushToast('success', t.settings.mcp.tokenRotated)
    } catch {
      pushToast('error', t.settings.mcp.rotateFailed)
    } finally {
      setMcpBusy(null)
    }
  }

  const copyMcpConfig = async (kind: 'http' | 'stdio'): Promise<void> => {
    setMcpBusy(kind === 'http' ? 'httpConfig' : 'stdioConfig')
    try {
      const configs = await window.pulse.mcpConfigs()
      await window.pulse.writeClipboard(kind === 'http' ? configs.http : configs.stdio)
      pushToast(
        'success',
        kind === 'http'
          ? t.settings.mcp.httpConfigCopied
          : t.settings.mcp.stdioConfigCopied
      )
    } catch {
      pushToast('error', t.settings.mcp.configFailed)
    } finally {
      setMcpBusy(null)
    }
  }

  const reloadAccounts = async (): Promise<void> => {
    try {
      const [profiles, list, sites] = await Promise.all([
        window.pulse.lmsProfiles(),
        window.pulse.lmsAccounts(),
        window.pulse.lmsCustomSites()
      ])
      setAccountProfiles(profiles)
      setAccounts(list)
      setCustomSites(sites)
      setAccountOrigins((prev) => {
        const next = { ...prev }
        for (const profile of profiles) {
          if (next[profile.id] === undefined) next[profile.id] = profile.origins[0] || ''
        }
        return next
      })
    } catch {
      setAccountsLoadError(true)
    }
  }

  const setAccountMessage = (
    profileId: string,
    level: 'ok' | 'error',
    text: string
  ): void => {
    setAccountMessages((prev) => ({ ...prev, [profileId]: { level, text } }))
  }

  const clearAccountPasswords = (profile: LmsAuthProfile): void => {
    const secretKeys = profile.fields
      .filter((field) => field.type === 'password')
      .map((field) => field.key)
    if (!secretKeys.length) return
    setAccountFields((prev) => {
      const current = { ...(prev[profile.id] || {}) }
      for (const key of secretKeys) current[key] = ''
      return { ...prev, [profile.id]: current }
    })
  }

  const setAccountValue = (profileId: string, key: string, value: string): void => {
    setAccountFields((prev) => ({
      ...prev,
      [profileId]: { ...(prev[profileId] || {}), [key]: value }
    }))
  }

  const accountOriginFor = (profile: LmsAuthProfile): string =>
    profile.fixedOrigin
      ? profile.origins[0] || ''
      : (accountOrigins[profile.id] ?? profile.origins[0] ?? '').trim()

  const saveAccount = async (profile: LmsAuthProfile): Promise<void> => {
    const values = accountFields[profile.id] || {}
    const origin = accountOriginFor(profile)
    if (
      !origin ||
      profile.fields.some((field) => !field.optional && !String(values[field.key] || '').trim())
    ) {
      setAccountMessage(profile.id, 'error', t.settings.accounts.fillAll)
      pushToast('error', t.settings.accounts.fillAll)
      return
    }
    setAccountBusy((prev) => ({ ...prev, [profile.id]: 'save' }))
    try {
      const fields: Record<string, string> = {}
      for (const field of profile.fields) fields[field.key] = String(values[field.key] || '')
      const saved = await window.pulse.lmsSaveAccount({
        profileId: profile.id,
        origin: profile.fixedOrigin ? undefined : origin,
        fields
      })
      setAccounts((prev) => [
        ...prev.filter(
          (item) => !(item.profileId === saved.profileId && item.origin === saved.origin)
        ),
        saved
      ])
      clearAccountPasswords(profile)
      setAccountMessage(profile.id, 'ok', t.settings.accounts.savedMessage)
      pushToast('success', t.settings.accounts.savedMessage)
      await reloadAccounts()
    } catch (err) {
      const raw = String((err as Error)?.message || '')
      const text = /secure storage|OS encryption|encryption unavailable/i.test(raw)
        ? t.settings.accounts.secureStorageUnavailable
        : t.settings.accounts.saveFailed
      setAccountMessage(profile.id, 'error', text)
      pushToast('error', text)
    } finally {
      setAccountBusy((prev) => ({ ...prev, [profile.id]: undefined }))
    }
  }

  const testAccount = async (profile: LmsAuthProfile): Promise<void> => {
    const values = accountFields[profile.id] || {}
    const origin = accountOriginFor(profile)
    if (!origin) {
      setAccountMessage(profile.id, 'error', t.settings.accounts.fillAll)
      pushToast('error', t.settings.accounts.fillAll)
      return
    }
    const provided = profile.fields.some((field) => String(values[field.key] || '').trim())
    if (
      provided &&
      profile.fields.some((field) => !field.optional && !String(values[field.key] || '').trim())
    ) {
      setAccountMessage(profile.id, 'error', t.settings.accounts.fillAll)
      pushToast('error', t.settings.accounts.fillAll)
      return
    }
    setAccountBusy((prev) => ({ ...prev, [profile.id]: 'test' }))
    try {
      const fields: Record<string, string> = {}
      if (provided) {
        for (const field of profile.fields) fields[field.key] = String(values[field.key] || '')
      }
      const result = await window.pulse.lmsTestAccount({
        profileId: profile.id,
        origin,
        fields
      })
      clearAccountPasswords(profile)
      const text = result.ok ? t.settings.accounts.testSuccess : t.settings.accounts.testFailed
      setAccountMessage(profile.id, result.ok ? 'ok' : 'error', text)
      pushToast(result.ok ? 'success' : 'error', text)
    } catch {
      clearAccountPasswords(profile)
      setAccountMessage(profile.id, 'error', t.settings.accounts.testFailed)
      pushToast('error', t.settings.accounts.testFailed)
    } finally {
      setAccountBusy((prev) => ({ ...prev, [profile.id]: undefined }))
    }
  }

  const removeAccount = async (
    profile: LmsAuthProfile,
    saved: LmsAccountSummary | undefined
  ): Promise<void> => {
    if (!saved) return
    setAccountBusy((prev) => ({ ...prev, [profile.id]: 'remove' }))
    try {
      await window.pulse.lmsRemoveAccount(profile.id, saved.origin)
      setAccounts((prev) =>
        prev.filter(
          (item) => !(item.profileId === saved.profileId && item.origin === saved.origin)
        )
      )
      clearAccountPasswords(profile)
      setAccountMessage(profile.id, 'ok', t.settings.accounts.removedMessage)
      pushToast('success', t.settings.accounts.removedMessage)
      await reloadAccounts()
    } catch {
      setAccountMessage(profile.id, 'error', t.settings.accounts.removeFailed)
      pushToast('error', t.settings.accounts.removeFailed)
    } finally {
      setAccountBusy((prev) => ({ ...prev, [profile.id]: undefined }))
    }
  }

  const openNewSiteForm = (): void => {
    setSiteForm(emptyCustomSiteForm())
    setSiteMessage(null)
  }

  const openEditSiteForm = (site: LmsCustomSite): void => {
    setSiteForm({
      id: site.id,
      name: site.name,
      pageUrl: `${site.origins[0] || ''}${site.pagePattern || ''}`,
      loginUrl: site.loginUrl,
      usernameField: site.usernameField,
      passwordField: site.passwordField,
      extraFields: site.extraFields.map((field) => ({ ...field }))
    })
    setSiteMessage(null)
  }

  const updateSiteForm = (patch: Partial<CustomSiteFormState>): void => {
    setSiteForm((prev) => (prev ? { ...prev, ...patch } : prev))
  }

  const updateExtraSiteField = (
    index: number,
    patch: Partial<{ key: string; optional: boolean }>
  ): void => {
    setSiteForm((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        extraFields: prev.extraFields.map((field, i) =>
          i === index ? { ...field, ...patch } : field
        )
      }
    })
  }

  const addExtraSiteField = (): void => {
    setSiteForm((prev) =>
      prev
        ? { ...prev, extraFields: [...prev.extraFields, { key: '', optional: false }] }
        : prev
    )
  }

  const removeExtraSiteField = (index: number): void => {
    setSiteForm((prev) =>
      prev ? { ...prev, extraFields: prev.extraFields.filter((_, i) => i !== index) } : prev
    )
  }

  const saveCustomSite = async (): Promise<void> => {
    if (!siteForm || siteSaving) return
    if (
      !siteForm.name.trim() ||
      !siteForm.pageUrl.trim() ||
      !siteForm.loginUrl.trim() ||
      !siteForm.usernameField.trim() ||
      !siteForm.passwordField.trim()
    ) {
      setSiteMessage({ level: 'error', text: t.settings.accounts.siteFieldsRequired })
      return
    }
    setSiteSaving(true)
    setSiteMessage(null)
    try {
      await window.pulse.lmsSaveCustomSite({
        id: siteForm.id,
        name: siteForm.name.trim(),
        pageUrl: siteForm.pageUrl.trim(),
        loginUrl: siteForm.loginUrl.trim(),
        usernameField: siteForm.usernameField.trim(),
        passwordField: siteForm.passwordField.trim(),
        extraFields: siteForm.extraFields
          .filter((field) => field.key.trim())
          .map((field) => ({ key: field.key.trim(), optional: field.optional }))
      })
      await reloadAccounts()
      setSiteForm(null)
      setSiteMessage({ level: 'ok', text: t.settings.accounts.siteSavedMessage })
      pushToast('success', t.settings.accounts.siteSavedMessage)
    } catch {
      setSiteMessage({ level: 'error', text: t.settings.accounts.siteSaveFailed })
      pushToast('error', t.settings.accounts.siteSaveFailed)
    } finally {
      setSiteSaving(false)
    }
  }

  const removeCustomSite = async (site: LmsCustomSite): Promise<void> => {
    if (siteRemovingId) return
    if (
      !window.confirm(
        t.settings.accounts.removeSiteConfirm.replace('{name}', site.name)
      )
    ) {
      return
    }
    setSiteRemovingId(site.id)
    setSiteMessage(null)
    try {
      await window.pulse.lmsRemoveCustomSite(site.id)
      if (siteForm?.id === site.id) setSiteForm(null)
      const accountKey = `custom:${site.id}`
      setAccountFields((prev) => {
        if (!(accountKey in prev)) return prev
        const next = { ...prev }
        delete next[accountKey]
        return next
      })
      setAccountMessages((prev) => {
        if (!(accountKey in prev)) return prev
        const next = { ...prev }
        delete next[accountKey]
        return next
      })
      await reloadAccounts()
      setSiteMessage({ level: 'ok', text: t.settings.accounts.siteRemovedMessage })
      pushToast('success', t.settings.accounts.siteRemovedMessage)
    } catch {
      setSiteMessage({ level: 'error', text: t.settings.accounts.siteRemoveFailed })
      pushToast('error', t.settings.accounts.siteRemoveFailed)
    } finally {
      setSiteRemovingId(null)
    }
  }

  const renderAccountCard = (profile: LmsAuthProfile): React.JSX.Element => {
    const values = accountFields[profile.id] || {}
    const originValue = profile.fixedOrigin
      ? profile.origins[0] || ''
      : accountOrigins[profile.id] ?? profile.origins[0] ?? ''
    const saved = accounts.find(
      (item) => item.profileId === profile.id && originKey(item.origin) === originKey(originValue)
    )
    const busyState = accountBusy[profile.id]
    const message = accountMessages[profile.id]
    const displayName =
      profile.id === 'classino' ? t.settings.accounts.courseSiteName : profile.name
    return (
      <section key={profile.id} className="rounded-xl border border-line bg-elev/25 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[13px] font-semibold">
              <KeyRound size={14} className="text-brand" />
              {displayName}
            </div>
            {profile.fixedOrigin && !profile.hideOrigin ? (
              <div className="mt-0.5 text-[10px] text-faint" dir="ltr">
                {originValue}
              </div>
            ) : null}
          </div>
          <div className="text-end">
            <span
              className={cn(
                'chip py-0! text-[9.5px]!',
                saved ? 'border-ok/25! text-ok!' : 'text-faint!'
              )}
            >
              {saved ? t.settings.accounts.statusSaved : t.settings.accounts.statusEmpty}
            </span>
            <div className="mt-1 text-[10px] text-muted">
              {saved ? t.settings.accounts.savedAs.replace('{id}', saved.displayId) : ''}
            </div>
          </div>
        </div>

        {!profile.fixedOrigin ? (
          <label className="mt-3 block">
            <span className="mb-1 block text-[11px] text-faint">
              {t.settings.accounts.origin}
            </span>
            <input
              value={originValue}
              onChange={(e) =>
                setAccountOrigins((prev) => ({ ...prev, [profile.id]: e.target.value }))
              }
              placeholder="https://example.com"
              className="field h-9 w-full px-3 text-[12px]"
              dir="ltr"
              disabled={!!busyState}
              spellCheck={false}
            />
          </label>
        ) : null}

        <div
          className={cn(
            'mt-3 grid gap-3',
            profile.fields.length > 1 ? 'sm:grid-cols-2' : ''
          )}
        >
          {profile.fields.map((field) => {
            const baseLabel =
              t.settings.accounts.fields[field.key as keyof typeof t.settings.accounts.fields] ||
              field.key
            const fieldLabel = field.optional
              ? `${baseLabel} (${t.settings.accounts.optionalShort})`
              : baseLabel
            return (
              <label key={field.key} className="block">
                <span className="mb-1 block text-[11px] text-faint">{fieldLabel}</span>
                <input
                  type={field.type === 'password' ? 'password' : 'text'}
                  value={values[field.key] || ''}
                  onChange={(e) => setAccountValue(profile.id, field.key, e.target.value)}
                  autoComplete={field.autocomplete}
                  className="field h-9 w-full px-3 text-[12px]"
                  dir="ltr"
                  disabled={!!busyState}
                  spellCheck={false}
                />
              </label>
            )
          })}
        </div>

        <p className="mt-2.5 flex items-start gap-1.5 text-[10px] leading-relaxed text-faint">
          <Info size={11} className="mt-[1px] shrink-0" />
          {t.settings.accounts.passwordReentry}
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-primary h-8 px-3 text-[10.5px]"
            onClick={() => void saveAccount(profile)}
            disabled={!!busyState}
          >
            {busyState === 'save' ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Check size={13} />
            )}
            {busyState === 'save'
              ? t.settings.accounts.saving
              : t.settings.accounts.save}
          </button>
          <button
            type="button"
            className="btn btn-soft h-8 px-3 text-[10.5px]"
            onClick={() => void testAccount(profile)}
            disabled={!!busyState}
          >
            {busyState === 'test' ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <ShieldCheck size={13} />
            )}
            {busyState === 'test'
              ? t.settings.accounts.testing
              : t.settings.accounts.test}
          </button>
          <button
            type="button"
            className="btn btn-ghost ms-auto h-8 px-3 text-[10.5px] text-bad"
            onClick={() => void removeAccount(profile, saved)}
            disabled={!saved || !!busyState}
          >
            {busyState === 'remove' ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Trash2 size={13} />
            )}
            {t.settings.accounts.remove}
          </button>
        </div>

        {message ? (
          <div
            className={cn(
              'mt-2.5 rounded-lg border px-2.5 py-2 text-[10.5px] leading-relaxed',
              message.level === 'ok'
                ? 'border-ok/25 bg-ok/8 text-ok'
                : 'border-bad/25 bg-bad/8 text-bad'
            )}
          >
            {message.text}
          </div>
        ) : null}
      </section>
    )
  }

  const tabs: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: t.settings.tabs.general, icon: <Settings2 size={15} /> },
    { id: 'speed', label: t.settings.tabs.speed, icon: <Gauge size={15} /> },
    { id: 'proxy', label: t.settings.tabs.proxy, icon: <Network size={15} /> },
    { id: 'appearance', label: t.settings.tabs.appearance, icon: <Monitor size={15} /> },
    { id: 'tools', label: t.settings.tabs.tools, icon: <Wrench size={15} /> },
    { id: 'mcp', label: t.settings.tabs.mcp, icon: <Plug size={15} /> },
    { id: 'accounts', label: t.settings.tabs.accounts, icon: <KeyRound size={15} /> },
    { id: 'about', label: t.settings.tabs.about, icon: <Info size={15} /> }
  ]

  const ytdlp = stats?.ytdlp
  const ffmpeg = stats?.ffmpeg
  const mcpEndpointUrl =
    mcpStatus?.endpoint ??
    mcpEndpoint(isValidMcpPort(merged.mcpPort) ? merged.mcpPort : DEFAULT_MCP_PORT)

  return (
    <Modal open={settingsOpen} onClose={() => setSettingsOpen(false)} width={1060} className="flex h-[760px] max-h-[90vh] flex-col" label={t.settings.title}>
      <div className="flex shrink-0 items-center gap-3 border-b border-line/70 px-6 py-4">
        <div className="grid h-9 w-9 place-items-center rounded-xl bg-brand/12 text-brand">
          <Settings2 size={17} />
        </div>
        <div>
          <h2 className="text-[17px] font-extrabold tracking-tight">{t.settings.title}</h2>
          <p className="text-[12.5px] text-muted">{t.settings.subtitle}</p>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex w-[220px] shrink-0 flex-col gap-0.5 border-e border-line/70 p-3">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={cn(
                'flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] font-medium transition',
                tab === item.id ? 'bg-brand/12 text-ink' : 'text-muted hover:bg-elev2/70 hover:text-ink'
              )}
            >
              <span className={tab === item.id ? 'text-brand' : 'text-faint'}>{item.icon}</span>
              {item.label}
              <ChevronRight size={12} className={cn('ms-auto text-faint flip-x', tab === item.id ? 'opacity-100' : 'opacity-0')} />
            </button>
          ))}
          <div className="mt-auto px-1 pb-1 text-[11px] leading-relaxed text-faint">
            Pulse v{system?.appVersion ?? '1.0.0'} · {system?.platform === 'linux' ? 'Linux' : 'Windows'}
          </div>
        </div>

        <div className="scroll-y min-w-0 flex-1 p-5">
          {tab === 'general' ? (
            <div className="space-y-5">
              <Group title={t.settings.general.dir} hint={t.settings.general.dirHint}>
                <div className="flex gap-1.5">
                  <input
                    value={merged.downloadDir}
                    onChange={(e) => set('downloadDir', e.target.value)}
                    aria-label={t.settings.general.dir}
                    className="field h-9 min-w-0 flex-1 px-3 text-[12.5px]"
                    dir="ltr"
                  />
                  <button type="button" className="btn btn-ghost h-9 px-3 text-[12.5px]" onClick={() => void chooseDir()}>
                    <FolderOpen size={14} />
                    {t.add.browse}
                  </button>
                </div>
              </Group>

              <Group title={t.settings.general.afterDownload} hint={t.settings.general.afterDownloadHint}>
                <div className="space-y-2.5">
                  <ToggleRow
                    title={t.settings.general.autoOrganize}
                    hint={t.settings.general.autoOrganizeHint}
                    checked={merged.autoOrganize}
                    onChange={(v) => set('autoOrganize', v)}
                  />
                  <div className="flex gap-1.5">
                    <input
                      value={merged.postDownloadDir}
                      onChange={(e) => set('postDownloadDir', e.target.value)}
                      placeholder={t.settings.general.destinationPlaceholder}
                      aria-label={t.settings.general.destinationLabel}
                      className="field h-9 min-w-0 flex-1 px-3 text-[12.5px]"
                      dir="ltr"
                    />
                    <button type="button" className="btn btn-ghost h-9 px-3 text-[12.5px]" onClick={() => void choosePostDownloadDir()}>
                      <FolderOpen size={14} />
                      {t.add.browse}
                    </button>
                  </div>
                  <p className="text-[10px] leading-relaxed text-faint">{t.settings.general.destinationEmpty}</p>
                  <div className="border-t border-line/60 pt-3">
                    <div className="flex items-start justify-between gap-2">
                      <div><div className="text-[11px] font-semibold text-muted">{t.settings.general.rules}</div><p className="mt-0.5 text-[9.5px] text-faint">{t.settings.general.rulesHint}</p></div>
                      <button type="button" className="btn btn-ghost h-7 shrink-0 px-2 text-[10px]" onClick={() => set('organizeRules', [...merged.organizeRules, { id: crypto.randomUUID(), category: 'any', contains: '', folder: '' }])}>{t.settings.general.addRule}</button>
                    </div>
                    <div className="mt-2 space-y-2">
                      {merged.organizeRules.map((rule, index) => <div key={rule.id} className="grid gap-1.5 rounded-lg border border-line/60 p-2 sm:grid-cols-[120px_1fr_1fr_auto]">
                        <select value={rule.category || 'any'} onChange={(event) => updateRule(index, { category: event.target.value })} aria-label={t.settings.general.ruleCategory} className="field h-8 w-full px-2 text-[10px]"><option value="any">{t.settings.general.ruleAny}</option>{['video','audio','image','archive','document','other'].map((cat) => <option key={cat} value={cat}>{cat}</option>)}</select>
                        <input value={rule.contains} onChange={(event) => updateRule(index, { contains: event.target.value })} placeholder={t.settings.general.ruleContains} aria-label={t.settings.general.ruleContains} className="field h-8 min-w-0 px-2 text-[10px]" />
                        <input value={rule.folder} onChange={(event) => updateRule(index, { folder: event.target.value })} placeholder={t.settings.general.ruleFolder} aria-label={t.settings.general.ruleFolder} className="field h-8 min-w-0 px-2 text-[10px]" />
                        <button type="button" className="icon-btn h-8 w-8 text-bad" onClick={() => set('organizeRules', merged.organizeRules.filter((_, i) => i !== index))} aria-label={t.settings.general.removeRule}><span aria-hidden="true">×</span></button>
                      </div>)}
                    </div>
                  </div>
                </div>
              </Group>

              <div className="grid grid-cols-2 gap-4">
                <Group title={t.settings.general.concurrent} hint={t.settings.general.concurrentHint}>
                  <Stepper
                    value={merged.maxConcurrent}
                    min={1}
                    max={10}
                    onChange={(v) => set('maxConcurrent', v)}
                  />
                </Group>
                <Group title={t.settings.general.connections} hint={t.settings.general.connectionsHint}>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={1}
                      max={32}
                      value={merged.connections}
                      onChange={(e) => set('connections', Number(e.target.value))}
                      aria-label={t.settings.general.connections}
                      className="flex-1 accent-[var(--c-brand)]"
                    />
                    <span className="chip text-[12px]! text-brand! tabular">{merged.connections}</span>
                  </div>
                </Group>
              </div>

              <div className="overflow-hidden rounded-xl border border-line">
                <ToggleRow
                  title={t.settings.general.multiNetwork}
                  hint={
                    proxyActive
                      ? t.settings.general.multiNetworkProxy
                      : t.settings.general.multiNetworkHint
                  }
                  checked={merged.multiNetwork}
                  onChange={(v) => set('multiNetwork', v)}
                />
                {merged.multiNetwork && !proxyActive ? (
                  <div className="border-t border-line/60 px-4 pb-4 pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11.5px] font-semibold text-muted">
                        {t.settings.general.multiNetworkAdapters}
                      </div>
                      <button
                        type="button"
                        onClick={() => void refreshAdapters()}
                        className="btn btn-ghost h-7 px-2 text-[10px]"
                      >
                        <RefreshCw size={11} />
                        {t.settings.general.refreshAdapters}
                      </button>
                    </div>
                    {adapters.length ? (
                      <>
                        <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                          {adapters.map((adapter) => {
                            const checked = selectedAdapters.includes(adapter.address)
                            return (
                              <label
                                key={adapter.id}
                                className={cn(
                                  'flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-[11px] transition',
                                  checked
                                    ? 'border-brand/40 bg-brand/8 text-ink'
                                    : 'border-line bg-elev/25 text-muted hover:border-line2'
                                )}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleAdapter(adapter.address)}
                                  className="h-3.5 w-3.5 accent-[var(--c-brand)]"
                                />
                                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-elev2 text-faint">
                                  <Network size={12} />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate">{adapter.device}</span>
                                  <span className="block text-[9.5px] text-faint" dir="ltr">
                                    {adapter.address}
                                  </span>
                                </span>
                              </label>
                            )
                          })}
                        </div>
                        <p className="mt-2 text-[9.5px] text-faint">
                          {merged.networkAdapters.length === 0
                            ? t.settings.general.multiNetworkAll
                            : t.settings.general.multiNetworkCount.replace(
                                '{count}',
                                String(selectedAdapters.length)
                              )}
                        </p>
                      </>
                    ) : (
                      <p className="mt-2 text-[10px] leading-relaxed text-faint">
                        {t.settings.general.multiNetworkNone}
                      </p>
                    )}
                  </div>
                ) : null}
              </div>

              <div className="divide-y divide-line/60 overflow-hidden rounded-xl border border-line">
                <ToggleRow
                  title={t.settings.general.autoResume}
                  hint={t.settings.general.autoResumeHint}
                  checked={merged.autoResume}
                  onChange={(v) => set('autoResume', v)}
                />
                <ToggleRow
                  title={t.settings.general.autoRetry}
                  hint={t.settings.general.autoRetryHint}
                  checked={merged.autoRetry}
                  onChange={(v) => set('autoRetry', v)}
                />
                <ToggleRow
                  title={t.settings.general.launchAtStartup}
                  hint={
                    system && !system.autoStartSupported
                      ? t.settings.general.launchAtStartupUnsupported
                      : t.settings.general.launchAtStartupHint
                  }
                  checked={merged.launchAtStartup}
                  onChange={(v) => set('launchAtStartup', v)}
                  disabled={system ? !system.autoStartSupported : false}
                />
                <ToggleRow
                  title={t.settings.general.startMinimized}
                  hint={t.settings.general.startMinimizedHint}
                  checked={merged.startMinimized}
                  onChange={(v) => set('startMinimized', v)}
                  disabled={system ? !system.autoStartSupported : false}
                />
                <ToggleRow
                  title={t.settings.general.notify}
                  checked={merged.notifyOnComplete}
                  onChange={(v) => set('notifyOnComplete', v)}
                />
                <ToggleRow
                  title={t.settings.general.clipboard}
                  hint={t.settings.general.clipboardHint}
                  checked={merged.clipboardWatch}
                  onChange={(v) => set('clipboardWatch', v)}
                />
                <ToggleRow
                  title={t.settings.general.focusMode}
                  hint={t.settings.general.focusModeHint}
                  checked={merged.focusMode}
                  onChange={(v) => set('focusMode', v)}
                />
                <ToggleRow
                  title={t.settings.general.shutdown}
                  hint={t.settings.general.shutdownHint}
                  checked={merged.shutdownWhenDone}
                  onChange={(v) => set('shutdownWhenDone', v)}
                />
                <ToggleRow
                  title={t.settings.tools.seed}
                  checked={merged.seedAfterComplete}
                  onChange={(v) => set('seedAfterComplete', v)}
                />
              </div>
            </div>
          ) : null}

          {tab === 'speed' ? (
            <div className="space-y-5">
              <div className="rounded-xl border border-line bg-elev/30 p-4">
                <div className="flex items-center gap-2 text-[14px] font-semibold">
                  <Gauge size={16} className="text-brand" />
                  {t.settings.speed.title}
                </div>
                <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{t.settings.speed.desc}</p>
                <div className="mt-3 grid grid-cols-3 gap-1.5">
                  {[
                    { value: 0, label: t.settings.speed.unlimited },
                    { value: 1024 * 1024, label: '1 MB/s' },
                    { value: 2 * 1024 * 1024, label: '2 MB/s' },
                    { value: 5 * 1024 * 1024, label: '5 MB/s' },
                    { value: 10 * 1024 * 1024, label: '10 MB/s' },
                    { value: 25 * 1024 * 1024, label: '25 MB/s' }
                  ].map((preset) => {
                    const active = merged.globalSpeedLimit === preset.value
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => {
                          set('globalSpeedLimit', preset.value)
                          setCustomLimit(preset.value ? String(preset.value / (1024 * 1024)) : '')
                        }}
                        className={cn(
                          'rounded-lg border px-2 py-2 text-[12.5px] transition',
                          active
                            ? 'border-brand/50 bg-brand/10 font-semibold text-brand'
                            : 'border-line bg-panel/40 text-muted hover:border-line2 hover:text-ink'
                        )}
                      >
                        {preset.label}
                      </button>
                    )
                  })}
                </div>
                <div className="mt-3 flex items-end gap-2">
                  <div className="flex-1">
                    <div className="mb-1 text-[11.5px] font-semibold text-muted">{t.settings.speed.custom}</div>
                    <div className="relative">
                      <input
                        type="number"
                        min={0}
                        step={0.5}
                        value={customLimit}
                        onChange={(e) => {
                          setCustomLimit(e.target.value)
                          const n = Number(e.target.value)
                          set('globalSpeedLimit', Number.isFinite(n) && n > 0 ? Math.round(n * 1024 * 1024) : 0)
                        }}
                        placeholder="0"
                        aria-label={t.settings.speed.custom}
                        className="field h-9 w-full px-3 pe-16 text-[13px] tabular"
                        dir="ltr"
                      />
                      <span className="absolute end-3 top-1/2 -translate-y-1/2 text-[11px] text-faint">
                        MB/s
                      </span>
                    </div>
                  </div>
                  <div className="pb-2 text-[11.5px] text-faint">{t.settings.speed.note}</div>
                </div>
                <div className="mt-4 border-t border-line/60 pt-4">
                  <div className="text-[11.5px] font-semibold text-muted">{t.settings.speed.monthlyQuota}</div>
                  <p className="mt-1 text-[10px] leading-relaxed text-faint">{t.settings.speed.monthlyQuotaHint}</p>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      step={0.5}
                      value={monthlyQuota}
                      onChange={(e) => {
                        setMonthlyQuota(e.target.value)
                        const n = Number(e.target.value)
                        set('monthlyDownloadLimit', Number.isFinite(n) && n > 0 ? Math.round(n * 1024 * 1024 * 1024) : 0)
                      }}
                      placeholder="0"
                      aria-label={t.settings.speed.monthlyQuota}
                      className="field h-9 w-40 px-3 text-[13px] tabular"
                      dir="ltr"
                    />
                    <span className="text-[11px] text-faint">{t.settings.speed.monthlyQuotaUnit}</span>
                    <span className="ms-auto text-[10px] text-muted tabular">{t.settings.speed.monthlyQuotaUsed.replace('{value}', (merged.monthlyDownloadUsed / (1024 * 1024 * 1024)).toFixed(2))}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {tab === 'proxy' ? (
            <div className="space-y-5">
              <div className="rounded-xl border border-line bg-elev/30 p-4">
                <div className="flex items-center gap-2 text-[14px] font-semibold">
                  <Network size={16} className="text-brand" />
                  {t.settings.proxy.title}
                </div>
                <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{t.settings.proxy.desc}</p>
                <label className="mt-3 block">
                  <span className="mb-1 block text-[11.5px] font-semibold text-muted">
                    {t.settings.proxy.address}
                  </span>
                  <div className="flex gap-1.5">
                    <input
                      value={merged.proxy}
                      onChange={(e) => set('proxy', e.target.value)}
                      placeholder={t.settings.proxy.placeholder}
                      aria-label={t.settings.proxy.address}
                      className={cn(
                        'field h-9 min-w-0 flex-1 px-3 text-[13px]',
                        !proxy.ok && 'border-bad/60'
                      )}
                      dir="ltr"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      onClick={() => set('proxy', '')}
                      disabled={!merged.proxy}
                      className="btn btn-ghost h-9 shrink-0 px-2.5 text-[11.5px] disabled:opacity-40"
                    >
                      {t.settings.proxy.clear}
                    </button>
                  </div>
                </label>
                <div className="mt-2 flex items-start gap-1.5 text-[11.5px] leading-relaxed">
                  {!proxy.ok ? (
                    <>
                      <AlertTriangle size={12} className="mt-0.5 shrink-0 text-bad" />
                      <span className="text-bad">{t.settings.proxy.errors[proxy.error]}</span>
                    </>
                  ) : proxy.proxy ? (
                    <>
                      <ShieldCheck size={12} className="mt-0.5 shrink-0 text-ok" />
                      <span className="text-ok">
                        {t.settings.proxy.active}:{' '}
                        <span dir="ltr" className="font-medium">
                          {proxyEndpoint(proxy.proxy)}
                        </span>
                      </span>
                    </>
                  ) : (
                    <>
                      <Globe2 size={12} className="mt-0.5 shrink-0 text-faint" />
                      <span className="text-faint">{t.settings.proxy.direct}</span>
                    </>
                  )}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-faint">{t.settings.proxy.hint}</p>
              </div>

              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="flex items-center gap-2 text-[12.5px] font-semibold">
                  <ShieldCheck size={13} className="text-faint" />
                  {t.settings.proxy.scopeTitle}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-faint">{t.settings.proxy.scope}</p>
                <p className="mt-2 text-[11px] leading-relaxed text-faint">{t.settings.proxy.authHint}</p>
                <div className="mt-2 rounded-lg border border-line/70 bg-panel/40 px-2.5 py-2">
                  <div className="text-[10.5px] font-semibold text-muted">
                    {t.settings.proxy.examplesLabel}
                  </div>
                  <div className="mt-1 text-[11px] leading-relaxed text-faint" dir="ltr">
                    {t.settings.proxy.examples}
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {tab === 'appearance' ? (
            <div className="space-y-5">
              <Group title={t.settings.appearance.theme}>
                <div className="grid grid-cols-3 gap-2">
                  <ThemeCard
                    active={merged.theme === 'dark'}
                    label={t.settings.appearance.dark}
                    icon={<Moon size={16} />}
                    preview={{ bg: '#0d1017', bar: 'rgba(255,255,255,0.16)', accent: '#4a7df0' }}
                    onClick={() => set('theme', 'dark')}
                  />
                  <ThemeCard
                    active={merged.theme === 'light'}
                    label={t.settings.appearance.light}
                    icon={<Sun size={16} />}
                    preview={{ bg: '#ffffff', bar: 'rgba(15,23,42,0.14)', accent: '#2f5fd0' }}
                    onClick={() => set('theme', 'light')}
                  />
                  <ThemeCard
                    active={merged.theme === 'system'}
                    label={t.settings.appearance.system}
                    icon={<Monitor size={16} />}
                    preview={{
                      bg: '#0d1017',
                      bar: 'rgba(255,255,255,0.16)',
                      accent: '#4a7df0',
                      altBg: '#ffffff',
                      altBar: 'rgba(15,23,42,0.14)'
                    }}
                    onClick={() => set('theme', 'system')}
                  />
                </div>
                {merged.theme === 'system' ? (
                  <p className="mt-2 text-[11px] leading-relaxed text-faint">
                    {t.settings.appearance.systemHint}
                  </p>
                ) : null}
              </Group>

              <Group title={t.settings.appearance.language} hint={t.settings.appearance.direction}>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => set('language', 'fa')}
                    className={cn(
                      'flex items-center justify-between rounded-xl border px-3 py-3 text-[14px] transition',
                      merged.language === 'fa'
                        ? 'border-brand/50 bg-brand/10 font-semibold text-brand'
                        : 'border-line bg-elev/25 text-muted hover:border-line2'
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Globe2 size={15} />
                      {t.settings.appearance.persian}
                    </span>
                    {merged.language === 'fa' ? <Check size={15} /> : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => set('language', 'en')}
                    className={cn(
                      'flex items-center justify-between rounded-xl border px-3 py-3 text-[14px] transition',
                      merged.language === 'en'
                        ? 'border-brand/50 bg-brand/10 font-semibold text-brand'
                        : 'border-line bg-elev/25 text-muted hover:border-line2'
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Globe2 size={15} />
                      {t.settings.appearance.english}
                    </span>
                    {merged.language === 'en' ? <Check size={15} /> : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => set('language', 'ja')}
                    className={cn(
                      'flex items-center justify-between rounded-xl border px-3 py-3 text-[14px] transition',
                      merged.language === 'ja'
                        ? 'border-brand/50 bg-brand/10 font-semibold text-brand'
                        : 'border-line bg-elev/25 text-muted hover:border-line2'
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Globe2 size={15} />
                      {t.settings.appearance.japanese}
                    </span>
                    {merged.language === 'ja' ? <Check size={15} /> : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => set('language', 'ru')}
                    className={cn(
                      'flex items-center justify-between rounded-xl border px-3 py-3 text-[14px] transition',
                      merged.language === 'ru'
                        ? 'border-brand/50 bg-brand/10 font-semibold text-brand'
                        : 'border-line bg-elev/25 text-muted hover:border-line2'
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Globe2 size={15} />
                      {t.settings.appearance.russian}
                    </span>
                    {merged.language === 'ru' ? <Check size={15} /> : null}
                  </button>
                </div>
              </Group>
            </div>
          ) : null}

          {tab === 'tools' ? (
            <div className="space-y-3">
              <ToolCard
                title={t.settings.tools.ytdlp}
                desc={t.settings.tools.ytdlpDesc}
                ready={!!ytdlp?.available}
                version={ytdlp?.version}
                path={ytdlp?.path}
                t={t}
                action={
                  !ytdlp?.available ? (
                    <button
                      type="button"
                      onClick={() => void installYtdlp()}
                      disabled={installing}
                      className="btn btn-soft h-8 px-2.5 text-[12px]"
                    >
                      {installing ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                      {installing ? t.settings.tools.installing : t.settings.tools.install}
                    </button>
                  ) : installing ? (
                    <span className="flex items-center gap-1 text-[11.5px] font-semibold text-faint">
                      <Loader2 size={12} className="animate-spin" /> {t.settings.tools.updating}
                    </span>
                  ) : checkingYtdlp ? (
                    <span className="flex items-center gap-1 text-[11.5px] font-semibold text-faint">
                      <Loader2 size={12} className="animate-spin" /> {t.settings.tools.checkingUpdate}
                    </span>
                  ) : ytdlpUpdate?.hasUpdate ? (
                    <button
                      type="button"
                      onClick={() => void installYtdlp()}
                      className="btn btn-soft h-8 px-2.5 text-[12px]"
                    >
                      <Download size={12} />
                      {t.settings.tools.updateTo.replace('{version}', ytdlpUpdate.latest || '')}
                    </button>
                  ) : !ytdlpUpdate ? (
                    <button
                      type="button"
                      onClick={() => void installYtdlp()}
                      className="btn btn-soft h-8 px-2.5 text-[12px]"
                    >
                      <Download size={12} />
                      {t.settings.tools.update}
                    </button>
                  ) : (
                    <span className="flex items-center gap-1 text-[11.5px] font-semibold text-ok">
                      <Check size={12} /> {t.settings.tools.upToDate}
                    </span>
                  )
                }
              />
              <div className="rounded-xl border border-line bg-elev/25">
                <ToggleRow
                  title={t.settings.tools.ytdlpAutoCheck}
                  hint={t.settings.tools.ytdlpAutoCheckHint}
                  checked={merged.ytdlpAutoCheck}
                  onChange={(v) => set('ytdlpAutoCheck', v)}
                />
              </div>
              <Group title={t.settings.tools.torrent} hint={t.settings.tools.uploadLimitHint}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-muted">{t.settings.tools.uploadLimit} (KB/s)</span>
                    <input type="number" min="0" value={merged.torrentUploadLimit ? Math.round(merged.torrentUploadLimit / 1024) : 0} onChange={(event) => set('torrentUploadLimit', Math.max(0, Number(event.target.value) || 0) * 1024)} className="field h-9 w-full px-3 text-[12px]" dir="ltr" />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-muted">{t.settings.tools.seedRatio}</span>
                    <input type="number" min="0" step="0.1" value={merged.torrentSeedRatio} onChange={(event) => set('torrentSeedRatio', Math.max(0, Number(event.target.value) || 0))} className="field h-9 w-full px-3 text-[12px]" dir="ltr" />
                    <span className="mt-1 block text-[9px] text-faint">{t.settings.tools.seedRatioHint}</span>
                  </label>
                </div>
              </Group>
              <Group title={t.settings.tools.torrentRss} hint={t.settings.tools.rssEnabled}>
                <div className="space-y-2">
                  {rssFeeds.map((feed, index) => <div key={feed.id} className="grid gap-1.5 rounded-lg border border-line/60 p-2 sm:grid-cols-[1fr_96px_auto_auto_auto]">
                    <input value={feed.url} onChange={(event) => setRssFeeds((items) => items.map((item, i) => i === index ? { ...item, url: event.target.value } : item))} placeholder={t.settings.tools.rssUrl} aria-label={t.settings.tools.rssUrl} className="field h-8 px-2 text-[10px]" dir="ltr" />
                    <input type="number" min="5" value={feed.intervalMinutes} onChange={(event) => setRssFeeds((items) => items.map((item, i) => i === index ? { ...item, intervalMinutes: Math.max(5, Number(event.target.value) || 5) } : item))} aria-label={t.settings.tools.rssInterval} className="field h-8 px-2 text-[10px]" dir="ltr" />
                    <label className="flex items-center gap-1 text-[9px] text-muted"><input type="checkbox" checked={feed.enabled} onChange={(event) => setRssFeeds((items) => items.map((item, i) => i === index ? { ...item, enabled: event.target.checked } : item))} />{t.settings.tools.rssEnabled}</label>
                    <label className="flex items-center gap-1 text-[9px] text-muted"><input type="checkbox" checked={feed.autoDownload !== false} onChange={(event) => setRssFeeds((items) => items.map((item, i) => i === index ? { ...item, autoDownload: event.target.checked } : item))} />{t.settings.tools.rssAuto}</label>
                    <button type="button" className="icon-btn h-8 w-8 text-bad" onClick={() => setRssFeeds((items) => items.filter((_, i) => i !== index))} aria-label={t.settings.general.removeRule}>×</button>
                  </div>)}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn btn-ghost h-8 px-2 text-[10px]" onClick={() => setRssFeeds((items) => [...items, { id: crypto.randomUUID(), url: '', enabled: true, intervalMinutes: 15, knownItems: [], autoDownload: true }])}>{t.settings.tools.rssAdd}</button>
                    <button type="button" className="btn btn-soft h-8 px-2 text-[10px]" onClick={() => { set('torrentRssFeeds', rssFeeds); pushToast('success', t.settings.tools.rssSaved) }}>{t.settings.tools.rssSave}</button>
                  </div>
                </div>
              </Group>
              <ToolCard
                title={t.settings.tools.ffmpeg}
                desc={t.settings.tools.ffmpegDesc}
                ready={!!ffmpeg?.available}
                path={ffmpeg?.path}
                t={t}
                action={
                  ffmpeg?.available ? (
                    <span className="flex items-center gap-1 text-[11.5px] font-semibold text-ok">
                      <Check size={12} /> {t.settings.tools.available}
                    </span>
                  ) : (
                    <span className="text-[11.5px] font-semibold text-bad">{t.settings.tools.missing}</span>
                  )
                }
              />
              <ToolCard
                title={t.settings.tools.torrent}
                desc={t.settings.tools.torrentDesc}
                ready={stats?.torrentEngine === 'ready'}
                t={t}
                extra={
                  <div className="flex items-center gap-2">
                    <span className="text-[11.5px] text-faint">{t.settings.tools.port}</span>
                    <input
                      type="number"
                      value={merged.torrentPort}
                      onChange={(e) => set('torrentPort', Number(e.target.value) || 51413)}
                      aria-label={t.settings.tools.port}
                      className="field h-7 w-[76px] px-2 text-[12px] tabular"
                      dir="ltr"
                    />
                  </div>
                }
                action={
                  stats?.torrentEngine === 'ready' ? (
                    <span className="flex items-center gap-1 text-[11.5px] font-semibold text-ok">
                      <Check size={12} /> {t.settings.tools.engineReady}
                    </span>
                  ) : (
                    <span className="text-[11.5px] font-semibold text-warn">
                      {stats?.torrentEngine === 'starting' ? t.add.analyzing : t.settings.tools.engineIdle}
                    </span>
                  )
                }
              />
              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="flex items-start gap-2.5">
                  <Globe2 size={13} className="mt-0.5 shrink-0 text-faint" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-semibold">{t.settings.tools.browser}</span>
                      <span
                        className={cn(
                          'text-[11px] font-semibold',
                          browser?.running ? 'text-ok' : 'text-faint'
                        )}
                      >
                        {browser?.running
                          ? t.settings.tools.browserRunning.replace('{port}', String(browser.port))
                          : t.settings.tools.browserStopped}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
                      {t.settings.tools.browserDesc}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void window.pulse.openExtensionFolder()}
                        className="btn btn-ghost h-7 px-2 text-[11.5px]"
                      >
                        <FolderOpen size={11} />
                        {t.settings.tools.browserFolder}
                      </button>
                      <button
                        type="button"
                        onClick={() => void copyExtensionPath()}
                        className="btn btn-ghost h-7 px-2 text-[11.5px]"
                      >
                        <Copy size={11} />
                        {t.settings.tools.browserCopyPath}
                      </button>
                      <span className="text-[11px] text-faint">
                        {browser?.running
                          ? browser.clients > 0
                            ? t.settings.tools.browserClients.replace(
                                '{count}',
                                String(browser.clients)
                              )
                            : t.settings.tools.browserNoClients
                          : t.settings.tools.browserInstall}
                      </span>
                    </div>
                    <p className="mt-2 text-[10.5px] leading-relaxed text-faint">
                      {t.settings.tools.browserInstallHint}
                    </p>
                    <div className="mt-1 truncate text-[10.5px] text-faint" dir="ltr">
                      {browser?.extensionPath || ''}
                    </div>
                    <div className="mt-3 border-t border-line pt-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[12px] font-semibold">
                          {t.settings.tools.browserFirefox}
                        </span>
                        {browser && !browser.firefoxExtensionAvailable ? (
                          <span className="text-[10.5px] text-warn">
                            {t.settings.tools.browserFirefoxUnavailable}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[10.5px] leading-relaxed text-faint">
                        {t.settings.tools.browserFirefoxHint}
                      </p>
                      <div className="mt-1 truncate text-[10.5px] text-faint" dir="ltr">
                        {browser?.firefoxExtensionPath || ''}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void window.pulse.openFirefoxExtensionFolder()}
                          disabled={!browser?.firefoxExtensionAvailable}
                          className="btn btn-ghost h-7 px-2 text-[11.5px]"
                        >
                          <FolderOpen size={11} />
                          {t.settings.tools.browserFirefoxFolder}
                        </button>
                        <button
                          type="button"
                          onClick={() => void copyFirefoxExtensionPath()}
                          disabled={!browser?.firefoxExtensionAvailable}
                          className="btn btn-ghost h-7 px-2 text-[11.5px]"
                        >
                          <Copy size={11} />
                          {t.settings.tools.browserFirefoxCopy}
                        </button>
                      </div>
                    </div>
                    {browser?.error ? (
                      <p className="mt-1 text-[11px] text-bad">{browser.error}</p>
                    ) : null}
                  </div>
                  <Toggle
                    checked={merged.browserIntegration}
                    onChange={(value) => set('browserIntegration', value)}
                    label={t.settings.tools.browserEnabled}
                  />
                </div>
                <p className="mt-2 text-[10.5px] leading-relaxed text-faint">
                  {t.settings.tools.browserEnabledHint}
                </p>
                <p className="mt-1 text-[10.5px] leading-relaxed text-faint">
                  {t.settings.tools.browserYoutubeCookiesHint}
                </p>
                {merged.browserIntegration ? (
                  <div className="mt-3 border-t border-line pt-2.5">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={merged.browserAutoStart === true}
                        onChange={(e) => set('browserAutoStart', e.target.checked)}
                        className="h-3.5 w-3.5 shrink-0 accent-[var(--c-brand)]"
                      />
                      <span className="text-[12px] font-semibold">
                        {t.settings.tools.browserAutoStart}
                      </span>
                    </label>
                    <p className="mt-1 text-[10.5px] leading-relaxed text-faint">
                      {t.settings.tools.browserAutoStartHint}
                    </p>
                    {merged.browserAutoStart ? (
                      <div className="mt-2 grid gap-2 sm:grid-cols-[140px_1fr]">
                        <label className="block">
                          <span className="mb-1 block text-[10.5px] text-faint">
                            {t.settings.tools.browserAutoStartMaxMb}
                          </span>
                          <input
                            type="number"
                            min={0}
                            step={10}
                            value={merged.browserAutoStartMaxMb ?? 100}
                            onChange={(e) => {
                              const n = Number(e.target.value)
                              set(
                                'browserAutoStartMaxMb',
                                Number.isFinite(n) && n >= 0 ? Math.min(100_000, Math.round(n)) : 0
                              )
                            }}
                            aria-label={t.settings.tools.browserAutoStartMaxMb}
                            className="field h-8 w-full px-2 text-[11.5px] tabular"
                            dir="ltr"
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[10.5px] text-faint">
                            {t.settings.tools.browserAutoStartExts}
                          </span>
                          <input
                            type="text"
                            value={autoExtDraft}
                            onChange={(e) => {
                              const raw = e.target.value
                              setAutoExtDraft(raw)
                              const list = [...new Set(
                                raw
                                  .split(/[\s,;]+/)
                                  .map((x) => x.trim().toLowerCase().replace(/^\.+/, ''))
                                  .filter((x) => /^[a-z0-9]{1,12}$/.test(x))
                              )].slice(0, 40)
                              set('browserAutoStartExts', list)
                            }}
                            placeholder={t.settings.tools.browserAutoStartExtsPlaceholder}
                            aria-label={t.settings.tools.browserAutoStartExts}
                            className="field h-8 w-full px-2 font-mono text-[11px]"
                            dir="ltr"
                            spellCheck={false}
                          />
                        </label>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck size={13} className="text-faint" />
                  <span className="text-[12.5px] font-semibold">{t.settings.tools.youtubeAuth}</span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-faint">{t.settings.tools.youtubeAuthHint}</p>
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-faint">{t.settings.tools.cookiesBrowser}</span>
                    <select
                      value={merged.cookiesBrowser}
                      onChange={(e) => set('cookiesBrowser', e.target.value as Settings['cookiesBrowser'])}
                      className="field h-8 w-full px-2 text-[12px]"
                      dir="ltr"
                    >
                      <option value="">{t.settings.tools.noCookies}</option>
                      <option value="chrome">Chrome</option>
                      <option value="edge">Edge</option>
                      <option value="firefox">Firefox</option>
                      <option value="brave">Brave</option>
                      <option value="opera">Opera</option>
                      <option value="vivaldi">Vivaldi</option>
                      <option value="chromium">Chromium</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-faint">{t.settings.tools.cookiesFile}</span>
                    <div className="flex gap-1.5">
                      <input
                        value={merged.cookiesFile}
                        onChange={(e) => set('cookiesFile', e.target.value)}
                        placeholder="cookies.txt"
                        className="field h-8 min-w-0 flex-1 px-2 text-[12px]"
                        dir="ltr"
                      />
                      <button
                        type="button"
                        onClick={() => void chooseCookies()}
                        className="btn btn-ghost h-8 px-2 text-[11.5px]"
                        title={t.settings.tools.chooseCookies}
                      >
                        <FolderOpen size={12} />
                      </button>
                    </div>
                  </label>
                </div>
                <p className="mt-1.5 text-[10.5px] leading-relaxed text-faint">
                  {t.settings.tools.cookiesFileHint} {t.settings.tools.cookiesBrowserHint}
                </p>
              </div>
              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="flex items-center gap-2">
                  <KeyRound size={13} className="text-faint" />
                  <span className="text-[12.5px] font-semibold">{t.settings.tools.githubToken}</span>
                  <button
                    type="button"
                    onClick={() =>
                      void window.pulse.openExternal(
                        'https://github.com/settings/tokens/new?scopes=public_repo&description=Pulse'
                      )
                    }
                    className="ms-auto flex items-center gap-1 text-[11px] text-brand transition hover:underline"
                  >
                    <ExternalLink size={10} />
                    github.com
                  </button>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-faint">
                  {t.settings.tools.githubTokenHint}
                </p>
                <input
                  type="password"
                  value={merged.githubToken}
                  onChange={(e) => set('githubToken', e.target.value)}
                  placeholder={t.settings.tools.githubTokenPlaceholder}
                  aria-label={t.settings.tools.githubToken}
                  className="field mt-2 h-8 w-full px-2 text-[12px]"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="text-[12.5px] font-semibold">{t.settings.tools.exportSettings}</div>
                <p className="mt-1 text-[10.5px] leading-relaxed text-faint">{t.settings.tools.settingsImportHint}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="btn btn-ghost h-8 px-3 text-[11px]" onClick={async () => {
                    try { if (await window.pulse.exportSettings()) pushToast('success', t.settings.tools.settingsExported) }
                    catch { pushToast('error', t.settings.tools.settingsImportHint) }
                  }}><Download size={12} />{t.settings.tools.exportSettings}</button>
                  <button type="button" className="btn btn-ghost h-8 px-3 text-[11px]" onClick={async () => {
                    try {
                      const imported = await window.pulse.importSettings()
                      if (imported) {
                        setDraft((prev) => ({ ...prev, ...imported }))
                        if (imported.torrentRssFeeds) setRssFeeds(imported.torrentRssFeeds)
                        if (imported.globalSpeedLimit !== undefined) {
                          setCustomLimit(imported.globalSpeedLimit ? String(+(imported.globalSpeedLimit / (1024 * 1024)).toFixed(2)) : '')
                        }
                        if (imported.monthlyDownloadLimit !== undefined) {
                          setMonthlyQuota(imported.monthlyDownloadLimit ? String(+(imported.monthlyDownloadLimit / (1024 * 1024 * 1024)).toFixed(2)) : '')
                        }
                        if (imported.browserAutoStartExts) {
                          setAutoExtDraft(imported.browserAutoStartExts.join(', '))
                        }
                        pushToast('info', t.settings.tools.settingsImported)
                      }
                    } catch { pushToast('error', t.settings.tools.settingsImportHint) }
                  }}><FolderOpen size={12} />{t.settings.tools.importSettings}</button>
                </div>
              </div>
              <div className="flex items-center justify-between rounded-xl border border-line bg-elev/25 px-3 py-2.5">
                <div className="flex items-center gap-2 text-[12.5px] text-muted">
                  <Cpu size={13} className="text-faint" />
                  {t.settings.tools.path}
                </div>
                <button
                  type="button"
                  onClick={() => refreshTools()}
                  className="btn btn-ghost h-7 px-2 text-[11.5px]"
                >
                  <RefreshCw size={11} />
                  {t.settings.tools.rescan}
                </button>
              </div>
              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="flex items-center gap-2">
                  <Activity size={13} className="text-faint" />
                  <span className="text-[12.5px] font-semibold">{t.settings.tools.diagnostics}</span>
                  <button type="button" className="btn btn-ghost ms-auto h-7 px-2 text-[11px]" onClick={() => void loadDiagnostics()} disabled={diagnosticsLoading}>
                    {diagnosticsLoading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                    {t.settings.tools.rescan}
                  </button>
                </div>
                {diagnosticText ? <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-black/10 p-2 text-start text-[9px] leading-relaxed text-faint" dir="ltr">{diagnosticText}</pre> : null}
                <button type="button" className="btn btn-soft mt-2 h-8 px-2.5 text-[11px]" onClick={() => void copyDiagnostics()} disabled={diagnosticsLoading}>
                  <Copy size={11} />{t.settings.tools.copyDiagnostics}
                </button>
              </div>
            </div>
          ) : null}

          {tab === 'mcp' ? (
            <div className="space-y-4">
              <div>
                <h3 className="text-[15px] font-semibold">{t.settings.mcp.title}</h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                  {t.settings.mcp.description}
                </p>
              </div>

              <div className="rounded-xl border border-line bg-elev/25">
                <ToggleRow
                  title={t.settings.mcp.enable}
                  hint={t.settings.mcp.enableHint}
                  checked={merged.mcpEnabled}
                  onChange={(value) => set('mcpEnabled', value)}
                />
              </div>

              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <label className="block">
                  <span className="mb-1 block text-[11.5px] font-semibold text-muted">
                    {t.settings.mcp.port}
                  </span>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={Number.isNaN(merged.mcpPort) ? '' : merged.mcpPort}
                    onChange={(event) => {
                      const raw = event.target.value
                      if (raw === '') {
                        set('mcpPort', Number.NaN)
                        return
                      }
                      const value = Number(raw)
                      set('mcpPort', Number.isFinite(value) ? value : Number.NaN)
                    }}
                    aria-label={t.settings.mcp.port}
                    className="field h-9 w-[160px] px-3 font-mono text-[13px] tabular"
                    dir="ltr"
                  />
                  <p className="mt-1.5 text-[10.5px] leading-relaxed text-faint">
                    {t.settings.mcp.portHint}
                  </p>
                </label>
              </div>

              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12.5px] font-semibold">{t.settings.mcp.status}</span>
                  {mcpStatusLoading ? (
                    <Loader2 size={12} className="animate-spin text-faint" />
                  ) : (
                    <span
                      className={cn(
                        'text-[11.5px] font-semibold',
                        mcpStatusFailed || mcpStatus?.error
                          ? 'text-bad'
                          : mcpStatus?.running
                            ? 'text-ok'
                            : 'text-faint'
                      )}
                    >
                      {mcpStatusFailed
                        ? t.settings.mcp.statusFailed
                        : mcpStatus?.error
                          ? mcpStatus.error
                          : mcpStatus?.running
                            ? t.settings.mcp.running
                            : t.settings.mcp.stopped}
                    </span>
                  )}
                </div>
                <div className="mt-2 flex items-center gap-2 rounded-lg border border-line/70 bg-panel/40 px-2.5 py-2">
                  <span className="shrink-0 text-[10.5px] text-faint">
                    {t.settings.mcp.endpoint}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted"
                    dir="ltr"
                  >
                    {mcpEndpointUrl}
                  </span>
                </div>
                {merged.mcpAllowDeleteFiles ? (
                  <p className="mt-2 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-warn">
                    <AlertTriangle size={12} className="mt-[1px] shrink-0" />
                    {t.settings.mcp.deleteEnabledHint}
                  </p>
                ) : null}
              </div>

              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="text-[12.5px] font-semibold">{t.settings.mcp.token}</div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <input
                    type={mcpTokenVisible ? 'text' : 'password'}
                    value={merged.mcpToken}
                    readOnly
                    aria-label={t.settings.mcp.token}
                    className="field h-9 min-w-0 flex-1 basis-[260px] px-3 font-mono text-[11.5px]"
                    dir="ltr"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    onClick={() => setMcpTokenVisible((visible) => !visible)}
                    aria-pressed={mcpTokenVisible}
                    className="btn btn-ghost h-9 px-3 text-[11.5px]"
                  >
                    {mcpTokenVisible ? <EyeOff size={12} /> : <Eye size={12} />}
                    {mcpTokenVisible ? t.settings.mcp.hideToken : t.settings.mcp.showToken}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyMcpToken()}
                    disabled={!merged.mcpToken || mcpBusy !== null}
                    className="btn btn-ghost h-9 px-3 text-[11.5px] disabled:opacity-40"
                  >
                    {mcpBusy === 'copyToken' ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Copy size={12} />
                    )}
                    {t.settings.mcp.copyToken}
                  </button>
                  <button
                    type="button"
                    onClick={() => void rotateMcpToken()}
                    disabled={mcpBusy !== null}
                    className="btn btn-soft h-9 px-3 text-[11.5px] disabled:opacity-40"
                  >
                    {mcpBusy === 'rotateToken' ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <RefreshCw size={12} />
                    )}
                    {t.settings.mcp.rotateToken}
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-line bg-elev/25 p-3">
                <div className="text-[12.5px] font-semibold">{t.settings.mcp.clientConfigs}</div>
                <p className="mt-1 text-[10.5px] leading-relaxed text-faint">
                  {t.settings.mcp.clientConfigsHint}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-1.5" dir="ltr">
                  <button
                    type="button"
                    onClick={() => void copyMcpConfig('http')}
                    disabled={mcpBusy !== null}
                    className="btn btn-ghost h-8 px-2.5 font-mono text-[11px] disabled:opacity-40"
                  >
                    {mcpBusy === 'httpConfig' ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <Copy size={11} />
                    )}
                    <span dir="auto">{t.settings.mcp.copyHttpConfig}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyMcpConfig('stdio')}
                    disabled={mcpBusy !== null}
                    className="btn btn-ghost h-8 px-2.5 font-mono text-[11px] disabled:opacity-40"
                  >
                    {mcpBusy === 'stdioConfig' ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <Copy size={11} />
                    )}
                    <span dir="auto">{t.settings.mcp.copyStdioConfig}</span>
                  </button>
                </div>
              </div>

              <div
                className={cn(
                  'rounded-xl border p-3',
                  merged.mcpAllowDeleteFiles
                    ? 'border-warn/50 bg-warn/10'
                    : 'border-warn/30 bg-warn/8'
                )}
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-semibold">{t.settings.mcp.deleteTitle}</div>
                    <p className="mt-1 text-[10.5px] leading-relaxed text-muted">
                      {t.settings.mcp.deleteEnabledHint}
                    </p>
                  </div>
                </div>
                <div className="mt-2.5 flex items-center gap-3 rounded-lg border border-line/70 bg-panel/40 px-2.5 py-2">
                  <span className="min-w-0 flex-1 text-[11.5px] font-medium">
                    {t.settings.mcp.deleteEnabled}
                  </span>
                  <Toggle
                    checked={merged.mcpAllowDeleteFiles}
                    onChange={(value) => set('mcpAllowDeleteFiles', value)}
                    label={t.settings.mcp.deleteEnabled}
                  />
                </div>
              </div>
            </div>
          ) : null}

          {tab === 'accounts' ? (
            <div className="space-y-4">
              <div>
                <h3 className="text-[15px] font-semibold">{t.settings.accounts.title}</h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                  {t.settings.accounts.description}
                </p>
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[10px] leading-relaxed text-faint">
                  <ShieldCheck size={13} className="mt-[1px] shrink-0 text-ok" />
                  {t.settings.accounts.encryptedNote}
                </div>
                <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[10px] leading-relaxed text-faint">
                  <Info size={13} className="mt-[1px] shrink-0 text-faint" />
                  {t.settings.accounts.exportNote}
                </div>
                <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[10px] leading-relaxed text-faint">
                  <Globe2 size={13} className="mt-[1px] shrink-0 text-brand" />
                  {t.settings.accounts.captureNote}
                </div>
              </div>

              {accountsLoading ? (
                <div className="flex items-center gap-2 rounded-xl border border-line bg-elev/25 px-3 py-2.5 text-[11px] text-muted">
                  <Loader2 size={14} className="animate-spin text-brand" />
                  {t.settings.accounts.loading}
                </div>
              ) : null}

              {accountsLoadError ? (
                <div className="flex items-center gap-2 rounded-xl border border-bad/25 bg-bad/8 px-3 py-2.5 text-[11px] text-bad">
                  <AlertTriangle size={14} />
                  {t.settings.accounts.loadFailed}
                </div>
              ) : null}

              {!accountsLoading &&
              !accountsLoadError &&
              !accountProfiles.some((profile) => !profile.isCustom) &&
              !customSites.length ? (
                <p className="text-[11px] text-faint">{t.settings.accounts.loadFailed}</p>
              ) : null}

              {accountProfiles
                .filter((profile) => !profile.isCustom)
                .map((profile) => renderAccountCard(profile))}

              <div className="space-y-3 rounded-xl border border-line/70 bg-elev/15 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="text-[13px] font-semibold">
                      {t.settings.accounts.customSitesTitle}
                    </h4>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted">
                      {t.settings.accounts.customSitesDescription}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-soft h-8 px-3 text-[10.5px]"
                    onClick={openNewSiteForm}
                    disabled={siteSaving || !!siteRemovingId}
                  >
                    <Plus size={13} />
                    {t.settings.accounts.addSite}
                  </button>
                </div>

                {siteMessage ? (
                  <div
                    className={cn(
                      'rounded-lg border px-2.5 py-2 text-[10.5px] leading-relaxed',
                      siteMessage.level === 'ok'
                        ? 'border-ok/25 bg-ok/8 text-ok'
                        : 'border-bad/25 bg-bad/8 text-bad'
                    )}
                  >
                    {siteMessage.text}
                  </div>
                ) : null}

                {siteForm ? (
                  <div className="space-y-3 rounded-xl border border-line bg-elev/25 p-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-faint">
                          {t.settings.accounts.siteName}
                        </span>
                        <input
                          value={siteForm.name}
                          onChange={(e) => updateSiteForm({ name: e.target.value })}
                          placeholder={t.settings.accounts.siteNamePlaceholder}
                          className="field h-9 w-full px-3 text-[12px]"
                          disabled={siteSaving}
                          spellCheck={false}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-faint">
                          {t.settings.accounts.loginUrl}
                        </span>
                        <input
                          value={siteForm.loginUrl}
                          onChange={(e) => updateSiteForm({ loginUrl: e.target.value })}
                          placeholder="https://example.com/login"
                          className="field h-9 w-full px-3 text-[12px]"
                          dir="ltr"
                          disabled={siteSaving}
                          spellCheck={false}
                        />
                      </label>
                      <label className="block sm:col-span-2">
                        <span className="mb-1 block text-[11px] text-faint">
                          {t.settings.accounts.pageUrl}
                        </span>
                        <input
                          value={siteForm.pageUrl}
                          onChange={(e) => updateSiteForm({ pageUrl: e.target.value })}
                          placeholder="https://example.com/course/*"
                          className="field h-9 w-full px-3 text-[12px]"
                          dir="ltr"
                          disabled={siteSaving}
                          spellCheck={false}
                        />
                        <span className="mt-1 block text-[10px] leading-relaxed text-faint">
                          {t.settings.accounts.pageUrlHint}
                        </span>
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-faint">
                          {t.settings.accounts.usernameField}
                        </span>
                        <input
                          value={siteForm.usernameField}
                          onChange={(e) => updateSiteForm({ usernameField: e.target.value })}
                          placeholder="username"
                          className="field h-9 w-full px-3 text-[12px]"
                          dir="ltr"
                          disabled={siteSaving}
                          spellCheck={false}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-faint">
                          {t.settings.accounts.passwordField}
                        </span>
                        <input
                          value={siteForm.passwordField}
                          onChange={(e) => updateSiteForm({ passwordField: e.target.value })}
                          placeholder="password"
                          className="field h-9 w-full px-3 text-[12px]"
                          dir="ltr"
                          disabled={siteSaving}
                          spellCheck={false}
                        />
                      </label>
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-faint">
                          {t.settings.accounts.extraFields}
                        </span>
                        <button
                          type="button"
                          className="btn btn-ghost h-7 px-2 text-[10px]"
                          onClick={addExtraSiteField}
                          disabled={siteSaving}
                        >
                          <Plus size={12} />
                          {t.settings.accounts.addExtraField}
                        </button>
                      </div>
                      {siteForm.extraFields.length ? (
                        <div className="mt-2 space-y-2">
                          {siteForm.extraFields.map((extra, index) => (
                            <div key={index} className="flex flex-wrap items-center gap-2">
                              <input
                                value={extra.key}
                                onChange={(e) =>
                                  updateExtraSiteField(index, { key: e.target.value })
                                }
                                placeholder={t.settings.accounts.fieldName}
                                className="field h-8 min-w-0 flex-1 px-2.5 text-[11.5px]"
                                dir="ltr"
                                disabled={siteSaving}
                                spellCheck={false}
                              />
                              <label className="flex items-center gap-1.5 text-[10.5px] text-muted">
                                <input
                                  type="checkbox"
                                  checked={extra.optional}
                                  onChange={(e) =>
                                    updateExtraSiteField(index, { optional: e.target.checked })
                                  }
                                  disabled={siteSaving}
                                />
                                {t.settings.accounts.optionalField}
                              </label>
                              <button
                                type="button"
                                className="btn btn-ghost h-8 px-2 text-[10.5px] text-bad"
                                onClick={() => removeExtraSiteField(index)}
                                disabled={siteSaving}
                              >
                                <Trash2 size={12} />
                                {t.settings.accounts.removeField}
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="btn btn-primary h-8 px-3 text-[10.5px]"
                        onClick={() => void saveCustomSite()}
                        disabled={siteSaving}
                      >
                        {siteSaving ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Check size={13} />
                        )}
                        {siteSaving
                          ? t.settings.accounts.saving
                          : t.settings.accounts.saveSite}
                      </button>
                      <button
                        type="button"
                        className="btn btn-soft h-8 px-3 text-[10.5px]"
                        onClick={() => {
                          setSiteForm(null)
                          setSiteMessage(null)
                        }}
                        disabled={siteSaving}
                      >
                        {t.settings.accounts.cancel}
                      </button>
                    </div>
                  </div>
                ) : null}

                {customSites.map((site) => {
                  const profile = accountProfiles.find((item) => item.id === `custom:${site.id}`)
                  const removing = siteRemovingId === site.id
                  return (
                    <div
                      key={site.id}
                      className="space-y-2 rounded-xl border border-line/70 bg-elev/20 p-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-[12.5px] font-semibold">
                            <Globe2 size={13} className="text-brand" />
                            {site.name}
                          </div>
                          <div className="mt-0.5 break-all text-[10px] text-faint" dir="ltr">
                            {site.origins[0]}
                            {site.pagePattern || ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            className="btn btn-ghost h-8 px-2.5 text-[10.5px]"
                            onClick={() => openEditSiteForm(site)}
                            disabled={siteSaving || !!siteRemovingId}
                          >
                            <Pencil size={12} />
                            {t.settings.accounts.editSite}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost h-8 px-2.5 text-[10.5px] text-bad"
                            onClick={() => void removeCustomSite(site)}
                            disabled={siteSaving || !!siteRemovingId}
                          >
                            {removing ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <Trash2 size={12} />
                            )}
                            {t.settings.accounts.removeSite}
                          </button>
                        </div>
                      </div>
                      {profile ? renderAccountCard(profile) : null}
                    </div>
                  )
                })}

                {!customSites.length && !siteForm ? (
                  <p className="text-[11px] text-faint">{t.settings.accounts.noCustomSites}</p>
                ) : null}
              </div>
            </div>
          ) : null}

          {tab === 'about' ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-line bg-elev/25 p-4">
                <div className="flex flex-wrap items-center gap-4">
                  <Logo size={56} glow={false} />
                  <div className="min-w-0 flex-1">
                    <h3 className="text-[20px] font-semibold leading-tight tracking-tight">Pulse Download Manager</h3>
                    <p className="mt-1 max-w-md text-[12.5px] leading-relaxed text-muted">{t.settings.about.built}</p>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <span className="chip"><Activity size={10} /> HTTP ×{merged.connections}</span>
                      <span className="chip"><Globe2 size={10} /> yt-dlp</span>
                      <span className="chip"><Activity size={10} /> BitTorrent</span>
                      <span className="chip"><Moon size={10} /> RTL</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => window.pulse.openExternal('https://daramet.com/AziziWarmCorner')}
                    className="btn btn-soft h-9 shrink-0 gap-2 px-3.5 text-[12.5px]"
                  >
                    <Heart size={14} className="text-brand" />
                    {t.settings.about.support}
                  </button>
                </div>
                <p className="mt-3.5 border-t border-line/60 pt-3 text-[11.5px] leading-relaxed text-faint">{t.settings.about.features}</p>
              </div>

              <div className="grid items-start gap-4 md:grid-cols-2">
                <div className="w-full divide-y divide-line/60 overflow-hidden rounded-xl border border-line bg-elev/25 text-start">
                  <Row label={t.settings.about.version} value={system?.appVersion ?? '1.0.0'} />
                  <Row label={t.settings.about.platform} value={`${system?.platform} ${system?.version}`} />
                  <Row label={t.settings.about.electron} value={`Electron ${system?.runtime?.electron ?? ''}`} />
                  <LinkRow
                    label={t.settings.about.repository}
                    value="TheGreatAzizi/Pulse-Download-Manager"
                    onClick={() =>
                      window.pulse.openExternal('https://github.com/TheGreatAzizi/Pulse-Download-Manager')
                    }
                  />
                  <LinkRow
                    label={t.settings.about.license}
                    value="GPL-3.0-or-later"
                    onClick={() =>
                      window.pulse.openExternal(
                        'https://github.com/TheGreatAzizi/Pulse-Download-Manager/blob/main/LICENSE'
                      )
                    }
                  />
                  <div className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-[11.5px] text-faint">{t.settings.about.updates}</div>
                      <div
                        className={cn(
                          'mt-0.5 text-[11.5px] font-medium',
                          updateInfo?.hasUpdate ? 'text-brand' : 'text-muted'
                        )}
                      >
                        {updatePhase === 'checking'
                          ? t.settings.about.checking
                          : updateInfo?.hasUpdate
                            ? t.update.available.replace('{version}', updateInfo.latest)
                            : updateInfo
                              ? t.settings.about.upToDate
                              : system
                                ? `v${system.appVersion}`
                                : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (updateInfo?.hasUpdate) setUpdateOpen(true)
                        else void checkUpdates()
                      }}
                      disabled={updatePhase === 'checking'}
                      className="btn btn-ghost h-7 shrink-0 px-2 text-[11px]"
                    >
                      <RefreshCw size={11} className={cn(updatePhase === 'checking' && 'animate-spin')} />
                      {updateInfo?.hasUpdate ? t.toast.viewUpdate : t.settings.about.checkUpdates}
                    </button>
                  </div>
                </div>
                <DonationCard />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line/70 bg-panel/60 px-5 py-3">
        <button type="button" className="btn btn-ghost h-9 px-3.5 text-[13px]" onClick={() => setSettingsOpen(false)}>
          {t.settings.close}
        </button>
        {tab !== 'about' && tab !== 'accounts' ? (
          <button type="button" className="btn btn-primary h-9 px-4 text-[13px]" onClick={save}>
            <Check size={14} />
            {t.settings.save}
          </button>
        ) : null}
      </div>
    </Modal>
  )
}

function Group({
  title,
  hint,
  children
}: {
  title: string
  hint?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold">{title}</span>
        {hint ? <span className="text-[11px] text-faint">{hint}</span> : null}
      </div>
      {children}
    </div>
  )
}

function Stepper({
  value,
  min,
  max,
  onChange
}: {
  value: number
  min: number
  max: number
  onChange: (v: number) => void
}): React.JSX.Element {
  const { t } = useApp()
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => onChange(Math.max(min, value - 1))}
        aria-label={t.common.decrease}
        className="icon-btn h-8! w-8! border border-line text-[16px]"
      >
        −
      </button>
      <div className="field flex h-8 flex-1 items-center justify-center text-[14px] font-semibold tabular">
        {value}
      </div>
      <button
        type="button"
        onClick={() => onChange(Math.min(max, value + 1))}
        aria-label={t.common.increase}
        className="icon-btn h-8! w-8! border border-line text-[16px]"
      >
        +
      </button>
    </div>
  )
}

function ToggleRow({
  title,
  hint,
  checked,
  onChange,
  disabled
}: {
  title: string
  hint?: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium">{title}</div>
        {hint ? <div className="mt-0.5 text-[11px] text-faint">{hint}</div> : null}
      </div>
      <Toggle checked={checked} onChange={onChange} label={title} disabled={disabled} />
    </div>
  )
}

function ThemeCard({
  active,
  label,
  icon,
  preview,
  onClick
}: {
  active: boolean
  label: string
  icon: React.ReactNode
  preview: { bg: string; bar: string; accent: string; altBg?: string; altBar?: string }
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'group flex items-center gap-3 rounded-xl border p-2.5 text-start transition',
        active ? 'border-brand/50 bg-brand/8' : 'border-line bg-elev/25 hover:border-line2'
      )}
    >
      <div className="flex h-11 w-16 shrink-0 overflow-hidden rounded-lg border border-line2">
        <ThemePreviewPane bg={preview.bg} bar={preview.bar} accent={preview.accent} />
        {preview.altBg ? (
          <ThemePreviewPane
            bg={preview.altBg}
            bar={preview.altBar ?? preview.bar}
            accent={preview.accent}
          />
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <div className={cn('flex items-center gap-1.5 text-[13px] font-semibold', active && 'text-brand')}>
          {icon}
          {label}
        </div>
        {active ? <div className="mt-0.5 text-[11px] text-brand/80">active</div> : null}
      </div>
    </button>
  )
}

function ThemePreviewPane({
  bg,
  bar,
  accent
}: {
  bg: string
  bar: string
  accent: string
}): React.JSX.Element {
  return (
    <div className="relative h-full min-w-0 flex-1" style={{ background: bg }}>
      <div className="absolute inset-x-1 top-1.5 h-1 rounded-full" style={{ background: bar }} />
      <div className="absolute inset-x-1 top-3.5 h-1 rounded-full" style={{ background: bar }} />
      <div className="absolute inset-x-1 top-5.5 h-1 rounded-full" style={{ background: accent }} />
    </div>
  )
}

function ToolCard({
  title,
  desc,
  ready,
  version,
  path,
  action,
  extra,
  t
}: {
  title: string
  desc: string
  ready: boolean
  version?: string
  path?: string
  action?: React.ReactNode
  extra?: React.ReactNode
  t: ReturnType<typeof useApp>['t']
}): React.JSX.Element {
  return (
    <div className="rounded-xl border border-line bg-elev/25 p-3">
      <div className="flex items-start gap-2.5">
        <span
          className={cn(
            'mt-1 h-2 w-2 shrink-0 rounded-full',
            ready ? 'bg-ok' : 'bg-faint'
          )}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[13.5px] font-semibold">{title}</span>
            {version ? <span className="chip py-0! text-[10.5px]!">v{version}</span> : null}
            <span className={cn('text-[11px] font-semibold', ready ? 'text-ok' : 'text-faint')}>
              {ready ? t.settings.tools.available : t.settings.tools.missing}
            </span>
          </div>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">{desc}</p>
          {path ? (
            <div className="mt-1 truncate text-[10.5px] text-faint" dir="ltr">
              {path}
            </div>
          ) : null}
          {extra ? <div className="mt-2">{extra}</div> : null}
        </div>
        <div className="shrink-0">{action}</div>
      </div>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <span className="shrink-0 text-[11.5px] text-faint">{label}</span>
      <span className="min-w-0 truncate text-[11.5px] font-medium text-muted tabular" dir="ltr">
        {value}
      </span>
    </div>
  )
}

function LinkRow({
  label,
  value,
  onClick
}: {
  label: string
  value: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      title={value}
      className="flex w-full items-start justify-between gap-3 px-4 py-2.5 text-start transition hover:bg-elev/50"
    >
      <span className="shrink-0 text-[11.5px] leading-snug text-faint">{label}</span>
      <span className="flex min-w-0 items-start justify-end gap-1 text-[11.5px] font-medium leading-snug text-brand" dir="ltr">
        <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
        <ExternalLink size={10} className="mt-1 shrink-0" />
      </span>
    </button>
  )
}
