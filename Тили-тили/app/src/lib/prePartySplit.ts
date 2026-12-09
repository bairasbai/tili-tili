/** Splits the recorded amount exactly in kopecks. Each share differs by at most one kopeck. */
export function splitPrePartyBudget(amount: number, participants: number) {
  const total = BigInt(amount), people = BigInt(participants)
  const base = total / people, extra = Number(total % people)
  const shares = [{ people: participants - extra, amount: Number(base) }]
  if (extra) shares.push({ people: extra, amount: Number(base + 1n) })
  return shares
}
