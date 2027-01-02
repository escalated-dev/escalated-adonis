import type { HttpContext } from '@adonisjs/core/http'
import type Ticket from '../models/ticket.js'
import SatisfactionRating from '../models/satisfaction_rating.js'
import { t } from '../support/i18n.js'
import { redirectToRoute } from '../support/routing.js'
import { requireAuthUser } from '../support/auth_user.js'
import { flashFormErrors } from '../support/form_errors.js'
import { ratingValue, textOrNull } from '../support/request_fields.js'

export default class SatisfactionRatingController {
  /**
   * POST /support/:ticket/rate — Rate a resolved/closed ticket (authenticated)
   */
  async store(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const user = requireAuthUser(ctx.auth)
    const { rating, comment } = ctx.request.only(['rating', 'comment'])

    // A ticket takes one rating, so only its requester may give it -- the same
    // check the other customer ticket actions make.
    if (
      ticket.requesterType !== user.constructor.name ||
      String(ticket.requesterId) !== String(user.id)
    ) {
      return ctx.response.forbidden({ error: t('rating.not_your_ticket') })
    }

    if (!['resolved', 'closed'].includes(ticket.status)) {
      ctx.session.flash('error', t('rating.only_resolved_closed'))
      return ctx.response.redirect().back()
    }

    const value = ratingValue(rating)
    if (value === null) {
      flashFormErrors(ctx.session, { rating: 'The rating must be between 1 and 5.' })
      return ctx.response.redirect().back()
    }

    const existing = await SatisfactionRating.query().where('ticket_id', ticket.id).first()
    if (existing) {
      ctx.session.flash('error', t('rating.already_rated'))
      return ctx.response.redirect().back()
    }

    await SatisfactionRating.create({
      ticketId: ticket.id,
      rating: value,
      comment: textOrNull(comment),
      ratedByType: user.constructor.name,
      ratedById: user.id,
    })

    ctx.session.flash('success', t('rating.thank_you'))
    return ctx.response.redirect().back()
  }

  /**
   * POST /support/guest/:token/rate — Rate a ticket as guest. Goes to the ticket by its
   * token: that page sends no referrer to go back to.
   */
  async storeGuest({ params, request, response, session }: HttpContext) {
    const { privateResponse, ticketForToken } = await import('../support/guest_access.js')
    const ticket = await ticketForToken(params.token)
    if (!ticket) return response.notFound()
    privateResponse(response)

    const { rating, comment } = request.only(['rating', 'comment'])

    if (!['resolved', 'closed'].includes(ticket.status)) {
      session.flash('error', t('rating.only_resolved_closed'))
      return redirectToRoute(response, 'escalated.guest.tickets.show', { token: params.token })
    }

    const value = ratingValue(rating)
    if (value === null) {
      flashFormErrors(session, { rating: 'The rating must be between 1 and 5.' })
      return redirectToRoute(response, 'escalated.guest.tickets.show', { token: params.token })
    }

    const existing = await SatisfactionRating.query().where('ticket_id', ticket.id).first()
    if (existing) {
      session.flash('error', t('rating.already_rated'))
      return redirectToRoute(response, 'escalated.guest.tickets.show', { token: params.token })
    }

    await SatisfactionRating.create({
      ticketId: ticket.id,
      rating: value,
      comment: textOrNull(comment),
      ratedByType: null,
      ratedById: null,
    })

    session.flash('success', t('rating.thank_you'))
    return redirectToRoute(response, 'escalated.guest.tickets.show', { token: params.token })
  }
}
