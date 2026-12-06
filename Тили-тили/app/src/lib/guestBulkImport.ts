import { GUEST_PHONE_CHARS, guestNameKey, looksLikeGuestPhone, NAME_MAX, normalizeRuPhone, parseGuestList, type ParsedGuest } from './guestsImport'

export const GUEST_IMPORT_MAX = 300
export const GUEST_IMPORT_FILE_MAX = 256 * 1024

type CsvField = 'name' | 'phone' | 'plusOne'
type GuestDraft = Omit<ParsedGuest, 'error'> & { error?: ParsedGuest['error'] | 'plusOne' }
type GuestImportDraft = { rows: GuestDraft[]; header?: string; error?: 'csv' | 'columns' | 'nameColumn' }
type CsvRecord = { fields: string[]; raw: string }

const PHONE_MAX = 32
const SEPARATORS = [',', ';', '\t']
const HEADERS = new Map<string, CsvField>([
  ['имя', 'name'], ['гость', 'name'], ['фио', 'name'], ['name', 'name'], ['guest', 'name'],
  ['телефон', 'phone'], ['номер телефона', 'phone'], ['phone', 'phone'],
  ['+1', 'plusOne'], ['плюс один', 'plusOne'], ['plus one', 'plusOne'], ['plusone', 'plusOne'],
])

function csvSeparator(text: string): string {
  let quoted = false
  for (const character of text) {
    if (character === '"') quoted = !quoted
    if (quoted) continue
    if (SEPARATORS.includes(character)) return character
  }
  return ','
}

function readCsv(text: string, separator: string): CsvRecord[] | null {
  const records: CsvRecord[] = []
  let recordStart = 0
  let fields: string[] = []
  let value = ''
  let state: 'field' | 'quoted' | 'closed' = 'field'

  const addRecord = (end: number) => {
    const raw = text.slice(recordStart, end)
    if (raw.trim()) records.push({ fields: [...fields, value.trim()], raw })
    fields = []
    value = ''
  }
  for (let i = 0; i < text.length; i++) {
    const character = text[i]!
    if (state === 'quoted') {
      if (character !== '"') value += character
      else if (text[i + 1] === '"') { value += '"'; i++ }
      else state = 'closed'
      continue
    }
    if (character === separator) {
      fields.push(value.trim())
      value = ''
      state = 'field'
    } else if (character === '\r' || character === '\n') {
      addRecord(i)
      if (character === '\r' && text[i + 1] === '\n') i++
      recordStart = i + 1
      state = 'field'
    } else if (character === '"' && state === 'field' && !value.trim()) {
      value = ''
      state = 'quoted'
    } else if (state === 'closed') {
      if (character !== ' ' && character !== '\t') return null
    } else if (character === '"') {
      return null
    } else {
      value += character
    }
  }
  if (state === 'quoted') return null
  addRecord(text.length)
  return records
}

function csvDraft(record: CsvRecord, columns: readonly CsvField[], index: number): GuestDraft {
  const name = (record.fields[columns.indexOf('name')] ?? '').replace(/\s+/g, ' ')
  const phone = record.fields[columns.indexOf('phone')]
  const plus = (record.fields[columns.indexOf('plusOne')] ?? '').toLowerCase()
  const plusOne = /^(?:1|\+\s*1|с\s*\+\s*1|плюс один|plus one|да|yes|true)$/.test(plus)
  const row: GuestDraft = { name, raw: record.raw, index, plusOne }
  if (name.length < 2 || name.length > NAME_MAX || looksLikeGuestPhone(name)) row.error = 'name'
  else if (phone && (!GUEST_PHONE_CHARS.test(phone) || !normalizeRuPhone(phone) || phone.length > PHONE_MAX)) row.error = 'phone'
  else if (plus && !plusOne && !/^(?:0|нет|no|false)$/.test(plus)) row.error = 'plusOne'
  if (phone && row.error !== 'phone') row.phone = phone
  return row
}

/** Pasted lists retain the flexible text parser. CSV columns are explicit so contact data cannot shift between fields. */
export function parseBulkGuestList(input: string, csvFile = false): GuestImportDraft {
  const text = input.replace(/^\uFEFF/, '').replace(/^(?:[ \t]*(?:\r\n|\r|\n))+/, '')
  if (text.includes('\0')) return { rows: [], error: 'csv' }
  const firstLine = text.split(/\r\n|\r|\n/, 1)[0] ?? ''
  const hasHeader = headerFields(firstLine.split(/[,;\t]/)).some(isColumnHeader)
  const hasQuotedField = /(?:^|[,;\t\r\n])[ \t]*"/.test(text)
  const hasExtraColumns = /^(?:[^;\r\n]*;){3}|^(?:[^,\r\n]*,){3}|^(?:[^\t\r\n]*\t){3}/m.test(text)
  if (!csvFile && !hasHeader && !hasQuotedField && !hasExtraColumns) {
    const rows = parseGuestList(text, { rejectUnrecognizedFields: true })
    return { rows: rows.map(row => row.phone && row.phone.length > PHONE_MAX ? { ...row, error: row.error ?? 'phone' } : row) }
  }

  const records = readCsv(text, csvSeparator(text))
  if (!records) return { rows: [], error: 'csv' }
  const first = records[0]
  if (!first) return { rows: [] }
  const fields = headerFields(first.fields)
  const header = fields.some(isColumnHeader) ? first.raw : undefined
  const columns: CsvField[] = header ? fields.filter(field => field !== undefined) : ['name', 'phone', 'plusOne']
  if (!columns.includes('name')) return { rows: [], error: 'nameColumn' }
  if (header && (columns.length !== fields.length || new Set(columns).size !== columns.length)) return { rows: [], error: 'columns' }
  const data = header ? records.slice(1) : records
  if (data.some(record => record.fields.length > columns.length)) return { rows: [], error: 'columns' }
  return { rows: data.map((record, index) => csvDraft(record, columns, index)), header }
}

function headerFields(fields: string[]) {
  return fields.map(field => HEADERS.get(guestNameKey(field)))
}

function isColumnHeader(field: CsvField | undefined): boolean {
  return field === 'name' || field === 'phone'
}

/** The authoritative duplicate decision remains in the import endpoint. */
export function previewBulkGuests(
  rows: GuestDraft[],
  existing: readonly { name?: string; phone?: string | null }[] | null,
  canImportPhone: boolean,
) {
  const names = new Set(existing?.map(guest => guestNameKey(guest.name ?? '')))
  const phones = new Set(existing?.flatMap(guest => guest.phone ? [normalizeRuPhone(guest.phone)] : []))
  return rows.map(row => {
    const phone = row.phone ? normalizeRuPhone(row.phone) : null
    const name = guestNameKey(row.name)
    const phoneRestricted = Boolean(row.phone && !canImportPhone)
    const duplicate = !row.error && !phoneRestricted && (names.has(name) || !!phone && phones.has(phone))
    if (!row.error && !phoneRestricted && !duplicate) {
      names.add(name)
      if (phone) phones.add(phone)
    }
    return { ...row, duplicate, phoneRestricted }
  })
}
