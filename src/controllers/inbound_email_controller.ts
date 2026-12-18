import { readStoredSes } from '../services/email/ses_storage.js'
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import InboundEmailService from '../services/inbound_email_service.js'
import { getConfig } from '../helpers/config.js'
import {
  agentRepliesEnabled,
  inboundEmailEnabled,
  inboundReplySecret,
  mailgunSigningKey,
  postmarkInboundToken,
  sesTopicArn,
} from '../support/inbound_email_settings.js'
import type { InboundMessage } from '../types.js'
import { t } from '../support/i18n.js'
import { headersFromPairs, recipientAddresses } from '../services/email/inbound_headers.js'
import { isAgentReplyTo } from '../services/email/message_id_util.js'
import {
  fromOrderedHeaders,
  fromSesReceipt,
  SOURCE_SES,
} from '../services/email/sender_authentication.js'
import { confirmSnsSubscription, isSnsUrl, verifySnsSignature } from '../support/sns_signature.js'

const SNS_MESSAGE_TYPES = ['SubscriptionConfirmation', 'Notification', 'UnsubscribeConfirmation']

/** SNS envelopes already read from a request, so the raw body is parsed once. */
const snsEnvelopes = new WeakMap<object, Record<string, any> | null>()

let warnedSignatureCheckOff = false

export default class InboundEmailController {
  protected service = new InboundEmailService()

  /**
   * POST /support/inbound/:adapter — Handle inbound email webhook
   */
  async webhook({ params, request, response }: HttpContext) {
    // Verify inbound email is enabled (the saved setting, else config)
    if (!(await inboundEmailEnabled())) {
      return response.notFound({ error: t('inbound.disabled') })
    }

    const adapter = params.adapter as string

    // Verify the request based on adapter
    if (!(await this.verifyRequest(adapter, request))) {
      return response.forbidden({ error: t('inbound.invalid_signature') })
    }

    try {
      if (adapter === 'ses') await this.confirmSesSubscription(request)
      const message = this.parseRequest(adapter, request)
      if (adapter === 'ses') {
        const envelope = this.snsEnvelope(request)
        await this.loadSesContent(message, envelope)
        await this.confirmSesVerdicts(message, envelope)
      }
      const inboundEmail = await this.service.process(message, adapter)

      return response.json({
        status: 'ok',
        id: inboundEmail.id,
      })
    } catch (error: any) {
      return response.internalServerError({ error: t('inbound.processing_failed') })
    }
  }

