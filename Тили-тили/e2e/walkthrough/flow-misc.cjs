// Сценарии: язык этого устройства, модерация новой анкеты DJ, выход пары с устройства.
const fs = require('fs')
const { chromium } = require(process.env.PW_CORE || 'playwright-core')
const { shimNoise, run, D, FE } = require('./flow-lib.cjs')
const ids = JSON.parse(fs.readFileSync(`${D}/out/flow-vendor.ids.json`, 'utf8'))
const expect = (c, what) => { if (!c) throw new Error('ожидалось: ' + what) }

async function asRole(role, fn) {
  const b = await chromium.launch({ headless: true })
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU', storageState: `${D}/state-${role}.json` })
  const p = await c.newPage()
  const bad = []
  p.on('response', async (r) => { if (r.status() >= 400 && !shimNoise(r)) { let t = ''; try { t = (await r.text()).slice(0, 120) } catch { /* нет тела */ } bad.push(`${r.request().method()} ${r.url().replace(/^http:\/\/127\.0\.0\.1:300[01](\/api)?/, '')} ${r.status()} ${t}`) } })
  await p.addInitScript(() => { window.confirm = () => true })
  const h = {
    page: p, bad,
    goto: async (path) => { await p.goto(FE + path, { waitUntil: 'domcontentloaded', timeout: 20000 }); await h.settle(500) },
    settle: async (ms = 300) => { await p.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {}); await p.waitForTimeout(ms) },
    text: () => p.evaluate(() => document.body.innerText || ''),
    tap: async (loc) => { const l = loc.first(); await l.waitFor({ state: 'visible', timeout: 8000 }); await l.scrollIntoViewIfNeeded().catch(() => {}); await p.waitForTimeout(300); const bx = await l.boundingBox(); if (!bx) throw new Error('нет геометрии'); await p.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2); await h.settle() },
    btn: (re) => h.tap(p.getByRole('button', { name: re })),
    token: () => p.evaluate(() => JSON.parse(localStorage.getItem('tt_auth') || 'null')),
    url: () => p.url().replace(FE, ''),
  }
  try { return await fn(h) } finally { await c.storageState({ path: `${D}/state-${role}.json` }).catch(() => {}); await b.close() }
}

run('flow-misc', async (step) => {
  await step('язык устройства: English → Settings → Русский → Настройки без изменения профиля на сервере', async () => {
    await asRole('couple', async (h) => {
      await h.goto('/settings')
      const serverProfile = async () => {
        const r = await h.page.request.get(`${FE}/api/users/me`, {
          headers: { authorization: 'Bearer ' + (await h.token()).accessToken },
        })
        expect(r.ok(), `профиль доступен, HTTP ${r.status()}`)
        return r.json()
      }
      const { id, lang } = await serverProfile()
      expect(typeof id === 'string' && id.length > 0 && ['ru', 'en'].includes(lang), 'сервер вернул пользователя и его язык')
      await h.btn(/^English$/)
      await h.page.waitForURL(/127\.0\.0\.1:3000\/(settings)?$/, { timeout: 10000 }).catch(() => {})
      await h.goto('/settings')
      await h.page.getByRole('heading', { name: 'Settings', exact: true }).waitFor({ state: 'visible' })
      await h.page.getByRole('button', { name: 'English', exact: true, pressed: true }).waitFor({ state: 'visible' })
      const english = await serverProfile()
      expect(english.id === id && english.lang === lang, 'английский интерфейс не изменил профиль на сервере')
      await h.btn(/^Русский$/)
      await h.goto('/settings')
      await h.page.getByRole('heading', { name: 'Настройки', exact: true }).waitFor({ state: 'visible' })
      await h.page.getByRole('button', { name: 'Русский', exact: true, pressed: true }).waitFor({ state: 'visible' })
      const russian = await serverProfile()
      expect(russian.id === id && russian.lang === lang, 'возврат языка не изменил профиль на сервере')
      return { serverLanguageUnchanged: true }
    })
  })
  await step('панель: модерация новой анкеты DJ → «Одобрить» → анкеты нет в очереди', async () => {
    await asRole('staff', async (h) => {
      await h.goto('/admin/moderation')
      const headers = { authorization: 'Bearer ' + (await h.token()).accessToken }
      const queueUrl = `${FE}/api/admin/moderation/vendors?limit=100`
      const before = await h.page.request.get(queueUrl, { headers })
      expect(before.ok(), `очередь модерации доступна, HTTP ${before.status()}`)
      expect((await before.json()).items.some(v => v.id === ids.vendorId && v.name === ids.name), 'новая анкета DJ есть в очереди')
      await h.goto(`/admin/moderation/${ids.vendorId}`)
      await h.page.getByRole('heading', { name: ids.name, exact: true }).waitFor({ state: 'visible' })
      const [approved] = await Promise.all([
        h.page.waitForResponse(response => response.request().method() === 'POST' &&
          new URL(response.url()).pathname === `/api/admin/moderation/vendors/${ids.vendorId}`),
        h.page.getByRole('button', { name: 'Одобрить', exact: true }).click(),
      ])
      expect(approved.ok() && approved.request().postDataJSON().action === 'approve', 'сервер подтвердил одобрение этой анкеты')
      await h.page.waitForURL(`${FE}/admin/moderation`)
      const after = await h.page.request.get(queueUrl, { headers })
      expect(after.ok(), `очередь перечитана, HTTP ${after.status()}`)
      const { items } = await after.json()
      expect(!items.some((v) => v.id === ids.vendorId), 'DJ больше не в очереди модерации')
      expect(!h.bad.length, 'без ≥400: ' + h.bad.join('; '))
    })
  })
  await step('новая пара: выход только с этого устройства → вход → старый токен отвергнут', async () => {
    await asRole('newcouple', async (h) => {
      await h.goto('/settings')
      const tok = await h.token()
      await h.btn(/Выйти только с этого устройства/)
      await h.settle(1200)
      expect(/^\/(auth|)$/.test(h.url()) || /Войдите|Получить код/.test(await h.text()), 'после выхода — вход: ' + h.url())
      const left = await h.page.evaluate(() => localStorage.getItem('tt_auth'))
      expect(!left, 'токены стёрты из localStorage')
      const r = await h.page.request.get('http://127.0.0.1:3001/users/me', { headers: { authorization: 'Bearer ' + tok.accessToken } })
      expect(r.status() === 401, 'старый access-токен отвергнут: ' + r.status())
    })
  })
}, { continueOnFail: true })
