/* Shared helpers for the Pulse browser extension. */
;(function () {
  const PORTS = [19527, 19528, 19529, 19530]
  const PROTOCOL = 1
  const THEMES = ['system', 'light', 'dark']
  const DEFAULT_SETTINGS = Object.freeze({
    takeover: true,
    notifications: true,
    badgeFeedback: true,
    captureStreams: true,
    sendCookies: true,
    contextMenu: true,
    minFileSizeMb: 0,
    ignoredExtensions: [],
    excluded: [],
    theme: 'system'
  })

  function t(key, subs) {
    try {
      const value = chrome.i18n.getMessage(key, subs)
      return value || key
    } catch {
      return key
    }
  }

  function applyI18n(root) {
    const scope = root || document
    for (const el of scope.querySelectorAll('[data-i18n]')) {
      el.textContent = t(el.getAttribute('data-i18n'))
    }
    for (const el of scope.querySelectorAll('[data-i18n-placeholder]')) {
      el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')))
    }
    for (const el of scope.querySelectorAll('[data-i18n-title]')) {
      el.setAttribute('title', t(el.getAttribute('data-i18n-title')))
    }
    for (const el of scope.querySelectorAll('[data-i18n-aria]')) {
      el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria')))
    }
  }

  function isRtl() {
    const lang = (chrome.i18n.getUILanguage() || '').toLowerCase()
    return lang.startsWith('fa') || lang.startsWith('ar') || lang.startsWith('he')
  }

  function applyDirection() {
    document.documentElement.dir = isRtl() ? 'rtl' : 'ltr'
    document.documentElement.lang = chrome.i18n.getUILanguage() || 'en'
  }

  function applyTheme(theme) {
    const normalized = THEMES.includes(theme) ? theme : 'system'
    if (typeof document === 'undefined' || !document.documentElement) return normalized
    if (normalized === 'system') {
      document.documentElement.removeAttribute('data-theme')
    } else {
      document.documentElement.setAttribute('data-theme', normalized)
    }
    return normalized
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0
    if (n <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let value = n
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024
      unit++
    }
    const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2
    return value.toFixed(digits) + ' ' + units[unit]
  }

  function formatSpeed(bytes) {
    return formatBytes(bytes) + '/s'
  }

  function parseUrls(text) {
    const found = String(text || '').match(/https?:\/\/[^\s<>"']+/gi) || []
    const seen = new Set()
    const urls = []
    for (const raw of found) {
      const url = raw.replace(/[),.;!?]+$/g, '')
      if (!url || seen.has(url)) continue
      seen.add(url)
      urls.push(url)
    }
    return urls
  }

  /**
   * Chrome can replay download events after a restart. Only take over a
   * download that is still running and that started moments ago, so completed
   * history entries and old interrupted items stay untouched.
   */
  function shouldTakeOver(item, extensionId, maxAgeMs) {
    if (!item || item.state !== 'in_progress') return false
    if (extensionId && item.byExtensionId === extensionId) return false
    const startedAt = Date.parse(String(item.startTime || ''))
    if (!Number.isFinite(startedAt)) return false
    return Date.now() - startedAt <= (maxAgeMs || 15000)
  }

  function normalizeDomain(value) {
    const cleaned = String(value || '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/[/?#].*$/, '')
      .replace(/:\d+$/, '')
      .replace(/^www\./, '')
      .replace(/^\.+|\.+$/g, '')
    if (!cleaned || !/^[a-z0-9.-]+$/.test(cleaned)) return ''
    if (cleaned.includes('..') || !cleaned.includes('.')) return cleaned === 'localhost' ? cleaned : ''
    return cleaned
  }

  function normalizeDomainList(input) {
    const list = Array.isArray(input)
      ? input
      : String(input || '').split(/[\r\n,]+/)
    const seen = new Set()
    const out = []
    for (const item of list) {
      const domain = normalizeDomain(item)
      if (!domain || seen.has(domain)) continue
      seen.add(domain)
      out.push(domain)
      if (out.length >= 500) break
    }
    return out
  }

  function normalizeExtensions(input) {
    const list = Array.isArray(input)
      ? input
      : String(input || '').split(/[\s,;|]+/)
    const seen = new Set()
    const out = []
    for (const raw of list) {
      const ext = String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/^\.+/, '')
      if (!/^[a-z0-9]{1,12}$/.test(ext) || seen.has(ext)) continue
      seen.add(ext)
      out.push(ext)
      if (out.length >= 100) break
    }
    return out
  }

  function normalizeSettings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {}
    const minSize = Number(source.minFileSizeMb)
    const clampedSize =
      Number.isFinite(minSize) && minSize > 0 ? Math.min(10240, Math.round(minSize * 100) / 100) : 0
    const theme = THEMES.includes(source.theme) ? source.theme : DEFAULT_SETTINGS.theme
    return {
      takeover: source.takeover === undefined ? DEFAULT_SETTINGS.takeover : !!source.takeover,
      notifications:
        source.notifications === undefined ? DEFAULT_SETTINGS.notifications : !!source.notifications,
      badgeFeedback:
        source.badgeFeedback === undefined ? DEFAULT_SETTINGS.badgeFeedback : !!source.badgeFeedback,
      captureStreams:
        source.captureStreams === undefined
          ? DEFAULT_SETTINGS.captureStreams
          : !!source.captureStreams,
      sendCookies:
        source.sendCookies === undefined ? DEFAULT_SETTINGS.sendCookies : !!source.sendCookies,
      contextMenu:
        source.contextMenu === undefined ? DEFAULT_SETTINGS.contextMenu : !!source.contextMenu,
      minFileSizeMb: clampedSize,
      ignoredExtensions: normalizeExtensions(source.ignoredExtensions),
      excluded: normalizeDomainList(source.excluded),
      theme
    }
  }

  function extractExtension(url, fileName) {
    const candidates = [fileName, url]
    for (const candidate of candidates) {
      if (!candidate) continue
      let target = String(candidate)
      if (/^https?:\/\//i.test(target)) {
        try {
          target = new URL(target).pathname
        } catch {
          target = target.split(/[?#]/)[0]
        }
      }
      const base = target.split(/[\\/]/).pop() || ''
      const clean = base.split(/[?#]/)[0]
      const dot = clean.lastIndexOf('.')
      if (dot > 0 && dot < clean.length - 1) {
        const ext = clean.slice(dot + 1).toLowerCase()
        if (/^[a-z0-9]{1,12}$/.test(ext)) return ext
      }
    }
    return ''
  }

  function hostMatches(hostname, domain) {
    const host = String(hostname || '').toLowerCase()
    const base = normalizeDomain(domain)
    if (!host || !base) return false
    return host === base || host.endsWith('.' + base)
  }

  function isExcluded(url, domains) {
    try {
      const host = new URL(url).hostname
      return (domains || []).some((domain) => hostMatches(host, domain))
    } catch {
      return false
    }
  }

  function shouldIgnoreByRules(url, fileName, totalBytes, settings) {
    const cfg = settings || DEFAULT_SETTINGS
    if (isExcluded(url, cfg.excluded)) return 'domain'
    const ignoredExts = Array.isArray(cfg.ignoredExtensions) ? cfg.ignoredExtensions : []
    if (ignoredExts.length) {
      const ext = extractExtension(url, fileName)
      if (ext && ignoredExts.includes(ext)) return 'extension'
    }
    const minMb = Number(cfg.minFileSizeMb) || 0
    const bytes = Number(totalBytes) || 0
    if (minMb > 0 && bytes > 0 && bytes < minMb * 1024 * 1024) return 'size'
    return null
  }

  function mediaKindFast(url, contentType) {
    if (contentType) {
      const type = String(contentType).toLowerCase()
      if (type.includes('dash+xml')) return 'dash'
      if (type.includes('mpegurl')) return 'hls'
      if (type.includes('mp4')) return 'mp4'
    }
    const raw = String(url || '')
    if (!raw) return null
    if (/\.mpd(?:$|[?#])/i.test(raw)) return 'dash'
    if (/\.m3u8(?:$|[?#])/i.test(raw)) return 'hls'
    if (/\.mp4(?:$|[?#])/i.test(raw)) return 'mp4'
    return null
  }

  const MIN_MP4_CAPTURE_BYTES = 100 * 1024

  /**
   * Guard for direct MP4 captures: reject non-video responses and clips far
   * smaller than a course lesson. Unknown sizes (chunked responses) pass so
   * Pulse can still decide.
   */
  function mp4CaptureAllowed(contentType, totalBytes) {
    const type = String(contentType || '').toLowerCase()
    if (
      type &&
      !type.startsWith('video/') &&
      !type.includes('mp4') &&
      !type.includes('octet-stream')
    ) {
      return false
    }
    const bytes = Number(totalBytes) || 0
    if (bytes > 0 && bytes < MIN_MP4_CAPTURE_BYTES) return false
    return true
  }

  const LMS_SESSION_SEGMENTS = ['session', 'sessions', 'lesson', 'lessons']
  const LMS_PAGE_SUFFIXES = ['video', 'watch', 'play']
  const LMS_ID_SEGMENT = /^[A-Za-z0-9_-]{4,}$/
  const LMS_FILE_SEGMENT = /\.[A-Za-z0-9]{1,8}$/

  /**
   * Small independent copy of the Pulse course-page recognition, used to
   * decide whether a captured stream should become a native LMS task.
   */
  function isLmsPageUrl(raw) {
    let url
    try {
      url = new URL(String(raw || ''))
    } catch {
      return false
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    const host = url.hostname.toLowerCase()
    if (!host) return false
    const segments = url.pathname.split('/').filter(Boolean)
    if (!segments.length) return false
    if (LMS_FILE_SEGMENT.test(segments[segments.length - 1])) return false
    const lower = segments.map((segment) => segment.toLowerCase())
    for (let index = 0; index < lower.length - 1; index++) {
      if (!LMS_SESSION_SEGMENTS.includes(lower[index])) continue
      if (!LMS_ID_SEGMENT.test(segments[index + 1])) continue
      const after = lower.length - (index + 2)
      if (after === 0) return true
      if (after === 1 && LMS_PAGE_SUFFIXES.includes(lower[index + 2])) return true
    }
    return false
  }

  /**
   * Maps a captured entry to LMS task metadata when the tab is on a course
   * page. Only HLS and MP4 qualify; DASH and non-LMS pages keep the existing
   * yt-dlp capture behavior.
   */
  function lmsCaptureRequest(pageUrl, entry) {
    if (!entry || !entry.url) return null
    if (!isLmsPageUrl(pageUrl || '')) return null
    if (entry.kind !== 'hls' && entry.kind !== 'mp4') return null
    let host = ''
    try {
      host = new URL(pageUrl).hostname
    } catch {
      return null
    }
    if (!host) return null
    return { pageUrl: String(pageUrl), host, streamUrl: String(entry.url), manifest: entry.kind }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function storageGet(defaults) {
    return new Promise((resolve) => {
      chrome.storage.local.get(defaults, (value) => resolve(value || defaults))
    })
  }

  function storageSet(value) {
    return new Promise((resolve) => {
      chrome.storage.local.set(value, () => resolve())
    })
  }

  function notify(title, message) {
    try {
      chrome.notifications.create(
        'pulse-' + Date.now() + '-' + Math.random().toString(16).slice(2),
        {
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title,
          message
        },
        () => void chrome.runtime.lastError
      )
    } catch {
      /* notifications are best effort */
    }
  }

  let badgeTimer = null
  function flashBadge(text, color, enabled) {
    if (enabled === false) return
    try {
      chrome.action.setBadgeBackgroundColor({ color: color || '#2f5fd0' })
      chrome.action.setBadgeText({ text: text || '' })
      if (badgeTimer) clearTimeout(badgeTimer)
      if (text) {
        badgeTimer = setTimeout(() => {
          badgeTimer = null
          chrome.action.setBadgeText({ text: '' })
        }, 2200)
      }
    } catch {
      /* badge is best effort */
    }
  }

  globalThis.PulseShared = {
    PORTS,
    PROTOCOL,
    THEMES,
    DEFAULT_SETTINGS,
    t,
    applyI18n,
    isRtl,
    applyDirection,
    applyTheme,
    formatBytes,
    formatSpeed,
    parseUrls,
    shouldTakeOver,
    normalizeDomain,
    normalizeDomainList,
    normalizeExtensions,
    normalizeSettings,
    extractExtension,
    hostMatches,
    isExcluded,
    shouldIgnoreByRules,
    mediaKindFast,
    mp4CaptureAllowed,
    isLmsPageUrl,
    lmsCaptureRequest,
    escapeHtml,
    storageGet,
    storageSet,
    notify,
    flashBadge
  }
})()
