/** A bus capacity is an explicitly entered positive whole number. */
export function parseBusSeats(value: string): number | null {
  const text = value.trim()
  if (!/^\d+$/.test(text)) return null
  const seats = Number(text)
  return Number.isSafeInteger(seats) && seats > 0 ? seats : null
}
