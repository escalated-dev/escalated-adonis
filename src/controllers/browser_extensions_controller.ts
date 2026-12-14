import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import ApiToken from '../models/api_token.js'
import { getRenderer, isUiEnabled } from '../rendering/renderer.js'
import { requireAuthUser } from '../support/auth_user.js'
import { requestOrigin, uiUrl, MCP_TOKEN_KIND } from '../support/mcp_settings.js'
import { passesStaffGate } from '../support/staff_gates.js'
import { resolveUserModel } from '../support/user_model.js'
import { getConfig } from '../helpers/config.js'
import { version } from '../mcp/mcp_server.js'

const codes = 'escalated_extension_codes'
const kind = 'browser_extension'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const staff = async (user: unknown) =>
  (await passesStaffGate('isAgent', user)) || (await passesStaffGate('isAdmin', user))
const agentUrl = (ctx: HttpContext, path: string) => uiUrl(requestOrigin(ctx), 'agent/' + path)

function params(ctx: HttpContext) {
  const {
    redirect_uri: redirectUri,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
    client_name: clientName,
  } = ctx.request.method() === 'GET' ? ctx.request.qs() : ctx.request.body()
  if (
    typeof state !== 'string' ||
    !state ||
    typeof codeChallenge !== 'string' ||
    !/^[-_A-Za-z0-9]{43}$/.test(codeChallenge) ||
    codeChallengeMethod !== 'S256'
  )
    return null
  return {
    redirect_uri: redirectUri,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
    client_name: typeof clientName === 'string' ? [...clientName].slice(0, 64).join('') : '',
  }
}

function finish(ctx: HttpContext, result: { error: string } | { code: string }) {
  const { redirect_uri: redirectUri, state } =
    ctx.request.method() === 'GET' ? ctx.request.qs() : ctx.request.body()
  const query = new URLSearchParams(result)
  if (typeof state === 'string' && state) query.set('state', state)
  const target = redirectUri + '?' + query.toString()
  if (ctx.request.header('x-inertia'))
    return ctx.response.header('X-Inertia-Location', target).status(409).send('')
  return ctx.response.status(302).header('Location', target).send('')
}

