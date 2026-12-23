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
  UsbWindowsImage,
  UsbWindowsLookupInput,
  UsbWindowsLookupResult,
  UsbWriteMode
} from '@shared/types'
import {
  computeUsbLayout,
  isUsbTargetCombinationValid,
  needsUefiNtfsPartition,
  requiresUefiNtfs,
  sanitizeVolumeLabel,
  USB_CLUSTER_SIZES,
  USB_DEFAULT_LABEL,
  USB_FAT32_MAX_BYTES,
  USB_IMAGE_EXTENSION,
  USB_LABEL_LIMITS,
  USB_PERSISTENCE_MAX_MB,
  USB_PERSISTENCE_MIN_MB,
  USB_UEFI_NTFS_SHA256,
  USB_UEFI_NTFS_SIZE,
  WINDOWS_LOOKUP_ARCHES,
  WINDOWS_LOOKUP_EDITIONS_BY_VERSION,
  WINDOWS_LOOKUP_LANGUAGES,
  WINDOWS_LOOKUP_VERSIONS,
  usbMinimumDriveBytes,
  usbRequiredBytes,
  type UsbLayout
} from '@shared/usb'
import { inspectIso } from './iso'

type Emit = (event: MainEvent) => void

const TERMINAL: UsbJobPhase[] = ['done', 'error', 'canceled']
const isTerminal = (phase: UsbJobPhase): boolean => TERMINAL.includes(phase)
const CHECKSUM_ALGORITHMS: UsbChecksumAlgorithm[] = ['sha256', 'sha1', 'sha512', 'md5']
const WINDOWS_IMAGE_CACHE_TTL = 5 * 60 * 1000
const WIMLIB_READ_TIMEOUT = 120000
const FIDO_LOOKUP_TIMEOUT = 50000
const FIDO_LOOKUP_ATTEMPTS = 3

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
  $pd = Get-PhysicalDisk -DeviceNumber $d.Number -ErrorAction SilentlyContinue | Select-Object -First 1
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

