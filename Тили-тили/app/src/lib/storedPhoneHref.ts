/** The concierge API returns a phone already normalized to E.164.
 * Do not invent a dial destination by stripping arbitrary characters. */
export function storedPhoneHref(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() !== value || !/^\+[1-9][0-9]{7,14}$/.test(value)) return null
  return `tel:${value}`
}
