import { z } from 'zod'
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="card p-5 mt-3">
      <h2 className="font-serif-d text-lg leading-snug">{title}</h2>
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

/* Публичная оферта */
export function Offer() {
  return <div className="pb-28">
    <TopBar back title={t('Оферта')} sub={t('Условия использования сервиса')} />
    <div className="mx-auto max-w-2xl px-5"><OfferText /></div>
  </div>
}

function OfferText() {
  return <>
    <Draft />
    <Redaction />
    <Section title={t('1. Кто оказывает услугу')}>
      <p>{t('Сервис «Тили-тили» (tili-tili.ru) — информационная площадка, которая помогает паре найти подрядчиков для свадьбы, спланировать бюджет, тайминг и список гостей.')}</p>
    </Section>
    <Section title={t('2. Площадка не является стороной сделки')}>
      <p>{t('Договор на услуги пара заключает напрямую с подрядчиком. Оплата и исполнение — между ними. Площадка не хранит и не переводит деньги, не отвечает за качество работ подрядчика и не выступает поручителем.')}</p>
    </Section>
    <Section title={t('3. Правила размещения анкет')}>
      <p>{t('Подрядчик подтверждает, что имеет права на публикуемые фото и видео и согласие снятых людей на публикацию. Анкеты публикуются сразу и проверяются модератором в течение 24 часов; по жалобе проверка приоритетная.')}</p>
    </Section>
    <Section title={t('4. Отзывы')}>
      <p>{t('Отзыв о подрядчике может оставить пара после состоявшейся сделки и гость свадьбы после её даты. Отзывы гостей помечаются отдельно и учитываются в рейтинге с меньшим весом. Подрядчик вправе ответить, но не вправе удалить отзыв.')}</p>
    </Section>
    <Section title={t('5. Возраст')}>
      <p>{t('Регистрация доступна лицам старше 18 лет.')}</p>
    </Section>
  </>
}

/* Политика обработки персональных данных */
export function Privacy() {
  return <div className="pb-28">
    <TopBar back title={t('Персональные данные')} sub={t('Что собираем и зачем')} />
    <div className="mx-auto max-w-2xl px-5"><PrivacyText /></div>
  </div>
}

function PrivacyText() {
  return <>
    <Draft />
    <Redaction />
    <DraftOperator />
    <Section title={t('1. Какие данные собираем')}>
      <p>{t('Номер телефона — для входа. Имена пары и дату свадьбы — чтобы собрать план. Имена и контакты гостей — если вы внесли их сами. Переписку с подрядчиками — чтобы вы могли к ней вернуться.')}</p>
    </Section>
    <Section title={t('2. Зачем')}>
      <p>{t('Только чтобы сервис работал: показать ваш план, отправить код входа, передать подрядчику детали заказа. Данные не продаются и не передаются третьим лицам, кроме подрядчиков, которых вы выбрали сами.')}</p>
    </Section>
    <Section title={t('3. Где хранятся')}>
      <p>{t('На серверах в Российской Федерации — как требует закон 152-ФЗ.')}</p>
    </Section>
    <Section title={t('4. Как удалить')}>
      <p>{t('Кнопка «Удалить аккаунт» в настройках стирает профиль и все данные свадьбы. Согласие можно отозвать в любой момент — это то же самое действие.')}</p>
    </Section>
    <Section title={t('5. Гости')}>
      <p>{t('Внося контакты гостей, вы подтверждаете, что имеете право это делать. Гость видит только своё приглашение и может отказаться от рассылки.')}</p>
    </Section>
  </>
}

export function LegalDocumentText({ document }: { document: 'offer' | 'privacy' }) {
  return document === 'offer' ? <OfferText /> : <PrivacyText />
}
