import { createHash } from 'node:crypto'
import { getConfig } from '../../helpers/config.js'
import { AI_DRIVER_ANTHROPIC, AI_DRIVER_OPENAI_COMPATIBLE } from '../../models/ai_connection.js'
import { aiTimeoutSeconds } from './ai_settings.js'

/*
|--------------------------------------------------------------------------
| AI assist provider drivers (docs/ai-assist.md)
|--------------------------------------------------------------------------
|
| Two wire formats over `fetch`, with no provider SDK: `openai_compatible`
| (OpenAI Chat Completions at any base URL) and `anthropic` (the Messages
| API). Redirects are never followed, every request has a timeout, and the
| API key is removed from any error text before it is shown.
|
*/

/**
 * A provider call failed. The message is safe to show an agent or admin: the
 * provider's own error text (trimmed), or a plain description of a timeout or
 * unreadable answer. It never contains the API key.
 */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null
  ) {
    super(message)
    this.name = 'AiProviderError'
  }
}

/** What a provider returned for one completion. */
export interface AiResult {
  text: string
  inputTokens: number | null
  outputTokens: number | null
  model: string | null
}

/** Where a request goes and with which key: a saved connection, or the admin's unsaved form. */
export interface AiTarget {
  driver: string
  baseUrl: string
  model: string
  apiKey: string
}

export interface AiDriver {
  complete(
    target: AiTarget,
    system: string,
    user: string,
    maxTokens: number,
    temperature: number
  ): Promise<AiResult>
  models(target: AiTarget): Promise<string[]>
}

/**
 * The `fetch` the drivers call. Tests replace it to fake the provider; it is
 * never the request a test client makes to the application.
 */
export const aiHttp: { fetch: typeof fetch } = {
  fetch: (input, init) => fetch(input, init),
}

/**
 * Models that refuse a `temperature` (reasoning models, the newest Claude
 * models). After one refusal the connection's model is remembered for a day
 * in this process, so later requests skip the parameter instead of failing
 * first.
 */
const noTemperature = new Map<string, number>()
const DAY_MS = 86_400_000

/** Forgets the models remembered as refusing a temperature (tests). */
export function forgetTemperatureRefusals(): void {
  noTemperature.clear()
}

interface ProviderResponse {
  status: number
  ok: boolean
  body: string
  json: any
}

abstract class HttpDriver implements AiDriver {
  protected readonly maxResponseBytes: number = 8 * 1024 * 1024

  abstract complete(
    target: AiTarget,
    system: string,
    user: string,
    maxTokens: number,
    temperature: number
  ): Promise<AiResult>

  abstract models(target: AiTarget): Promise<string[]>

  /** Headers sent on every request, including authentication. */
  protected abstract headers(target: AiTarget): Record<string, string>

