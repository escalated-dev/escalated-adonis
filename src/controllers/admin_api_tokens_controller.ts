import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import ApiToken from '../models/api_token.js'
import AuditService from '../services/audit_service.js'
import { AUDIT_ACTIONS } from '../support/audit_events.js'
import { getConfig } from '../helpers/config.js'
import { getRenderer } from '../rendering/renderer.js'
import { rolesPermissionsEnabled } from '../support/access_features.js'
import { getAuthUser } from '../support/auth_user.js'
import { userPermissions } from '../support/permissions.js'
import { resolveUserModel } from '../support/user_model.js'

export default class AdminApiTokensController {
  /**
   * GET /support/admin/api-tokens — List all API tokens (Inertia page)
   */
  async index(ctx: HttpContext) {
    const tokens = await ApiToken.query().orderBy('created_at', 'desc')

    const tokenData = await Promise.all(
      tokens.map(async (token) => {
        const owner = await token.loadTokenable()
        return {
          id: token.id,
          name: token.name,
          kind: token.kind,
          extension_id: token.extensionId,
          user_name: owner?.name ?? owner?.fullName ?? null,
          user_email: owner?.email ?? null,
          abilities: token.abilities,
          last_used_at: token.lastUsedAt?.toISO() ?? null,
          last_used_ip: token.lastUsedIp,
          expires_at: token.expiresAt?.toISO() ?? null,
          is_expired: token.isExpired(),
          created_at: token.createdAt.toISO(),
        }
      })
    )

    const users = await this.getAgentUsers()
    const config = getConfig() as any

    return getRenderer().render(ctx, 'Escalated/Admin/ApiTokens/Index', {
      tokens: tokenData,
      users,
      api_enabled: config.api?.enabled ?? false,
    })
  }

  /**
   * POST /support/admin/api-tokens — Create a new API token
   */
  async store(ctx: HttpContext) {
    const {
      name,
      user_id: userId,
      abilities,
      expires_in_days: expiresInDays,
    } = ctx.request.only(['name', 'user_id', 'abilities', 'expires_in_days'])

    if (!name || !userId || !abilities || !Array.isArray(abilities)) {
      ctx.session.flash('error', 'Name, user, and abilities are required.')
      return ctx.response.redirect().back()
    }

    // Load the user model
    const UserModel = await resolveUserModel()
    const user = await UserModel.find(userId)
    const refusal = await this.ownerRefusal(ctx, user)
    if (refusal) {
      ctx.session.flash('error', refusal)
      return ctx.response.redirect().back()
    }

    const expiresAt = expiresInDays ? DateTime.now().plus({ days: Number(expiresInDays) }) : null

    const result = await ApiToken.createToken(user, name, abilities, expiresAt)

    await AuditService.fromContext(ctx, AUDIT_ACTIONS.API_TOKEN_CREATED, {
      auditableType: 'ApiToken',
      auditableId: result.token.id,
      newValues: { name, abilities, user_id: userId, expires_at: expiresAt?.toISO() ?? null },
    })

    ctx.session.flash('success', 'API token created.')
    ctx.session.flash('plain_text_token', result.plainTextToken)
    return ctx.response.redirect().back()
  }

  /**
   * PUT /support/admin/api-tokens/:id — Update a token's name/abilities
   */
  async update(ctx: HttpContext) {
    const token = await ApiToken.findOrFail(ctx.params.id)
    const data = ctx.request.only(['name', 'abilities'])

    if (data.name !== undefined) {
      token.name = data.name
    }
    if (data.abilities !== undefined && Array.isArray(data.abilities)) {
      // Adding abilities is as good as a new token; a rename or fewer abilities
      // needs no check.
      const current = token.abilities ?? []
      const added = data.abilities.some((ability: unknown) => !current.includes(String(ability)))
      if (added && !current.includes('*')) {
        const refusal = await this.ownerRefusal(ctx, await token.loadTokenable())
        if (refusal) {
          ctx.session.flash('error', refusal)
          return ctx.response.redirect().back()
        }
      }
      token.abilities = data.abilities
    }

    await token.save()

    await AuditService.fromContext(ctx, AUDIT_ACTIONS.API_TOKEN_UPDATED, {
      auditableType: 'ApiToken',
      auditableId: token.id,
      newValues: { name: token.name, abilities: token.abilities },
    })

    ctx.session.flash('success', 'Token updated.')
    return ctx.response.redirect().back()
  }

  /**
   * DELETE /support/admin/api-tokens/:id — Revoke (delete) a token
   */
  async destroy(ctx: HttpContext) {
    const token = await ApiToken.findOrFail(ctx.params.id)
    const snapshot = { name: token.name, abilities: token.abilities }
    const tokenId = token.id
    await token.delete()

    await AuditService.fromContext(ctx, AUDIT_ACTIONS.API_TOKEN_REVOKED, {
      auditableType: 'ApiToken',
      auditableId: tokenId,
      oldValues: snapshot,
    })

    ctx.session.flash('success', 'Token revoked.')
    return ctx.response.redirect().back()
  }

  // ---- Private Helpers ----

  /**
   * Why the signed-in admin may not hold a token of this owner, or null when
   * they may. A token acts as its owner, so the owner must be staff and, while
   * roles & permissions is on, hold no permission the admin lacks.
   */
  protected async ownerRefusal(ctx: HttpContext, owner: any): Promise<string | null> {
    if (!owner || !(await this.isStaff(owner))) return 'API tokens can only be given to staff.'
    if (!rolesPermissionsEnabled()) return null

    const own = await userPermissions(getAuthUser((ctx as any).auth)?.id as any)
    const owners = await userPermissions(owner.id)
    return owners.every((slug) => own.includes(slug))
      ? null
      : 'This user has permissions you do not have.'
  }

  protected async isStaff(user: any): Promise<boolean> {
    const authorization = getConfig().authorization
    return (
      (authorization?.isAgent ? await authorization.isAgent(user) : false) ||
      (authorization?.isAdmin ? await authorization.isAdmin(user) : false)
    )
  }

  /**
   * Get all users who pass the agent or admin gate.
   */
  protected async getAgentUsers(): Promise<{ id: number; name: string; email: string }[]> {
    try {
      const UserModel = await resolveUserModel()
      const users = await UserModel.all()

      const agents: { id: number; name: string; email: string }[] = []
      for (const user of users) {
        if (await this.isStaff(user)) {
          agents.push({
            id: user.id,
            name: user.name ?? user.fullName ?? '',
            email: user.email ?? '',
          })
        }
      }
      return agents
    } catch {
      return []
    }
  }
}
