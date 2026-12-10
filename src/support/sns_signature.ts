import { createVerify } from 'node:crypto'

/*
|--------------------------------------------------------------------------
| SNS message signatures
|--------------------------------------------------------------------------
|
| The SES inbound webhook checks a notification's TopicArn and the host of
| its SigningCertURL, but not the signature itself. That is enough for
| today's requester replies, which are matched by the signed Reply-To and
| the requester's address. It is not enough to trust SES's SPF, DKIM and
| DMARC verdicts for an agent's emailed reply: anyone who knows the topic
| ARN could post a notification claiming DMARC passed. So before those
| verdicts count, the notification's signature is checked against the
| certificate AWS publishes (SignatureVersion 1, SHA1, or 2, SHA256), as
| escalated-laravel's SesAdapter does for every notification.
|
| https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
|
*/

/** Fetches the PEM certificate (or public key) at an SNS SigningCertURL. */
export type SnsCertificateFetcher = (url: string) => Promise<string>

const CERTIFICATE_TIMEOUT_MS = 10_000
const certificates = new Map<string, string>()

async function fetchCertificate(url: string): Promise<string> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(CERTIFICATE_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`certificate request answered ${response.status}`)
  return response.text()
}

let fetcher: SnsCertificateFetcher = fetchCertificate

/** Replace how certificates are fetched (tests), or restore the default with no argument. */
export function setSnsCertificateFetcher(replacement?: SnsCertificateFetcher): void {
  fetcher = replacement ?? fetchCertificate
  certificates.clear()
}

/** A SigningCertURL on an Amazon SNS host, over https, naming a .pem file. */
export function isSnsCertificateUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname) &&
      url.pathname.endsWith('.pem')
    )
  } catch {
    return false
  }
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
 */
export async function verifySnsSignature(envelope: unknown): Promise<boolean> {
  if (!envelope || typeof envelope !== 'object') return false
  const body = envelope as Record<string, any>
  const certUrl = body.SigningCertURL ?? body.SigningCertUrl
  if (!isSnsCertificateUrl(certUrl) || typeof body.Signature !== 'string') return false

  const algorithm =
    String(body.SignatureVersion ?? '1') === '2'
      ? 'RSA-SHA256'
      : String(body.SignatureVersion ?? '1') === '1'
        ? 'RSA-SHA1'
        : null
  if (!algorithm) return false

  try {
    let certificate = certificates.get(certUrl)
    if (certificate === undefined) {
      certificate = await fetcher(certUrl)
      if (certificates.size >= 20) certificates.clear()
      certificates.set(certUrl, certificate)
    }
    const verifier = createVerify(algorithm)
    verifier.update(snsStringToSign(body), 'utf8')
    return verifier.verify(certificate, Buffer.from(body.Signature, 'base64'))
  } catch {
    return false
  }
}
