# Inbound email

## IMAP polling

Install the optional IMAP package with `npm install imapflow@^2.12.4`.
Enable inbound email and select IMAP in Admin > Settings. Enter the details of
a dedicated mailbox. Select SSL for implicit TLS (typically port 993) or TLS
for STARTTLS (typically port 143). Reenter the password when changing hosts.

Schedule `node ace escalated:poll-imap` once per minute without overlap.
There is no background poller unless you schedule the command. Each run reads
up to 20 unread messages, including mail that predates configuration. Completed
messages, rejections, spam and ignored mail are marked read. The command leaves
failed or oversized messages (over 10 MiB) unread and exits with an error.
No mail is deleted. The same [agent reply checks](agent-email-replies.md)
apply as for webhooks. Only trust a receiving server that adds its own results
and removes untrusted results claiming its identity.

## Inbound Email

Enable inbound email processing by setting `inboundEmail.enabled: true` in your config, or by switching it on in Admin > Settings. Point your email provider's webhook to:

```
POST /support/inbound/mailgun
POST /support/inbound/postmark
POST /support/inbound/ses
```

The webhook reads the switch and the provider keys (Mailgun signing key, Postmark inbound token, SES topic ARN) from Admin > Settings first. A value that was never saved there, or was saved empty, comes from `config.inboundEmail`. The settings page shows the values the webhook uses. While inbound email is off the webhook answers 404.

The system will:
1. Parse incoming email from the adapter's format
2. Match to an existing ticket. With `inboundEmail.replySecret` set, only the signed Reply-To address (`reply+{id}.{hmac8}@domain`) identifies a ticket. Without a secret, the subject pattern (`[ESC-00001]`) and In-Reply-To/References headers are used instead
3. Check the sender: a matched email becomes a reply only when the `From` address (case-insensitive) is the ticket's requester, either the guest email or the requester user's email. The reply is posted as that requester. Identity is never taken from `From`, so an email naming an agent's address is not posted as that agent; agents reply in the app, or by email to their own signed address when [agent reply by email](agent-email-replies.md) is on
4. Otherwise (no match, or a sender who is not the requester) create a new ticket, so mail is never dropped. Only an accepted reply can reopen a resolved or closed ticket; `reopen_on_requester_reply` (default `always`) decides whether it does, and `strip_quoted_requester_replies` (default off) cuts the quoted history from it
5. Process attachments (with blocked extension filtering)
6. Log the inbound email for audit trail

## Amazon SES

SES delivers mail to `POST /support/inbound/ses` through an Amazon SNS topic. Set `inboundEmail.ses.topicArn` to that topic's ARN and subscribe the endpoint to the topic over HTTPS.

Every request must be an SNS message for that topic, signed by AWS:

- The signature (SignatureVersion 1, SHA1, or 2, SHA256) is checked against the certificate at the message's `SigningCertURL`. That URL must be `https://sns.<region>.amazonaws.com/...pem` (or `.amazonaws.com.cn`); no other host is contacted. Each certificate is fetched once and kept in memory.
- A request that fails any check gets 403 and is not logged.
- A signed `SubscriptionConfirmation` is confirmed by visiting its `SubscribeURL`, which must also be an `https://sns.<region>.amazonaws.com` URL. A signed `UnsubscribeConfirmation` is only logged.
- The server needs outbound HTTPS to `sns.<region>.amazonaws.com` for both.

SNS posts with `Content-Type: text/plain`. The webhook reads the raw body, so the body parser needs no change.

`inboundEmail.ses.verifySignature: false` (or `ESCALATED_SES_VERIFY_SIGNATURE=false` with the config stub) turns the signature check off. Then anyone who knows the endpoint and the topic ARN can post mail, including made-up SPF, DKIM and DMARC verdicts, and subscriptions are not confirmed automatically. Leave it on.

## Sending

Escalated's own ticket email ([ticket email](ticket-email.md), off by default) sets the signed address as its Reply-To when `ESCALATED_INBOUND_REPLY_SECRET` is set. If you send other notification mail yourself, use the same key with `EmailThreadingService.buildSignedReplyTo(ticketId, domain, secret)` as its Reply-To. `From` can still be forged for the requester's own address, so also have your inbound provider enforce SPF/DKIM/DMARC.

Each parser passes the message's headers on in `InboundMessage.rawHeaders` (stored with the inbound email) and the sender's SPF, DKIM and DMARC results in `InboundMessage.authentication`: from the first `Authentication-Results` header for Mailgun and Postmark, from the receipt verdicts for SES. Only [agent reply by email](agent-email-replies.md) uses the results.

## SES mail stored in S3

Keep SNS signature verification enabled and configure the SES topic ARN. The MIME parser `postal-mime` is now installed with the package. IMAP polling still requires `imapflow`.

For an SES receipt rule that stores raw MIME in S3, send its notifications to the
configured SNS topic. Restrict who can publish to that topic. Grant the reader
`s3:GetObject` only on the mail prefix. Use a dedicated bucket with no unrelated
files. The reader expects raw MIME and cannot decrypt SES client-side encryption.

Set `ESCALATED_SES_S3_BUCKET` to that exact bucket and `ESCALATED_SES_S3_REGION`
to its region. Use `ESCALATED_SES_S3_KEY`, `ESCALATED_SES_S3_SECRET` and optionally
`ESCALATED_SES_S3_SESSION_TOKEN`, or the standard `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`. Keep credentials outside source control.

Inline content takes precedence. With no bucket or a different bucket, the
adapter makes no S3 request and retains its previous behavior. For the configured
bucket, a failed, incomplete, empty or oversized read (over 40 MiB) returns HTTP
500 so SNS can retry before a ticket is created.
