import test from 'node:test'
import assert from 'node:assert/strict'
import {
  USB_ESP_BYTES,
  USB_FAT32_MAX_BYTES,
  USB_MIB,
  USB_MSR_BYTES,
  USB_PERSISTENCE_MAX_MB,
  USB_PERSISTENCE_MIN_MB,
  USB_RESERVE_GPT_BYTES,
  USB_RESERVE_MBR_BYTES,
  USB_START_OFFSET,
  USB_UEFI_NTFS_BYTES,
  computeUsbLayout,
  isUsbTargetCombinationValid,
  needsUefiNtfsPartition,
  requiresUefiNtfs,
  resolveUsbWriteMode,
  supportsUefiNtfs,
  usbMinimumDriveBytes,
  usbPersistenceBytes,
  usbRequiredBytes
} from '../src/shared/usb.ts'

const MB = 1000 * 1000
const GB = 1000 * MB
const GiB = 1024 * USB_MIB

function roleOf(layout, role) {
  return layout.partitions.find((partition) => partition.role === role)
}

function assertSortedAndAligned(layout, driveSize) {
  assert.ok(layout.partitions.length > 0)
  let previousEnd = 0
  for (const partition of layout.partitions) {
    assert.ok(partition.offset % USB_MIB === 0, `${partition.role} offset is 1 MiB aligned`)
    assert.ok(partition.size > 0 && partition.size % USB_MIB === 0, `${partition.role} size is 1 MiB aligned`)
    assert.ok(partition.offset >= previousEnd, `${partition.role} does not overlap the previous partition`)
    assert.ok(partition.offset >= USB_START_OFFSET)
    previousEnd = partition.offset + partition.size
  }
  const reserve = layout.scheme === 'gpt' ? USB_RESERVE_GPT_BYTES : USB_RESERVE_MBR_BYTES
  assert.equal(reserve, layout.reserveBytes)
  assert.ok(previousEnd <= driveSize - reserve, 'partitions end before the reserved area')
}

test('resolveUsbWriteMode resolves automatic Windows ISO to windows and others to raw', () => {
  const win = { isWindows: true, mediaKind: 'iso' }
  const linux = { isWindows: false, mediaKind: 'iso' }
  const raw = { isWindows: false, mediaKind: 'raw' }
  assert.equal(resolveUsbWriteMode(win, 'auto'), 'windows')
  assert.equal(resolveUsbWriteMode(linux, 'auto'), 'raw')
  assert.equal(resolveUsbWriteMode(raw, 'auto'), 'raw')
  assert.equal(resolveUsbWriteMode(null, 'format'), 'format')
  assert.equal(resolveUsbWriteMode(win, 'extract'), 'extract')
  assert.equal(resolveUsbWriteMode(win, 'wtg'), 'wtg')
})

test('usbRequiredBytes covers raw, extract, windows and wtg payloads', () => {
  const iso = { size: 5 * GiB, isWindows: false, mediaKind: 'iso' }
  assert.equal(usbRequiredBytes(iso, 'raw'), 5 * GiB + USB_MIB)
  assert.equal(usbRequiredBytes(iso, 'extract'), Math.ceil(5 * GiB * 1.04) + 256 * USB_MIB)
  assert.equal(usbRequiredBytes(null, 'extract'), 0)
  assert.equal(usbRequiredBytes(iso, 'format'), 0)
  const win = { size: 6 * GiB, isWindows: true, mediaKind: 'iso' }
  assert.equal(usbRequiredBytes(win, 'windows'), Math.ceil(6 * GiB * 1.04) + 256 * USB_MIB)
  assert.equal(usbRequiredBytes(win, 'wtg', 20 * GiB), Math.ceil(20 * GiB * 1.05) + 256 * USB_MIB)
  assert.equal(usbRequiredBytes(win, 'wtg'), Math.ceil(6 * GiB * 2.2) + 512 * USB_MIB)
})

