import type { components } from './api/schema'
import { getI18nLang, key, t } from './i18n'

type Guest = components['schemas']['Guest']
type Table = components['schemas']['Table']

const dietLabels: Record<NonNullable<Guest['diet']>, string> = {
  vegetarian: key('вегетарианец'), vegan: key('веган'), halal: key('халяль'), kosher: key('кошер'),
  gluten_free: key('без глютена'), other: key('особое меню'),
}
// Keep each text input small so PDF layout does not remeasure the whole roster for every page.
const pdfSectionSize = 2_400

export function buildBanquetSummary(guests: readonly Guest[], tables: readonly Table[]) {
  const attended = guests.filter(guest => guest.status === 'yes')
  const byTable = new Map(tables.map((table, index) => [table.id, {
    name: table.name?.trim(), number: index + 1,
  }]))
  const dietary = attended.flatMap(guest => {
    const note = guest.dietNote?.trim() || null
    const diet = guest.diet ?? null
    if (!diet && !note) return []
    return [{
      name: guest.name?.trim() || null, table: guest.tableId ? byTable.get(guest.tableId) ?? null : null, diet, note,
    }]
  })
  const people = attended.length
  return {
    people, dietary,
    cakeKg: people ? Math.max(2, Math.ceil(people * 0.32) / 2) : 0,
    wine: Math.ceil(people * 0.5), sparkling: Math.ceil(people * 0.35), softDrinks: Math.ceil(people * 1.5),
  }
}

export type BanquetSummary = ReturnType<typeof buildBanquetSummary>

export function banquetCounts(summary: BanquetSummary) {
  const weight = summary.cakeKg.toLocaleString(getI18nLang())
  return [
    { label: t('Подтвердили участие'), value: String(summary.people) },
    { label: t('Есть отметки о питании'), value: String(summary.dietary.length) },
    { label: t('Торт'), value: `${weight} ${t('кг')}` },
    { label: t('Вино'), value: `${summary.wine} ${t('бут.')}` },
    { label: t('Игристое'), value: `${summary.sparkling} ${t('бут.')}` },
    { label: t('Вода и безалкогольные напитки'), value: `${summary.softDrinks} ${t('л')}` },
  ] as const
}

export function banquetPdfSections(summary: BanquetSummary) {
  const [people, diet, ...estimates] = banquetCounts(summary)
  const line = ({ label, value }: { label: string; value: string }) => `${label} — ${value}`
  const rows = summary.dietary.map(guest => {
    const table = guest.table ? guest.table.name || `${t('Стол')} ${guest.table.number}` : t('Без места')
    const diet = guest.diet && t(dietLabels[guest.diet])
    return [`${guest.name ?? t('Без имени')} · ${table}`, [diet, guest.note].filter(Boolean).join(' · ')].join('\n')
  })
  const first = [line(people), line(diet), '', t('Ориентиры для заказа'), ...estimates.map(line), '', t('Гости с отметками о питании')].join('\n')
  let section = first
  const sections: string[] = []
  for (const row of rows) {
    if (section.length + row.length + 2 > pdfSectionSize) {
      sections.push(section)
      section = t('Гости с отметками о питании')
    }
    section += `\n\n${row}`
  }
  sections.push(rows.length ? section : `${section}\n\n${t('Особых отметок нет')}`)
  return sections
}
