import type { HttpContext } from '@adonisjs/core/http'
import AiConnection, { AI_DRIVERS } from '../models/ai_connection.js'
import AiRequest from '../models/ai_request.js'
import { getRenderer } from '../rendering/renderer.js'
import { isMaskedSecret } from '../support/secret_mask.js'
import { AiProviderError, aiDriverFor, type AiTarget } from '../services/ai/ai_drivers.js'
import { targetOf } from '../services/ai/ai_assist.js'
import { userDisplayName } from '../services/ai/ticket_context.js'
import { aiSetting, aiSettings, saveAiSettings } from '../services/ai/ai_settings.js'
import { flashFormErrors } from '../support/form_errors.js'

export const USAGE_LIMIT = 100

const KEY_AGAIN = 'Enter the API key again when you change the server it is sent to.'

const BOOLEAN_SETTINGS = [
  'ai_enabled',
  'ai_feature_suggest_reply',
  'ai_feature_summarize',
  'ai_feature_rewrite',
  'ai_include_internal_notes',
  'ai_include_customer_email',
  'ai_knowledge_base',
  'ai_log_content',
]

/** Laravel's `boolean` rule: true, false, 1, 0, "1", "0" (and "true"/"false"). */
function toBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === '1' || value === 'true') return true
  if (value === false || value === 0 || value === '0' || value === 'false') return false
  return undefined
}

function toInteger(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim())
  return undefined
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return undefined
}

function blank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
  } catch {
    return false
  }
}

/**
 * Whether a saved key would go to a different server than it was saved for.
 * A key is never sent to a new scheme, host or port unless the admin types it
 * again, so an admin who cannot read the key cannot redirect it somewhere they
 * can.
 */
export function movesKey(from: string | null | undefined, to: string | null | undefined): boolean {
  const server = (url: string | null | undefined) => {
    try {
      const parsed = new URL(String(url ?? ''))
      return `${parsed.protocol}//${parsed.hostname}:${parsed.port}`.toLowerCase()
    } catch {
      return String(url ?? '').toLowerCase()
    }
  }
  return server(from) !== server(to)
}

class JsonFailure extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>
  ) {
    super(String(body.message ?? 'Invalid request.'))
  }
}

/**
 * Admin > Settings > AI assist (docs/ai-assist.md): the settings, the provider
 * connections, "Test connection", "Fetch models" and the usage log.
 *
 * API keys go in and never come out: the page sees `api_key_set` only, and a
 * blank (or masked) key on edit keeps the stored one.
 */
export default class AdminAiAssistSettingsController {
  /** GET {admin}/settings/ai */
  async index(ctx: HttpContext) {
    const connections = await AiConnection.query().orderBy('id', 'asc')
    return getRenderer().render(ctx, 'Escalated/Admin/Settings/AiAssist', {
      settings: await aiSettings(),
      connections: connections.map((connection) => connection.toAdminArray()),
      drivers: [...AI_DRIVERS],
      usage: await this.usageRows(),
    })
  }

