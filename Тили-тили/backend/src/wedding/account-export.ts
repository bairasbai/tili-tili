import type { Queryable } from '../plugins/db.js'

// The caller must hold the named wedding rows and the account principal in a transaction.
export async function readWeddingAccountExport(client: Queryable, userId: string, weddingIds: string[]) {
  const { rows: weddingRows } = await client.query<{ id: string; role: string; budget_total: string | null }>(
    `select w.id, w.title, w.date::text as date, w.tz, w.style, w.venue, w.format, w.planner,
            w.guests_planned, w.budget_total::text as budget_total, w.currency,
            w.archived_at, w.cancelled_at,
            m.role, m.joined_at, c.name as city, c.region
       from wedding_members m
       join weddings w on w.id = m.wedding_id
       left join cities c on c.id = w.city_id
      where m.user_id = $1 and m.role in ('couple', 'helper', 'coordinator')
        and w.id = any($2::uuid[])
      order by m.joined_at for share of m`,
    [userId, weddingIds],
  )
  /* Деньги — только по свадьбам, где человек в роли «пара». Помощник и
   * координатор не видят сумм НИГДЕ (§6, матрица доступа закрывает им
   * бюджет, сделки и вишлист) — выгрузка не должна становиться обходом:
   * до 2026-09-11 помощник получал цены всех сделок, платежи и статьи
   * бюджета одним GET (тот же класс, что ERR-0026/ERR-0175). */
  const weddings = weddingRows.map(({ budget_total, ...rest }) =>
    rest.role === 'couple' ? { ...rest, budget_total } : rest,
  )
  const coupleIds = weddings.filter((w) => w.role === 'couple').map((w) => w.id)
  const otherIds = weddings.filter((w) => w.role !== 'couple').map((w) => w.id)

  // Дальше — по свадьбам, где человек состоит. Пустой список свадеб
  // означает пустые выборки, а не выгрузку всей базы.
  const byWeddings = async <T extends Record<string, unknown>>(ids: string[], sql: string): Promise<T[]> => {
    if (ids.length === 0) return []
    const { rows } = await client.query<T>(sql, [ids])
    return rows
  }
  const allIds = [...coupleIds, ...otherIds]

  // Личные сведения гостя доступны только текущим участникам пары.
  const { rows: guestRows } = await client.query(
    `select g.wedding_id, g.party_id, g.party_position, g.is_placeholder, g.name, g.rsvp,
            g.plus_one, g.group_name, g.diet, g.transfer, g.created_at, m.role,
            case when m.role='couple' then g.phone end as phone,
            case when m.role='couple' then g.comment end as comment,
            case when m.role='couple' then g.diet_note end as diet_note,
            case when m.role='couple' then g.child_needs end as child_needs,
            case when m.role='couple' then g.accessibility_needs end as accessibility_needs
       from guests g join wedding_members m on m.wedding_id=g.wedding_id and m.user_id=$2
      where g.wedding_id=any($1) and m.role in ('couple','helper','coordinator')
      order by m.role <> 'couple', g.created_at`,
    [allIds, userId],
  )
  const guests = guestRows.map(({ role, phone, comment, diet_note, child_needs, accessibility_needs, ...guest }) =>
    role === 'couple' ? { ...guest, phone, comment, diet_note, child_needs, accessibility_needs } : guest,
  )
  const shortlist = await byWeddings(
    coupleIds,
    `select s.wedding_id, sl.slot_id, sl.position, sl.created_at,
            case when sl.vendor_id is null then null else v.name end as vendor_name
       from slot_shortlist sl
       join slots s on s.id = sl.slot_id
       left join vendors v on v.id = sl.vendor_id
      where s.wedding_id = any($1) order by sl.created_at`,
  )
  const offerRequests = await byWeddings(
    coupleIds,
    `select s.wedding_id, r.id, r.slot_id, r.status, r.close_reason, r.wedding_date::text as wedding_date,
            r.guests, r.city, r.wishes, r.budget_hint::text as budget_hint, r.currency, r.created_at, r.closed_at, r.program_event_context,
            case when r.vendor_id is null then null else v.name end as vendor_name
       from offer_requests r
       join slots s on s.id = r.slot_id
       left join vendors v on v.id = r.vendor_id
      where s.wedding_id = any($1) order by r.created_at`,
  )
  const offerRequestIds = offerRequests.map((r) => r.id as string)
  const offers = offerRequestIds.length === 0 ? [] : (await client.query(
    `select o.request_id, o.kind, o.title, o.price::text as price, o.currency, o.includes, o.message,
            o.valid_until::text as valid_until, o.comparison_terms, o.superseded_at, o.accepted_at, o.created_at,
            pricing.components as price_components
       from offers o left join offer_price_breakdowns pricing on pricing.offer_id=o.id
      where o.request_id = any($1::uuid[]) order by o.created_at`,
    [offerRequestIds],
  )).rows
  const deals = [
    ...(await byWeddings(
      coupleIds,
      `select d.wedding_id, s.label as slot, d.state, d.price::text as price, d.currency,
              coalesce(v.name, d.external_name) as performer, d.created_at, d.booked_at, d.done_at,
              d.offer_comparison_terms_snapshot, pricing.base_amount::text as quoted_base_amount,
              pricing.components as offer_price_components_snapshot
         from deals d
         join slots s on s.id = d.slot_id
         left join vendors v on v.id = d.vendor_id
         left join offer_price_breakdowns pricing on pricing.deal_id=d.id
        where d.wedding_id = any($1) order by d.created_at`,
    )),
    ...(await byWeddings(
      otherIds,
      `select d.wedding_id, s.label as slot, d.state,
              coalesce(v.name, d.external_name) as performer, d.created_at, d.booked_at, d.done_at
         from deals d
         join slots s on s.id = d.slot_id
         left join vendors v on v.id = d.vendor_id
        where d.wedding_id = any($1) order by d.created_at`,
    )),
  ]
  const payments = await byWeddings(
    coupleIds,
    `select p.id, p.deal_id, p.kind, p.amount::text as amount, p.currency, p.status, p.installment_id,
            p.payment_method, p.visibility, p.amount_known, p.paid_on::text as paid_on, p.created_at
       from payments p join deals d on d.id = p.deal_id
      where d.wedding_id = any($1) order by p.paid_on, p.created_at`,
  )
  /* График платежей (018-A) — такие же деньги пары, как оплаты: только по свадьбам,
   * где человек «пара». Без него выгрузка по 152-ФЗ теряла названия, суммы, сроки и
   * причины отмены этапов (ревью 018, P-02). */
  const paymentInstallments = await byWeddings(
    coupleIds,
    `select d.wedding_id, i.id, i.deal_id, i.title, i.amount::text as amount, i.currency, i.due::text as due,
            i.cancelled_at, i.cancel_reason, i.created_at
       from payment_installments i join deals d on d.id = i.deal_id
      where d.wedding_id = any($1) order by i.created_at, i.id`,
  )
  const budget = await byWeddings(
    coupleIds,
    `select wedding_id, title, category_id, amount::text as amount, currency, created_at, linked_deal_id, deal_link_version
       from budget_items where wedding_id = any($1) order by created_at`,
  )
  /* Резерв, лимиты категорий и подтверждения оплат (018-B) — деньги пары, как бюджет:
   * только по свадьбам, где человек «пара». Подтверждения — без содержимого и без
   * автора (чужой идентификатор): файлы скачиваются в приложении по одному, а выгрузка
   * не превращается в десятки мегабайт base64 (ревью 018, BB-06). */
  const budgetSettings = await byWeddings(
    coupleIds,
    `select wedding_id, reserve_bps, version, updated_at
       from wedding_budget_settings where wedding_id = any($1) order by wedding_id`,
  )
  const budgetLimits = await byWeddings(
    coupleIds,
    `select wedding_id, category_id, amount::text as amount, currency, is_custom, version, updated_at
       from budget_category_limits where wedding_id = any($1) order by wedding_id, category_id`,
  )
  const paymentReceipts = await byWeddings(
    coupleIds,
    `select wedding_id, id, payment_id, filename, mime_type, size_bytes, created_at
       from payment_receipts where wedding_id = any($1) order by created_at, id`,
  )
  // Вишлист закрыт для помощника и координатора матрицей (ONLY_COUPLE) — и в выгрузке его нет (ревью 015).
  const gifts = await byWeddings(
    coupleIds,
    `select wedding_id, name, descr, price::text as price, currency, is_group,
            funded::text as funded, created_at
       from gifts where wedding_id = any($1) order by created_at`,
  )
  const { rows: taskRows } = await client.query<Record<string, unknown> & { excluded_reason: string | null }>(
    `select t.wedding_id, t.title, t.period, t.due::text as due, t.done_at, t.source, t.excluded_reason
       from tasks t join wedding_members m on m.wedding_id=t.wedding_id and m.user_id=$2
      where t.wedding_id=any($1::uuid[]) and (t.excluded_reason is null or m.role='couple') order by t.sort`,
    [allIds, userId],
  )
  const tasks = taskRows.map(({ excluded_reason, ...task }) =>
    excluded_reason === null ? task : { ...task, excluded_reason })
  // История авторства сохраняется, а ключ приглашения требует действующей роли пары.
  const { rows: inviteRows } = await client.query(
    `select case when i.wedding_id = any($2::uuid[]) then i.code end as code,
            i.wedding_id, i.role, i.label, i.created_at, i.expires_at, i.accepted_at, i.revoked_at
       from invites i where i.created_by = $1 order by i.created_at`,
    [userId, coupleIds],
  )
  const invites = inviteRows.map(({ code, ...invite }) => code === null ? invite : { code, ...invite })

  return { coupleIds, data: { weddings, guests, shortlist, offerRequests, offers, deals, payments,
    paymentInstallments, budget, budgetSettings, budgetLimits, paymentReceipts, gifts, tasks, invites } }
}
