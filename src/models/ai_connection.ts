import { type DateTime } from 'luxon'
import { column } from '@adonisjs/lucid/orm'
import EscalatedBaseModel from './base_model.js'
import { seal, unseal } from '../services/ai/sealed.js'

export const AI_DRIVER_OPENAI_COMPATIBLE = 'openai_compatible'
export const AI_DRIVER_ANTHROPIC = 'anthropic'
export const AI_DRIVERS = [AI_DRIVER_OPENAI_COMPATIBLE, AI_DRIVER_ANTHROPIC] as const

export type AiDriverName = (typeof AI_DRIVERS)[number]

/** What the admin page receives for a connection. Never the key. */
export interface AiConnectionAdminRow {
  id: number
  name: string
  driver: string
  base_url: string
  model: string
  is_active: boolean
  api_key_set: boolean
}

/**
 * An AI assist provider connection (docs/ai-assist.md).
 *
 * `api_key` holds the key encrypted with the application key and is never
 * serialized; set it with `setApiKey()` and read it with `apiKey()`. The
 * admin page learns only whether one is set.
 */
export default class AiConnection extends EscalatedBaseModel {
  static table = 'escalated_ai_connections'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  @column()
  declare driver: string

  @column()
  declare baseUrl: string

  /** Ciphertext. Never serialized. */
  @column({ columnName: 'api_key', serializeAs: null })
  declare apiKeySealed: string | null

  @column()
  declare model: string

  @column({ consume: (value: unknown) => value === true || value === 1 || value === '1' })
  declare isActive: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  hasApiKey(): boolean {
    return typeof this.apiKeySealed === 'string' && this.apiKeySealed !== ''
  }

  /** The decrypted key, or '' when none is saved. */
  async apiKey(): Promise<string> {
    return (await unseal(this.apiKeySealed)) ?? ''
  }

  /** Encrypts and keeps the key; null or '' removes it. */
  async setApiKey(key: string | null): Promise<void> {
    this.apiKeySealed = key ? await seal(key) : null
  }

  toAdminArray(): AiConnectionAdminRow {
    return {
      id: Number(this.id),
      name: this.name,
      driver: this.driver,
      base_url: this.baseUrl,
      model: this.model,
      is_active: !!this.isActive,
      api_key_set: this.hasApiKey(),
    }
  }
}
