// Сквозной сценарий: переписка с DJ → бронь → отметка оплаты → черновик договора → кабинет DJ → RSVP и подарок гостя.
// Требует flow-vendor.ids.json (DJ), state-couple.json, state-dj.json.
const fs = require('fs')
const { chromium } = require(process.env.PW_CORE || 'playwright-core')
const { shimNoise, run, D, FE } = require('./flow-lib.cjs')
const ids = JSON.parse(fs.readFileSync(`${D}/out/flow-vendor.ids.json`, 'utf8'))

// Второй браузер под другую роль (state-файл): свои вкладки, сохранение state после.
async function asRole(role, fn, viewport = { width: 390, height: 844 }) {
  const b = await chromium.launch({ headless: true })
  const c = await b.newContext({ viewport, locale: 'ru-RU', storageState: `${D}/state-${role}.json` })
  const p = await c.newPage()
  const bad = []
  p.on('response', async (r) => { if (r.status() >= 400 && !shimNoise(r)) { let t = ''; try { t = (await r.text()).slice(0, 120) } catch { /* нет тела */ } bad.push(`${r.request().method()} ${r.url().replace(/^http:\/\/127\.0\.0\.1:300[01](\/api)?/, '')} ${r.status()} ${t}`) } })
  await p.addInitScript(() => { window.confirm = () => true })
  const h = {
    page: p, bad,
    goto: async (path) => { await p.goto(FE + path, { waitUntil: 'domcontentloaded', timeout: 20000 }); await h.settle(500) },
    settle: async (ms = 300) => { await p.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {}); await p.waitForTimeout(ms) },
    text: () => p.evaluate(() => document.body.innerText || ''),
    tap: async (loc) => { const l = loc.first(); await l.waitFor({ state: 'visible', timeout: 8000 }); await l.scrollIntoViewIfNeeded().catch(() => {}); const bx = await l.boundingBox(); if (!bx) throw new Error('нет геометрии'); await p.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2); await h.settle() },
    btn: (re) => h.tap(p.getByRole('button', { name: re })),
    token: () => p.evaluate(() => JSON.parse(localStorage.getItem('tt_auth') || 'null')),
    url: () => p.url().replace(FE, ''),
  }
  try { return await fn(h) } finally { await c.storageState({ path: `${D}/state-${role}.json` }).catch(() => {}); await b.close() }
}
const expect = (c, what) => { if (!c) throw new Error('ожидалось: ' + what) }
const visible = locator => locator.waitFor({ state: 'visible', timeout: 12000 })
const reply = (page, method, pathname) => page.waitForResponse(response =>
  response.request().method() === method && new URL(response.url()).pathname === `/api${pathname}`,
{ timeout: 12000 })

async function verifyMessage(page, response, text) {
  expect(response.ok(), `сервер вернул историю чата, HTTP ${response.status()}`)
  const { items } = await response.json()
  expect(items?.some(message => message.text === text), 'ожидаемая реплика есть в истории чата')
  const message = page.getByText(text).first()
  try { await visible(message) } catch (error) {
    const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 420)
    throw new Error(`Реплика из истории не показана: ${body}`, { cause: error })
  }
}

