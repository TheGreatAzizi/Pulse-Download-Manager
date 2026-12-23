import type {
  IsoInfo,
  UsbFileSystem,
  UsbPartitionScheme,
  UsbTargetSystem,
  UsbWindowsLookupInput,
  UsbWriteMode
} from './types'

export type UsbRequestedMode = 'auto' | UsbWriteMode

/** Image files accepted by the bootable USB writer. */
export const USB_IMAGE_EXTENSION = /\.(iso|img|raw|dd|bin)$/i
export const USB_DEFAULT_LABEL = 'PULSE'
export const USB_FAT32_MAX_BYTES = 32 * 1024 * 1024 * 1024
export const USB_RESERVE_MBR_BYTES = 4 * 1024 * 1024
export const USB_RESERVE_GPT_BYTES = 16 * 1024 * 1024

/** Partition layout constants matching Rufus-style alignment. */
export const USB_MIB = 1024 * 1024
export const USB_ALIGN_BYTES = USB_MIB
export const USB_START_OFFSET = USB_MIB
export const USB_UEFI_NTFS_BYTES = USB_MIB
export const USB_ESP_BYTES = 260 * USB_MIB
export const USB_MSR_BYTES = 128 * USB_MIB
export const USB_PERSISTENCE_MIN_MB = 64
export const USB_PERSISTENCE_MAX_MB = 1024 * 1024
export const USB_UEFI_NTFS_SIZE = 1048576
export const USB_UEFI_NTFS_SHA256 =
  '72683fa1250eeea772d3399277b434d4e55ba8dd0dc926e52d817e701fc2eb9e'

export const USB_GPT_ESP = 'c12a7328-f81f-11d2-ba4b-00a0c93ec93b'
export const USB_GPT_MSR = 'e3c9e316-0b5c-4db8-817d-f92df00215ae'
export const USB_GPT_LINUX_DATA = '0fc63daf-8483-4772-8e79-3d69d8477de4'
export const USB_GPT_BASIC_DATA = 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7'

/** Fixed allowlists for the bundled Fido lookup and the renderer selects. */
export const WINDOWS_LOOKUP_VERSIONS: Record<UsbWindowsLookupInput['version'], string> = {
  windows11: 'Windows 11',
  windows10: 'Windows 10'
}

export const WINDOWS_LOOKUP_EDITIONS = ['Home/Pro/Edu', 'Home China', 'Pro China'] as const

/** Editions Fido can list for each Windows version on a non-Chinese host locale. */
export const WINDOWS_LOOKUP_EDITIONS_BY_VERSION: Record<
  UsbWindowsLookupInput['version'],
  readonly (typeof WINDOWS_LOOKUP_EDITIONS)[number][]
> = {
  windows11: WINDOWS_LOOKUP_EDITIONS,
  windows10: ['Home/Pro/Edu', 'Home China']
}
export const WINDOWS_LOOKUP_ARCHES = ['x64', 'arm64', 'x86'] as const
export const WINDOWS_LOOKUP_LANGUAGES = [
  'Arabic',
  'Brazilian Portuguese',
  'Bulgarian',
  'Chinese (Simplified)',
  'Chinese (Traditional)',
  'Croatian',
  'Czech',
  'Danish',
  'Dutch',
  'English',
  'English (United Kingdom)',
  'Estonian',
  'Finnish',
  'French',
  'French Canadian',
  'German',
  'Greek',
  'Hebrew',
  'Hungarian',
  'Italian',
  'Japanese',
  'Korean',
  'Latvian',
  'Lithuanian',
  'Norwegian',
  'Polish',
  'Portuguese',
  'Romanian',
  'Russian',
  'Serbian Latin',
  'Slovak',
  'Slovenian',
  'Spanish',
  'Spanish (Mexico)',
  'Swedish',
  'Thai',
  'Turkish',
  'Ukrainian'
] as const

/** Cluster sizes offered for each file system. Zero in the UI means the Windows default. */
export const USB_CLUSTER_SIZES: Record<UsbFileSystem, number[]> = {
  fat32: [512, 1024, 2048, 4096, 8192, 16384, 32768],
  ntfs: [512, 1024, 2048, 4096, 8192, 16384, 32768, 65536],
  exfat: [512, 1024, 2048, 4096, 8192, 16384, 32768]
}

