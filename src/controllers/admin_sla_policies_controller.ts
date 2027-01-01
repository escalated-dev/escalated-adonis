import type { HttpContext } from '@adonisjs/core/http'
import SlaPolicy from '../models/sla_policy.js'
import { getConfig } from '../helpers/config.js'
import { getRenderer } from '../rendering/renderer.js'
import { redirectToRoute } from '../support/routing.js'
import { t } from '../support/i18n.js'
import { formRecord } from '../support/form_record.js'
import { scheduleOptions, scheduleReference } from '../support/business_schedule_reference.js'
import { flashFormErrors } from '../support/form_errors.js'

export default class AdminSlaPoliciesController {
  async index(ctx: HttpContext) {
    const policies = await SlaPolicy.query().withCount('tickets')
    return getRenderer().render(ctx, 'Escalated/Admin/SlaPolicies/Index', { policies })
  }

  async create(ctx: HttpContext) {
    const config = getConfig()
    return getRenderer().render(ctx, 'Escalated/Admin/SlaPolicies/Form', {
      priorities: config.priorities,
      schedules: await scheduleOptions(),
    })
  }

  async store({ request, response, session }: HttpContext) {
    const data = request.only([
      'name',
      'description',
      'is_default',
      'first_response_hours',
      'resolution_hours',
      'business_hours_only',
      'is_active',
    ])

    const schedule = await scheduleReference(request.all())
    if ('errors' in schedule) {
      flashFormErrors(session, schedule.errors)
      return response.redirect().back()
    }
    await SlaPolicy.create({
      name: data.name,
      description: data.description || null,
      isDefault: data.is_default || false,
      firstResponseHours: data.first_response_hours,
      resolutionHours: data.resolution_hours,
      businessHoursOnly: data.business_hours_only || false,
      isActive: data.is_active !== false,
      ...schedule,
    })

    session.flash('success', t('admin.sla_policy_created'))
    return redirectToRoute(response, 'escalated.admin.sla-policies.index')
  }

  async edit(ctx: HttpContext) {
    const config = getConfig()
    const policy = await SlaPolicy.findOrFail(ctx.params.id)
    return getRenderer().render(ctx, 'Escalated/Admin/SlaPolicies/Form', {
      policy: formRecord(policy),
      priorities: config.priorities,
      schedules: await scheduleOptions(),
    })
  }

  async update({ params, request, response, session }: HttpContext) {
    const policy = await SlaPolicy.findOrFail(params.id)
    const data = request.only([
      'name',
      'description',
      'is_default',
      'first_response_hours',
      'resolution_hours',
      'business_hours_only',
      'is_active',
    ])

    const schedule = await scheduleReference(request.all())
    if ('errors' in schedule) {
      flashFormErrors(session, schedule.errors)
      return response.redirect().back()
    }
    policy.merge({
      name: data.name,
      description: data.description || null,
      isDefault: data.is_default || false,
      firstResponseHours: data.first_response_hours,
      resolutionHours: data.resolution_hours,
      businessHoursOnly: data.business_hours_only || false,
      isActive: data.is_active !== false,
      ...schedule,
    })
    await policy.save()

    session.flash('success', t('admin.sla_policy_updated'))
    return redirectToRoute(response, 'escalated.admin.sla-policies.index')
  }

  async destroy({ params, response, session }: HttpContext) {
    const policy = await SlaPolicy.findOrFail(params.id)
    await policy.delete()
    session.flash('success', t('admin.sla_policy_deleted'))
    return redirectToRoute(response, 'escalated.admin.sla-policies.index')
  }
}
