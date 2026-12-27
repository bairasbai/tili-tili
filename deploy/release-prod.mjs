import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { checkReleaseEndpoints, parsePreflightTarget } from './preflight-release.mjs'

const usage = 'node deploy/release-prod.mjs --base-url <URL> --policy-version <редакция> [--localdb] [--apply]'
const deployDir = fileURLToPath(new URL('./', import.meta.url))
const composeFile = fileURLToPath(new URL('./docker-compose.prod.yml', import.meta.url))
const legalSource = new URL('../Тили-тили/app/src/lib/legal.ts', import.meta.url)
const checkApiConfig = [
  'import { loadConfig } from "./dist/config.js"',
  'import { createDb } from "./dist/plugins/db.js"',
  'try {',
  '  const config = loadConfig()',
  '  if (config.env !== "production" || config.policyVersion !== process.argv[1] ||',
  '      config.publicWebOrigin !== process.argv[2]) throw new Error()',
  '  const db = createDb(config.databaseUrl, { error() {} })',
  '  try {',
  '    const result = await db.query("select current_schema() as schema")',
  '    if (result.rows[0]?.schema !== "public") process.exitCode = 2',
  '  } finally { await db.close() }',
  '} catch { process.exitCode = 2 }',
].join('\n')
const apiSettings = ['DATABASE_URL', 'REDIS_URL', 'CORS_ORIGINS', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET',
  'SMSAERO_EMAIL', 'SMSAERO_KEY', 'SMSAERO_SIGN']

function compose(args, { capture = false, definition, project } = {}) {
  const source = definition ? ['-p', project, '-f', '-'] : ['-f', composeFile]
  const result = spawnSync('docker', ['compose', '--project-directory', deployDir, ...source, ...args], {
    cwd: deployDir,
    encoding: 'utf8',
    input: definition,
    stdio: [definition ? 'pipe' : 'ignore', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'],
    windowsHide: true,
  })
  if (result.error || result.status !== 0) {
    throw new Error('Docker Compose завершился с ошибкой')
  }
  if (capture && result.stderr.trim()) {
    console.error('Docker Compose сообщил предупреждения при чтении конфигурации.')
  }
  return result.stdout
}

function databaseTarget(value) {
  const url = URL.parse(value)
  const targetOptions = ['host', 'port', 'user', 'password', 'dbname', 'database']
  if (!url || !['postgresql:', 'postgres:'].includes(url.protocol) ||
      !url.hostname || url.hostname.includes('%') || url.pathname.length <= 1 || url.hash ||
      [...url.searchParams.keys()].some(key => targetOptions.includes(key))) {
    throw new Error('DATABASE_URL должен задавать цель подключения в самом адресе')
  }
  return url
}

function serviceEnvironment(service) {
  // Compose escapes literal dollars when it prints its reusable JSON model.
  return Object.fromEntries(Object.entries(service?.environment ?? {}).map(([name, value]) => [
    name, typeof value === 'string' ? value.replaceAll('$$', '$') : value,
  ]))
}

function checkResolvedConfig(model, { base, policyVersion }, localdb) {
  const api = serviceEnvironment(model.services?.api)
  for (const key of apiSettings) {
    if (!api[key]?.trim()) throw new Error(`Укажите ${key} в конфигурации API`)
  }
  if (api.JWT_ACCESS_SECRET.length < 32 || api.JWT_REFRESH_SECRET.length < 32 ||
      api.JWT_ACCESS_SECRET === api.JWT_REFRESH_SECRET) {
    throw new Error('JWT_ACCESS_SECRET и JWT_REFRESH_SECRET должны различаться и содержать не менее 32 символов')
  }
  if (api.SMS_PROVIDER !== 'smsaero') throw new Error('Для API требуется SMS_PROVIDER=smsaero')
  if (!api.CORS_ORIGINS.split(',').some(origin => origin.trim() === base.origin)) {
    throw new Error('Адрес проверки должен присутствовать в CORS_ORIGINS')
  }
  const publicOrigins = [
    ['PUBLIC_WEB_ORIGIN API', api.PUBLIC_WEB_ORIGIN],
    ['VITE_PUBLIC_WEB_ORIGIN веб-сборки', model.services?.web?.build?.args?.VITE_PUBLIC_WEB_ORIGIN],
  ]
  for (const [name, value] of publicOrigins) {
    const raw = typeof value === 'string' ? value.trim() : ''
    const origin = URL.parse(raw)
    if (!origin || !/^https:\/\/[^:/\\?#@\s]+(?::\d+)?\/?$/i.test(raw) ||
        !/^[a-z0-9.-]+$/i.test(origin.hostname) || origin.href !== base.origin + '/') {
      throw new Error(`Укажите ${name} как HTTPS-адрес стенда из --base-url без пути и реквизитов доступа`)
    }
  }
  const legalVersion = readFileSync(legalSource, 'utf8')
    .match(/^export const LEGAL_TEXT_VERSION = ['"]([^'"\r\n]+)['"]/m)?.[1]
  if (legalVersion !== policyVersion || (api.POLICY_VERSION?.trim() && api.POLICY_VERSION !== policyVersion)) {
    throw new Error('Редакция проверки должна совпадать с текстами клиента и эффективным POLICY_VERSION API')
  }
  if (api.DATABASE_URL !== serviceEnvironment(model.services?.migrate).DATABASE_URL) {
    throw new Error('DATABASE_URL мигратора и API не совпадают')
  }

  const db = databaseTarget(api.DATABASE_URL)
  const host = db.hostname.toLowerCase().replace(/\.$/, '')
  if (localdb) {
    const settings = serviceEnvironment(model.services?.db)
    if (host !== 'db' || (db.port && db.port !== '5432') ||
        decodeURIComponent(db.username) !== settings.POSTGRES_USER ||
        decodeURIComponent(db.pathname.slice(1)) !== settings.POSTGRES_DB ||
        !settings.POSTGRES_PASSWORD || decodeURIComponent(db.password) !== settings.POSTGRES_PASSWORD) {
      throw new Error('Сверьте DATABASE_URL с хостом db, портом 5432 и настройками POSTGRES_USER, POSTGRES_DB и POSTGRES_PASSWORD')
    }
  } else if (['db', 'localhost', '0.0.0.0', '[::1]'].includes(host) || host.startsWith('127.')) {
    throw new Error('Для внешней PostgreSQL укажите адрес, доступный из контейнера API')
  }
}

function checkLegalOperator(model) {
  const args = model.services?.web?.build?.args
  if (typeof args?.VITE_LEGAL_OPERATOR_NAME !== 'string' || !args.VITE_LEGAL_OPERATOR_NAME.trim()) {
    throw new Error('Укажите VITE_LEGAL_OPERATOR_NAME для выпуска')
  }
  // Match the address format accepted by the legal page's z.email().
  const email = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/
  if (typeof args.VITE_LEGAL_PRIVACY_EMAIL !== 'string' || !email.test(args.VITE_LEGAL_PRIVACY_EMAIL.trim())) {
    throw new Error('Укажите корректный VITE_LEGAL_PRIVACY_EMAIL для выпуска')
  }
}

function freezeComposeModel(model) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(model.name ?? '')) {
    throw new Error('Проверьте имя проекта Docker Compose')
  }
  for (const service of Object.values(model.services)) delete service.env_file
  // Keep the same database and environment even if the original env_file changes during the build.
  return { project: model.name, definition: JSON.stringify(model) }
}