export const USB_LABEL_LIMITS: Record<UsbFileSystem, number> = {
  fat32: 11,
  ntfs: 32,
  exfat: 11
}

/** Remove characters Windows does not accept in a volume label. */
export function sanitizeVolumeLabel(value: string): string {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001f.,;:=+\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 128)
}

/** Return a safe label for UI defaults. */
export function normalizeVolumeLabel(value: string | undefined, fileSystem: UsbFileSystem): string {
  const cleaned = sanitizeVolumeLabel(value || '')
  return (cleaned || USB_DEFAULT_LABEL).slice(0, USB_LABEL_LIMITS[fileSystem])
}

/** Resolve Automatic to Windows mode for Windows ISOs and DD mode for everything else. */
export function resolveUsbWriteMode(
  iso: IsoInfo | null,
  requested: UsbRequestedMode
): UsbWriteMode | null {
  if (requested === 'format') return 'format'
  if (!iso) return null
  if (requested === 'auto') return iso.isWindows && iso.mediaKind === 'iso' ? 'windows' : 'raw'
  return requested
}

/**
 * Bytes the main data partition must hold.
 * For DD mode this is the whole drive footprint (image plus one MiB of headroom).
 */
export function usbRequiredBytes(
  iso: Pick<IsoInfo, 'size' | 'isWindows' | 'mediaKind'> | null,
  mode: UsbWriteMode | null,
  wtgImageSize?: number
): number {
  if (!iso || !mode || mode === 'format') return 0
  if (mode === 'raw') return iso.size + USB_MIB
  if (mode === 'wtg') {
    if (wtgImageSize && wtgImageSize > 0) {
      return Math.ceil(wtgImageSize * 1.05) + 256 * USB_MIB
    }
    return Math.ceil(iso.size * 2.2) + 512 * USB_MIB
  }
  return Math.ceil(iso.size * 1.04) + 256 * USB_MIB
}

/** Size of the data partition created by Format, Windows and Copy ISO modes. */
export function usbPartitionMaxBytes(
  fileSystem: UsbFileSystem,
  scheme: UsbPartitionScheme,
  driveSize: number
): number {
  const reserve = scheme === 'gpt' ? USB_RESERVE_GPT_BYTES : USB_RESERVE_MBR_BYTES
  const usable = Math.max(0, driveSize - reserve)
  const aligned = Math.floor(usable / USB_MIB) * USB_MIB
  return fileSystem === 'fat32' ? Math.min(aligned, USB_FAT32_MAX_BYTES) : aligned
}

export interface UsbLayoutOptions {
  scheme: UsbPartitionScheme
  target: UsbTargetSystem
  fileSystem: UsbFileSystem
  mode: UsbWriteMode
  uefiNtfs?: boolean
  persistenceMb?: number
  persistenceKind?: 'casper' | 'debian'
}

export type UsbPartitionRole = 'main' | 'persistence' | 'uefi-ntfs' | 'esp' | 'msr'

export interface UsbPartitionSpec {
  role: UsbPartitionRole
  offset: number
  size: number
  name: string
  driveLetter: boolean
  format?: UsbFileSystem
  clusterSize?: number
  emptyLabel?: boolean
  mbrType?: number
  gptType?: string
  active?: boolean
  noDefaultDriveLetter?: boolean
}

export interface UsbLayoutRequest extends UsbLayoutOptions {
  driveSize: number
  requiredBytes?: number
}

export interface UsbLayout {
  scheme: UsbPartitionScheme
  target: UsbTargetSystem
  fileSystem: UsbFileSystem
  partitions: UsbPartitionSpec[]
  mainBytes: number
  extraBytes: number
  reserveBytes: number
  fits: boolean
}

function alignUp(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment
}

function alignDown(value: number, alignment: number): number {
  return Math.floor(value / alignment) * alignment
}

/**
 * True when the UEFI:NTFS boot partition can be created for the chosen options.
 * This covers more cases than requiresUefiNtfs: an extract or Windows To Go drive
 * with a BIOS target can still include the optional partition so the same drive
 * also boots on UEFI systems, like Rufus does.
 */
