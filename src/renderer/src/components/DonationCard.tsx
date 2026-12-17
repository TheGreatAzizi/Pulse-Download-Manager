import { Copy, ExternalLink, Heart, Wallet } from 'lucide-react'
import { useApp } from '../state'

export const DONATION_WALLETS: Array<{ label: string; address: string }> = [
  { label: 'USDT · BEP20 (BNB Chain)', address: '0x026aa48a8464424949e6AcAe52DE78DFb83203E4' },
  { label: 'USDT · Polygon PoS', address: '0x026aa48a8464424949e6AcAe52DE78DFb83203E4' },
  { label: 'TON', address: 'UQD_LJ0950yxxtmbnRyktCIIspWJOHvXvTU9VPX4EwAm03qa' },
  { label: 'TRX · Tron', address: 'TXFe5kA7k4nAzf5FPUhZsDsdarJx639Rj2' }
]

export function DonationCard(): React.JSX.Element {
  const { t, pushToast } = useApp()

  const copyWallet = async (address: string): Promise<void> => {
    await window.pulse.writeClipboard(address)
    pushToast('success', t.settings.about.copied)
  }

  return (
    <div className="w-full overflow-hidden rounded-xl border border-line bg-elev/25 text-start">
      <div className="flex items-start gap-2.5 border-b border-line/60 px-4 py-2.5">
        <Wallet size={15} className="mt-0.5 shrink-0 text-brand" />
        <div>
          <div className="text-[13px] font-semibold">{t.settings.about.donations}</div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
            {t.settings.about.donationsHint}
          </p>
        </div>
      </div>
      <div className="divide-y divide-line/60">
        {DONATION_WALLETS.map((wallet) => (
          <div key={wallet.label} className="flex items-center gap-2 px-4 py-2">
            <div className="min-w-0 flex-1">
              <div className="text-[10.5px] font-semibold text-muted">{wallet.label}</div>
              <div className="mt-0.5 break-all font-mono text-[10.5px] leading-relaxed text-faint" dir="ltr">
                {wallet.address}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void copyWallet(wallet.address)}
              className="btn btn-ghost h-7 shrink-0 px-2 text-[11px]"
            >
              <Copy size={11} />
              {t.settings.about.copy}
            </button>
          </div>
        ))}
        <div className="px-4 py-2">
          <button
            type="button"
            onClick={() => window.pulse.openExternal('https://daramet.com/AziziWarmCorner')}
            className="flex w-full items-center gap-2 text-start text-[11.5px] text-brand transition hover:underline"
          >
            <Heart size={12} />
            {t.settings.about.rialSupport}
            <ExternalLink size={10} className="ms-auto" />
          </button>
        </div>
      </div>
    </div>
  )
}
