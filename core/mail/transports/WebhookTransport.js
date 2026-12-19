/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Transport from './Transport.js';
import DiagnosticError from '../../diagnostics/DiagnosticError.js';
import { extractAddressList } from '../recipient.js';

export default class WebhookTransport extends Transport {
  constructor(options = {}) {
    super();
    this.url = options.url || null;
    this.headers = options.headers || {};
    this.timeout = Transport.resolveTimeout(options, 4294967295);
  }

  async send(mailMessage) {
    if (!this.url) {
      throw new DiagnosticError('missing webhook url for mail transport', {
        for: 'mail.mailers.webhook.url',
        received: 'undefined',
        expected: 'a valid http or https url',
        tip: 'specify url in config/mail.js under mailers.webhook.url'
      });
    }

    const signal = this.timeoutSignal();
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.headers
      },
      body: JSON.stringify(mailMessage),
      signal
    });

    if (!res.ok) {
      const errorText = await Transport.readCappedText(res);
      throw new DiagnosticError(`mail webhook request failed with status ${res.status}`, {
        for: 'mail.webhook',
        received: String(res.status),
        expected: '2xx success status code',
        tip: `webhook response: ${errorText || 'empty response'}`
      });
    }

    const toRecipients = extractAddressList(mailMessage.to);
    return Transport.makeReceipt(`webhook-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, toRecipients);
  }
}
