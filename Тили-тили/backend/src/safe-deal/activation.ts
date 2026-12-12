import { createHash } from 'node:crypto'
import { conflict, forbidden } from '../errors.js'
import type { Db, Queryable } from '../plugins/db.js'
import type { SafeDealProvider } from './provider.js'

export interface SafeDealConnection {
  mode: 'sandbox' | 'live'
  accountId: string
  scope: string
  provider: SafeDealProvider
  returnOrigin: string
}

export function safeDealConnection(mode: SafeDealConnection['mode'], accountId: string, returnOrigin: string,
  provider: SafeDealProvider): SafeDealConnection {
  const scope = createHash('sha256').update(JSON.stringify([mode, accountId, returnOrigin])).digest('hex')
  return { mode, accountId, scope, provider, returnOrigin }
}

interface IntakeSettings {
  scope: string | null
  connection_status: 'configured' | 'verified' | 'unreachable'
  accepting_new: boolean
  revision: number
}

type StaffPermit = (client: Queryable) => Promise<string>

async function settings(client: Queryable, lock?: 'update' | 'share'): Promise<IntakeSettings> {
  const sql = 'select scope,connection_status,accepting_new,revision from vendor_safe_deal_intake where singleton'
  const result = await client.query<IntakeSettings>(sql + (lock ? ' for ' + lock : ''))
  if (!result.rows[0]) throw new Error('Safe deal intake settings are missing')
  return result.rows[0]
}

function projection(row: IntakeSettings, connection: SafeDealConnection | undefined, canManage: boolean) {
  const current = connection && row.scope === connection.scope
  const status = !connection ? 'unconfigured' : current ? row.connection_status : 'configured'
  return {
    mode: connection?.mode ?? 'unconfigured', status, acceptingNew: !!current && status === 'verified' && row.accepting_new,
    canManage, revision: row.revision,
  } as const
}

export async function acceptsNewSafeDeals(client: Queryable, scope: string, lock = false): Promise<boolean> {
  const row = await settings(client, lock ? 'share' : undefined)
  return row.scope === scope && row.connection_status === 'verified' && row.accepting_new
}

function assertCurrent(row: IntakeSettings, expectedRevision: number) {
  if (row.revision !== expectedRevision) {
    throw conflict('safe_deal_intake_changed', 'Настройки уже изменились. Обновите экран')
  }
}

export function createSafeDealActivation(db: Db, connection: SafeDealConnection | undefined, operators: readonly string[]) {
  const canManage = (id: string) => operators.includes(id)
  const manager = async (client: Queryable, permit: StaffPermit) => {
    const actorId = await permit(client)
    if (!canManage(actorId)) throw forbidden('Управлять включением может назначенный администратор')
    return actorId
  }

  async function read(permit: StaffPermit) {
    return db.tx(async client => {
      const user = await permit(client)
      return projection(await settings(client), connection, canManage(user))
    })
  }

  async function verify(permit: StaffPermit) {
    const revision = await db.tx(async client => {
      await manager(client, permit)
      return (await settings(client)).revision
    })
    if (!connection?.provider.checkConnection) {
      throw conflict('safe_deal_provider_unconfigured', 'Подключите магазин ЮKassa в настройках сервера')
    }
    let status: IntakeSettings['connection_status'] = 'verified'
    try {
      await connection.provider.checkConnection()
    } catch {
      status = 'unreachable'
    }

    return db.tx(async client => {
      const actor = await manager(client, permit)
      const previous = await settings(client, 'update')
      assertCurrent(previous, revision)
      const accepting = previous.scope === connection.scope && status === 'verified' && previous.accepting_new
      const saved = await client.query<IntakeSettings>(`update vendor_safe_deal_intake
        set scope=$1,connection_status=$2,accepting_new=$3,revision=revision+1,changed_by=$4,changed_at=clock_timestamp()
        where singleton returning scope,connection_status,accepting_new,revision`, [connection.scope, status, accepting, actor])
      await client.query(`insert into audit_log(actor_id,action,entity,diff)
        values($1,'safe_deal_connection_checked','safe_deal',$2::jsonb)`,
      [actor, JSON.stringify({ mode: connection.mode, status, acceptingNew: accepting })])
      return projection(saved.rows[0]!, connection, true)
    })
  }

  async function change(permit: StaffPermit, enabled: boolean, expectedRevision: number) {
    return db.tx(async client => {
      const actor = await manager(client, permit)
      const current = await settings(client, 'update')
      assertCurrent(current, expectedRevision)
      if (enabled) {
        if (!connection || current.scope !== connection.scope || current.connection_status !== 'verified') {
          throw conflict('safe_deal_provider_unverified', 'Сначала проверьте подключение ЮKassa')
        }
        const anotherSource = await client.query(`select deal_id from vendor_safe_deals
          where provider_scope<>$1 and phase not in ('payment_canceled','paid_out','refunded') limit 1`, [connection.scope])
        if (anotherSource.rows[0]) {
          throw conflict('safe_deal_provider_changed', 'Завершите открытые сделки предыдущего магазина перед переключением')
        }
      }
      if (current.accepting_new === enabled) return projection(current, connection, true)
      const result = await client.query<IntakeSettings>(`update vendor_safe_deal_intake
        set accepting_new=$1,revision=revision+1,changed_by=$2,changed_at=clock_timestamp()
        where singleton returning scope,connection_status,accepting_new,revision`, [enabled, actor])
      await client.query(`insert into audit_log(actor_id,action,entity,diff)
        values($1,'safe_deal_intake_changed','safe_deal',$2::jsonb)`,
      [actor, JSON.stringify({ mode: connection?.mode ?? 'unconfigured', acceptingNew: enabled })])
      return projection(result.rows[0]!, connection, true)
    })
  }

  return { read, verify, change }
}