run('flow-deal', async (step, a) => {
  const pub = await a.pub()
  let chatId, dealId, slotId, contract, guestCode
  const guestName = 'Лена Обход'
  const msg1 = 'Здравствуйте! Свободны 4 сентября 2027? (обход)'
  const msg2 = 'Да, дата свободна. Пришлю программу (обход)'
  const packageName = 'Вечер до 6 часов'
  const packagePrice = 4500000

  await step('пара: анкета DJ → «Написать» → чат → сообщение отправлено', async () => {
    await asRole('couple', async (h) => {
      await h.goto(`/vendor/${ids.vendorId}`)
      await h.btn(/^Написать$/)
      expect(/^\/us\/chats\//.test(h.url()), 'открылся чат, url ' + h.url())
      chatId = h.url().split('/').pop()
      await h.page.getByPlaceholder(/Сообщение/).fill(msg1)
      const [sent] = await Promise.all([
        reply(h.page, 'POST', `/chats/${chatId}/messages`),
        h.page.getByRole('button', { name: 'Отправить', exact: true }).click(),
      ])
      expect(sent.ok() && (await sent.json()).text === msg1, 'сервер сохранил сообщение пары')
      await visible(h.page.getByText(msg1).first())
      expect(!h.bad.filter((x) => !x.includes('GET /vendor/profile 404') && !/ 401 $/.test(x)).length, 'без ≥400: ' + h.bad.join('; '))
    })
  })
  await step('DJ: кабинет → заявка/чат с парой → ответ отправлен', async () => {
    await asRole('dj', async (h) => {
      await h.goto('/vendor-app/chats')
      const [history] = await Promise.all([
        reply(h.page, 'GET', `/chats/${chatId}/messages`),
        h.page.getByRole('button', { name: /Аня Обход/ }).click(),
      ])
      expect(h.url() === `/vendor-app/chats/${chatId}`, 'открыт тот же чат в кабинете подрядчика')
      await verifyMessage(h.page, history, msg1)
      await h.page.getByPlaceholder(/Сообщение/).fill(msg2)
      const [sent] = await Promise.all([
        reply(h.page, 'POST', `/chats/${chatId}/messages`),
        h.page.getByRole('button', { name: 'Отправить', exact: true }).click(),
      ])
      expect(sent.ok() && (await sent.json()).text === msg2, 'сервер сохранил ответ подрядчика')
      await visible(h.page.getByText(msg2).first())
      await h.goto('/vendor-app')
      const cab = await h.text()
      expect(/Заявк|Лид|Новая/i.test(cab), 'кабинет показывает заявку: ' + cab.slice(0, 300).replace(/\n/g, ' '))
      expect(!h.bad.filter((x) => !x.includes('GET /vendor/profile 404') && !/ 401 $/.test(x)).length, 'без ≥400: ' + h.bad.join('; '))
    })
  })
  await step('пара: ответ DJ в чате → «Забронировать» → подтверждение → мозаика', async () => {
    await asRole('couple', async (h) => {
      await h.goto('/us/chats')
      const [history] = await Promise.all([
        reply(h.page, 'GET', `/chats/${chatId}/messages`),
        h.page.getByRole('button').filter({ has: h.page.getByText(ids.name, { exact: true }) }).click(),
      ])
      expect(h.url() === `/us/chats/${chatId}`, 'пара открыла тот же чат')
      await verifyMessage(h.page, history, msg2)
      await h.goto(`/vendor/${ids.vendorId}`)
      await h.page.getByRole('button', { name: 'Забронировать', exact: true }).click()
      const dialog = h.page.getByRole('alertdialog', { name: 'Забронировать', exact: true })
      await visible(dialog.getByText(packageName, { exact: true }))
      await visible(dialog.getByText(/45\s*000\s*₽/))
      const [booked] = await Promise.all([
        h.page.waitForResponse(response => {
          const path = new URL(response.url()).pathname
          return response.request().method() === 'POST' && path.startsWith(`/api/weddings/${pub.weddingId}/slots/`) && path.endsWith('/book')
        }, { timeout: 12000 }),
        dialog.getByRole('button', { name: 'Подтвердить', exact: true }).click(),
      ])
      expect(booked.ok(), `сервер подтвердил бронь DJ, HTTP ${booked.status()}`)
      const slot = await booked.json()
      expect(slot.id && slot.deal?.id && slot.deal.vendor?.id === ids.vendorId && slot.deal.state === 'booked',
        'нужный подрядчик забронирован в этой сделке')
      expect(slot.deal.packageName === packageName && slot.deal.price?.amount === packagePrice && slot.deal.price.currency === 'RUB',
        'в бронь записаны выбранный пакет и цена')
      slotId = slot.id
      dealId = slot.deal.id
      await visible(h.page.getByRole('button', { name: /В моей свадьбе/ }))
      await h.goto('/wedding')
      await visible(h.page.getByRole('button', { name: /DJ.*забронирован/i }))
      // После возврата подтверждаем переход к той же сделке.
      await h.goto(`/vendor/${ids.vendorId}`)
      await Promise.all([
        h.page.waitForURL(`${FE}/deal/${dealId}`),
        h.page.getByRole('button', { name: /открыть сделку/i }).click(),
      ])
      expect(!h.bad.filter((x) => !x.includes('GET /vendor/profile 404') && !/ 401 $/.test(x)).length, 'без ≥400: ' + h.bad.join('; '))
    })
    return { dealId }
  })
  await step('пара: ручная отметка учебной оплаты → paid_deposit → доступен следующий шаг', async () => {
    await asRole('couple', async (h) => {
      await h.goto(`/deal/${dealId}`)
      const mark = h.page.getByRole('button', { name: /Отметить оплату/ })
      const [paid] = await Promise.all([
        reply(h.page, 'POST', `/weddings/${pub.weddingId}/slots/${slotId}/pay`),
        mark.click(),
      ])
      expect(paid.ok(), `сервер подтвердил отметку, HTTP ${paid.status()}`)
      const { deal } = await paid.json()
      expect(deal?.id === dealId && deal.state === 'paid_deposit' && deal.paid?.amount === packagePrice,
        'записана сумма оплаты нужной сделки')
      const paymentSummary = h.page.getByText('Оплачено', { exact: true }).locator('..')
      await visible(paymentSummary.getByText(/^45\s*000\s*₽\s*из\s*45\s*000\s*₽$/))
      await visible(h.page.getByRole('button', { name: 'Выполнено', exact: true }))
      expect(await mark.count() === 0, 'после записи прежнее действие скрыто')
      expect(!h.bad.filter((x) => !x.includes('GET /vendor/profile 404') && !/ 401 $/.test(x)).length, 'без ≥400: ' + h.bad.join('; '))
    })
  })
  await step('пара: договор по сделке → «Черновик сохранён» → точная редакция в документах', async () => {
    await asRole('couple', async (h) => {
      await h.goto(`/wedding/documents/new?deal=${dealId}`)
      await visible(h.page.getByRole('heading', { name: 'Новый договор', exact: true }))
      await visible(h.page.getByRole('region', { name: 'Выбранная сделка' }).getByText(ids.name, { exact: true }))
      await h.page.getByRole('button', { name: /Универсальный договор услуг/ }).click()
      await h.page.getByRole('button', { name: 'Далее', exact: true }).click()
      await visible(h.page.getByRole('heading', { name: 'Реквизиты договора', exact: true }))
      await h.page.getByPlaceholder(/ФИО заказчика/).fill('Обход Анна Ивановна')
      await h.page.getByPlaceholder(/ФИО или название исполнителя/).fill(ids.name)
      const [created] = await Promise.all([
        reply(h.page, 'POST', `/deals/${dealId}/contract`),
        h.page.getByRole('button', { name: 'Создать черновик договора', exact: true }).click(),
      ])
      expect(created.status() === 201, `сервер сохранил черновик, HTTP ${created.status()}`)
      contract = await created.json()
      expect(contract.id && contract.dealId === dealId && contract.status === 'draft' && contract.templateCode === 'universal'
        && contract.fields?.customerFullName === 'Обход Анна Ивановна' && contract.fields?.performerFullName === ids.name,
      'черновик сохранён для нужной сделки с введёнными реквизитами')
      await visible(h.page.getByRole('heading', { name: 'Черновик сохранён', exact: true }))
      await Promise.all([
        h.page.waitForURL(`${FE}/wedding/documents?document=${contract.id}`),
        h.page.getByRole('link', { name: 'Открыть редакцию', exact: true }).click(),
      ])
      await visible(h.page.getByRole('group', { name: new RegExp(`Универсальный договор услуг.*Редакция договора ${contract.version}`) }))
      expect(!h.bad.filter((x) => !x.includes('GET /vendor/profile 404') && !/ 401 $/.test(x)).length, 'без ≥400: ' + h.bad.join('; '))
    })
  })
  await step('DJ: та же сделка, состояние оплаты без частной суммы, версия договора, «Написать паре»', async () => {
    await asRole('dj', async (h) => {
      await h.goto('/vendor-app/deals')
      const t0 = await h.text()
      expect(/Аня Обход/.test(t0), 'сделка с парой в списке: ' + t0.slice(0, 200).replace(/\n/g, ' '))
      await h.tap(h.page.getByRole('button', { name: /Аня Обход/ }))
      expect(h.url() === `/vendor-app/deals/${dealId}`, 'исполнитель открыл ту же сделку')
      await visible(h.page.getByText('Аванс получен', { exact: true }))
      const edition = h.page.getByText('Договор', { exact: true }).locator('..').locator('p')
      await visible(edition)
      expect((await edition.innerText()).split('\n')[0] === `Редакция ${contract.version}`, 'в кабинете видна точная редакция договора')
      await visible(h.page.getByRole('button', { name: 'Написать паре', exact: true }))
      const response = await h.page.request.get(`${FE}/api/vendor/deals`, {
        headers: { authorization: 'Bearer ' + (await h.token()).accessToken },
      })
      expect(response.ok(), `кабинет перечитал сделки, HTTP ${response.status()}`)
      const { items } = await response.json()
      const view = items.find(item => item.id === dealId)
      expect(view?.state === 'paid_deposit' && view.paid?.amount === 0, 'частная оплата не вошла в сумму исполнителя')
      expect(view.contract?.id === contract.id && view.contract.version === contract.version && !('fields' in view.contract),
        'исполнитель видит точную редакцию без реквизитов пары')
      expect(!h.bad.filter((x) => !x.includes('GET /vendor/profile 404') && !/ 401 $/.test(x)).length, 'без ≥400: ' + h.bad.join('; '))
    })
  })
  await step('пара: ссылка гостю (API из сессии) → гость: конверт → RSVP «Приду» → «Ждём вас!»', async () => {
    await asRole('couple', async (h) => {
      await h.goto('/wedding/guests')
      const tok = await h.token()
      const guestsUrl = `http://127.0.0.1:3001/weddings/${pub.weddingId}/guests`
      const headers = { authorization: 'Bearer ' + tok.accessToken }
      const list = await h.page.request.get(guestsUrl, { headers })
      expect(list.ok(), `список гостей пары, HTTP ${list.status()}`)
      const recipient = (await list.json()).find(guest => guest.name === guestName)
      expect(recipient, `в списке гостей есть ${guestName}`)
      const r = await h.page.request.post(`${guestsUrl}/${recipient.id}/invite-link`, { headers })
      expect(r.status() === 200 || r.status() === 201, 'ссылка гостю: ' + r.status())
      guestCode = (await r.json()).url.split('/').pop()
    })
    const b = await chromium.launch({ headless: true })
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU' })
    const p = await c.newPage()
    const bad = []
    p.on('response', (r) => { if (r.status() >= 400 && !shimNoise(r)) bad.push(`${r.request().method()} ${r.url().slice(-60)} ${r.status()}`) })
    try {
      await p.goto(`${FE}/i/${guestCode}`, { waitUntil: 'domcontentloaded' })
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
      await p.waitForTimeout(800)
      expect(p.url().endsWith('/invite'), 'после обмена кода — /invite, url ' + p.url())
      const open = p.getByRole('button', { name: /Открыть приглашение/ }).first()
      const bx = await open.boundingBox()
      await p.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2)
      await p.waitForTimeout(1200)
      const tapBtn = async (re) => { const l = p.getByRole('button', { name: re }).first(); if (!(await l.count())) return false; await l.scrollIntoViewIfNeeded(); await p.waitForTimeout(600); const bb = await l.boundingBox(); await p.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}); await p.waitForTimeout(800); return true }
      if (!(await tapBtn(/Приду с радостью/))) { await tapBtn(/Всё-таки приду/) }
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
      await p.waitForTimeout(800)
      const txt = await p.evaluate(() => document.body.innerText)
      expect(/Ждём вас/.test(txt), '«Ждём вас!» после ответа: ' + txt.slice(0, 300).replace(/\n/g, ' '))
      // подарки: складчина на кофемашину
      await p.goto(`${FE}/gifts`, { waitUntil: 'domcontentloaded' })
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
      await p.waitForTimeout(500)
      const fund = p.getByRole('button', { name: /Скинуться/ }).first()
      const bf = await fund.boundingBox()
      expect(bf, 'кнопка «Скинуться» у групповой мечты')
      await p.mouse.click(bf.x + bf.width / 2, bf.y + bf.height / 2)
      await p.waitForTimeout(400)
      await p.getByPlaceholder(/Сумма/).fill('5000')
      const send = p.getByRole('button', { name: /Записать обещание/ }).first()
      const bs = await send.boundingBox()
      await p.mouse.click(bs.x + bs.width / 2, bs.y + bs.height / 2)
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
      await p.waitForTimeout(800)
      const g = await p.evaluate(() => document.body.innerText)
      expect(/Обещано\s[1-9]/.test(g), 'взнос учтён в «Обещано»: ' + g.slice(0, 300).replace(/\n/g, ' '))
      expect(!bad.length, 'гость без ≥400: ' + bad.join('; '))
    } finally { await b.close() }
  })
  await step('пара: гость в «Придут», складчина видна в желаниях', async () => {
    await asRole('couple', async (h) => {
      await h.goto('/wedding/guests')
      const t0 = await h.text()
      expect(/Придут/.test(t0), 'вкладка «Придут»')
      await h.btn(/^Придут/)
      await h.page.getByText(guestName, { exact: true }).waitFor({ state: 'visible' })
      await h.goto('/wedding/wishlist')
      const t1 = await h.text()
      // У пары подпись складчины — «Обещано гостями N» (CoupleGiftRow), у гостя — «Обещано N из M» (GiftPick).
      const promised = /Обещано гостями\s[1-9]/.exec(t1)
      expect(promised, 'складчина видна паре: ' + (t1.match(/[^\n]*Обещано[^\n]*/g) || [t1.slice(0, 600)]).join(' | ').replace(/\n/g, ' '))
      expect(!h.bad.filter((x) => !x.includes('GET /vendor/profile 404') && !/ 401 $/.test(x)).length, 'без ≥400: ' + h.bad.join('; '))
    })
  })
})
