import { createVerify } from 'node:crypto'

/*
|--------------------------------------------------------------------------
| SNS message signatures
|--------------------------------------------------------------------------
|
| SES delivers inbound mail to the webhook through an Amazon SNS topic. The
| topic ARN in a notification is not a secret, so anyone who knows it and the
| endpoint could post a notification with a forged message (and forged SPF,
| DKIM and DMARC verdicts). Every SNS request is therefore checked against
| the certificate AWS publishes at its SigningCertURL (SignatureVersion 1,
| SHA1, or 2, SHA256), as escalated-laravel's SesAdapter does.
|
| https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
|
*/

/** Fetches the PEM certificate (or public key) at an SNS SigningCertURL. */
export type SnsCertificateFetcher = (url: string) => Promise<string>

/** Visits an SNS SubscribeURL, which confirms the subscription. */
export type SnsSubscriptionConfirmer = (url: string) => Promise<void>

const REQUEST_TIMEOUT_MS = 10_000
const MAX_CACHED_CERTIFICATES = 20
const certificates = new Map<string, string>()

async function fetchCertificate(url: string): Promise<string> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`certificate request answered ${response.status}`)
  return response.text()
}

async function visitSubscribeUrl(url: string): Promise<void> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`subscription confirmation answered ${response.status}`)
}

let fetcher: SnsCertificateFetcher = fetchCertificate
let confirmer: SnsSubscriptionConfirmer = visitSubscribeUrl

/** Replace how certificates are fetched (tests), or restore the default with no argument. */
export function setSnsCertificateFetcher(replacement?: SnsCertificateFetcher): void {
  fetcher = replacement ?? fetchCertificate
  certificates.clear()
}

/** Replace how a SubscribeURL is visited (tests), or restore the default with no argument. */
export function setSnsSubscriptionConfirmer(replacement?: SnsSubscriptionConfirmer): void {
  confirmer = replacement ?? visitSubscribeUrl
}

/** An https URL on an Amazon SNS host (sns.<region>.amazonaws.com, or .com.cn). */
export function isSnsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.port === '' &&
      /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname)
    )
  } catch {
    return false
  }
}

/** A SigningCertURL on an Amazon SNS host, over https, naming a .pem file. */
export function isSnsCertificateUrl(value: unknown): value is string {
  return isSnsUrl(value) && new URL(value).pathname.endsWith('.pem')
}

const NOTIFICATION_FIELDS = ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
const SUBSCRIPTION_FIELDS = [
  'Message',
  'MessageId',
  'SubscribeURL',
  'Timestamp',
  'Token',
  'TopicArn',
  'Type',
]

/** The string SNS signed: "Name\nvalue\n" for each field present, in this order. */
export function snsStringToSign(envelope: Record<string, any>): string {
  const fields = envelope.Type === 'Notification' ? NOTIFICATION_FIELDS : SUBSCRIPTION_FIELDS
  return fields
    .filter((field) => envelope[field] !== undefined && envelope[field] !== null)
    .map((field) => `${field}\n${envelope[field]}\n`)
    .join('')
}

/**
 * Whether an SNS envelope carries a valid signature from the certificate at
 * its SigningCertURL. False for anything missing, malformed or unreachable.
 * A fetched certificate is cached by URL.
 */
export async function verifySnsSignature(envelope: unknown): Promise<boolean> {
  if (!envelope || typeof envelope !== 'object') return false
  const body = envelope as Record<string, any>
  const certUrl = body.SigningCertURL ?? body.SigningCertUrl
  if (!isSnsCertificateUrl(certUrl) || typeof body.Signature !== 'string') return false

  const version = String(body.SignatureVersion ?? '1')
  const algorithm = version === '2' ? 'RSA-SHA256' : version === '1' ? 'RSA-SHA1' : null
  if (!algorithm) return false

  try {
    let certificate = certificates.get(certUrl)
    if (certificate === undefined) {
      certificate = await fetcher(certUrl)
      if (certificates.size >= MAX_CACHED_CERTIFICATES) certificates.clear()
      certificates.set(certUrl, certificate)
    }
    const verifier = createVerify(algorithm)
    verifier.update(snsStringToSign(body), 'utf8')
    return verifier.verify(certificate, Buffer.from(body.Signature, 'base64'))
  } catch {
    return false
  }
}

/**
 * Confirm a SubscriptionConfirmation by visiting its SubscribeURL, as
 * escalated-laravel does. Call it only for an envelope whose signature has
 * been verified. The URL must be an https Amazon SNS URL; anything else is
 * not visited. Returns whether the subscription was confirmed.
 */
export async function confirmSnsSubscription(envelope: Record<string, any>): Promise<boolean> {
  const subscribeUrl = envelope.SubscribeURL
  if (!isSnsUrl(subscribeUrl)) {
    console.warn('[Escalated] SNS SubscribeURL is not an Amazon SNS URL; not visited.')
    return false
  }

  try {
    await confirmer(subscribeUrl)
    console.info(`[Escalated] SNS subscription confirmed for ${envelope.TopicArn ?? 'unknown'}.`)
    return true
  } catch (error: any) {
    console.error('[Escalated] SNS subscription confirmation failed:', error?.message ?? error)
    return false
  }
}
