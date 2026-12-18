import { useEffect, useState } from 'react'
import { Power, X } from 'lucide-react'
import { useApp } from '../state'

/** Countdown shown after the last download finishes, with a cancel action. */
export function ShutdownBanner(): React.JSX.Element | null {
  const { shutdownAt, cancelShutdown, t } = useApp()
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!shutdownAt) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [shutdownAt])

  if (!shutdownAt) return null
  const seconds = Math.max(0, Math.ceil((shutdownAt - now) / 1000))

  return (
    <div className="pointer-events-none fixed bottom-12 end-5 z-[95] w-[330px] max-w-[calc(100vw-2.5rem)]">
      <div className="anim-fade pointer-events-auto flex items-start gap-3 rounded-xl2 border border-warn/40 bg-panel p-3.5 shadow-[var(--shadow-overlay)]">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-warn/12 text-warn">
          <Power size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11.5px] font-semibold">{t.shutdown.title}</div>
          <p className="mt-0.5 text-[10px] leading-relaxed text-muted">
            {seconds > 0 ? t.shutdown.body.replace('{seconds}', String(seconds)) : t.shutdown.working}
          </p>
          <button
            type="button"
            className="btn btn-ghost mt-2 h-7 px-2.5 text-[10.5px]"
            onClick={cancelShutdown}
          >
            {t.shutdown.cancel}
          </button>
        </div>
        <button
          type="button"
          className="icon-btn h-6 w-6 shrink-0"
          onClick={cancelShutdown}
          aria-label={t.shutdown.cancel}
        >
          <X size={12} />
        </button>
      </div>
    </div>
  )
}