export function supportsUefiNtfs(
  options: Pick<UsbLayoutOptions, 'mode' | 'scheme' | 'target' | 'fileSystem'>
): boolean {
  if (options.mode === 'raw' || options.mode === 'format') return false
  if (options.mode === 'wtg' && options.scheme === 'gpt' && options.target === 'uefi') {
    return false
  }
  if (options.fileSystem === 'fat32') return false
  // Windows installer mode with a BIOS target does not need UEFI:NTFS.
  if (options.mode === 'windows' && options.target === 'bios') return false
  return true
}

/** True when the UEFI:NTFS boot partition is required for the chosen options. */
export function requiresUefiNtfs(
  options: Pick<UsbLayoutOptions, 'mode' | 'scheme' | 'target' | 'fileSystem'>
): boolean {
  return options.target === 'uefi' && supportsUefiNtfs(options)
}

/** True when the UEFI:NTFS partition will actually be created. */
export function needsUefiNtfsPartition(
  options: Pick<UsbLayoutOptions, 'mode' | 'scheme' | 'target' | 'fileSystem' | 'uefiNtfs'>
): boolean {
  return options.uefiNtfs === true && supportsUefiNtfs(options)
}

/** Size of the persistence partition in bytes, or zero when persistence is off. */
export function usbPersistenceBytes(options: Pick<UsbLayoutOptions, 'mode' | 'persistenceMb' | 'persistenceKind'>): number {
  if (options.mode !== 'extract' || !options.persistenceKind) return 0
  const mb = Math.floor(Number(options.persistenceMb) || 0)
  if (mb <= 0) return 0
  return mb * USB_MIB
}

interface ExtraSpec {
  role: 'persistence' | 'uefi-ntfs' | 'esp' | 'msr'
  size: number
}

function layoutExtras(options: UsbLayoutOptions): { upfront: ExtraSpec[]; after: ExtraSpec[] } {
  const upfront: ExtraSpec[] = []
  const after: ExtraSpec[] = []
  if (options.mode === 'raw') return { upfront, after }
  const useEsp = options.mode === 'wtg' && options.scheme === 'gpt' && options.target === 'uefi'
  if (useEsp) {
    upfront.push({ role: 'esp', size: USB_ESP_BYTES })
    upfront.push({ role: 'msr', size: USB_MSR_BYTES })
  }
  const persistence = usbPersistenceBytes(options)
  if (persistence > 0) after.push({ role: 'persistence', size: persistence })
  if (!useEsp && needsUefiNtfsPartition(options)) {
    after.push({ role: 'uefi-ntfs', size: USB_UEFI_NTFS_BYTES })
  }
  return { upfront, after }
}

function mainPartitionSpec(
  options: UsbLayoutOptions,
  offset: number,
  size: number
): UsbPartitionSpec {
  const spec: UsbPartitionSpec = {
    role: 'main',
    offset,
    size,
    name: options.mode === 'wtg' ? 'Windows To Go' : 'Main Data Partition',
    driveLetter: true,
    format: options.fileSystem
  }
  if (options.scheme === 'mbr') {
    spec.mbrType = options.fileSystem === 'fat32' ? 0x0c : 0x07
    spec.active = true
  } else {
    spec.gptType = USB_GPT_BASIC_DATA
  }
  return spec
}

function extraPartitionSpec(role: ExtraSpec['role'], offset: number, size: number): UsbPartitionSpec {
  switch (role) {
    case 'esp':
      return {
        role,
        offset,
        size,
        name: 'EFI System Partition',
        driveLetter: true,
        format: 'fat32',
        emptyLabel: true,
        gptType: USB_GPT_ESP
      }
    case 'msr':
      return {
        role,
        offset,
        size,
        name: 'Microsoft Reserved Partition',
        driveLetter: false,
        gptType: USB_GPT_MSR,
        noDefaultDriveLetter: true
      }
    case 'persistence':
      return {
        role,
        offset,
        size,
        name: 'Linux Persistence',
        driveLetter: false,
        mbrType: 0x83,
        gptType: USB_GPT_LINUX_DATA,
        noDefaultDriveLetter: true
      }
    case 'uefi-ntfs':
    default:
      return {
        role: 'uefi-ntfs',
        offset,
        size,
        name: 'UEFI:NTFS',
        driveLetter: false,
        mbrType: 0xef,
        gptType: USB_GPT_BASIC_DATA,
        noDefaultDriveLetter: true
      }
  }
}

