import { useState } from 'react'
import { useNavigate } from 'react-router'
import { AsyncState, ready } from '@/components/AsyncState'
import { CityPicker } from '@/components/CityPicker'
import { getCategories } from '@/lib/api/catalog'
import { useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { replacementCriteria, replacementSearchRoute } from '@/lib/replacementSearch'

export function UrgentReplacementSearch({ initialCity, initialDate }: {
  initialCity?: string | null
  initialDate?: string | null
}) {
  const navigate = useNavigate()
  const categories = useApi(getCategories, [])
  const [category, setCategory] = useState('')
  const [cityDraft, setCity] = useState<string | null>(null)
  const [choosingCity, setChoosingCity] = useState(false)
  const [dateDraft, setDate] = useState<string | null>(null)
  const city = cityDraft ?? initialCity ?? ''
  const date = dateDraft ?? initialDate ?? ''
  const options = ready(categories) && !categories.refreshing ? categories.data ?? [] : []
  const chosenId = category && options.find(option => option.id === category)?.id
  const criteria = replacementCriteria(date, city)
  const inputClass = 'block min-h-11 w-full min-w-0 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3'

  return <><form className="mt-3 space-y-3 text-[13px]" onSubmit={event => {
    event.preventDefault()
    if (chosenId && criteria) navigate(replacementSearchRoute(chosenId, criteria))
  }}>
    <AsyncState q={categories} />
    <label className="block space-y-1">
      <span>{t('Категория')}</span>
      <select className={inputClass} value={category} onChange={event => setCategory(event.target.value)}
        required disabled={!options.length}>
        <option value="" disabled>{t('Выберите категорию')}</option>
        {options.map(option => option.id && <option key={option.id} value={option.id}>{t(option.title ?? option.id)}</option>)}
      </select>
    </label>
    <div className="grid min-w-0 grid-cols-1 gap-3 min-[380px]:grid-cols-2">
      <div className="block min-w-0 space-y-1">
        <span>{t('Город')}</span>
        <button type="button" aria-label={[t('Город'), city || t('Выбор города')].join(' · ')}
          aria-haspopup="dialog" aria-expanded={choosingCity} onClick={() => setChoosingCity(true)}
          className={`${inputClass} text-left`}>{city || t('Выбор города')}</button>
      </div>
      <label className="block min-w-0 space-y-1">
        <span>{t('Дата замены')}</span>
        <input className={inputClass} type="date" value={date} onChange={event => setDate(event.target.value)} required />
      </label>
    </div>
    {(!chosenId || !criteria) && <p className="text-[var(--soft)]">{t('Выберите категорию, город и дату.')}</p>}
    <button type="submit" disabled={!chosenId || !criteria}
      className="press min-h-11 rounded-full bg-[var(--ink)] px-4 font-semibold text-[var(--bg)] disabled:opacity-50">
      {t('Найти замену')}
    </button>
  </form>
  {choosingCity && <CityPicker onPick={picked => { setCity(picked.n); setChoosingCity(false) }}
    onClose={() => setChoosingCity(false)} />}
  </>
}
