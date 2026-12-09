import { useState } from 'react'
import { getI18nLang, key, t } from '@/lib/i18n'
import { eveningPhotoWindow } from '@/lib/goldenHour'

// City centers and region time zones from the project catalog. Sochi coordinates are from the archive.
const cities = [
  { name: key('Уфа'), lat: 54.7388, lon: 55.9721, zone: 'Asia/Yekaterinburg' },
  { name: key('Москва'), lat: 55.7558, lon: 37.6173, zone: 'Europe/Moscow' },
  { name: key('Санкт-Петербург'), lat: 59.9343, lon: 30.3351, zone: 'Europe/Moscow' },
  { name: key('Казань'), lat: 55.7963, lon: 49.1088, zone: 'Europe/Moscow' },
  { name: key('Екатеринбург'), lat: 56.8389, lon: 60.6057, zone: 'Asia/Yekaterinburg' },
  { name: key('Сибай'), lat: 52.7181, lon: 58.6658, zone: 'Asia/Yekaterinburg' },
  { name: key('Баймак'), lat: 52.593, lon: 58.3224, zone: 'Asia/Yekaterinburg' },
  { name: key('Сочи'), lat: 43.5855, lon: 39.7231, zone: 'Europe/Moscow' },
] as const

const field = 'mt-1 block w-full min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 text-sm'

export function GoldenHourCalculator({ defaultDate, defaultCity }: {
  defaultDate?: string | null; defaultCity?: string | null
}) {
  const [editedDate, setDate] = useState<string | null>(null)
  const [editedCity, setCity] = useState<string | null>(null)
  const [travel, setTravel] = useState('')
  const [opened, setOpened] = useState(false)
  const date = editedDate ?? defaultDate ?? ''
  const city = cities.find(item => item.name === (editedCity ?? defaultCity))
  const times = opened && city && date ? eveningPhotoWindow(date, city.lat, city.lon) : null
  const travelMinutes = Number(travel)
  const validTravel = Number.isInteger(travelMinutes) && travelMinutes >= 0 && travelMinutes <= 1440
  const locale = getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
  const clock = (timestamp: number) => new Intl.DateTimeFormat(locale, {
    timeZone: city?.zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(timestamp)
  const departure = times && validTravel && travelMinutes > 0
    ? new Intl.DateTimeFormat(locale, {
        timeZone: city?.zone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(times.start - travelMinutes * 60_000)
    : null

  return (
    <details className="rounded-[26px] px-5 bg-[var(--card)]" onToggle={e => { if (e.currentTarget.open) setOpened(true) }}>
      <summary className="cursor-pointer py-3.5 min-h-11 text-sm font-semibold">{t('Съёмка перед закатом')}</summary>
      {opened && (
        <div className="pb-5">
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[12px]">{t('Город съёмки')}
              <select className={field} value={city?.name ?? ''} onChange={e => setCity(e.target.value)}>
                <option value="">{t('Выберите город съёмки')}</option>
                {cities.map(item => <option value={item.name} key={item.name}>{t(item.name)}</option>)}
              </select>
            </label>
            <label className="text-[12px]">{t('Дата съёмки')}
              <input className={field} type="date" value={date} onChange={e => setDate(e.target.value)} />
            </label>
            <label className="text-[12px]">{t('Время на дорогу, мин')}
              <input className={field} type="number" min={0} max={1440} value={travel}
                aria-invalid={!validTravel} aria-describedby={!validTravel ? 'photo-travel-error' : undefined}
                onChange={e => setTravel(e.target.value)} />
            </label>
          </div>
          {!validTravel && <p id="photo-travel-error" role="status" className="mt-3 text-[12px]">{t('Введите целое число минут от 0 до 1440.')}</p>}
          <div aria-live="polite">
            {times ? (
              <dl className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
                <div><dt>{t('Начало съёмки')}</dt><dd className="font-semibold tabular">{clock(times.start)}</dd></div>
                <div><dt>{t('Закат')}</dt><dd className="font-semibold tabular">{clock(times.sunset)}</dd></div>
                {departure && <div className="col-span-2"><dt>{t('Выезд к месту съёмки')}</dt><dd className="font-semibold tabular">{departure}</dd></div>}
              </dl>
            ) : city && date ? <p className="mt-3 text-[12px]">{t('Для этой даты закат не удалось рассчитать.')}</p> : null}
          </div>
          <p className="mt-3 text-[11px] opacity-70">{t('Ориентир для съёмки — час до заката по местному времени. Погода и рельеф могут менять освещение.')}</p>
        </div>
      )}
    </details>
  )
}
