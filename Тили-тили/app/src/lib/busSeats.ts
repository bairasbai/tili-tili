/** Both bus write endpoints accept 1–500 seats. */
export function parseBusSeats(value: string): number | null {
  const text = value.trim()
  if (!/^\d+$/.test(text)) return null
  const seats = Number(text)
  return seats >= 1 && seats <= 500 ? seats : null
}
