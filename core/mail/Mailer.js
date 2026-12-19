/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import LogTransport from './transports/LogTransport.js';
import SmtpTransport from './transports/SmtpTransport.js';
import SesTransport from './transports/SesTransport.js';
import WebhookTransport from './transports/WebhookTransport.js';
import { extractAddressList } from './recipient.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';
import PendingMail from './PendingMail.js';

export default class Mailer {
  static applyFromDefault(mailMessage) {
    if (!mailMessage.from) {
      const defaultFrom = Config.get('mail.from');
      mailMessage.from = defaultFrom || 'no-reply@localhost';
    }
  }
  constructor(app = null) {
    this.app = app;
    this.transports = new Map();
  }

  driver(name = null) {
    const defaultMailer = Config.get('mail.default', 'log');
    const driverName = name || defaultMailer;

    if (this.transports.has(driverName)) {
      return this.transports.get(driverName);
    }

    const mailerConfig = Config.get(`mail.mailers.${driverName}`) || { transport: driverName };
    const transportType = mailerConfig.transport || driverName;

    let transport;
    if (transportType === 'log') {
      transport = new LogTransport(mailerConfig, this.app?.logger);
    } else if (transportType === 'smtp') {
      transport = new SmtpTransport(mailerConfig);
    } else if (transportType === 'ses') {
      transport = new SesTransport(mailerConfig);
    } else if (transportType === 'webhook') {
      transport = new WebhookTransport(mailerConfig);
    } else {
      throw new DiagnosticError(`unsupported mail transport "${transportType}"`, {
        for: 'mail.transport',
        received: transportType,
        expected: 'one of: log, smtp, ses, webhook',
        tip: 'configure a supported mail transport in config/mail.js'
      });
    }

    this.transports.set(driverName, transport);
    return transport;
  }

  #pending() {
    const app = this.app;
    return new PendingMail({
      ensureDefaults: (message) => Mailer.applyFromDefault(message),
      send: (message, mailerName) => this.send(message, mailerName),
      queue: (message, mailerName, finalOptions) => {
        const dispatcher = globalThis.Job?.dispatch || (app?.queue ? app.queue.dispatch.bind(app.queue) : null);
        if (!dispatcher) {
          throw new DiagnosticError('queue dispatch not available', {
            for: 'mail.queue',
            received: 'no Job facade or app.queue',
            expected: 'a running queue subsystem',
            tip: 'ensure queue is enabled in app configuration'
          });
        }
        return dispatcher('SendMailJob', { message }, finalOptions);
      }
    });
  }

  to(recipient) {
    return this.#pending().to(recipient);
  }

  from(address, name = null) {
    return this.#pending().from(address, name);
  }

  subject(subject) {
    return this.#pending().subject(subject);
  }

  cc(recipient) {
    return this.#pending().cc(recipient);
  }

  bcc(recipient) {
    return this.#pending().bcc(recipient);
  }

  replyTo(address) {
    return this.#pending().replyTo(address);
  }

  mailer(name) {
    return this.#pending().mailer(name);
  }

  queue(viewOrPayload, data = {}, dispatchOptions = {}) {
    return this.#pending().queue(viewOrPayload, data, dispatchOptions);
  }

  raw(text, options = {}) {
    return this.#pending().raw(text, options);
  }

  async send(mailMessage, driverName = null) {
    if (!mailMessage || typeof mailMessage !== 'object') {
      throw new DiagnosticError('invalid mail message payload', {
        for: 'mail.send',
        received: typeof mailMessage,
        expected: 'a message object with to, subject, and text or html/view',
        tip: 'use Mail.to(recipient).send(view, data) or pass a message object to Mail.send()'
      });
    }

    const recipients = extractAddressList(mailMessage.to);
    if (recipients.length === 0) {
      throw new DiagnosticError('missing mail recipient', {
        for: 'mail.to',
        received: 'empty or missing recipient',
        expected: 'at least one recipient email address',
        tip: 'call Mail.to("user@example.com") or specify "to" in message object'
      });
    }

    if (mailMessage.view && !mailMessage.html) {
      const views = this.app?.views || getActiveApp()?.views;
      if (!views) {
        throw new DiagnosticError('view engine not available for mail rendering', {
          for: 'view',
          received: mailMessage.view,
          expected: 'a running app instance with views initialized',
          tip: 'ensure the application has booted with view engine enabled'
        });
      }
      mailMessage.html = await views.render(mailMessage.view, mailMessage.data || {}, null, { suppressAssets: true });
    }

    Mailer.applyFromDefault(mailMessage);
    const transport = this.driver(driverName || mailMessage?.mailer);
    return transport.send(mailMessage);
  }

  static async handleQueuedMail(app, payload) {
    const msg = payload?.message || {};
    if (globalThis.Mail && typeof globalThis.Mail.send === 'function') {
      return globalThis.Mail.send(msg);
    }
    const activeApp = app || getActiveApp();
    const mailer = activeApp?.mail || new Mailer(activeApp);
    return mailer.send(msg);
  }
}
