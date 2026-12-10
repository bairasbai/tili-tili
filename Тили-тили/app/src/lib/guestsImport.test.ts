/*
 * Разбор вставленного списка гостей (фича 008, экран 29 «Импорт гостей»).
 *
 * Модуль чистый: текст на входе, строки с пометками на выходе. Экран гостей
 * рисует по ним предпросмотр и отправляет на сервер только строки без ошибок;
 * что из них дубликат — решает сервер (`skipped`), здесь лишь то же правило
 * имени и телефона для пометки «уже в списке» до запроса.
 */
import { describe, it, expect } from 'vitest'
import { parseGuestList, prepareGuestCsv, preparePastedGuestList, guestNameKey, normalizeRuPhone } from './guestsImport'

describe('CSV для существующего импорта', () => {
  const parseCsv = (file: string) => {
    const draft = prepareGuestCsv(file)!
    return parseGuestList(draft.text, draft.format)
  }
  it('не меняет прежний разбор кавычек в обычной вставке', () => {
    expect(parseGuestList('"Ольга" Петрова, +79170001111')[0]).toMatchObject({
      name: '"Ольга" Петрова', phone: '+79170001111',
    })
  })

  it('понимает английские колонки Guest, Phone и Side в таблице из буфера', () => {
    const draft = preparePastedGuestList('Guest\tPhone\tSide\r\nAlice\t+79170001111\tFriends', 'text')!
    expect(parseGuestList(draft.text, draft.format)).toMatchObject([
      { name: 'Alice', phone: '+79170001111', group: 'Friends' },
    ])
  })

  it('не подставляет телефон или +1 вместо пустого имени и отклоняет потерянную кавычку', () => {
    expect(parseCsv('Имя,Телефон,+1\n,+79170001111,да\nАн"на,+79170001111,+1')).toMatchObject([
      { name: '', error: 'name', plusOne: true },
      { error: 'format' },
    ])
  })

  it('сохраняет порядок объявленных столбцов при частичном успехе', () => {
    const header = 'Телефон;Имя;Комментарий;+1'
    const draft = prepareGuestCsv(header + '\n+79170001111;Анна;;да\n123;Ирина;заметка;нет')!
    expect(draft.text).toBe('+79170001111;Анна;;да\n123;Ирина;заметка;нет')
    const [, remaining] = parseGuestList(draft.text, draft.format)
    expect(parseGuestList(remaining!.raw, draft.format)).toMatchObject([{ name: 'Ирина', error: 'phone' }])
  })

  it('берёт группу только из подписанной колонки и сохраняет отдельное значение +1', () => {
    expect(parseCsv('+1;Сторона;Имя;Телефон\nда;"Друзья; семья";Анна;+79170001111')).toMatchObject([
      { name: 'Анна', group: 'Друзья; семья', phone: '+79170001111', plusOne: true },
    ])
    expect(parseCsv('Name,Group\nAnna,Friends')).toMatchObject([{ name: 'Anna', group: 'Friends' }])
    expect(parseCsv('Анна,+79170001111,+1,Семья')[0]!.group).toBeUndefined()
    expect(parseGuestList('Анна, +79170001111, Семья')[0]!.group).toBeUndefined()
  })

  it('помечает только строку с группой длиннее серверного лимита', () => {
    const allowedGroup = '💐'.repeat(60)
    expect(parseCsv(`Name,Side\nAnna,${allowedGroup}\nIra,${allowedGroup}a\nMark,`)).toMatchObject([
      { name: 'Anna', group: allowedGroup }, { name: 'Ira', error: 'group' }, { name: 'Mark', plusOne: false },
    ])
  })

  it('сохраняет прежний разделитель, если слова из допустимых заголовков встречаются в заметках', () => {
    const file = 'Имя,Телефон,+1,Заметки; имя; сторона; источник\nАнна,+79170001111,+1,заметка'
    const rows = parseCsv(file)
    expect(rows).toMatchObject([{ name: 'Анна', phone: '+79170001111', plusOne: true }])
    expect(rows[0]?.group).toBeUndefined()
  })

  it('помнит разделитель CSV без заголовка после частичной отправки', () => {
    const draft = prepareGuestCsv('Анна,,\nИрина,123;\nИгорь,Имя')!
    const [, ...remaining] = parseGuestList(draft.text, draft.format)
    expect(parseGuestList(remaining.map(row => row.raw).join('\n'), draft.format)).toMatchObject([
      { name: 'Ирина', error: 'phone' }, { name: 'Игорь', error: 'phone' },
    ])
  })

  it('читает только разделитель структуры, сохраняя запятые внутри полей CSV с точкой с запятой', () => {
    const file = 'Имя;Телефон;Комментарий;+1\nАнна, Петрова;;подруга, коллега;да'
    expect(parseCsv(file)).toMatchObject([{ name: 'Анна, Петрова', plusOne: true }])
  })

  it('использует оба ряда без заголовка для выбора разделителя', () => {
    expect(parseCsv('Ирина; старшая,+79170001111\nОльга,+79170001112')).toMatchObject([
      { name: 'Ирина; старшая', phone: '+79170001111' }, { name: 'Ольга', phone: '+79170001112' },
    ])
    expect(prepareGuestCsv('Ирина; старшая,+79170001111')).toBeNull()
  })

  it('не сдвигает пустое имя и последний столбец в файле с табуляцией', () => {
    const file = 'Имя\tТелефон\t+1\n\t+79170001111\tда\nИрина\t\t'
    expect(parseCsv(file)).toMatchObject([{ name: '', error: 'name' }, { name: 'Ирина', plusOne: false }])
  })
})

