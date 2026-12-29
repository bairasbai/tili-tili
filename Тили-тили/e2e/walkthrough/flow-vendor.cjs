// Сценарий: новый подрядчик — вход → мастер анкеты → черновик → публикация → анкета видна паре.
// node flow-vendor.cjs <10 цифр> <категория title regex> <имя анкеты>
const fs = require('fs')
const { ph, run, D, FE } = require('./flow-lib.cjs')
const digits = process.argv[2] || ph('093')
const catRe = new RegExp(process.argv[3] || 'DJ')
const name = process.argv[4] || `DJ Обход ${digits.slice(-3)}`
const phone = '+7' + digits
const city = 'Стерлитамак'
const packageName = 'Вечер до 6 часов'
const priceFrom = 25000
const packagePrice = 45000
const timeout = 8000
const visible = (locator) => locator.waitFor({ state: 'visible', timeout })
const wizardStep = (page, number, title) => page.getByRole('group', { name: `Шаг ${number} из 5 · ${title}`, exact: true })
const next = (page) => page.getByRole('button', { name: 'Далее', exact: true }).click({ timeout })
const readProfile = async (a) => {
  const accessToken = await a.page.evaluate(() => JSON.parse(localStorage.getItem('tt_auth') || 'null')?.accessToken)
  a.expect(accessToken, 'токен сессии подрядчика')
  const response = await a.page.request.get('http://127.0.0.1:3001/vendor/profile', { headers: { authorization: 'Bearer ' + accessToken } })
  a.expect(response.ok(), 'анкета кабинета доступна, HTTP ' + response.status())
  return response.json()
}
const login = async (a) => {
  await a.goto('/auth')
  await a.page.locator('input[type=tel]').fill(digits)
  const boxes = a.page.getByRole('checkbox')
  await a.tap(boxes.nth(0).locator('span'))
  await a.tap(boxes.nth(1).locator('span'))
  await a.btn(/^Получить код$/)
  await a.settle(600)
  const code = await a.otp(phone)
  a.expect(code && code.length === 4, 'код в dev-логе')
  await a.page.locator('#otp-code').fill(code)
  await a.btn(/^Войти/)
  await a.settle(800)
}
run('flow-vendor', async (step, a) => {
  const { page } = a
  let categoryTitle = null
  let vendorId = null
  await step('вход новым номером → «Я подрядчик» → мастер анкеты', async () => {
    await login(a)
    await page.getByRole('button', { name: /Я подрядчик/ }).click({ timeout })
    await page.waitForURL(`${FE}/vendor-app/profile`, { timeout })
    await visible(wizardStep(page, 1, 'Категория'))
  })
  await step('шаг 1: без категории переход закрыт; с категорией открывается «О себе»', async () => {
    await next(page)
    await visible(page.getByRole('alert').filter({ hasText: 'Выберите категорию' }))
    await visible(wizardStep(page, 1, 'Категория'))
    const category = page.getByRole('button', { name: catRe, pressed: false }).first()
    await category.click({ timeout })
    categoryTitle = (await page.getByRole('button', { name: catRe, pressed: true }).innerText({ timeout })).trim()
    await next(page)
    await visible(wizardStep(page, 2, 'О себе'))
  })
  await step('шаг 2: без имени и города переход закрыт; заполняем данные и выбираем город', async () => {
    await next(page)
    await visible(page.getByRole('alert').filter({ hasText: 'Имя, категория и город обязательны' }))
    await visible(wizardStep(page, 2, 'О себе'))
    await page.getByPlaceholder('Как вас искать парам').fill(name, { timeout })
    await page.getByPlaceholder(/Стиль, опыт/).fill('Обход ролей: анкета через мастер. Играем на свадьбах 10 лет.', { timeout })
    await page.getByLabel('Рабочий телефон').fill('+79170000001', { timeout })
    const cityButton = page.getByRole('button', { name: /Город работы/ })
    await cityButton.click({ timeout })
    const cityPicker = page.getByRole('dialog', { name: 'Выбор города' })
    await cityPicker.getByRole('textbox', { name: 'Выбор города' }).fill('Стерл', { timeout })
    await cityPicker.getByRole('button', { name: new RegExp(`^${city}(?:\\s|$)`) }).click({ timeout })
    await visible(cityButton.getByText(city, { exact: true }))
    await next(page)
    await visible(wizardStep(page, 3, 'Услуги и цены'))
  })
  await step('шаг 3: цена «от», пакет через форму; шаг 4 портфолио — пропуск', async () => {
    await page.getByPlaceholder(/С какой суммы/).fill(String(priceFrom), { timeout })
    await page.getByRole('button', { name: 'Добавить пакет', exact: true }).click({ timeout })
    await page.getByPlaceholder('Название пакета').fill(packageName, { timeout })
    await page.getByPlaceholder('Цена, ₽').fill(String(packagePrice), { timeout })
    await page.getByRole('button', { name: 'Добавить', exact: true }).click({ timeout })
    await visible(page.getByText(packageName, { exact: true }))
    await next(page)
    await visible(wizardStep(page, 4, 'Портфолио'))
    await visible(page.getByText('Сохранено в анкете', { exact: true }))
    await next(page)
    await visible(wizardStep(page, 5, 'Публикация'))
  })
  await step('шаг 5: без прав на медиа анкета остаётся черновиком; с подтверждением публикуется', async () => {
    const publish = page.getByRole('button', { name: /^Опубликовать анкету/ })
    await publish.click({ timeout })
    await visible(page.getByRole('alert').filter({ hasText: 'Подтвердите права на фото и видео' }))
    await visible(wizardStep(page, 5, 'Публикация'))
    const draft = await readProfile(a)
    a.expect(draft.id && draft.name === name && draft.city === city, 'имя и город сохранены в черновике')
    a.expect(draft.priceFrom?.amount === priceFrom * 100, 'цена «от» сохранена в черновике')
    a.expect(draft.packages?.some(p => p.name === packageName && p.price?.amount === packagePrice * 100), 'пакет и его цена сохранены в черновике')
    a.expect(draft.published === false && draft.mediaRights === false, 'черновик не опубликован, права ещё не подтверждены')
    const rights = { name: /Подтверждаю права на фото и видео/ }
    await page.getByRole('checkbox', { ...rights, checked: false }).click({ timeout })
    await visible(page.getByRole('checkbox', { ...rights, checked: true }))
    await publish.click({ timeout })
    await visible(page.getByRole('heading', { name: 'Анкета опубликована!', exact: true }))
    const profile = await readProfile(a)
    a.expect(profile.id === draft.id, 'опубликован тот же черновик')
    a.expect(profile.published === true && profile.mediaRights === true, 'публикация и права сохранены')
    vendorId = profile.id
    return { vendorId, completeness: profile.completeness }
  })
  await step('кабинет после публикации: имя и заполненность анкеты', async () => {
    await page.getByRole('button', { name: 'В кабинет', exact: true }).click({ timeout })
    await page.waitForURL(`${FE}/vendor-app`, { timeout })
    await visible(page.getByRole('heading', { name, exact: true }))
    await visible(page.getByText('Заполненность анкеты', { exact: true }))
  })
  await step('анкета глазами пары: имя, категория, город, пакет и действие бронирования', async () => {
    const pub = await a.pub()
    // отдельный контекст пары из state-файла — свой браузер, чтобы не трогать сессию подрядчика
    const { chromium } = require(process.env.PW_CORE || 'playwright-core')
    const b2 = await chromium.launch({ headless: true })
    try {
      const c2 = await b2.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU', storageState: `${D}/state-couple.json` })
      const p2 = await c2.newPage()
      await p2.goto(`${FE}/vendor/${vendorId}`, { waitUntil: 'domcontentloaded' })
      const heading = p2.getByRole('heading', { name, exact: true })
      await visible(heading)
      await visible(p2.getByRole('heading', { name: categoryTitle, exact: true }))
      const cityLine = heading.locator('..').locator('p')
      await visible(cityLine)
      a.expect((await cityLine.innerText()).split('·')[0].trim() === city, 'город в опубликованной анкете')
      const selectedPackage = p2.getByRole('button', { pressed: true }).filter({
        has: p2.getByText(packageName, { exact: true }),
      })
      await visible(selectedPackage)
      await visible(p2.getByRole('button', { name: /^(Забронировать|Подготовить заказ)(\s|$)/ }))
      await c2.storageState({ path: `${D}/state-couple.json` })
    } finally {
      await b2.close()
    }
    fs.writeFileSync(`${D}/out/flow-vendor.ids.json`, JSON.stringify({ vendorId, phone, name, weddingId: pub.weddingId }))
  })
}, { saveState: 'state-dj.json' })