  /** POST {admin}/settings/ai */
  async update({ request, response, session }: HttpContext) {
    const data = request.all()
    const errors: Record<string, string> = {}
    const values: Record<string, unknown> = {}

    for (const key of BOOLEAN_SETTINGS) {
      if (data[key] === undefined) continue
      const parsed = toBoolean(data[key])
      if (parsed === undefined) errors[key] = `The ${key} field must be true or false.`
      else values[key] = parsed
    }

    if ('ai_default_connection_id' in data) {
      if (blank(data.ai_default_connection_id)) {
        values.ai_default_connection_id = null
      } else {
        const id = toInteger(data.ai_default_connection_id)
        if (id === undefined)
          errors.ai_default_connection_id = 'Choose one of the connections below.'
        else values.ai_default_connection_id = id
      }
    }

    if ('ai_instructions' in data) {
      if (data.ai_instructions === null || data.ai_instructions === undefined) {
        values.ai_instructions = ''
      } else if (typeof data.ai_instructions !== 'string') {
        errors.ai_instructions = 'The instructions must be text.'
      } else if ([...data.ai_instructions].length > 5000) {
        errors.ai_instructions = 'The instructions may not be longer than 5,000 characters.'
      } else {
        values.ai_instructions = data.ai_instructions
      }
    }

    const ranges: Array<[string, number, number, boolean, string]> = [
      [
        'ai_max_output_tokens',
        50,
        32000,
        true,
        'Max output tokens must be a whole number from 50 to 32,000.',
      ],
      ['ai_temperature', 0, 2, false, 'Temperature must be a number from 0 to 2.'],
      [
        'ai_requests_per_minute',
        1,
        600,
        true,
        'Requests per minute must be a whole number from 1 to 600.',
      ],
    ]
    for (const [key, min, max, whole, message] of ranges) {
      if (data[key] === undefined) continue
      const parsed = whole ? toInteger(data[key]) : toNumber(data[key])
      if (parsed === undefined || parsed < min || parsed > max) errors[key] = message
      else values[key] = parsed
    }

    if (Object.keys(errors).length === 0) {
      const defaultId = values.ai_default_connection_id
      if (typeof defaultId === 'number' && !(await AiConnection.find(defaultId))) {
        errors.ai_default_connection_id = 'Choose one of the connections below.'
      }
    }

    if (Object.keys(errors).length === 0 && values.ai_enabled === true) {
      const active = await AiConnection.query().where('is_active', true).first()
      if (!active) errors.ai_enabled = 'Add an active connection before turning AI assist on.'
    }

    if (Object.keys(errors).length > 0) {
      flashFormErrors(session, errors)
      return response.redirect().back()
    }

    await saveAiSettings(values)

    session.flash('success', 'AI assist settings updated.')
    return response.redirect().back()
  }

  /** POST {admin}/settings/ai/connections */
  async storeConnection({ request, response, session }: HttpContext) {
    const { fields, errors } = this.validateConnection(request.all())
    if (!fields) {
      flashFormErrors(session, errors)
      return response.redirect().back()
    }

    const connection = new AiConnection()
    connection.merge(fields)
    await connection.setApiKey(this.keyFrom(request.input('api_key')) || null)
    await connection.save()

    session.flash('success', 'Connection added.')
    return response.redirect().back()
  }

  /** PUT {admin}/settings/ai/connections/:id */
  async updateConnection({ request, response, session, params }: HttpContext) {
    const connection = await this.findConnection(params.id)
    if (!connection) return response.notFound({ message: 'Not found.' })

    const { fields, errors } = this.validateConnection(request.all())
    if (!fields) {
      flashFormErrors(session, errors)
      return response.redirect().back()
    }

    const savedBaseUrl = connection.baseUrl
    const key = this.keyFrom(request.input('api_key'))

    if (toBoolean(request.input('clear_api_key')) === true) {
      await connection.setApiKey(null)
    } else if (key !== '') {
      await connection.setApiKey(key)
    } else if (connection.hasApiKey() && movesKey(savedBaseUrl, fields.baseUrl)) {
      flashFormErrors(session, { api_key: KEY_AGAIN })
      return response.redirect().back()
    }

    connection.merge(fields)
    await connection.save()

    session.flash('success', 'Connection updated.')
    return response.redirect().back()
  }

  /** DELETE {admin}/settings/ai/connections/:id */
  async destroyConnection({ response, session, params }: HttpContext) {
    const connection = await this.findConnection(params.id)
    if (!connection) return response.notFound({ message: 'Not found.' })

    if ((await aiSetting('ai_default_connection_id')) === Number(connection.id)) {
      await saveAiSettings({ ai_default_connection_id: null })
    }

    await connection.delete()

    session.flash('success', 'Connection deleted.')
    return response.redirect().back()
  }

