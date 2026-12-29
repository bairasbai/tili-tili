// Пара выдаёт одноразовое приглашение. Помощник принимает его после входа по SMS.
const { ph, run, D, FE } = require('./flow-lib.cjs')
const digits = process.argv[2] || ph('094')
const phone = '+7' + digits
const expect = (c, what) => { if (!c) throw new Error('ожидалось: ' + what) }
const open = (page, path) => page.goto(FE + path, { waitUntil: 'domcontentloaded' })
const reply = (page, method, path) => page.waitForResponse(response =>
  response.request().method() === method && new URL(response.url()).pathname === '/api' + path)
const acceptButton = page => page.getByRole('button', { name: 'Принять приглашение', exact: true })
const budgetDenied = page => page.getByText('Бюджет ведёт пара — у вашей роли к нему доступа нет.', { exact: true }).first()
const weddingTitle = 'Аня Обход ♥ Тимур'
const inactiveInvite = 'Ссылка недействительна: истекла, отозвана или уже использована'

run('flow-join', async (step, a) => {
  let code, joinPath, expiresAt, otp, helperId
  const { weddingId: expectedWeddingId } = await a.pub()
  const browser = a.ctx.browser()
  const viewport = { width: 390, height: 844 }
  // flow-lib записывает адреса, ошибки и снимок текста своей страницы.
  // Приглашение и ввод SMS остаются на отдельной странице того же контекста.
  const joinPage = await a.ctx.newPage()
  const privateStep = (label, action) => step(label, async () => {
    try { await action() } catch (error) {
      let message = String(error.message)
      for (const value of [code, otp, phone, digits]) {
        if (value) {
          message = message.replaceAll(value, '[скрыто]').replaceAll(encodeURIComponent(value), '[скрыто]')
        }
      }
      throw new Error(message)
    }
  })

  await privateStep('пара: /us/team → «Помощник» → ссылка в диалоге', async () => {
    const context = await browser.newContext({ viewport, locale: 'ru-RU', storageState: `${D}/state-couple.json` })
    try {
      const page = await context.newPage()
      await open(page, '/us/team')
      const helper = page.getByRole('button').filter({ has: page.getByText('Помощник', { exact: true }) })
      const [issued] = await Promise.all([
        reply(page, 'POST', `/weddings/${expectedWeddingId}/invites`),
        helper.click(),
      ])
      expect(issued.status() === 201, `сервер выдал приглашение, HTTP ${issued.status()}`)
      const created = await issued.json()
      expect(created.role === 'helper' && created.used === false && typeof created.code === 'string' && created.code.length > 0,
        'выдан новый код помощника')
      code = created.code
      expiresAt = created.expiresAt
      expect(Number.isFinite(Date.parse(expiresAt)), 'сервер указал срок действия приглашения')
      const dialog = page.getByRole('dialog', { name: 'Пригласить в команду' })
      const field = dialog.getByRole('textbox', { name: 'Ссылка приглашения', exact: true })
      await field.waitFor({ state: 'visible' })
      const link = await field.inputValue()
      expect(await field.evaluate(input => input.readOnly), 'поле ссылки доступно только для чтения')
      expect(link === created.url, 'поле содержит ссылку, которую выдал сервер')
      const url = new URL(link)
      expect(url.protocol === 'https:' && url.pathname === '/join/' + encodeURIComponent(code) && !url.search && !url.hash,
        'ссылка ведёт к выданному приглашению')
      joinPath = url.pathname
      await dialog.getByRole('button', { name: 'Скопировать ссылку', exact: true }).waitFor({ state: 'visible' })
      await context.storageState({ path: `${D}/state-couple.json` })
    } finally { await context.close() }
  })

  const inviteApi = '/invites/' + encodeURIComponent(code)
  await privateStep('новый человек: публичный предпросмотр → требование входа → SMS → то же приглашение', async () => {
    const [previewResponse] = await Promise.all([
      reply(joinPage, 'GET', inviteApi),
      open(joinPage, joinPath),
    ])
    expect(previewResponse.status() === 200 && !previewResponse.request().headers().authorization,
      `публичный предпросмотр без входа, HTTP ${previewResponse.status()}`)
    const preview = await previewResponse.json()
    expect(Object.keys(preview).sort().join(',') === 'code,expiresAt,inviterName,role,weddingTitle',
      'публичный ответ содержит только поля предпросмотра')
    expect(preview.code === code && preview.role === 'helper' && preview.weddingTitle === weddingTitle
      && preview.inviterName === 'Аня Обход' && preview.expiresAt === expiresAt,
      'предпросмотр относится к выданному приглашению помощника')
    await joinPage.getByRole('heading', { name: `${weddingTitle} приглашают вас`, exact: true }).waitFor({ state: 'visible' })
    await joinPage.getByText('как помощник', { exact: true }).waitFor({ state: 'visible' })
    const [unauthorized] = await Promise.all([
      reply(joinPage, 'POST', inviteApi + '/accept'),
      acceptButton(joinPage).click(),
    ])
    expect(unauthorized.status() === 401 && !unauthorized.request().headers().authorization,
      `до входа принять нельзя, HTTP ${unauthorized.status()}`)
    await joinPage.waitForURL(FE + '/auth')
    await joinPage.getByRole('textbox', { name: 'Телефон', exact: true }).fill(digits)
    await joinPage.getByRole('checkbox', { name: 'Я согласен на обработку персональных данных', exact: true }).click()
    await joinPage.getByRole('checkbox', { name: 'Мне есть 18 лет', exact: true }).click()
    await joinPage.getByRole('button', { name: 'Получить код', exact: true }).click()
    const otpField = joinPage.getByLabel('Четыре цифры из SMS', { exact: true })
    await otpField.waitFor({ state: 'visible' })
    otp = await a.otp(phone)
    expect(typeof otp === 'string' && /^\d{4}$/.test(otp), 'стенд получил четырёхзначный SMS-код')
    await otpField.fill(otp)
    await Promise.all([
      joinPage.waitForURL(FE + joinPath),
      joinPage.getByRole('button', { name: 'Войти', exact: true }).click(),
    ])
  })

  await privateStep('«Принять приглашение» → подтверждение сервера → «Вы в команде!» → главная', async () => {
    const [accepted] = await Promise.all([
      reply(joinPage, 'POST', inviteApi + '/accept'),
      acceptButton(joinPage).click(),
    ])
    expect(accepted.status() === 200, `вступление подтверждено сервером, HTTP ${accepted.status()}`)
    const { role, weddingId, user } = await accepted.json()
    expect(role === 'helper' && weddingId === expectedWeddingId && typeof user?.id === 'string' && user.id.length > 0,
      'сервер выдал роль помощника для указанной свадьбы')
    helperId = user.id
    await joinPage.getByRole('heading', { name: 'Вы в команде!', exact: true }).waitFor({ state: 'visible' })
    await Promise.all([
      joinPage.waitForURL(FE + '/home'),
      joinPage.getByRole('button', { name: /Открыть нашу свадьбу/ }).click(),
    ])
    await joinPage.getByRole('heading', { name: weddingTitle, exact: true }).waitFor({ state: 'visible' })
    await budgetDenied(joinPage).waitFor({ state: 'visible' })
    await joinPage.close()
  })

  await step('помощник: своя роль, закрытый бюджет и отсутствие отмены свадьбы', async () => {
    await open(a.page, '/us/team')
    await a.page.getByText('Ваша роль · Помощник', { exact: true }).waitFor({ state: 'visible' })
    await open(a.page, '/wedding/budget')
    await budgetDenied(a.page).waitFor({ state: 'visible' })
    const [settingsWedding, settingsProfile] = await Promise.all([
      reply(a.page, 'GET', `/weddings/${expectedWeddingId}`),
      reply(a.page, 'GET', '/users/me'),
      open(a.page, '/settings'),
    ])
    expect(settingsWedding.status() === 200, `настройки получили свадьбу, HTTP ${settingsWedding.status()}`)
    expect(settingsProfile.ok() && (await settingsProfile.json()).id === helperId, 'настройки загрузили профиль нового помощника')
    const { members } = await settingsWedding.json()
    expect(members?.some(member => member.user?.id === helperId && member.role === 'helper'),
      'сервер сохранил членство нового помощника')
    await a.page.getByRole('switch', { name: 'Срочные проблемы моего события вне тихих часов' }).waitFor({ state: 'visible' })
    await a.page.getByRole('button', { name: 'Удалить аккаунт', exact: true }).waitFor({ state: 'visible' })
    await a.settle()
    expect(await a.page.getByRole('button', { name: 'Отменить свадьбу', exact: true }).count() === 0, 'помощнику недоступна отмена свадьбы')
  })

  await privateStep('повтор той же ссылки в чистой сессии → 410 без деталей свадьбы', async () => {
    const context = await browser.newContext({ viewport, locale: 'ru-RU' })
    try {
      const page = await context.newPage()
      const [replayed] = await Promise.all([
        reply(page, 'GET', inviteApi),
        open(page, joinPath),
      ])
      expect(replayed.status() === 410 && !replayed.request().headers().authorization,
        `для анонимного повтора код погашен, HTTP ${replayed.status()}`)
      const body = await replayed.json()
      const error = body.error
      expect(Object.keys(body).join(',') === 'error' && error?.code === 'gone' && error.message === inactiveInvite
        && Object.keys(error).sort().join(',') === 'code,message',
        'сервер сообщает только общий отказ')
      const region = page.getByRole('region', { name: 'Приглашение', exact: true })
      await region.getByRole('alert').filter({ hasText: inactiveInvite }).waitFor({ state: 'visible' })
      await region.getByRole('heading', { name: 'Приглашение', exact: true }).waitFor({ state: 'visible' })
      const view = await region.innerText()
      expect(!view.includes('Аня Обход') && !view.includes(code) && !/помощник/i.test(view),
        'на экране нет деталей свадьбы, роли и кода')
      expect(await acceptButton(page).count() === 0, 'погашенное приглашение нельзя принять')
    } finally { await context.close() }
  })
}, { saveState: 'state-helper2.json' })