async function currentToken(ctx: HttpContext) {
  const value = ctx.request.header('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
  if (!value) return null
  const token = await ApiToken.findByPlainText(value)
  if (
    !token ||
    token.kind === MCP_TOKEN_KIND ||
    token.isExpired() ||
    !(await staff(await token.loadTokenable()))
  )
    return null
  return token
}

export default class BrowserExtensionsController {
  async meta(ctx: HttpContext) {
    ctx.response.header('Vary', 'Authorization').header('Cache-Control', 'no-store')
    const enabled = isUiEnabled()
    const features = [
      'tickets.create',
      'tickets.macro',
      'tickets.updated_since',
      'tickets.last_customer_reply_at',
      'tickets.open_filter',
      'macros',
      'canned_responses',
      'auth.revoke',
    ]
    if (enabled) features.push('auth.exchange')
    return ctx.response.json({
      backend: 'adonis',
      api_version: '1.0',
      features,
      connect_url: enabled ? agentUrl(ctx, 'connect-extension') : null,
      web_url_template: agentUrl(ctx, 'tickets/{reference}'),
      ...((await currentToken(ctx)) ? { backend_version: version() } : {}),
    })
  }
  async connect(ctx: HttpContext) {
    const data = params(ctx)
    if (!data) return finish(ctx, { error: 'invalid_request' })
    const origin = new URL(data.redirect_uri).host
    const url = agentUrl(ctx, 'connect-extension')
    return getRenderer().render(ctx, 'Escalated/Agent/ConnectExtension', {
      client_name: data.client_name,
      extension_id: origin.split('.')[0],
      origin_host: origin,
      approve_url: url + '/approve',
      deny_url: url + '/deny',
      params: data,
    })
  }
  async approve(ctx: HttpContext) {
    const data = params(ctx)
    if (!data) return finish(ctx, { error: 'invalid_request' })
    const code = randomBytes(32).toString('hex')
    await db
      .from(codes)
      .where('expires_at', '<', Date.now() - 60000)
      .delete()
    await db.table(codes).insert({
      digest: hash(code),
      user_id: requireAuthUser(ctx.auth).id,
      extension_id: new URL(data.redirect_uri).host.split('.')[0],
      redirect_uri: data.redirect_uri,
      challenge: data.code_challenge,
      client_name: data.client_name,
      expires_at: Date.now() + 60000,
    })
    return finish(ctx, { code })
  }
  async deny(ctx: HttpContext) {
    return finish(ctx, { error: params(ctx) ? 'access_denied' : 'invalid_request' })
  }
  async index(ctx: HttpContext) {
    const tokens = await ApiToken.query()
      .where('kind', kind)
      .where('tokenable_id', String(requireAuthUser(ctx.auth).id))
      .orderBy('id', 'desc')
    return getRenderer().render(ctx, 'Escalated/Agent/BrowserExtensions', {
      revoke_url_template: agentUrl(ctx, 'browser-extensions/__ID__'),
      tokens: tokens.map((token) => ({
        id: token.id,
        name: token.name,
        extension_id: token.extensionId,
        created_at: token.createdAt.toISO(),
        last_used_at: token.lastUsedAt?.toISO() ?? null,
        expires_at: token.expiresAt?.toISO() ?? null,
      })),
    })
  }
  async destroy(ctx: HttpContext) {
    if (!/^\d+$/.test(ctx.params.id)) return ctx.response.notFound()
    const count = await db
      .from('escalated_api_tokens')
      .where('id', ctx.params.id)
      .where('kind', kind)
      .where('tokenable_id', String(requireAuthUser(ctx.auth).id))
      .delete()
    if (!Number(count)) return ctx.response.notFound()
    return ctx.response.redirect().status(303).toPath(agentUrl(ctx, 'browser-extensions'))
  }
  async revoke(ctx: HttpContext) {
    const token = await currentToken(ctx)
    if (!token) return ctx.response.unauthorized({ message: 'Unauthenticated.' })
    await token.delete()
    return ctx.response.noContent()
  }
  async exchange(ctx: HttpContext) {
    if (!isUiEnabled()) return ctx.response.notFound()
    ctx.response.header('Cache-Control', 'no-store')
    const { code, code_verifier: codeVerifier, redirect_uri: redirectUri } = ctx.request.body()
    if ([code, codeVerifier, redirectUri].some((field) => typeof field !== 'string' || !field))
      return ctx.response.unprocessableEntity({
        message: 'A code, verifier and redirect URI are required.',
      })
    const digest = hash(code)
    // Claim before verifying. Returning null commits a failed attempt so a
    // second caller cannot retry the same code with another verifier.
    const result = await db.transaction(async (trx) => {
      const record = () => trx.from(codes).where('digest', digest)
      const claimed = await record().where('used', false).update({ used: true })
      const row = await record().first()
      if (!row) return null
      if (!Number(claimed)) {
        if (row.issued_token_id)
          await trx
            .from('escalated_api_tokens')
            .where('id', row.issued_token_id)
            .where('kind', kind)
            .delete()
        return null
      }
      if (
        Number(row.expires_at) <= Date.now() ||
        row.redirect_uri !== redirectUri ||
        !/^[-A-Za-z0-9._~]{43,128}$/.test(codeVerifier)
      )
        return null
      const challenge = createHash('sha256').update(codeVerifier).digest('base64url')
      if (!timingSafeEqual(Buffer.from(row.challenge), Buffer.from(challenge))) return null
      const User = await resolveUserModel()
      const user = await User.find(row.user_id, { client: trx })
      if (!user || !(await staff(user))) return null
      const token = randomBytes(32).toString('hex')
      const days = getConfig().api?.tokenExpiryDays
      const expiresAt = days ? DateTime.now().plus({ days }) : null
      const saved = await ApiToken.create(
        {
          tokenableId: user.id,
          tokenableType: user.constructor.name,
          kind,
          extensionId: row.extension_id,
          token: hash(token),
          abilities: ['agent'],
          expiresAt,
          name: row.client_name
            ? 'Browser extension (' + row.client_name + ')'
            : 'Browser extension',
        },
        { client: trx }
      )
      await record().update({ issued_token_id: saved.id })
      return {
        token,
        token_type: 'Bearer',
        expires_at: expiresAt?.toISO() ?? null,
        user: { id: user.id, name: user.name ?? user.fullName ?? '', email: user.email },
      }
    })
    return result
      ? ctx.response.json(result)
      : ctx.response.badRequest({ message: 'Invalid or expired code.' })
  }
}