test('usbPersistenceBytes only applies to extract mode with a detected kind', () => {
  assert.equal(usbPersistenceBytes({ mode: 'extract', persistenceMb: 512, persistenceKind: 'casper' }), 512 * USB_MIB)
  assert.equal(usbPersistenceBytes({ mode: 'extract', persistenceMb: 0, persistenceKind: 'casper' }), 0)
  assert.equal(usbPersistenceBytes({ mode: 'extract', persistenceMb: 512 }), 0)
  assert.equal(usbPersistenceBytes({ mode: 'windows', persistenceMb: 512, persistenceKind: 'debian' }), 0)
  assert.equal(usbPersistenceBytes({ mode: 'extract', persistenceMb: -5, persistenceKind: 'debian' }), 0)
  assert.equal(USB_PERSISTENCE_MIN_MB, 64)
  assert.equal(USB_PERSISTENCE_MAX_MB, 1048576)
})

test('supportsUefiNtfs and requiresUefiNtfs distinguish optional and mandatory cases', () => {
  const base = { mode: 'extract', scheme: 'gpt', target: 'uefi', fileSystem: 'ntfs' }
  assert.equal(supportsUefiNtfs(base), true)
  assert.equal(requiresUefiNtfs(base), true)
  assert.equal(needsUefiNtfsPartition({ ...base, uefiNtfs: true }), true)
  assert.equal(needsUefiNtfsPartition({ ...base, uefiNtfs: false }), false)

  // Extract on NTFS with a BIOS target: optional, never mandatory.
  const biosExtract = { mode: 'extract', scheme: 'mbr', target: 'bios', fileSystem: 'ntfs' }
  assert.equal(supportsUefiNtfs(biosExtract), true)
  assert.equal(requiresUefiNtfs(biosExtract), false)
  assert.equal(needsUefiNtfsPartition({ ...biosExtract, uefiNtfs: true }), true)

  // Windows installer mode with BIOS target leaves UEFI:NTFS out, like Rufus.
  const biosWindows = { mode: 'windows', scheme: 'mbr', target: 'bios', fileSystem: 'ntfs' }
  assert.equal(supportsUefiNtfs(biosWindows), false)
  assert.equal(needsUefiNtfsPartition({ ...biosWindows, uefiNtfs: true }), false)

  // FAT32 never uses UEFI:NTFS.
  const fat32 = { mode: 'extract', scheme: 'mbr', target: 'uefi', fileSystem: 'fat32' }
  assert.equal(supportsUefiNtfs(fat32), false)
  assert.equal(requiresUefiNtfs(fat32), false)

  // Windows To Go on GPT + UEFI uses an ESP instead of UEFI:NTFS.
  const wtgGpt = { mode: 'wtg', scheme: 'gpt', target: 'uefi', fileSystem: 'ntfs' }
  assert.equal(supportsUefiNtfs(wtgGpt), false)
  assert.equal(requiresUefiNtfs(wtgGpt), false)

  // Windows To Go on MBR + UEFI needs UEFI:NTFS.
  const wtgMbr = { mode: 'wtg', scheme: 'mbr', target: 'uefi', fileSystem: 'ntfs' }
  assert.equal(supportsUefiNtfs(wtgMbr), true)
  assert.equal(requiresUefiNtfs(wtgMbr), true)

  // Raw and format never use it.
  assert.equal(supportsUefiNtfs({ mode: 'raw', scheme: 'mbr', target: 'bios', fileSystem: 'ntfs' }), false)
  assert.equal(supportsUefiNtfs({ mode: 'format', scheme: 'mbr', target: 'bios', fileSystem: 'ntfs' }), false)
})

test('isUsbTargetCombinationValid enforces GPT/UEFI, WTG/NTFS and mandatory UEFI:NTFS', () => {
  assert.equal(isUsbTargetCombinationValid('gpt', 'bios', 'fat32', 'extract', { uefiNtfs: true }), false)
  assert.equal(isUsbTargetCombinationValid('mbr', 'bios', 'fat32', 'extract'), true)
  assert.equal(isUsbTargetCombinationValid('mbr', 'bios', 'ntfs', 'wtg', { uefiNtfs: true }), true)
  assert.equal(isUsbTargetCombinationValid('mbr', 'uefi', 'fat32', 'wtg', { uefiNtfs: true }), false)
  assert.equal(isUsbTargetCombinationValid('mbr', 'uefi', 'ntfs', 'wtg', { uefiNtfs: true }), true)
  assert.equal(isUsbTargetCombinationValid('gpt', 'uefi', 'ntfs', 'wtg'), true)
  assert.equal(isUsbTargetCombinationValid('mbr', 'uefi', 'ntfs', 'wtg'), false)
  assert.equal(isUsbTargetCombinationValid('mbr', 'uefi', 'ntfs', 'extract', { uefiNtfs: true }), true)
  assert.equal(isUsbTargetCombinationValid('mbr', 'uefi', 'ntfs', 'extract'), false)
  assert.equal(isUsbTargetCombinationValid('mbr', 'uefi', 'exfat', 'windows'), false)
  assert.equal(isUsbTargetCombinationValid('mbr', 'bios', 'exfat', 'windows'), true)
  assert.equal(isUsbTargetCombinationValid('gpt', 'bios', 'ntfs', 'format'), true)
})

