/**
 * Windows NTFS sparse staging files via `koffi` + `kernel32.dll` (`FSCTL_SET_SPARSE`).
 *
 * On NTFS, writing at a high offset inside a newly created file forces Windows to
 * synchronously zero-fill every byte from EOF to that offset, effectively writing
 * multi-GB parallel downloads twice. Marking the `.pulse-part` staging file sparse
 * lets unwritten gaps read as zeros with zero disk write stalls.
 *
 * Safe optimization only: silently returns `false` on non-Windows, exFAT, FAT32,
 * or whenever `koffi` cannot load. Never throws.
 */

const GENERIC_WRITE = 0x40000000
const SHARE_ALL = 0x7 // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
const OPEN_EXISTING = 3
const FSCTL_SET_SPARSE = 0x900c4
const INVALID_HANDLE = BigInt.asUintN(64, -1n)

interface Kernel32Api {
  createFile: { async: (...args: unknown[]) => void }
  deviceIoControl: { async: (...args: unknown[]) => void }
  closeHandle: { async: (...args: unknown[]) => void }
  address: (handle: unknown) => bigint
}

let kernel32Promise: Promise<Kernel32Api | null> | null = null

function loadKernel32(): Promise<Kernel32Api | null> {
  if (!kernel32Promise) {
    kernel32Promise = (async (): Promise<Kernel32Api | null> => {
      try {
        const mod = await import('koffi')
        const koffi = (mod as unknown as { default?: typeof import('koffi') }).default ?? mod
        const lib = koffi.load('kernel32.dll')
        return {
          createFile: lib.func(
            'void * __stdcall CreateFileW(const char16_t *name, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *template)'
          ),
          deviceIoControl: lib.func(
            'int __stdcall DeviceIoControl(void *handle, uint32_t code, void *input, uint32_t inputSize, void *output, uint32_t outputSize, _Out_ uint32_t *returned, void *overlapped)'
          ),
          closeHandle: lib.func('int __stdcall CloseHandle(void *handle)'),
          address: (handle: unknown) => koffi.address(handle)
        }
      } catch {
        return null
      }
    })()
  }
  return kernel32Promise
}

function invokeAsync<T>(
  fn: { async: (...args: unknown[]) => void },
  ...args: unknown[]
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    fn.async(...args, (err: unknown, result: T) => {
      if (err) reject(err)
      else resolve(result)
    })
  })
}

/** Mark an existing staging file as NTFS sparse on Windows. Returns true if set. Never throws. */
export async function markSparse(filePath: string): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const api = await loadKernel32()
  if (!api) return false
  try {
    const handle = await invokeAsync<unknown>(
      api.createFile,
      filePath,
      GENERIC_WRITE,
      SHARE_ALL,
      null,
      OPEN_EXISTING,
      0,
      null
    )
    if (api.address(handle) === INVALID_HANDLE) return false
    try {
      const returned = [0]
      const ok = await invokeAsync<number>(
        api.deviceIoControl,
        handle,
        FSCTL_SET_SPARSE,
        null,
        0,
        null,
        0,
        returned,
        null
      )
      return ok !== 0
    } finally {
      await invokeAsync(api.closeHandle, handle).catch(() => undefined)
    }
  } catch {
    return false
  }
}
