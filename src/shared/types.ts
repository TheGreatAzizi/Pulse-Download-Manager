/**
 * Shared contracts between the Electron main process, the preload bridge and the
 * React renderer. Keep this file free of Node / DOM specific imports.
 */

export type TaskKind = 'http' | 'youtube' | 'podcast' | 'torrent' | 'ftp' | 'lms'

export interface LmsTaskMeta {
  /** Built-in profile id (for example classino) or capture for extension captures. */
  profileId: string
  pageUrl: string
  host: string
  resourceId?: string
  quality?: string
  qualityLabel?: string
  /** Captured stream URL. Profile tasks resolve a fresh URL on every start. */
  streamUrl?: string
  manifest?: 'hls' | 'mp4'
  captured?: boolean
  capturedAt?: number
}

export interface LmsAuthField {
  key: string
  type: 'text' | 'password'
  autocomplete: string
  /** Key in the renderer translation table. */
  labelKey: string
  /** Optional fields may be left empty when saving or testing an account. */
  optional?: boolean
}

export interface LmsAuthProfile {
  id: string
  name: string
  origins: string[]
  fixedOrigin: boolean
  fields: LmsAuthField[]
  /** Path glob for user-defined sites. */
  pagePattern?: string
  /** True for user-defined sites rather than built-in profiles. */
  isCustom?: boolean
  /** Built-in profiles hide their site address in the UI to avoid branding. */
  hideOrigin?: boolean
}

export interface LmsCustomSiteField {
  key: string
  optional: boolean
}

export interface LmsCustomSite {
  id: string
  name: string
  origins: string[]
  pagePattern?: string
  loginUrl: string
  usernameField: string
  passwordField: string
  extraFields: LmsCustomSiteField[]
  createdAt: number
  updatedAt: number
}

export interface LmsCustomSiteInput {
  id?: string
  name: string
  pageUrl: string
  loginUrl: string
  usernameField: string
  passwordField: string
  extraFields?: Array<{ key: string; optional?: boolean }>
}

export interface LmsAccountSummary {
  id: string
  profileId: string
  origin: string
  /** Safe display identifier, never the stored password or full secret. */
  displayId: string
  updatedAt: number
}

export interface LmsAccountInput {
  profileId: string
  origin?: string
  fields: Record<string, string>
}

export interface LmsQualityOption {
  id: string
  label: string
}

export type LmsProbeResult =
  | {
      status: 'ready'
      profileId: string
      profileName: string
      host: string
      resourceId: string
      title: string
      pageUrl: string
      qualities: LmsQualityOption[]
      defaultQuality: string
      usedSavedAccount: boolean
    }
  | {
      status: 'auth-required'
      profileId: string
      profileName: string
      host: string
      reason:
        | 'missing-account'
        | 'invalid-credentials'
        | 'secure-storage-unavailable'
        | 'network'
      message: string
    }
  | {
      status: 'capture-required'
      profileId?: string
      host: string
      pageUrl: string
      message: string
    }
  | { status: 'error'; host: string; message: string }

export interface LmsAccountTestResult {
  ok: boolean
  message: string
}

export type TaskStatus =
  | 'queued'
  | 'scheduled'
  | 'connecting'
  | 'downloading'
  | 'paused'
  | 'verifying'
  | 'completed'
  | 'error'
  | 'canceled'

export type Language = 'fa' | 'en' | 'ja' | 'ru'
export type Theme = 'dark' | 'light' | 'system'
export type QueueScheduleMode = 'always' | 'window'

export interface DownloadQueue {
  id: string
  /** Empty for the built-in default queue, which the UI localizes. */
  name: string
  enabled: boolean
  schedule: QueueScheduleMode
  /** 0 = Sunday through 6 = Saturday. Used for time windows. */
  days: number[]
  /** Local time in HH:MM. */
  start: string
  /** Local time in HH:MM. A smaller value than start wraps past midnight. */
  end: string
  /** 0 uses the global simultaneous download limit. */
  maxConcurrent: number
  order: number
}

export type CookiesBrowser =
  | ''
  | 'chrome'
  | 'edge'
  | 'firefox'
  | 'brave'
  | 'opera'
  | 'vivaldi'
  | 'chromium'