  /**
   * POST {admin}/settings/ai/test: sends a one-line prompt. Takes a saved
   * connection (`connection_id`), the form's unsaved fields, or both (a blank
   * key then uses the saved one). Not logged.
   */
  async test({ request, response }: HttpContext) {
    let target: AiTarget
    try {
      target = await this.targetFromRequest(request.all(), true)
    } catch (error) {
      if (error instanceof JsonFailure) return response.status(error.status).json(error.body)
      throw error
    }

    const started = performance.now()
    try {
      const maxTokens = Math.max(16, Math.min(200, await aiSetting('ai_max_output_tokens')))
      const result = await aiDriverFor(target.driver).complete(
        target,
        'You are checking that an API connection works. Answer with the single word OK.',
        'Reply with OK.',
        maxTokens,
        await aiSetting('ai_temperature')
      )
      return response.json({
        ok: true,
        message: `Connected. The model answered in ${Math.round(performance.now() - started)} ms.`,
        model: result.model ?? target.model,
      })
    } catch (error) {
      if (error instanceof AiProviderError) {
        return response.json({ ok: false, message: error.message })
      }
      throw error
    }
  }

  /** POST {admin}/settings/ai/models: GET {base}/models, for "Fetch models". */
  async models({ request, response }: HttpContext) {
    let target: AiTarget
    try {
      target = await this.targetFromRequest(request.all(), false)
    } catch (error) {
      if (error instanceof JsonFailure) return response.status(error.status).json(error.body)
      throw error
    }

    try {
      return response.json({ models: await aiDriverFor(target.driver).models(target) })
    } catch (error) {
      if (error instanceof AiProviderError) {
        return response.unprocessableEntity({ message: error.message })
      }
      throw error
    }
  }

  /** GET {admin}/settings/ai/usage */
  async usage({ response }: HttpContext) {
    return response.json({ data: await this.usageRows() })
  }

  /** The last 100 requests, newest first. Never the prompt or response text. */
  protected async usageRows() {
    const rows = await AiRequest.query().orderBy('id', 'desc').limit(USAGE_LIMIT)

    const connectionIds = [
      ...new Set(rows.map((row) => row.aiConnectionId).filter((id) => id !== null)),
    ] as number[]
    const connections = new Map<number, string>()
    if (connectionIds.length > 0) {
      for (const connection of await AiConnection.query().whereIn('id', connectionIds)) {
        connections.set(Number(connection.id), connection.name)
      }
    }

    const names = new Map<string, string | null>()
    for (const row of rows) {
      if (row.userId === null || row.userId === undefined) continue
      const key = String(row.userId)
      if (!names.has(key)) names.set(key, await userDisplayName(row.userId))
    }

    return rows.map((row) => ({
      id: Number(row.id),
      created_at: row.createdAt ? row.createdAt.toISO() : null,
      agent:
        row.userId === null || row.userId === undefined
          ? null
          : (names.get(String(row.userId)) ?? `#${row.userId}`),
      feature: row.feature,
      connection:
        row.aiConnectionId === null ? null : (connections.get(Number(row.aiConnectionId)) ?? null),
      model: row.model,
      input_tokens: row.inputTokens === null ? null : Number(row.inputTokens),
      output_tokens: row.outputTokens === null ? null : Number(row.outputTokens),
      duration_ms: row.durationMs === null ? null : Number(row.durationMs),
      status: row.status,
      error: row.error,
    }))
  }

  protected async findConnection(id: unknown): Promise<AiConnection | null> {
    const parsed = toInteger(id)
    return parsed === undefined ? null : AiConnection.find(parsed)
  }