/**
 * Minimum whole-drive size needed for the chosen options and main-partition payload.
 */
export function usbMinimumDriveBytes(
  options: UsbLayoutOptions & { requiredBytes: number }
): number {
  if (options.mode === 'raw') return options.requiredBytes
  if (options.mode === 'format') return 0
  const extras = layoutExtras(options)
  const reserve = options.scheme === 'gpt' ? USB_RESERVE_GPT_BYTES : USB_RESERVE_MBR_BYTES
  const upfront = extras.upfront.reduce((sum, item) => sum + alignUp(item.size, USB_ALIGN_BYTES), 0)
  const after = extras.after.reduce((sum, item) => sum + alignUp(item.size, USB_ALIGN_BYTES), 0)
  const main = alignUp(Math.max(0, options.requiredBytes), USB_ALIGN_BYTES)
  return USB_START_OFFSET + upfront + main + after + reserve
}

/**
 * Compute the exact partition layout written by the elevated PowerShell writer.
 * Returns null for DD mode, which writes the image directly without a partition table.
 */
export function computeUsbLayout(request: UsbLayoutRequest): UsbLayout | null {
  if (request.mode === 'raw') return null
  const extras = layoutExtras(request)
  const reserveBytes =
    request.scheme === 'gpt' ? USB_RESERVE_GPT_BYTES : USB_RESERVE_MBR_BYTES
  const required = Math.max(0, Math.floor(Number(request.requiredBytes) || 0))

  const partitions: UsbPartitionSpec[] = []
  let cursor = USB_START_OFFSET
  for (const item of extras.upfront) {
    const size = alignUp(item.size, USB_ALIGN_BYTES)
    partitions.push(extraPartitionSpec(item.role, cursor, size))
    cursor += size
  }
  const mainStart = cursor

  let endCursor = alignDown(Math.max(0, request.driveSize - reserveBytes), USB_ALIGN_BYTES)
  const afterSpecs: UsbPartitionSpec[] = []
  let overflow = false
  for (let index = extras.after.length - 1; index >= 0; index -= 1) {
    const item = extras.after[index]
    const size = alignUp(item.size, USB_ALIGN_BYTES)
    const offset = endCursor - size
    if (offset < mainStart) overflow = true
    afterSpecs.unshift(extraPartitionSpec(item.role, Math.max(0, offset), size))
    endCursor = offset
  }

  const available = Math.max(0, alignDown(endCursor - mainStart, USB_ALIGN_BYTES))
  let mainBytes = available
  if (request.fileSystem === 'fat32') {
    mainBytes = Math.min(mainBytes, USB_FAT32_MAX_BYTES)
  }
  const main = mainPartitionSpec(request, mainStart, mainBytes)
  partitions.push(main)
  for (const spec of afterSpecs) partitions.push(spec)
  partitions.sort((a, b) => a.offset - b.offset)

  const extraBytes = extras.upfront
    .concat(extras.after)
    .reduce((sum, item) => sum + alignUp(item.size, USB_ALIGN_BYTES), 0)
  const fits =
    !overflow &&
    mainBytes > 0 &&
    (request.mode === 'format' || mainBytes >= required) &&
    (request.scheme !== 'mbr' || partitions.length <= 4)

  return {
    scheme: request.scheme,
    target: request.target,
    fileSystem: request.fileSystem,
    partitions,
    mainBytes,
    extraBytes,
    reserveBytes,
    fits
  }
}

/**
 * Target system and partition scheme compatibility.
 * GPT needs UEFI, extracted and Windows installs need FAT32 for direct UEFI boot
 * unless the UEFI:NTFS boot partition is enabled. Windows To Go needs NTFS.
 */
export function isUsbTargetCombinationValid(
  scheme: UsbPartitionScheme,
  target: UsbTargetSystem,
  fileSystem: UsbFileSystem,
  mode: UsbWriteMode,
  options?: { uefiNtfs?: boolean }
): boolean {
  if (mode === 'format' || mode === 'raw') return true
  if (target === 'bios' && scheme !== 'mbr') return false
  if (mode === 'wtg' && fileSystem !== 'ntfs') return false
  if (
    requiresUefiNtfs({ mode, scheme, target, fileSystem }) &&
    options?.uefiNtfs !== true
  ) {
    return false
  }
  return true
}
