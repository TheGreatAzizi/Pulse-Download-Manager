import { promises as fs } from 'node:fs'
import { basename } from 'node:path'
import type { IsoInfo } from '@shared/types'

const SECTOR = 2048
const MAX_ENTRIES = 4000
const MAX_DIR_BYTES = 16 * 1024 * 1024
const RAW_EXTENSION = /\.(img|raw|dd|bin)$/i

interface IsoEntry {
  size: number
  flags: number
}

interface RawProbe {
  gpt: boolean
  mbrSignature: boolean
  hasPartitions: boolean
  efiPartition: boolean
}

async function readAt(
  handle: fs.FileHandle,
  position: number,
  length: number
): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, position)
  return buffer.subarray(0, bytesRead)
}

/** Parse an ISO 9660 directory record's file identifier. */
function recordName(record: Buffer): string {
  const length = record[32]
  if (!length) return ''
  const raw = record.subarray(33, 33 + length)
  if (length === 1 && (raw[0] === 0 || raw[0] === 1)) return ''
  let name = raw.toString('ascii')
  const semicolon = name.indexOf(';')
  if (semicolon >= 0) name = name.slice(0, semicolon)
  return name.replace(/\.+$/, '').toUpperCase()
}

async function walkDirectory(
  handle: fs.FileHandle,
  extent: number,
  size: number,
  prefix: string,
  depth: number,
  entries: Map<string, IsoEntry>,
  visited: Set<number>
): Promise<void> {
  if (depth > 6 || visited.has(extent) || entries.size >= MAX_ENTRIES) return
  visited.add(extent)
  const length = Math.min(size, MAX_DIR_BYTES)
  if (length <= 0) return
  const data = await readAt(handle, extent * SECTOR, length)
  let pos = 0
  while (pos + 33 <= data.length && entries.size < MAX_ENTRIES) {
    const recordLength = data[pos]
    if (recordLength === 0) {
      const nextSector = (Math.floor(pos / SECTOR) + 1) * SECTOR
      pos = nextSector > pos ? nextSector : pos + 1
      continue
    }
    if (recordLength < 34 || pos + recordLength > data.length) break
    const record = data.subarray(pos, pos + recordLength)
    pos += recordLength
    const name = recordName(record)
    if (!name || name === '.' || name === '..') continue
    const ext = record.readUInt32LE(2)
    const dataLength = record.readUInt32LE(10)
    const flags = record[25]
    const path = prefix ? `${prefix}/${name}` : name
    entries.set(path, { size: dataLength, flags })
    if ((flags & 0x02) !== 0 && depth < 6) {
      await walkDirectory(handle, ext, dataLength, path, depth + 1, entries, visited)
    }
  }
}

function trimLabel(value: string): string {
  return value.replace(/\0/g, '').trim()
}

const SYSLINUX_CONFIGS = new Set([
  'ISOLINUX.CFG',
  'SYSLINUX.CFG',
  'EXTLINUX.CONF',
  'TXT.CFG',
  'LIVE.CFG',
  'MENU.CFG'
])

function isSyslinuxConfig(name: string): boolean {
  return SYSLINUX_CONFIGS.has(name.toUpperCase())
}

function persistenceFor(entries: Map<string, IsoEntry>, isWindows: boolean): IsoInfo['persistence'] {
  if (isWindows) return undefined
  let casper = false
  let grub2 = false
  let syslinux = false
  let reactos = false
  let kolibri = false
  for (const path of entries.keys()) {
    if (path.startsWith('CASPER/')) casper = true
    if (path.startsWith('BOOT/GRUB/I386-PC/') || path.startsWith('BOOT/GRUB2/I386-PC/')) {
      grub2 = true
    }
    const base = path.slice(path.lastIndexOf('/') + 1)
    if (isSyslinuxConfig(base) || base === 'ISOLINUX.BIN' || base === 'SYSLINUX.BIN') {
      syslinux = true
    }
    if (base === 'SETUPLDR.SYS' || base === 'FREELDR.SYS') reactos = true
    if (base === 'KOLIBRI.IMG') kolibri = true
  }
  if (reactos || kolibri || !(grub2 || syslinux)) return undefined
  return casper ? 'casper' : 'debian'
}

