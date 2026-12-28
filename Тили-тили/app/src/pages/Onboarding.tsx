import { useEffect, useRef } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { ArrowLeft, ArrowRight, Mail } from 'lucide-react'
import { t, reloadToRootWithLanguage, key } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import rings from '@/assets/welcome-rings.webp'
import cake from '@/assets/welcome-cake.webp'
import bouquet from '@/assets/welcome-bouquet.webp'
import hall from '@/assets/welcome-hall.webp'
import './welcome.css'

const scenes = [
  { image: rings, title: key('Соберите команду'), description: key('Посмотрите работы фотографов, ведущих и других специалистов.') },
  { image: cake, title: key('Составьте план дня'), description: key('Соберите события по времени и укажите, кто за что отвечает.') },
  { image: bouquet, title: key('Узнайте, кто придёт'), description: key('Гости ответят по своей ссылке. Вы увидите ответы в списке.') },
  { image: hall, title: key('Держите дела в одном месте'), description: key('Сверяйте расходы, договоры и ближайшие задачи.') },
]

export default function Onboarding() {
  const navigate = useNavigate()
  const location = useLocation()
  const { lang } = useStore()
  const params = new URLSearchParams(location.search)
  const step = Number(params.get('welcome'))
  const scene = scenes[step - 1]
  const heading = useRef<HTMLHeadingElement>(null)
  const shouldMoveFocus = useRef(false)
  const nextLanguage = lang === 'ru' ? 'en' : 'ru'

  const showStep = (next: number) => {
    const search = new URLSearchParams(location.search)
    if (next === 0) search.delete('welcome')
    else search.set('welcome', String(next))
    shouldMoveFocus.current = true
    navigate({ pathname: location.pathname, search: search.toString(), hash: location.hash }, { replace: true })
  }

  useEffect(() => {
    if (!shouldMoveFocus.current) return
    shouldMoveFocus.current = false
    heading.current?.focus()
  }, [step])

  return (
    <main className="welcome">
      <header className="welcome-header">
        <span className="welcome-brand font-serif-d">{t('Тили-')}<em>{t('тили')}</em></span>
        <div className="welcome-tools">
          {scene && <button type="button" className="welcome-text" onClick={() => showStep(0)}>{t('Закрыть')}</button>}
          <button type="button" className="welcome-language" lang={nextLanguage}
            aria-label={nextLanguage === 'en' ? 'EN – Switch to English' : 'RU – Переключить на русский'}
            onClick={() => reloadToRootWithLanguage(nextLanguage)}>
            {nextLanguage.toUpperCase()}
          </button>
        </div>
      </header>

      <div className="welcome-body">
        <div className="welcome-art" data-step={scene ? step : 0}>
          <img src={scene?.image ?? rings} alt="" width={832} height={1040} fetchPriority={scene ? 'auto' : 'high'} />
        </div>
        <div className="welcome-content">
          <h1 ref={heading} tabIndex={-1} className="font-serif-d">{scene ? t(scene.title) : t('Спланируйте свадьбу вместе')}</h1>
          <p>{scene ? t(scene.description) : t('Выберите специалистов, пригласите гостей и соберите план свадьбы в одном месте.')}</p>

          {scene ? (
            <>
              <div className="welcome-steps" role="group" aria-label={t('Как это работает')}>
                {scenes.map(({ title }, i) => (
                  <button key={title} type="button" onClick={() => showStep(i + 1)}
                    aria-label={`${t('Слайд')} ${i + 1}`} aria-current={i + 1 === step ? 'step' : undefined}>
                    {i + 1}
                  </button>
                ))}
              </div>
              <div className="welcome-actions">
                <button type="button" className="welcome-back" onClick={() => showStep(step - 1)}>
                  <ArrowLeft size={16} aria-hidden="true" /> {t('Назад')}
                </button>
                {step === scenes.length ? <LoginLink /> : (
                  <button type="button" className="welcome-primary" onClick={() => showStep(step + 1)}>
                    {t('Далее')} <ArrowRight size={18} aria-hidden="true" />
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="welcome-entry">
                <LoginLink />
                <button type="button" className="welcome-text" onClick={() => showStep(1)}>{t('Как это работает')}</button>
              </div>
              <p className="welcome-note">
                <Mail aria-hidden="true" size={18} />
                <span>{t('Вы гость? Откройте ссылку от пары. Вход по SMS не нужен.')}</span>
              </p>
            </>
          )}
        </div>
      </div>
    </main>
  )
}

function LoginLink() {
  return <Link className="welcome-primary" to="/auth">{t('Войти по телефону')} <ArrowRight size={18} aria-hidden="true" /></Link>
}
