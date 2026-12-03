import { t, getI18nLang } from '@/lib/i18n'
import { plural } from '@/lib/utils'

type City = { city?: string; vendors?: number; launchReady?: boolean }

export function AdminCitySupply({ cities }: { cities?: City[] }) {
  const supplied = Array.isArray(cities) ? cities : undefined
  const rows = supplied?.filter(city => typeof city?.city === 'string' && city.city.trim()) ?? []
  const measured = rows.filter(city => typeof city.launchReady === 'boolean')
  const ready = measured.filter(city => city.launchReady === true).length
  const ranks = rows.flatMap(city => city.launchReady === false && typeof city.vendors === 'number' &&
    Number.isSafeInteger(city.vendors) && city.vendors >= 0 ? [{ city, published: city.vendors }] : [])
  const priorities = ranks.sort((a, b) => a.published - b.published).slice(0, 5).map(item => item.city)
  const remaining = rows.filter(city => !priorities.includes(city))
  const language = getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
  const share = measured.length ? new Intl.NumberFormat(language, { style: 'percent' }).format(ready / measured.length) : null

  return <section className="mt-4" aria-label={t('Города')}>
    <h2 className="px-1 mb-2 text-[10px] tracking-[.16em] uppercase text-[var(--soft)] font-semibold">{t('Города')}</h2>
    <div className="card px-4 py-3 space-y-3">
      {supplied?.length === 0 && <p className="text-sm text-[var(--soft)]">{t('Городов с анкетами пока нет')}</p>}
      {supplied?.length !== 0 && rows.length === 0 && <p className="text-sm text-[var(--soft)]">{t('Данные о городах недоступны.')}</p>}
      {rows.length > 0 && <>
        {share ? <p className="text-sm font-semibold tabular">
          {t('К запуску готовы {ready} из {checked} городов с известным статусом ({share})')
            .replace('{ready}', String(ready)).replace('{checked}', String(measured.length)).replace('{share}', share)}
        </p> : <p className="text-sm text-[var(--soft)]">{t('Статус готовности городов недоступен.')}</p>}
        <p className="text-xs text-[var(--soft)]">{t('В отчёте до 20 городов по числу опубликованных анкет.')}</p>
        {priorities.length > 0 && <div>
          <h3 className="text-sm font-semibold">{t('Меньше всего анкет среди городов, ещё не готовых к запуску')}</h3>
          <ol className="mt-1">{priorities.map(city => <CityRow key={city.city} city={city} />)}</ol>
        </div>}
        {remaining.length > 0 && <ul aria-label={t('Остальные города из отчёта')}>
          {remaining.map(city => <CityRow key={city.city} city={city} />)}
        </ul>}
      </>}
    </div>
  </section>
}

function CityRow({ city }: { city: City }) {
  const { vendors } = city
  return <li className="flex items-center flex-wrap gap-2.5 py-2.5 border-b border-[var(--track)] last:border-none">
    <b className="flex-1 min-w-0 break-words text-sm font-medium">{city.city}</b>
    {city.launchReady === true && <span className="shrink-0 rounded-full bg-[var(--sage-soft)] px-2 py-1 text-[10px] font-bold text-[var(--sage-ink)]">{t('готов к запуску')}</span>}
    {typeof vendors === 'number' && Number.isSafeInteger(vendors) && vendors >= 0 && <span className="shrink-0 text-xs text-[var(--soft)] tabular">
      {vendors} {plural(vendors, t('анкета'), t('анкеты'), t('анкет'))}
    </span>}
  </li>
}
