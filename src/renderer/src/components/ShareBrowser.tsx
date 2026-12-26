import { useEffect, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  FileUp,
  FolderOpen,
  Monitor,
  Plus,
  RefreshCw,
  Share2,
  Smartphone,
  Wifi,
  X
} from 'lucide-react'
import type { SharePickedFile, ShareTransfer } from '@shared/types'
import { useApp } from '../state'
import { shareCopy, type ShareCopy } from '../shareI18n'
import { cleanIpcError, cn, formatBytes } from '../lib/format'
import { Modal } from './Modal'

function statusLabel(copy: ShareCopy, t: ShareTransfer): string {
  switch (t.status) {
    case 'preparing':
      return copy.preparing
    case 'waiting':
      return copy.waiting
    case 'transferring':
      return t.direction === 'send' ? copy.transferring : copy.receiving
    case 'completed':
      return copy.statusCompleted
    case 'failed':
      return copy.statusFailed
    case 'rejected':
      return copy.statusRejected
    case 'canceled':
      return copy.statusCanceled
    default:
      return t.status
  }
}

export function ShareBrowser(): React.JSX.Element {
  const { lang, shareState, pushToast } = useApp()
  const copy = shareCopy[lang] ?? shareCopy.en
  const [pending, setPending] = useState<SharePickedFile[]>([])
  const [aliasDraft, setAliasDraft] = useState('')
  const [manualIp, setManualIp] = useState('')
  const [dragging, setDragging] = useState(false)
  const [probing, setProbing] = useState(false)

  useEffect(() => {
    void window.pulse.shareDiscover().catch(() => undefined)
  }, [])

  useEffect(() => {
    if (shareState) setAliasDraft(shareState.alias)
  }, [shareState?.alias])

  const state = shareState
  const devices = state?.devices ?? []
  const transfers = state?.transfers ?? []
  const history = state?.history ?? []
  const pendingSize = pending.reduce((sum, f) => sum + f.size, 0)

  const appendPending = (files: SharePickedFile[]): void => {
    if (!files.length) return
    setPending((prev) => {
      const seen = new Set(prev.map((f) => f.path))
      return [...prev, ...files.filter((f) => f.path && !seen.has(f.path))]
    })
  }

  const chooseFiles = async (): Promise<void> => {
    try {
      appendPending(await window.pulse.shareChooseFiles())
    } catch (err) {
      pushToast('error', cleanIpcError(err, copy.chooseFiles))
    }
  }

  const sendTo = async (deviceId: string): Promise<void> => {
    if (!pending.length) {
      pushToast('info', copy.pickFilesFirst)
      return
    }
    const paths = pending.map((f) => f.path)
    try {
      await window.pulse.shareSend(deviceId, paths)
      setPending([])
    } catch (err) {
      pushToast('error', cleanIpcError(err, copy.pickFilesFirst))
    }
  }

  const probe = async (): Promise<void> => {
    const ip = manualIp.trim()
    if (!ip || probing) return
    setProbing(true)
    try {
      const ok = await window.pulse.shareProbe(ip)
      if (ok) {
        pushToast('success', copy.deviceFound)
        setManualIp('')
      } else {
        pushToast('error', copy.deviceNotFound)
      }
    } catch {
      pushToast('error', copy.deviceNotFound)
    } finally {
      setProbing(false)
    }
  }

  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    setDragging(false)
    const anyWindow = window as unknown as {
      pulsePath?: { pathForFile: (f: File) => string }
    }
    const files: SharePickedFile[] = []
    for (const file of Array.from(e.dataTransfer.files)) {
      const path = anyWindow.pulsePath?.pathForFile(file) || ''
      if (path) files.push({ path, name: file.name, size: file.size })
    }
    appendPending(files)
  }

  return (
    <div className="scroll-y min-h-0 flex-1">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-5">
        <header className="flex items-start gap-3">
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand/12 text-brand">
            <Share2 size={20} />
          </div>
          <div className="min-w-0">
            <h1 className="text-[16px] font-bold text-ink">{copy.title}</h1>
            <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{copy.subtitle}</p>
          </div>
        </header>

        {!state?.running ? (
          <div className="rounded-xl2 border border-bad/30 bg-bad/8 p-3.5 text-[12px] text-bad">
            {state?.error || copy.notRunning}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-[11.5px] text-muted">
            <Wifi size={13} className="text-ok" />
            <span>{copy.listening.replace('{port}', String(state.port))}</span>
            <span dir="ltr" className="tabular text-faint">
              {state.ips.join(' · ')}
            </span>
          </div>
        )}

        <section className="rounded-xl2 border border-line/70 bg-panel p-4">
          <h2 className="text-[12px] font-bold text-ink">{copy.thisDevice}</h2>
          <div className="mt-3 flex items-center gap-2">
            <input
              value={aliasDraft}
              onChange={(e) => setAliasDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void window.pulse.shareSetAlias(aliasDraft)
              }}
              placeholder={copy.deviceName}
              className="field h-9 min-w-0 flex-1 px-3 text-[12.5px]"
            />
            <button
              type="button"
              onClick={() => void window.pulse.shareSetAlias(aliasDraft)}
              className="h-9 shrink-0 rounded-lg bg-brand px-3.5 text-[12px] font-semibold text-white transition hover:brightness-110"
            >
              {copy.saveName}
            </button>
          </div>
          <p className="mt-2 text-[10.5px] text-faint" dir="ltr">
            ID: {state?.fingerprint.slice(0, 8) ?? ''}
          </p>
        </section>

        <section
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            'rounded-xl2 border border-dashed p-4 transition',
            dragging ? 'border-brand bg-brand/8' : 'border-line2 bg-panel/60'
          )}
        >
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-elev2 text-muted">
              <FileUp size={16} />
            </div>
            <p className="flex-1 text-[12px] text-muted">{copy.dropHint}</p>
            <button
              type="button"
              onClick={() => void chooseFiles()}
              className="h-9 shrink-0 rounded-lg bg-brand px-3.5 text-[12px] font-semibold text-white transition hover:brightness-110"
            >
              {copy.chooseFiles}
            </button>
          </div>
          {pending.length ? (
            <div className="mt-3 border-t border-line/60 pt-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-ink">
                  {copy.selectedFiles} ({pending.length}) · {formatBytes(pendingSize)}
                </span>
                <button
                  type="button"
                  onClick={() => setPending([])}
                  className="text-[11px] font-medium text-muted transition hover:text-ink"
                >
                  {copy.clearFiles}
                </button>
              </div>
              <ul className="space-y-1.5">
                {pending.map((f) => (
                  <li
                    key={f.path}
                    className="flex items-center gap-2 rounded-lg bg-elev/60 px-2.5 py-1.5 text-[12px]"
                  >
                    <span className="min-w-0 flex-1 truncate text-ink" title={f.path}>
                      {f.name}
                    </span>
                    <span className="tabular text-faint">{formatBytes(f.size)}</span>
                    <button
                      type="button"
                      aria-label={copy.remove}
                      title={copy.remove}
                      onClick={() => setPending((prev) => prev.filter((x) => x.path !== f.path))}
                      className="grid h-6 w-6 place-items-center rounded-md text-faint transition hover:bg-elev2 hover:text-ink"
                    >
                      <X size={13} />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-faint">{copy.sendHint}</p>
            </div>
          ) : null}
        </section>

        <section className="rounded-xl2 border border-line/70 bg-panel p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[12px] font-bold text-ink">{copy.nearby}</h2>
            <button
              type="button"
              onClick={() => void window.pulse.shareDiscover().catch(() => undefined)}
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium text-muted transition hover:bg-elev2 hover:text-ink"
            >
              <RefreshCw size={13} />
              {copy.refresh}
            </button>
          </div>
          {devices.length ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {devices.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => void sendTo(d.id)}
                  className="flex items-center gap-3 rounded-xl border border-line/70 bg-elev/40 p-3 text-start transition hover:border-brand/50 hover:bg-elev2/60"
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand/12 text-brand">
                    {d.deviceType === 'mobile' ? <Smartphone size={18} /> : <Monitor size={18} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-semibold text-ink">
                      {d.alias}
                    </span>
                    <span className="block truncate text-[11px] text-faint">
                      {[d.deviceModel, d.ip].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {pending.length ? (
                    <span className="shrink-0 text-brand">
                      <ArrowUpRight size={16} />
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : (
            <div className="mt-3 rounded-lg bg-elev/50 px-3.5 py-4 text-center">
              <p className="text-[12px] font-semibold text-ink">{copy.noDevices}</p>
              <p className="mx-auto mt-1 max-w-sm text-[11px] leading-relaxed text-muted">
                {copy.noDevicesHint}
              </p>
            </div>
          )}

          <div className="mt-3 flex items-center gap-2 border-t border-line/60 pt-3">
            <input
              value={manualIp}
              onChange={(e) => setManualIp(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void probe()
              }}
              placeholder={copy.manualIpPlaceholder}
              dir="ltr"
              className="field h-9 min-w-0 flex-1 px-3 text-left text-[12.5px] tabular"
            />
            <button
              type="button"
              disabled={probing || !manualIp.trim()}
              onClick={() => void probe()}
              className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-elev2 px-3 text-[12px] font-semibold text-ink transition hover:bg-elev2/70 disabled:opacity-50"
            >
              <Plus size={14} />
              {copy.addDevice}
            </button>
          </div>
          <p className="mt-1.5 text-[10.5px] text-faint">{copy.manualIp}</p>
        </section>

        <section className="rounded-xl2 border border-line/70 bg-panel p-4">
          <h2 className="text-[12px] font-bold text-ink">{copy.transfers}</h2>
          {transfers.length ? (
            <ul className="mt-3 space-y-2.5">
              {transfers.map((tr) => {
                const pct =
                  tr.totalSize > 0
                    ? Math.min(100, Math.round((tr.doneBytes / tr.totalSize) * 100))
                    : 0
                return (
                  <li key={tr.id} className="rounded-lg bg-elev/50 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-muted">
                        {tr.direction === 'send' ? <ArrowUpRight size={15} /> : <ArrowDownLeft size={15} />}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-ink">
                        {tr.fileNames.join(', ')}
                      </span>
                      <span className="shrink-0 text-[11px] tabular text-faint">
                        {formatBytes(tr.doneBytes)} / {formatBytes(tr.totalSize)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void window.pulse.shareCancel(tr.id)}
                        className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-bad transition hover:bg-bad/10"
                      >
                        {copy.cancel}
                      </button>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-elev2">
                      <div
                        className="h-full rounded-full bg-brand transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <p className="mt-1 text-[10.5px] text-faint">
                      {tr.peerAlias} · {statusLabel(copy, tr)}
                    </p>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="mt-2 text-[11.5px] text-muted">{copy.noTransfers}</p>
          )}
        </section>

        <section className="rounded-xl2 border border-line/70 bg-panel p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[12px] font-bold text-ink">{copy.history}</h2>
            <button
              type="button"
              onClick={() =>
                void window.pulse.shareOpenFolder().catch((err) =>
                  pushToast('error', cleanIpcError(err, copy.openFolder))
                )
              }
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium text-muted transition hover:bg-elev2 hover:text-ink"
            >
              <FolderOpen size={13} />
              {copy.openFolder}
            </button>
          </div>
          {history.length ? (
            <ul className="mt-3 space-y-1.5">
              {history.map((tr) => (
                <li
                  key={tr.id}
                  className="flex items-center gap-2 rounded-lg bg-elev/50 px-3 py-2 text-[12px]"
                >
                  <span className="text-muted">
                    {tr.direction === 'send' ? <ArrowUpRight size={14} /> : <ArrowDownLeft size={14} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">
                      {tr.fileNames.join(', ')}
                    </span>
                    <span className="block truncate text-[10.5px] text-faint">
                      {tr.peerAlias} · {formatBytes(tr.totalSize)} · {statusLabel(copy, tr)}
                      {tr.error ? ` · ${tr.error}` : ''}
                    </span>
                  </span>
                  {tr.localPath ? (
                    <button
                      type="button"
                      onClick={() =>
                        void window.pulse.shareOpen(tr.localPath as string).catch((err) =>
                          pushToast('error', cleanIpcError(err, copy.open))
                        )
                      }
                      className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-brand transition hover:bg-brand/10"
                    >
                      {copy.open}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[11.5px] text-muted">{copy.noHistory}</p>
          )}
        </section>
      </div>
    </div>
  )
}

export function ShareIncomingModal(): React.JSX.Element | null {
  const { lang, shareState } = useApp()
  const copy = shareCopy[lang] ?? shareCopy.en
  const incoming = shareState?.incoming
  if (!incoming) return null
  const respond = (accept: boolean): void => {
    void window.pulse.shareRespond(incoming.promptId, accept).catch(() => undefined)
  }
  return (
    <Modal
      open
      onClose={() => respond(false)}
      width={448}
      hideClose
      className="border-line2"
      label={copy.incomingTitle}
    >
      <div className="p-5">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-brand/12 text-[15px] font-bold text-brand">
            {incoming.fromAlias.trim().charAt(0).toUpperCase() || '?'}
          </span>
          <div className="min-w-0">
            <h2 className="text-[14px] font-bold text-ink">{copy.incomingTitle}</h2>
            <p className="truncate text-[12px] text-muted">
              {copy.incomingFrom.replace('{name}', incoming.fromAlias)}
            </p>
          </div>
        </div>
        <ul className="scroll-y mt-4 max-h-44 space-y-1.5 pe-1">
          {incoming.files.map((f) => (
            <li
              key={f.id}
              className="flex items-center gap-2 rounded-lg bg-elev/60 px-2.5 py-1.5 text-[12px]"
            >
              <span className="min-w-0 flex-1 truncate text-ink">{f.fileName}</span>
              <span className="tabular text-faint">{formatBytes(f.size)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[11.5px] text-muted">
          {copy.totalSize}: <span className="tabular font-semibold text-ink">{formatBytes(incoming.totalSize)}</span>
        </p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={() => respond(false)}
            className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-elev2 text-[12.5px] font-semibold text-ink transition hover:bg-elev2/70"
          >
            <X size={15} />
            {copy.reject}
          </button>
          <button
            type="button"
            onClick={() => respond(true)}
            className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand text-[12.5px] font-semibold text-white transition hover:brightness-110"
          >
            <Check size={15} />
            {copy.accept}
          </button>
        </div>
      </div>
    </Modal>
  )
}