const RH8_LABEL =
  /^(?:AlmaLinux-[8-9]|Fedora.*-3[3-9]|CentOS.*-[8-9]|Circle.*-[8-9]|OL-[8-9]|RHEL-[8-9]|Rocky-[8-9]|MIRACLE-LINUX-[8-9])/

function isRh8Derivative(label?: string): boolean {
  return Boolean(label && RH8_LABEL.test(label))
}

function nameLooksLikeWindows(fileName: string): boolean {
  const lower = fileName.toLowerCase()
  return (
    /(^|[^a-z])(win|windows)([^a-z]|$)/.test(lower) ||
    /win(7|8|10|11)([^0-9]|$)/.test(lower) ||
    /windows[ _-]?(7|8|10|11)/.test(lower)
  )
}

function rawProbe(header: Buffer): RawProbe {
  const gpt =
    header.length >= 520 && header.subarray(512, 520).toString('ascii') === 'EFI PART'
  const mbrSignature =
    header.length >= 512 && header[510] === 0x55 && header[511] === 0xaa
  let hasPartitions = false
  let efiPartition = false
  if (mbrSignature && header.length >= 510) {
    for (let i = 0; i < 4; i += 1) {
      const type = header[446 + i * 16 + 4]
      if (!type) continue
      hasPartitions = true
      if (type === 0xef) efiPartition = true
    }
  }
  return { gpt, mbrSignature, hasPartitions, efiPartition }
}

function rawNameHints(fileName: string): { uefi: boolean; bios: boolean } {
  const lower = fileName.toLowerCase()
  return {
    uefi: /(^|[^a-z])(uefi|efi)([^a-z]|$)/.test(lower),
    bios: /(^|[^a-z])(bios|legacy|mbr)([^a-z]|$)/.test(lower)
  }
}

function baseInfo(filePath: string, name: string, size: number): IsoInfo {
  return {
    path: filePath,
    name,
    size,
    isWindows: false,
    isUefi: false,
    isBios: false,
    detection: 'name',
    mediaKind: 'iso',
    bootable: false,
    isHybrid: false
  }
}

function rawImageInfo(
  base: IsoInfo,
  header: Buffer
): IsoInfo {
  const probe = rawProbe(header)
  const hints = rawNameHints(base.name)
  const isUefi = probe.gpt || probe.efiPartition || hints.uefi
  const isBios = (probe.mbrSignature && probe.hasPartitions && !probe.gpt) || hints.bios
  const bootable = probe.mbrSignature || probe.gpt || probe.efiPartition
  return {
    ...base,
    mediaKind: 'raw',
    isWindows: false,
    isUefi,
    isBios,
    bootable,
    isHybrid: false,
    detection: bootable ? 'signature' : 'name'
  }
}

/**
 * Read ISO 9660, El Torito, hybrid MBR or raw disk-image metadata without
 * mounting the image. The result tells the USB writer whether the image is a
 * raw disk image, a Windows installer, a UEFI file image or an ISOHybrid image.
 */
