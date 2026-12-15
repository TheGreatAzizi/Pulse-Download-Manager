import { useEffect } from 'react'
import { useApp } from '../state'
import { Modal } from './Modal'
import { DonationCard } from './DonationCard'
import { Logo } from './primitives'

export function SupportPrompt({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}): React.JSX.Element {
  const { t, patchSettings } = useApp()

  useEffect(() => {
    if (open) patchSettings({ supportPromptSeen: true })
  }, [open, patchSettings])

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={560}
      label={t.settings.about.promptTitle}
      hideClose
    >
      <div className="p-6">
        <div className="flex flex-col items-center text-center">
          <Logo size={52} glow={false} />
          <h2 className="mt-3 text-[19px] font-bold tracking-tight">
            {t.settings.about.promptTitle}
          </h2>
          <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed text-muted">
            {t.settings.about.promptBody}
          </p>
        </div>
        <div className="mt-4">
          <DonationCard />
        </div>
        <div className="mt-5 flex justify-center">
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost h-9 px-5 text-[12.5px]"
          >
            {t.settings.about.promptDismiss}
          </button>
        </div>
      </div>
    </Modal>
  )
}
