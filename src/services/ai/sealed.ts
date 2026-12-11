/*
|--------------------------------------------------------------------------
| AI assist secrets at rest
|--------------------------------------------------------------------------
|
| Provider API keys and, while `ai_log_content` is on, the prompt and answer
| of each request are stored encrypted with the application key, through
| AdonisJS's encryption service (as guest access does). A value that cannot
| be decrypted (the app key changed) reads as null.
|
*/

const PURPOSE = 'escalated.ai'

export async function seal(value: string): Promise<string> {
  const { default: encryption } = await import('@adonisjs/core/services/encryption')
  return encryption.encrypt(value, undefined, PURPOSE)
}

export async function unseal(value: string | null | undefined): Promise<string | null> {
  if (typeof value !== 'string' || value === '') return null
  const { default: encryption } = await import('@adonisjs/core/services/encryption')
  try {
    const plain = encryption.decrypt<string>(value, PURPOSE)
    return typeof plain === 'string' ? plain : null
  } catch {
    return null
  }
}
