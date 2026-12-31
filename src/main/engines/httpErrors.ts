import type { FileHandle } from 'node:fs/promises'

/**
 * Typed error boundary for the multi-network HTTP engine.
 * Separating lane-scoped faults from task-fatal faults guarantees that one misbehaving
 * CDN mirror, expired proxy, or mismatched ETag/416/404/410 only sidelines that lane
 * instead of aborting or deleting a healthy download on other lanes.
 */

export type LaneErrorReason =
  | 'proxy-auth'
  | 'auth-or-missing'
  | 'rate-limit'
  | 'range-invalid'
  | 'range-unsupported'
  | 'range-changed'
  | 'size-mismatch'
  | 'version-mismatch'
  | 'html-response'
  | 'quota-blocked'
  | 'metered-blocked'
  | 'vpn-blocked'
  | 'network'

export class LaneScopedError extends Error {
  readonly kind = 'lane' as const
  readonly reason: LaneErrorReason
  readonly status?: number
  readonly retryAfterMs?: number

  constructor(
    reason: LaneErrorReason,
    message: string,
    opts?: { status?: number; retryAfterMs?: number; cause?: unknown }
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined)
    this.name = 'LaneScopedError'
    this.reason = reason
    this.status = opts?.status
    this.retryAfterMs = opts?.retryAfterMs
  }
}

export class TaskFatalError extends Error {
  readonly kind = 'task' as const
  readonly code:
    | 'link-expired'
    | 'proxy-auth'
    | 'range-invalid'
    | 'range-unsupported'
    | 'range-changed'
    | 'quota-reached'
    | 'metered-reached'
    | 'disk'
    | 'offline'
    | 'unreachable'
  readonly status?: number

  constructor(
    code: TaskFatalError['code'],
    message: string,
    opts?: { status?: number; cause?: unknown }
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined)
    this.name = 'TaskFatalError'
    this.code = code
    this.status = opts?.status
  }
}

/**
 * Write the full buffer to `position`, looping on short writes (e.g. partial disk/pipe writes).
 * Throws immediately if the OS writes 0 bytes (e.g. ENOSPC / stalled backing store) so the
 * engine can never silently report a truncated file as `completed`.
 */
export async function writeAll(
  handle: FileHandle,
  buffer: Buffer,
  position: number
): Promise<number> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(
      buffer,
      offset,
      buffer.length - offset,
      position + offset
    )
    if (!Number.isFinite(bytesWritten) || bytesWritten <= 0) {
      throw new Error(`Short write at offset ${position + offset}: wrote 0 bytes`)
    }
    offset += bytesWritten
  }
  return offset
}

/**
 * Flush OS page-cache buffers to stable storage prior to rename/completion.
 * Falls back gracefully only when a virtual filesystem explicitly reports EINVAL/ENOTSUP.
 */
export async function syncHandle(handle: FileHandle): Promise<void> {
  try {
    await handle.sync()
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'EINVAL' || code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'EBADF') {
      return
    }
    throw err
  }
}

/** Check whether an error message represents a real HTTP 401/403/404/410 rejection. */
export function isAuthOrMissingStatus(status: number | undefined): boolean {
  return status === 401 || status === 403 || status === 404 || status === 410
}