  /**
   * Verify the inbound email request based on adapter. The keys are the ones
   * saved in Admin > Settings, else `config.inboundEmail`.
   */
  protected async verifyRequest(adapter: string, request: any): Promise<boolean> {
    switch (adapter) {
      case 'mailgun': {
        const signingKey = await mailgunSigningKey()
        if (!signingKey) {
          console.warn(
            '[Escalated] Mailgun signing key not configured — rejecting inbound webhook.'
          )
          return false
        }

        const timestamp = request.input('timestamp')
        const token = request.input('token')
        const signature = request.input('signature')
        if (!timestamp || !token || !signature) return false

        // Reject timestamps older than 5 minutes (replay protection)
        const now = Math.floor(Date.now() / 1000)
        if (Math.abs(now - Number(timestamp)) > 300) {
          console.warn('[Escalated] Mailgun webhook timestamp too old — possible replay attack.')
          return false
        }

        const expected = createHmac('sha256', signingKey)
          .update(`${timestamp}${token}`)
          .digest('hex')

        try {
          return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(signature, 'utf8'))
        } catch {
          return false
        }
      }

      case 'postmark': {
        const postmarkToken = await postmarkInboundToken()
        if (!postmarkToken) {
          console.warn(
            '[Escalated] Postmark inbound token not configured — rejecting inbound webhook.'
          )
          return false
        }

        // Check basic auth header for the configured token
        const authHeader = request.header('authorization') || ''
        const basicMatch = authHeader.match(/^Basic\s+(.+)$/i)
        if (basicMatch) {
          const decoded = Buffer.from(basicMatch[1], 'base64').toString()
          const [, password] = decoded.split(':')
          if (password === postmarkToken) return true
        }

        return false
      }

      case 'ses': {
        const topicArn = await sesTopicArn()
        if (!topicArn) {
          console.warn('[Escalated] SES Topic ARN not configured — rejecting inbound webhook.')
          return false
        }

        const body = this.snsEnvelope(request)
        if (!body) return false

        // Verify TopicArn matches
        if (body.TopicArn !== topicArn) return false

        // Validate SNS message type
        if (!SNS_MESSAGE_TYPES.includes(body.Type)) return false

        if (getConfig().inboundEmail?.ses?.verifySignature === false) {
          // Opt-out (not recommended): only the SigningCertURL host is checked,
          // as before signatures were verified, so anyone who knows the topic
          // ARN can post mail.
          if (!warnedSignatureCheckOff) {
            warnedSignatureCheckOff = true
            console.warn(
              '[Escalated] inboundEmail.ses.verifySignature is false: SES webhook SNS signatures are not checked.'
            )
          }
          const certUrl = body.SigningCertURL || body.SigningCertUrl
          if (certUrl && !isSnsUrl(certUrl)) {
            console.warn('[Escalated] SES webhook has invalid SigningCertURL — rejecting.')
            return false
          }
          return true
        }

        // Every SNS message (notification, subscription and unsubscribe
        // confirmation) must be signed by AWS.
        if (!(await verifySnsSignature(body))) {
          console.warn('[Escalated] SES webhook SNS signature did not verify — rejecting.')
          return false
        }

        return true
      }

      default:
        return false
    }
  }

  /**
   * Parse the inbound email request into a normalized InboundMessage.
   */
  protected parseRequest(adapter: string, request: any): InboundMessage {
    switch (adapter) {
      case 'mailgun':
        return this.parseMailgun(request)
      case 'postmark':
        return this.parsePostmark(request)
      case 'ses':
        return this.parseSes(request)
      default:
        throw new Error(`Unknown adapter: ${adapter}`)
    }
  }

  protected parseMailgun(request: any): InboundMessage {
    const pairs = this.mailgunHeaderPairs(request.input('message-headers'))
    return {
      messageId: request.input('Message-Id') || request.input('message-id'),
      fromEmail: request.input('sender') || request.input('from', ''),
      fromName: undefined,
      toEmail: request.input('recipient') || request.input('to', ''),
      subject: request.input('subject', ''),
      bodyText: request.input('body-plain') || request.input('stripped-text'),
      bodyHtml: request.input('body-html') || request.input('stripped-html'),
      inReplyTo: request.input('In-Reply-To'),
      references: request.input('References'),
      rawHeaders: headersFromPairs(pairs),
      attachments: [],
      // The first Authentication-Results in message-headers, which Mailgun
      // sends in message order, top first. Only that one is read: later ones
      // arrived with the message. It counts only from a trusted authserv-id.
      authentication: fromOrderedHeaders(pairs),
    }
  }

  /** Mailgun's `message-headers`: a JSON list of [name, value] pairs. */
  protected mailgunHeaderPairs(value: unknown): Array<[string, string]> {
    let parsed: unknown = value
    if (typeof value === 'string') {
      try {
        parsed = JSON.parse(value)
      } catch {
        return []
      }
    }
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (pair): pair is [unknown, unknown] =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          ['string', 'number'].includes(typeof pair[0]) &&
          ['string', 'number'].includes(typeof pair[1])
      )
      .map(([name, headerValue]) => [String(name), String(headerValue)])
  }

  protected parsePostmark(request: any): InboundMessage {
    const body = request.body()
    const pairs: Array<[string, string]> = (Array.isArray(body.Headers) ? body.Headers : [])
      .filter(
        (header: any) => header && typeof header.Name === 'string' && header.Value !== undefined
      )
      .map((header: any) => [header.Name, String(header.Value ?? '')])
    return {
      messageId: body.MessageID,
      fromEmail: body.FromFull?.Email || body.From || '',
      fromName: body.FromFull?.Name,
      toEmail: body.ToFull?.[0]?.Email || body.To || '',
      subject: body.Subject || '',
      bodyText: body.TextBody,
      bodyHtml: body.HtmlBody,
      inReplyTo: body.Headers?.find((h: any) => h.Name === 'In-Reply-To')?.Value,
      references: body.Headers?.find((h: any) => h.Name === 'References')?.Value,
      rawHeaders: headersFromPairs(pairs),
      attachments: (body.Attachments || []).map((a: any) => ({
        filename: a.Name,
        contentType: a.ContentType,
        content: Buffer.from(a.Content, 'base64'),
        size: a.ContentLength,
      })),
      // The first Authentication-Results in Postmark's Headers list, which
      // is in message order, top first. It counts only from a trusted
      // authserv-id.
      authentication: fromOrderedHeaders(pairs),
    }
  }

  /**
   * The SNS envelope of an SES request. SNS posts it as `text/plain`, which
   * the body parser keeps as the raw body, so that is read when the parsed
   * body is not an SNS message (a host that maps text/plain to JSON, or a
   * JSON post, fills the parsed body instead). Null when neither is one.
   */
  protected snsEnvelope(request: any): Record<string, any> | null {
    if (request && typeof request === 'object' && snsEnvelopes.has(request)) {
      return snsEnvelopes.get(request) ?? null
    }

    let envelope: Record<string, any> | null = null
    const body = typeof request?.body === 'function' ? request.body() : null
    if (body && typeof body === 'object' && !Array.isArray(body) && body.Type !== undefined) {
      envelope = body
    } else {
      const raw = typeof request?.raw === 'function' ? request.raw() : null
      if (typeof raw === 'string' && raw.trim() !== '') {
        try {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) envelope = parsed
        } catch {
          envelope = null
        }
      }
    }

    if (request && typeof request === 'object') snsEnvelopes.set(request, envelope)
    return envelope
  }

  /**
   * A verified SubscriptionConfirmation is confirmed by visiting its
   * SubscribeURL (an Amazon SNS URL only), as escalated-laravel does. Not
   * while the signature check is switched off: an unverified message must
   * not make the server call out.
   */
  protected async confirmSesSubscription(request: any): Promise<void> {
    const envelope = this.snsEnvelope(request)
    if (envelope?.Type !== 'SubscriptionConfirmation') return
    if (getConfig().inboundEmail?.ses?.verifySignature === false) {
      console.warn(
        '[Escalated] SNS subscription not confirmed automatically while inboundEmail.ses.verifySignature is false; confirm it in the AWS console.'
      )
      return
    }
    await confirmSnsSubscription(envelope)
  }

  private async loadSesContent(message: InboundMessage, envelope: Record<string, any> | null) {
    if (envelope?.Type !== 'Notification' || !envelope.Message) return
    const payload = JSON.parse(envelope.Message)
    const action = payload.receipt?.action
    if (payload.content && typeof payload.content !== 'string') return
    const verified = getConfig().inboundEmail?.ses?.verifySignature !== false
    const raw = payload.content
      ? Buffer.from(payload.content, action?.encoding === 'BASE64' ? 'base64' : 'utf8')
      : await readStoredSes(action, verified)
    if (!raw) return
    // Keep sender, threading and authentication metadata from the signed notification.
    const { default: PostalMime } = await import('postal-mime')
    const mail = await PostalMime.parse(raw)
    message.bodyText = mail.text
    message.bodyHtml = mail.html
    message.attachments = mail.attachments.map((file) => {
      const content =
        typeof file.content === 'string'
          ? Buffer.from(file.content)
          : Buffer.from(new Uint8Array(file.content))
      return {
        filename: file.filename || 'attachment',
        contentType: file.mimeType,
        content,
        size: content.length,
      }
    })
  }

  protected parseSes(request: any): InboundMessage {
    const body = this.snsEnvelope(request) ?? {}

    // SNS subscription and unsubscribe confirmations carry no mail. They are
    // logged and marked processed (InboundEmailService skips this sender).
    if (body.Type === 'SubscriptionConfirmation' || body.Type === 'UnsubscribeConfirmation') {
      return {
        fromEmail: 'sns-confirmation@amazonaws.com',
        toEmail: '',
        subject:
          body.Type === 'SubscriptionConfirmation'
            ? 'SNS Subscription Confirmation'
            : 'SNS Unsubscribe Confirmation',
        attachments: [],
      }
    }

    const message = body.Message ? JSON.parse(body.Message) : body
    const mail = message.mail || {}
    const content = message.content || {}
    const pairs: Array<[string, string]> = (Array.isArray(mail.headers) ? mail.headers : [])
      .filter((header: any) => header && typeof header.name === 'string')
      .map((header: any) => [header.name, String(header.value ?? '')])

    return {
      messageId: mail.messageId,
      fromEmail: mail.source || mail.commonHeaders?.from?.[0] || '',
      fromName: undefined,
      toEmail: mail.destination?.[0] || '',
      subject: mail.commonHeaders?.subject || '',
      bodyText: content.textBody,
      bodyHtml: content.htmlBody,
      rawHeaders: headersFromPairs(pairs),
      attachments: [],
      // The receipt verdicts (receipt.spfVerdict / dkimVerdict / dmarcVerdict).
      // Any Authentication-Results header inside the message is not read.
      // They are kept only once the SNS signature checks out (confirmSesVerdicts).
      authentication: fromSesReceipt(
        message.receipt,
        typeof mail.source === 'string' ? mail.source : null,
        pairs.filter(([name]) => name.toLowerCase() === 'dkim-signature').map(([, value]) => value)
      ),
    }
  }

  /**
   * SES verdicts count for an agent's emailed reply only when the SNS
   * notification carrying them is signed by AWS, so they are checked here for
   * a message to an agent reply address while agent replies are on. When the
   * signature does not verify the verdicts are dropped, and such a reply is
   * rejected as not authenticated. Every other SES message is handled as
   * before and the verdicts, unchecked, are not kept.
   *
   * verifyRequest() has already rejected any SES request whose signature does
   * not verify, unless `inboundEmail.ses.verifySignature` is false. The check
   * is repeated here (the certificate is cached) so that an agent's reply is
   * never trusted on unsigned verdicts while that switch is off.
   */
  protected async confirmSesVerdicts(message: InboundMessage, envelope: unknown): Promise<void> {
    const authentication = message.authentication
    if (!authentication || authentication.source !== SOURCE_SES) return

    const forAgent =
      inboundReplySecret() !== '' &&
      recipientAddresses(message).some((address) => isAgentReplyTo(address)) &&
      (await agentRepliesEnabled())

    if (!forAgent) {
      message.authentication = null
      return
    }

    if (!(await verifySnsSignature(envelope))) {
      console.warn(
        '[Escalated] SES notification signature did not verify; its sender checks are ignored.'
      )
      message.authentication = {
        ...authentication,
        spf: null,
        dkim: null,
        dkimDomains: [],
        dmarc: null,
      }
    }
  }
}
