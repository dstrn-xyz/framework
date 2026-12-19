/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Transport from './Transport.js';
import { formatRecipientList, formatRecipient, extractAddressList } from '../recipient.js';

const MAX_RETAINED_MESSAGES = 100;

export default class LogTransport extends Transport {
  constructor(options = {}, logger = null) {
    super();
    this.options = options;
    this.logger = logger || console;
    this.sentMessages = [];
  }

  async send(mailMessage) {
    const toRecipients = formatRecipientList(mailMessage.to);
    const fromAddress = formatRecipient(mailMessage.from) || 'default';
    const logLine = `[mail] [log] to: ${toRecipients} | subject: ${mailMessage.subject} | from: ${fromAddress}`;

    if (this.logger?.info) {
      this.logger.info(logLine);
    } else {
      console.log(logLine);
    }

    const accepted = extractAddressList(mailMessage.to);
    const receipt = Transport.makeReceipt(`log-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, accepted);

    this.sentMessages.push({
      message: mailMessage,
      receipt,
      sentAt: Date.now()
    });
    if (this.sentMessages.length > MAX_RETAINED_MESSAGES) {
      this.sentMessages.splice(0, this.sentMessages.length - MAX_RETAINED_MESSAGES);
    }

    return receipt;
  }
}
