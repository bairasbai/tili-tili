import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runRelease } from '../release-prod.mjs'

const origin = 'https://beta.example.test'
const policy = '2026-09-02'
const target = ['--base-url', origin, '--policy-version', policy]
const productionDb = 'postgresql://tili:fixture%40key@postgres.example.test/tili?sslmode=require'
const localDb = 'postgresql://tili:fixture%40key@db:5432/tili'
const resolveExternal = ['--profile', 'migration', 'config', '--format', 'json']
const build = ['build', 'web', 'api', 'migrate']
const oneOff = ['run', '--rm', '--interactive=false', '-T', '--no-deps', '--pull', 'never']
const migrate = [...oneOff, 'migrate']
const startDb = ['up', '-d', '--wait', '--pull', 'never', 'db']
const startWeb = ['up', '-d', '--wait', '--wait-timeout', '240', '--no-build', '--pull', 'never', 'web', 'api', 'redis']
const pull = ['pull', '--policy', 'missing', 'redis']

function composeModel(database = productionDb) {
  return { name: 'tili-release-fixture', services: {
    web: { build: { args: {
      VITE_PUBLIC_WEB_ORIGIN: origin,
      VITE_LEGAL_OPERATOR_NAME: 'Тестовый оператор',
      VITE_LEGAL_PRIVACY_EMAIL: 'privacy@tili-tili.example',
    } } },
    api: { env_file: [{ path: 'synthetic.env' }], environment: {
      DATABASE_URL: database,
      REDIS_URL: 'redis://redis:6379',
      CORS_ORIGINS: `${origin}, https://app.example.test`,
      PUBLIC_WEB_ORIGIN: origin,
      JWT_ACCESS_SECRET: 'access-fixture-0123456789-abcdefgh',
      JWT_REFRESH_SECRET: 'refresh-fixture-0123456789-abcdef',
      SMS_PROVIDER: 'smsaero',
      SMSAERO_EMAIL: 'fixture@example.test',
      SMSAERO_KEY: 'sms-key-fixture',
      SMSAERO_SIGN: 'Test',
    } },
    migrate: { env_file: [{ path: 'synthetic.env' }], environment: { DATABASE_URL: database } },
    db: { environment: { POSTGRES_USER: 'tili', POSTGRES_DB: 'tili', POSTGRES_PASSWORD: 'fixture@key' } },
  } }
}

function fixture({ model = composeModel(), failure, ready = true, onStep } = {}) {
  const calls = []
  const logs = []
  const errors = []
  const definitions = []
  return {
    calls, logs, errors, definitions,
    run: args => runRelease(args, {
      docker: (command, options) => {
        calls.push(command)
        const verb = command.find(word => ['config', 'build', 'pull', 'run', 'up'].includes(word))
        const action = verb === 'run' && command.includes('--input-type=module') ? 'api-config' : verb
        if (failure === action || (failure === 'db' && action === 'up' && command.at(-1) === 'db')) {
          throw new Error('sensitive-compose-output')
        }
        if (action === 'config') {
          assert.deepEqual(options, { capture: true })
          return JSON.stringify(model)
        }
        assert.equal(options.project, 'tili-release-fixture')
        assert.equal(typeof options.definition, 'string')
        definitions.push(options.definition)
        onStep?.(action)
      },
      check: ({ base, policyVersion }) => {
        calls.push(['check', base.href, policyVersion])
        return ready
      },
      out: { log: message => logs.push(message), error: message => errors.push(message) },
    }),
  }
}

function assertApiConfig(command, profile = []) {
  assert.deepEqual(command.slice(0, -3), [...profile, ...oneOff, 'api', 'node', '--input-type=module', '-e'])
  assert.match(command.at(-3), /loadConfig\(\)/)
  assert.match(command.at(-3), /config.publicWebOrigin !== process.argv\[2\]/)
  assert.match(command.at(-3), /select current_schema\(\) as schema/)
  assert.deepEqual(command.slice(-2), [policy, origin])
}

test('по умолчанию показывает план и только читает конфигурацию', async () => {
  const release = fixture()
  assert.equal(await release.run(target), 0)
  assert.deepEqual(release.calls, [resolveExternal])
  assert.match(release.logs.join('\n'), /HTTP-проверка стенда/)
  assert.doesNotMatch(release.logs.join('\n'), /sms-key-fixture|fixture%40key|access-fixture/)
})

test('позволяет просмотреть план черновика и останавливает выпуск с неполными реквизитами', async () => {
  for (const [key, value] of [
    ['VITE_LEGAL_OPERATOR_NAME', '  '],
    ['VITE_LEGAL_PRIVACY_EMAIL', ''],
    ['VITE_LEGAL_PRIVACY_EMAIL', 'operator@localhost'],
    ['VITE_LEGAL_PRIVACY_EMAIL', 'operator..name@example.test'],
  ]) {
    const model = composeModel()
    model.services.web.build.args[key] = value
    const release = fixture({ model })
    assert.equal(await release.run(target), 0)
    assert.equal(await release.run([...target, '--apply']), 2)
    assert.deepEqual(release.calls, [resolveExternal, resolveExternal])
    assert.match(release.errors.join('\n'), new RegExp(key))
  }
})