describe('parseGuestList: строка = гость', () => {
  it('три строки из спеки — три гостя: имя, телефон как написан, «+1»', () => {
    const rows = parseGuestList('Анна Петрова, +79170001111, +1\nМарк\nОльга и Сергей')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ index: 0, name: 'Анна Петрова', phone: '+79170001111', plusOne: true })
    expect(rows[0]!.error).toBeUndefined()
    expect(rows[1]).toMatchObject({ index: 1, name: 'Марк', plusOne: false })
    expect(rows[1]!.phone).toBeUndefined()
    expect(rows[2]).toMatchObject({ index: 2, name: 'Ольга и Сергей', plusOne: false })
  })

  it('«Ольга и Сергей, +1» — имя целиком, с парой', () => {
    expect(parseGuestList('Ольга и Сергей, +1')[0]).toMatchObject({ name: 'Ольга и Сергей', plusOne: true })
  })

  it('пустые строки и строки из пробелов пропускаются, номера строк — по непустым', () => {
    const rows = parseGuestList('\n\nАнна\n   \n\t\nМарк\n\n')
    expect(rows.map(r => [r.index, r.name])).toEqual([[0, 'Анна'], [1, 'Марк']])
  })

  it('переносы Windows (\\r\\n) и одинокий \\r — тоже границы строк', () => {
    const rows = parseGuestList('Анна\r\nМарк\rОльга\r\n')
    expect(rows.map(r => r.name)).toEqual(['Анна', 'Марк', 'Ольга'])
    for (const r of rows) expect(r.name).not.toContain('\r')
  })

  it('разделители внутри строки — запятая, точка с запятой, таб; лишние пробелы вокруг полей снимаются', () => {
    expect(parseGuestList('Анна ; +79170001111 ; +1')[0]).toMatchObject({ name: 'Анна', phone: '+79170001111', plusOne: true })
    expect(parseGuestList('Анна\t89170001111\tс +1')[0]).toMatchObject({ name: 'Анна', phone: '89170001111', plusOne: true })
    expect(parseGuestList('  Анна Петрова  ,  9170001111  ')[0]).toMatchObject({ name: 'Анна Петрова', phone: '9170001111' })
  })

  it('«8 917 000-11-22» — телефон как написан: к +7 приводит сервер', () => {
    const [row] = parseGuestList('Марк, 8 917 000-11-22')
    expect(row).toMatchObject({ name: 'Марк', phone: '8 917 000-11-22' })
    expect(row!.error).toBeUndefined()
  })

  it('телефон узнаётся по цифрам: 11 с 7 или 8 в начале, 10 с 9 — в любом написании', () => {
    expect(parseGuestList('Анна, +7 (917) 000-11-22')[0]!.phone).toBe('+7 (917) 000-11-22')
    expect(parseGuestList('Анна, 7-917-000-11-22')[0]!.phone).toBe('7-917-000-11-22')
    expect(parseGuestList('Анна, 917 000 11 22')[0]!.phone).toBe('917 000 11 22')
  })

  it('телефон первым полем — имя берётся из следующего', () => {
    expect(parseGuestList('+79170001111, Анна Петрова')[0]).toMatchObject({ name: 'Анна Петрова', phone: '+79170001111' })
  })

  it('«+1» в любом принятом написании и регистре: +1, с +1, + 1, плюс один, plus one', () => {
    for (const mark of ['+1', 'с +1', 'С +1', '+ 1', 'плюс один', 'Плюс Один', 'plus one', 'PLUS ONE']) {
      expect(parseGuestList(`Анна, ${mark}`)[0], mark).toMatchObject({ name: 'Анна', plusOne: true })
    }
    expect(parseGuestList('Анна')[0]!.plusOne).toBe(false)
  })

  it('«Иван Петров +1» без запятой — пометка снимается с конца имени', () => {
    expect(parseGuestList('Иван Петров +1')[0]).toMatchObject({ name: 'Иван Петров', plusOne: true })
    expect(parseGuestList('Иван Петров плюс один')[0]).toMatchObject({ name: 'Иван Петров', plusOne: true })
  })

  it('нумерация и маркеры списка в начале строки — не часть имени', () => {
    expect(parseGuestList('1. Анна\n2) Марк\n- Ольга\n• Денис\n— Ира').map(r => r.name)).toEqual(['Анна', 'Марк', 'Ольга', 'Денис', 'Ира'])
  })

  it('имя короче двух знаков или его нет — error: name', () => {
    expect(parseGuestList('А, +79170001111')[0]).toMatchObject({ name: 'А', error: 'name' })
    expect(parseGuestList('+79170001111')[0]).toMatchObject({ name: '', phone: '+79170001111', error: 'name' })
    expect(parseGuestList('+1')[0]).toMatchObject({ name: '', plusOne: true, error: 'name' })
  })

  it('цифры, но не российский номер — error: phone; имя при этом разобрано', () => {
    expect(parseGuestList('Анна, 12345')[0]).toMatchObject({ name: 'Анна', error: 'phone' })
    expect(parseGuestList('Анна, +1 917 000 11 22')[0]).toMatchObject({ name: 'Анна', error: 'phone' })
    expect(parseGuestList('Анна, 8 917 000-11-2')[0]).toMatchObject({ name: 'Анна', error: 'phone' })
    expect(parseGuestList('Анна, 12345')[0]!.phone).toBeUndefined()
  })

  it('без имени и с плохим телефоном — error: name (без имени строка не уйдёт в любом случае)', () => {
    expect(parseGuestList('12345')[0]).toMatchObject({ name: '', error: 'name' })
  })

  it('второе поле без цифр и без «+1» — не телефон и не имя, пропускается (имя — первое такое поле)', () => {
    expect(parseGuestList('Анна Петрова, мама жениха, +1')[0]).toMatchObject({ name: 'Анна Петрова', plusOne: true })
  })

  it('исходная строка сохраняется в raw — предпросмотр показывает её при ошибке', () => {
    expect(parseGuestList('  Анна, 12345  ')[0]!.raw).toBe('Анна, 12345')
  })

  it('пустой текст и текст из одних переносов — пустой список', () => {
    expect(parseGuestList('')).toEqual([])
    expect(parseGuestList('\r\n\n  \n')).toEqual([])
  })
})

describe('ключи дедупликации — то же правило, что у сервера', () => {
  it('guestNameKey: без регистра и лишних пробелов', () => {
    expect(guestNameKey('  Анна   Петрова ')).toBe('анна петрова')
    expect(guestNameKey('МАРК')).toBe(guestNameKey('марк'))
  })

  it('normalizeRuPhone: 8…/7…/+7… и десять цифр с 9 → +7XXXXXXXXXX; иное — null', () => {
    expect(normalizeRuPhone('8 917 000-11-22')).toBe('+79170001122')
    expect(normalizeRuPhone('+7 (917) 000-11-22')).toBe('+79170001122')
    expect(normalizeRuPhone('79170001122')).toBe('+79170001122')
    expect(normalizeRuPhone('9170001122')).toBe('+79170001122')
    expect(normalizeRuPhone('12345')).toBeNull()
    expect(normalizeRuPhone('+1 917 000 11 22')).toBeNull()
    expect(normalizeRuPhone('')).toBeNull()
  })
})
