import { app } from 'electron'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type {
  IsoInfo,
  MainEvent,
  UsbCreateInput,
  UsbDrive,
  UsbDriveVolume,
  UsbJobPhase,
  UsbJobState,
  UsbSupport
} from '@shared/types'
import { inspectIso } from './iso'

type Emit = (event: MainEvent) => void

const TERMINAL: UsbJobPhase[] = ['done', 'error', 'canceled']
const isTerminal = (phase: UsbJobPhase): boolean => TERMINAL.includes(phase)

const jobs = new Map<string, UsbJobState>()
let activeJobId: string | null = null
let emitEvent: Emit | null = null
const speeds = new Map<string, { written: number; at: number }>()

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
foreach ($d in @(Get-Disk | Where-Object { $_.BusType -eq 'USB' -and -not $_.IsSystem -and -not $_.IsBoot })) {
  $vols = @()
  foreach ($p in @(Get-Partition -DiskNumber $d.Number -ErrorAction SilentlyContinue)) {
    $v = Get-Volume -Partition $p -ErrorAction SilentlyContinue
    if ($v -and $v.DriveLetter) {
      $vols += [pscustomobject]@{ letter = [string]$v.DriveLetter; label = [string]$v.FileSystemLabel; fileSystem = [string]$v.FileSystem; size = [long]$v.Size }
    }
  }
  $out += [pscustomobject]@{ number = [int]$d.Number; model = [string]$d.FriendlyName; size = [long]$d.Size; serial = [string]$d.SerialNumber; partitionStyle = [string]$d.PartitionStyle; volumes = @($vols) }
}
ConvertTo-Json -InputObject @($out) -Depth 6 -Compress
`

const WRAPPER_SCRIPT = `param([Parameter(Mandatory = $true)][string]$JobDir)
$ErrorActionPreference = 'Stop'
$statusPath = Join-Path $JobDir 'status.json'
$scriptPath = Join-Path $JobDir 'write.ps1'
$cancelPath = Join-Path $JobDir 'cancel'
function Write-Status([string]$phase, [string]$err) {
  $payload = [ordered]@{ phase = $phase; written = 0; total = 0; message = ''; error = $err; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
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

function Write-Status([string]$p, [long]$w, [long]$t, [string]$msg, [string]$err) {
  $payload = [ordered]@{ phase = $p; written = $w; total = $t; message = $msg; error = $err; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  $tmp = "$statusPath.tmp"
  [IO.File]::WriteAllText($tmp, ($payload | ConvertTo-Json -Compress), [Text.Encoding]::UTF8)
  Move-Item -LiteralPath $tmp -Destination $statusPath -Force
}
function Test-Canceled { return (Test-Path -LiteralPath $cancelPath) }
function Fail([string]$message) {
  Write-Status 'error' $script:written $script:total '' $message
  exit 1
}

try {
  $job = Get-Content -Raw -LiteralPath (Join-Path $JobDir 'job.json') | ConvertFrom-Json
  $script:total = [long]$job.totalBytes
  if (Test-Canceled) { Write-Status 'canceled' 0 $script:total '' ''; exit 2 }
  $disk = Get-Disk -Number ([int]$job.diskNumber)
  if ($null -eq $disk) { Fail 'Disk not found.' }
  if ([string]$disk.BusType -ne 'USB') { Fail 'The selected disk is not connected over USB.' }
  if ($disk.IsSystem -or $disk.IsBoot) { Fail 'Refusing to write to a disk that holds the running system.' }
  if ($job.serial -and ([string]$disk.SerialNumber) -ne [string]$job.serial) { Fail 'The USB drive changed since it was listed. Refresh the list and try again.' }
  if ([long]$disk.Size -lt [long]$job.requiredBytes) { Fail 'The USB drive is too small for this image.' }

  if ([string]$job.mode -eq 'raw') {
    Write-Status 'preparing' 0 $script:total 'Removing existing partitions' ''
    Get-Partition -DiskNumber $disk.Number -ErrorAction SilentlyContinue | Remove-Partition -Confirm:$false -ErrorAction SilentlyContinue
    Clear-Disk -Number $disk.Number -RemoveData -RemoveOEM -Confirm:$false -ErrorAction SilentlyContinue
    Update-HostStorageCache
    if (Test-Canceled) { Write-Status 'canceled' 0 $script:total '' ''; exit 2 }
    $src = [IO.File]::Open($job.isoPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
      $script:total = [long]$src.Length
      $script:written = 0
      $device = "\\\\.\\PhysicalDrive" + $disk.Number
      $dst = [IO.FileStream]::new($device, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::None, 4194304)
      try {
        $buffer = [byte[]]::new(4194304)
        $lastWrite = [DateTime]::MinValue
        while (($read = $src.Read($buffer, 0, $buffer.Length)) -gt 0) {
          if (Test-Canceled) { Write-Status 'canceled' $script:written $script:total '' ''; exit 2 }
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

  if ([string]$job.mode -eq 'windows') {
    Write-Status 'preparing' 0 $script:total 'Clearing the USB drive' ''
    Get-Partition -DiskNumber $disk.Number -ErrorAction SilentlyContinue | Remove-Partition -Confirm:$false -ErrorAction SilentlyContinue
    Clear-Disk -Number $disk.Number -RemoveData -RemoveOEM -Confirm:$false -ErrorAction SilentlyContinue
    Update-HostStorageCache
    if (Test-Canceled) { Write-Status 'canceled' 0 $script:total '' ''; exit 2 }
    Initialize-Disk -Number $disk.Number -PartitionStyle MBR -Confirm:$false | Out-Null
    $usable = [long]$disk.Size - 4194304
    $maxPart = [long]([Math]::Floor([Math]::Min($usable, [long]34359738368) / 1MB) * 1MB)
    if ($maxPart -lt 1048576) { Fail 'The USB drive is too small.' }
    $part = New-Partition -DiskNumber $disk.Number -Size $maxPart -AssignDriveLetter -IsActive
    $letter = [string]$part.DriveLetter
    if (-not $letter) { Fail 'Windows did not assign a drive letter to the new partition.' }
    Write-Status 'preparing' 0 $script:total ("Formatting " + $letter + ": as FAT32") ''
    Format-Volume -DriveLetter $letter -FileSystem FAT32 -NewFileSystemLabel 'PULSE' -Confirm:$false -Force | Out-Null
    $target = $letter + ":\\"
    $image = $null
    try {
      $image = Mount-DiskImage -ImagePath $job.isoPath -PassThru
      $vol = Get-DiskImage -ImagePath $job.isoPath | Get-Volume | Where-Object { $_.DriveLetter } | Select-Object -First 1
      if (-not $vol) { throw 'Windows could not mount the ISO image.' }
      $source = [string]$vol.DriveLetter + ":\\"
      $files = @(Get-ChildItem -LiteralPath $source -Recurse -File -Force)
      $script:total = [long]0
      foreach ($f in $files) { $script:total += [long]$f.Length }
      $script:written = 0
      $lastWrite = [DateTime]::MinValue
      foreach ($f in $files) {
        if (Test-Canceled) { Write-Status 'canceled' $script:written $script:total '' ''; exit 2 }
        $rel = $f.FullName.Substring($source.Length)
        if ($rel -ieq 'sources\\install.wim' -or $rel -ieq 'sources\\install.esd') { continue }
        $dest = Join-Path $target $rel
        $parent = Split-Path -Parent $dest
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
        $script:written += [long]$f.Length
        if (([DateTime]::UtcNow - $lastWrite).TotalMilliseconds -ge 600) {
          Write-Status 'copying' $script:written $script:total '' ''
          $lastWrite = [DateTime]::UtcNow
        }
      }
      $wim = Join-Path $source 'sources\\install.wim'
      $esd = Join-Path $source 'sources\\install.esd'
      $sourcesDest = Join-Path $target 'sources'
      if (-not (Test-Path -LiteralPath $sourcesDest)) { New-Item -ItemType Directory -Path $sourcesDest -Force | Out-Null }
      if (Test-Path -LiteralPath $wim) {
        $wimInfo = Get-Item -LiteralPath $wim
        if ([long]$wimInfo.Length -lt 4294967295) {
          Copy-Item -LiteralPath $wim -Destination (Join-Path $sourcesDest 'install.wim') -Force
          $script:written += [long]$wimInfo.Length
        } else {
          Write-Status 'splitting' $script:written $script:total 'Splitting install.wim into parts under 4 GB' ''
          $swm = Join-Path $sourcesDest 'install.swm'
          $dism = Join-Path $env:SystemRoot 'System32\\Dism.exe'
          & $dism /English /Quiet /Split-Image ('/ImageFile:' + $wim) ('/SWMFile:' + $swm) /FileSize:3800 | Out-Null
          if ($LASTEXITCODE -ne 0) { throw ('DISM could not split install.wim (exit code ' + $LASTEXITCODE + ').') }
          $script:written += [long]$wimInfo.Length
        }
      } elseif (Test-Path -LiteralPath $esd) {
        $esdInfo = Get-Item -LiteralPath $esd
        if ([long]$esdInfo.Length -ge 4294967295) {
          throw 'This image uses an install.esd file larger than 4 GB. Create the USB with Microsoft Media Creation Tool or Rufus instead.'
        }
        Copy-Item -LiteralPath $esd -Destination (Join-Path $sourcesDest 'install.esd') -Force
        $script:written += [long]$esdInfo.Length
      }
    } finally {
      if ($image) { Dismount-DiskImage -ImagePath $job.isoPath -ErrorAction SilentlyContinue | Out-Null }
    }
    Write-Status 'finalizing' $script:written $script:total 'Flushing and refreshing disks' ''
    Write-VolumeCache -DriveLetter $letter -ErrorAction SilentlyContinue
    Update-HostStorageCache
    Start-Sleep -Milliseconds 900
    Write-Status 'done' $script:written $script:total '' ''
    exit 0
  }

  Fail 'Unknown USB writing mode.'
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

/** List removable USB drives. Internal fixed disks and system disks are never returned. */
export async function listUsbDrives(): Promise<UsbDrive[]> {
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
      volumes
    })
  }
  return drives
}

export async function getUsbSupport(): Promise<UsbSupport> {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      platform: process.platform,
      reason: 'Writing bootable USB drives is currently available on Windows only.',
      drives: []
    }
  }
  try {
    return { supported: true, platform: process.platform, drives: await listUsbDrives() }
  } catch (err) {
    return {
      supported: true,
      platform: process.platform,
      error: err instanceof Error ? err.message : String(err),
      drives: []
    }
  }
}

const STATUS_PHASES: UsbJobPhase[] = [
  'waiting',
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
  if (job.phase !== phase) {
    job.phase = phase
    changed = true
  }
  const written = Number(status.written) || 0
  const total = Number(status.total) || 0
  if (total > 0 && job.total !== total) {
    job.total = total
    changed = true
  }
  if (job.written !== written) {
    job.written = Math.max(0, Math.min(written, job.total || written))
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
  const now = Date.now()
  const previous = speeds.get(job.id)
  if (previous && now > previous.at) {
    const delta = Math.max(0, job.written - previous.written)
    const instant = delta > 0 ? (delta * 1000) / (now - previous.at) : 0
    job.speed = isTerminal(phase) ? 0 : job.speed * 0.55 + instant * 0.45
    speeds.set(job.id, { written: job.written, at: now })
  } else {
    speeds.set(job.id, { written: job.written, at: now })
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

/** Inspect an ISO and validate that the chosen disk is a safe removable USB target. */
async function prepareJob(
  input: UsbCreateInput
): Promise<{ iso: IsoInfo; mode: 'raw' | 'windows'; drive: UsbDrive; requiredBytes: number }> {
  const isoPath = (input.isoPath || '').trim()
  if (!isoPath) throw new Error('Choose an ISO file first.')
  const iso = await inspectIso(isoPath)
  if (!/\.iso$/i.test(iso.name)) throw new Error('Only ISO images can be written to a USB drive.')
  if (!Number.isSafeInteger(input.diskNumber) || input.diskNumber < 0) throw new Error('Choose a USB drive.')
  const mode: 'raw' | 'windows' =
    input.mode === 'windows' ? 'windows' : input.mode === 'raw' ? 'raw' : iso.isWindows ? 'windows' : 'raw'
  if (iso.isWindows && mode !== 'windows') {
    throw new Error('Windows images must be written in Windows mode. Choose automatic mode to do this.')
  }
  if (!iso.isWindows && mode === 'windows') {
    throw new Error('Windows mode is only for Windows installation images. Use automatic or raw mode for this ISO.')
  }
  if (process.platform !== 'win32') {
    throw new Error('Writing bootable USB drives is currently available on Windows only.')
  }
  const drives = await listUsbDrives()
  const drive = drives.find((candidate) => candidate.number === input.diskNumber)
  if (!drive) throw new Error('That USB drive is no longer connected. Refresh the drive list.')
  if (input.serial && drive.serial && input.serial !== drive.serial) {
    throw new Error('The USB drive changed since it was listed. Refresh the list and try again.')
  }
  const requiredBytes =
    mode === 'windows'
      ? Math.ceil(iso.size * 1.04) + 256 * 1024 * 1024
      : iso.size + 1024 * 1024
  if (drive.size < requiredBytes) {
    throw new Error('The USB drive is too small for this image.')
  }
  return { iso, mode, drive, requiredBytes }
}

export async function startUsbJob(input: UsbCreateInput): Promise<UsbJobState> {
  if (activeJobId && !isTerminal(jobs.get(activeJobId)?.phase || 'done')) {
    throw new Error('Another USB write is already running. Wait for it to finish or cancel it first.')
  }
  const prepared = await prepareJob(input)
  const id = randomUUID()
  const dir = join(app.getPath('userData'), 'usb-jobs', id)
  await fs.mkdir(dir, { recursive: true })
  const jobFile = {
    id,
    isoPath: prepared.iso.path,
    isoName: prepared.iso.name,
    mode: prepared.mode,
    diskNumber: prepared.drive.number,
    serial: prepared.drive.serial,
    totalBytes: prepared.iso.size,
    requiredBytes: prepared.requiredBytes
  }
  await fs.writeFile(join(dir, 'job.json'), JSON.stringify(jobFile), 'utf8')
  await fs.writeFile(join(dir, 'wrapper.ps1'), `\ufeff${WRAPPER_SCRIPT}`, 'utf8')
  await fs.writeFile(join(dir, 'write.ps1'), `\ufeff${WRITE_SCRIPT}`, 'utf8')

  const job: UsbJobState = {
    id,
    phase: 'waiting',
    mode: prepared.mode,
    isoPath: prepared.iso.path,
    isoName: prepared.iso.name,
    isoSize: prepared.iso.size,
    diskNumber: prepared.drive.number,
    driveLabel: prepared.drive.model,
    written: 0,
    total: prepared.iso.size,
    speed: 0,
    startedAt: Date.now()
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
    if (job.phase === 'done') toast('success', 'The bootable USB drive is ready.')
    else if (job.phase === 'error') toast('error', job.error || 'The USB writer failed.')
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
