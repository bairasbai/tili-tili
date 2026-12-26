// Normalize labels for printed seating documents only; never change stored names.
export function printableSeatingLabel(value: string | null | undefined): string {
  return value?.replace(/\s+/g, ' ').trim() ?? ''
}
