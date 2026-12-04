// Redacts sensitive values (passwords, OTPs, card numbers) from visitor-supplied
// text before it is persisted to the support inbox. Pure and side-effect free so
// it can be unit tested in isolation.

// Payment card numbers (13-19 digits).
const CARD_NUMBER = /\b\d{13,19}\b/g

// OTP / verification code / PIN: keyword followed by a 4-8 digit code.
const OTP_CODE = /\b(otp|one.?time.?password|verification.?code|pin)\b[:.\s]*\d{4,8}\b/gi

// Password value assigned after a password/passwd/pwd keyword.
const PASSWORD_VALUE = /\b(password|passwd|pwd)\b[:=]\s*\S+/gi

const REDACTED_CARD = '[REDACTED_CARD]'
const REDACTED_OTP = '[REDACTED_OTP]'
const REDACTED_PASSWORD = '[REDACTED_PASSWORD]'

export function redactSensitiveText(input: string): string {
  if (!input || typeof input !== 'string') return ''

  let result = input
  result = result.replace(CARD_NUMBER, REDACTED_CARD)
  result = result.replace(OTP_CODE, REDACTED_OTP)
  result = result.replace(PASSWORD_VALUE, REDACTED_PASSWORD)

  return result
}
