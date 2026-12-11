import EscalatedSetting from '../../models/escalated_setting.js'
import AiConnection from '../../models/ai_connection.js'
import { getConfig } from '../../helpers/config.js'

/*
|--------------------------------------------------------------------------
| AI assist settings (docs/ai-assist.md)
|--------------------------------------------------------------------------
|
| Each `ai_<key>` admin setting lives in the settings table; until an admin
| saves one, `config.ai.<camelKey>` is the fallback, then the default below.
| The setting keys and defaults are the same in every Escalated backend.
|
*/

export const AI_FEATURES = ['suggest_reply', 'summarize', 'rewrite'] as const
export type AiFeature = (typeof AI_FEATURES)[number]

type SettingType = 'bool' | 'int' | 'float' | 'int_or_null' | 'string'

/** Setting key => [type, default, config key]. */
export const AI_SETTING_KEYS: Record<string, [SettingType, unknown, string]> = {
  ai_enabled: ['bool', false, 'enabled'],
  ai_default_connection_id: ['int_or_null', null, 'defaultConnectionId'],
  ai_feature_suggest_reply: ['bool', true, 'featureSuggestReply'],
  ai_feature_summarize: ['bool', true, 'featureSummarize'],
  ai_feature_rewrite: ['bool', true, 'featureRewrite'],
  ai_instructions: ['string', '', 'instructions'],
  ai_include_internal_notes: ['bool', false, 'includeInternalNotes'],
  ai_include_customer_email: ['bool', false, 'includeCustomerEmail'],
  ai_knowledge_base: ['bool', true, 'knowledgeBase'],
  ai_max_output_tokens: ['int', 800, 'maxOutputTokens'],
  ai_temperature: ['float', 0.3, 'temperature'],
  ai_requests_per_minute: ['int', 10, 'requestsPerMinute'],
  ai_log_content: ['bool', false, 'logContent'],
}

export interface AiSettingValues {
  ai_enabled: boolean
  ai_default_connection_id: number | null
  ai_feature_suggest_reply: boolean
  ai_feature_summarize: boolean
  ai_feature_rewrite: boolean
  ai_instructions: string
  ai_include_internal_notes: boolean
  ai_include_customer_email: boolean
  ai_knowledge_base: boolean
  ai_max_output_tokens: number
  ai_temperature: number
  ai_requests_per_minute: number
  ai_log_content: boolean
}

export type AiSettingKey = keyof AiSettingValues

function cast(type: SettingType, value: unknown): unknown {
  switch (type) {
    case 'bool':
      if (typeof value === 'boolean') return value
      return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').toLowerCase())
    case 'int': {
      const parsed = Number.parseInt(String(value ?? ''), 10)
      return Number.isFinite(parsed) ? parsed : 0
    }
    case 'float': {
      const parsed = Number.parseFloat(String(value ?? ''))
      return Number.isFinite(parsed) ? parsed : 0
    }
    case 'int_or_null': {
      if (value === null || value === undefined || value === '') return null
      const parsed = Number.parseInt(String(value), 10)
      return Number.isFinite(parsed) ? parsed : null
    }
    default:
      return value === null || value === undefined ? '' : String(value)
  }
}

/** One setting, typed: the saved value, else `config.ai`, else the default. */
export async function aiSetting<K extends AiSettingKey>(key: K): Promise<AiSettingValues[K]> {
  const definition = AI_SETTING_KEYS[key]
  if (!definition) throw new Error(`Unknown AI setting [${key}].`)
  const [type, fallback, configKey] = definition

  const stored = await EscalatedSetting.get(key)
  const configured = (getConfig().ai as Record<string, unknown> | undefined)?.[configKey]
  const value = stored ?? (configured === undefined ? fallback : configured)

  return cast(type, value) as AiSettingValues[K]
}

/** Every setting, typed, in the order the admin page lists them. */
export async function aiSettings(): Promise<AiSettingValues> {
  const values: Record<string, unknown> = {}
  for (const key of Object.keys(AI_SETTING_KEYS)) {
    values[key] = await aiSetting(key as AiSettingKey)
  }
  return values as unknown as AiSettingValues
}

/** Saves the known keys it is given; anything else is ignored. */
export async function saveAiSettings(values: Partial<Record<string, unknown>>): Promise<void> {
  for (const [key, value] of Object.entries(values)) {
    if (!(key in AI_SETTING_KEYS)) continue
    const stored =
      typeof value === 'boolean'
        ? value
          ? '1'
          : '0'
        : value === null || value === undefined
          ? ''
          : String(value)
    await EscalatedSetting.set(key, stored)
  }
}

export async function aiEnabled(): Promise<boolean> {
  return aiSetting('ai_enabled')
}

export async function aiFeatureEnabled(feature: string): Promise<boolean> {
  if (!(AI_FEATURES as readonly string[]).includes(feature)) return false
  if (!(await aiEnabled())) return false
  return aiSetting(`ai_feature_${feature}` as AiSettingKey) as Promise<boolean>
}

/** Seconds to wait for the provider (config only). */
export function aiTimeoutSeconds(): number {
  const configured = Number(getConfig().ai?.timeout ?? 60)
  return Number.isFinite(configured) ? Math.max(1, Math.floor(configured)) : 60
}

/** Characters of ticket text sent to the provider (config only). */
export function aiMaxContextCharacters(): number {
  const configured = Number(getConfig().ai?.maxContextCharacters ?? 24000)
  return Math.max(2000, Number.isFinite(configured) ? Math.floor(configured) : 24000)
}

/**
 * The connection every feature uses: the admin's default when it is active,
 * otherwise (no default chosen) the oldest active connection. A default that
 * was switched off is not replaced by another connection.
 */
export async function aiConnection(): Promise<AiConnection | null> {
  const id = await aiSetting('ai_default_connection_id')

  if (id !== null) {
    return AiConnection.query().where('id', id).where('is_active', true).first()
  }

  return AiConnection.query().where('is_active', true).orderBy('id', 'asc').first()
}

/**
 * The agent ticket page's `ai` prop: null unless AI assist is on and has a
 * connection to use, so the page shows no AI controls otherwise.
 */
export async function aiPageProp(): Promise<{
  enabled: true
  features: Record<AiFeature, boolean>
} | null> {
  if (!(await aiEnabled())) return null
  if ((await aiConnection()) === null) return null

  const features = {} as Record<AiFeature, boolean>
  for (const feature of AI_FEATURES) {
    features[feature] = (await aiSetting(`ai_feature_${feature}` as AiSettingKey)) as boolean
  }

  return { enabled: true, features }
}
