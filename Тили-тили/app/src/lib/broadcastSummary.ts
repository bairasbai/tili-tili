import type { BroadcastResult } from './api/weddingWrite'
import { t } from './i18n'

/*
 * Итог рассылки словами из ответа 202 (`BroadcastResult`, фича 005): скольким
 * из команды ушло и скольких гостей касается. Число, которого сервер не
 * назвал, — прочерк, а не ноль (R-178). Гостям не доставляется ничего — эту
 * часть подписи каждый экран добавляет своими словами.
 */
export const broadcastSummary = (res: BroadcastResult | undefined): string =>
  `${t('Команде ушло:')} ${res?.notified ?? '—'} · ${t('касается гостей:')} ${res?.recipients ?? '—'}`