export async function inspectIso(filePath: string): Promise<IsoInfo> {
  let stat: Awaited<ReturnType<typeof fs.stat>>
  try {
    stat = await fs.stat(filePath)
  } catch {
    throw new Error('The image file could not be found. It may have been moved or deleted.')
  }
  if (!stat.isFile()) throw new Error('The selected image path is not a file.')
  const name = basename(filePath)
  const base = baseInfo(filePath, name, stat.size)

  if (stat.size < SECTOR * 17) {
    if (RAW_EXTENSION.test(name) && stat.size >= 512) {
      const handle = await fs.open(filePath, 'r').catch(() => null)
      if (handle) {
        try {
          return rawImageInfo(base, await readAt(handle, 0, 4096))
        } finally {
          await handle.close().catch(() => undefined)
        }
      }
    }
    const win = /\.iso$/i.test(name) && nameLooksLikeWindows(name)
    return {
      ...base,
      isWindows: win,
      bootable: win,
      detection: 'name'
    }
  }

  let handle: fs.FileHandle | null = null
  try {
    handle = await fs.open(filePath, 'r')
    const header = await readAt(handle, 0, 4096)

    if (RAW_EXTENSION.test(name)) {
      return rawImageInfo(base, header)
    }

    const descriptors = await readAt(handle, 16 * SECTOR, SECTOR * 24)
    let primary: Buffer | null = null
    let elTorito = false
    for (let offset = 0; offset + SECTOR <= descriptors.length; offset += SECTOR) {
      const sector = descriptors.subarray(offset, offset + SECTOR)
      if (sector.subarray(1, 6).toString('ascii') !== 'CD001') continue
      const type = sector[0]
      if (type === 1 && !primary) primary = sector
      if (type === 0 && sector.subarray(7, 39).toString('ascii').startsWith('EL TORITO')) {
        elTorito = true
      }
      if (type === 255) break
    }
    if (!primary) {
      const probe = rawProbe(header)
      if (probe.mbrSignature || probe.gpt) return rawImageInfo(base, header)
      const detected = nameLooksLikeWindows(name)
      return {
        ...base,
        isWindows: detected,
        bootable: detected,
        detection: 'name'
      }
    }

    const volumeLabel = trimLabel(primary.subarray(40, 72).toString('ascii')) || undefined
    const rootExtent = primary.readUInt32LE(158)
    const rootSize = primary.readUInt32LE(166)
    const entries = new Map<string, IsoEntry>()
    await walkDirectory(handle, rootExtent, rootSize, '', 0, entries, new Set())

    const has = (path: string): boolean => entries.has(path)
    const wim = entries.get('SOURCES/INSTALL.WIM')
    const esd = entries.get('SOURCES/INSTALL.ESD')
    const isWindows =
      Boolean(wim || esd) ||
      has('BOOTMGR') ||
      has('EFI/MICROSOFT/BOOT/BCD') ||
      has('SOURCES/SETUP.EXE')
    const isUefi =
      has('EFI/BOOT/BOOTX64.EFI') ||
      has('EFI/BOOT/BOOTAA64.EFI') ||
      has('EFI/BOOT/BOOTIA32.EFI') ||
      has('EFI/BOOT/GRUBX64.EFI') ||
      has('EFI/BOOT/GRUBIA32.EFI') ||
      has('EFI/BOOT/SHIMX64.EFI') ||
      has('EFI/BOOT/MMX64.EFI') ||
      has('EFI/BOOT/BOOTARM.EFI') ||
      has('EFI/MICROSOFT/BOOT/BCD') ||
      has('BOOT/EFI/BOOTX64.EFI')
    const isBios =
      elTorito ||
      has('ISOLINUX/ISOLINUX.BIN') ||
      has('ISOLINUX/ISOLINUX.CFG') ||
      has('SYSLINUX/SYSLINUX.CFG') ||
      has('BOOT/GRUB/ELTORITO') ||
      has('BOOTMGR')
    const probe = rawProbe(header)
    const isHybrid = probe.mbrSignature && probe.hasPartitions
    const install = wim ?? esd
    const persistence = persistenceFor(entries, isWindows)
    return {
      ...base,
      volumeLabel,
      isWindows,
      isUefi,
      isBios,
      installImage: wim ? 'wim' : esd ? 'esd' : undefined,
      installSize: install?.size,
      detection: 'contents',
      mediaKind: 'iso',
      bootable: isWindows || isUefi || isBios || isHybrid,
      isHybrid,
      ...(persistence ? { persistence } : {}),
      ...(isRh8Derivative(volumeLabel) ? { rh8Derivative: true } : {})
    }
  } catch {
    return {
      ...base,
      isWindows: nameLooksLikeWindows(name),
      detection: 'name'
    }
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
