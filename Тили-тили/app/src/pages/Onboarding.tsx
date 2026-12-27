import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ChevronLeft, ChevronRight, Mail } from 'lucide-react'
import { cn } from '@/lib/utils'
import { t, reloadToRootWithLanguage, key } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import portrait from '@/assets/welcome.jpg'
import './welcome.css'

const scenes = [
  { title: key('Все специалисты'), text: key('Выбирайте фотографов, ведущих и других специалистов для свадьбы. В каталоге 35 категорий.') },
  { title: key('Один день'), text: key('Составьте расписание свадьбы и запасной план на случай дождя. Сообщите команде, если время изменится.') },
  { title: key('Гости без хаоса'), text: key('Отправьте приглашения по личным ссылкам. Узнайте, кто придёт, и распределите гостей по столам.') },
  { title: key('Одно приложение'), text: key('Паре доступны бюджет и список дел. У подрядчиков есть свой кабинет с заявками и календарём.') },
]

export default function Onboarding() {
  const nav = useNavigate()
  const [i, setI] = useState(0)
  const { lang } = useStore()
  const s = scenes[i]
  const last = i === scenes.length - 1
  return (
    <main className="welcome">
      <header className="flex justify-between items-center gap-2">
        <span className="font-serif-d text-[22px]">{t('Тили-')}<em className="text-[var(--rose-ink)]">{t('тили')}</em></span>
        <div className="flex items-center gap-2">
          <button onClick={() => reloadToRootWithLanguage(lang === 'ru' ? 'en' : 'ru')}
            className="text-[13px] font-semibold text-[var(--rose-ink)] press w-11 h-11 rounded-full bg-[var(--rose-soft)]">{lang === 'ru' ? 'EN' : 'RU'}</button>
          <button onClick={() => nav('/auth')} className="text-sm text-[var(--ink2)] font-medium press onboarding-press min-h-11 px-1">{t('Пропустить')}</button>
        </div>
      </header>

      <div className="welcome-art" aria-hidden="true">
        <div aria-hidden="true" className="pointer-events-none absolute top-0 left-0 -z-10 size-2/3 rounded-full bg-[var(--rose-soft)] blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute bottom-0 right-0 -z-10 size-1/2 rounded-full bg-[var(--sage-soft)] blur-3xl" />
        <img src={portrait} alt="" width="1254" height="1254" />
        <svg viewBox="0 0 300 300" fill="currentColor">
          <path d="M25 102 Q34 101 35 88 Q36 101 45 102 Q36 103 35 116 Q34 103 25 102Z" />
          <path d="M217 29 Q225 28 226 17 Q227 28 235 29 Q227 30 226 41 Q225 30 217 29Z" />
          <circle cx="212" cy="19" r="2" /><circle cx="45" cy="81" r="2" />
        </svg>
      </div>

      <div className="welcome-info text-center">
        <div aria-live="polite" aria-atomic="true">
          <div key={i} className="welcome-copy">
            <h1 className="font-serif-d leading-tight">{t(s.title)}</h1>
            <p className="text-[var(--ink2)] leading-relaxed mt-3">{t(s.text)}</p>
          </div>
        </div>
        <div className="flex justify-center gap-2">
          {scenes.map((_, k) => (
            <button key={k} onClick={() => setI(k)} aria-label={`${t('Слайд')} ${k + 1}`}
              aria-current={k === i ? 'step' : undefined} className="w-11 h-11 grid place-items-center press">
              <span className={cn('h-1.5 rounded-full', k === i ? 'w-6 bg-[var(--rose-deep)]' : 'w-1.5 bg-[var(--soft)]')} />
            </button>
          ))}
        </div>
        <div className="flex gap-3 mt-2">
          {i > 0 && (
            <button onClick={() => setI(i - 1)} className="press w-[54px] h-[54px] rounded-full bg-[var(--card)] flex items-center justify-center" style={{ boxShadow: 'var(--shadow)' }} aria-label={t('Назад')}>
              <ChevronLeft size={20} />
            </button>
          )}
          <button onClick={() => last ? nav('/auth') : setI(i + 1)}
            className={cn('press flex-1 min-h-[54px] rounded-full grad text-[var(--on-grad)] font-semibold tracking-wide flex items-center justify-center gap-2', last && 'onboarding-press')}
            style={{ boxShadow: 'var(--shadow-lift)' }}>
            {last ? t('Начать') : t('Далее')} <ChevronRight size={18} />
          </button>
        </div>
        <p className="welcome-note text-[var(--ink2)] text-sm">
          <Mail aria-hidden="true" size={17} className="text-[var(--rose-deep)] shrink-0" />
          {t('Вы гость? Откройте ссылку от пары. Вход по SMS не нужен.')}
        </p>
      </div>
    </main>
  )
}