  protected async send(
    target: AiTarget,
    method: 'GET' | 'POST',
    url: string,
    body?: Record<string, unknown>
  ): Promise<ProviderResponse> {
    const timeout = aiTimeoutSeconds()
    let response: Response
    try {
      response = await aiHttp.fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          ...this.headers(target),
        },
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout * 1000),
      })
    } catch (error: any) {
      const name = error?.name ?? ''
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new AiProviderError(`The provider did not answer within ${timeout} seconds.`)
      }
      const detail = error?.cause?.message ?? error?.message ?? String(error)
      throw new AiProviderError(this.clean(target, `Could not connect to the provider: ${detail}`))
    }

    let text = ''
    try {
      text = await readProviderBody(response, this.maxResponseBytes)
    } catch (error) {
      if (error instanceof AiProviderError) throw error
      text = ''
    }
    let json: any = null
    try {
      json = text === '' ? null : JSON.parse(text)
    } catch {
      json = null
    }

    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      body: text,
      json,
    }
  }

  /** The provider's own error text, or a plain description of the status. */
  protected errorMessage(target: AiTarget, response: ProviderResponse): string {
    const json = response.json
    if (json && typeof json === 'object') {
      const first = Array.isArray(json) && json[0] && typeof json[0] === 'object' ? json[0] : json
      const candidates = [
        first?.error?.message,
        first?.error,
        first?.message,
        first?.detail,
        Array.isArray(first?.detail) ? first.detail[0]?.msg : undefined,
      ]
      for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') {
          return this.clean(target, `The provider answered ${response.status}: ${candidate.trim()}`)
        }
      }
    }

    switch (response.status) {
      case 401:
      case 403:
        return `The provider refused the API key (${response.status}).`
      case 404:
        return 'The provider answered 404. Check the base URL and the model name.'
      case 429:
        return 'The provider is rate limiting this key (429). Try again shortly.'
      default:
        return `The provider answered ${response.status}.`
    }
  }

  /** Shortens provider text and makes sure the key can never be echoed back. */
  protected clean(target: AiTarget, message: string): string {
    let text = message
    if (target.apiKey !== '') text = text.split(target.apiKey).join('[api key]')
    text = text.replace(/\s+/gu, ' ')
    const chars = [...text]
    return chars.length > 300 ? chars.slice(0, 300).join('') + '...' : text
  }

  protected failure(target: AiTarget, response: ProviderResponse): AiProviderError {
    return new AiProviderError(this.errorMessage(target, response), response.status)
  }

  protected temperatureUnsupported(target: AiTarget): boolean {
    const until = noTemperature.get(this.temperatureKey(target))
    if (until === undefined) return false
    if (until < Date.now()) {
      noTemperature.delete(this.temperatureKey(target))
      return false
    }
    return true
  }

  protected rememberTemperatureUnsupported(target: AiTarget): void {
    noTemperature.set(this.temperatureKey(target), Date.now() + DAY_MS)
  }

  protected refusesTemperature(response: ProviderResponse): boolean {
    return response.status === 400 && response.body.toLowerCase().includes('temperature')
  }

  private temperatureKey(target: AiTarget): string {
    return createHash('sha1')
      .update(`${target.driver}|${target.baseUrl}|${target.model}`)
      .digest('hex')
  }

  /** Model ids, unique, in natural case-insensitive order. */
  protected modelIds(data: unknown): string[] {
    const ids = new Set<string>()
    for (const model of Array.isArray(data) ? data : []) {
      const id = model && typeof model === 'object' ? (model as any).id : null
      if (typeof id === 'string' && id !== '') ids.add(id)
    }
    return [...ids].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    )
  }

  protected host(target: AiTarget): string {
    try {
      return new URL(target.baseUrl).hostname.toLowerCase()
    } catch {
      return ''
    }
  }
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.trunc(value)
    : typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
      ? Math.trunc(Number(value))
      : null
}

const TOKEN_LIMIT_MESSAGE =
  'The model used up the output token limit before answering. Raise "Max output tokens" in AI assist settings.'

/**
 * The OpenAI Chat Completions wire format at any base URL: OpenAI, OpenRouter,
 * Gemini's OpenAI endpoint, Mistral, Groq, DeepSeek, xAI, Azure OpenAI, and
 * local servers (Ollama, LM Studio) that need no key.
 */
export class OpenAiCompatibleDriver extends HttpDriver {
  async complete(
    target: AiTarget,
    system: string,
    user: string,
    maxTokens: number,
    temperature: number
  ): Promise<AiResult> {
    const url = this.url(target, 'chat/completions')
    let tokensParameter =
      this.host(target) === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens'
    let withTemperature = !this.temperatureUnsupported(target)
    let swappedTokens = false
    let response: ProviderResponse | null = null

    // At most one retry for each parameter a model may refuse.
    for (let attempt = 0; attempt < 3; attempt++) {
      const body: Record<string, unknown> = {
        model: target.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        [tokensParameter]: maxTokens,
      }
      if (withTemperature) body.temperature = temperature

      response = await this.send(target, 'POST', url, body)

      if (response.ok) return this.result(target, response.json)

      if (withTemperature && this.refusesTemperature(response)) {
        withTemperature = false
        this.rememberTemperatureUnsupported(target)
        continue
      }

      if (
        !swappedTokens &&
        response.status === 400 &&
        response.body.includes('max_completion_tokens')
      ) {
        tokensParameter = tokensParameter === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens'
        swappedTokens = true
        continue
      }

      throw this.failure(target, response)
    }

    throw this.failure(target, response!)
  }

  async models(target: AiTarget): Promise<string[]> {
    const response = await this.send(target, 'GET', this.url(target, 'models'))
    if (!response.ok) throw this.failure(target, response)
    return this.modelIds(response.json?.data ?? response.json?.models)
  }

  protected headers(target: AiTarget): Record<string, string> {
    const headers: Record<string, string> = {}

    if (target.apiKey !== '') {
      headers['Authorization'] = `Bearer ${target.apiKey}`
      // Azure OpenAI authenticates with api-key instead.
      if (this.host(target).includes('.openai.azure.com')) headers['api-key'] = target.apiKey
    }

    // OpenRouter attributes requests to the app that sends them.
    if (this.host(target) === 'openrouter.ai') {
      const config = getConfig()
      const url = String(config.appUrl ?? '')
      if (url !== '') headers['HTTP-Referer'] = url
      headers['X-Title'] = String(config.appName || 'Escalated')
    }

    return headers
  }

