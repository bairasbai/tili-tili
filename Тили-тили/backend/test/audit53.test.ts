import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Сторож серийной группы (F6, шаг 7-8) — без базы, без сети: устройство
 * прогона, а не поведение сервера.
 *
 * Файл, который проходит по всей таблице табличной задачей или правит
 * общий справочник категорий, делит состояние со всеми соседями (FP-1) —
 * он обязан идти по одному и после остальных (`vitest.serial.json`), а не
 * параллельно. Этот сторож — единственное, что держит список верным: он
 * красный, если список отстал от кода (новый файл завёл такой же импорт и
 * забыл себя дописать) или обогнал его (путь в списке ничего такого не
 * делает), и красный, если сама конфигурация не читает список или не
 * держит серийную группу отдельно от параллельной (R6-1).
 *
 * В список не входит сам этот файл: его литералы — образцы поиска для
 * проверки (4), в том числе `/admin/categories`, а не настоящие вызовы.
 */

const DIR = path.dirname(fileURLToPath(import.meta.url))
const SELF = path.basename(fileURLToPath(import.meta.url))

function testFileNames(): string[] {
  return fs
    .readdirSync(DIR)
    .filter((name) => name.endsWith('.test.ts') && name !== SELF)
    .sort()
}

/* Один токенайзер на оба применения — вырезание комментариев и разбор
 * литералов — и то, и другое ОДНИМ проходом по одному и тому же устройству
 * распознавания строк. Раздельные проходы (сперва наивно резать `//…` по
 * всему тексту, потом искать литералы) ломаются на первом же `https://…`
 * внутри шаблонной строки: `//` там — часть адреса, а не комментарий, и
 * наивная резка срезает всё до конца строки, включая закрывающую кавычку —
 * дальше кавычки расходятся до конца файла. Здесь `//` и `/* … *\/` ищутся
 * TOGETHER с самими литералами: строковый литерал целиком (в том числе
 * многострочный шаблон и `://` внутри него) — один матч этого же регэкспа,
 * и `//`/`/* … *\/` внутри уже отработавшего матча строки заявку на новый
 * старт не получают.
 *
 * Регулярные литералы (F6-G6-05) — тем же проходом: без своей ветки кавычка
 * внутри `/…/` (например, `/"/g`) читалась бы как начало НАСТОЯЩЕЙ строки и
 * тянула бы разбор до следующей случайной кавычки в файле — голый
 * `update … set` без `where` между ними проверка (4) не увидела бы вовсе.
 * Признак начала — `/`, не после буквы/цифры/`$`/`)`/`]` (иначе это деление,
 * не литерал); тело — не `/`\`CR`LF`[`, экранированный символ или `[…]`
 * (класс символов, в котором `]` без экрана не бывает); перевод строки внутри
 * тела не бывает — как и в настоящем JS, недописанный до конца строки «регэкс»
 * такой веткой не матчится и остаётся обычным текстом (деление, а не литерал).
 * Найденный литерал — как комментарий: не несёт значения, из текста вырезается. */
