import { parsePaymentRubles } from './money'

export const foreignCurrencies = ['USD', 'EUR', 'KZT', 'TRY', 'AED', 'BYN'] as const
const rateScale = 1_000_000n

export function estimateRubleMinor(amount: string, rublesPerUnit: string): bigint | null {
  const minor = parsePaymentRubles(amount, true)
  const rateParts = /^(\d{1,8})(?:[,.](\d{1,6}))?$/.exec(rublesPerUnit.trim())
  if (minor === null || !rateParts) return null
  const rate = BigInt(rateParts[1]!) * rateScale + BigInt((rateParts[2] ?? '').padEnd(6, '0'))
  if (rate === 0n) return null
  return (BigInt(minor) * rate + rateScale / 2n) / rateScale
}