﻿const WRITE_SCRIPT = String.raw`param([Parameter(Mandatory = $true)][string]$JobDir)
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
  $device = "\\.\PhysicalDrive" + $disk.Number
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
function Write-RawImage([long]$offset, [long]$maxSize, [string]$sourcePath) {
  if (-not (Test-Path -LiteralPath $sourcePath)) { throw ('Required helper file is missing: ' + $sourcePath) }
  $sector = [long]$disk.LogicalSectorSize
  if ($sector -le 0) { $sector = 512 }
  $src = [IO.File]::Open($sourcePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  $dst = $null
  try {
    $srcLen = [long]$src.Length
    if ($maxSize -gt 0 -and $srcLen -gt $maxSize) { throw ('A raw image is larger than its partition: ' + $sourcePath) }
    $aligned = $srcLen
    $rem = $aligned % $sector
    if ($rem -ne 0) { $aligned += ($sector - $rem) }
    if ($maxSize -gt 0 -and $aligned -gt $maxSize) { $aligned = $srcLen }
    $device = "\\.\PhysicalDrive" + $disk.Number
    $dst = [IO.FileStream]::new($device, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite, 4194304)
    [void]$dst.Seek($offset, [IO.SeekOrigin]::Begin)
    $buffer = [byte[]]::new(4194304)
    $done = [long]0
    while ($done -lt $aligned) {
      Stop-Canceled
      $want = [int][Math]::Min([long]$buffer.Length, $aligned - $done)
      if ($done -lt $srcLen) {
        $toRead = [int][Math]::Min([long]$want, $srcLen - $done)
        $read = $src.Read($buffer, 0, $toRead)
        if ($read -le 0) { throw 'Unexpected end of a raw image file.' }
        if ($read -lt $want) { [Array]::Clear($buffer, $read, $want - $read) }
      } else {
        [Array]::Clear($buffer, 0, $want)
      }
      $dst.Write($buffer, 0, $want)
      $done += $want
    }
    $dst.Flush($true)
  } finally {
    if ($dst) { $dst.Dispose() }
    $src.Dispose()
  }
}
function Replace-InTokenData([string]$file, [string]$token, [string]$find, [string]$repl) {
  if (-not $file -or -not $token -or -not $find) { return $false }
  if ($find -ceq $repl) { return $false }
  if (-not (Test-Path -LiteralPath $file)) { return $false }
  try {
    $bytes = [IO.File]::ReadAllBytes($file)
    if ($bytes.Length -eq 0) { return $false }
    $encoding = $null
    $skip = 0
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
      $encoding = New-Object System.Text.UTF8Encoding($true)
      $skip = 3
    } elseif ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) {
      $encoding = New-Object System.Text.UnicodeEncoding($false, $true)
      $skip = 2
    } else {
      $encoding = New-Object System.Text.UTF8Encoding($false)
    }
    $text = $encoding.GetString($bytes, $skip, $bytes.Length - $skip)
    $lines = $text.Split([char]10)
    $pattern = '^(?<pre>[ \t]*)(?<tok>' + [regex]::Escape($token) + ')(?<ws>[ \t]+)(?<rest>.*)$'
    $changed = $false
    $out = New-Object System.Collections.Generic.List[string]
    foreach ($rawLine in $lines) {
      $line = $rawLine.Replace([string][char]13, '')
      $m = [regex]::Match($line, $pattern, [Text.RegularExpressions.RegexOptions]::IgnoreCase)
      if (-not $m.Success) { $out.Add($line); continue }
      $rest = $m.Groups['rest'].Value
      $idx = 0
      $count = 0
      $sb = New-Object System.Text.StringBuilder
      while ($count -lt 4) {
        $pos = $rest.IndexOf($find, $idx, [StringComparison]::Ordinal)
        if ($pos -lt 0) { break }
        [void]$sb.Append($rest.Substring($idx, $pos - $idx))
        [void]$sb.Append($repl)
        $idx = $pos + $find.Length
        $count += 1
      }
      if ($count -eq 0) { $out.Add($line); continue }
      [void]$sb.Append($rest.Substring($idx))
      $out.Add($m.Groups['pre'].Value + $m.Groups['tok'].Value + $m.Groups['ws'].Value + $sb.ToString())
      $changed = $true
    }
    if (-not $changed) { return $false }
    [IO.File]::WriteAllText($file, ($out -join [string][char]10), $encoding)
    return $true
  } catch {
    return $false
  }
}
function Invoke-FixConfig([string]$path, [string]$rel) {
  $base = [IO.Path]::GetFileName($rel)
  $baseLower = $base.ToLowerInvariant()
  $dir = [IO.Path]::GetDirectoryName($rel)
  if (-not $dir) { $dir = '' }
  $syslinuxNames = @('isolinux.cfg', 'syslinux.cfg', 'extlinux.conf', 'txt.cfg', 'live.cfg')
  $isSyslinux = ($syslinuxNames -contains $baseLower)
  $isCfg = $baseLower.EndsWith('.cfg') -or $isSyslinux
  $isGrub = (@('grub.cfg', 'loopback.cfg') -contains $baseLower)
  $isMenu = ($baseLower -eq 'menu.cfg')
  $isConf = ($dir -ieq 'loader\entries') -and $baseLower.EndsWith('.conf') -and $base.Length -gt 4
  if (-not ($isCfg -or $isConf -or $isGrub -or $isMenu -or $isSyslinux)) { return }
  $appendToken = 'append'
  if ($isGrub) { $appendToken = 'linux' }
  if ($persistenceOn -and ($isGrub -or $isMenu -or $isSyslinux)) {
    if (Replace-InTokenData $path $appendToken 'file=/cdrom/preseed' 'persistent file=/cdrom/preseed') {
      if ($isGrub) { [void](Replace-InTokenData $path 'linux' 'maybe-ubiquity' '') }
    } elseif (Replace-InTokenData $path $appendToken 'boot=casper' 'boot=casper persistent') {
    } elseif (Replace-InTokenData $path 'linux' '/casper/vmlinuz' '/casper/vmlinuz persistent') {
    } elseif (Replace-InTokenData $path 'kernel' '/casper/vmlinuz' '/casper/vmlinuz persistent') {
    } elseif (Replace-InTokenData $path $appendToken 'boot=live' 'boot=live persistence') {
    }
  }
  if ($isCfg -or $isConf) {
    $isoLabel = ([string]$job.isoLabel) -replace ' ', '\x20'
    $usbLabel = ([string]$job.volumeLabel) -replace ' ', '\x20'
    if ($isoLabel -and $usbLabel) {
      $tokens = @('options', 'append', 'linux', 'linuxefi', '$linux', 'search', 'for')
      foreach ($t in $tokens) {
        [void](Replace-InTokenData $path $t $isoLabel $usbLabel)
      }
      if ([bool]$job.rh8Derivative -and ([string]$job.isoPath -notmatch '(?i)netinst')) {
        foreach ($t in $tokens) {
          [void](Replace-InTokenData $path $t 'inst.stage2' 'inst.repo')
        }
      }
    }
  }
  if ($isGrub) {
    $isoRaw = [string]$job.isoLabel
    $usbRaw = [string]$job.volumeLabel
    if ($isoRaw -and $usbRaw) {
      [void](Replace-InTokenData $path 'set' ('cd9660:/dev/iso9660/' + $isoRaw) ('msdosfs:/dev/msdosfs/' + $usbRaw))
    }
  }
  if ($isSyslinux -and $dir -ieq 'efi\boot' -and $baseLower -eq 'isolinux.cfg') {
    $sibling = Join-Path (Split-Path -Parent $path) 'syslinux.cfg'
    if (-not (Test-Path -LiteralPath $sibling)) { Copy-Item -LiteralPath $path -Destination $sibling -Force }
  }
}
function Add-Extras([string]$driveLetter) {
  if (-not [bool]$job.createExtras) { return }
  $root = $driveLetter + ":\"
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
      $device = "\\.\PhysicalDrive" + $disk.Number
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

  if ($mode -ne 'windows' -and $mode -ne 'extract' -and $mode -ne 'wtg' -and $mode -ne 'format') { Fail 'Unknown USB writing mode.' }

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
  $layout = @($job.layout)
  if ($layout.Count -eq 0) { Fail 'The partition layout is missing.' }
  Write-Status 'preparing' 0 $script:total ("Initializing " + $scheme.ToUpper() + " partition table") ''
  if ($scheme -eq 'gpt') {
    Initialize-Disk -Number $disk.Number -PartitionStyle GPT -Confirm:$false | Out-Null
  } else {
    Initialize-Disk -Number $disk.Number -PartitionStyle MBR -Confirm:$false | Out-Null
  }
  $letters = @{}
  foreach ($spec in $layout) {
    Stop-Canceled
    $role = [string]$spec.role
    $pArgs = @{ DiskNumber = $disk.Number; Offset = [long]$spec.offset; Size = [long]$spec.size }
    if ([bool]$spec.driveLetter) { $pArgs['AssignDriveLetter'] = $true }
    $part = New-Partition @pArgs
    $pnum = [int]$part.PartitionNumber
    $setArgs = @{ DiskNumber = $disk.Number; PartitionNumber = $pnum; Confirm = $false }
    $hasSet = $false
    if ($scheme -eq 'mbr' -and $null -ne $spec.mbrType) { $setArgs['MbrType'] = [uint16]$spec.mbrType; $hasSet = $true }
    if ($scheme -eq 'gpt' -and $spec.gptType) { $setArgs['GptType'] = [string]$spec.gptType; $hasSet = $true }
    if ([bool]$spec.noDefaultDriveLetter) { $setArgs['NoDefaultDriveLetter'] = $true; $hasSet = $true }
    if ([bool]$spec.active -and $scheme -eq 'mbr') { $setArgs['IsActive'] = $true; $hasSet = $true }
    if ($hasSet) { Set-Partition @setArgs | Out-Null }
    if ([bool]$spec.driveLetter) {
      $letter = ''
      for ($attempt = 0; $attempt -lt 20 -and -not $letter; $attempt += 1) {
        $p = Get-Partition -DiskNumber $disk.Number -PartitionNumber $pnum -ErrorAction SilentlyContinue
        if ($p -and $p.DriveLetter) { $letter = [string]$p.DriveLetter; break }
        if ($attempt -eq 3) {
          try { Add-PartitionAccessPath -DiskNumber $disk.Number -PartitionNumber $pnum -AssignDriveLetter -ErrorAction SilentlyContinue | Out-Null } catch { }
        }
        Start-Sleep -Milliseconds 250
      }
      if (-not $letter) { Fail ('Windows did not assign a drive letter to the ' + $role + ' partition.') }
      $letters[$role] = $letter
    }
  }
  $mainLetter = [string]$letters['main']
  if (-not $mainLetter) { Fail 'Windows did not assign a drive letter to the main partition.' }
  $espLetter = [string]$letters['esp']
  Stop-Canceled

  foreach ($spec in $layout) {
    if ([string]$spec.role -eq 'uefi-ntfs') {
      $uefiPath = [string]$job.uefiNtfsPath
      if (-not $uefiPath) { Fail 'The bundled UEFI:NTFS bootloader is missing.' }
      Write-Status 'preparing' 0 $script:total 'Writing the UEFI:NTFS bootloader' ''
      Write-RawImage ([long]$spec.offset) ([long]$spec.size) $uefiPath
    }
  }

  if ([string]$job.persistenceKind -and [int]$job.persistenceMb -gt 0) {
    $persistSpec = @($layout | Where-Object { [string]$_.role -eq 'persistence' }) | Select-Object -First 1
    if (-not $persistSpec) { Fail 'The persistence partition is missing.' }
    $e2fs = [string]$job.e2fsPath
    if (-not $e2fs -or -not (Test-Path -LiteralPath $e2fs)) { Fail 'The bundled ext4 image tool is missing.' }
    $persistLabel = [string]$job.persistenceLabel
    if (-not $persistLabel) { Fail 'The persistence partition label is missing.' }
    $persistMb = [int]$job.persistenceMb
    $persistImg = Join-Path $JobDir 'persistence.img'
    $persistRoot = Join-Path $JobDir 'persistence-root'
    Write-Status 'preparing' 0 $script:total ('Creating the ' + $persistLabel + ' ext4 image (' + $persistMb + ' MB)') ''
    try {
      $mkeArgs = @('--unpin-program=mke2fs', '-t', 'ext4', '-L', $persistLabel)
      if ([string]$job.persistenceKind -eq 'debian') {
        New-Item -ItemType Directory -Path $persistRoot -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $persistRoot 'persistence.conf'), ('/ union' + [char]10), (New-Object System.Text.UTF8Encoding($false)))
        $mkeArgs += @('-d', $persistRoot)
      }
      $mkeArgs += @($persistImg, ([string]$persistMb + 'M'))
      $mkeOut = & $e2fs @mkeArgs 2>&1
      if ($LASTEXITCODE -ne 0) { throw ('mke2fs failed with exit code ' + $LASTEXITCODE + ': ' + (($mkeOut | Out-String).Trim())) }
      if (-not (Test-Path -LiteralPath $persistImg)) { throw 'mke2fs did not create the persistence image.' }
      Write-Status 'preparing' 0 $script:total ('Writing the ' + $persistLabel + ' persistence partition') ''
      Write-RawImage ([long]$persistSpec.offset) ([long]$persistSpec.size) $persistImg
    } finally {
      Remove-Item -LiteralPath $persistImg -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $persistRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  Stop-Canceled

  $modeText = 'full format'
  if ($quick) { $modeText = 'quick format' }
  Write-Status 'preparing' 0 $script:total ("Formatting " + $mainLetter + ": as " + $fsName + " (" + $modeText + ")") ''
  $formatArgs = @{ DriveLetter = $mainLetter; FileSystem = $fsName; NewFileSystemLabel = $label; Confirm = $false; Force = $true }
  if (-not $quick) { $formatArgs['Full'] = $true }
  if ($cluster -gt 0) { $formatArgs['AllocationUnitSize'] = $cluster }
  Format-Volume @formatArgs | Out-Null
  Stop-Canceled
  if ($espLetter) {
    Write-Status 'preparing' 0 $script:total 'Formatting the EFI System Partition' ''
    $sector = [long]$disk.LogicalSectorSize
    $espCluster = 1024
    if ($sector -gt 4096) { $espCluster = [int]$sector }
    elseif ($sector -gt 1024) { $espCluster = 4096 }
    $espArgs = @{ DriveLetter = $espLetter; FileSystem = 'FAT32'; Confirm = $false; Force = $true; AllocationUnitSize = $espCluster }
    Format-Volume @espArgs | Out-Null
    Stop-Canceled
  }
  $root = $mainLetter + ":\"
  $ready = $false
  for ($attempt = 0; $attempt -lt 30; $attempt += 1) {
    if (Test-Path -LiteralPath $root) { $ready = $true; break }
    Start-Sleep -Milliseconds 250
  }
  if (-not $ready) { Fail 'Windows did not mount the formatted USB volume.' }
  if ($espLetter) {
    $espRoot = $espLetter + ":\"
    $espReady = $false
    for ($attempt = 0; $attempt -lt 30; $attempt += 1) {
      if (Test-Path -LiteralPath $espRoot) { $espReady = $true; break }
      Start-Sleep -Milliseconds 250
    }
    if (-not $espReady) { Fail 'Windows did not mount the EFI System Partition.' }
  }
  Stop-Canceled

  if ($mode -eq 'format') {
    Add-Extras $mainLetter
    Write-Status 'finalizing' 0 0 'Flushing and refreshing disks' ''
    Write-VolumeCache -DriveLetter $mainLetter -ErrorAction SilentlyContinue
    Update-HostStorageCache
    Start-Sleep -Milliseconds 500
    Write-Status 'done' 0 0 'Drive formatted' ''
    exit 0
  }

  $persistenceOn = ([bool]$job.persistenceKind -and [int]$job.persistenceMb -gt 0 -and $mode -eq 'extract')
  $image = $null
  try {
    if (-not (Test-Path -LiteralPath ([string]$job.isoPath))) { Fail 'The image file could not be found.' }
    $image = Mount-DiskImage -ImagePath ([string]$job.isoPath) -PassThru
    $vol = $null
    for ($attempt = 0; $attempt -lt 30 -and -not $vol; $attempt += 1) {
      Start-Sleep -Milliseconds 250
      $vol = Get-DiskImage -ImagePath ([string]$job.isoPath) -ErrorAction SilentlyContinue | Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter } | Select-Object -First 1
    }
    if (-not $vol) { throw 'Windows could not mount the image file.' }
    $source = [string]$vol.DriveLetter + ":\"

    if ($mode -eq 'wtg') {
      $wim = Join-Path $source 'sources\install.wim'
      $esd = Join-Path $source 'sources\install.esd'
      $wimFile = ''
      if (Test-Path -LiteralPath $wim) { $wimFile = $wim }
      elseif (Test-Path -LiteralPath $esd) { $wimFile = $esd }
      if (-not $wimFile) { throw 'This ISO does not contain sources\install.wim or sources\install.esd.' }
      $index = [int]$job.imageIndex
      if ($index -lt 1) { throw 'Choose a Windows edition for Windows To Go.' }
      $wimSize = [long](Get-Item -LiteralPath $wimFile).Length
      if ($wimSize -le 0) { $wimSize = 1 }
      $script:total = $wimSize
      $script:written = 0
      Write-Status 'applying' 0 $wimSize ('Applying Windows image index ' + $index) ''
      $dism = Join-Path $env:SystemRoot 'System32\Dism.exe'
      $dismOut = Join-Path $JobDir 'dism-apply.out'
      $dismErr = Join-Path $JobDir 'dism-apply.err'
      $dismLog = Join-Path $JobDir 'dism-apply.log'
      $applyDir = $mainLetter + ":\"
      $dismArgs = '/English /Apply-Image /ImageFile:' + $wimFile + ' /Index:' + $index + ' /ApplyDir:' + $applyDir + ' /LogPath:"' + $dismLog + '"'
      $proc = Start-Process -FilePath $dism -ArgumentList $dismArgs -NoNewWindow -PassThru -RedirectStandardOutput $dismOut -RedirectStandardError $dismErr
      $lastReport = [DateTime]::MinValue
      while (-not $proc.HasExited) {
        if (Test-Canceled) {
          try { if (-not $proc.HasExited) { $proc.Kill() } } catch { }
          Write-Status 'canceled' $script:written $script:total '' ''
          exit 2
        }
        Start-Sleep -Milliseconds 700
        if (([DateTime]::UtcNow - $lastReport).TotalMilliseconds -ge 700) {
          $pct = -1.0
          try {
            if (Test-Path -LiteralPath $dismOut) {
              $text = [IO.File]::ReadAllText($dismOut)
              $ms = [regex]::Matches($text, '(\d+(?:[.,]\d+)?)%')
              if ($ms.Count -gt 0) {
                $pct = [double]::Parse(($ms[$ms.Count - 1].Groups[1].Value.Replace(',', '.')), [Globalization.CultureInfo]::InvariantCulture)
              }
            }
          } catch { }
          if ($pct -ge 0) {
            if ($pct -gt 100) { $pct = 100 }
            $script:written = [long](($wimSize * $pct) / 100)
            Write-Status 'applying' $script:written $wimSize ('Applying Windows image index ' + $index + ' (' + [int]$pct + '%)') ''
          } else {
            Write-Status 'applying' $script:written $wimSize ('Applying Windows image index ' + $index) ''
          }
          $lastReport = [DateTime]::UtcNow
        }
      }
      $proc.WaitForExit()
      if ($proc.ExitCode -ne 0) {
        $detail = ''
        try { $detail = ([IO.File]::ReadAllText($dismOut) + ' ' + [IO.File]::ReadAllText($dismErr)).Trim() } catch { }
        $detail = ($detail -replace '\s+', ' ').Trim()
        if ($detail.Length -gt 300) { $detail = $detail.Substring($detail.Length - 300) }
        throw ('DISM could not apply the Windows image (exit code ' + $proc.ExitCode + '). ' + $detail)
      }
      $script:written = $wimSize
      Stop-Canceled
      Write-Status 'finalizing' $wimSize $wimSize 'Making the Windows To Go drive bootable' ''
      $bootLetter = $mainLetter
      if ($espLetter) { $bootLetter = $espLetter }
      $bootRoot = $bootLetter + ":\"
      $efiBoot = Join-Path $bootRoot 'EFI\Microsoft\Boot'
      New-Item -ItemType Directory -Path $efiBoot -Force | Out-Null
      $bcdboot = Join-Path $env:SystemRoot 'System32\bcdboot.exe'
      $firmware = [string]$job.wtgFirmware
      if (@('ALL', 'UEFI', 'BIOS') -notcontains $firmware) {
        $firmware = 'UEFI'
        if ($target -eq 'bios') { $firmware = 'BIOS' }
      }
      $bootArgs = @(($mainLetter + ":\Windows"), '/v', '/f', $firmware, '/s', $bootRoot)
      & $bcdboot @bootArgs | Out-Null
      if ($LASTEXITCODE -ne 0) {
        $firstCode = $LASTEXITCODE
        # Newer bcdboot releases need /offline when applying older images, while
        # older releases do not understand /offline. Retry once with it.
        $bootArgs = @(($mainLetter + ":\Windows"), '/v', '/offline', '/f', $firmware, '/s', $bootRoot)
        & $bcdboot @bootArgs | Out-Null
        if ($LASTEXITCODE -ne 0) {
          throw ('bcdboot could not make the drive bootable (exit codes ' + $firstCode + ' and ' + $LASTEXITCODE + ').')
        }
      }
      try {
        $bcdedit = Join-Path $env:SystemRoot 'System32\bcdedit.exe'
        & $bcdedit '/store' ($bootRoot + 'EFI\Microsoft\Boot\BCD') '/set' '{default}' 'recoveryenabled' 'no' | Out-Null
      } catch { }
      Write-Status 'finalizing' $wimSize $wimSize 'Flushing and refreshing disks' ''
      Update-HostStorageCache
      Start-Sleep -Milliseconds 900
      Write-Status 'done' $wimSize $wimSize '' ''
      exit 0
    }

    $windowsImage = ($mode -eq 'windows')
    $files = @(Get-ChildItem -LiteralPath $source -Recurse -File -Force)
    $script:total = [long]0
    foreach ($f in $files) { $script:total += [long]$f.Length }
    if ($script:total -le 0) { throw 'The mounted image contains no files.' }
    $script:written = 0
    $wimRel = 'sources\install.wim'
    $esdRel = 'sources\install.esd'
    if ($fs -eq 'fat32') {
      foreach ($f in $files) {
        $rel = $f.FullName.Substring($source.Length)
        if ($windowsImage -and ($rel -ieq $wimRel -or $rel -ieq $esdRel)) { continue }
        if ([long]$f.Length -ge 4294967296) {
          throw ('This image contains a file larger than 4 GB (' + $rel + '). Choose NTFS or exFAT with the UEFI:NTFS boot partition, or use DD mode.')
        }
      }
    }
    Write-Status 'copying' 0 $script:total 'Copying files from the image' ''
    $lastCopyReport = [DateTime]::MinValue
    foreach ($f in $files) {
      Stop-Canceled
      $rel = $f.FullName.Substring($source.Length)
      if ($windowsImage -and ($rel -ieq $wimRel -or $rel -ieq $esdRel)) { continue }
      $dest = Join-Path $root $rel
      Copy-FileProgress $f.FullName $dest
      Invoke-FixConfig $dest $rel
      if (([DateTime]::UtcNow - $lastCopyReport).TotalMilliseconds -ge 600) {
        Write-Status 'copying' $script:written $script:total '' ''
        $lastCopyReport = [DateTime]::UtcNow
      }
    }
    if ($windowsImage) {
      $sourcesDest = Join-Path $root 'sources'
      if (-not (Test-Path -LiteralPath $sourcesDest)) { New-Item -ItemType Directory -Path $sourcesDest -Force | Out-Null }
      $wim = Join-Path $source $wimRel
      $esd = Join-Path $source $esdRel
      if (Test-Path -LiteralPath $wim) {
        $wimInfo = Get-Item -LiteralPath $wim
        $wimDest = Join-Path $sourcesDest 'install.wim'
        if ($fs -eq 'fat32' -and [long]$wimInfo.Length -ge 4294967296) {
          Write-Status 'splitting' $script:written $script:total 'Splitting install.wim into parts under 4 GB' ''
          $swm = Join-Path $sourcesDest 'install.swm'
          $dism = Join-Path $env:SystemRoot 'System32\Dism.exe'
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
          throw 'This install.esd is 4 GB or larger and cannot be split for FAT32. Choose NTFS or exFAT with the UEFI:NTFS boot partition, or use DD mode.'
        }
        Write-Status 'copying' $script:written $script:total 'Copying install.esd' ''
        Copy-FileProgress $esd (Join-Path $sourcesDest 'install.esd')
      }
    }
    if ($script:written -gt $script:total) { $script:written = $script:total }
    Stop-Canceled
    Add-Extras $mainLetter
    Write-Status 'finalizing' $script:written $script:total 'Flushing and refreshing disks' ''
    Write-VolumeCache -DriveLetter $mainLetter -ErrorAction SilentlyContinue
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function resolveBundledAsset(...parts: string[]): Promise<string> {
  const resourcesPath = typeof process.resourcesPath === 'string' ? process.resourcesPath : ''
  const appPath =
    typeof app?.getAppPath === 'function' ? (app.getAppPath() || '') : ''
  const candidates = [
    ...(resourcesPath ? [join(resourcesPath, 'bin', ...parts)] : []),
    ...(appPath ? [join(appPath, 'resources', 'bin', ...parts)] : []),
    join(process.cwd(), 'resources', 'bin', ...parts)
  ]
  for (const candidate of candidates) {
    try {
      const info = await fs.stat(candidate)
      if (info.isFile()) return candidate
    } catch {
      // try the next location
    }
  }
  throw new Error(`A bundled USB helper file is missing: ${parts.join('/')}`)
}

interface WindowsImageCacheEntry {
  at: number
  mtimeMs: number
  images: UsbWindowsImage[]
}

const windowsImageCache = new Map<string, WindowsImageCacheEntry>()

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    const hex = lower.startsWith('#x')
    const code = Number.parseInt(lower.slice(hex ? 2 : 1), hex ? 16 : 10)
    if (!Number.isInteger(code) || code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      return match
    }
    return String.fromCodePoint(code)
  })
}

function xmlTagText(block: string, tag: string): string {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block)
  return match ? decodeXmlEntities(match[1]).trim() : ''
}

/** Parse `wimlib-imagex info --xml` output into the Windows edition list. */
export function parseWindowsImageXml(raw: string, file: 'wim' | 'esd' = 'wim'): UsbWindowsImage[] {
  if (!/<WIM[\s>]/i.test(raw)) {
    throw new Error('The Windows image reader returned unreadable edition information.')
  }
  const images: UsbWindowsImage[] = []
  const pattern = /<IMAGE\b([^>]*)>([\s\S]*?)<\/IMAGE>/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(raw))) {
    const indexMatch = /\bINDEX\s*=\s*"(\d+)"/i.exec(match[1])
    const index = indexMatch ? Number.parseInt(indexMatch[1], 10) : 0
    const name = xmlTagText(match[2], 'NAME')
    if (!Number.isSafeInteger(index) || index < 1 || !name) continue
    const image: UsbWindowsImage = { index, name, file }
    const description = xmlTagText(match[2], 'DESCRIPTION')
    if (description) image.description = description
    const sizeText = xmlTagText(match[2], 'TOTALBYTES')
    const size = Number.parseInt(sizeText, 10)
    if (Number.isFinite(size) && size > 0) image.size = size
    images.push(image)
  }
  images.sort((a, b) => a.index - b.index)
  if (!images.length) throw new Error('The Windows image did not report any editions.')
  return images
}

interface WindowsIsoMount {
  file: string
  kind: 'wim' | 'esd'
}

function parseWindowsMount(raw: string): WindowsIsoMount {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error('Windows could not mount the ISO image.')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    throw new Error('Windows could not mount the ISO image.')
  }
  const value = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  const file = typeof value.file === 'string' ? value.file.trim() : ''
  if (!file) throw new Error('This ISO does not contain sources\\install.wim or sources\\install.esd.')
  return { file, kind: value.kind === 'esd' ? 'esd' : 'wim' }
}

/** List the Windows editions inside an install.wim or install.esd on a Windows ISO. */
export async function listWindowsImages(path: string): Promise<UsbWindowsImage[]> {
  const target = (path || '').trim()
  if (!target) throw new Error('Choose a Windows ISO file first.')
  if (process.platform !== 'win32') {
    throw new Error('Reading Windows editions is currently available on Windows only.')
  }
  const info = await fs.stat(target).catch(() => null)
  if (!info?.isFile()) throw new Error('The ISO file could not be found. It may have been moved or deleted.')
  const key = target.toLowerCase()
  const cached = windowsImageCache.get(key)
  if (cached && cached.mtimeMs === info.mtimeMs && Date.now() - cached.at < WINDOWS_IMAGE_CACHE_TTL) {
    return cached.images.map((image) => ({ ...image }))
  }
  const wimlib = await resolveBundledAsset('wimlib', 'wimlib-imagex.exe')
  const encoded = Buffer.from(target, 'utf8').toString('base64')
  const mountScript = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$isoPath = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))
$mounted = $false
try {
  $img = Mount-DiskImage -ImagePath $isoPath -PassThru
  $mounted = $true
  $vol = $null
  for ($i = 0; $i -lt 40 -and -not $vol; $i += 1) {
    Start-Sleep -Milliseconds 250
    $vol = Get-DiskImage -ImagePath $isoPath -ErrorAction SilentlyContinue | Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter } | Select-Object -First 1
  }
  if (-not $vol) { throw 'Windows could not mount the ISO image.' }
  $sources = [string]$vol.DriveLetter + ':\\sources'
  $file = Join-Path $sources 'install.wim'
  $kind = 'wim'
  if (-not (Test-Path -LiteralPath $file)) { $file = Join-Path $sources 'install.esd'; $kind = 'esd' }
  if (-not (Test-Path -LiteralPath $file)) { throw 'This ISO does not contain sources\\install.wim or sources\\install.esd.' }
  ConvertTo-Json -InputObject ([ordered]@{ file = $file; kind = $kind }) -Compress
} catch {
  if ($mounted) { Dismount-DiskImage -ImagePath $isoPath -ErrorAction SilentlyContinue | Out-Null }
  [Console]::Error.WriteLine([string]$_.Exception.Message)
  exit 1
}`
  const mountRaw = await runPowerShell(mountScript, 60000)
  const mount = parseWindowsMount(mountRaw)
  let images: UsbWindowsImage[]
  try {
    const result = await runProcess(
      wimlib,
      ['info', mount.file, '--xml'],
      WIMLIB_READ_TIMEOUT,
      'The Windows image reader'
    )
    if (result.code !== 0) {
      const detail = lastMeaningfulLine(result.stderr) || lastMeaningfulLine(result.stdout)
      throw new Error(
        `The bundled Windows image reader could not read the ISO image${detail ? `: ${detail}` : '.'}`
      )
    }
    images = parseWindowsImageXml(result.stdout, mount.kind)
  } finally {
    const dismountScript = `$ErrorActionPreference = 'SilentlyContinue'
$isoPath = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))
Dismount-DiskImage -ImagePath $isoPath | Out-Null`
    await runPowerShell(dismountScript, 30000).catch(() => undefined)
  }
  windowsImageCache.set(key, { at: Date.now(), mtimeMs: info.mtimeMs, images })
  return images.map((image) => ({ ...image }))
}

