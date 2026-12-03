import { useState, type FormEvent } from 'react'
import { fmt } from '@/lib/money'
import { estimateRubleMinor, foreignCurrencies } from '@/lib/currencyEstimate'
import { t } from '@/lib/i18n'

const field = 'block min-h-11 w-full rounded-xl bg-[var(--bg)] px-3'

export function BudgetCurrencyEstimate() {
  const [currency, setCurrency] = useState<(typeof foreignCurrencies)[number]>('EUR')
  const [amount, setAmount] = useState('')
  const [rate, setRate] = useState('')
  const [result, setResult] = useState<bigint | null>(null)
  const [invalid, setInvalid] = useState(false)

  function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const estimate = estimateRubleMinor(amount, rate)
    setResult(estimate)
    setInvalid(estimate === null)
  }

  function resetResult() {
    setResult(null)
    setInvalid(false)
  }

  return <details className="card mt-3.5 p-4 space-y-3">
    <summary className="cursor-pointer font-semibold">{t('Справочный расчёт валюты')}</summary>
    <form onSubmit={calculate} className="grid gap-2 sm:grid-cols-3">
      <label className="text-sm">{t('Валюта суммы')}
        <select className={field} value={currency} onChange={event => {
          const selected = foreignCurrencies.find(item => item === event.target.value)
          if (selected) { setCurrency(selected); setRate(''); resetResult() }
        }}>
          {foreignCurrencies.map(code => <option key={code} value={code}>{code}</option>)}
        </select>
      </label>
      <label className="text-sm">{t('Сумма в валюте')}
        <input className={field} inputMode="decimal" maxLength={22} value={amount} onChange={event => { setAmount(event.target.value); resetResult() }} />
      </label>
      <label className="text-sm">{t('Курс, ₽ за единицу')}
        <input className={field} inputMode="decimal" maxLength={15} value={rate} onChange={event => { setRate(event.target.value); resetResult() }} />
      </label>
      <button type="submit" className="press min-h-11 px-3 rounded-xl border border-[var(--line)]">{t('Посчитать в рублях')}</button>
      {invalid && <p role="alert" className="text-sm text-[var(--rose-ink)] sm:col-span-2">{t('Введите сумму и положительный курс.')}</p>}
      {result !== null && <output className="text-sm sm:col-span-2">{t('Ориентир в рублях')}: {fmt(result)}</output>}
    </form>
  </details>
}
