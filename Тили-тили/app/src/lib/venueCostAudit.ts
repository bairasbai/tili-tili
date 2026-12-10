import { parsePaymentRubles } from './money'

export type VenueCostField = 'base' | 'service' | 'corkageRate' | 'guests' | 'extraMinutes' | 'extraHourlyRate' | 'equipment'
export type VenueCostInput = Partial<Record<VenueCostField, string>>

const optionalAmount = (value = '') => value.trim() ? parsePaymentRubles(value, true) : 0

function wholeCount(value: string | undefined, upper: number): number | null {
  const text = value?.trim() ?? ''
  if (!text) return 0
  if (!/^\d{1,5}$/.test(text)) return null
  const result = Number(text)
  return result <= upper ? result : null
}

function roundedShare(numerator: bigint, denominator: bigint) {
  return (numerator + denominator / 2n) / denominator
}

export function estimateVenueCosts(input: VenueCostInput) {
  const base = input.base?.trim() ? parsePaymentRubles(input.base, true) : null
  const service = optionalAmount(input.service)
  const corkageRate = optionalAmount(input.corkageRate)
  const guests = wholeCount(input.guests, 10_000)
  const extraMinutes = wholeCount(input.extraMinutes, 1440)
  const extraHourlyRate = optionalAmount(input.extraHourlyRate)
  const equipment = optionalAmount(input.equipment)

  const invalid: VenueCostField[] = []
  if (base === null && input.base?.trim()) invalid.push('base')
  if (service === null || service > 10_000) invalid.push('service')
  if (corkageRate === null || (guests !== null && guests > 0 && !input.corkageRate?.trim())) invalid.push('corkageRate')
  if (guests === null || (corkageRate !== null && corkageRate > 0 && guests === 0)) invalid.push('guests')
  if (extraMinutes === null || (extraHourlyRate !== null && extraHourlyRate > 0 && extraMinutes === 0)) invalid.push('extraMinutes')
  if (extraHourlyRate === null || (extraMinutes !== null && extraMinutes > 0 && !input.extraHourlyRate?.trim())) invalid.push('extraHourlyRate')
  if (equipment === null) invalid.push('equipment')

  if (invalid.length || base === null || service === null || corkageRate === null || guests === null || extraMinutes === null || extraHourlyRate === null || equipment === null) {
    return { kind: invalid.length ? 'invalid' as const : 'empty' as const, invalid }
  }

  // Percentage uses hundredths of a percent. Round each quoted charge once.
  const serviceFee = roundedShare(BigInt(base) * BigInt(service), 10_000n)
  const corkage = BigInt(corkageRate) * BigInt(guests)
  const overtime = roundedShare(BigInt(extraHourlyRate) * BigInt(extraMinutes), 60n)
  const extras = serviceFee + corkage + overtime + BigInt(equipment)
  return { kind: 'estimate' as const, invalid, serviceFee, corkage, overtime, equipment: BigInt(equipment), extras, total: BigInt(base) + extras }
}