interface ProcessOutput {
  code: number
  stdout: string
  stderr: string
}

/** Decode helper output that may be UTF-8 or UTF-16LE (Windows tools like wimlib). */
function decodeProcessOutput(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le')
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8')
  }
  if (buffer.length >= 4) {
    const limit = Math.min(buffer.length, 512)
    const pairs = Math.floor(limit / 2)
    let oddZeros = 0
    let evenZeros = 0
    for (let i = 0; i + 1 < limit; i += 2) {
      if (buffer[i] === 0) evenZeros += 1
      if (buffer[i + 1] === 0) oddZeros += 1
    }
    if (pairs > 0 && oddZeros > pairs * 0.3 && evenZeros < pairs * 0.05) {
      return buffer.toString('utf16le')
    }
  }
  return buffer.toString('utf8')
}

function runProcess(
  file: string,
  args: string[],
  timeoutMs: number,
  label = 'The helper'
): Promise<ProcessOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true })
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = (error: Error | null, output?: ProcessOutput): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (error) reject(error)
      else resolve(output!)
    }
    timer = setTimeout(() => {
      child.kill()
      finish(new Error(`${label} did not answer in time.`))
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk)
    })
    child.on('error', (err) => finish(err))
    child.on('close', (code) => {
      const stdout = decodeProcessOutput(Buffer.concat(stdoutChunks))
      const stderr = decodeProcessOutput(Buffer.concat(stderrChunks))
      finish(null, { code: code ?? -1, stdout, stderr })
    })
  })
}

