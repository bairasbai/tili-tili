import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import { t } from '@/lib/i18n'
import { firstInstantOfLocalDate } from '@/lib/orderTime'
import { daysUntil } from '@/lib/weddingDate'

export function InvitationMonogram({ title }: { title?: string }) {
  const names = title?.trim().split(/\s+(?:и|and|&|\+|—|–)\s+/iu) ?? []
  const first = names[0]?.match(/^\p{L}/u)?.[0]?.toLocaleUpperCase()
  const second = names[1]?.match(/^\p{L}/u)?.[0]?.toLocaleUpperCase()
  return <div className="mx-auto grid size-[4.25rem] shrink-0 place-items-center rounded-full border border-current p-1" aria-hidden="true">
    <span className="grid h-full w-full place-items-center rounded-full border border-current font-serif-d text-xl">
      {first && second ? `${first} & ${second}` : '♥'}
    </span>
  </div>
}

const secondsPerDay = 86_400

export function InvitationCountdown({ date, timeZone }: { date?: string | null; timeZone?: string }) {
  const [now, setNow] = useState(Date.now)
  const [hidden, setHidden] = useState(false)
  const target = useMemo(() => date && timeZone ? firstInstantOfLocalDate(date, timeZone) : null, [date, timeZone])
  const seconds = target === null ? daysUntil(date ?? null, new Date(now)) * secondsPerDay : Math.ceil((target - now) / 1000)
  const future = seconds > 0

  useEffect(() => {
    if (!future || hidden) return
    const tick = () => setNow(Date.now())
    const id = window.setInterval(tick, target === null ? 60_000 : 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      document.removeEventListener('visibilitychange', tick)
      window.clearInterval(id)
    }
  }, [target, future, hidden])

  if (!future) return null
  const days = Math.floor(seconds / secondsPerDay)
  const units = [
    { label: t('дн.'), value: String(days) },
    { label: t('ч.'), value: String(Math.floor(seconds / 3600) % 24).padStart(2, '0') },
    { label: t('мин.'), value: String(Math.floor(seconds / 60) % 60).padStart(2, '0') },
    { label: t('сек.'), value: String(seconds % 60).padStart(2, '0') },
  ]

  return <section aria-label={t('До свадебного дня')} className="mx-auto mt-8 max-w-sm border-y border-current/20 py-3">
    {!hidden && <>
      <p className="text-[13px]">{t('До свадебного дня')}</p>
      <dl aria-live="off" className={target === null ? 'mt-2' : 'mt-2 grid grid-cols-4 divide-x divide-current/20'}>
        {(target === null ? units.slice(0, 1) : units).map(({ label, value }) =>
          <div key={label} className="flex flex-col-reverse items-center px-1">
            <dt className="text-[11px]">{label}</dt>
            <dd className="font-serif-d text-xl tabular-nums">{value}</dd>
          </div>)}
      </dl>
    </>}
    <button type="button" className="press min-h-11 px-3 text-[12px] underline underline-offset-4"
      onClick={() => { setNow(Date.now()); setHidden(value => !value) }}>
      {t(hidden ? 'Показать отсчёт' : 'Скрыть отсчёт')}
    </button>
  </section>
}

export function InvitationAudio() {
  const context = useRef<AudioContext | null>(null)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)

  const close = useCallback(() => {
    const active = context.current
    context.current = null
    if (active) void active.close().catch(() => {})
  }, [])
  const stop = useCallback(() => {
    close()
    setPlaying(false)
  }, [close])

  useLayoutEffect(() => {
    const onVisibilityChange = () => { if (document.hidden) stop() }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      close()
    }
  }, [close, stop])

  async function toggle() {
    if (context.current) { stop(); return }
    setFailed(false)
    let next: AudioContext | undefined
    try {
      const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Audio) { setFailed(true); return }
      next = new Audio()
      context.current = next
      await next.resume()
      if (context.current !== next) return
      const volume = next.createGain()
      volume.gain.setValueAtTime(0.001, next.currentTime)
      volume.gain.linearRampToValueAtTime(0.024, next.currentTime + 1.4)
      volume.connect(next.destination)
      for (const frequency of [220, 277.18, 329.63, 415.3]) {
        const voice = next.createOscillator()
        voice.frequency.value = frequency
        voice.connect(volume)
        voice.start()
      }
      setPlaying(true)
    } catch {
      if (next && context.current !== next) return
      stop()
      setFailed(true)
    }
  }

  return <div className="flex flex-col items-center gap-1">
    <button type="button"
      onClick={() => void toggle()} className="press inline-flex min-h-11 items-center gap-2 rounded-full border border-current/40 px-4 text-[13px]">
      {playing ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
      {t(playing ? 'Выключить звук' : 'Включить звук')}
    </button>
    {failed && <p role="status" className="text-[12px]">{t('Не удалось воспроизвести звук.')}</p>}
  </div>
}
