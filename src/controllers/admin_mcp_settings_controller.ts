import type { HttpContext } from '@adonisjs/core/http'
import EscalatedSetting from '../models/escalated_setting.js'
import { getRenderer } from '../rendering/renderer.js'
import {
  MCP_SETTING_KEYS,
  mcpConnectUrl,
  mcpEndpointUrl,
  mcpSettings,
  requestOrigin,
} from '../support/mcp_settings.js'
import { adminBasePath } from '../support/embed.js'
import { flashFormErrors } from '../support/form_errors.js'

/** Laravel's `boolean` rule: true, false, 1, 0, "1", "0" (and "true"/"false"). */
function toBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === '1' || value === 'true') return true
  if (value === false || value === 0 || value === '0' || value === 'false') return false
  return undefined
}

/** Admin > Settings > MCP server: whether agents may connect AI assistants, and what those may do. */
export default class AdminMcpSettingsController {
  /** GET {admin}/settings/mcp */
  async index(ctx: HttpContext) {
    const origin = requestOrigin(ctx)
    return getRenderer().render(ctx, 'Escalated/Admin/Settings/Mcp', {
      settings: await mcpSettings(),
      mcp_url: mcpEndpointUrl(origin),
      connect_url: mcpConnectUrl(origin),
      update_url: `${origin}${adminBasePath()}/settings/mcp`,
    })
  }

  /** POST {admin}/settings/mcp: all three booleans. */
  async update({ request, response, session }: HttpContext) {
    const errors: Record<string, string> = {}
    const values: Record<string, boolean> = {}

    for (const key of MCP_SETTING_KEYS) {
      const raw = request.input(key)
      const parsed = toBoolean(raw)
      if (raw === undefined || raw === null || raw === '') {
        errors[key] = `The ${key} field is required.`
      } else if (parsed === undefined) {
        errors[key] = `The ${key} field must be true or false.`
      } else {
        values[key] = parsed
      }
    }

    if (Object.keys(errors).length > 0) {
      flashFormErrors(session, errors)
      return response.redirect().back()
    }

    for (const [key, value] of Object.entries(values)) {
      await EscalatedSetting.set(key, value ? '1' : '0')
    }

    session.flash('success', 'MCP settings updated.')
    return response.redirect().back()
  }
}
