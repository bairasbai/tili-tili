import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

const usage = 'node deploy/preflight-release.mjs --base-url <URL> --policy-version <редакция>'
const timeoutMs = 10_000

async function checkEndpoint(base, path, read, accepts) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'manual',
  }).catch(() => { throw new Error('запрос не выполнен') })

  if (response.status !== 200) {
    await response.body?.cancel()
    throw new Error(`HTTP ${response.status}, ожидался HTTP 200`)
  }

  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  let valid
  try {
    valid = accepts(await read(response, type))
  } catch {
    throw new Error('ответ не удалось прочитать')
  }
  if (!valid) throw new Error('ответ не соответствует ожидаемому формату или значению')
}

function readJson(response, type) {
  if (type === 'application/json') return response.json()
  return response.body?.cancel().then(() => null)
}

function readHtml(response, type) {
  if (type === 'text/html') return response.text()
  return response.body?.cancel().then(() => '')
}

function isCurrentLegalShell(html, policyVersion) {
  const markup = html?.replace(/<!--[\s\S]*?-->/g, '') ?? ''
  // The Vite build inserts the module and preload tags from its compiled shell script.
  let hasEntry = false
  let hasRoot = false
  let inBody = false

  const versions = []
  let inHead = false
  let templateDepth = 0
  // Match complete tags so text inside a quoted attribute cannot open a head or a meta element.
  const tags = /<(script|style|title|noscript|textarea|xmp|iframe|noembed|noframes)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>|<(\/?)([a-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi
  for (const [full, rawTag, closing, tagName, attributes] of markup.matchAll(tags)) {
    // The build requires a classic inline script without attributes.
    if (!templateDepth && rawTag?.toLowerCase() === 'script' && /^<script\s*>/i.test(full) &&
        full.includes('/* SHELL_ENTRY_ASSETS: parser-inserted v1 */')) hasEntry = true
    if (!tagName) continue
    const tag = tagName.toLowerCase()
    if (tag === 'template') {
      templateDepth = closing ? Math.max(0, templateDepth - 1) : templateDepth + 1
      continue
    }
    if (templateDepth) continue
    if (tag === 'body') {
      if (closing) break
      inBody = true
      inHead = false
    }
    if (inBody && !closing && tag === 'div' && /^\s+id=(["'])root\1\s*$/.test(attributes)) hasRoot = true
    if (tag === 'head' && !inBody) inHead = !closing
    if (!inHead || closing || tag !== 'meta') continue
    const pairs = Array.from(
      attributes.matchAll(/\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g),
      ([, name, doubleQuoted, singleQuoted, unquoted]) => [name.toLowerCase(), doubleQuoted ?? singleQuoted ?? unquoted],
    )
    const names = pairs.filter(([name]) => name === 'name')
    if (!names.some(([, value]) => value?.toLowerCase() === 'tili-legal-text-version')) continue
    const content = pairs.filter(([name]) => name === 'content')
    if (names.length !== 1 || content.length !== 1) return false
    versions.push(content[0][1])
  }
  return hasEntry && hasRoot && versions.length === 1 && versions[0] === policyVersion
}

export function parsePreflightTarget(baseUrl, expectedPolicy) {
  const base = new URL(baseUrl ?? '')
  const policyVersion = expectedPolicy?.trim()
  if (!['http:', 'https:'].includes(base.protocol) ||
      base.href !== `${base.origin}/` || !policyVersion) {
    throw new Error('укажите адрес стенда без пути и реквизитов доступа, а также редакцию политики')
  }
  return { base, policyVersion }
}

export async function checkReleaseEndpoints({ base, policyVersion }) {
  const isManifest = (body) => typeof body?.name === 'string' && body.name.trim() !== '' &&
    typeof body.start_url === 'string' && body.start_url.trim() !== '' &&
    Array.isArray(body.icons) && body.icons.some(icon => typeof icon?.src === 'string' && icon.src.trim() !== '')
  const checks = [
    ['/api/health', readJson, (body) => body?.status === 'ok'],
    ['/api/health/ready', readJson, (body) => body?.status === 'ready' && body.db === 'up' && body.redis === 'up'],
    ['/api/legal/policy', readJson, (body) => body?.policyVersion === policyVersion],
    // A server without a MIME mapping for .webmanifest can still serve valid JSON here.
    ['/manifest.webmanifest', (response) => response.json(), isManifest],
    ['/legal/privacy', readHtml, (html) => isCurrentLegalShell(html, policyVersion)],
    ['/legal/offer', readHtml, (html) => isCurrentLegalShell(html, policyVersion)],
  ]

  let ok = true
  for (const [path, read, accepts] of checks) {
    try {
      await checkEndpoint(base, path, read, accepts)
      console.log(`[OK] ${path}`)
    } catch (error) {
      console.error(`[FAIL] ${path} — ${error.message}`)
      ok = false
    }
  }
  return ok
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { values } = parseArgs({
      options: {
        'base-url': { type: 'string' },
        'policy-version': { type: 'string' },
        help: { type: 'boolean' },
      },
    })
    if (values.help) {
      console.log(usage)
    } else if (!await checkReleaseEndpoints(parsePreflightTarget(values['base-url'], values['policy-version']))) {
      process.exitCode = 1
    }
  } catch {
    console.error(`Укажите адрес стенда и ожидаемую редакцию политики.\n${usage}`)
    process.exitCode = 2
  }
}
