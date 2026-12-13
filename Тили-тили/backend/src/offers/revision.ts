import type { components } from '../contract/api.generated.js'
import { AppError, validationFailed } from '../errors.js'
import type { Queryable } from '../plugins/db.js'
import { normalizeComparisonTerms, type OfferComparisonTerms } from './comparison-terms.js'
import { assertOfferPriceTotal, normalizeOfferPriceComponents, type OfferPriceComponent } from './price-breakdown.js'

export type OfferInput = components['schemas']['OfferInput']
type RevisionInput = Extract<OfferInput, { changes: unknown }>

interface OfferContent {
  packageId: string | null
  packageSnapshot: Record<string, unknown> | null
  title: string | null
  price: number | null
  includes: string[]
  message: string | null
  validUntil: string | null
  comparisonTerms: OfferComparisonTerms | null
  priceComponents: OfferPriceComponent[]
}

function validateDate(date: string): string {
  if (date < '2000-01-01' || date > '2100-12-31') {
    throw validationFailed({ validUntil: 'Дата должна быть между 2000-01-01 и 2100-12-31' })
  }
  return date
}

function validateTitle(title: string): string {
  const trimmed = title.trim()
  if (!trimmed) throw validationFailed({ title: 'Введите название предложения' })
  return trimmed
}

function validateIncludes(includes: string[]): string[] {
  const parts = includes.map(item => item.trim())
  if (parts.length === 0 || parts.some(item => !item)) {
    throw validationFailed({ includes: 'Добавьте состав предложения и заполните все пункты' })
  }
  return parts
}

async function reviseOffer(client: Queryable, { baseOfferId, changes }: RevisionInput, defaultDate: string): Promise<OfferContent> {
  const { rows: [saved] } = await client.query<{
    kind: 'offer' | 'decline'
    package_id: string | null
    package_snapshot: Record<string, unknown> | null
    title: string | null
    price: string | null
    includes: string[]
    message: string | null
    valid_until: string | null
    comparison_terms: OfferComparisonTerms | null
    price_components: OfferPriceComponent[] | null
  }>(
    `select o.kind, o.package_id, o.package_snapshot, o.title, o.price::text,
            o.includes, o.message, o.valid_until::text, o.comparison_terms,
            pricing.components as price_components
       from offers o
       left join offer_price_breakdowns pricing on pricing.offer_id = o.id
      where o.id = $1`,
    [baseOfferId],
  )
  if (!saved || saved.kind !== 'offer' || saved.price === null || saved.valid_until === null) {
    throw validationFailed({ changes: 'Изменения применяются только к отправленному предложению' })
  }
  if ((saved.package_snapshot !== null || saved.package_id !== null)
    && (changes.title !== undefined || changes.includes !== undefined)) {
    throw validationFailed({ changes: 'Чтобы изменить состав пакета, выберите другой пакет или своё предложение' })
  }

  const price = changes.price?.amount ?? Number(saved.price)
  const priceComponents = saved.price_components ?? []
  let revisedComponents = priceComponents
  if (changes.priceComponents !== undefined) {
    revisedComponents = normalizeOfferPriceComponents(price, changes.priceComponents)
  } else if (changes.price !== undefined) {
    assertOfferPriceTotal(price, priceComponents)
  }
  return {
    packageId: saved.package_id,
    packageSnapshot: saved.package_snapshot,
    title: changes.title === undefined ? saved.title : validateTitle(changes.title),
    price,
    includes: changes.includes === undefined ? saved.includes : validateIncludes(changes.includes),
    message: changes.message === undefined ? saved.message : changes.message.trim() || null,
    validUntil: changes.validUntil === undefined ? saved.valid_until : validateDate(changes.validUntil ?? defaultDate),
    comparisonTerms: changes.comparisonTerms === undefined ? saved.comparison_terms : normalizeComparisonTerms(changes.comparisonTerms),
    priceComponents: revisedComponents,
  }
}

/** The caller has matched baseOfferId against the locked request's active reply and locked the vendor. */
export async function offerContent(client: Queryable, body: OfferInput, vendorId: string, defaultDate: string): Promise<OfferContent> {
  if (body.kind === 'decline') {
    const message = body.message.trim()
    if (!message) throw validationFailed({ message: 'Напишите причину отказа' })
    return {
      packageId: null, packageSnapshot: null, title: null, price: null,
      includes: [], message, validUntil: null, comparisonTerms: null, priceComponents: [],
    }
  }
  if ('changes' in body) return reviseOffer(client, body, defaultDate)

  const shared = {
    price: body.price.amount,
    message: body.message?.trim() || null,
    validUntil: validateDate(body.validUntil ?? defaultDate),
    comparisonTerms: normalizeComparisonTerms(body.comparisonTerms),
    priceComponents: normalizeOfferPriceComponents(body.price.amount, body.priceComponents),
  }
  if (!('packageId' in body)) {
    return {
      ...shared, packageId: null, packageSnapshot: null,
      title: validateTitle(body.title), includes: validateIncludes(body.includes),
    }
  }

  const { rows: [selected] } = await client.query<{ id: string; name: string; price: string | null; currency: string; items: string[] }>(
    `select id, name, price::text, currency, items from vendor_packages
      where id = $1 and vendor_id = $2 for key share`,
    [body.packageId, vendorId],
  )
  if (!selected) {
    throw new AppError(422, 'unknown_package', 'Такого пакета у подрядчика нет', {
      packageId: 'пакет не найден в вашей анкете',
    })
  }
  return {
    ...shared,
    packageId: selected.id,
    title: selected.name,
    includes: selected.items,
    packageSnapshot: {
      id: selected.id, name: selected.name, includes: selected.items,
      price: selected.price === null ? null : { amount: Number(selected.price), currency: selected.currency },
    },
  }
}