  private result(target: AiTarget, json: any): AiResult {
    const message = json?.choices?.[0]?.message
    let content = message?.content
    if (Array.isArray(content)) {
      content = content
        .map((part: any) =>
          part && typeof part === 'object'
            ? String(part.text ?? '')
            : typeof part === 'string'
              ? part
              : ''
        )
        .join('')
    }

    const text = String(content ?? '').trim()

    if (text === '') {
      const refusal = message?.refusal
      if (typeof refusal === 'string' && refusal !== '') {
        throw new AiProviderError(this.clean(target, `The model declined: ${refusal}`))
      }
      if (json?.choices?.[0]?.finish_reason === 'length') {
        throw new AiProviderError(TOKEN_LIMIT_MESSAGE)
      }
      throw new AiProviderError('The provider returned an empty answer.')
    }

    return {
      text,
      inputTokens: integer(json?.usage?.prompt_tokens),
      outputTokens: integer(json?.usage?.completion_tokens),
      model: typeof json?.model === 'string' ? json.model : null,
    }
  }

  private url(target: AiTarget, path: string): string {
    return `${target.baseUrl.replace(/\/+$/, '')}/${path}`
  }
}

/**
 * Anthropic's native Messages API (https://api.anthropic.com, version
 * 2023-06-01). A base URL with or without the trailing /v1 both work.
 */
export class AnthropicDriver extends HttpDriver {
  static readonly VERSION = '2023-06-01'
  static readonly DEFAULT_BASE_URL = 'https://api.anthropic.com'

  async complete(
    target: AiTarget,
    system: string,
    user: string,
    maxTokens: number,
    temperature: number
  ): Promise<AiResult> {
    const url = this.url(target, 'messages')
    let withTemperature = !this.temperatureUnsupported(target)
    let response: ProviderResponse | null = null

    for (let attempt = 0; attempt < 2; attempt++) {
      const body: Record<string, unknown> = {
        model: target.model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: user }],
      }
      if (withTemperature) body.temperature = temperature

      response = await this.send(target, 'POST', url, body)

      if (response.ok) return this.result(response.json)

      if (withTemperature && this.refusesTemperature(response)) {
        withTemperature = false
        this.rememberTemperatureUnsupported(target)
        continue
      }

      throw this.failure(target, response)
    }

    throw this.failure(target, response!)
  }

  async models(target: AiTarget): Promise<string[]> {
    const response = await this.send(target, 'GET', `${this.url(target, 'models')}?limit=1000`)
    if (!response.ok) throw this.failure(target, response)
    return this.modelIds(response.json?.data)
  }

  protected headers(target: AiTarget): Record<string, string> {
    const headers: Record<string, string> = { 'anthropic-version': AnthropicDriver.VERSION }
    if (target.apiKey !== '') headers['x-api-key'] = target.apiKey
    return headers
  }

  private result(json: any): AiResult {
    // Thinking blocks and any other non-text blocks are skipped.
    const blocks = Array.isArray(json?.content) ? json.content : []
    const text = blocks
      .filter((block: any) => block && typeof block === 'object' && block.type === 'text')
      .map((block: any) => String(block.text ?? ''))
      .join('')
      .trim()

    if (text === '') {
      throw new AiProviderError(
        json?.stop_reason === 'refusal'
          ? 'The model declined to answer this request.'
          : json?.stop_reason === 'max_tokens'
            ? TOKEN_LIMIT_MESSAGE
            : 'The provider returned an empty answer.'
      )
    }

    return {
      text,
      inputTokens: integer(json?.usage?.input_tokens),
      outputTokens: integer(json?.usage?.output_tokens),
      model: typeof json?.model === 'string' ? json.model : null,
    }
  }

  private url(target: AiTarget, path: string): string {
    const base = (target.baseUrl || AnthropicDriver.DEFAULT_BASE_URL).replace(/\/+$/, '')
    return `${base.endsWith('/v1') ? base : `${base}/v1`}/${path}`
  }
}

/** The driver for a connection's driver name. */
async function readProviderBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel()
        throw new AiProviderError('The provider response exceeded the size limit.')
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

export function aiDriverFor(driver: string): AiDriver {
  if (driver === AI_DRIVER_OPENAI_COMPATIBLE) return new OpenAiCompatibleDriver()
  if (driver === AI_DRIVER_ANTHROPIC) return new AnthropicDriver()
  throw new Error(`Unknown AI driver [${driver}].`)
}
