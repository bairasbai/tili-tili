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
const policyTag = (policyVersion) => `<meta name="tili-legal-text-version" content="${policyVersion}">`
const appShell = [200, 'text/html', `<html><head>${shellScript}${policyTag(version)}</head><body><div id="root"></div></body></html>`]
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

test('nginx не включает URL и Referer в журнал запросов к приложению', () => {
  const config = readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8')
  const logs = [...config.matchAll(/^\s*access_log\s+([^;]+);$/gm)].map(match => match[1])
  assert.ok(logs.includes('/var/log/nginx/access.log request_metrics'))
  assert.ok(logs.every(log => log === 'off' || log === '/var/log/nginx/access.log request_metrics'))
  assert.match(config, /^log_format request_metrics '\$status \$upstream_status \$request_time \$body_bytes_sent';$/m)
  assert.match(config, /^server \{[^}]*?^    error_log \/dev\/null crit;$/m)
  const api = /^    location \^~ \/api\/ \{([\s\S]*?)^    }/m.exec(config)?.[1]
  assert.match(api ?? '', /^        proxy_set_header Referer "";$/m)
  const referrers = [...config.matchAll(/^\s*add_header Referrer-Policy ([^;]+);$/gm)].map(match => match[1])
  assert.ok(referrers.length > 0)
  assert.ok(referrers.every(policy => policy === 'no-referrer always'))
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

test('отклоняет старую и отсутствующую редакцию выданной страницы при готовом API', async (t) => {
  const stale = appShell[2].replace(version, '2026-08-31')
  const missing = appShell[2].replace(policyTag(version), '')
  await assert.rejects(runAgainst(t, {
    '/legal/privacy': [200, 'text/html', stale],
    '/legal/offer': [200, 'text/html', missing],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stdout, /\[OK\] \/api\/legal\/policy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/offer/)
    assert.doesNotMatch(error.stderr, /2026-08-31/)
    return true
  })
})

test('отклоняет повтор и метатег внутри разметки скрипта или комментария', async (t) => {
  const repeated = appShell[2].replace('</head>', policyTag('2026-08-31') + '</head>')
  const hidden = appShell[2].replace(policyTag(version),
    '<!-- ' + policyTag(version) + ' --><script type="text/plain">' + policyTag(version) + '</script>')
  await assert.rejects(runAgainst(t, {
    '/legal/privacy': [200, 'text/html', repeated],
    '/legal/offer': [200, 'text/html', hidden],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/offer/)
    return true
  })
})

test('отличает метаданные страницы от текста и учитывает теги без кавычек', async (t) => {
  const textOnly = appShell[2].replace(policyTag(version), '<title>' + policyTag(version) + '</title>')
  const unquotedDuplicate = appShell[2].replace('</head>',
    '<meta name=tili-legal-text-version content=2026-08-31></head>')
  await assert.rejects(runAgainst(t, {
    '/legal/privacy': [200, 'text/html', textOnly],
    '/legal/offer': [200, 'text/html', unquotedDuplicate],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/offer/)
    return true
  })
})

test('не принимает название и редакцию из значения постороннего атрибута', async (t) => {
  const fake = appShell[2].replace(policyTag(version),
    '<meta data-note=\' name="tili-legal-text-version" content="' + version + '"\'>')
  await assert.rejects(runAgainst(t, {
    '/legal/privacy': [200, 'text/html', fake],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stdout, /\[OK\] \/legal\/offer/)
    return true
  })
})

test('не принимает метку из вложенного шаблона и из текста в теге html', async (t) => {
  const virtual = appShell[2].replace(policyTag(version),
    '<template><template></template>' + policyTag(version) + '</template>')
  const forgedHead = appShell[2].replace(policyTag(version), '').replace('<html>',
    '<html data-note=\'<head>' + policyTag(version) + '</head>\'>')
  await assert.rejects(runAgainst(t, {
    '/legal/privacy': [200, 'text/html', virtual],
    '/legal/offer': [200, 'text/html', forgedHead],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/offer/)
    return true
  })
})

test('отклоняет оболочку, когда точка монтирования или скрипт существуют только в шаблоне', async (t) => {
  const inactive = (part) => appShell[2].replace(part, '<template>' + part + '</template>')
  await assert.rejects(runAgainst(t, {
    '/legal/privacy': [200, 'text/html', inactive('<div id="root"></div>')],
    '/legal/offer': [200, 'text/html', inactive(shellScript)],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/offer/)
    return true
  })
})

test('не принимает маркер в блоке данных или внешнем скрипте', async (t) => {
  const replaceEntry = (tag) => appShell[2].replace('<script>', tag)
  await assert.rejects(runAgainst(t, {
    '/legal/privacy': [200, 'text/html', replaceEntry('<script type="application/json">')],
    '/legal/offer': [200, 'text/html', replaceEntry('<script src="/other.js">')],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/offer/)
    return true
  })
})

test('отклоняет несовпадающий ID контейнера и маркер внутри текстового поля', async (t) => {
  const wrongRoot = appShell[2].replace('id="root"', 'id="ROOT"')
  const textarea = appShell[2].replace(shellScript, '').replace('</body>', `<textarea>${shellScript}</textarea></body>`)
  await assert.rejects(runAgainst(t, {
    '/legal/privacy': [200, 'text/html', wrongRoot],
    '/legal/offer': [200, 'text/html', textarea],
  }), (error) => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /\[FAIL\] \/legal\/privacy/)
    assert.match(error.stderr, /\[FAIL\] \/legal\/offer/)
    return true
  })
})
