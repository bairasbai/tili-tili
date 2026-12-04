import { validationFailed } from '../errors.js'

export const RECOVERY_EMAIL_MAX_LENGTH = 254

export function normalizeRecoveryEmail(value: string): string {
  const email = value.trim().toLowerCase()
  const characters = Array.from(email)
  const hasControls = characters.some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || (code >= 127 && code <= 159)
  })
  if (characters.length > RECOVERY_EMAIL_MAX_LENGTH || hasControls || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(email)) {
    throw validationFailed({ email: 'Укажите адрес электронной почты' })
  }
  return email
}