  protected validateConnection(data: Record<string, any>): {
    fields: {
      name: string
      driver: string
      baseUrl: string
      model: string
      isActive: boolean
    } | null
    errors: Record<string, string>
  } {
    const errors: Record<string, string> = {}
    const { name, driver, base_url: baseUrl, api_key: apiKey, model } = data

    if (typeof name !== 'string' || name.trim() === '') errors.name = 'The name field is required.'
    else if ([...name].length > 100) errors.name = 'The name may not be longer than 100 characters.'

    if (typeof driver !== 'string' || !(AI_DRIVERS as readonly string[]).includes(driver)) {
      errors.driver = `The driver must be one of: ${AI_DRIVERS.join(', ')}.`
    }

    if (typeof baseUrl !== 'string' || baseUrl.trim() === '') {
      errors.base_url = 'The base URL field is required.'
    } else if (baseUrl.length > 500 || !isHttpUrl(baseUrl.trim())) {
      errors.base_url = 'The base URL must be an http or https URL.'
    }

    if (!blank(apiKey) && (typeof apiKey !== 'string' || apiKey.length > 2000)) {
      errors.api_key = 'The API key must be text of at most 2,000 characters.'
    }

    if (typeof model !== 'string' || model.trim() === '')
      errors.model = 'The model field is required.'
    else if ([...model].length > 200)
      errors.model = 'The model may not be longer than 200 characters.'

    let isActive = true
    if (data.is_active !== undefined) {
      const parsed = toBoolean(data.is_active)
      if (parsed === undefined) errors.is_active = 'The is_active field must be true or false.'
      else isActive = parsed
    }

    if (Object.keys(errors).length > 0) return { fields: null, errors }

    return {
      fields: {
        name: name as string,
        driver: driver as string,
        baseUrl: (baseUrl as string).trim().replace(/\/+$/, ''),
        model: (model as string).trim(),
        isActive,
      },
      errors,
    }
  }

  /** The key the admin typed, or '' for "keep the stored key". */
  protected keyFrom(value: unknown): string {
    const key = typeof value === 'string' ? value.trim() : ''
    return isMaskedSecret(key) ? '' : key
  }

  /**
   * The request target of "Test connection" and "Fetch models": a saved
   * connection, with any of the form's fields over it.
   */
  protected async targetFromRequest(
    data: Record<string, any>,
    requireModel: boolean
  ): Promise<AiTarget> {
    const errors: Record<string, string[]> = {}
    const hasId = !blank(data.connection_id)
    const connectionId = hasId ? toInteger(data.connection_id) : undefined

    if (hasId && connectionId === undefined)
      errors.connection_id = ['The connection must be an id.']
    if (!blank(data.driver) && !(AI_DRIVERS as readonly string[]).includes(data.driver)) {
      errors.driver = ['The selected driver is invalid.']
    } else if (!hasId && blank(data.driver)) {
      errors.driver = ['The driver field is required when connection id is not present.']
    }
    if (!blank(data.base_url)) {
      if (
        typeof data.base_url !== 'string' ||
        data.base_url.length > 500 ||
        !isHttpUrl(data.base_url.trim())
      ) {
        errors.base_url = ['The base URL must be an http or https URL.']
      }
    } else if (!hasId) {
      errors.base_url = ['The base url field is required when connection id is not present.']
    }
    if (!blank(data.api_key) && (typeof data.api_key !== 'string' || data.api_key.length > 2000)) {
      errors.api_key = ['The API key must be text of at most 2,000 characters.']
    }
    if (!blank(data.model) && (typeof data.model !== 'string' || [...data.model].length > 200)) {
      errors.model = ['The model may not be longer than 200 characters.']
    } else if (requireModel && !hasId && blank(data.model)) {
      errors.model = ['The model field is required when connection id is not present.']
    }

    if (Object.keys(errors).length > 0) {
      throw new JsonFailure(422, { message: Object.values(errors)[0][0], errors })
    }

    const saved = connectionId !== undefined ? await AiConnection.find(connectionId) : null
    if (hasId && !saved) throw new JsonFailure(404, { message: 'Not found.' })

    const target: AiTarget = saved
      ? await targetOf(saved)
      : { driver: '', baseUrl: '', model: '', apiKey: '' }

    if (!blank(data.driver)) target.driver = String(data.driver).trim()
    if (!blank(data.base_url)) target.baseUrl = String(data.base_url).trim().replace(/\/+$/, '')
    if (!blank(data.model)) target.model = String(data.model).trim()

    const key = this.keyFrom(data.api_key)
    if (key !== '') {
      target.apiKey = key
    } else if (saved?.hasApiKey() && movesKey(saved.baseUrl, target.baseUrl)) {
      throw new JsonFailure(422, { message: KEY_AGAIN })
    }

    if (requireModel && target.model.trim() === '') {
      throw new JsonFailure(422, { message: 'Enter a model first.' })
    }

    return target
  }
}