function isoFileNameFromUrl(url: string, input: UsbWindowsLookupInput): string {
  try {
    const parsed = new URL(url)
    const base = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '')
    if (/\.iso$/i.test(base)) return base
  } catch {
    // fall through to a generated name
  }
  const label = input.version === 'windows10' ? 'Windows10' : 'Windows11'
  const language = input.language.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return `${label}_${language || 'ISO'}_${input.arch}.iso`
}

function lastMeaningfulLine(value: string): string {
  const lines = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.length ? lines[lines.length - 1] : ''
}

/**
 * Ask the bundled Fido helper for the current official Microsoft Windows ISO
 * download link. Inputs are checked against fixed allowlists and passed as an
 * argument array so no shell interpolation takes place.
 */
export async function lookupWindowsIso(input: UsbWindowsLookupInput): Promise<UsbWindowsLookupResult> {
  if (!input || typeof input !== 'object') {
    throw new Error('Choose the Windows version, edition, language, and architecture.')
  }
  if (!Object.prototype.hasOwnProperty.call(WINDOWS_LOOKUP_VERSIONS, input.version)) {
    throw new Error('Choose Windows 11 or Windows 10.')
  }
  if (!(WINDOWS_LOOKUP_EDITIONS_BY_VERSION[input.version] as readonly string[]).includes(input.edition)) {
    throw new Error('Choose a supported Windows edition.')
  }
  if (!(WINDOWS_LOOKUP_ARCHES as readonly string[]).includes(input.arch)) {
    throw new Error('Choose a supported Windows architecture.')
  }
  if (!(WINDOWS_LOOKUP_LANGUAGES as readonly string[]).includes(input.language)) {
    throw new Error('Choose a supported Windows language.')
  }
  if (process.platform !== 'win32') {
    throw new Error('Automatic Windows download lookup is currently available on Windows only.')
  }
  const fidoPath = await resolveBundledAsset('fido', 'Fido.ps1')
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fidoPath,
    '-Win',
    WINDOWS_LOOKUP_VERSIONS[input.version],
    // Fido only lists the China editions when the UI locale is Chinese.
    '-Locale',
    input.edition.includes('China') ? 'zh-CN' : 'en-US',
    '-Rel',
    'Latest',
    '-Ed',
    input.edition,
    '-Lang',
    input.language,
    '-Arch',
    input.arch,
    '-GetUrl'
  ]
  let lastError = 'No download link was returned.'
  for (let attempt = 0; attempt < FIDO_LOOKUP_ATTEMPTS; attempt += 1) {
    try {
      const result = await runProcess(
        'powershell.exe',
        args,
        FIDO_LOOKUP_TIMEOUT,
        'The Windows download lookup'
      )
      const lines = result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const urls = lines.filter((line) => /^https:\/\//i.test(line))
      const url = urls.find((line) => /\.iso(\?|$)/i.test(line)) || urls[urls.length - 1]
      if (url) {
        return { url, fileName: isoFileNameFromUrl(url, input) }
      }
      lastError =
        lastMeaningfulLine(result.stderr) ||
        lastMeaningfulLine(result.stdout) ||
        (result.code !== 0 ? `The Windows download lookup exited with code ${result.code}.` : lastError)
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
    if (attempt < FIDO_LOOKUP_ATTEMPTS - 1) await delay(900 + attempt * 900)
  }
  throw new Error(
    `Could not get the Windows download link from Microsoft. Microsoft may be temporarily blocking the request or the network is unavailable. ${lastError}`
  )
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
  'applying',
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
  uefiNtfs: boolean
  persistenceMb: number
  persistenceKind?: 'casper' | 'debian'
  persistenceLabel?: string
  imageIndex?: number
  wtgFirmware?: 'ALL' | 'UEFI' | 'BIOS'
  layout?: UsbLayout | null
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
      createExtras: false,
      uefiNtfs: false,
      persistenceMb: 0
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
  const uefiNtfs = input.uefiNtfs === true
  if (!isUsbTargetCombinationValid(partitionScheme, targetSystem, fileSystem, mode, { uefiNtfs })) {
    if (targetSystem === 'bios' && partitionScheme !== 'mbr') {
      throw new Error('The GPT partition scheme requires the UEFI target system.')
    }
    if (mode === 'wtg' && fileSystem !== 'ntfs') {
      throw new Error('Windows To Go requires the NTFS file system.')
    }
    if (
      requiresUefiNtfs({ mode, scheme: partitionScheme, target: targetSystem, fileSystem }) &&
      !uefiNtfs
    ) {
      throw new Error(
        'UEFI boot from NTFS or exFAT needs the UEFI:NTFS boot partition. Enable UEFI:NTFS, choose FAT32, or use the BIOS target.'
      )
    }
    throw new Error('The selected partition scheme, target system, and file system cannot be combined.')
  }

  let persistenceMb = 0
  if (input.persistenceMb !== undefined && input.persistenceMb !== null) {
    const value = Number(input.persistenceMb)
    if (!Number.isInteger(value) || value < 0 || value > USB_PERSISTENCE_MAX_MB) {
      throw new Error('Choose a valid persistence size.')
    }
    if (value > 0 && value < USB_PERSISTENCE_MIN_MB) {
      throw new Error(`Persistence must be at least ${USB_PERSISTENCE_MIN_MB} MB.`)
    }
    persistenceMb = value
  }

  let imageIndex: number | undefined
  if (input.imageIndex !== undefined && input.imageIndex !== null) {
    const value = Number(input.imageIndex)
    if (!Number.isInteger(value) || value < 1) throw new Error('Choose a valid Windows edition.')
    imageIndex = value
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
    createExtras: input.createExtras === true,
    uefiNtfs,
    persistenceMb,
    imageIndex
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
    ['auto', 'raw', 'windows', 'extract', 'wtg', 'format'],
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
    const options = prepareLayoutOptions(input, 'format')
    const layout = computeUsbLayout({
      scheme: options.partitionScheme!,
      target: options.targetSystem!,
      fileSystem: options.fileSystem!,
      mode: 'format',
      driveSize: drive.size,
      requiredBytes: 0
    })
    if (!layout || !layout.fits || layout.mainBytes <= 0) {
      throw new Error('The USB drive is too small to format.')
    }
    options.layout = layout
    return {
      mode: 'format',
      drive,
      requiredBytes: 0,
      totalBytes: 0,
      options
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

  let wtgImageSize: number | undefined
  let wtgImageIndex: number | undefined
  if (mode === 'wtg') {
    if (iso.mediaKind !== 'iso' || !iso.isWindows) {
      throw new Error('Windows To Go mode is only for Windows installation ISOs.')
    }
    if (!iso.installImage) {
      throw new Error('Windows To Go needs a Windows installation ISO with sources\\install.wim or sources\\install.esd.')
    }
    const images = await listWindowsImages(isoPath)
    const wantedIndex = input.imageIndex === undefined ? 1 : Number(input.imageIndex)
    if (!Number.isInteger(wantedIndex) || wantedIndex < 1) {
      throw new Error('Choose a valid Windows edition for Windows To Go.')
    }
    const selected = images.find((image) => image.index === wantedIndex)
    if (!selected) throw new Error('Choose a valid Windows edition for Windows To Go.')
    wtgImageIndex = wantedIndex
    wtgImageSize = selected.size
  }

  const options = prepareLayoutOptions(input, mode)
  if (mode === 'wtg') {
    options.imageIndex = wtgImageIndex
    // Match Rufus: bcdboot writes both BIOS and UEFI boot files when the image
    // supports both, regardless of the selected target system.
    options.wtgFirmware = iso.isBios && iso.isUefi ? 'ALL' : iso.isUefi ? 'UEFI' : 'BIOS'
  }

  if (options.persistenceMb > 0) {
    if (mode !== 'extract' || !iso.persistence) {
      throw new Error('Persistence is only available for supported Linux live ISOs in Copy ISO mode.')
    }
    options.persistenceKind = iso.persistence
    options.persistenceLabel = iso.persistence === 'casper' ? 'casper-rw' : 'persistence'
  }

  const payloadBytes = usbRequiredBytes(iso, mode, wtgImageSize)
  if (mode === 'raw') {
    if (drive.size < payloadBytes) throw new Error('The USB drive is too small for this image.')
    return {
      iso,
      mode,
      drive,
      requiredBytes: payloadBytes,
      totalBytes: iso.size,
      options
    }
  }

  const layoutInput = {
    scheme: options.partitionScheme!,
    target: options.targetSystem!,
    fileSystem: options.fileSystem!,
    mode,
    uefiNtfs: options.uefiNtfs,
    persistenceMb: options.persistenceMb,
    persistenceKind: options.persistenceKind
  }
  const layout = computeUsbLayout({
    ...layoutInput,
    driveSize: drive.size,
    requiredBytes: payloadBytes
  })
  const requiredBytes = usbMinimumDriveBytes({
    ...layoutInput,
    requiredBytes: payloadBytes
  })
  if (!layout || !layout.fits || layout.mainBytes < payloadBytes || drive.size < requiredBytes) {
    if (options.fileSystem === 'fat32' && payloadBytes > USB_FAT32_MAX_BYTES) {
      throw new Error(
        'This image needs more than the 32 GB FAT32 limit. Choose NTFS or exFAT with the UEFI:NTFS boot partition, or use DD mode.'
      )
    }
    throw new Error('The USB drive is too small for this image and the selected options.')
  }
  options.layout = layout
  return {
    iso,
    mode,
    drive,
    requiredBytes,
    totalBytes: mode === 'wtg' && wtgImageSize ? wtgImageSize : iso.size,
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
  const layout = prepared.options.layout || null
  const needsUefiNtfs =
    prepared.mode !== 'raw' &&
    (layout?.partitions.some((partition) => partition.role === 'uefi-ntfs') ?? false)
  const uefiNtfsPath = needsUefiNtfs
    ? await resolveBundledAsset('uefi-ntfs', 'uefi-ntfs.img')
    : ''
  const persistenceOn =
    prepared.mode === 'extract' &&
    Boolean(prepared.options.persistenceKind) &&
    (prepared.options.persistenceMb || 0) > 0
  const e2fsPath = persistenceOn
    ? await resolveBundledAsset('e2fs', 'e2fsprogs.exe')
    : ''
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
    extrasIconPath: extrasIconPath || '',
    layout: prepared.mode === 'raw' ? [] : layout?.partitions || [],
    uefiNtfsPath,
    e2fsPath,
    persistenceKind: persistenceOn ? prepared.options.persistenceKind : '',
    persistenceMb: persistenceOn ? prepared.options.persistenceMb : 0,
    persistenceLabel: persistenceOn ? prepared.options.persistenceLabel : '',
    imageIndex: prepared.options.imageIndex || 1,
    wtgFirmware: prepared.mode === 'wtg' ? prepared.options.wtgFirmware || '' : '',
    isoLabel: prepared.iso?.volumeLabel || '',
    rh8Derivative: prepared.iso?.rh8Derivative === true
  }
  await fs.writeFile(join(dir, 'job.json'), JSON.stringify(jobFile), 'utf8')
  await fs.writeFile(join(dir, 'wrapper.ps1'), `\ufeff${WRAPPER_SCRIPT}`, 'utf8')
  await fs.writeFile(join(dir, 'write.ps1'), `\ufeff${WRITE_SCRIPT}`, 'utf8')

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
    partitionScheme: layout?.scheme,
    targetSystem: layout?.target,
    fileSystem: layout?.fileSystem,
    volumeLabel: layout?.fileSystem ? prepared.options.volumeLabel : undefined,
    uefiNtfs: needsUefiNtfs,
    persistenceMb: persistenceOn ? prepared.options.persistenceMb : undefined,
    imageIndex: prepared.mode === 'wtg' ? prepared.options.imageIndex : undefined,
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
