import type { components } from '../contract/api.generated.js'
import { validationFailed } from '../errors.js'
import { assertRealDate } from './dates.js'

type Rental = components['schemas']['RentalDetails']
export type RentalRow = {
  rental_pickup_on: string | null
  rental_return_on: string | null
  rental_return_time: string | null
  rental_return_address: string | null
  deposit_expected: string | null
  deposit_paid: string | null
  deposit_refunded: string | null
  deposit_disputed: string | null
}
export const RENTAL_COLUMNS = `rental_pickup_on::text,rental_return_on::text,left(rental_return_time::text,5) as rental_return_time,
  rental_return_address,deposit_expected::text,
  deposit_paid::text,deposit_refunded::text,deposit_disputed::text`

export function rentalOf(row: RentalRow): Rental | null {
  if (!row.rental_pickup_on) return null
  return { pickupOn: row.rental_pickup_on, returnOn: row.rental_return_on!,
    depositAmount: Number(row.deposit_expected), paidAmount: Number(row.deposit_paid),
    refundedAmount: Number(row.deposit_refunded), disputedAmount: Number(row.deposit_disputed),
    ...(row.rental_return_time ? { returnTime: row.rental_return_time } : {}),
    ...(row.rental_return_address ? { returnAddress: row.rental_return_address } : {}) }
}

export function validateRental(rental: Rental, previous: Rental | null): Rental {
  const { pickupOn, returnOn, depositAmount, paidAmount, refundedAmount, disputedAmount } = rental
  assertRealDate(pickupOn, 'rental.pickupOn')
  assertRealDate(returnOn, 'rental.returnOn')
  if (returnOn < pickupOn) throw validationFailed({ 'rental.returnOn': 'Возврат должен быть не раньше получения' })
  if (paidAmount > depositAmount) throw validationFailed({ 'rental.paidAmount': 'Внесённый залог превышает согласованный' })
  if (refundedAmount > paidAmount) throw validationFailed({ 'rental.refundedAmount': 'Возврат превышает внесённый залог' })
  if (disputedAmount > paidAmount - refundedAmount) throw validationFailed({ 'rental.disputedAmount': 'Спорная сумма превышает остаток залога' })
  const returnTime = rental.returnTime === undefined ? previous?.returnTime : rental.returnTime
  const returnAddress = rental.returnAddress === undefined ? previous?.returnAddress : rental.returnAddress?.trim()
  if (returnAddress && [...returnAddress].some(character => {
    const code = character.codePointAt(0)!
    return code < 32 || code === 127 || (code >= 0xd800 && code <= 0xdfff)
  })) {
    throw validationFailed({ 'rental.returnAddress': 'Укажите корректный адрес возврата' })
  }
  return { pickupOn, returnOn, depositAmount, paidAmount, refundedAmount, disputedAmount,
    ...(returnTime ? { returnTime } : {}), ...(returnAddress ? { returnAddress } : {}) }
}

export function rentalDepositSummary(rows: { status: string; deposit_expected: string | null;
  deposit_paid: string | null; deposit_refunded: string | null; deposit_disputed: string | null }[]): components['schemas']['RentalDepositSummary'] {
  let upcoming = 0n, paid = 0n, refunded = 0n, disputed = 0n
  for (const row of rows) {
    if (row.deposit_expected === null) continue
    const actual = BigInt(row.deposit_paid!)
    paid += actual
    refunded += BigInt(row.deposit_refunded!)
    disputed += BigInt(row.deposit_disputed!)
    if (row.status !== 'cancelled' && row.status !== 'returned' && row.status !== 'done') {
      upcoming += BigInt(row.deposit_expected) - actual
    }
  }
  return { upcoming: upcoming.toString(), paid: paid.toString(), refunded: refunded.toString(),
    held: (paid - refunded).toString(), disputed: disputed.toString() }
}
