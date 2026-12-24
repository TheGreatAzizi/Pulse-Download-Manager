import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { makeIso } from './iso-fixture.mjs'

const isWindows = process.platform === 'win32'
const repo = process.cwd()
const wimlib = join(repo, 'resources', 'bin', 'wimlib', 'wimlib-imagex.exe')

async function loadUsbModule() {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-usb-module-'))
  const source = readFileSync(join(repo, 'src', 'main', 'usb.ts'), 'utf8')
  const sharedUsb = pathToFileURL(join(repo, 'src', 'shared', 'usb.ts')).href
  const iso = pathToFileURL(join(repo, 'src', 'main', 'iso.ts')).href
  const patched = source
    .replace("import { app } from 'electron'", "const app = { getAppPath: () => '' }")
    .replace("from '@shared/usb'", `from '${sharedUsb}'`)
    .replace("from './iso'", `from '${iso}'`)
  const target = join(dir, 'usb.ts')
  writeFileSync(target, patched, 'utf8')
  return { mod: await import(pathToFileURL(target).href), dir }
}

const { mod, dir: moduleDir } = await loadUsbModule()
const work = mkdtempSync(join(tmpdir(), 'pulse-usb-windows-'))

test.after(() => {
  rmSync(moduleDir, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
})

function runWimlib(args) {
  const result = spawnSync(wimlib, args, { encoding: 'utf8' })
  assert.equal(result.status, 0, `wimlib ${args[0]} failed: ${result.stderr || result.stdout}`)
  return result
}

test('parseWindowsImageXml reads wimlib XML, entities, order, and sizes', () => {
  const xml = [
    '<WIM>',
    '<IMAGE INDEX="2"><NAME>Windows 11 Pro &amp; Edu</NAME>',
    '<TOTALBYTES>90015</TOTALBYTES><DESCRIPTION>Pro &#x26; Edu</DESCRIPTION></IMAGE>',
    '<IMAGE INDEX="1"><NAME>Windows 11 Home</NAME>',
    '<TOTALBYTES>40016</TOTALBYTES><DESCRIPTION>Home &lt;test&gt;</DESCRIPTION></IMAGE>',
    '</WIM>'
  ].join('')
  assert.deepEqual(mod.parseWindowsImageXml(xml, 'wim'), [
    { index: 1, name: 'Windows 11 Home', file: 'wim', description: 'Home <test>', size: 40016 },
    { index: 2, name: 'Windows 11 Pro & Edu', file: 'wim', description: 'Pro & Edu', size: 90015 }
  ])
  assert.deepEqual(
    mod.parseWindowsImageXml('<WIM><IMAGE INDEX="1"><NAME>Edition</NAME></IMAGE></WIM>', 'esd'),
    [{ index: 1, name: 'Edition', file: 'esd' }]
  )
})

test('parseWindowsImageXml skips invalid entries and rejects empty or unreadable XML', () => {
  const xml = [
    '<WIM>',
    '<IMAGE INDEX="0"><NAME>Zero</NAME></IMAGE>',
    '<IMAGE INDEX="1"><NAME>  </NAME></IMAGE>',
    '<IMAGE INDEX="3"><NAME>Valid</NAME></IMAGE>',
    '</WIM>'
  ].join('')
  assert.deepEqual(mod.parseWindowsImageXml(xml), [{ index: 3, name: 'Valid', file: 'wim' }])
  assert.throws(() => mod.parseWindowsImageXml('', 'wim'), /unreadable edition information/)
  assert.throws(() => mod.parseWindowsImageXml('<WIM></WIM>', 'wim'), /did not report any editions/)
})

test('listWindowsImages rejects empty and missing paths', async () => {
  await assert.rejects(() => mod.listWindowsImages(''), /Choose a Windows ISO file first/)
  await assert.rejects(() => mod.listWindowsImages(join(work, 'missing.iso')), /could not be found/)
})

test(
  'getUsbSupport runs the disk listing script without PowerShell errors',
  { skip: !isWindows ? 'Windows only' : false },
  async () => {
    const support = await mod.getUsbSupport(true)
    assert.equal(support.supported, true)
    assert.equal(support.error, undefined)
    assert.ok(Array.isArray(support.drives))
    for (const drive of support.drives) {
      assert.ok(Number.isInteger(drive.number))
      assert.ok(drive.busType)
      assert.ok(Array.isArray(drive.volumes))
    }
  }
)

test(
  'listWindowsImages lists real WIM editions from a mounted ISO without elevation',
  { skip: !isWindows ? 'Windows only' : false },
  async () => {
    const src1 = join(work, 'src1', 'Windows')
    const src2 = join(work, 'src2', 'Windows')
    mkdirSync(join(src1, 'System32'), { recursive: true })
    mkdirSync(join(src2, 'System32'), { recursive: true })
    writeFileSync(join(src1, 'hello.txt'), 'pulse home image')
    writeFileSync(join(src1, 'System32', 'home.bin'), Buffer.alloc(40000, 'h'))
    writeFileSync(join(src2, 'hello.txt'), 'pulse pro image')
    writeFileSync(join(src2, 'System32', 'pro.bin'), Buffer.alloc(90000, 'p'))

    const wim = join(work, 'install.wim')
    runWimlib(['capture', join(work, 'src1'), wim, 'Windows 11 Home', 'Windows 11 Home'])
    runWimlib(['append', join(work, 'src2'), wim, 'Windows 11 Pro', 'Windows 11 Pro'])

    const isoPath = join(work, 'windows-wim.iso')
    writeFileSync(
      isoPath,
      makeIso('WIN11_TEST', {
        BOOTMGR: Buffer.from('BM'),
        SOURCES: { 'SETUP.EXE': Buffer.from('MZ'), 'INSTALL.WIM': readFileSync(wim) }
      })
    )

    const images = await mod.listWindowsImages(isoPath)
    assert.deepEqual(images, [
      { index: 1, name: 'Windows 11 Home', file: 'wim', description: 'Windows 11 Home', size: 40016 },
      { index: 2, name: 'Windows 11 Pro', file: 'wim', description: 'Windows 11 Pro', size: 90015 }
    ])
    assert.deepEqual(await mod.listWindowsImages(isoPath), images)
  }
)

test(
  'listWindowsImages reads a solid install.esd and reports esd',
  { skip: !isWindows ? 'Windows only' : false },
  async () => {
    const src = join(work, 'esd-src', 'Windows')
    mkdirSync(join(src, 'System32'), { recursive: true })
    writeFileSync(join(src, 'hello.txt'), 'pulse home image')
    writeFileSync(join(src, 'System32', 'home.bin'), Buffer.alloc(40000, 'h'))
    const esd = join(work, 'install.esd')
    runWimlib(['capture', join(work, 'esd-src'), esd, 'Windows 11 Home', 'Windows 11 Home', '--solid'])

    const isoPath = join(work, 'windows-esd.iso')
    writeFileSync(
      isoPath,
      makeIso('WIN11_ESD_TEST', {
        SOURCES: { 'INSTALL.ESD': readFileSync(esd) }
      })
    )
    const images = await mod.listWindowsImages(isoPath)
    assert.deepEqual(images, [
      { index: 1, name: 'Windows 11 Home', file: 'esd', description: 'Windows 11 Home', size: 40016 }
    ])
  }
)

test(
  'USB writer scripts parse and clear removable disks before initializing',
  { skip: !isWindows ? 'Windows only' : false },
  () => {
    const source = readFileSync(join(repo, 'src', 'main', 'usb.ts'), 'utf8')
    const wrapperMatch = /const WRAPPER_SCRIPT = `([\s\S]*?)\n`/.exec(source)
    const writeMatch = /const WRITE_SCRIPT = String\.raw`([\s\S]*?)\n`/.exec(source)
    assert.ok(wrapperMatch, 'wrapper script was not found')
    assert.ok(writeMatch, 'write script was not found')
    const wrapper = wrapperMatch[1]
    const write = writeMatch[1]
    assert.match(wrapper, /Get-Process -Id \$elevatedId/)
    assert.match(write, /diskpart/)
    assert.match(write, /PartitionStyle -eq 'RAW'/)
    const dir = mkdtempSync(join(tmpdir(), 'pulse-ps-scripts-'))
    try {
      const wrapperPath = join(dir, 'wrapper.ps1')
      const writePath = join(dir, 'write.ps1')
      writeFileSync(wrapperPath, `\ufeff${wrapper}`, 'utf8')
      writeFileSync(writePath, `\ufeff${write}`, 'utf8')
      const quote = (value) => value.replace(/'/g, "''")
      const script = [
        '$t = $null; $e = $null',
        `foreach ($p in @('${quote(wrapperPath)}', '${quote(writePath)}')) {`,
        '  [void][System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$t, [ref]$e)',
        '  if ($e.Count -gt 0) { $e | ForEach-Object { Write-Output $_.Message }; exit 1 }',
        '}'
      ].join('; ')
      const parsed = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { encoding: 'utf8' }
      )
      assert.equal(parsed.status, 0, parsed.stderr || parsed.stdout)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

test(
  'listWindowsImages reports a friendly error when the ISO has no image',
  { skip: !isWindows ? 'Windows only' : false },
  async () => {
    const isoPath = join(work, 'no-install.iso')
    writeFileSync(isoPath, makeIso('NO_INSTALL', { README: { 'README.TXT': Buffer.from('hi') } }))
    await assert.rejects(
      () => mod.listWindowsImages(isoPath),
      /does not contain sources\\install\.wim or sources\\install\.esd/
    )
  }
)
