import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import type TwoFactor from '../models/two_factor.js'
import { consumeCode, consumeRecoveryCode } from './two_factor.js'

/**
 * Uses up the `code` or `recovery_code` of a request. Returns the errors to
 * show on the field sent when it is missing or not valid, else null.
 */
export async function useSubmittedCode(
  ctx: HttpContext,
  record: TwoFactor,
  code: unknown,
  recoveryCode: unknown,
  action: 'challenge' | 'disable' | 'recovery codes'
): Promise<Record<string, string> | null> {
  const submittedCode = submitted(code)
  const submittedRecoveryCode = submitted(recoveryCode)
  const usingRecovery = submittedRecoveryCode !== ''

  if (!usingRecovery && submittedCode === '') {
    return { code: 'Enter the code from your authenticator app.' }
  }
  if (
    submittedCode === null ||
    submittedRecoveryCode === null ||
    submittedCode.length > 16 ||
    submittedRecoveryCode.length > 64
  ) {
    return { [usingRecovery ? 'recovery_code' : 'code']: 'That code is not valid.' }
  }

  const passed = usingRecovery
    ? await consumeRecoveryCode(record, submittedRecoveryCode)
    : await consumeCode(record, submittedCode)
  if (passed) return null

  logger.info(
    { userId: record.userId, ip: ctx.request.ip() },
    `Escalated: two-factor ${action} failed`
  )
  return usingRecovery
    ? { recovery_code: 'That recovery code is not valid.' }
    : { code: 'That code is not valid.' }
}

/** The trimmed text, '' when absent, null when it is not text. */
function submitted(value: unknown): string | null {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' ? value.trim() : null
}
