/*
|--------------------------------------------------------------------------
| ImportJob Model
|--------------------------------------------------------------------------
|
| Tracks a data import operation from an external platform.
| Uses a state machine to manage transitions between import lifecycle phases.
| Credentials are encrypted at rest and purged after successful import.
|
*/

import { type DateTime } from 'luxon'
import { beforeCreate, column, hasMany } from '@adonisjs/lucid/orm'
import EscalatedBaseModel from './base_model.js'
import type { HasMany } from '@adonisjs/lucid/types/relations'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, createHash } from 'node:crypto'
import ImportSourceMap from './import_source_map.js'
import { appKey } from '../support/app_key.js'

// --------------------------------------------------------------------------
// Encryption helpers (AES-256-GCM, key derived from the application key)
// --------------------------------------------------------------------------

/** Used up to 0.7.20 without an application key, or with an empty one. Only still read. */
const RETIRED_KEYS = ['escalated-fallback-key-not-secure', '']

function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest()
}

export function encryptJson(value: any): string | null {
  if (value === null || value === undefined) return null
  const secret = appKey()
  if (secret === null) {
    throw new Error(
      'Escalated: imports need an application key to encrypt credentials. Set APP_KEY (or ESCALATED_APP_KEY).'
    )
  }
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret), iv)
  const plaintext = JSON.stringify(value)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  const payload = Buffer.concat([iv, authTag, encrypted])
  return payload.toString('base64')
}

export function decryptJson(value: string | null): any {
  if (!value) return null
  const secret = appKey()
  for (const key of secret === null ? RETIRED_KEYS : [secret, ...RETIRED_KEYS]) {
    const decrypted = decryptWith(deriveKey(key), value)
    if (decrypted !== null) return decrypted
  }
  return null
}

function decryptWith(key: Buffer, value: string): any {
  try {
    const payload = Buffer.from(value, 'base64')
    const iv = payload.subarray(0, 12)
    const authTag = payload.subarray(12, 28)
    const encrypted = payload.subarray(28)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(authTag)
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()])
    return JSON.parse(decrypted.toString('utf8'))
  } catch {
    return null
  }
}

// --------------------------------------------------------------------------
// Status types
// --------------------------------------------------------------------------

export type ImportJobStatus =
  'pending' | 'authenticating' | 'mapping' | 'importing' | 'paused' | 'completed' | 'failed'

export interface EntityProgress {
  total: number
  processed: number
  skipped: number
  failed: number
  cursor: string | null
}

export interface ErrorLogEntry {
  entity_type: string
  source_id: string
  error: string
  timestamp: string
}

// --------------------------------------------------------------------------
// Model
// --------------------------------------------------------------------------

export default class ImportJob extends EscalatedBaseModel {
  static table = 'escalated_import_jobs'

  /**
   * The uuid is made here (see assignUuid). Without this, Lucid replaced it
   * after the insert with what the driver reports as the inserted id -- on
   * SQLite the rowid -- so a new job came back as `1`, `2`, ... and every
   * redirect and lookup by that id missed.
   */
  static selfAssignPrimaryKey = true

  static readonly VALID_TRANSITIONS: Record<ImportJobStatus, ImportJobStatus[]> = {
    pending: ['authenticating'],
    authenticating: ['mapping', 'failed'],
    mapping: ['importing', 'failed'],
    importing: ['paused', 'completed', 'failed'],
    paused: ['importing', 'failed'],
    completed: [],
    failed: ['mapping'],
  }

  @column({ isPrimary: true })
  declare id: string

  /** The admin who started the import, as escalated-laravel records it. */
  @column()
  declare userId: number | string | null

  @column()
  declare platform: string

  @column()
  declare status: ImportJobStatus

  /**
   * The source platform's credentials: read server-side by the import run,
   * never serialized to a page or JSON response.
   */
  @column({
    serializeAs: null,
    prepare: (value: any) => encryptJson(value),
    consume: (value: any) => decryptJson(value),
  })
  declare credentials: Record<string, string> | null

  @column({
    prepare: (value: any) => (value ? JSON.stringify(value) : null),
    consume: (value: any) =>
      value ? (typeof value === 'string' ? JSON.parse(value) : value) : null,
  })
  declare fieldMappings: Record<string, any> | null