export interface Settings {
  downloadDir: string
  maxConcurrent: number
  connections: number
  globalSpeedLimit: number
  language: Language
  theme: Theme
  clipboardWatch: boolean
  notifyOnComplete: boolean
  ytDlpPath: string
  /** Check the yt-dlp release feed in the background and notify about updates. */
  ytdlpAutoCheck: boolean
  ffmpegPath: string
  torrentPort: number
  seedAfterComplete: boolean
  /** Separate BitTorrent upload cap in bytes per second; zero is unlimited. */
  torrentUploadLimit: number
  /** Stop seeding after this ratio; zero keeps seeding indefinitely. */
  torrentSeedRatio: number
  torrentRssFeeds: TorrentRssFeed[]
  nyaaWatchlist: NyaaWatch[]
  /** Podcast shows checked on an interval; new episodes trigger a notification, never an automatic download. */
  podcastSubscriptions: PodcastSubscription[]
  proxy: string
  userAgent: string
  autoResume: boolean
  /** Retry downloads that failed on network errors, with growing delays. */
  autoRetry: boolean
  /** Register Pulse to start automatically after the user signs in. */
  launchAtStartup: boolean
  /** Keep the window in the tray when the OS starts Pulse at sign-in. */
  startMinimized: boolean
  /** Read YouTube (and other sites') cookies directly from a browser profile. */
  cookiesBrowser: CookiesBrowser
  /** Path to an exported cookies.txt file (takes precedence over the browser). */
  cookiesFile: string
  /** Optional GitHub personal access token used by the repository search. */
  githubToken: string
  /** Accept downloads from the Pulse browser extension over a local WebSocket. */
  browserIntegration: boolean
  /** Skip the browser confirmation popup for matching single downloads. */
  browserAutoStart: boolean
  /** Decimal/binary MB ceiling for auto-starting browser downloads (0 = disabled). */
  browserAutoStartMaxMb: number
  /** File extensions allowed to auto-start without showing the confirmation popup. */
  browserAutoStartExts: string[]
  /** Local MCP server for AI assistants. Disabled by default. */
  mcpEnabled: boolean
  /** Local port for the MCP Streamable HTTP server. */
  mcpPort: number
  /** Bearer token required by the MCP server. Never exported or shown in tool output. */
  mcpToken: string
  /** Allow MCP tools to delete downloaded files. */
  mcpAllowDeleteFiles: boolean
  /** Split HTTP connections across the selected physical network adapters. */
  multiNetwork: boolean
  /** Legacy local IPv4 addresses selected for multi-network downloads. Empty means all. */
  networkAdapters: string[]
  /** Unified multi-network lane definitions (physical adapters and proxy endpoints). */
  networkLanes: NetworkLane[]
  /** Policy when a full-tunnel or unknown VPN route is detected. Defaults to 'respect-vpn'. */
  vpnMultiNetworkPolicy: VpnMultiNetworkPolicy
  /** Socket binding strategy for multi-network direct and remote proxy lanes. */
  networkBindingMode: NetworkBindingMode
  /** Dynamically scale per-lane stream count between 4 and max (metered-safe, disk-aware). */
  autoConcurrency: boolean
  /** Opt-in thermal care for phone hotspots/tethers (3m full burst, then cool cap). */
  phoneCooling: boolean
  /** Speed cap in Mbit/s applied while a phone lane is cooling down. */
  phoneCoolMbps: number
  /** Query shortened ISP names through each lane when clicking Test lanes. */
  showIspNames: boolean
  /** Persistent per-lane download byte counters (daily, monthly, total). */
  laneUsage: Record<string, LaneUsageRecord>
  /** Named queues with optional schedules and per-queue concurrency limits. */
  queues: DownloadQueue[]
  /** Queue preselected when a new download is added. */
  defaultQueueId: string
  /** Reduce non-essential UI and notifications while the user is working. */
  focusMode: boolean
  /** Shut down the computer once the current batch of downloads finishes. */
  shutdownWhenDone: boolean
  /** Move completed files into a category subfolder under the download directory. */
  autoOrganize: boolean
  /** Optional final destination for completed files. Empty disables moving. */
  postDownloadDir: string
  /** User-defined routing rules for completed downloads, evaluated in order. */
  organizeRules: OrganizeRule[]
  /** Monthly download quota in bytes; zero disables the quota. */
  monthlyDownloadLimit: number
  /** Downloaded bytes counted for the current quota month. */
  monthlyDownloadUsed: number
  /** YYYY-MM key for monthlyDownloadUsed. */
  monthlyDownloadMonth: string
  /** The one-time support prompt has already been shown. */
  supportPromptSeen: boolean
}

export interface TorrentRssFeed {
  id: string
  url: string
  enabled: boolean
  intervalMinutes: number
  knownItems: string[]
  /** Add new entries to the download queue automatically. Defaults to true. */
  autoDownload?: boolean
}

export interface NyaaWatch {
  id: string
  query: string
  enabled: boolean
  intervalMinutes: number
  knownIds: string[]
  /** Add new results to the download queue automatically. Defaults to false. */
  autoDownload?: boolean
}

export interface PodcastSubscription {
  id: string
  feedUrl: string
  showTitle: string
  publisher?: string
  imageUrl?: string
  enabled: boolean
  intervalMinutes: number
  /** Episode ids already seen. The first check only records them. */
  knownIds: string[]
  /** Set after the first successful check. */
  primed?: boolean
}

export interface OrganizeRule {
  id: string
  /** Exact category (video, audio, image, archive, document, other) or any. */
  category: string
  /** Optional case-insensitive filename substring. */
  contains: string
  /** Destination folder name relative to postDownloadDir or the download folder. */
  folder: string
}

export interface BrowserStatus {
  enabled: boolean
  running: boolean
  port: number
  clients: number
  extensionPath: string
  firefoxExtensionPath: string
  firefoxExtensionAvailable: boolean
  error?: string
}

export interface McpStatus {
  enabled: boolean
  running: boolean
  port: number
  endpoint: string
  error?: string
}

export interface McpClientConfigs {
  /** Ready-to-paste JSON for an HTTP MCP client. Contains the token. */
  http: string
  /** Ready-to-paste JSON for a stdio MCP client. Contains the token. */
  stdio: string
}

/** Actions offered by the separate browser download prompt window. */
export type BrowserPromptAction = 'now' | 'queue' | 'later' | 'cancel'

export interface BrowserPromptResult {
  ok: boolean
  count: number
  error?: string
}

export type NetworkBindingMode = 'strict' | 'source-ip'
export type BindingMethod =
  | 'IP_UNICAST_IF'
  | 'SO_BINDTOIFINDEX'
  | 'SO_BINDTODEVICE'
  | 'IP_BOUND_IF'
  | 'source-ip'
export type LaneEffectiveBinding = 'os-bound' | 'source-ip' | 'proxy-tunnel' | 'default'

export interface BindingStatusInfo {
  supported: boolean
  method: BindingMethod
  platform: string
  reason?: string
}

export type VpnMultiNetworkPolicy = 'respect-vpn' | 'strict-vpn' | 'allow-direct-bypass'
export type VpnRouteState = 'no-vpn-route' | 'full-tunnel' | 'split-tunnel' | 'unknown'

export interface SystemProxyInfo {
  enabled: boolean
  server?: string
  source: 'windows-registry' | 'macos-scutil' | 'env' | 'none'
}

