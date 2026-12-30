import app from '@adonisjs/core/services/app'

/** The host app key: APP_KEY, ESCALATED_APP_KEY, or `appKey` in config/app.ts. Null without one. */
export function appKey(): string | null {
  const configured = app?.config?.get<any>('app.appKey', null)
  const key =
    process.env.APP_KEY ||
    process.env.ESCALATED_APP_KEY ||
    (typeof configured?.release === 'function' ? configured.release() : configured)
  return typeof key === 'string' && key !== '' ? key : null
}
