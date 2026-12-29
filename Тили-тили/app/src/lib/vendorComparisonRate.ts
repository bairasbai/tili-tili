import type { components } from './api/schema'
import { key, t } from './i18n'
import { fmt } from './money'

export type VendorComparisonRate = components['schemas']['VendorPackageComparisonRate']

export const vendorRateUnits = { hour: key('за час'), shift: key('за смену') } as const

export function formatVendorComparisonRate(rate: VendorComparisonRate): string {
  return `${fmt(rate.amount)} ${t(vendorRateUnits[rate.unit])}`
}