export interface VpnStatus {
  state: VpnRouteState
  defaultInterface?: string
  tunnelInterfaces: string[]
  systemProxy: SystemProxyInfo
  /** True when direct physical lanes should stay blocked under 'respect-vpn'. */
  blocksDirectBypass: boolean
  checkedAt: number
}

export type NetworkLaneKind = 'direct' | 'proxy'
export type NetworkTransport = 'physical' | 'vpn' | 'cellular' | 'unknown'
export type LaneQuotaPeriod = 'daily' | 'weekly' | 'monthly'

export interface LaneUsageRecord {
  total: number
  daily: number
  /** Local YYYY-MM-DD key for `daily`. */
  dailyKey: string
  /** Weekly usage bytes (Monday-start local calendar week). Optional for legacy records. */
  weekly?: number
  /** Local YYYY-MM-DD key of the Monday starting the active week. */
  weeklyKey?: string
  monthly: number
  /** Local YYYY-MM key (resetDay=1) or YYYY-MM-DD cycle start key (resetDay>1) for `monthly`. */
  monthlyKey: string
  /** Billing cycle reset day associated with `monthlyKey` so changing resetDay never wipes active usage. */
  monthlyResetDay?: number
  /** Free/off-peak bytes recorded outside paid quota accounting. */
  offPeakTotal?: number
  offPeakDaily?: number
  offPeakWeekly?: number
  offPeakMonthly?: number
}

export interface NetworkLane {
  /** Stable key: interface name / usb:<serial> for direct lanes, generated id for proxy lanes. */
  id: string
  kind: NetworkLaneKind
  transport: NetworkTransport
  label: string
  enabled: boolean
  interfaceName?: string
  interfaceIndex?: number
  localAddress?: string
  /** Optional IPv6 global address discovered on the same adapter (keeps source-ip mode bound for IPv6 targets). */
  ipv6Address?: string
  family?: 4 | 6
  /** Internal tracking ID when a fallback default lane should still bill a physical adapter's quota. */
  quotaTargetId?: string
  proxyUrl?: string
  metered: boolean
  /** Treat this lane as a phone hotspot/tether (enables radio standby & optional cool-down). */
  phone?: boolean
  /** Bytes per second cap for this lane. 0 means unlimited. */
  maxSpeedBps: number
  /** Per-task byte budget for this lane. 0 means unlimited. */
  maxBytesPerTask: number
  /** Persistent data quota across all downloads for this lane. 0/undefined means unlimited. */
  quotaLimitBytes?: number
  /** Rollover window for `quotaLimitBytes` (defaults to 'monthly'). */
  quotaPeriod?: LaneQuotaPeriod
  /** Billing cycle reset day of month (1-31) when `quotaPeriod === 'monthly'`. Defaults to 1. */
  quotaResetDay?: number
  /** Exempt this lane from quota enforcement during the configured local night/off-peak window. */
  quotaOffPeakEnabled?: boolean
  /** Local HH:MM start of off-peak free window (default '02:00'). */
  quotaOffPeakStart?: string
  /** Local HH:MM end of off-peak free window (default '07:00'). Wraps past midnight if end < start. */
  quotaOffPeakEnd?: string
  /** Discovered hardware kind for clear UI identification (wifi / usb / ethernet / vpn / other). */
  adapterKind?: NetworkAdapter['kind']
  /** OS adapter hardware/driver description (e.g. SAMSUNG Mobile USB Remote NDIS...). */
  description?: string
  /** Active Wi-Fi network SSID when available. */
  ssid?: string
  /** Optional phone/device model reported by OS WPD/USB descriptors. */
  modelName?: string
}

export type LaneHealth = 'probing' | 'healthy' | 'degraded' | 'cooldown' | 'offline'
export type TaskLaneStatus = 'eligible' | 'active' | 'banned-for-task' | 'completed'
export type LaneTestVerdict = 'possible-shared-wan' | 'distinct-egress' | 'inconclusive' | 'failed'

export interface LaneTestEntry {
  laneId: string
  /** Optional physical lane ID billed for quota/off-peak when `laneId` is `'default'`. */
  quotaTargetId?: string
  label: string
  kind: NetworkLaneKind
  ok: boolean
  latencyMs?: number
  egressIp?: string
  ispName?: string
  endpoint?: string
  bindingMode?: LaneEffectiveBinding
  error?: string
}

export interface LaneTestResult {
  verdict: LaneTestVerdict
  entries: LaneTestEntry[]
  testedAt: number
}

export interface LaneStreamTelemetry {
  streamId: number
  chunkId: string
  kind: 'primary' | 'split'
  speedBps: number
  bytesDelivered: number
  retries: number
}

export interface ChunkVisual {
  index: number
  start: number
  end: number
  downloaded: number
  length: number
  dominantLaneId?: string
  lanes: Record<string, number>
  state: 'queued' | 'active' | 'completed'
}

export interface LaneTelemetry {
  laneId: string
  /** Optional physical lane ID billed for quota/off-peak when `laneId` is `'default'`. */
  quotaTargetId?: string
  label: string
  kind: NetworkLaneKind
  transport: NetworkTransport
  health: LaneHealth
  taskStatus: TaskLaneStatus
  bindingMode?: LaneEffectiveBinding
  speedBps: number
  bytesDownloaded: number
  sharePercent: number
  activeChunks: number
  autoTarget?: number
  retries: number
  metered: boolean
  meteredUsed?: number
  meteredLimit?: number
  isPhone?: boolean
  cooling?: boolean
  coolMbps?: number
  weight?: number
  adapterKind?: NetworkAdapter['kind']
  description?: string
  ssid?: string
  modelName?: string
  quotaUsed?: number
  quotaLimit?: number
  quotaPeriod?: LaneQuotaPeriod
  quotaReached?: boolean
  disconnected?: boolean
  noInternet?: boolean
  vpnBlocked?: boolean
  taskLimitReached?: boolean
  standby?: boolean
  cooldownUntil?: number
  lastError?: string
  streams?: LaneStreamTelemetry[]
}