const TOKEN =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|(?<![\w$)\]])\/(?:[^/\\\r\n[]|\\.|\[(?:[^\]\\\r\n]|\\.)*\])+\/[a-z]*|`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gs
/** Комментарии и регулярные литералы начинаются с `/` — строковые и шаблонные
 *  литералы никогда: единственного признака достаточно (F6-G6-05). */
const isComment = (token: string) => token.startsWith('/')

/** Комментарии вырезаны, строковые литералы — байт в байт как в исходнике. */
function stripComments(text: string): string {
  return text.replace(TOKEN, (m) => (isComment(m) ? '' : m))
}

/** Все строковые и шаблонные литералы файла — целиком, не построчно: SQL
 *  часто многострочный, и `where` может стоять на следующей строке того же
 *  запроса — резать по строке значило бы путать перенос строки с концом
 *  запроса (проверено на `audit7.test.ts`/`stage7.test.ts` — там `where`
 *  всегда на следующей строке того же литерала). */
function stringLiterals(rawText: string): string[] {
  const out: string[] = []
  for (const m of rawText.matchAll(TOKEN)) {
    if (!isComment(m[0])) out.push(m[0])
  }
  return out
}

function hasWaitGraph(code: string): boolean {
  return /\bpg_stat_activity\b/.test(code) && /\bpg_blocking_pids\s*\(/.test(code)
}

const regexEscape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Keep offsets while excluding commented/string/regex examples from executable calls. */
const executableOutline = (code: string) => code.replace(TOKEN, token => token.replace(/[^\r\n]/g, ' '))
const fixtureSource = (name: string) => fs.readFileSync(path.join(DIR, 'helpers', name), 'utf8')
type FixtureClass = { code: string; outline: string; parent: string | null }

function fixtureClass(raw: string, name: string): FixtureClass | null {
  const code = stripComments(raw), outline = executableOutline(code)
  const declarations = [...outline.matchAll(new RegExp(`\\bexport\\s+class\\s+${regexEscape(name)}(?:\\s+extends\\s+([A-Za-z_$][\\w$]*))?\\s*\\{`, 'g'))]
  if (declarations.length !== 1) return null
  const declaration = declarations[0]!, open = declaration.index + declaration[0].length - 1, end = matchBracket(outline, open)
  return end < 0 ? null : { code: code.slice(open + 1, end), outline: outline.slice(open + 1, end), parent: declaration[1] ?? null }
}
function atClassTop(outline: string, index: number): boolean {
  let depth = 0
  for (let i = 0; i < index; i++) { if (outline[i] === '{') depth++; else if (outline[i] === '}') depth-- }
  return depth === 0
}
/** Only the two existing async methods, with their real balanced signatures/bodies. */
function fixtureMethod(fixture: FixtureClass, name: string): string | null {
  const methods = [...fixture.outline.matchAll(new RegExp(`\\basync\\s+${regexEscape(name)}\\s*\\(`, 'g'))]
    .filter(method => atClassTop(fixture.outline, method.index))
  if (methods.length !== 1) return null
  const method = methods[0]!
  let i = method.index + method[0].length, depth = 1
  for (; i < fixture.outline.length && depth; i++) { if (fixture.outline[i] === '(') depth++; else if (fixture.outline[i] === ')') depth-- }
  const body = /^\s*\{/.exec(fixture.outline.slice(i))
  if (depth || !body) return null
  const open = i + body[0].length - 1, end = matchBracket(fixture.outline, open)
  return end < 0 ? null : fixture.code.slice(open + 1, end)
}
function importedFixtureNames(code: string, name: string, module: string): string[] {
  const outline = executableOutline(code), names: string[] = []
  const imports = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*['"]${regexEscape(module)}\\.(?:js|ts)['"]`, 'g')
  for (const imported of code.matchAll(imports)) {
    if (outline.slice(imported.index, imported.index + 6) !== 'import') continue
    for (const specifier of imported[1]!.split(',')) {
      const binding = new RegExp(`^${regexEscape(name)}(?:\\s+as\\s+([A-Za-z_$][\\w$]*))?$`).exec(specifier.trim())
      if (binding) names.push(binding[1] ?? name)
    }
  }
  return names
}
function realFixtureWaitQuery(body: string): boolean {
  const calls = /\bawait\s+this\s*\.\s*db\s*\.\s*query(?:\s*<[\s\S]*?>)?\s*\(/g
  for (const call of executableOutline(body).matchAll(calls)) {
    const start = call.index + call[0].length, rest = body.slice(start), space = /^\s*/.exec(rest)![0].length
    try {
      TOKEN.lastIndex = start + space
      const sql = TOKEN.exec(body)
      if (sql?.index === start + space && !isComment(sql[0]) && /\bfrom\s+pg_stat_activity\b/i.test(sql[0]) && hasWaitGraph(sql[0])) return true
    } finally { TOKEN.lastIndex = 0 }
  }
  return false
}

/** Closed base/derived traversal, not a test filename exemption or a general call graph. */
function callsSharedFixtureGraph(code: string, readHelper = fixtureSource): boolean {
  code = stripComments(code)
  const outline = executableOutline(code)
  for (const name of ['AdditionalEventFixture', 'UndatedFixture'] as const) {
    for (const binding of importedFixtureNames(code, name, './helpers/' + (name === 'AdditionalEventFixture' ? 'additionalEventFixture' : 'additionalEventUndatedFixture'))) {
      const instances = new RegExp(`\\b(?:const|let)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*new\\s+${regexEscape(binding)}\\s*\\(`, 'g')
      for (const instance of outline.matchAll(instances)) {
        const receiver = regexEscape(instance[1]!), called = (method: string) =>
          new RegExp(`(?<![\\w$])${receiver}\\s*\\.\\s*${method}\\s*\\(`).test(outline)
          && !new RegExp(`(?<![\\w$])${receiver}\\s*\\.\\s*${method}\\s*=(?!=)`).test(outline)
        if (!called('blocked') && !(name === 'UndatedFixture' && called('duringWait'))) continue
        const base = fixtureClass(readHelper('additionalEventFixture.ts'), 'AdditionalEventFixture')
        const blocked = base && fixtureMethod(base, 'blocked')
        if (!base || base.parent || !blocked || !realFixtureWaitQuery(blocked)) continue
        if (name === 'AdditionalEventFixture') return true
        const derivedCode = stripComments(readHelper('additionalEventUndatedFixture.ts'))
        const derived = fixtureClass(derivedCode, 'UndatedFixture')
        if (!derived?.parent || !importedFixtureNames(derivedCode, 'AdditionalEventFixture', './additionalEventFixture').includes(derived.parent)) continue
        if ([...derived.outline.matchAll(/\bblocked\s*(?:\(|[:=])/g)].some(member => atClassTop(derived.outline, member.index))) continue
        if (called('blocked')) return true
        const duringWait = fixtureMethod(derived, 'duringWait')
        if (duringWait && /\bawait\s+this\s*\.\s*blocked\s*\(/.test(executableOutline(duringWait))) return true
      }
    }
  }
  return false
}

const JOBS_EXPORTS_EXCLUDED = new Set(['eraseUser', 'registerJobs', 'JobStats'])

/** Импортирует табличную задачу (jobs/index.js — всё, кроме eraseUser,
 *  registerJobs и типов; reviews/rating.js — recomputeAllRatings;
 *  notify/push.js — sendDuePushes) или трогает справочник категорий. */
function touchesSharedState(rawText: string): boolean {
  const code = stripComments(rawText)

  // start()/close() of this native fixture preserve a whole-database audit
  // snapshot. Its lifetime must not overlap another suite's scoped cleanup,
  // even when the test itself does not inspect the global lock wait graph.
  const outline = executableOutline(code)
  for (const ctor of importedFixtureNames(code, 'AdditionalEventFixture', './helpers/additionalEventFixture')) {
    const instances = new RegExp(`\\b(?:const|let)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*new\\s+${regexEscape(ctor)}\\s*\\(`, 'g')
    for (const instance of outline.matchAll(instances)) {
      if (new RegExp(`\\b${regexEscape(instance[1]!)}\\s*\\.\\s*start\\s*\\(`).test(outline)) return true
    }
  }

  const jobsImport = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]\.\.\/src\/jobs\/index\.(?:js|ts)['"]/g
  for (const m of code.matchAll(jobsImport)) {
    // Группа обязательная (не `(…)?`) — при матче она всегда захвачена, пусть
    // и пустой строкой; `!` закрывает TS2532 под noUncheckedIndexedAccess.
    const names = m[1]!
      .split(',')
      .map((s) => s.trim().split(/\s+as\s+/)[0]!.trim())
      .filter(Boolean)
    if (names.some((n) => !JOBS_EXPORTS_EXCLUDED.has(n))) return true
  }
  if (/from\s*['"]\.\.\/src\/reviews\/rating\.(?:js|ts)['"]/.test(code) && /\brecomputeAllRatings\b/.test(code)) return true
  if (/from\s*['"]\.\.\/src\/notify\/push\.(?:js|ts)['"]/.test(code) && /\bsendDuePushes\b/.test(code)) return true
  if (/from\s*['"]\.\.\/src\/notify\/task-notifications\.(?:js|ts)['"]/.test(code) && /\b(sendTaskReminders|pruneTaskNotifications)\b/.test(code)) return true
  for (const [job, module] of [
    ['processRecoveryRequests', '../src/jobs/recovery-requests'],
    ['sendDueRecoveryMail', '../src/jobs/recovery-mail'],
  ] as const) {
    const names = importedFixtureNames(code, job, module)
    if (names.some((name) => new RegExp(`(?<![\\w$])${regexEscape(name)}\\s*\\(`).test(outline))) return true
  }
  if (code.includes('/admin/categories')) return true
  // Lock witnesses inspect the database-wide wait graph. Keep their schedules
  // serial so another suite cannot become an extra waiter in that witness.
  if (hasWaitGraph(code) || callsSharedFixtureGraph(code)) return true
  /* Временный триггер сбоя — DDL на общей таблице: пока он висит, через него
   * проходит каждая запись соседей в эту таблицу, а создание и снятие берут
   * блокировку всей таблицы (ревью 018, 018-B BB-03). */
  if (/\bcreate\s+(?:constraint\s+)?trigger\b/i.test(code)) return true
  if (/\block\s+table\b/i.test(code)) return true
  // Constraints also alter a shared table and take relation-wide locks.
  if (/\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:"?public"?\s*\.\s*)?(?:"[^"]+"|[a-z_][a-z0-9_]*)\s+(?:add|drop)\s+constraint\b/i.test(code)) return true
  if (/\b(insert\s+into|update|delete\s+from)\s+(categories|category_synonyms)\b/i.test(code)) return true
  return false
}

function readSerialList(): string[] {
  const p = path.join(DIR, '..', 'vitest.serial.json')
  if (!fs.existsSync(p)) return [] // нет файла — пустой список (F6 шаг 7)
  return JSON.parse(fs.readFileSync(p, 'utf8')) as string[]
}

/**
 * Индекс закрывающей скобки, парной открывающей на `openIdx` (F6-G6-04).
 *
 * `{`/`[` считаются в одну глубину (валидный TS их и так вкладывает
 * согласованно) — отдельного типа парности не нужно. Строковые/шаблонные
 * литералы и комментарии пропускаются ЦЕЛИКОМ тем же `TOKEN`, что и выше:
 * скобка внутри пути (`'./vitest.serial.json'`) или комментария в глубину
 * не считается. `-1` — скобки не сошлись (испорченный файл).
 *
 * `TOKEN` — общий модульный regex с флагом `g`, которым пользуется и (4)
 * (`stringLiterals`, через `matchAll` — по спеку ECMA-262 `matchAll` СНИМАЕТ
 * стартовую позицию с `lastIndex` регэкспа В МОМЕНТ ВЫЗОВА). Ручной
 * `TOKEN.exec()` ниже двигает `TOKEN.lastIndex`; без сброса в `finally` ниже
 * не покрывал (F6-G4r5, P1-смежная находка): после (3) он оставался на
 * позиции последнего найденного здесь токена (успешный выход по `depth===0`
 * или исчерпание текста — оба пути без явного «нет совпадения», который
 * иначе обнулил бы его сам), и (4) в СЛЕДУЮЩЕМ `it` начинал `matchAll` не с
 * начала файла, а с этого чужого места — совпадения съезжали, кавычки
 * расходились, и в offenders набивался мусор из audit15/audit43/audit44/
 * audit8/stage7 (порядок тестов внутри файла — объявленный, (3) перед (4)). */
function matchBracket(text: string, openIdx: number): number {
  let depth = 0
  let i = openIdx
  try {
    while (i < text.length) {
      const ch = text[i]!
      if (ch === '"' || ch === "'" || ch === '`' || (ch === '/' && (text[i + 1] === '*' || text[i + 1] === '/'))) {
        TOKEN.lastIndex = i
        const m = TOKEN.exec(text)
        if (m && m.index === i) {
          i += m[0].length
          continue
        }
      }
      if (ch === '{' || ch === '[') depth++
      else if (ch === '}' || ch === ']') {
        depth--
        if (depth === 0) return i
      }
      i++
    }
    return -1
  } finally {
    TOKEN.lastIndex = 0
  }
}

describe('audit53: устройство серийной группы держит верный список файлов', () => {
  const serial = readSerialList()
  const serialSet = new Set(serial)

  it('explicit whole-table locks require serial execution, but row locks and comments do not', () => {
    expect(touchesSharedState("await client.query('lock table guests in access exclusive mode')")).toBe(true)
    expect(touchesSharedState('await client.query(`lock table ${door} in access exclusive mode`)')).toBe(true)
    expect(touchesSharedState("// lock table guests\nawait client.query('select id from guests where id=$1 for update')")).toBe(false)
  })

  it('a started native whole-audit fixture requires serial execution; an unrelated name or comment does not', () => {
    expect(touchesSharedState("import { AdditionalEventFixture as Native } from './helpers/additionalEventFixture.js'; const h = new Native(); await h.start()" )).toBe(true)
    expect(touchesSharedState('const h = new AdditionalEventFixture(); await h.start()')).toBe(false)
    expect(touchesSharedState("// import { AdditionalEventFixture } from './helpers/additionalEventFixture.js'; const h = new AdditionalEventFixture(); await h.start()" )).toBe(false)
    expect(touchesSharedState("import { AdditionalEventFixture } from './helpers/additionalEventFixture.js'; const h = new AdditionalEventFixture(); h.fixture()" )).toBe(false)
  })

  it('распознаёт shared constraint DDL, сохраняя scoped DML и комментарии отдельно', () => {
    expect(touchesSharedState('db.query(`ALTER TABLE public.audit_log ADD CONSTRAINT ${name} CHECK (true)` )')).toBe(true)
    expect(touchesSharedState('db.query(`alter table if exists "public"."audit_log" drop constraint ${name}`)')).toBe(true)
    expect(touchesSharedState('db.query("update notifications set cancelled_at=now() where id=$1", [id])')).toBe(false)
    expect(touchesSharedState('// alter table audit_log add constraint test check (true)')).toBe(false)
    expect(touchesSharedState('db.query(`select pid from pg_stat_activity where $1=any(pg_blocking_pids(pid))`, [holder])')).toBe(true)
    expect(touchesSharedState('db.query(`select pg_backend_pid()` )')).toBe(false)
    expect(touchesSharedState('// pg_stat_activity pg_blocking_pids(pid)')).toBe(false)
  })

  it.each([
    ['processRecoveryRequests', '../src/jobs/recovery-requests.js'],
    ['sendDueRecoveryMail', '../src/jobs/recovery-mail.js'],
  ])('puts the shared recovery job %s in the serial group', (name, path) => {
    const declaration = `import { ${name} as tick } from '${path}'`
    expect(touchesSharedState(`${declaration}; await tick(db)`)).toBe(true)
    expect(touchesSharedState(`${declaration}; // await tick(db)`)).toBe(false)
    expect(touchesSharedState('await tick(db)')).toBe(false)
  })

  it.each([
    "import { AdditionalEventFixture } from './helpers/additionalEventFixture.js'; const h = new AdditionalEventFixture(); await h.blocked(1, 'own wait')",
    "import { AdditionalEventFixture as Fixture } from './helpers/additionalEventFixture.ts'; let witness = new Fixture(); await witness.blocked(1, 'own wait')",
  ])('a used exact fixture instance delegates a real database-wide wait graph %#', source => {
    expect(touchesSharedState(source)).toBe(true)
  })

  it.each([
    "import { AdditionalEventFixture } from './helpers/additionalEventFixture.js'; const h = new AdditionalEventFixture()",
    "import { AdditionalEventFixture } from './helpers/additionalEventFixture.js'; const h = new AdditionalEventFixture(); // await h.blocked(1, 'comment only')",
    "import { AdditionalEventFixture } from './helpers/additionalEventFixture.js'; const h = new AdditionalEventFixture(); await other.blocked(1, 'different instance')",
    "import { AdditionalEventFixture } from './helpers/unrelatedFixture.js'; const h = new AdditionalEventFixture(); await h.blocked(1, 'wrong source')",
    "const h = new AdditionalEventFixture(); await h.blocked(1, 'unimported constructor')",
    "// import { AdditionalEventFixture } from './helpers/additionalEventFixture.js'\nconst h = new AdditionalEventFixture(); await h.blocked(1, 'commented import')",
  ])('an unused, commented or unrelated fixture is not a shared graph exemption %#', source => {
    expect(touchesSharedState(source)).toBe(false)
  })

  it('the actual delegated matrix remains subject to required serial membership', () => {
    const rel = 'test/additionalEventBookingMatrix.test.ts'
    expect(touchesSharedState(fs.readFileSync(path.join(DIR, '..', rel), 'utf8'))).toBe(true)
    expect(serialSet.has(rel)).toBe(true)
  })

  it.each([
    "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); await h.blocked(1, 'inherited')",
    "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); await h.duringWait(f, 'delegated', action, mutate)",
    "import { UndatedFixture as Lane } from './helpers/additionalEventUndatedFixture.ts'; let witness = new Lane(); await witness.duringWait(f, 'alias', action, mutate)",
  ])('used derived fixture reaches the exact inherited native graph %#', source => {
    expect(touchesSharedState(source)).toBe(true)
  })

  it.each([
    "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture()",
    "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); // await h.duringWait(f, 'comment', action, mutate)",
    "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); const example = 'await h.duringWait(f, label, action, mutate)'",
    "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); await other.duringWait(f, 'other', action, mutate)",
    "import { UndatedFixture } from './helpers/unrelatedFixture.js'; const h = new UndatedFixture(); await h.duringWait(f, 'unrelated', action, mutate)",
    "const h = new UndatedFixture(); await h.duringWait(f, 'unimported', action, mutate)",
    "const example = `import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); await h.duringWait(f, 'quoted', action, mutate)`",
    "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); await h.unrelated(f)",
    "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); h.duringWait = fake; await h.duringWait(f, 'override', action, mutate)",
  ])('derived imports and fake calls cannot substitute a used graph path %#', source => {
    expect(touchesSharedState(source)).toBe(false)
  })

  it('derived membership requires real inheritance, delegation and the base query body', () => {
    const source = "import { UndatedFixture } from './helpers/additionalEventUndatedFixture.js'; const h = new UndatedFixture(); await h.duringWait(f, 'own', action, mutate)"
    const derived = fixtureSource('additionalEventUndatedFixture.ts')
    const noDelegation = derived.replace('await this.blocked(held.pid, label)', "void 'this.blocked(held.pid, label)'")
    expect(noDelegation).not.toBe(derived)
    expect(callsSharedFixtureGraph(source, name => name === 'additionalEventUndatedFixture.ts' ? noDelegation : fixtureSource(name))).toBe(false)
    const noInheritance = derived.replace('extends AdditionalEventFixture', 'extends UnrelatedFixture')
    expect(noInheritance).not.toBe(derived)
    expect(callsSharedFixtureGraph(source, name => name === 'additionalEventUndatedFixture.ts' ? noInheritance : fixtureSource(name))).toBe(false)
    const override = derived.replace('extends AdditionalEventFixture {', 'extends AdditionalEventFixture { async blocked() { return undefined }')
    expect(override).not.toBe(derived)
    expect(callsSharedFixtureGraph(source, name => name === 'additionalEventUndatedFixture.ts' ? override : fixtureSource(name))).toBe(false)
    for (const fakeBase of [
      "export class AdditionalEventFixture { async blocked() { const doc = 'pg_stat_activity pg_blocking_pids(pid)' } }",
      "export class AdditionalEventFixture { async blocked() { await other.query('select pg_blocking_pids(pid) from pg_stat_activity') } }",
      "export class AdditionalEventFixture { async unrelated() { await this.db.query('select pg_blocking_pids(pid) from pg_stat_activity') } async blocked() { return undefined } }",
    ]) expect(callsSharedFixtureGraph(source, name => name === 'additionalEventFixture.ts' ? fakeBase : fixtureSource(name))).toBe(false)
  })

  it.each(['additionalEventUndated.test.ts', 'additionalEventUndatedMove.test.ts'])(
    'actual inherited/delegated wait file requires serial membership: %s', name => {
      expect(touchesSharedState(fs.readFileSync(path.join(DIR, name), 'utf8'))).toBe(true)
      expect(serialSet.has('test/' + name)).toBe(true)
    })

  it('(1) каждый файл, трогающий общее состояние, — в vitest.serial.json', () => {
    const missing: string[] = []
    for (const name of testFileNames()) {
      const text = fs.readFileSync(path.join(DIR, name), 'utf8')
      if (touchesSharedState(text) && !serialSet.has(`test/${name}`)) missing.push(name)
    }
    expect(missing, `трогают общее состояние, но не в списке: ${missing.join(', ')}`).toEqual([])
  })

  it('(2) каждый путь списка существует и подпадает под правило (1)', () => {
    const bad: string[] = []
    for (const rel of serial) {
      const abs = path.join(DIR, '..', rel)
      if (!fs.existsSync(abs)) {
        bad.push(`${rel}: пути не существует`)
        continue
      }
      if (!touchesSharedState(fs.readFileSync(abs, 'utf8'))) bad.push(`${rel}: не трогает общее состояние`)
    }
    expect(bad, bad.join('; ')).toEqual([])
  })

  it('(3) vitest.config.ts читает vitest.serial.json и держит серийную группу отдельно проектом', () => {
    const cfgPath = path.join(DIR, '..', 'vitest.config.ts')
    const cfg = fs.readFileSync(cfgPath, 'utf8')
    expect(cfg.includes('vitest.serial.json'), 'конфигурация не читает vitest.serial.json').toBe(true)
    expect(/\bprojects\s*:/.test(cfg), 'нет test.projects').toBe(true)
    expect(/fileParallelism\s*:\s*false/.test(cfg), 'нет fileParallelism: false у серийного проекта').toBe(true)
    expect(/groupOrder\s*:\s*1/.test(cfg), 'нет sequence.groupOrder: 1').toBe(true)
    /* R6-1: корневой `test.include` склеился бы с `include: SERIAL` через
     * `extends: true` + `mergeConfig` (массивы конкатенируются) — серийный
     * проект получил бы ВСЕ файлы, а не-серийные шли бы дважды. Вырезаем
     * ИМЕННО массив `projects: [...]` по границам скобок (F6-G6-04: не по
     * первому вхождению слова «projects» текстом — оно может стоять раньше
     * корневого `include`, а корневой `include` может стоять и ПОСЛЕ того,
     * как массив `projects` уже закрылся, в том же объекте `test`, — старая
     * проверка такую перестановку не видела) и ищем ВКЛЮЧЕНИЕ ФАЙЛОВ ТЕСТА
     * (значение начинается на `test/`) в том, что осталось: это и есть
     * корневой блок `test` целиком, а не только его префикс. `coverage.include`
     * (значения `src/**\/*.ts`) — другое поле с тем же именем ключа и
     * законно остаётся в корне; отличать по значению, не по имени ключа. */
    const projectsArray = /\bprojects\s*:\s*\[/.exec(cfg)
    const bracketStart = projectsArray ? projectsArray.index + projectsArray[0].length - 1 : -1
    const bracketEnd = bracketStart >= 0 ? matchBracket(cfg, bracketStart) : -1
    expect(bracketEnd, 'скобки projects: [...] не сошлись').toBeGreaterThanOrEqual(0)
    const withoutProjectsArray = cfg.slice(0, bracketStart) + cfg.slice(bracketEnd + 1)
    expect(
      /include\s*:\s*\[\s*['"]test\//.test(withoutProjectsArray),
      'include с путём test/… не должен остаться в корневом test — только в projects (R6-1)',
    ).toBe(false)
  })

  it('(4) без update/delete по всей таблице в строковых литералах теста (кроме stage1 — там ждут отказа триггера)', () => {
    const offenders: string[] = []
    const bare = /\b(update\s+\w+\s+set\b|delete\s+from\s+\w+\b)/gi
    for (const name of testFileNames()) {
      if (name === 'stage1.test.ts') continue
      const raw = fs.readFileSync(path.join(DIR, name), 'utf8')
      for (const literal of stringLiterals(raw)) {
        bare.lastIndex = 0
        if (bare.test(literal) && !/\bwhere\b/i.test(literal)) {
          offenders.push(`${name}: ${literal.replace(/\s+/g, ' ').slice(0, 100)}`)
        }
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([])
  })
})
