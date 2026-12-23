import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectIso } from '../src/main/iso.ts'
import { makeIso } from './iso-fixture.mjs'

const root = mkdtempSync(join(tmpdir(), 'pulse-iso-test-'))
test.after(() => rmSync(root, { recursive: true, force: true }))
let counter = 0
function fixture(name, content) {
  const file = join(root, `${counter++}-${name}`)
  writeFileSync(file, content)
  return file
}

const GRUB2 = { 'BOOT': { 'GRUB': { 'I386-PC': { 'NORMAL.MOD': Buffer.from('mod') } } } }
const ISOLINUX = { 'ISOLINUX': { 'ISOLINUX.BIN': Buffer.alloc(SECTOR_SIZE()), 'ISOLINUX.CFG': Buffer.from('default live\n') } }
function SECTOR_SIZE() {
  return 2048
}

test('Windows ISO with install.wim is detected from contents', async () => {
  const file = fixture(
    'custom-name.iso',
    makeIso('PULSE_WIN11_TEST', {
      'BOOTMGR': Buffer.from('BM'),
      'EFI': { 'BOOT': { 'BOOTX64.EFI': Buffer.from('MZ') }, 'MICROSOFT': { 'BOOT': { 'BCD': Buffer.from('BCD') } } },
      'SOURCES': { 'SETUP.EXE': Buffer.from('MZ'), 'BOOT.WIM': Buffer.from('WIM'), 'INSTALL.WIM': Buffer.alloc(9000, 1) }
    })
  )
  const iso = await inspectIso(file)
  assert.equal(iso.mediaKind, 'iso')
  assert.equal(iso.isWindows, true)
  assert.equal(iso.isUefi, true)
  assert.equal(iso.isBios, true)
  assert.equal(iso.installImage, 'wim')
  assert.equal(iso.installSize, 9000)
  assert.equal(iso.volumeLabel, 'PULSE_WIN11_TEST')
  assert.equal(iso.detection, 'contents')
  assert.equal(iso.bootable, true)
  assert.equal(iso.isHybrid, false)
  assert.equal(iso.persistence, undefined)
  assert.equal(iso.rh8Derivative, undefined)
})

test('Windows ISO with install.esd reports esd', async () => {
  const file = fixture(
    'esd.iso',
    makeIso('WIN_ESD', {
      'EFI': { 'MICROSOFT': { 'BOOT': { 'BCD': Buffer.from('BCD') } } },
      'SOURCES': { 'INSTALL.ESD': Buffer.alloc(5000, 2) }
    })
  )
  const iso = await inspectIso(file)
  assert.equal(iso.isWindows, true)
  assert.equal(iso.installImage, 'esd')
  assert.equal(iso.installSize, 5000)
})

test('tiny Windows-named ISO falls back to name detection', async () => {
  const file = fixture('Win11_x64.iso', Buffer.alloc(100))
  const iso = await inspectIso(file)
  assert.equal(iso.isWindows, true)
  assert.equal(iso.mediaKind, 'iso')
  assert.equal(iso.detection, 'name')
  assert.equal(iso.bootable, true)
})

test('casper ISO with grub2 or syslinux gets casper persistence', async () => {
  const grub = fixture(
    'ubuntu.iso',
    makeIso('Ubuntu 24.04 amd64', {
      ...GRUB2,
      'CASPER': { 'VMLINUZ': Buffer.from('kernel'), 'INITRD': Buffer.from('initrd') }
    })
  )
  const a = await inspectIso(grub)
  assert.equal(a.isWindows, false)
  assert.equal(a.persistence, 'casper')
  assert.equal(a.isUefi, false)
  assert.equal(a.volumeLabel, 'Ubuntu 24.04 amd64')

  const syslinux = fixture(
    'mint.iso',
    makeIso('Linux Mint 22', { ...ISOLINUX, 'CASPER': { 'VMLINUZ': Buffer.from('kernel') } })
  )
  const b = await inspectIso(syslinux)
  assert.equal(b.persistence, 'casper')
  assert.equal(b.isBios, true)
  assert.equal(b.isUefi, false)
})

test('Debian-like ISO without casper gets debian persistence', async () => {
  const file = fixture(
    'debian.iso',
    makeIso('Debian 13 amd64', {
      ...GRUB2,
      'LIVE': { 'VMLINUZ': Buffer.from('kernel'), 'INITRD': Buffer.from('initrd') }
    })
  )
  const iso = await inspectIso(file)
  assert.equal(iso.persistence, 'debian')
  assert.equal(iso.rh8Derivative, undefined)

  const syslinuxOnly = fixture('kali.iso', makeIso('Kali Linux', { ...ISOLINUX, 'LIVE': { 'VMLINUZ': Buffer.from('k') } }))
  const sys = await inspectIso(syslinuxOnly)
  assert.equal(sys.persistence, 'debian')
})

