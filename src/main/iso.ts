import { promises as fs } from 'node:fs'
import { basename } from 'node:path'
import type { IsoInfo } from '@shared/types'

const SECTOR = 2048
const MAX_ENTRIES = 4000
const MAX_DIR_BYTES = 16 * 1024 * 1024

interface IsoEntry {
  size: number
  flags: number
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

function nameLooksLikeWindows(fileName: string): boolean {
  const lower = fileName.toLowerCase()
  return (
    /(^|[^a-z])(win|windows)([^a-z]|$)/.test(lower) ||
    /win(7|8|10|11)([^0-9]|$)/.test(lower) ||
    /windows[ _-]?(7|8|10|11)/.test(lower)
  )
}

/**
 * Read ISO 9660 and El Torito metadata without mounting the image. The result
 * tells the USB writer whether the image is a raw hybrid image or a Windows
 * installer that needs a filesystem and a split install.wim.
 */
export async function inspectIso(filePath: string): Promise<IsoInfo> {
  let stat: Awaited<ReturnType<typeof fs.stat>>
  try {
    stat = await fs.stat(filePath)
  } catch {
    throw new Error('The ISO file could not be found. It may have been moved or deleted.')
  }
  if (!stat.isFile()) throw new Error('The selected ISO path is not a file.')
  const name = basename(filePath)
  const base: IsoInfo = {
    path: filePath,
    name,
    size: stat.size,
    isWindows: false,
    isUefi: false,
    isBios: false,
    detection: 'name'
  }
  if (stat.size < SECTOR * 17) {
    return { ...base, isWindows: nameLooksLikeWindows(name) }
  }

  let handle: fs.FileHandle | null = null
  try {
    handle = await fs.open(filePath, 'r')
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
      const detected = nameLooksLikeWindows(name)
      return { ...base, isWindows: detected }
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
      has('BOOT/EFI/BOOT/BOOTX64.EFI')
    const isBios =
      elTorito ||
      has('ISOLINUX/ISOLINUX.BIN') ||
      has('ISOLINUX/ISOLINUX.CFG') ||
      has('SYSLINUX/SYSLINUX.CFG') ||
      has('BOOT/GRUB/ELTORITO') ||
      has('BOOTMGR')
    const install = wim ?? esd
    return {
      ...base,
      volumeLabel,
      isWindows,
      isUefi,
      isBios,
      installImage: wim ? 'wim' : esd ? 'esd' : undefined,
      installSize: install?.size,
      detection: 'contents'
    }
  } catch {
    return { ...base, isWindows: nameLooksLikeWindows(name) }
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