/** A network adapter discovered on this machine for multi-network HTTP downloads. */
export interface NetworkAdapter {
  /** Stable selection key: interface name or usb:<serial> (not IP address). */
  id: string
  device: string
  name: string
  address: string
  /** Optional IPv6 global address discovered on the same adapter. */
  ipv6Address?: string
  family: 'IPv4' | 'IPv6'
  kind: 'wifi' | 'ethernet' | 'usb' | 'cellular' | 'vpn' | 'other'
  /** OS interface index when available (for future strict interface binding). */
  interfaceIndex?: number
  /** IPv4 CIDR subnet (e.g. 192.168.1.0/24) for collision detection. */
  subnet?: string
  /** True when another active physical adapter shares the exact same IPv4 subnet. */
  sameSubnetCollision?: boolean
  /** True when the adapter appears to be a VPN/TUN/TAP virtual tunnel interface. */
  virtualTunnel?: boolean
  /** True when Windows/OS reports an active default IPv4 or IPv6 gateway on this adapter. */
  hasGateway?: boolean
  /** True when adapter description matches a phone hotspot / USB tether / WWAN modem. */
  isPhone?: boolean
  /** OS adapter driver/hardware description (helps distinguish USB-tethered phones from Ethernet). */
  description?: string
  /** Active Wi-Fi SSID when connected over wireless. */
  ssid?: string
  /** Optional phone/device model reported by OS WPD/USB descriptors. */
  modelName?: string
  /** DNS server IPs assigned to this adapter (used by 'network' internet check). */
  dnsServers?: string[]
  /** Stable USB serial for tethered devices whose MAC/interface name randomizes. */
  usbSerial?: string
}

export interface SegmentState {
  /** inclusive start byte */
  start: number
  /** exclusive end byte */
  end: number
  /** next byte to write */
  position: number
}

export interface YoutubeMeta {
  title: string
  uploader?: string
  duration?: number
  thumbnail?: string
  extractor?: string
  quality?: string
  formatId?: string
  audioOnly?: boolean
  audioFormat?: 'm4a' | 'mp3'
  subtitles?: boolean
  embedThumbnail?: boolean
  videoId?: string
  playlist?: boolean
  playlistIndex?: number
  playlistCount?: number
  viewCount?: number
  uploadDate?: string
  /** Picked up from an HLS/DASH manifest rather than a video page. */
  vod?: boolean
  manifest?: 'hls' | 'dash'
}

export interface YoutubeFormatOption {
  id: string
  /** video height (0 for audio only) */
  height: number
  ext: string
  fps?: number
  vcodec?: string
  acodec?: string
  filesize?: number
  tbr?: number
  audioOnly?: boolean
  note?: string
  /** exact yt-dlp format selector */
  selector: string
  label: string
}

export interface YoutubeProbe {
  url: string
  title: string
  uploader?: string
  duration?: number
  thumbnail?: string
  extractor?: string
  viewCount?: number
  uploadDate?: string
  isPlaylist: boolean
  playlistCount?: number
  entries?: Array<{ url: string; title: string; duration?: number; thumbnail?: string; index: number }>
  formats: YoutubeFormatOption[]
  /** True when the URL was recognized as an HLS or DASH manifest. */
  vod?: boolean
  manifest?: 'hls' | 'dash'
}

export interface PodcastFunding {
  url: string
  message?: string
}

export interface PodcastPerson {
  name: string
  role?: string
  href?: string
  img?: string
}

export interface PodcastTranscript {
  url: string
  type: string
  language?: string
  rel?: string
}

export interface PodcastChapter {
  startTime: number
  title: string
  imageUrl?: string
  url?: string
}

export interface PodcastTranscriptCue {
  start: number
  end?: number
  text: string
  speaker?: string
}

export type PodcastTranscriptFormat = 'vtt' | 'srt' | 'json' | 'text' | 'html'

export interface PodcastTranscriptResult {
  format: PodcastTranscriptFormat
  cues: PodcastTranscriptCue[]
  text: string
}

export interface PodcastShow {
  id: string
  title: string
  publisher: string
  description: string
  imageUrl: string
  feedUrl: string
  episodes: PodcastEpisode[]
  /** External image URLs are loaded through the app's main-process image proxy. */
  imageDataUrl?: string
}

/** Podcast 2.0 metadata that applies to the whole feed. */
export interface PodcastFeed {
  episodes: PodcastEpisode[]
  funding: PodcastFunding[]
  persons: PodcastPerson[]
  podcastGuid?: string
}

export interface PodcastEpisode {
  id: string
  title: string
  description: string
  audioUrl: string
  publishedAt?: string
  duration?: number
  imageUrl?: string
  imageDataUrl?: string
  /** Podcast 2.0 metadata. All fields are optional and depend on the publisher. */
  guid?: string
  seasonNumber?: number
  episodeNumber?: number
  episodeType?: 'full' | 'trailer' | 'bonus' | string
  transcripts?: PodcastTranscript[]
  chaptersUrl?: string
  chaptersType?: string
  funding?: PodcastFunding[]
  persons?: PodcastPerson[]
}

export interface PodcastSearchResult {
  total: number
  items: PodcastShow[]
}

export interface TorrentFileEntry {
  name: string
  path: string
  length: number
  downloaded: number
  selected: boolean
}

export interface TorrentMeta {
  infoHash: string
  magnet?: string
  torrentFile?: string
  peers: number
  seeds: number
  uploadSpeed: number
  uploaded: number
  ratio: number
  files: TorrentFileEntry[]
  sequential: boolean
  seeding: boolean
  trackers?: string[]
  peerDetails?: Array<{ address: string; client?: string; downloaded: number; uploaded: number; downloadSpeed: number; uploadSpeed: number }>
}

