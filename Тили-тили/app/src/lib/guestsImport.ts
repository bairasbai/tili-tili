/*
 * Разбор вставленного списка гостей (фича 008, План §20.1 экран 29).
 *
 * Пара вставляет список из заметок, таблицы или мессенджера — строка на
 * гостя. Разбор идёт здесь, на клиенте: предпросмотр должен появляться по
 * мере набора, без запроса. Сервер (`POST …/guests/import`) принимает уже
 * разобранные строки, сам приводит телефон к `+7…` и сам решает, что
 * дубликат, — поэтому здесь телефон остаётся как написан, а правило имени и
 * телефона для пометки «уже в списке» до запроса повторяет серверное
 * (`guestNameKey`/`normalizeRuPhone` в `routes/guests.ts`).
 *
 * Модуль чистый: ни сети, ни словаря. Слова пометок даёт экран через `t()`.
 */

export interface ParsedGuest {
  /** Позиция среди непустых строк, с нуля — по ней экран находит строку в предпросмотре. */
  index: number
  /** Исходная строка без краевых пробелов — предпросмотр показывает её при ошибке. */
  raw: string
  /** Имя как написано (краевые пробелы сняты); пустое — имени в строке нет. */
  name: string
  /** Телефон как написан: к `+7XXXXXXXXXX` приводит сервер. */
  phone?: string
  /** Группа из подписанной колонки CSV. */
  group?: string
  plusOne: boolean
  error?: 'name' | 'phone' | 'format' | 'group'
}

/* Разделители полей внутри строки: запятая, точка с запятой, таб. Пробел
   разделителем не считается — «Ольга и Сергей» это один гость. */
const FIELD_SEP = /[,;\t]/
/* Нумерация и маркеры списка в начале строки: «1. Анна», «2) Марк», «- Ольга», «• Денис». */
const LIST_MARK = /^(?:\d{1,3}[.)]|[-–—•*·])\s+/
/* «+1» в принятых написаниях — отдельным полем или хвостом имени. */
const PLUS_ONE = /^(?:с\s*)?\+\s*1$|^(?:плюс\s+один|plus\s+one)$/i
const PLUS_ONE_TAIL = /\s+(?:(?:с\s*)?\+\s*1|плюс\s+один|plus\s+one)$/i
/* Поле из одних «телефонных» знаков — цифр, пробелов, `+ - ( ) .` — это
   попытка написать номер, даже если цифр мало: «12345» помечается ошибкой
   телефона, а не становится гостем. */
const PHONE_CHARS = /^[\d\s+\-().]+$/

export const GUEST_FILE_MAX_BYTES = 1024 * 1024
const CSV_DELIMITERS = [';', ',', '\t'] as const
type CsvDelimiter = typeof CSV_DELIMITERS[number]
type CsvColumns = { name: number; phone: number; plusOne: number; group?: number }
type CsvLayout = { delimiter: CsvDelimiter; columns: CsvColumns }
export type GuestListFormat = 'text' | CsvLayout
const guestLines = (text: string) => text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).filter(line => line.trim())

/** Declared input format, with a single guest per line. */
export function decodeGuestFile(bytes: ArrayBuffer): string {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (/[^\P{Cc}\t\r\n]/u.test(text)) throw new Error('Invalid guest file text')
  return text
}

function readFields(line: string, delimiter: CsvDelimiter): string[] | null {
  if (!line.includes('"')) return line.split(delimiter).map(field => field.trim())
  const fields: string[] = []
  let field = ''
  let quoted = false
  let closed = false
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!
    if (quoted) {
      if (char !== '"') field += char
      else if (line[index + 1] === '"') { field += '"'; index++ }
      else { quoted = false; closed = true }
    } else if (char === delimiter) {
      fields.push(field.trim())
      field = ''
      closed = false
    } else if (closed) {
      if (char.trim()) return null
    } else if (char === '"') {
      if (field.trim()) return null
      quoted = true
    } else {
      field += char
    }
  }
  if (quoted) return null
  fields.push(field.trim())
  return fields
}

/** Ключ имени для поиска дубликата: без регистра и лишних пробелов — как на сервере. */
export function guestNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Российский номер из любого написания: 11 цифр с 7 или 8 в начале либо
 * 10 цифр с 9 → `+7XXXXXXXXXX`; иное — `null`. Правило сервера один в один,
 * чтобы «уже в списке» до запроса совпадало с `duplicate` после него.
 */
export function normalizeRuPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 11 && (digits[0] === '7' || digits[0] === '8')) return `+7${digits.slice(1)}`
  if (digits.length === 10 && digits[0] === '9') return `+7${digits}`
  return null
}

/** Поле похоже на телефон: десять и больше цифр в любом окружении или только телефонные знаки. */
function looksLikePhone(field: string): boolean {
  const digits = field.replace(/\D/g, '').length
  return digits >= 10 || (digits > 0 && PHONE_CHARS.test(field))
}

