/* eslint-disable react-refresh/only-export-components -- рядом с компонентом
   живут `ready()` и `num()`: это одно правило «ничего не утверждать до ответа
   сервера» (R-178) в трёх формах, и разносить их по файлам значило бы
   разносить правило. Само правило линта — про скорость hot-reload, не про
   поведение приложения (тот же случай, что `lib/store.tsx`). */
import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { privateReturnState } from '@/lib/privateReturn'
import { t } from '@/lib/i18n'
import { SESSION_EXPIRED, SIGN_IN_REQUIRED } from '@/lib/api/client'
import { NO_WEDDING, SIGN_IN_FIRST, type AsyncData } from '@/lib/api/useApi'

/*
 * Три состояния запроса на экране: грузится, закрыто правами, не дошло.
 *
 * Вынесены в одно место не ради краткости, а ради одинакового поведения: на
 * семи экранах чтения свадьбы человек должен видеть одни и те же слова и одну
 * и ту же кнопку, иначе «сервер недоступен» на бюджете и «ошибка» на гостях
 * читаются как две разные поломки.
 *
 * Отказ по правам отделён намеренно: у него нет кнопки «Повторить». Повторять
 * нечего — раздел закрыт роли, и предлагать повтор значит обещать, что со
 * второго раза пустят.
 *
 * Смерть сессии — тоже отдельно (ревью D6-09): после неудачного refresh
 * клиент снимает токены, и «Повторить» ушло бы без заголовка — сервер ответил
 * бы служебным «Нужен заголовок Authorization: Bearer», и этот текст читал
 * человек. Здесь вместо повтора — «Войти». Узнаём случай по словам клиента
 * (`SESSION_EXPIRED`): `AsyncData` кода ошибки не несёт.
 */
export function AsyncState({ q, forbiddenText, denied }: { q: AsyncData<unknown>; forbiddenText?: string; denied?: ReactNode }) {
  if (q.loading) return <p role="status" className="text-[12px] text-[var(--soft)] py-6 text-center">{t('Загружаем…')}</p>
  /* Отказ со своим выходом (`denied`) — для случаев, где человеку есть что
     сделать: кабинет без анкеты открывается заполнением анкеты. Обычный
     отказ по роли кнопки не получает и сейчас: делать там нечего. */
  if (q.forbidden) return denied ?? (
    <p role="alert" className="text-[12px] text-[var(--soft)] py-6 text-center leading-relaxed px-6">
      {forbiddenText ?? t('Этот раздел ведёт пара — у вашей роли к нему доступа нет.')}
    </p>
  )
  if (q.error) return <ErrorState error={q.error} retry={q.reload} />
  return null
}

/**
 * Кабинет без анкеты — один отказ на пять экранов (FL-17 / F-RL-8-12).
 *
 * Пара попадает в кабинет в два тапа: «Мы» → «Кабинет подрядчика» → «Сделки».
 * Вход законный — это воронка, через неё пара и становится подрядчиком. Но
 * сервер отвечал 403 «нужна анкета», а экран печатал умолчальный текст про
 * роль: «Этот раздел ведёт пара — у вашей роли к нему доступа нет». Причина
 * неверная для того, кто спросил (R-270), и раздел предлагал себя, имея
 * единственным исходом отказ (R-176).
 *
 * Дашборд кабинета это состояние обрабатывал (`VendorNoProfile`), остальные
 * пять экранов — нет. Один компонент на все пять: верная причина и выход.
 */
export function CabinetDenied() {
  const nav = useNavigate()
  return (
    <div className="py-6 text-center">
      <p className="text-[12px] text-[var(--soft)] leading-relaxed px-6">
        {t('Кабинет доступен только подрядчику с анкетой — заполните её')}
      </p>
      <button
        onClick={() => nav('/vendor-app/profile')}
        className="press mt-3 min-h-11 max-w-full px-5 py-2 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold break-words"
      >
        {t('Заполнить анкету')}
      </button>
    </div>
  )
}

/**
 * Отказ запроса с выходом из него: «войдите» ведёт на вход, «свадьбы нет» — в
 * квиз, остальное — «Повторить». Отдельно от `AsyncState` ради экранов с
 * несколькими запросами (каталог: категории + выдача, анкета + категории), где
 * повтор перечитывает оба, а состояние загрузки — своё. До живой проверки
 * 2026-09-18 у них стоял свой блок с одним «Повторить», и после смерти сессии
 * человек читал «Сессия истекла» и «Нужен заголовок Authorization: Bearer» с
 * кнопкой повтора — той же дырой, что D6-09 закрывал здесь.
 *
 * `error` уже переведён (`explainError` → `t()`), поэтому и ключи сравниваются
 * через `t()`: с голым `SESSION_EXPIRED` в EN ветка не срабатывала, и вместо
 * «Sign in» человек видел «Retry». `SIGN_IN_REQUIRED` — запрос без токена
 * (после смерти сессии или по прямой ссылке без входа), тот же выход — войти.
 */
export function ErrorState({ error, retry }: { error: string; retry: () => void }) {
  const nav = useNavigate()
  const { pathname } = useLocation()
  const state = privateReturnState(pathname)
  if (error === t(SESSION_EXPIRED) || error === t(SIGN_IN_FIRST) || error === t(SIGN_IN_REQUIRED)) return (
    <div className="py-6 text-center">
      <p role="alert" className="text-[12px] text-[var(--rose-ink)] leading-relaxed px-6">{error}</p>
      <button onClick={() => nav('/auth', { state, replace: !!state })} className="press mt-3 min-h-11 max-w-full px-5 py-2 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold break-words">{t('Войти')}</button>
    </div>
  )
  /* Свадьбы нет — не поломка и не «пусто»: повторять нечего, заводить — в квизе (ревью 015, FB6). */
  if (error === t(NO_WEDDING)) return (
    <div className="py-6 text-center">
      <p className="text-[12px] text-[var(--soft)] leading-relaxed px-6">{t(NO_WEDDING)}</p>
      <button onClick={() => nav('/quiz')} className="press mt-3 min-h-11 max-w-full px-5 py-2 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold break-words">{t('Завести свадьбу')}</button>
    </div>
  )
  return (
    <div className="py-6 text-center">
      <p role="alert" className="text-[12px] text-[var(--rose-ink)] leading-relaxed px-6">{error}</p>
      <button onClick={retry} className="press mt-3 min-h-11 px-5 rounded-full card-s text-[12px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose)]">{t('Повторить')}</button>
    </div>
  )
}

/** Показывать ли содержимое: данные есть и ни одно из трёх состояний не активно. */
export function ready(q: AsyncData<unknown>): boolean {
  return !q.loading && !q.error && !q.forbidden
}

/**
 * Число, которое можно показать. Пока ответа нет — прочерк.
 *
 * Ноль — это значение, а не «неизвестно». Счётчики считались от `?? []`, и при
 * лежащем сервере рядом с честным «Сервер недоступен» стояло «0 гостей»,
 * «0 забронировано», «Доход 0 ₽». Пара читает это не как «мы не знаем», а как
 * «никто не ответил» — и звонит подрядчикам выяснять, куда делись гости.
 */
export function num(q: AsyncData<unknown>, value: number | string): string {
  return ready(q) ? String(value) : '—'
}