export type FtpDirection = 'download' | 'upload'

/** Connection details for an FTP or FTPS transfer. */
export interface FtpConnectInput {
  host: string
  port?: number
  /** Use explicit TLS (FTPS). */
  secure?: boolean
  username?: string
  password?: string
  /** Full path to the file on the server. */
  remotePath: string
}

export interface FtpProbeResult {
  fileName: string
  size: number
  remotePath: string
}

export interface FtpEntry {
  name: string
  type: 'file' | 'directory' | 'link'
  size: number
  modifiedAt?: number
}

export interface FtpListResult {
  path: string
  parent: string | null
  entries: FtpEntry[]
}

export interface LocalDirEntry {
  name: string
  path: string
  type: 'file' | 'directory'
  size: number
  modifiedAt?: number
}

export interface LocalDirResult {
  path: string
  parent: string | null
  entries: LocalDirEntry[]
}

export interface AddFtpInput extends FtpConnectInput {
  direction?: FtpDirection
  /** Absolute path of the local file to upload. */
  localPath?: string
  /** Local file name override for downloads. */
  fileName?: string
  /** Local folder for downloads. */
  dir?: string
  queueId?: string
  /** False adds the task in a paused state so it can be started later. */
  start?: boolean
  scheduledAt?: number
}

export interface FtpMeta {
  host: string
  port: number
  secure: boolean
  username: string
  password?: string
  remotePath: string
  direction: FtpDirection
  /** Absolute path of the source file for uploads. */
  localPath?: string
  remoteSize?: number
}

/** One browser cookie forwarded by the extension for a single task. */
export interface BrowserCookie {
  name: string
  value: string
  domain: string
  path: string
  /** Unix timestamp in seconds, or 0 for a session cookie. */
  expires: number
  httpOnly: boolean
  secure: boolean
  sameSite?: string
}

export interface DownloadTask {
  id: string
  kind: TaskKind
  url: string
  name: string
  fileName: string
  dir: string
  filePath?: string
  status: TaskStatus
  size: number
  downloaded: number
  speed: number
  eta: number
  connections: number
  createdAt: number
  updatedAt: number
  completedAt?: number
  error?: string
  /** The server rejected the URL (usually a signed link that expired). */
  linkExpired?: boolean
  /** Pulse Sync import kept its partial data but needs a fresh link before resuming. */
  syncNeedsFreshLink?: boolean
  /** Imported via Pulse Sync; revalidate the origin before first resume. */
  syncImported?: boolean
  /** Set for transfers that were active when the app closed cleanly. */
  resumeOnStart?: boolean
  /** Automatic network retries used so far for the current failure. */
  retryCount?: number
  resumable?: boolean
  segments?: SegmentState[]
  maxConnections?: number
  /** Number of adapters or lanes currently splitting this transfer. */
  networkCount?: number
  /** Per-lane live telemetry for multi-network HTTP downloads. */
  lanes?: LaneTelemetry[]
  /** Last 60 seconds (1 Hz) of per-lane throughput in bytes/sec. */
  speedHistoryByLane?: Record<string, number[]>
  /** Bucketed chunk completion & dominant-lane map for DetailPanel visualization. */
  chunkMap?: ChunkVisual[]
  /** True when disk write backpressure is currently throttling scheduler parallelism. */
  diskLimited?: boolean
  headers?: Record<string, string>
  /**
   * Cookies captured by the browser extension for this task (YouTube only).
   * Kept in the local task state so a paused or retried download can reuse
   * the same sign-in session, like the Cookie header on HTTP tasks.
   */
  cookieJar?: BrowserCookie[]
  thumbnail?: string
  category?: string
  youtube?: YoutubeMeta
  podcast?: {
    showTitle: string
    episodeTitle: string
    publisher?: string
    publishedAt?: string
    duration?: number
    feedUrl?: string
  }
  torrent?: TorrentMeta
  ftp?: FtpMeta
  lms?: LmsTaskMeta
  checksum?: string
  order: number
  /** Queue that controls when this download may start. */
  queueId: string
  /** Higher values are started before lower-priority queued tasks. */
  priority?: number
  /** True while a queue schedule is holding this download. */
  heldByQueue?: boolean
  /** True when "Add to queue" parked this download until the user starts it. */
  queuedForLater?: boolean
  /** Local Unix timestamp when a scheduled task may enter the normal queue. */
  scheduledAt?: number
}

export interface SpeedSample {
  t: number
  down: number
  up: number
}

export interface GlobalStats {
  downSpeed: number
  upSpeed: number
  activeCount: number
  queuedCount: number
  completedCount: number
  totalDownloaded: number
  history: SpeedSample[]
  torrentEngine: 'idle' | 'ready' | 'starting' | 'unavailable'
  ytdlp: { available: boolean; version?: string; path?: string }
  ffmpeg: { available: boolean; path?: string }
}

/** Downloaded and uploaded bytes for one grouping key. */
export interface UsageAmount {
  down: number
  up: number
}

/** Per-lane downloaded bytes (with optional off-peak free night share). */
export interface UsageLaneAmount {
  down: number
  offPeak?: number
}

/** Aggregated traffic for one local wall-clock hour. */
export interface UsageHour {
  /** Unix ms at the start of the local hour. */
  t: number
  down: number
  up: number
  /** Download bytes recorded inside an off-peak free night window. */
  offPeak?: number
  /** Bytes by task kind (http, youtube, podcast, torrent, ftp, lms). */
  kinds: Record<string, UsageAmount>
  /** Bytes by completed file category. */
  categories: Record<string, UsageAmount>
  /** Bytes by remote host or service. */
  hosts: Record<string, UsageAmount>
  /** Bytes by download id, used to rank downloads within any period. */
  tasks: Record<string, UsageAmount>
  /** Downloaded bytes by network lane id (capped to active lanes per hour for minimal footprint). */
  lanes?: Record<string, UsageLaneAmount>
  /** Per-task off-peak download bytes inside this hour (enables range-scoped "Free %" badges). */
  taskOffPeak?: Record<string, number>
  /** Per-task downloaded bytes by lane id inside this hour (enables range-scoped lane share badges). */
  taskLanes?: Record<string, Record<string, number>>
}

