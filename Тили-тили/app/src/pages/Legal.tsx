import { z } from 'zod'
import { useId, type MouseEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { TopBar } from '@/components/chrome'
import { getI18nLang, t } from '@/lib/i18n'
import { LEGAL_TEXT_VERSION, formatRedaction } from '@/lib/legal'

/*
 * Юридические документы.
 *
 * Тексты — ЧЕРНОВИК. По решению владельца (План ч. 17, п. 5) оферту и политику
 * обработки персональных данных до публичного запуска проверяет практикующий
 * юрист РФ. Здесь сделан рабочий каркас: экраны существуют, на них ведут
 * ссылки с формы входа, согласие фиксируется — заменить остаётся только текст.
 */

function Draft() {
  return (
    <div className="card-s px-4 py-3 mt-3 text-sm leading-relaxed" style={{ background: 'var(--honey)', color: 'var(--ink)' }}>
      <b>{t('Черновик.')}</b> {t('Текст не проверен юристом и не является публичной офертой. До запуска подлежит замене.')}
    </div>
  )
}

/*
 * Редакция текста, который человек сейчас читает.
 *
 * Экраны стояли без номера и без даты. Согласие при этом фиксируется именно
 * по номеру редакции — и человек подписывался под числом, которого нигде не
 * видел. Теперь оно на экране, и это то же самое число, что уходит в базу:
 * его называет сборка, а экран входа сверяет с серверным (`lib/legal.ts`).
 */
function Redaction() {
  return (
    <p className="text-sm text-[var(--ink2)] mt-3 px-1">
      {t('Редакция от')} {formatRedaction(LEGAL_TEXT_VERSION, getI18nLang())}
    </p>
  )
}

function Section({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <div className="card p-5 mt-3">
      <h2 id={id} tabIndex={id ? -1 : undefined} className="scroll-mt-4 font-serif-d text-lg leading-snug">{title}</h2>
      <div className="text-base text-[var(--ink2)] leading-relaxed mt-2 space-y-2 break-words">{children}</div>
    </div>
  )
}

const contactEmail = z.email()

function DraftOperator() {
  const name = import.meta.env.VITE_LEGAL_OPERATOR_NAME?.trim()
  const details = import.meta.env.VITE_LEGAL_OPERATOR_DETAILS?.trim()
  const email = import.meta.env.VITE_LEGAL_PRIVACY_EMAIL?.trim()
  if (!name || !contactEmail.safeParse(email).success) return null

  return (
    <Section title={t('Реквизиты оператора для согласования')}>
      <p>{name}</p>
      {details && <p>{details}</p>}
      <p>{t('Адрес для запросов по данным')}: {email}</p>
    </Section>
  )
}

type DocumentName = 'offer' | 'privacy'
type Heading = { id: string; title: string }

const documentTitles = {
  offer: ['1. Кто оказывает услугу', '2. Площадка не является стороной сделки', '3. Правила размещения анкет', '4. Отзывы', '5. Возраст'],
  privacy: ['1. Какие данные собираем', '2. Зачем', '3. Где хранятся', '4. Как удалить', '5. Гости'],
}

const jumpLink = 'inline-flex min-h-11 items-center rounded text-[var(--rose-deep)] underline underline-offset-2 focus-visible:outline-2'

function jumpTo(event: MouseEvent<HTMLAnchorElement>, id: string) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  const destination = document.getElementById(id)
  if (!destination) return
  event.preventDefault()
  destination.focus({ preventScroll: true })
  destination.scrollIntoView?.({ block: 'start', behavior: 'instant' })
}

function LegalPage({ name, title, subtitle }: { name: DocumentName; title: string; subtitle: string }) {
  const otherDocument = name === 'offer' ? { path: '/legal/privacy', label: 'Персональные данные' }
    : { path: '/legal/offer', label: 'Оферта' }
  return <div className="pb-28">
    <TopBar back fallback="/auth" title={title} sub={subtitle} />
    <div className="mx-auto max-w-2xl px-5">
      <LegalDocumentText document={name} />
      <Link to={otherDocument.path} replace className={`${jumpLink} mt-1`}>{t(otherDocument.label)}</Link>
    </div>
  </div>
}