test('ISOs without grub/syslinux or with ReactOS/Kolibri markers have no persistence', async () => {
  const plain = fixture('plain.iso', makeIso('PLAIN LINUX', { 'LIVE': { 'VMLINUZ': Buffer.from('k') } }))
  assert.equal((await inspectIso(plain)).persistence, undefined)

  const reactos = fixture(
    'reactos.iso',
    makeIso('ReactOS', { ...GRUB2, 'SETUPLDR.SYS': Buffer.from('loader'), 'CASPER': { 'X': Buffer.from('x') } })
  )
  assert.equal((await inspectIso(reactos)).persistence, undefined)

  const kolibri = fixture(
    'kolibri.iso',
    makeIso('KolibriOS', { ...GRUB2, 'KOLIBRI.IMG': Buffer.from('img'), 'CASPER': { 'X': Buffer.from('x') } })
  )
  assert.equal((await inspectIso(kolibri)).persistence, undefined)

  const windows = fixture(
    'win11.iso',
    makeIso('WIN11', {
      'BOOTMGR': Buffer.from('BM'),
      ...GRUB2,
      'CASPER': { 'X': Buffer.from('x') },
      'SOURCES': { 'INSTALL.WIM': Buffer.from('wim') }
    })
  )
  assert.equal((await inspectIso(windows)).isWindows, true)
  assert.equal((await inspectIso(windows)).installImage, 'wim')
})

test('Red Hat 8+ derivative labels are detected and others are not', async () => {
  const labels = [
    ['AlmaLinux-9.4-x86_64-dvd', true],
    ['CentOS-Stream-9', true],
    ['Rocky-9-4-x86_64-dvd', true],
    ['RHEL-9-4-0-BaseOS-x86_64', true],
    ['Fedora-Workstation-38-1.14', true],
    ['Fedora-Workstation-40-1.14', false],
    ['Ubuntu-24.04-desktop-amd64', false],
    ['AlmaLinux-7.9-x86_64-dvd', false],
    ['Fedora-Workstation-32-1.6', false]
  ]
  for (const [label, expected] of labels) {
    const file = fixture(`${expected ? 'rh8' : 'other'}.iso`, makeIso(label, { ...ISOLINUX, 'LIVE': { 'X': Buffer.from('x') } }))
    const iso = await inspectIso(file)
    assert.equal(iso.rh8Derivative === true, expected, label)
  }
})

test('ISOHybrid images report the MBR signature', async () => {
  const hybrid = fixture('hybrid.iso', makeIso('ELTORITO_HYBRID', { 'README.TXT': Buffer.from('hi') }, { hybridMbr: true }))
  const iso = await inspectIso(hybrid)
  assert.equal(iso.mediaKind, 'iso')
  assert.equal(iso.isHybrid, true)
  assert.equal(iso.detection, 'contents')
})

test('raw MBR images with an EFI partition type are marked UEFI bootable', async () => {
  const image = Buffer.alloc(2 * 1024 * 1024)
  image[510] = 0x55
  image[511] = 0xaa
  image[446 + 4] = 0xef
  const file = fixture('efi.img', image)
  const iso = await inspectIso(file)
  assert.equal(iso.mediaKind, 'raw')
  assert.equal(iso.isUefi, true)
  assert.equal(iso.isBios, true)
  assert.equal(iso.bootable, true)
  assert.equal(iso.isWindows, false)
  assert.equal(iso.detection, 'signature')
})

test('raw GPT images are marked UEFI and not BIOS', async () => {
  const image = Buffer.alloc(2 * 1024 * 1024)
  image.write('EFI PART', 512, 'ascii')
  image[446 + 4] = 0xee
  image[510] = 0x55
  image[511] = 0xaa
  const file = fixture('disk.raw', image)
  const iso = await inspectIso(file)
  assert.equal(iso.mediaKind, 'raw')
  assert.equal(iso.isUefi, true)
  assert.equal(iso.isBios, false)
  assert.equal(iso.bootable, true)
})

test('plain non-ISO data is not treated as Windows or bootable', async () => {
  const file = fixture('notes.txt', Buffer.alloc(64 * 1024, 0x41))
  const iso = await inspectIso(file)
  assert.equal(iso.mediaKind, 'iso')
  assert.equal(iso.isWindows, false)
  assert.equal(iso.isUefi, false)
  assert.equal(iso.isBios, false)
  assert.equal(iso.bootable, false)
  assert.equal(iso.detection, 'name')
})

test('missing files raise a friendly error', async () => {
  await assert.rejects(() => inspectIso(join(root, 'missing.iso')), /could not be found/)
})