/** Descriptive metadata for a download that appears in the usage log. */
export interface UsageTaskRecord {
  id: string
  name: string
  kind: TaskKind
  host: string
  category: string
  down: number
  up: number
  /** Download bytes recorded during off-peak free night hours. */
  offPeak?: number
  /** Cumulative downloaded bytes per network lane id. */
  lanes?: Record<string, number>
  firstAt: number
  lastAt: number
}

export interface UsageSnapshot {
  hours: UsageHour[]
  tasks: UsageTaskRecord[]
  /** Latest human-readable label for each recorded lane id. */
  laneLabels?: Record<string, string>
  /** Configured retention window in days (366). */
  retentionDays?: number
  generatedAt: number
}

export interface YtdlpUpdateInfo {
  current?: string
  latest?: string
  hasUpdate: boolean
}

export interface ProbeResult {
  url: string
  finalUrl: string
  fileName: string
  size: number
  resumable: boolean
  contentType?: string
  headers?: Record<string, string>
}

export interface AddDownloadInput {
  url: string
  kind?: 'auto' | 'http' | 'youtube' | 'vod' | 'lms'
  lms?: {
    profileId: string
    pageUrl: string
    host: string
    resourceId?: string
    quality?: string
    qualityLabel?: string
    streamUrl?: string
    manifest?: 'hls' | 'mp4'
    captured?: boolean
  }
  podcast?: {
    showTitle: string
    episodeTitle: string
    publisher?: string
    publishedAt?: string
    duration?: number
    feedUrl?: string
  }
  fileName?: string
  dir?: string
  connections?: number
  headers?: Record<string, string>
  /** Extension-captured cookies for YouTube tasks; applied as a yt-dlp cookie file. */
  cookieJar?: BrowserCookie[]
  title?: string
  thumbnail?: string
  /** Expected digest such as "sha256:<hex>". The file is verified once it completes. */
  checksum?: string
  queueId?: string
  /** False adds the task in a paused state so it can be started later. */
  start?: boolean
  /** Future local timestamp when this download should be released to the queue. */
  scheduledAt?: number
  youtube?: {
    /** yt-dlp format selector, e.g. "137+140" or "bestaudio/best" */
    selector?: string
    quality?: string
    audioOnly?: boolean
    audioFormat?: 'm4a' | 'mp3'
    subtitles?: boolean
    thumbnail?: boolean
    videoId?: string
    duration?: number
    playlistIndex?: number
    playlistCount?: number
    uploader?: string
    vod?: boolean
    manifest?: 'hls' | 'dash'
  }
}

export interface GithubRepo {
  id: number
  fullName: string
  name: string
  owner: string
  ownerAvatar?: string
  description?: string
  htmlUrl: string
  stars: number
  forks: number
  openIssues: number
  language?: string
  license?: string
  updatedAt: string
  defaultBranch: string
  topics: string[]
  archived: boolean
  private: boolean
  /** Direct ZIP archive of the default branch. */
  zipUrl: string
}

export interface GithubAsset {
  id: number
  name: string
  size: number
  contentType?: string
  downloadCount: number
  /** Public browser download URL. */
  url: string
  /** API URL (used with a token for private repositories). */
  apiUrl: string
}

export interface GithubRelease {
  id: number
  tagName: string
  name: string
  publishedAt: string
  prerelease: boolean
  draft: boolean
  htmlUrl: string
  zipUrl: string
  tarballUrl: string
  assets: GithubAsset[]
}

export interface GithubRepoDetails extends GithubRepo {
  releases: GithubRelease[]
}

export interface GithubSearchResult {
  total: number
  items: GithubRepo[]
  rateRemaining?: number
}

export interface MangaSearchItem {
  id: string
  sourceId?: string
  source: 'asura'
  title: string
  description?: string
  status?: string
  year?: number
  tags: string[]
  coverUrl?: string
}

export interface MangaChapter {
  id: string
  source: 'asura'
  name: string
  number?: string
  language: string
  pages: number
  publishedAt?: string
}

export interface MangaDetails extends MangaSearchItem {
  authors: string[]
  chapters: MangaChapter[]
}


export interface MangaSearchResult {
  total: number
  items: MangaSearchItem[]
}

export interface NyaaItem {
  id: string
  title: string
  torrentUrl: string
  viewUrl: string
  publishedAt: string
  seeders: number
  leechers: number
  downloads: number
  infoHash: string
  category: string
  size: string
  trusted: boolean
}

export interface NyaaResult {
  items: NyaaItem[]
  query: string
  fetchedAt: string
}

export interface AddTorrentInput {
  /** magnet uri, http(s) .torrent url, or an absolute path to a .torrent file */
  uri?: string
  /** base64 encoded contents of a dropped .torrent file */
  data?: string
  name?: string
  dir?: string
  sequential?: boolean
  fileIndices?: number[]
  queueId?: string
  /** False adds the torrent in a paused state so it can be started later. */
  start?: boolean
  scheduledAt?: number
}

export interface AppSnapshot {
  tasks: DownloadTask[]
  settings: Settings
  stats: GlobalStats
  browser: BrowserStatus
  system: {
    platform: string
    version: string
    appVersion: string
    freeDisk: number
    downloadDir: string
    defaultDir: string
    runtime: { electron: string; chrome: string; node: string }
    maximized: boolean
    autoStartSupported: boolean
  }
}

