// Сценарий: новая пара — онбординг → вход по SMS → квиз → свадьба создана → главная. node flow-onboard.cjs <10 цифр>
const { ph, run } = require('./flow-lib.cjs')
const digits = process.argv[2] || ph('090')
// Имя отчёта: второй прогон онбординга (подготовка номера для разрушительных сценариев) не затирает основной.
const name = process.argv[3] || 'flow-onboard'
const phone = '+7' + digits
run(name, async (step, a) => {
  const weddingTitle = a.page.getByRole('heading', { name: 'Алина ♥ Тимур', exact: true, level: 1 })
  const venue = a.page.getByTestId('prebooked-slot').filter({ has: a.page.getByText('Площадка', { exact: true }) })
  const addVendor = venue.getByRole('button', { name: 'Добавить подрядчика', exact: true })
  await step('первый экран: прямой вход → /auth', async () => {
    await a.goto('/')
    a.expect(await a.page.getByRole('heading', { name: 'Спланируйте свадьбу вместе' }).isVisible(), 'первый экран открылся')
    await a.tap(a.page.getByRole('link', { name: 'Войти по телефону' }))
    await a.settle()
    a.expect(a.url() === '/auth', '/auth, получили ' + a.url())
  })
  await step('вход: номер, две галочки, «Получить код» активна', async () => {
    await a.page.locator('input[type=tel]').fill(digits)
    const boxes = a.page.getByRole('checkbox')
    a.expect((await boxes.count()) === 2, 'две галочки, есть ' + (await boxes.count()))
    await a.tap(boxes.nth(0))
    await a.tap(boxes.nth(1))
    a.expect(a.url() === '/auth', 'галочки оставляют на экране входа')
    const checked = await boxes.evaluateAll((els) => els.map((e) => e.getAttribute('aria-checked')))
    a.expect(checked.join() === 'true,true', 'обе отмечены, есть ' + checked.join())
    const get = a.page.getByRole('button', { name: /^Получить код/ })
    a.expect(!(await get.isDisabled()), '«Получить код» активна')
    await a.tap(get)
    await a.settle(600)
    a.expect(await a.has(/Код из SMS/), 'шаг кода')
    return { checked }
  })
  await step('код из SMS (dev-лог) → «Войти» → выбор пути', async () => {
    const code = await a.otp(phone)
    a.expect(code && code.length === 4, 'код найден в логе')
    await a.page.locator('#otp-code').fill(code)
    await a.btn(/^Войти/)
    await a.settle(800)
    a.expect(await a.has(/Мы планируем свадьбу/), 'шаг «кто вы» для нового номера')
  })
  await step('«Мы планируем свадьбу» → квиз', async () => {
    await a.btn(/Мы планируем свадьбу/)
    a.expect(a.url() === '/quiz', '/quiz, получили ' + a.url())
    a.expect(await a.has(/Когда ваша свадьба/), 'первый вопрос')
  })
  // Фича 018: формат «Выездная церемония» и «Площадка» в «уже забронировано» доходят до свадьбы кодами;
  // последний шаг — два имени, и своё уходит в профиль до создания свадьбы.
  await step('квиз: 9 шагов → «Создать мою свадьбу»', async () => {
    await a.btn(/Ещё не решили/); await a.btn(/^Далее/)
    await a.btn(/^Уфа$/); await a.btn(/^Уточнить детали$/)
    await a.btn(/^30–60$/); await a.btn(/^Далее/)
    await a.btn(/1–2 млн/); await a.btn(/^Далее/)
    await a.btn(/Выездная церемония/); await a.btn(/^Далее/)
    await a.tap(a.page.locator("button.card-s")); await a.btn(/^Далее/)
    await a.btn(/^Сами$/); await a.btn(/^Далее/)
    await a.btn(/^Площадка$/); await a.btn(/^Далее/)
    a.expect(await a.has(/Как вас зовут/), 'последний шаг — имена')
    const create = a.page.getByRole('button', { name: /Создать мою свадьбу/ })
    const own = a.page.getByPlaceholder('Ваше имя')
    const partner = a.page.getByPlaceholder('Имя партнёра')
    a.expect((await own.inputValue()) === '', 'у нового номера имени в профиле нет — поле пустое')
    a.expect(await create.isDisabled(), 'без имён кнопка закрыта')
    await partner.fill('Тимур')
    a.expect(await create.isDisabled(), 'без своего имени кнопка закрыта')
    await own.fill('Алина')
    a.expect(!(await create.isDisabled()), 'с двумя именами кнопка открыта')
    await a.tap(create)
    await a.page.waitForURL('**/home', { timeout: 15000 })
    await weddingTitle.waitFor({ state: 'visible', timeout: 15000 })
    return { url: a.url(), h1: await weddingTitle.innerText() }
  })
  await step('главная новой свадьбы: следующее дело, «Площадка — Уже забронировано», мозаика', async () => {
    const nextTask = a.page.getByRole('region', { name: 'Следующее дело', exact: true })
      .getByRole('link', { name: /Выбрать дату свадьбы.*Открыть дело/ })
    await nextTask.waitFor({ state: 'visible', timeout: 8000 })
    const taskUrl = new URL(await nextTask.getAttribute('href'), a.FE)
    a.expect(taskUrl.pathname === '/wedding/checklist' && taskUrl.searchParams.get('task') && taskUrl.searchParams.get('wedding'),
      '«Открыть дело» ведёт к конкретной задаче свадьбы в чек-листе')

    await venue.first().waitFor({ state: 'visible', timeout: 8000 })
    const venueCount = await venue.count()
    a.expect(venueCount === 1, 'на главной одна плитка «Площадка» с отметкой, есть ' + venueCount)
    await venue.getByText('Уже забронировано', { exact: true }).waitFor({ state: 'visible', timeout: 8000 })
    // Действия доступны после подтверждения роли пары.
    await addVendor.waitFor({ state: 'visible', timeout: 8000 })
    await venue.getByRole('button', { name: 'Нет, ещё ищем', exact: true }).waitFor({ state: 'visible', timeout: 8000 })
    const card = (await venue.innerText()).replace(/\s+/g, ' ')

    await a.goto('/wedding')
    for (const slotName of ['Фотограф', 'Площадка выездной церемонии', 'Церемониймейстер']) {
      await a.page.getByRole('button', { name: slotName, exact: true }).waitFor({ state: 'visible', timeout: 8000 })
    }
    return { task: taskUrl.pathname + taskUrl.search, card }
  })
  await step('«Добавить подрядчика» на плитке → форма своего подрядчика открыта, страница не шире экрана', async () => {
    await a.goto('/home')
    await a.tap(addVendor)
    await a.page.waitForURL('**/wedding/slot/*', { timeout: 8000 })
    await a.page.getByPlaceholder(/Имя \/ название/).waitFor({ state: 'visible', timeout: 8000 })
    // Строка «Цена / Телефон» раздувала страницу до 449 px на экране 390 px (ERR-0309).
    const [scroll, inner] = await a.page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
    a.expect(scroll <= inner, `страница шире экрана: ${scroll} > ${inner}`)
    return { url: a.url(), scroll, inner }
  })
  await step('повторный вход тем же номером ведёт сразу на главную', async () => {
    await a.page.evaluate(() => localStorage.clear())
    await a.goto('/auth')
    await a.page.locator('input[type=tel]').fill(digits)
    const boxes = a.page.getByRole('checkbox')
    await a.tap(boxes.nth(0).locator("span"))
    await a.tap(boxes.nth(1).locator("span"))
    await a.page.waitForTimeout(61000)
    await a.btn(/^Получить код$/)
    await a.settle(600)
    const code = await a.otp(phone)
    await a.page.locator('#otp-code').fill(code)
    await a.btn(/^Войти/)
    await a.page.waitForURL('**/home', { timeout: 15000 })
    await weddingTitle.waitFor({ state: 'visible', timeout: 15000 })
    return { url: a.url(), h1: await weddingTitle.innerText() }
  })
}, { saveState: name === 'flow-onboard' ? 'state-newcouple.json' : undefined })
