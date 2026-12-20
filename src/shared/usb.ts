import type {
  IsoInfo,
  UsbFileSystem,
  UsbPartitionScheme,
  UsbTargetSystem,
  UsbWriteMode
} from './types'

export type UsbRequestedMode = 'auto' | UsbWriteMode

/** Image files accepted by the bootable USB writer. */
export const USB_IMAGE_EXTENSION = /\.(iso|img|raw|dd|bin)$/i
export const USB_DEFAULT_LABEL = 'PULSE'
export const USB_FAT32_MAX_BYTES = 32 * 1024 * 1024 * 1024
export const USB_RESERVE_MBR_BYTES = 4 * 1024 * 1024
export const USB_RESERVE_GPT_BYTES = 16 * 1024 * 1024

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

/** Minimum drive or partition capacity required for a mode. Format only needs no image space. */
export function usbRequiredBytes(
  iso: Pick<IsoInfo, 'size' | 'isWindows' | 'mediaKind'> | null,
  mode: UsbWriteMode | null
): number {
  if (!iso || !mode || mode === 'format') return 0
  if (mode === 'raw') return iso.size + 1024 * 1024
  return Math.ceil(iso.size * 1.04) + 256 * 1024 * 1024
}

/** Size of the data partition created by Format, Windows and Copy ISO modes. */
export function usbPartitionMaxBytes(
  fileSystem: UsbFileSystem,
  scheme: UsbPartitionScheme,
  driveSize: number
): number {
  const reserve = scheme === 'gpt' ? USB_RESERVE_GPT_BYTES : USB_RESERVE_MBR_BYTES
  const usable = Math.max(0, driveSize - reserve)
  const aligned = Math.floor(usable / (1024 * 1024)) * 1024 * 1024
  return fileSystem === 'fat32' ? Math.min(aligned, USB_FAT32_MAX_BYTES) : aligned
}

/**
 * GPT needs UEFI, and extracted boot images need FAT32 for direct UEFI boot.
 * Format only ignores the target system.
 */
export function isUsbTargetCombinationValid(
  scheme: UsbPartitionScheme,
  target: UsbTargetSystem,
  fileSystem: UsbFileSystem,
  mode: UsbWriteMode
): boolean {
  if (mode === 'format') return true
  if (target === 'bios' && scheme !== 'mbr') return false
  if ((mode === 'windows' || mode === 'extract') && target === 'uefi' && fileSystem !== 'fat32') {
    return false
  }
  return true
}