export function Offer() {
  return <LegalPage name="offer" title={t('Оферта')} subtitle={t('Условия использования сервиса')} />
}

function OfferText({ headings }: { headings: Heading[] }) {
  return <>
    <Section {...headings[0]}>
      <p>{t('Сервис «Тили-тили» (tili-tili.ru) — информационная площадка, которая помогает паре найти подрядчиков для свадьбы, спланировать бюджет, тайминг и список гостей.')}</p>
    </Section>
    <Section {...headings[1]}>
      <p>{t('Договор на услуги пара заключает напрямую с подрядчиком. Оплата и исполнение — между ними. Площадка не хранит и не переводит деньги, не отвечает за качество работ подрядчика и не выступает поручителем.')}</p>
    </Section>
    <Section {...headings[2]}>
      <p>{t('Подрядчик подтверждает, что имеет права на публикуемые фото и видео и согласие снятых людей на публикацию. Анкеты публикуются сразу и проверяются модератором в течение 24 часов; по жалобе проверка приоритетная.')}</p>
    </Section>
    <Section {...headings[3]}>
      <p>{t('Отзыв о подрядчике может оставить пара после состоявшейся сделки и гость свадьбы после её даты. Отзывы гостей помечаются отдельно и учитываются в рейтинге с меньшим весом. Подрядчик вправе ответить, но не вправе удалить отзыв.')}</p>
    </Section>
    <Section {...headings[4]}>
      <p>{t('Регистрация доступна лицам старше 18 лет.')}</p>
    </Section>
  </>
}

export function Privacy() {
  return <LegalPage name="privacy" title={t('Персональные данные')} subtitle={t('Что собираем и зачем')} />
}

function PrivacyText({ headings }: { headings: Heading[] }) {
  return <>
    <Section {...headings[0]}>
      <p>{t('Номер телефона — для входа. Имена пары и дату свадьбы — чтобы собрать план. Имена и контакты гостей — если вы внесли их сами. Переписку с подрядчиками — чтобы вы могли к ней вернуться.')}</p>
    </Section>
    <Section {...headings[1]}>
      <p>{t('Только чтобы сервис работал: показать ваш план, отправить код входа, передать подрядчику детали заказа. Данные не продаются и не передаются третьим лицам, кроме подрядчиков, которых вы выбрали сами.')}</p>
    </Section>
    <Section {...headings[2]}>
      <p>{t('На серверах в Российской Федерации — как требует закон 152-ФЗ.')}</p>
    </Section>
    <Section {...headings[3]}>
      <p>{t('Кнопка «Удалить аккаунт» в настройках стирает профиль и все данные свадьбы. Согласие можно отозвать в любой момент — это то же самое действие.')}</p>
    </Section>
    <Section {...headings[4]}>
      <p>{t('Внося контакты гостей, вы подтверждаете, что имеете право это делать. Гость видит только своё приглашение и может отказаться от рассылки.')}</p>
    </Section>
  </>
}

export function LegalDocumentText({ document: name }: { document: DocumentName }) {
  const id = useId()
  const contentsId = `${id}-contents`
  const headings = documentTitles[name].map((title, index) => ({ id: `${id}-section-${index + 1}`, title: t(title) }))
  return <>
    <Draft />
    <Redaction />
    {name === 'privacy' && <DraftOperator />}
    <nav aria-labelledby={contentsId} className="card mt-3 p-5">
      <h2 id={contentsId} tabIndex={-1} className="scroll-mt-4 font-serif-d text-lg">{t('Оглавление')}</h2>
      <ul className="mt-2">
        {headings.map(heading => <li key={heading.id}>
          <a href={`#${heading.id}`} onClick={event => jumpTo(event, heading.id)} className={jumpLink}>{heading.title}</a>
        </li>)}
      </ul>
    </nav>
    {name === 'offer' ? <OfferText headings={headings} /> : <PrivacyText headings={headings} />}
    <a href={`#${contentsId}`} onClick={event => jumpTo(event, contentsId)} className={`${jumpLink} mt-3`}>{t('К оглавлению')}</a>
  </>
}
