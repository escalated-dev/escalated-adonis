import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { pollImap } from '../services/email/imap.js'

export default class PollImapCommand extends BaseCommand {
  static commandName = 'escalated:poll-imap'
  static description = 'Poll the configured IMAP mailbox for unread support email'
  static options: CommandOptions = { startApp: true }

  async run() {
    const { inboundEmailSettings } = await import('../support/inbound_email_settings.js')
    const settings = await inboundEmailSettings()
    if (!settings.enabled || settings.adapter !== 'imap') {
      this.logger.info('IMAP polling is disabled')
      return
    }
    try {
      const { default: InboundEmailService } = await import('../services/inbound_email_service.js')
      const service = new InboundEmailService()
      const { handled, failed } = await pollImap(settings, async (message) => {
        const receipt = await service.process(message, 'imap')
        return receipt.status
      })
      this.logger.info(`Handled ${handled} messages. Left ${failed} unread for review.`)
      if (failed) this.exitCode = 1
    } catch {
      this.logger.error(
        'Cannot poll the mailbox. Check the IMAP settings and install imapflow and postal-mime.'
      )
      this.exitCode = 1
    }
  }
}