export interface UpdateAsset {
  name: string
  url: string
  size: number
}

export interface UpdateInfo {
  current: string
  latest: string
  hasUpdate: boolean
  releaseName: string
  notes: string
  publishedAt: string
  releaseUrl: string
  asset: UpdateAsset | null
  canInstall: boolean
  portable: boolean
}

export interface UpdateDownloadResult {
  ok: boolean
  path?: string
  error?: string
}

export interface ResumeWithUrlResult {
  ok: boolean
  /** The new link pointed to a different file, so the download restarted. */
  restarted?: boolean
  error?: string
}

/** Pulse Share: a LocalSend v2 compatible device-to-device file transfer. */
export interface ShareDevice {
  /** fingerprint + '@' + ip; stable key inside one run. */
  id: string
  alias: string
  deviceModel?: string | null
  deviceType?: string | null
  fingerprint: string
  ip: string
  port: number
  protocol: string
  lastSeen: number
}

export interface ShareFileMeta {
  id: string
  fileName: string
  size: number
  fileType: string
  sha256?: string | null
  modified?: string | null
}

export interface ShareIncoming {
  promptId: string
  fromAlias: string
  fromFingerprint: string
  ip: string
  files: ShareFileMeta[]
  totalSize: number
  receivedAt: number
}

export type ShareTransferStatus =
  | 'preparing'
  | 'waiting'
  | 'transferring'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'canceled'

export interface ShareTransfer {
  id: string
  direction: 'send' | 'receive'
  peerAlias: string
  peerIp?: string
  fileNames: string[]
  totalSize: number
  doneBytes: number
  status: ShareTransferStatus
  error?: string
  startedAt: number
  finishedAt?: number
  /** Absolute path of the first received file. */
  localPath?: string
}

export interface ShareState {
  running: boolean
  error?: string
  alias: string
  fingerprint: string
  port: number
  ips: string[]
  devices: ShareDevice[]
  incoming: ShareIncoming | null
  transfers: ShareTransfer[]
  history: ShareTransfer[]
}

export interface SharePickedFile {
  path: string
  name: string
  size: number
}

/** One downloadable edition (ISO) offered by an operating system entry. */
export interface OsEdition {
  id: string
  name: string
  desktop: string
  /** Direct ISO URL. Empty when the vendor only offers a manual download page. */
  url: string
  fileName?: string
  size?: number
  /** Digest understood by the download manager, e.g. "sha256:..." or "md5:...". */
  checksum?: string
  pageUrl: string
  recommended?: boolean
  note?: string
  /** True when the edition has no direct ISO and must be downloaded from the vendor page. */
  manual?: boolean
}

export interface OsEntry {
  id: string
  name: string
  vendor: string
  description: string
  pageUrl: string
  version?: string
  recommended?: boolean
  editions: OsEdition[]
  /** Set when the latest release lookup failed and last known links are shown. */
  error?: string
}

export interface OsCatalog {
  entries: OsEntry[]
  fetchedAt: number
}

export type MainEvent =
  | { type: 'task:update'; task: DownloadTask }
  | { type: 'update:progress'; received: number; total: number }
  | { type: 'task:remove'; id: string }
  | { type: 'task:add'; task: DownloadTask }
  | { type: 'stats'; stats: GlobalStats }
  | { type: 'toast'; level: 'info' | 'success' | 'error'; message: string }
  | { type: 'clipboard:url'; url: string }
  | { type: 'clipboard:batch'; urls: string[] }
  | { type: 'open-add'; url?: string }
  | { type: 'navigate'; view: string }
  | { type: 'window:state'; maximized: boolean }
  | { type: 'settings'; settings: Settings }
  | { type: 'shutdown:countdown'; at: number }
  | { type: 'shutdown:canceled' }
  | { type: 'browser:status'; status: BrowserStatus }
  | { type: 'browser:prompt'; tasks: DownloadTask[] }
  | { type: 'share:state'; state: ShareState }

