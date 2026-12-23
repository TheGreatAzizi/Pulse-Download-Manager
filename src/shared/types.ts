/**
 * Shared contracts between the Electron main process, the preload bridge and the
 * React renderer. Keep this file free of Node / DOM specific imports.
 */

export type TaskKind = 'http' | 'youtube' | 'podcast' | 'torrent' | 'ftp'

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
  /** Split HTTP connections across the selected physical network adapters. */
  multiNetwork: boolean
  /** Local IPv4 addresses selected for multi-network downloads. Empty means all. */
  networkAdapters: string[]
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

/** Actions offered by the separate browser download prompt window. */
export type BrowserPromptAction = 'now' | 'queue' | 'later' | 'cancel'

export interface BrowserPromptResult {
  ok: boolean
  count: number
  error?: string
}

/** A physical network adapter available for multi-network HTTP downloads. */
export interface NetworkAdapter {
  /** Stable selection key: the adapter's local IPv4 address. */
  id: string
  device: string
  name: string
  address: string
  family: 'IPv4'
  kind: 'wifi' | 'ethernet' | 'other'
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
  /** Set for transfers that were active when the app closed cleanly. */
  resumeOnStart?: boolean
  /** Automatic network retries used so far for the current failure. */
  retryCount?: number
  resumable?: boolean
  segments?: SegmentState[]
  maxConnections?: number
  /** Number of adapters currently splitting this transfer. */
  networkCount?: number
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

/** Aggregated traffic for one local wall-clock hour. */
export interface UsageHour {
  /** Unix ms at the start of the local hour. */
  t: number
  down: number
  up: number
  /** Bytes by task kind (http, youtube, podcast, torrent, ftp). */
  kinds: Record<string, UsageAmount>
  /** Bytes by completed file category. */
  categories: Record<string, UsageAmount>
  /** Bytes by remote host or service. */
  hosts: Record<string, UsageAmount>
  /** Bytes by download id, used to rank downloads within any period. */
  tasks: Record<string, UsageAmount>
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
  firstAt: number
  lastAt: number
}

export interface UsageSnapshot {
  hours: UsageHour[]
  tasks: UsageTaskRecord[]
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
  kind?: 'auto' | 'http' | 'youtube' | 'vod'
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

export interface UsbDriveVolume {
  letter: string
  label: string
  fileSystem: string
  size: number
}

export interface UsbDrive {
  number: number
  model: string
  size: number
  serial: string
  partitionStyle: string
  volumes: UsbDriveVolume[]
  /** Physical media type reported by Windows, for example HDD, SSD or Unspecified. */
  mediaType?: string
  /** Bus type reported by Windows. Always USB for listed drives. */
  busType?: string
}

export interface UsbSupport {
  supported: boolean
  platform: NodeJS.Platform
  reason?: string
  error?: string
  drives: UsbDrive[]
  /** USB hard drives and SSDs hidden while "Show USB hard drives" is off. */
  hiddenHdd?: number
}

/** Result of reading an ISO, disk image or boot sector metadata. */
export interface IsoInfo {
  path: string
  name: string
  size: number
  volumeLabel?: string
  isWindows: boolean
  isUefi: boolean
  isBios: boolean
  installImage?: 'wim' | 'esd'
  installSize?: number
  detection: 'contents' | 'name' | 'signature'
  /** ISO 9660 image or a raw sector disk image. */
  mediaKind: 'iso' | 'raw'
  /** True when ISO 9660 / El Torito, a hybrid MBR or a raw boot signature is present. */
  bootable: boolean
  /** True for ISOHybrid images with a valid MBR partition table. */
  isHybrid: boolean
  /** Linux live persistence scheme detected from the ISO layout. */
  persistence?: 'casper' | 'debian'
  /** True for Red Hat 8+ derivatives whose ISO label needs the inst.repo workaround. */
  rh8Derivative?: boolean
}

export type UsbChecksumAlgorithm = 'sha256' | 'sha1' | 'sha512' | 'md5'

export interface ImageChecksumResult {
  algorithm: UsbChecksumAlgorithm
  digest: string
  size: number
  elapsedMs: number
}

export interface IsoDownload {
  id: string
  name: string
  path: string
  size: number
  completedAt?: number
}

export type UsbWriteMode = 'raw' | 'windows' | 'extract' | 'wtg' | 'format'
export type UsbPartitionScheme = 'mbr' | 'gpt'
export type UsbTargetSystem = 'bios' | 'uefi'
export type UsbFileSystem = 'fat32' | 'ntfs' | 'exfat'

/** One edition inside a Windows install.wim or install.esd. */
export interface UsbWindowsImage {
  index: number
  name: string
  description?: string
  size?: number
  file: 'wim' | 'esd'
}

export interface UsbWindowsLookupInput {
  version: 'windows11' | 'windows10'
  edition: string
  language: string
  arch: 'x64' | 'arm64' | 'x86'
}

export interface UsbWindowsLookupResult {
  url: string
  fileName: string
}

export type UsbJobPhase =
  | 'waiting'
  | 'checking'
  | 'preparing'
  | 'writing'
  | 'copying'
  | 'splitting'
  | 'applying'
  | 'finalizing'
  | 'done'
  | 'error'
  | 'canceled'

export interface UsbJobState {
  id: string
  phase: UsbJobPhase
  mode: UsbWriteMode
  isoPath: string
  isoName: string
  isoSize: number
  diskNumber: number
  driveLabel: string
  written: number
  total: number
  speed: number
  message?: string
  error?: string
  startedAt: number
  finishedAt?: number
  partitionScheme?: UsbPartitionScheme
  targetSystem?: UsbTargetSystem
  fileSystem?: UsbFileSystem
  volumeLabel?: string
  badBlocks?: number
  /** Selected Windows image index for Windows To Go. */
  imageIndex?: number
  /** Persistence partition size in MiB when one was created. */
  persistenceMb?: number
  /** True when a UEFI:NTFS boot partition was created. */
  uefiNtfs?: boolean
}

export interface UsbCreateInput {
  isoPath?: string
  diskNumber: number
  serial?: string
  mode?: 'auto' | UsbWriteMode
  partitionScheme?: UsbPartitionScheme
  targetSystem?: UsbTargetSystem
  fileSystem?: UsbFileSystem
  clusterSize?: number
  volumeLabel?: string
  quickFormat?: boolean
  checkBadBlocks?: 0 | 1 | 2
  createExtras?: boolean
  /** Add the UEFI:NTFS boot partition so NTFS and exFAT drives can boot on UEFI. */
  uefiNtfs?: boolean
  /** Persistence partition size in MiB for supported Linux live images. */
  persistenceMb?: number
  /** Edition index inside install.wim or install.esd for Windows To Go. */
  imageIndex?: number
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
  | { type: 'usb:job'; job: UsbJobState }

export interface PulseAPI {
  diagnostics(): Promise<{ appVersion: string; platform: string; electron: string; node: string; statePath: string; downloadDir: string; freeDisk: number; tasks: number; active: number; queued: number; errors: Array<{ name: string; error: string; updatedAt: number }>; torrentEngine: GlobalStats['torrentEngine']; ytdlp: GlobalStats['ytdlp']; ffmpeg: GlobalStats['ffmpeg']; proxyConfigured: boolean }>
  snapshot(): Promise<AppSnapshot>
  probe(url: string, headers?: Record<string, string>): Promise<ProbeResult>
  probeYoutube(url: string, headers?: Record<string, string>): Promise<YoutubeProbe>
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
  shareCancel(transferId: string): Promise<void>
  shareSetAlias(alias: string): Promise<void>
  shareOpen(path: string): Promise<void>
  shareOpenFolder(): Promise<void>
  networkAdapters(): Promise<NetworkAdapter[]>
  /** Persistent hourly network usage history (last 12 months). */
  usage(): Promise<UsageSnapshot>
  /** Permanently erase the recorded usage history. */
  clearUsage(): Promise<UsageSnapshot>
  /** Bootable USB: list the curated operating system catalog. */
  osCatalog(force?: boolean): Promise<OsCatalog>
  /** Completed ISO downloads that can be written to a USB drive. */
  isoDownloads(): Promise<IsoDownload[]>
  chooseIsoFile(): Promise<string | null>
  inspectIso(path: string): Promise<IsoInfo>
  usbChecksum(path: string, algorithm: UsbChecksumAlgorithm): Promise<ImageChecksumResult>
  usbSupport(includeHdd?: boolean): Promise<UsbSupport>
  usbWindowsImages(path: string): Promise<UsbWindowsImage[]>
  usbWindowsLookup(input: UsbWindowsLookupInput): Promise<UsbWindowsLookupResult>
  usbCreate(input: UsbCreateInput): Promise<UsbJobState>
  usbJob(id: string): Promise<UsbJobState | null>
  usbCancel(id: string): Promise<void>
  openExtensionFolder(): Promise<void>
  openFirefoxExtensionFolder(): Promise<void>
  subscribe(cb: (event: MainEvent) => void): () => void
}

declare global {
  interface Window {
    pulse: PulseAPI
  }
}
