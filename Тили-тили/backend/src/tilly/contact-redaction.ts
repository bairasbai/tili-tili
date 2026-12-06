// Pasted contacts can wrap across lines; replace the complete phone candidate.
// Unrelated line breaks remain untouched because the match needs ten digits.
const PHONE = /(?:[+＋]\s*|\(\s*)?\p{Nd}(?:[\s().（）\-‐‑‒–—]*\p{Nd}){9,}/gu
const EMAIL = /(?<![\p{L}\p{N}\p{M}.!#$%&'*+/=?^_\x60{|}~-])[\p{L}\p{N}\p{M}.!#$%&'*+/=?^_\x60{|}~-]+[@＠][\p{L}\p{N}\p{M}-]+(?:[.。．][\p{L}\p{N}\p{M}-]+)+/gu

export function redactContacts(text: string): string {
  return text.replace(EMAIL, '[e-mail скрыт]').replace(PHONE, '[номер скрыт]')
}
