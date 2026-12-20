import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { join } from 'node:path'
import type {
  ImageChecksumResult,
  IsoInfo,
  MainEvent,
  UsbChecksumAlgorithm,
  UsbCreateInput,
  UsbDrive,
  UsbDriveVolume,
  UsbFileSystem,
  UsbJobPhase,
  UsbJobState,
  UsbPartitionScheme,
  UsbSupport,
  UsbTargetSystem,
  UsbWriteMode
} from '@shared/types'
import {
  isUsbTargetCombinationValid,
  sanitizeVolumeLabel,
  USB_CLUSTER_SIZES,
  USB_DEFAULT_LABEL,
  USB_FAT32_MAX_BYTES,
  USB_IMAGE_EXTENSION,
  USB_LABEL_LIMITS,
  usbPartitionMaxBytes,
  usbRequiredBytes
} from '@shared/usb'
import { inspectIso } from './iso'

type Emit = (event: MainEvent) => void

const TERMINAL: UsbJobPhase[] = ['done', 'error', 'canceled']
const isTerminal = (phase: UsbJobPhase): boolean => TERMINAL.includes(phase)
const CHECKSUM_ALGORITHMS: UsbChecksumAlgorithm[] = ['sha256', 'sha1', 'sha512', 'md5']

const jobs = new Map<string, UsbJobState>()
let activeJobId: string | null = null
let emitEvent: Emit | null = null
const speeds = new Map<string, { written: number; total: number; at: number }>()

export function setUsbEmitter(emit: Emit): void {
  emitEvent = emit
}

function emit(job: UsbJobState): void {
  emitEvent?.({ type: 'usb:job', job })
}

function toast(level: 'info' | 'success' | 'error', message: string): void {
  emitEvent?.({ type: 'toast', level, message })
}

const LIST_SCRIPT = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$out = @()
foreach ($d in @(Get-Disk | Where-Object { $_.BusType -eq 'USB' -and -not $_.IsSystem -and -not $_.IsBoot -and -not $_.IsOffline -and $_.Size -gt 0 })) {
  $pd = Get-PhysicalDisk -Number $d.Number -ErrorAction SilentlyContinue | Select-Object -First 1
  $media = ''
  if ($pd) { $media = [string]$pd.MediaType }
  $vols = @()
  foreach ($p in @(Get-Partition -DiskNumber $d.Number -ErrorAction SilentlyContinue)) {
    $v = Get-Volume -Partition $p -ErrorAction SilentlyContinue
    if ($v -and $v.DriveLetter) {
      $vols += [pscustomobject]@{ letter = [string]$v.DriveLetter; label = [string]$v.FileSystemLabel; fileSystem = [string]$v.FileSystem; size = [long]$v.Size }
    }
  }
  $out += [pscustomobject]@{ number = [int]$d.Number; model = [string]$d.FriendlyName; size = [long]$d.Size; serial = [string]$d.SerialNumber; partitionStyle = [string]$d.PartitionStyle; mediaType = $media; busType = [string]$d.BusType; volumes = @($vols) }
}
ConvertTo-Json -InputObject @($out) -Depth 6 -Compress
`

const WRAPPER_SCRIPT = `param([Parameter(Mandatory = $true)][string]$JobDir)
$ErrorActionPreference = 'Stop'
$statusPath = Join-Path $JobDir 'status.json'
$scriptPath = Join-Path $JobDir 'write.ps1'
$cancelPath = Join-Path $JobDir 'cancel'
function Write-Status([string]$phase, [string]$err) {
  $payload = [ordered]@{ phase = $phase; written = 0; total = 0; message = ''; error = $err; badBlocks = 0; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  $tmp = "$statusPath.tmp"
  [IO.File]::WriteAllText($tmp, ($payload | ConvertTo-Json -Compress), [Text.Encoding]::UTF8)
  Move-Item -LiteralPath $tmp -Destination $statusPath -Force
}
if (Test-Path -LiteralPath $cancelPath) {
  Write-Status 'canceled' ''
  exit 2
}
try {
  $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $scriptPath + '"'), '-JobDir', ('"' + $JobDir + '"'))
  $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -PassThru -Wait
  if (-not (Test-Path -LiteralPath $statusPath)) {
    if (Test-Path -LiteralPath $cancelPath) {
      Write-Status 'canceled' ''
      exit 2
    }
    Write-Status 'error' ("The elevated writer stopped with code " + $proc.ExitCode + ".")
  }
} catch {
  Write-Status 'error' ("Administrator permission was not granted or the writer could not start: " + $_.Exception.Message)
}
`

const WRITE_SCRIPT = `param([Parameter(Mandatory = $true)][string]$JobDir)
$ErrorActionPreference = 'Stop'
$statusPath = Join-Path $JobDir 'status.json'
$cancelPath = Join-Path $JobDir 'cancel'
$script:written = [long]0
$script:total = [long]0
$script:badBlocks = 0