export interface PulseAPI {
  diagnostics(): Promise<{ appVersion: string; platform: string; electron: string; node: string; statePath: string; downloadDir: string; freeDisk: number; tasks: number; active: number; queued: number; errors: Array<{ name: string; error: string; updatedAt: number }>; torrentEngine: GlobalStats['torrentEngine']; ytdlp: GlobalStats['ytdlp']; ffmpeg: GlobalStats['ffmpeg']; proxyConfigured: boolean }>
  snapshot(): Promise<AppSnapshot>
  probe(url: string, headers?: Record<string, string>): Promise<ProbeResult>
  probeYoutube(url: string, headers?: Record<string, string>): Promise<YoutubeProbe>
  probeLms(url: string): Promise<LmsProbeResult>
  lmsProfiles(): Promise<LmsAuthProfile[]>
  lmsAccounts(): Promise<LmsAccountSummary[]>
  lmsSaveAccount(input: LmsAccountInput): Promise<LmsAccountSummary>
  lmsRemoveAccount(profileId: string, origin: string): Promise<void>
  lmsTestAccount(input: LmsAccountInput): Promise<LmsAccountTestResult>
  lmsCustomSites(): Promise<LmsCustomSite[]>
  lmsSaveCustomSite(input: LmsCustomSiteInput): Promise<LmsCustomSite>
  lmsRemoveCustomSite(id: string): Promise<void>
  addDownload(input: AddDownloadInput): Promise<DownloadTask>
  addTorrent(input: AddTorrentInput): Promise<DownloadTask>
  probeFtp(input: FtpConnectInput): Promise<FtpProbeResult>
  listFtp(input: FtpConnectInput): Promise<FtpListResult>
  listLocalDir(dir: string): Promise<LocalDirResult>
  addFtp(input: AddFtpInput): Promise<DownloadTask>
  chooseFile(): Promise<string | null>
  pauseTask(id: string): Promise<void>
  pauseAll(): Promise<number>
  pauseTasks(ids: string[]): Promise<number>
  resumeTask(id: string): Promise<void>
  resumeTasks(ids: string[]): Promise<number>
  cancelTask(id: string): Promise<void>
  removeTask(id: string, deleteFile: boolean): Promise<void>
  removeTasks(ids: string[], deleteFile: boolean): Promise<number>
  setTasksQueue(ids: string[], queueId: string): Promise<number>
  setTaskPriority(id: string, priority: number): Promise<void>
  updateTorrentTrackers(id: string, trackers: string[]): Promise<void>
  updateTorrentFiles(id: string, fileIndices: number[]): Promise<void>
  updateTorrentRss(feeds: TorrentRssFeed[]): Promise<void>
  updateNyaaWatchlist(watches: NyaaWatch[]): Promise<void>
  updatePodcastSubscriptions(subscriptions: PodcastSubscription[]): Promise<void>
  /** Schedule an existing download, or clear its schedule when at is null. */
  scheduleTask(id: string, at: number | null): Promise<void>
  retryTask(id: string): Promise<void>
  revealTask(id: string): Promise<void>
  openTask(id: string): Promise<void>
  clearCompleted(): Promise<void>
  updateSettings(patch: Partial<Settings>): Promise<Settings>
  mcpStatus(): Promise<McpStatus>
  mcpConfigs(): Promise<McpClientConfigs>
  mcpRotateToken(): Promise<Settings>
  cancelShutdown(): Promise<void>
  exportSettings(): Promise<boolean>
  importSettings(): Promise<Settings | null>
  chooseDir(current?: string, title?: string, buttonLabel?: string): Promise<string | null>
  chooseTorrentFile(): Promise<string | null>
  chooseCookiesFile(): Promise<string | null>
  setSpeedLimit(bytesPerSecond: number): Promise<void>
  installYtDlp(): Promise<{ ok: boolean; message: string }>
  checkYtdlpUpdate(): Promise<YtdlpUpdateInfo>
  rescanTools(): Promise<void>
  githubSearch(query: string, page?: number): Promise<GithubSearchResult>
  githubRepo(fullName: string): Promise<GithubRepoDetails>
  mangaSearch(query: string, page?: number): Promise<MangaSearchResult>
  mangaDetails(id: string, sourceId?: string, language?: string, offset?: number): Promise<MangaDetails>
  mangaChapterPages(chapterId: string): Promise<string[]>
  podcastSearch(query: string): Promise<PodcastSearchResult>
  podcastSuggestions(): Promise<PodcastSearchResult>
  podcastEpisodes(feedUrl: string, showId: string, imageUrl: string): Promise<PodcastFeed>
  podcastArtwork(url: string): Promise<string | undefined>
  podcastAudioPreview(url: string, meta?: { id?: string; title?: string }): Promise<{ data: string; type: string; bytes: number }>
  podcastTranscript(url: string, type?: string): Promise<PodcastTranscriptResult>
  podcastChapters(url: string, type?: string): Promise<PodcastChapter[]>
  nyaaFeed(query?: string): Promise<NyaaResult>
  openExternal(url: string): Promise<void>
  revealDir(dir: string): Promise<void>
  windowControl(action: 'minimize' | 'maximize' | 'close'): Promise<void>
  readClipboard(): Promise<string>
  writeClipboard(text: string): Promise<void>
  checkUpdate(): Promise<UpdateInfo>
  downloadUpdate(info: UpdateInfo): Promise<UpdateDownloadResult>
  installUpdate(): Promise<void>
  revealUpdate(): Promise<void>
  resumeWithUrl(id: string, url: string): Promise<ResumeWithUrlResult>
  browserStatus(): Promise<BrowserStatus>
  browserPromptTasks(): Promise<DownloadTask[]>
  browserPromptAction(
    action: BrowserPromptAction,
    ids: string[],
    queueId?: string
  ): Promise<BrowserPromptResult>
  browserPromptResize(height: number): void
  shareState(): Promise<ShareState>
  shareDiscover(): Promise<void>
  shareProbe(ip: string): Promise<boolean>
  shareRespond(promptId: string, accept: boolean): Promise<boolean>
  shareChooseFiles(): Promise<SharePickedFile[]>
  shareSend(deviceId: string, paths: string[]): Promise<void>
  shareSendSync(deviceId: string, taskId: string): Promise<void>
  shareCancel(transferId: string): Promise<void>
  shareSetAlias(alias: string): Promise<void>
  shareOpen(path: string): Promise<void>
  shareOpenFolder(): Promise<void>
  networkAdapters(): Promise<NetworkAdapter[]>
  bindingStatus(): Promise<BindingStatusInfo>
  vpnStatus(force?: boolean): Promise<VpnStatus>
  resetLaneUsage(laneId: string, period?: LaneQuotaPeriod): Promise<Settings>
  testNetworkLanes(
    draft?: Partial<
      Pick<
        Settings,
        | 'multiNetwork'
        | 'networkAdapters'
        | 'networkLanes'
        | 'vpnMultiNetworkPolicy'
        | 'networkBindingMode'
        | 'showIspNames'
        | 'proxy'
      >
    > & { testUrl?: string }
  ): Promise<LaneTestResult>
  /** Persistent hourly network usage history (last 12 months). */
  usage(): Promise<UsageSnapshot>
  /** Permanently erase the recorded usage history. */
  clearUsage(): Promise<UsageSnapshot>
  /** List the curated operating system catalog. */
  osCatalog(force?: boolean): Promise<OsCatalog>
  openExtensionFolder(): Promise<void>
  openFirefoxExtensionFolder(): Promise<void>
  subscribe(cb: (event: MainEvent) => void): () => void
}

declare global {
  interface Window {
    pulse: PulseAPI
  }
}
