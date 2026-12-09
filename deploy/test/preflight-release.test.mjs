import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('../preflight-release.mjs', import.meta.url))
const version = '2026-09-02'
const shellScript = '<script>/* SHELL_ENTRY_ASSETS: parser-inserted v1 */</script>'
const appShell = [200, 'text/html', `<html><head>${shellScript}</head><body><div id="root"></div></body></html>`]
const json = (body, status = 200) => [status, 'application/json', JSON.stringify(body)]
const healthy = {
  '/api/health': json({ status: 'ok' }),
  '/api/health/ready': json({ redis: 'up', db: 'up', status: 'ready' }),
  '/api/legal/policy': json({ policyVersion: version }),
  '/manifest.webmanifest': [200, 'application/octet-stream', JSON.stringify({
    name: 'Тили-тили', start_url: './', icons: [{ src: './icon.svg' }],
  })],
  '/legal/privacy': appShell,
  '/legal/offer': appShell,
}

test('публичный мини-сайт получает защитные заголовки только от прокси', () => {
  const config = readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8')
  const location = /^\s*location\s+\^~\s+\/w\/\s*\{([\s\S]*?)^\s*}/m.exec(config)?.[1]
  assert.ok(location, 'В конфигурации отсутствует публичный маршрут /w/')
  for (const [header, value] of [['X-Content-Type-Options', 'nosniff'], ['X-Frame-Options', 'DENY']]) {
    assert.match(location, new RegExp(`^\\s*add_header ${header} ${value} always;`, 'm'))
    assert.match(location, new RegExp(`^\\s*proxy_hide_header ${header};`, 'm'))
  }
})

async function runAgainst(t, overrides = {}) {
  const responses = { ...healthy, ...overrides }
  const server = createServer((request, response) => {
    const [status, type, body, headers] = responses[request.url] ?? [404, 'text/plain', '']
    response.writeHead(status, { 'content-type': type, ...headers }).end(body)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.diagnostic(`HTTP fixture PID=${process.pid} port=${server.address().port} cwd=${process.cwd()} time=${new Date().toISOString()}`)
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
    server.closeAllConnections()
  }))
  return exec(process.execPath, [
    cli, '--base-url', `http://127.0.0.1:${server.address().port}/`, '--policy-version', version,
  ], { windowsHide: true })
}

test('принимает готовый API, совпадающую редакцию и статику PWA', async (t) => {
  const { stdout, stderr } = await runAgainst(t)
  assert.equal(stderr, '')
  assert.deepEqual(stdout.trim().split(/\r?\n/), Object.keys(healthy).map(path => `[OK] ${path}`))
})

test('отклоняет 503, несовпадающую редакцию, HTML вместо манифеста и редирект', async (t) => {
  await assert.rejects(runAgainst(t, {
    '/api/health/ready': json({ status: 'not_ready', db: 'down', redis: 'up' }, 503),
    '/api/legal/policy': json({ policyVersion: 'другая-редакция' }),
    '/manifest.webmanifest': appShell,
    '/legal/privacy': [302, 'text/html', '', { location: '/legal/offer' }],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/api\/health\/ready[^\n]*503/)
    assert.match(error.stderr, /\[FAIL\] \/api\/legal\/policy/)
    assert.match(error.stderr, /\[FAIL\] \/manifest\.webmanifest/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy[^\n]*302/)
    assert.doesNotMatch(error.stderr, /другая-редакция/)
    assert.match(error.stdout, /\[OK\] \/legal\/offer/)
    return true
  })
})

test('отклоняет ошибочные параметры без вывода реквизитов доступа', async () => {
  await assert.rejects(exec(process.execPath, [
    cli, '--base-url', 'https://user:private@example.test/path', '--policy-version', version,
  ], { windowsHide: true }), (error) => {
    assert.equal(error.code, 2)
    assert.doesNotMatch(error.stderr, /private|example\.test/)
    return true
  })
})

test('HTTP 200 сам по себе не подтверждает готовность или выдачу приложения', async (t) => {
  await assert.rejects(runAgainst(t, {
    '/api/health/ready': json({ status: 'ready', db: 'down', redis: 'up' }),
    '/manifest.webmanifest': json({ name: 'Тили-тили', start_url: './', icons: 'строка' }),
    '/legal/privacy': [200, 'text/html', `${shellScript}<!-- <div id="root"></div> -->`],
    '/legal/offer': [200, 'text/html', '<div id="root"></div>'],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/api\/health\/ready/)
    assert.match(error.stderr, /\[FAIL\] \/manifest\.webmanifest/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/offer/)
    return true
  })
})