test('применяет внешний профиль: сборка, миграция, запуск и обязательная проверка', async () => {
  const release = fixture()
  assert.equal(await release.run([...target, '--apply']), 0)
  const apiConfig = release.calls[3]
  assertApiConfig(apiConfig)
  assert.deepEqual(release.calls, [
    resolveExternal, ['--profile', 'migration', ...build], pull, apiConfig, ['--profile', 'migration', ...migrate],
    startWeb, ['check', origin + '/', policy],
  ])
})

test('проверяет готовность localdb до миграции и передаёт профиль всем командам', async () => {
  const release = fixture({ model: composeModel(localDb) })
  assert.equal(await release.run([...target, '--localdb', '--apply']), 0)
  const apiConfig = release.calls[4]
  assertApiConfig(apiConfig, ['--profile', 'localdb'])
  assert.deepEqual(release.calls, [
    ['--profile', 'localdb', ...resolveExternal],
    ['--profile', 'localdb', '--profile', 'migration', ...build],
    ['--profile', 'localdb', ...pull, 'db'],
    ['--profile', 'localdb', ...startDb],
    apiConfig,
    ['--profile', 'localdb', '--profile', 'migration', ...migrate],
    ['--profile', 'localdb', ...startWeb], ['check', origin + '/', policy],
  ])
})

test('использует одну конфигурацию, если исходный файл меняется при сборке', async () => {
  const model = composeModel()
  const release = fixture({ model, onStep: step => {
    if (step !== 'build') return
    model.services.api.environment.DATABASE_URL = localDb
    model.services.migrate.environment.DATABASE_URL = localDb
  } })
  assert.equal(await release.run([...target, '--apply']), 0)
  const snapshot = release.definitions[0]
  assert.equal(new Set(release.definitions).size, 1)
  const resolved = JSON.parse(snapshot)
  assert.equal(resolved.services.api.environment.DATABASE_URL, productionDb)
  assert.equal(resolved.services.migrate.environment.DATABASE_URL, productionDb)
  assert.doesNotMatch(snapshot, /env_file|synthetic.env/)
})

test('отклоняет неверные параметры до обращения к Docker', async () => {
  const release = fixture()
  for (const args of [
    ['--apply', '--base-url', origin],
    ['--apply', '--base-url', 'https://user:private@beta.example.test/', '--policy-version', policy],
  ]) assert.equal(await release.run(args), 2)
  assert.deepEqual(release.calls, [])
  assert.doesNotMatch(release.errors.join('\n'), /user:private/)
})

test('останавливается до сборки и миграций при противоречии в эффективных параметрах', async () => {
  const scenarios = [
    ['редакция политики', composeModel(), ({ api }) => { api.environment.POLICY_VERSION = policy + ' ' }, false, /POLICY_VERSION/],
    ['адрес стенда', composeModel(), ({ api }) => { api.environment.CORS_ORIGINS = 'https://other.example.test' }, false, /CORS_ORIGINS/],
    ['адрес API отличается', composeModel(), ({ api }) => { api.environment.PUBLIC_WEB_ORIGIN = 'https://other.example.test' }, false, /PUBLIC_WEB_ORIGIN.*API/],
    ['адрес API не задан', composeModel(), ({ api }) => { delete api.environment.PUBLIC_WEB_ORIGIN }, false, /PUBLIC_WEB_ORIGIN.*API/],
    ['адрес веб-сборки отличается', composeModel(), ({ web }) => { web.build.args.VITE_PUBLIC_WEB_ORIGIN = 'https://other.example.test' }, false, /VITE_PUBLIC_WEB_ORIGIN/],
    ['адрес веб-сборки пуст', composeModel(), ({ web }) => { web.build.args.VITE_PUBLIC_WEB_ORIGIN = '' }, false, /VITE_PUBLIC_WEB_ORIGIN/],
    ['адрес веб-сборки с путём', composeModel(), ({ web }) => { web.build.args.VITE_PUBLIC_WEB_ORIGIN = origin + '/path' }, false, /VITE_PUBLIC_WEB_ORIGIN/],
    ['адрес API с реквизитами', composeModel(), ({ api }) => { api.environment.PUBLIC_WEB_ORIGIN = origin.replace('://', '://user:private@') }, false, /PUBLIC_WEB_ORIGIN.*API/],
    ['SMS', composeModel(), ({ api }) => { delete api.environment.SMSAERO_KEY }, false, /SMSAERO_KEY/],
    ['JWT', composeModel(), ({ api }) => { api.environment.JWT_REFRESH_SECRET = api.environment.JWT_ACCESS_SECRET }, false, /JWT_ACCESS_SECRET/],
    ['другая БД мигратора', composeModel(), ({ migrate: service }) => { service.environment.DATABASE_URL = localDb }, false, /DATABASE_URL/],
    ['локальная БД в контейнере', composeModel(localDb.replace('@db:', '@localhost:')), () => {}, false, /внешней PostgreSQL/],
    ['переопределение хоста БД', composeModel(localDb + '?host=other.example.test'), () => {}, true, /DATABASE_URL/],
    ['другая база localdb', composeModel(localDb), ({ db }) => { db.environment.POSTGRES_DB = 'other' }, true, /POSTGRES_DB/],
    ['пустой пароль localdb', composeModel(localDb), ({ db }) => { db.environment.POSTGRES_PASSWORD = '' }, true, /POSTGRES_PASSWORD/],
    ['разные пароли localdb', composeModel(localDb), ({ db }) => { db.environment.POSTGRES_PASSWORD = 'other' }, true, /POSTGRES_PASSWORD/],
  ]
  for (const [name, model, change, localdb, error] of scenarios) {
    change(model.services)
    const release = fixture({ model })
    assert.equal(await release.run([...target, '--apply', ...(localdb ? ['--localdb'] : [])]), 2, name)
    assert.equal(release.calls.length, 1, name)
    assert.match(release.errors.join('\n'), error, name)
    assert.doesNotMatch(release.errors.join('\n'), /user:private/)
  }
})