export async function runRelease(argv, { docker = compose, check = checkReleaseEndpoints, out = console } = {}) {
  let values, target
  try {
    ({ values } = parseArgs({ args: argv, options: {
      'base-url': { type: 'string' },
      'policy-version': { type: 'string' },
      localdb: { type: 'boolean' },
      apply: { type: 'boolean' },
      help: { type: 'boolean' },
    } }))
    if (values.help) {
      out.log(usage)
      return 0
    }
    target = parsePreflightTarget(values['base-url'], values['policy-version'])
  } catch {
    out.error(usage)
    return 2
  }

  const runtime = values.localdb ? ['--profile', 'localdb'] : []
  const migration = [...runtime, '--profile', 'migration']
  let model
  try {
    const resolved = docker([...migration, 'config', '--format', 'json'], { capture: true })
    model = JSON.parse(resolved)
  } catch {
    out.error('Не удалось прочитать конфигурацию docker-compose.prod.yml. Проверьте Docker Compose и настройки окружения.')
    return 2
  }
  let execution
  try {
    checkResolvedConfig(model, target, values.localdb)
    if (values.apply) checkLegalOperator(model)
    execution = freezeComposeModel(model)
  } catch (error) {
    // Errors from parsers can carry the input, so only our explicit messages are printed.
    out.error(error instanceof URIError || error instanceof TypeError
      ? 'Проверьте формат конфигурации PostgreSQL и API'
      : error.message)
    return 2
  }

  const steps = [
    ['Сборка образов web, api и migrate', [...migration, 'build', 'web', 'api', 'migrate']],
    ['Подготовка образов сервисов', [...runtime, 'pull', '--policy', 'missing', 'redis', ...(values.localdb ? ['db'] : [])]],
  ]
  if (values.localdb) steps.push(['Запуск и проверка PostgreSQL', [...runtime, 'up', '-d', '--wait', '--pull', 'never', 'db']])
  steps.push(
    ['Проверка конфигурации собранного API и подключения к PostgreSQL в схеме public',
      [...runtime, 'run', '--rm', '--interactive=false', '-T', '--no-deps', '--pull', 'never',
        'api', 'node', '--input-type=module', '-e', checkApiConfig, target.policyVersion, target.base.origin]],
    ['Миграции PostgreSQL', [...migration, 'run', '--rm', '--interactive=false', '-T', '--no-deps', '--pull', 'never', 'migrate']],
    ['Запуск и проверка web, api и redis', [...runtime, 'up', '-d', '--wait', '--wait-timeout', '240', '--no-build', '--pull', 'never',
      'web', 'api', 'redis']],
  )
  out.log(`План выпуска для ${target.base.origin} (Compose: ${execution.project})`)
  for (const [name] of steps) out.log(`• ${name}`)
  out.log('• HTTP-проверка стенда')
  if (!values.apply) return 0

  for (const [name, args] of steps) {
    out.log(name)
    try {
      docker(args, execution)
    } catch {
      out.error(`Выпуск остановлен на шаге «${name}»`)
      return 1
    }
  }
  if (!await check(target)) {
    out.error('HTTP-проверка не пройдена. Проверьте состояние стенда по RUNBOOK.md.')
    return 1
  }
  out.log('HTTP-проверка стенда пройдена.')
  return 0
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await runRelease(process.argv.slice(2))
}