  @column({
    prepare: (value: any) => (value ? JSON.stringify(value) : null),
    consume: (value: any) =>
      value ? (typeof value === 'string' ? JSON.parse(value) : value) : null,
  })
  declare progress: Record<string, EntityProgress> | null

  @column({
    prepare: (value: any) => (value ? JSON.stringify(value) : null),
    consume: (value: any) =>
      value ? (typeof value === 'string' ? JSON.parse(value) : value) : null,
  })
  declare errorLog: ErrorLogEntry[] | null

  @column.dateTime()
  declare startedAt: DateTime | null

  @column.dateTime()
  declare completedAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  // ---- Hooks ----

  @beforeCreate()
  static assignUuid(job: ImportJob) {
    if (!job.id) {
      job.id = randomUUID()
    }
  }

  // ---- Relationships ----

  @hasMany(() => ImportSourceMap, { foreignKey: 'importJobId' })
  declare sourceMaps: HasMany<typeof ImportSourceMap>

  // ---- State machine ----

  /**
   * Transition to a new status. Throws if the transition is not valid.
   */
  async transitionTo(newStatus: ImportJobStatus): Promise<void> {
    const currentStatus = this.status ?? 'pending'
    const allowed = ImportJob.VALID_TRANSITIONS[currentStatus] ?? []

    if (!allowed.includes(newStatus)) {
      throw new Error(`Cannot transition import job from '${currentStatus}' to '${newStatus}'.`)
    }

    this.status = newStatus
    await this.save()
  }

  // ---- Progress helpers ----

  /**
   * Update progress counters for a specific entity type.
   */
  async updateEntityProgress(
    entityType: string,
    options: {
      processed?: number
      total?: number
      skipped?: number
      failed?: number
      cursor?: string | null
    }
  ): Promise<void> {
    const progress = this.progress ?? {}
    const current: EntityProgress = progress[entityType] ?? {
      total: 0,
      processed: 0,
      skipped: 0,
      failed: 0,
      cursor: null,
    }

    if (options.processed !== undefined) current.processed = options.processed
    if (options.total !== undefined) current.total = options.total
    if (options.skipped !== undefined) current.skipped = options.skipped
    if (options.failed !== undefined) current.failed = options.failed
    // As Laravel's: an exhausted extract (null cursor) keeps the last page's
    // cursor, so a resume re-reads one page instead of the whole entity type.
    if (options.cursor !== undefined && options.cursor !== null) current.cursor = options.cursor

    progress[entityType] = current
    this.progress = progress
    await this.save()
  }

  /**
   * Get the current cursor for an entity type.
   */
  getEntityCursor(entityType: string): string | null {
    return this.progress?.[entityType]?.cursor ?? null
  }

  /**
   * Append an error entry to the error log (capped at 10,000 entries).
   */
  async appendError(entityType: string, sourceId: string, error: string): Promise<void> {
    const log = this.errorLog ?? []

    if (log.length < 10000) {
      log.push({
        entity_type: entityType,
        source_id: sourceId,
        error,
        timestamp: new Date().toISOString(),
      })
      this.errorLog = log
      await this.save()
    }
  }

  /**
   * The fields the admin import pages read. Built from an explicit list so a
   * column added later is not sent to the browser by default.
   */
  toPageProps(): Record<string, unknown> {
    return {
      id: this.id,
      platform: this.platform,
      status: this.status,
      progress: this.progress ?? {},
      field_mappings: this.fieldMappings ?? {},
      error_log: (this.errorLog ?? []).slice(-50),
      started_at: this.startedAt?.toISO() ?? null,
      completed_at: this.completedAt?.toISO() ?? null,
      created_at: this.createdAt?.toISO() ?? null,
    }
  }

  /**
   * Purge credentials after a successful import.
   */
  async purgeCredentials(): Promise<void> {
    this.credentials = null
    await this.save()
  }

  /**
   * Whether the job can be resumed.
   */
  isResumable(): boolean {
    return this.status === 'paused' || this.status === 'failed'
  }
}