function parseLine(raw: string, index: number): ParsedGuest {
  const row: ParsedGuest = { index, raw, name: '', plusOne: false }
  const fields = raw.replace(LIST_MARK, '').split(FIELD_SEP).map(field => field.trim()).filter(Boolean)
  for (const field of fields) {
    if (PLUS_ONE.test(field)) { row.plusOne = true; continue }
    if (looksLikePhone(field)) {
      /* Первый телефон в строке — телефон гостя; второй некуда писать. */
      if (row.phone !== undefined || row.error === 'phone') continue
      if (normalizeRuPhone(field) === null) row.error = 'phone'
      else row.phone = field
      continue
    }
    /* Имя — первое из остальных полей; что дальше («мама жениха») —
       не разбирается: надёжного признака группы в тексте нет (план). */
    if (row.name) continue
    const tail = PLUS_ONE_TAIL.exec(field)
    if (tail) { row.plusOne = true; row.name = field.slice(0, tail.index).trim() }
    else row.name = field
  }
  /* Без имени строка не уйдёт в любом случае — эта ошибка главнее телефона.
     Имя длиннее предела сервера (120 знаков) — та же ошибка строки, а не 422
     на весь список: одна вставленная заметка на абзац иначе роняла импорт
     целиком (ревью 015). */
  if (guestNameKey(row.name).length < 2 || row.name.length > NAME_MAX) row.error = 'name'
  return row
}

/** Предел имени гостя — как у сервера (`maxLength: 120` в схеме импорта). */
export const NAME_MAX = 120
const GROUP_MAX = 60

function csvHeader(line: string, delimiter: CsvDelimiter, source: 'file' | 'clipboard'): CsvColumns | null {
  const fields = readFields(line, delimiter) ?? []
  const column = (pattern: RegExp) => fields.findIndex(field => pattern.test(field))
  const name = column(source === 'clipboard' ? /^(имя|фио|гость|name|guest)$/i : /^(имя|фио|name)$/i)
  const phone = column(/^(телефон|номер телефона|phone)$/i)
  const plusOne = column(/^(\+\s*1|плюс один|plus one)$/i)
  const group = column(/^(группа|сторона|group|side)$/i)
  if (name === -1 || (fields.length > 1 && phone === -1 && plusOne === -1 && group === -1)) return null
  return { name, phone, plusOne, ...(group !== -1 ? { group } : {}) }
}

function declaredCsvLayouts(first: string, source: 'file' | 'clipboard'): CsvLayout[] {
  return CSV_DELIMITERS.flatMap(delimiter => {
    const columns = csvHeader(first, delimiter, source)
    if (!columns) return []
    if (source === 'clipboard' && columns.phone === -1 && columns.plusOne === -1 && columns.group === undefined) return []
    return [{ delimiter, columns }]
  })
}

export function preparePastedGuestList(text: string, current: GuestListFormat): { text: string; format: GuestListFormat } | null {
  const lines = guestLines(text)
  const declared = declaredCsvLayouts(lines[0] ?? '', 'clipboard')
  if (declared.length > 1) return null
  const [format] = declared
  if (format) return { text: lines.slice(1).join('\n'), format }
  // A corrected CSV row can replace the entire remaining draft after a partial import.
  const keepsLayout = current !== 'text' && lines.some(line => (readFields(line, current.delimiter)?.length ?? 0) > 1)
  return { text, format: keepsLayout ? current : 'text' }
}

/** Resolve the layout once, before exposing the editable guest rows. */
export function prepareGuestCsv(text: string): { text: string; format: CsvLayout } | null {
  const lines = guestLines(text)
  const declared = declaredCsvLayouts(lines[0] ?? '', 'file')
  // An unused heading can contain another separator. Keep a previously
  // recognized layout ahead of new name/group-only matches.
  const established = declared.find(({ columns }) => columns.group === undefined || columns.phone >= 0 || columns.plusOne >= 0)
  if (established || declared.length === 1) {
    return { text: lines.slice(1).join('\n'), format: established ?? declared[0]! }
  }
  if (declared.length > 1) return null
  const candidates = CSV_DELIMITERS.map(delimiter => ({
    delimiter,
    rows: lines.filter(line => (readFields(line, delimiter)?.length ?? 0) > 1).length,
  })).sort((a, b) => b.rows - a.rows)
  const best = candidates[0]!
  if (best.rows > 0 && best.rows === candidates[1]!.rows) return null
  return { text, format: { delimiter: best.rows ? best.delimiter : ',', columns: { name: 0, phone: 1, plusOne: 2 } } }
}

function parseCsv(lines: string[], { delimiter, columns }: CsvLayout): ParsedGuest[] {
  return lines.map((raw, index) => {
    const cells = readFields(raw, delimiter)
    const row: ParsedGuest = { index, raw, name: '', plusOne: false }
    if (!cells) return { ...row, error: 'format' }
    row.name = cells[columns.name] ?? ''
    const phone = cells[columns.phone]
    const plusOne = cells[columns.plusOne] ?? ''
    const group = columns.group === undefined ? undefined : cells[columns.group]
    row.plusOne = PLUS_ONE.test(plusOne) || /^(да|yes|true|1)$/i.test(plusOne)
    if (guestNameKey(row.name).length < 2 || row.name.length > NAME_MAX) row.error = 'name'
    else if (phone && !normalizeRuPhone(phone)) row.error = 'phone'
    else if (group && [...group].length > GROUP_MAX) row.error = 'group'
    else if (phone) row.phone = phone
    if (!row.error && group) row.group = group
    return row
  })
}

/**
 * Текст → строки гостей. Строка = гость; пустые строки и строки из пробелов
 * не считаются; границы строк — `\n`, `\r\n` и одинокий `\r` (вставка из
 * Windows и старых таблиц).
 */
export function parseGuestList(text: string, format: GuestListFormat = 'text'): ParsedGuest[] {
  const lines = guestLines(text)
  return format === 'text' ? lines.map((line, index) => parseLine(line.trim(), index)) : parseCsv(lines, format)
}