test('сверяет публичные адреса по HTTPS origin при просмотре плана', async () => {
  const model = composeModel()
  model.services.api.environment.PUBLIC_WEB_ORIGIN = origin.toUpperCase() + ':443/'
  const release = fixture({ model })
  assert.equal(await release.run(target), 0)
  model.services.web.build.args.VITE_PUBLIC_WEB_ORIGIN = 'http://beta.example.test'
  assert.equal(await release.run(target), 2)
  assert.match(release.errors.join('\n'), /VITE_PUBLIC_WEB_ORIGIN/)
  assert.deepEqual(release.calls, [resolveExternal, resolveExternal])
})

test('отклоняет имя хоста, которое веб-сборка не примет', async () => {
  const invalidOrigin = 'https://stage_beta.example.test'
  const model = composeModel()
  model.services.api.environment.CORS_ORIGINS = invalidOrigin
  model.services.api.environment.PUBLIC_WEB_ORIGIN = invalidOrigin
  model.services.web.build.args.VITE_PUBLIC_WEB_ORIGIN = invalidOrigin
  const release = fixture({ model })
  assert.equal(await release.run(['--base-url', invalidOrigin, '--policy-version', policy, '--apply']), 2)
  assert.deepEqual(release.calls, [resolveExternal])
  assert.match(release.errors.join('\n'), /PUBLIC_WEB_ORIGIN/)
})

test('совпадающая редакция API всё равно должна совпасть с текстами в текущей сборке', async () => {
  const model = composeModel()
  model.services.api.environment.POLICY_VERSION = '2099-01-01'
  const release = fixture({ model })
  assert.equal(await release.run(['--base-url', origin, '--policy-version', '2099-01-01', '--apply']), 2)
  assert.deepEqual(release.calls, [resolveExternal])
  assert.match(release.errors.join('\n'), /POLICY_VERSION/)
})

test('отказ обязательного шага блокирует последующие команды', async () => {
  for (const [failure, last, message] of [
    ['config', 'json', /конфигурацию/], ['build', 'migrate', /Сборка образов/],
    ['pull', 'db', /Подготовка образов/], ['api-config', origin, /конфигурации собранного API/],
    ['db', 'db', /проверка PostgreSQL/], ['run', 'migrate', /Миграции PostgreSQL/],
    [undefined, policy, /HTTP-проверка не пройдена/],
  ]) {
    const release = fixture({ model: composeModel(localDb), failure, ready: false })
    assert.equal(await release.run([...target, '--localdb', '--apply']), failure === 'config' ? 2 : 1)
    assert.equal(release.calls.at(-1).at(-1), last)
    assert.match(release.errors.join('\n'), message)
    assert.doesNotMatch(release.errors.join('\n'), /sensitive-compose-output/)
    assert.doesNotMatch(release.logs.join('\n'), /HTTP-проверка стенда пройдена/)
  }

  const failedStart = fixture({ failure: 'up' })
  assert.equal(await failedStart.run([...target, '--apply']), 1)
  assert.deepEqual(failedStart.calls.at(-1), startWeb)
  assert.match(failedStart.errors.join('\n'), /проверка web/)
})
