import type { WeddingEvent } from './api/weddingEvents'
import { key } from './i18n'

type CeremonyTemplate = { title: string; kind: WeddingEvent['kind']; steps: readonly string[] }

export const ceremonyTemplates = {
  registration: { title: key('Церемония в ЗАГСе'), kind: 'registration', steps: [
    key('Уточните время прибытия, документы и правила съёмки в выбранном ЗАГСе.'),
    key('Сообщите гостям адрес, время встречи и порядок входа.'),
  ] },
  nikah: { title: key('Никах'), kind: 'nikah', steps: [
    key('Согласуйте время и формат с человеком, который проведёт никах.'),
    key('Передайте гостям согласованные правила одежды и участия.'),
  ] },
  church: { title: key('Венчание'), kind: 'ceremony', steps: [
    key('Уточните в храме порядок подготовки, время и правила съёмки.'),
    key('Сообщите гостям время встречи и согласованные правила одежды.'),
  ] },
  matchmaking: { title: key('Выкуп / сваты'), kind: 'other', steps: [
    key('Согласуйте с близкими сценарий, реквизит и длительность.'),
    key('Сообщите гостям место встречи и время выезда на следующее мероприятие.'),
  ] },
  secondDay: { title: key('Второй день'), kind: 'second_day', steps: [
    key('Согласуйте время встречи, трансфер и план на случай плохой погоды.'),
    key('Сообщите гостям, какая одежда и обувь подойдут для выбранного места.'),
  ] },
} as const satisfies Record<string, CeremonyTemplate>

export type CeremonyTemplateId = keyof typeof ceremonyTemplates
export const ceremonyTemplateIds = Object.keys(ceremonyTemplates) as CeremonyTemplateId[]
