import { useId, useState } from 'react'
import { Play } from 'lucide-react'
import type { components } from '@/lib/api/schema'
import { t } from '@/lib/i18n'
import { portfolioVideoItems } from '@/lib/vendorVideo'

export function VendorPortfolioVideos({ media }: { media: components['schemas']['VendorDetail']['media'] }) {
  const [active, setActive] = useState<string | null>(null)
  const id = useId()
  const videos = portfolioVideoItems(media)
  if (active && !videos.some(video => video.playerUrl === active)) setActive(null)
  if (!videos.length) return null

  return <section className="px-5 mt-4" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`} className="font-serif-d text-[21px] mb-2">{t('Видеопортфолио')}</h2>
    <div className="space-y-2">
      {videos.map(({ provider, playerUrl, watchUrl, duration }, index) => {
        const open = active === playerUrl
        const controls = `${id}-${index}`
        const providerLabel = t(provider)
        const time = duration === null ? null : `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, '0')}`
        return <div className="card overflow-hidden" key={playerUrl}>
          <button type="button" aria-expanded={open} aria-controls={controls}
            className="press w-full min-h-12 px-4 py-2 text-[12px] text-left font-semibold flex items-center gap-2"
            onClick={() => setActive(open ? null : playerUrl)}>
            <Play aria-hidden="true" size={14} />{t(open ? 'Свернуть видео' : 'Смотреть видео')} {index + 1} · {providerLabel}
            {time && <span className="ml-auto text-[11px] font-medium tabular-nums text-[var(--soft)]">{time}</span>}
          </button>
          <div id={controls} hidden={!open}>
            {open && <>
              <iframe src={playerUrl} title={`${t('Видео')} ${index + 1} · ${providerLabel}`}
                sandbox="allow-scripts allow-same-origin" referrerPolicy="origin"
                allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen
                className="block w-full aspect-video border-0" />
              <a href={watchUrl} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center px-4 text-[11.5px] font-semibold underline">{t('Открыть на видеоплощадке')} · {providerLabel}</a>
            </>}
          </div>
        </div>
      })}
    </div>
  </section>
}
