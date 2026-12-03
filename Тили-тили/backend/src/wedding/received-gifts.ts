import type { components } from '../contract/api.generated.js'
import { conflict, notFound, validationFailed } from '../errors.js'
import { asMoney } from '../payments/model.js'
import type { Queryable } from '../plugins/db.js'

type Schemas = components['schemas']
type GiftWrite = Schemas['ReceivedWeddingGiftWrite']
type Gift = Schemas['ReceivedWeddingGift']
type Row = {
  id: string; version: number; giver_name: string; gift_name: string | null
  cash_amount: string | null; thanked: boolean; archived: boolean; recorded_at: Date
}

const columns = 'id,version,giver_name,gift_name,cash_amount::text,thanked,archived,recorded_at'

function view(row: Row): Gift {
  return {
    id: row.id, version: row.version, giverName: row.giver_name, giftName: row.gift_name,
    cash: row.cash_amount === null ? null : asMoney(row.cash_amount),
    thanked: row.thanked, archived: row.archived, recordedAt: row.recorded_at.toISOString(),
  }
}

export async function listReceivedWeddingGifts(client: Queryable, weddingId: string): Promise<Schemas['ReceivedWeddingGiftList']> {
  const { rows } = await client.query<Row>(`
    select * from (
      select distinct on (id) ${columns} from received_wedding_gift_versions
      where wedding_id=$1 order by id,version desc
    ) latest order by archived,recorded_at desc,id`, [weddingId])
  let cash = 0n, knownCashCount = 0, activeCount = 0, thankedCount = 0
  for (const row of rows) {
    if (row.archived) continue
    activeCount++
    if (row.thanked) thankedCount++
    if (row.cash_amount === null) continue
    cash += BigInt(row.cash_amount)
    knownCashCount++
  }
  return { items: rows.map(view), cash: knownCashCount ? asMoney(cash) : null, knownCashCount, activeCount, thankedCount }
}

function label(text: string, field: 'giverName' | 'giftName') {
  const value = text.trim()
  if (/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\uD800-\uDFFF]/u.test(value)) {
    throw validationFailed({ [field]: 'Введите текст одной строкой' })
  }
  return value
}

/** The caller has pinned the wedding, a current user and the couple role. */
export async function saveReceivedWeddingGift(client: Queryable, weddingId: string, id: string, actorId: string, input: GiftWrite): Promise<Gift> {
  const giverName = label(input.giverName, 'giverName')
  const giftName = input.giftName === null ? null : label(input.giftName, 'giftName') || null
  const cash = input.cash?.amount ?? null
  if (!giverName) throw validationFailed({ giverName: 'Укажите, от кого подарок' })
  if (cash === null && !giftName) throw validationFailed({ giftName: 'Укажите подарок или сумму конверта' })
  if (input.cash && input.cash.currency !== 'RUB') throw validationFailed({ cash: 'Укажите сумму в рублях' })

  const { rows: [current] } = await client.query<Row>(`select ${columns} from received_wedding_gift_versions
    where wedding_id=$1 and id=$2 order by version desc limit 1`, [weddingId, id])
  const { rows: [previous] } = await client.query<Row>(`select ${columns} from received_wedding_gift_versions
    where wedding_id=$1 and operation_id=$2`, [weddingId, input.operationId])
  if (previous) {
    if (previous.id !== id || previous.version !== input.version + 1 || previous.giver_name !== giverName || previous.gift_name !== giftName
      || previous.cash_amount !== (cash === null ? null : String(cash)) || previous.thanked !== input.thanked || previous.archived !== input.archived) {
      throw conflict('gift_operation_reused', 'Эта попытка уже была использована с другими данными')
    }
    return view(current!)
  }
  if (!current && input.version !== 0) throw notFound('Запись о подарке не найдена')
  if (!current && input.archived) throw validationFailed({ archived: 'Сначала запишите подарок' })
  if ((current?.version ?? 0) !== input.version || input.version === 2147483647) {
    throw conflict('stale_received_gift', 'Запись о подарке уже изменилась. Обновите список.')
  }
  const { rows: [written] } = await client.query<Row>(`insert into received_wedding_gift_versions
    (wedding_id,id,version,operation_id,recorded_by,giver_name,gift_name,cash_amount,thanked,archived)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning ${columns}`,
  [weddingId, id, input.version + 1, input.operationId, actorId, giverName, giftName, cash, input.thanked, input.archived])
  await listReceivedWeddingGifts(client, weddingId)
  return view(written!)
}
