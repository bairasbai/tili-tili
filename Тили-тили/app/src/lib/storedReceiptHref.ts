/** The manual-order backend stores a normalized My Tax printable receipt URL.
 * Display-side check only; no change to receipt issuance or payment status. */
export function storedReceiptHref(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() !== value) return null
  return /^https:\/\/lknpd\.nalog\.ru\/api\/v1\/receipt\/[0-9]{12}\/[a-z0-9-]{1,64}\/print\/?$/i.test(value) ? value : null
}
