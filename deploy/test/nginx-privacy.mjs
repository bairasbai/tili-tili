import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { chmodSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Run the actual release config with a synthetic SPA and an unavailable API.
// No production hosts, real invitation codes, credentials or external requests.
const repository = fileURLToPath(new URL('../../', import.meta.url))
const directory = mkdtempSync(resolve(tmpdir(), 'tili-nginx-privacy-'))
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000 })
let container
try {
  chmodSync(directory, 0o755)
  writeFileSync(resolve(directory, 'index.html'), '<!doctype html><title>Synthetic privacy check</title>')
  chmodSync(resolve(directory, 'index.html'), 0o644)
  container = docker('run', '--detach', '--rm', '--add-host', 'api:127.0.0.1',
    '--publish', '127.0.0.1::80',
    '--volume', `${resolve(repository, 'deploy/nginx.conf')}:/etc/nginx/conf.d/default.conf:ro`,
    '--volume', `${directory}:/usr/share/nginx/html:ro`, 'nginx:1.27-alpine').trim()
  docker('exec', container, 'nginx', '-t')
  const binding = JSON.parse(docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', container))['80/tcp'][0]
  assert.equal(binding.HostIp, '127.0.0.1')
  const origin = `http://127.0.0.1:${binding.HostPort}`
  for (let attempt = 0; ; attempt++) {
    try {
      const ready = await fetch(origin, { signal: AbortSignal.timeout(1000) })
      await ready.arrayBuffer()
      assert.equal(ready.status, 200)
      break
    } catch (error) {
      if (attempt >= 30) throw error
      await delay(100)
    }
  }
  const secret = 'SYNTHETIC-PRIVATE-BEARER-DO-NOT-LOG'
  const paths = [
    [`/i/${secret}?endpoint=${secret}`, 200],
    [`/assets/missing-${secret}.js`, 404],
    [`/api/join/${secret}?endpoint=${secret}`, 502],
    [`/api/calendar-feed/${secret}`, 502],
  ]
  for (const [path, status] of paths) {
    const response = await fetch(origin + path, { headers: { referer: `${origin}/i/${secret}` },
      signal: AbortSignal.timeout(10_000) })
    await response.arrayBuffer()
    assert.equal(response.status, status, path)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer', path)
  }
  // Reopen access files after requests; inspect both Docker output streams.
  docker('exec', container, 'nginx', '-s', 'reopen')
  const captured = spawnSync('docker', ['logs', container], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(captured.status, 0, captured.stderr)
  const logs = captured.stdout + captured.stderr
  assert(!logs.includes(secret), 'An opaque path, query or Referer reached nginx output')
  assert.match(logs, /"GET" 200 /, 'The ordinary access log must still record operational status')
  assert.match(logs, /"GET" 404 /, 'Missing assets must still be observable without their secret URL')
  console.log('nginx release config: 4 responses checked; URLs, queries and Referer absent from logs; no-referrer present')
} finally {
  if (container) docker('rm', '--force', container)
  rmSync(directory, { recursive: true, force: true })
}
