import { type DateTime } from 'luxon'
import { column } from '@adonisjs/lucid/orm'
import EscalatedBaseModel from './base_model.js'
import type { UserId } from '../helpers/user_id_column.js'

export const AI_REQUEST_SUCCESS = 'success'
export const AI_REQUEST_ERROR = 'error'

/**
 * One AI assist request, for the admin usage table (docs/ai-assist.md).
 * `prompt` and `response` are filled only while `ai_log_content` is on, are
 * stored encrypted, and are never serialized.
 */
export default class AiRequest extends EscalatedBaseModel {
  static table = 'escalated_ai_requests'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: UserId | null

  @column()
  declare ticketId: number | null

  @column()
  declare aiConnectionId: number | null

  @column()
  declare feature: string

  @column()
  declare model: string | null

  @column()
  declare inputTokens: number | null

  @column()
  declare outputTokens: number | null

  @column()
  declare durationMs: number | null

  @column()
  declare status: string

  @column()
  declare error: string | null

  /** Ciphertext. Never serialized. */
  @column({ serializeAs: null })
  declare prompt: string | null

  /** Ciphertext. Never serialized. */
  @column({ serializeAs: null })
  declare response: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime
}