test('extract layout places main first and persistence then UEFI:NTFS at the end', () => {
  const driveSize = 32 * GiB
  const requiredBytes = 5 * GiB
  const options = {
    scheme: 'gpt',
    target: 'uefi',
    fileSystem: 'exfat',
    mode: 'extract',
    uefiNtfs: true,
    persistenceMb: 512,
    persistenceKind: 'casper',
    driveSize,
    requiredBytes
  }
  const layout = computeUsbLayout(options)
  assert.ok(layout)
  assert.deepEqual(layout.partitions.map((partition) => partition.role), ['main', 'persistence', 'uefi-ntfs'])
  const main = roleOf(layout, 'main')
  const persistence = roleOf(layout, 'persistence')
  const uefiNtfs = roleOf(layout, 'uefi-ntfs')

  assert.equal(main.offset, USB_MIB)
  assert.equal(main.format, 'exfat')
  assert.equal(main.mbrType, undefined)
  assert.equal(main.gptType, 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7')
  assert.equal(main.active, undefined)

  assert.equal(persistence.offset, main.offset + main.size)
  assert.equal(persistence.size, 512 * USB_MIB)
  assert.equal(persistence.driveLetter, false)
  assert.equal(persistence.noDefaultDriveLetter, true)
  assert.equal(persistence.gptType, '0fc63daf-8483-4772-8e79-3d69d8477de4')
  assert.equal(persistence.mbrType, 0x83)

  assert.equal(uefiNtfs.offset, persistence.offset + persistence.size)
  assert.equal(uefiNtfs.size, USB_UEFI_NTFS_BYTES)
  assert.equal(uefiNtfs.offset + uefiNtfs.size, Math.floor((driveSize - USB_RESERVE_GPT_BYTES) / USB_MIB) * USB_MIB)
  assert.equal(uefiNtfs.driveLetter, false)
  assert.equal(uefiNtfs.noDefaultDriveLetter, true)
  assert.equal(uefiNtfs.gptType, 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7')

  assert.equal(layout.fits, true)
  assert.equal(layout.mainBytes, main.size)
  assert.ok(layout.mainBytes >= requiredBytes)
  assert.ok(layout.extraBytes >= USB_UEFI_NTFS_BYTES + 512 * USB_MIB)
  assertSortedAndAligned(layout, driveSize)
})

test('MBR layout uses MBR partition types, marks main active and keeps four partitions maximum', () => {
  const driveSize = 64 * GiB
  const requiredBytes = 6 * GiB
  const layout = computeUsbLayout({
    scheme: 'mbr',
    target: 'uefi',
    fileSystem: 'ntfs',
    mode: 'extract',
    uefiNtfs: true,
    persistenceMb: 1024,
    persistenceKind: 'debian',
    driveSize,
    requiredBytes
  })
  assert.ok(layout)
  assert.deepEqual(layout.partitions.map((partition) => partition.role), ['main', 'persistence', 'uefi-ntfs'])
  assert.ok(layout.partitions.length <= 4)
  const main = roleOf(layout, 'main')
  assert.equal(main.mbrType, 0x07)
  assert.equal(main.active, true)
  assert.equal(main.gptType, undefined)
  assert.equal(roleOf(layout, 'persistence').mbrType, 0x83)
  assert.equal(roleOf(layout, 'uefi-ntfs').mbrType, 0xef)
  const uefiNtfs = roleOf(layout, 'uefi-ntfs')
  assert.equal(uefiNtfs.offset + uefiNtfs.size, Math.floor((driveSize - USB_RESERVE_MBR_BYTES) / USB_MIB) * USB_MIB)
  assertSortedAndAligned(layout, driveSize)
})

test('FAT32 main partition is capped at 32 GB and reports no fit when the payload is larger', () => {
  const driveSize = 128 * GiB
  const small = computeUsbLayout({
    scheme: 'mbr',
    target: 'bios',
    fileSystem: 'fat32',
    mode: 'extract',
    driveSize,
    requiredBytes: 5 * GiB
  })
  assert.ok(small)
  assert.equal(small.mainBytes, USB_FAT32_MAX_BYTES)
  assert.equal(roleOf(small, 'main').size, USB_FAT32_MAX_BYTES)
  assert.equal(small.fits, true)

  const huge = computeUsbLayout({
    scheme: 'mbr',
    target: 'bios',
    fileSystem: 'fat32',
    mode: 'extract',
    driveSize,
    requiredBytes: 33 * GiB
  })
  assert.ok(huge)
  assert.equal(huge.mainBytes, USB_FAT32_MAX_BYTES)
  assert.equal(huge.fits, false)
})

test('Windows To Go on GPT + UEFI creates ESP, MSR and main NTFS without UEFI:NTFS', () => {
  const driveSize = 64 * GiB
  const requiredBytes = 24 * GiB
  const layout = computeUsbLayout({
    scheme: 'gpt',
    target: 'uefi',
    fileSystem: 'ntfs',
    mode: 'wtg',
    uefiNtfs: true,
    driveSize,
    requiredBytes
  })
  assert.ok(layout)
  assert.deepEqual(layout.partitions.map((partition) => partition.role), ['esp', 'msr', 'main'])
  const esp = roleOf(layout, 'esp')
  const msr = roleOf(layout, 'msr')
  const main = roleOf(layout, 'main')
  assert.equal(esp.offset, USB_MIB)
  assert.equal(esp.size, USB_ESP_BYTES)
  assert.equal(esp.format, 'fat32')
  assert.equal(esp.emptyLabel, true)
  assert.equal(esp.gptType, 'c12a7328-f81f-11d2-ba4b-00a0c93ec93b')
  assert.equal(esp.driveLetter, true)
  assert.equal(msr.offset, USB_MIB + USB_ESP_BYTES)
  assert.equal(msr.size, USB_MSR_BYTES)
  assert.equal(msr.driveLetter, false)
  assert.equal(msr.noDefaultDriveLetter, true)
  assert.equal(msr.gptType, 'e3c9e316-0b5c-4db8-817d-f92df00215ae')
  assert.equal(msr.format, undefined)
  assert.equal(main.offset, USB_MIB + USB_ESP_BYTES + USB_MSR_BYTES)
  assert.equal(main.size, Math.floor((driveSize - USB_RESERVE_GPT_BYTES) / USB_MIB) * USB_MIB - main.offset)
  assert.equal(main.format, 'ntfs')
  assert.equal(layout.fits, true)
  assert.ok(layout.mainBytes >= requiredBytes)
  assertSortedAndAligned(layout, driveSize)
})

test('Windows To Go on MBR + UEFI needs UEFI:NTFS; Windows installer BIOS skips it', () => {
  const driveSize = 64 * GiB
  const requiredBytes = 10 * GiB
  const withNtfs = computeUsbLayout({
    scheme: 'mbr',
    target: 'uefi',
    fileSystem: 'ntfs',
    mode: 'wtg',
    uefiNtfs: true,
    driveSize,
    requiredBytes
  })
  assert.deepEqual(withNtfs.partitions.map((partition) => partition.role), ['main', 'uefi-ntfs'])
  assert.equal(withNtfs.fits, true)

  const withoutNtfs = computeUsbLayout({
    scheme: 'mbr',
    target: 'uefi',
    fileSystem: 'ntfs',
    mode: 'wtg',
    uefiNtfs: false,
    driveSize,
    requiredBytes
  })
  assert.deepEqual(withoutNtfs.partitions.map((partition) => partition.role), ['main'])
  assert.equal(withoutNtfs.fits, true)

  const wtgBios = computeUsbLayout({
    scheme: 'mbr',
    target: 'bios',
    fileSystem: 'ntfs',
    mode: 'wtg',
    uefiNtfs: true,
    driveSize,
    requiredBytes
  })
  assert.deepEqual(wtgBios.partitions.map((partition) => partition.role), ['main', 'uefi-ntfs'])
  assert.equal(roleOf(wtgBios, 'main').mbrType, 0x07)
  assert.equal(roleOf(wtgBios, 'main').active, true)

  const winBios = computeUsbLayout({
    scheme: 'mbr',
    target: 'bios',
    fileSystem: 'ntfs',
    mode: 'windows',
    uefiNtfs: true,
    driveSize,
    requiredBytes
  })
  assert.deepEqual(winBios.partitions.map((partition) => partition.role), ['main'])
})

test('usbMinimumDriveBytes is the exact size at which the layout fits', () => {
  const cases = [
    { scheme: 'mbr', target: 'bios', fileSystem: 'fat32', mode: 'extract', requiredBytes: 4 * GiB },
    { scheme: 'gpt', target: 'uefi', fileSystem: 'ntfs', mode: 'extract', uefiNtfs: true, requiredBytes: 8 * GiB },
    {
      scheme: 'gpt',
      target: 'uefi',
      fileSystem: 'exfat',
      mode: 'extract',
      uefiNtfs: true,
      persistenceMb: 256,
      persistenceKind: 'debian',
      requiredBytes: 3 * GiB
    },
    { scheme: 'gpt', target: 'uefi', fileSystem: 'ntfs', mode: 'wtg', uefiNtfs: true, requiredBytes: 20 * GiB },
    { scheme: 'mbr', target: 'uefi', fileSystem: 'ntfs', mode: 'wtg', uefiNtfs: true, requiredBytes: 20 * GiB },
    { scheme: 'mbr', target: 'bios', fileSystem: 'exfat', mode: 'windows', requiredBytes: 5 * GiB }
  ]
  for (const options of cases) {
    const minimum = usbMinimumDriveBytes(options)
    assert.ok(minimum > 0)
    const exact = computeUsbLayout({ ...options, driveSize: minimum })
    assert.ok(exact)
    assert.equal(exact.fits, true, `${options.mode} ${options.scheme}/${options.target} fits at minimum`)
    assert.ok(exact.mainBytes >= options.requiredBytes)
    assertSortedAndAligned(exact, minimum)

    const smaller = computeUsbLayout({ ...options, driveSize: minimum - USB_MIB })
    assert.ok(smaller)
    assert.equal(smaller.fits, false, `${options.mode} ${options.scheme}/${options.target} does not fit below minimum`)
  }
})

test('layout reports unfit drives without producing overlapping partitions', () => {
  const driveSize = 1100 * USB_MIB
  const layout = computeUsbLayout({
    scheme: 'gpt',
    target: 'uefi',
    fileSystem: 'exfat',
    mode: 'extract',
    uefiNtfs: true,
    persistenceMb: 1024,
    persistenceKind: 'casper',
    driveSize,
    requiredBytes: 900 * USB_MIB
  })
  assert.ok(layout)
  assert.equal(layout.fits, false)
  const persistence = roleOf(layout, 'persistence')
  const main = roleOf(layout, 'main')
  assert.ok(persistence.offset >= main.offset + main.size, 'extras stay after the main partition when there is room')
  assertSortedAndAligned(layout, driveSize)
})

test('format mode produces a layout that fits any usable drive', () => {
  const layout = computeUsbLayout({
    scheme: 'gpt',
    target: 'uefi',
    fileSystem: 'ntfs',
    mode: 'format',
    driveSize: 16 * GiB,
    requiredBytes: 0
  })
  assert.ok(layout)
  assert.equal(layout.fits, true)
  assert.deepEqual(layout.partitions.map((partition) => partition.role), ['main'])
  assert.equal(roleOf(layout, 'main').offset, USB_MIB)
  const tiny = computeUsbLayout({
    scheme: 'mbr',
    target: 'bios',
    fileSystem: 'fat32',
    mode: 'format',
    driveSize: 2 * USB_MIB,
    requiredBytes: 0
  })
  assert.ok(tiny)
  assert.equal(tiny.fits, false)

  const raw = computeUsbLayout({
    scheme: 'mbr',
    target: 'bios',
    fileSystem: 'fat32',
    mode: 'raw',
    driveSize: 16 * GiB,
    requiredBytes: 8 * GiB
  })
  assert.equal(raw, null)
})