function Write-Status([string]$p, [long]$w, [long]$t, [string]$msg, [string]$err, [int]$bad = -1) {
  $badCount = $script:badBlocks
  if ($bad -ge 0) { $badCount = $bad }
  $payload = [ordered]@{ phase = $p; written = $w; total = $t; message = $msg; error = $err; badBlocks = [int]$badCount; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  $tmp = "$statusPath.tmp"
  [IO.File]::WriteAllText($tmp, ($payload | ConvertTo-Json -Compress), [Text.Encoding]::UTF8)
  Move-Item -LiteralPath $tmp -Destination $statusPath -Force
}
function Test-Canceled { return (Test-Path -LiteralPath $cancelPath) }
function Stop-Canceled {
  if (Test-Canceled) { Write-Status 'canceled' $script:written $script:total '' ''; exit 2 }
}
function Fail([string]$message) {
  Write-Status 'error' $script:written $script:total '' $message
  exit 1
}
function Format-FsName([string]$fs) {
  if ($fs -eq 'fat32') { return 'FAT32' }
  if ($fs -eq 'ntfs') { return 'NTFS' }
  if ($fs -eq 'exfat') { return 'exFAT' }
  throw ('Unsupported file system: ' + $fs)
}
function Clear-UsbDisk {
  Get-Partition -DiskNumber $disk.Number -ErrorAction SilentlyContinue | Remove-Partition -Confirm:$false -ErrorAction SilentlyContinue
  Clear-Disk -Number $disk.Number -RemoveData -RemoveOEM -Confirm:$false -ErrorAction SilentlyContinue
  Update-HostStorageCache
  Start-Sleep -Milliseconds 350
  Stop-Canceled
}
function Test-BadBlocks([int]$passes) {
  $chunk = 4194304
  $scanTotal = [long]$disk.Size * [long]$passes
  $script:total = $scanTotal
  $script:written = 0
  $script:badBlocks = 0
  $buffer = [byte[]]::new($chunk)
  $device = "\\\\.\\PhysicalDrive" + $disk.Number
  for ($pass = 1; $pass -le $passes; $pass += 1) {
    $stream = [IO.FileStream]::new($device, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite, 4194304, [IO.FileOptions]::SequentialScan)
    try {
      $offset = [long]0
      $size = [long]$disk.Size
      $lastWrite = [DateTime]::MinValue
      while ($offset -lt $size) {
        Stop-Canceled
        $want = [int][Math]::Min([long]$chunk, $size - $offset)
        $read = 0
        $failed = $false
        try {
          $read = $stream.Read($buffer, 0, $want)
        } catch {
          $failed = $true
        }
        if ($failed -or $read -le 0) {
          $script:badBlocks += 1
          $offset += $want
          $script:written += $want
          try { $stream.Dispose() } catch { }
          $stream = [IO.FileStream]::new($device, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite, 4194304, [IO.FileOptions]::SequentialScan)
          if ($offset -lt $size) {
            try { [void]$stream.Seek($offset, [IO.SeekOrigin]::Begin) } catch { }
          }
        } else {
          $offset += $read
          $script:written += $read
        }
        if (([DateTime]::UtcNow - $lastWrite).TotalMilliseconds -ge 600) {
          Write-Status 'checking' $script:written $scanTotal ("Bad-block check, pass " + $pass + " of " + $passes) ''
          $lastWrite = [DateTime]::UtcNow
        }
      }
    } finally {
      try { $stream.Dispose() } catch { }
    }
  }
  $script:written = $scanTotal
  Write-Status 'checking' $script:written $scanTotal 'Bad-block check complete' ''
  if ($script:badBlocks -gt 0) {
    Fail ('Bad-block check found ' + $script:badBlocks + ' unreadable area(s). Use another USB drive.')
  }
}
function Copy-FileProgress([string]$srcPath, [string]$destPath) {
  $parent = Split-Path -Parent $destPath
  if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  $src = [IO.File]::Open($srcPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    $dst = [IO.File]::Create($destPath)
    try {
      $buffer = [byte[]]::new(4194304)
      $lastWrite = [DateTime]::MinValue
      while (($n = $src.Read($buffer, 0, $buffer.Length)) -gt 0) {
        Stop-Canceled
        $dst.Write($buffer, 0, $n)
        $script:written += $n
        if (([DateTime]::UtcNow - $lastWrite).TotalMilliseconds -ge 450) {
          Write-Status 'copying' $script:written $script:total ("Copying " + [IO.Path]::GetFileName($srcPath)) ''
          $lastWrite = [DateTime]::UtcNow
        }
      }
      $dst.Flush()
    } finally { $dst.Dispose() }
  } finally { $src.Dispose() }
}
function Add-Extras([string]$driveLetter) {
  if (-not [bool]$job.createExtras) { return }
  $root = $driveLetter + ":\\"
  $label = [string]$job.volumeLabel
  $icon = [string]$job.extrasIconPath
  $lines = @('[autorun]')
  if ($icon -and (Test-Path -LiteralPath $icon)) {
    Copy-Item -LiteralPath $icon -Destination (Join-Path $root 'pulse.ico') -Force
    $lines += 'icon=pulse.ico,0'
  }
  $lines += ('label=' + $label)
  $crlf = [string][char]13 + [string][char]10
  [IO.File]::WriteAllText((Join-Path $root 'autorun.inf'), (($lines -join $crlf) + $crlf), [Text.Encoding]::ASCII)
}

try {
  $job = Get-Content -Raw -LiteralPath (Join-Path $JobDir 'job.json') | ConvertFrom-Json
  $mode = [string]$job.mode
  $script:total = [long]$job.totalBytes
  if (Test-Canceled) { Write-Status 'canceled' 0 $script:total '' ''; exit 2 }
  $disk = Get-Disk -Number ([int]$job.diskNumber)
  if ($null -eq $disk) { Fail 'Disk not found.' }
  if ([string]$disk.BusType -ne 'USB') { Fail 'The selected disk is not connected over USB.' }
  if ($disk.IsSystem -or $disk.IsBoot) { Fail 'Refusing to write to a disk that holds the running system.' }
  if ($disk.IsReadOnly) { Fail 'The USB drive is read-only or write-protected.' }
  if ($job.serial -and ([string]$disk.SerialNumber) -ne [string]$job.serial) { Fail 'The USB drive changed since it was listed. Refresh the list and try again.' }
  if ([long]$disk.Size -lt [long]$job.requiredBytes) { Fail 'The USB drive is too small for this image.' }
  $passes = [int]$job.checkBadBlocks
  if ($passes -lt 0 -or $passes -gt 2) { $passes = 0 }

  if ($mode -eq 'raw') {
    Write-Status 'preparing' 0 $script:total 'Removing existing partitions' ''
    Clear-UsbDisk
    if ($passes -gt 0) { Test-BadBlocks $passes }
    Stop-Canceled
    Write-Status 'preparing' 0 $script:total 'Opening the image and USB drive' ''
    $src = [IO.File]::Open([string]$job.isoPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
      $script:total = [long]$src.Length
      $script:written = 0
      Write-Status 'writing' 0 $script:total '' ''
      $device = "\\\\.\\PhysicalDrive" + $disk.Number
      $dst = [IO.FileStream]::new($device, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::None, 4194304)
      try {
        $buffer = [byte[]]::new(4194304)
        $lastWrite = [DateTime]::MinValue
        while (($read = $src.Read($buffer, 0, $buffer.Length)) -gt 0) {
          Stop-Canceled
          $dst.Write($buffer, 0, $read)
          $script:written += $read
          if (([DateTime]::UtcNow - $lastWrite).TotalMilliseconds -ge 600) {
            Write-Status 'writing' $script:written $script:total '' ''
            $lastWrite = [DateTime]::UtcNow
          }
        }
        $dst.Flush()
      } finally { $dst.Dispose() }
    } finally { $src.Dispose() }
    Write-Status 'finalizing' $script:total $script:total 'Refreshing disk information' ''
    Update-HostStorageCache
    Start-Sleep -Milliseconds 900
    Write-Status 'done' $script:total $script:total '' ''
    exit 0
  }

  if ($mode -ne 'windows' -and $mode -ne 'extract' -and $mode -ne 'format') { Fail 'Unknown USB writing mode.' }

  Write-Status 'preparing' 0 $script:total 'Clearing the USB drive' ''
  Clear-UsbDisk
  if ($passes -gt 0) { Test-BadBlocks $passes }
  Stop-Canceled
  $script:written = 0
  $script:total = [long]$job.totalBytes

  $scheme = [string]$job.partitionScheme
  $target = [string]$job.targetSystem
  $fs = [string]$job.fileSystem
  $fsName = Format-FsName $fs
  $label = [string]$job.volumeLabel
  $cluster = [int]$job.clusterSize
  $quick = [bool]$job.quickFormat
  $reserve = 4194304
  if ($scheme -eq 'gpt') { $reserve = 16777216 }
  $usable = [long]$disk.Size - $reserve
  $maxPart = [long]([Math]::Floor($usable / 1MB) * 1MB)
  if ($fs -eq 'fat32' -and $maxPart -gt 34359738368) { $maxPart = [long]34359738368 }
  if ($maxPart -lt 1048576) { Fail 'The USB drive is too small.' }
  if ([long]$job.requiredBytes -gt $maxPart) {
    if ($fs -eq 'fat32' -and [long]$job.requiredBytes -gt 34359738368) {
      Fail 'This image needs more than the 32 GB FAT32 limit. Choose NTFS or exFAT, or switch to DD mode.'
    }
    Fail 'The USB drive is too small for this image.'
  }
  Write-Status 'preparing' 0 $script:total ("Initializing " + $scheme.ToUpper() + " partition table") ''
  if ($scheme -eq 'gpt') {
    Initialize-Disk -Number $disk.Number -PartitionStyle GPT -Confirm:$false | Out-Null
  } else {
    Initialize-Disk -Number $disk.Number -PartitionStyle MBR -Confirm:$false | Out-Null
  }
  $partArgs = @{ DiskNumber = $disk.Number; Size = $maxPart; AssignDriveLetter = $true }
  if ($scheme -eq 'mbr') { $partArgs['IsActive'] = $true }
  $part = New-Partition @partArgs
  $letter = [string]$part.DriveLetter
  if (-not $letter) {
    Start-Sleep -Milliseconds 800
    $part = Get-Partition -DiskNumber $disk.Number -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter } | Select-Object -First 1
    if ($part) { $letter = [string]$part.DriveLetter }
  }
  if (-not $letter) { Fail 'Windows did not assign a drive letter to the new partition.' }
  Stop-Canceled
  $modeText = 'full format'
  if ($quick) { $modeText = 'quick format' }
  Write-Status 'preparing' 0 $script:total ("Formatting " + $letter + ": as " + $fsName + " (" + $modeText + ")") ''
  $formatArgs = @{ DriveLetter = $letter; FileSystem = $fsName; NewFileSystemLabel = $label; Confirm = $false; Force = $true }
  if (-not $quick) { $formatArgs['Full'] = $true }
  if ($cluster -gt 0) { $formatArgs['AllocationUnitSize'] = $cluster }
  Format-Volume @formatArgs | Out-Null
  Stop-Canceled
  $root = $letter + ":\\"
  $ready = $false
  for ($attempt = 0; $attempt -lt 20; $attempt += 1) {
    if (Test-Path -LiteralPath $root) { $ready = $true; break }
    Start-Sleep -Milliseconds 250
  }
  if (-not $ready) { Fail 'Windows did not mount the formatted USB volume.' }
  Stop-Canceled

  if ($mode -eq 'format') {
    Add-Extras $letter
    Write-Status 'finalizing' 0 0 'Flushing and refreshing disks' ''
    Write-VolumeCache -DriveLetter $letter -ErrorAction SilentlyContinue
    Update-HostStorageCache
    Start-Sleep -Milliseconds 500
    Write-Status 'done' 0 0 'Drive formatted' ''
    exit 0
  }

  $image = $null
  try {
    if (-not (Test-Path -LiteralPath ([string]$job.isoPath))) { Fail 'The image file could not be found.' }
    $image = Mount-DiskImage -ImagePath ([string]$job.isoPath) -PassThru
    $vol = $null
    for ($attempt = 0; $attempt -lt 20 -and -not $vol; $attempt += 1) {
      Start-Sleep -Milliseconds 250
      $vol = Get-DiskImage -ImagePath ([string]$job.isoPath) -ErrorAction SilentlyContinue | Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter } | Select-Object -First 1
    }
    if (-not $vol) { throw 'Windows could not mount the image file.' }
    $source = [string]$vol.DriveLetter + ":\\"
    $target = $root
    $files = @(Get-ChildItem -LiteralPath $source -Recurse -File -Force)
    $script:total = [long]0
    foreach ($f in $files) { $script:total += [long]$f.Length }
    if ($script:total -le 0) { throw 'The mounted image contains no files.' }
    $script:written = 0
    $windowsImage = ($mode -eq 'windows')
    $wimRel = 'sources\\install.wim'
    $esdRel = 'sources\\install.esd'
    if ($fs -eq 'fat32') {
      foreach ($f in $files) {
        $rel = $f.FullName.Substring($source.Length)
        if ($windowsImage -and ($rel -ieq $wimRel -or $rel -ieq $esdRel)) { continue }
        if ([long]$f.Length -ge 4294967296) {
          throw ('This image contains a file larger than 4 GB (' + $rel + '). Choose NTFS or exFAT, or use DD mode.')
        }
      }
    }
    Write-Status 'copying' 0 $script:total 'Copying files from the image' ''
    $lastCopyReport = [DateTime]::MinValue
    foreach ($f in $files) {
      Stop-Canceled
      $rel = $f.FullName.Substring($source.Length)
      if ($windowsImage -and ($rel -ieq $wimRel -or $rel -ieq $esdRel)) { continue }
      $dest = Join-Path $target $rel
      Copy-FileProgress $f.FullName $dest
      if (([DateTime]::UtcNow - $lastCopyReport).TotalMilliseconds -ge 600) {
        Write-Status 'copying' $script:written $script:total '' ''
        $lastCopyReport = [DateTime]::UtcNow
      }
    }
    if ($windowsImage) {
      $sourcesDest = Join-Path $target 'sources'
      if (-not (Test-Path -LiteralPath $sourcesDest)) { New-Item -ItemType Directory -Path $sourcesDest -Force | Out-Null }
      $wim = Join-Path $source $wimRel
      $esd = Join-Path $source $esdRel
      if (Test-Path -LiteralPath $wim) {
        $wimInfo = Get-Item -LiteralPath $wim
        $wimDest = Join-Path $sourcesDest 'install.wim'
        if ($fs -eq 'fat32' -and [long]$wimInfo.Length -ge 4294967296) {
          Write-Status 'splitting' $script:written $script:total 'Splitting install.wim into parts under 4 GB' ''
          $swm = Join-Path $sourcesDest 'install.swm'
          $dism = Join-Path $env:SystemRoot 'System32\\Dism.exe'
          & $dism /English /Quiet /Split-Image ('/ImageFile:' + $wim) ('/SWMFile:' + $swm) /FileSize:3800 | Out-Null
          if ($LASTEXITCODE -ne 0) { throw ('DISM could not split install.wim (exit code ' + $LASTEXITCODE + ').') }
          $script:written += [long]$wimInfo.Length
        } else {
          Write-Status 'copying' $script:written $script:total 'Copying install.wim' ''
          Copy-FileProgress $wim $wimDest
        }
      } elseif (Test-Path -LiteralPath $esd) {
        $esdInfo = Get-Item -LiteralPath $esd
        if ($fs -eq 'fat32' -and [long]$esdInfo.Length -ge 4294967296) {
          throw 'This install.esd is 4 GB or larger and cannot be split for FAT32. Choose NTFS or exFAT with BIOS target, or use Microsoft Media Creation Tool or Rufus.'
        }
        Write-Status 'copying' $script:written $script:total 'Copying install.esd' ''
        Copy-FileProgress $esd (Join-Path $sourcesDest 'install.esd')
      }
    }
    if ($script:written -gt $script:total) { $script:written = $script:total }
    Stop-Canceled
    Add-Extras $letter
    Write-Status 'finalizing' $script:written $script:total 'Flushing and refreshing disks' ''
    Write-VolumeCache -DriveLetter $letter -ErrorAction SilentlyContinue
    Update-HostStorageCache
    Start-Sleep -Milliseconds 900
    Write-Status 'done' $script:written $script:total '' ''
    exit 0
  } finally {
    if ($image) { Dismount-DiskImage -ImagePath ([string]$job.isoPath) -ErrorAction SilentlyContinue | Out-Null }
  }
} catch {
  Fail $_.Exception.Message
}
`

function runPowerShell(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true }
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = (error: Error | null, value: string): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    timer = setTimeout(() => {
      child.kill()
      finish(new Error('Windows did not answer the disk request in time.'), '')
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (err) => finish(err, ''))
    child.on('close', (code) => {
      if (code !== 0) {
        const detail = stderr.trim().split(/\r?\n/).pop() || `PowerShell exited with code ${code}.`
        finish(new Error(detail), '')
        return
      }
      finish(null, stdout)
    })
  })
}

function isUsbHdd(drive: UsbDrive): boolean {
  const media = (drive.mediaType || '').toUpperCase()
  return media === 'HDD' || media === 'SSD'
}

async function readUsbDrives(): Promise<UsbDrive[]> {
  const raw = await runPowerShell(LIST_SCRIPT, 20000)
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end < start) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return []
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : []
  const drives: UsbDrive[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    const volumesRaw = Array.isArray(value.volumes)
      ? value.volumes
      : value.volumes && typeof value.volumes === 'object'
        ? [value.volumes]
        : []
    const volumes: UsbDriveVolume[] = []
    for (const volume of volumesRaw) {
      if (!volume || typeof volume !== 'object') continue
      const v = volume as Record<string, unknown>
      if (typeof v.letter !== 'string' || !v.letter) continue
      volumes.push({
        letter: v.letter,
        label: typeof v.label === 'string' ? v.label : '',
        fileSystem: typeof v.fileSystem === 'string' ? v.fileSystem : '',
        size: Number(v.size) || 0
      })
    }
    drives.push({
      number: Number(value.number) || 0,
      model: typeof value.model === 'string' ? value.model : 'USB drive',
      size: Number(value.size) || 0,
      serial: typeof value.serial === 'string' ? value.serial : '',
      partitionStyle: typeof value.partitionStyle === 'string' ? value.partitionStyle : '',
      mediaType: typeof value.mediaType === 'string' ? value.mediaType : '',
      busType: typeof value.busType === 'string' ? value.busType : 'USB',
      volumes
    })
  }
  return drives
}

/**
 * List USB drives. System and boot disks are never returned. When includeHdd
 * is false, USB hard drives and SSDs are hidden like Rufus hides them until
 * "Show USB hard drives" is enabled.
 */
export async function listUsbDrives(includeHdd = false): Promise<UsbDrive[]> {
  const drives = await readUsbDrives()
  return includeHdd ? drives : drives.filter((drive) => !isUsbHdd(drive))
}

export async function getUsbSupport(includeHdd = false): Promise<UsbSupport> {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      platform: process.platform,
      reason: 'Writing bootable USB drives is currently available on Windows only.',
      drives: []
    }
  }
  try {
    const all = await readUsbDrives()
    const drives = includeHdd ? all : all.filter((drive) => !isUsbHdd(drive))
    return {
      supported: true,
      platform: process.platform,
      drives,
      hiddenHdd: all.length - drives.length
    }
  } catch (err) {
    return {
      supported: true,
      platform: process.platform,
      error: err instanceof Error ? err.message : String(err),
      drives: []
    }
  }
}

/** Calculate a digest for an image file without loading it all into memory. */
export async function computeImageChecksum(
  filePath: string,
  algorithm: UsbChecksumAlgorithm
): Promise<ImageChecksumResult> {
  const target = (filePath || '').trim()
  if (!target) throw new Error('Choose an image file first.')
  if (!CHECKSUM_ALGORITHMS.includes(algorithm)) throw new Error('Choose a supported checksum algorithm.')
  const info = await fs.stat(target).catch(() => null)
  if (!info?.isFile()) throw new Error('The image file could not be found. It may have been moved or deleted.')
  const started = Date.now()
  const hash = createHash(algorithm)
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(target)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', (err) => reject(err))
    stream.on('end', () => resolve())
  })
  return {
    algorithm,
    digest: hash.digest('hex'),
    size: info.size,
    elapsedMs: Date.now() - started
  }
}

const STATUS_PHASES: UsbJobPhase[] = [
  'waiting',
  'checking',
  'preparing',
  'writing',
  'copying',
  'splitting',
  'finalizing',
  'done',
  'error',
  'canceled'
]

interface StatusFile {
  phase?: string
  written?: number
  total?: number
  message?: string
  error?: string
  badBlocks?: number
}

function parseStatus(raw: string): StatusFile | null {
  try {
    const value = JSON.parse(raw) as StatusFile
    if (!value || typeof value !== 'object') return null
    if (!value.phase || !STATUS_PHASES.includes(value.phase as UsbJobPhase)) return null
    return value
  } catch {
    return null
  }
}

function updateJobFromStatus(job: UsbJobState, status: StatusFile): boolean {
  let changed = false
  const phase = status.phase as UsbJobPhase
  const previousPhase = job.phase
  if (job.phase !== phase) {
    job.phase = phase
    changed = true
  }
  const written = Math.max(0, Number(status.written) || 0)
  const reportedTotal = Math.max(0, Number(status.total) || 0)
  const total = reportedTotal
  const totalChanged = job.total !== total
  if (totalChanged) {
    job.total = total
    changed = true
  }
  const clamped = job.total > 0 ? Math.min(written, job.total) : written
  if (job.written !== clamped) {
    job.written = clamped
    changed = true
  }
  const message = typeof status.message === 'string' && status.message ? status.message : undefined
  if (job.message !== message) {
    job.message = message
    changed = true
  }
  const error = typeof status.error === 'string' && status.error ? status.error : undefined
  if (job.error !== error) {
    job.error = error
    changed = true
  }
  const badBlocks = Number(status.badBlocks)
  if (Number.isFinite(badBlocks) && badBlocks >= 0 && job.badBlocks !== badBlocks) {
    job.badBlocks = badBlocks
    changed = true
  }
  const now = Date.now()
  const previous = speeds.get(job.id)
  if (isTerminal(phase)) {
    job.speed = 0
  } else if (!previous || previousPhase !== phase || totalChanged || now <= previous.at) {
    job.speed = 0
    speeds.set(job.id, { written: job.written, total: job.total, at: now })
  } else {
    const delta = Math.max(0, job.written - previous.written)
    const instant = delta > 0 ? (delta * 1000) / (now - previous.at) : 0
    job.speed = job.speed * 0.55 + instant * 0.45
    speeds.set(job.id, { written: job.written, total: job.total, at: now })
  }
  if (isTerminal(phase)) {
    job.finishedAt = job.finishedAt || now
    job.speed = 0
  }
  return changed
}

function readStatus(dir: string): Promise<StatusFile | null> {
  return fs
    .readFile(join(dir, 'status.json'), 'utf8')
    .then(parseStatus)
    .catch(() => null)
}

function pickEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  label: string
): T {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
  throw new Error(`Choose a valid ${label}.`)
}

interface PreparedOptions {
  partitionScheme?: UsbPartitionScheme
  targetSystem?: UsbTargetSystem
  fileSystem?: UsbFileSystem
  clusterSize: number
  volumeLabel?: string
  quickFormat: boolean
  checkBadBlocks: 0 | 1 | 2
  createExtras: boolean
}

interface PreparedJob {
  iso?: IsoInfo
  mode: UsbWriteMode
  drive: UsbDrive
  requiredBytes: number
  totalBytes: number
  options: PreparedOptions
}

function prepareLayoutOptions(
  input: UsbCreateInput,
  mode: UsbWriteMode
): PreparedOptions {
  const checkRaw = input.checkBadBlocks
  if (checkRaw !== undefined && checkRaw !== 0 && checkRaw !== 1 && checkRaw !== 2) {
    throw new Error('Choose a valid bad-block check option.')
  }
  const checkBadBlocks: 0 | 1 | 2 = checkRaw === 1 || checkRaw === 2 ? checkRaw : 0

  if (mode === 'raw') {
    return {
      clusterSize: 0,
      quickFormat: false,
      checkBadBlocks,
      createExtras: false
    }
  }

  const partitionScheme = pickEnum<UsbPartitionScheme>(
    input.partitionScheme,
    ['mbr', 'gpt'],
    'mbr',
    'partition scheme'
  )
  const targetSystem = pickEnum<UsbTargetSystem>(
    input.targetSystem,
    ['bios', 'uefi'],
    'bios',
    'target system'
  )
  const fileSystem = pickEnum<UsbFileSystem>(
    input.fileSystem,
    ['fat32', 'ntfs', 'exfat'],
    'fat32',
    'file system'
  )
  if (!isUsbTargetCombinationValid(partitionScheme, targetSystem, fileSystem, mode)) {
    if (targetSystem === 'bios' && partitionScheme !== 'mbr') {
      throw new Error('The GPT partition scheme requires the UEFI target system.')
    }
    throw new Error('UEFI extraction requires the FAT32 file system. Choose FAT32, or use BIOS with NTFS or exFAT.')
  }

  const rawCluster = Number(input.clusterSize) || 0
  if (!Number.isInteger(rawCluster) || rawCluster < 0) {
    throw new Error('Choose a valid cluster size.')
  }
  if (rawCluster > 0 && !USB_CLUSTER_SIZES[fileSystem].includes(rawCluster)) {
    throw new Error(`That cluster size is not supported by ${fileSystem.toUpperCase()}.`)
  }

  const cleanedLabel = sanitizeVolumeLabel(String(input.volumeLabel ?? ''))
  if (cleanedLabel.length > USB_LABEL_LIMITS[fileSystem]) {
    throw new Error(
      `Volume labels for ${fileSystem.toUpperCase()} can be at most ${USB_LABEL_LIMITS[fileSystem]} characters.`
    )
  }
  const volumeLabel = cleanedLabel || USB_DEFAULT_LABEL

  return {
    partitionScheme,
    targetSystem,
    fileSystem,
    clusterSize: rawCluster,
    volumeLabel,
    quickFormat: input.quickFormat !== false,
    checkBadBlocks,
    createExtras: input.createExtras === true
  }
}

/** Inspect an image and validate that the chosen disk and options are safe. */
async function prepareJob(input: UsbCreateInput): Promise<PreparedJob> {
  if (!input || typeof input !== 'object') throw new Error('Choose an image and a USB drive.')
  if (!Number.isSafeInteger(input.diskNumber) || input.diskNumber < 0) {
    throw new Error('Choose a USB drive.')
  }
  const requested = pickEnum<'auto' | UsbWriteMode>(
    input.mode ?? 'auto',
    ['auto', 'raw', 'windows', 'extract', 'format'],
    'auto',
    'write mode'
  )
  if (process.platform !== 'win32') {
    throw new Error('Writing bootable USB drives is currently available on Windows only.')
  }
  const drives = await listUsbDrives(true)
  const drive = drives.find((candidate) => candidate.number === input.diskNumber)
  if (!drive) throw new Error('That USB drive is no longer connected. Refresh the drive list.')
  if (input.serial && drive.serial && input.serial !== drive.serial) {
    throw new Error('The USB drive changed since it was listed. Refresh the list and try again.')
  }

  if (requested === 'format') {
    return {
      mode: 'format',
      drive,
      requiredBytes: 0,
      totalBytes: 0,
      options: prepareLayoutOptions(input, 'format')
    }
  }

  const isoPath = (input.isoPath || '').trim()
  if (!isoPath) throw new Error('Choose an ISO or disk image first.')
  const iso = await inspectIso(isoPath)
  if (!USB_IMAGE_EXTENSION.test(iso.name)) {
    throw new Error('Choose an ISO or disk image file (.iso, .img, .raw, .dd or .bin).')
  }

  let mode: UsbWriteMode
  if (requested === 'auto') {
    mode = iso.isWindows && iso.mediaKind === 'iso' ? 'windows' : 'raw'
  } else {
    mode = requested
  }
  if (mode === 'windows' && (!iso.isWindows || iso.mediaKind !== 'iso')) {
    throw new Error('Windows install mode is only for Windows installation ISOs. Choose Automatic or DD mode for this image.')
  }
  if (mode === 'extract') {
    if (iso.mediaKind !== 'iso') {
      throw new Error('Copy ISO mode only works with ISO 9660 images. Use DD mode for raw disk images.')
    }
    if (iso.isWindows) {
      throw new Error('Use Windows install mode for Windows ISOs.')
    }
  }

  const options = prepareLayoutOptions(input, mode)
  const requiredBytes = usbRequiredBytes(iso, mode)
  if (drive.size < requiredBytes) {
    throw new Error('The USB drive is too small for this image.')
  }
  if (mode !== 'raw') {
    const partitionBytes = usbPartitionMaxBytes(options.fileSystem!, options.partitionScheme!, drive.size)
    if (partitionBytes < requiredBytes) {
      if (options.fileSystem === 'fat32' && requiredBytes > USB_FAT32_MAX_BYTES) {
        throw new Error(
          'This image needs more than the 32 GB FAT32 limit. Choose NTFS or exFAT with the BIOS target, or use DD mode.'
        )
      }
      throw new Error('The USB drive is too small for this image.')
    }
  }
  return {
    iso,
    mode,
    drive,
    requiredBytes,
    totalBytes: iso.size,
    options
  }
}

async function findExtrasIcon(): Promise<string | undefined> {
  const candidates = [
    join(process.resourcesPath || '', 'icon.ico'),
    join(app.getAppPath(), 'resources', 'icon.ico'),
    join(process.cwd(), 'resources', 'icon.ico')
  ]
  for (const candidate of candidates) {
    try {
      const info = await fs.stat(candidate)
      if (info.isFile()) return candidate
    } catch {
      // try the next location
    }
  }
  return undefined
}

export async function startUsbJob(input: UsbCreateInput): Promise<UsbJobState> {
  if (activeJobId && !isTerminal(jobs.get(activeJobId)?.phase || 'done')) {
    throw new Error('Another USB write is already running. Wait for it to finish or cancel it first.')
  }
  const prepared = await prepareJob(input)
  const id = randomUUID()
  const dir = join(app.getPath('userData'), 'usb-jobs', id)
  await fs.mkdir(dir, { recursive: true })
  const extrasIconPath = prepared.options.createExtras ? await findExtrasIcon() : undefined
  const jobFile = {
    id,
    isoPath: prepared.iso?.path || '',
    isoName: prepared.iso?.name || '',
    mode: prepared.mode,
    diskNumber: prepared.drive.number,
    serial: prepared.drive.serial,
    totalBytes: prepared.totalBytes,
    requiredBytes: prepared.requiredBytes,
    partitionScheme: prepared.options.partitionScheme,
    targetSystem: prepared.options.targetSystem,
    fileSystem: prepared.options.fileSystem,
    clusterSize: prepared.options.clusterSize,
    volumeLabel: prepared.options.volumeLabel,
    quickFormat: prepared.options.quickFormat,
    checkBadBlocks: prepared.options.checkBadBlocks,
    createExtras: prepared.options.createExtras,
    extrasIconPath: extrasIconPath || ''
  }
  await fs.writeFile(join(dir, 'job.json'), JSON.stringify(jobFile), 'utf8')
  await fs.writeFile(join(dir, 'wrapper.ps1'), `\ufeff${WRAPPER_SCRIPT}`, 'utf8')
  await fs.writeFile(join(dir, 'write.ps1'), `\ufeff${WRITE_SCRIPT}`, 'utf8')

  const layout = prepared.mode === 'raw' ? undefined : prepared.options
  const job: UsbJobState = {
    id,
    phase: 'waiting',
    mode: prepared.mode,
    isoPath: prepared.iso?.path || '',
    isoName: prepared.iso?.name || '',
    isoSize: prepared.iso?.size || 0,
    diskNumber: prepared.drive.number,
    driveLabel: prepared.drive.model,
    written: 0,
    total: prepared.totalBytes,
    speed: 0,
    startedAt: Date.now(),
    partitionScheme: layout?.partitionScheme,
    targetSystem: layout?.targetSystem,
    fileSystem: layout?.fileSystem,
    volumeLabel: layout?.volumeLabel,
    badBlocks: 0
  }
  jobs.set(id, job)
  activeJobId = id
  emit({ ...job })

  const dirStatus = join(dir, 'status.json')
  let interval: NodeJS.Timeout | undefined
  let finalized = false

  const finish = (): void => {
    if (finalized) return
    finalized = true
    if (interval) clearInterval(interval)
    if (activeJobId === id) activeJobId = null
    emit({ ...job })
    if (job.phase === 'done') {
      toast(
        'success',
        job.mode === 'format' ? 'The USB drive was formatted.' : 'The bootable USB drive is ready.'
      )
    } else if (job.phase === 'error') {
      toast('error', job.error || 'The USB writer failed.')
    }
  }

  const poll = (): void => {
    if (finalized) return
    void fs
      .readFile(dirStatus, 'utf8')
      .then((raw) => {
        if (finalized) return
        const status = parseStatus(raw)
        if (!status) return
        const changed = updateJobFromStatus(job, status)
        if (isTerminal(job.phase)) finish()
        else if (changed) emit({ ...job })
      })
      .catch(() => undefined)
  }

  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(dir, 'wrapper.ps1'),
      '-JobDir',
      dir
    ],
    { windowsHide: true, stdio: 'ignore' }
  )
  interval = setInterval(poll, 550)
  child.on('error', (err) => {
    if (finalized) return
    job.phase = 'error'
    job.error = err.message || 'The USB writer could not start.'
    job.finishedAt = Date.now()
    job.speed = 0
    finish()
  })
  child.on('close', () => {
    if (finalized) return
    void readStatus(dir).then((status) => {
      if (finalized) return
      if (status) updateJobFromStatus(job, status)
      if (!isTerminal(job.phase)) {
        job.phase = 'error'
        job.error =
          job.error ||
          (status
            ? 'The USB writer stopped before finishing.'
            : 'The USB writer exited before reporting progress. Administrator permission may have been denied.')
        job.finishedAt = Date.now()
        job.speed = 0
      }
      finish()
    })
  })

  return { ...job }
}

export function getUsbJob(id: string): UsbJobState | null {
  const job = jobs.get(id)
  return job ? { ...job } : null
}

export async function cancelUsbJob(id: string): Promise<void> {
  const job = jobs.get(id)
  if (!job || isTerminal(job.phase)) return
  const dir = join(app.getPath('userData'), 'usb-jobs', id)
  await fs.writeFile(join(dir, 'cancel'), '1', 'utf8').catch(() => undefined)
}
