/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Mailer from '../mail/Mailer.js';
import PendingMail from '../mail/PendingMail.js';
import { extractAddressList } from '../mail/recipient.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';

async function renderViewIfAvailable(message) {
  if (!message.view || message.html) return;
  const views = getActiveApp()?.views;
  if (!views || typeof views.render !== 'function') return;
  message.html = await views.render(message.view, message.data || {}, null, { suppressAssets: true });
}

function missingRecipientError() {
  return new DiagnosticError('missing mail recipient', {
    for: 'mail.to',
    received: 'empty or missing recipient',
    expected: 'at least one recipient email address',
    tip: 'call Mail.to("user@example.com") or specify "to" in message object'
  });
}

function unsupportedPredicateError(method, predicate) {
  return new DiagnosticError(`unsupported predicate type for ${method}`, {
    for: method,
    received: predicate === null ? 'null' : (Array.isArray(predicate) ? 'array' : typeof predicate),
    expected: 'string, function or undefined',
    tip: 'pass a view, template or subject string, a predicate function, or omit the argument'
  });
}

export default class MailFake {
  #restoreCallback;

  /**
   * @param {Function} restoreCallback - callback invoked by restore to clear the active fake
   */
  constructor(restoreCallback) {
    this.#restoreCallback = restoreCallback;
    this.sentMessages = [];
    this.queuedMessages = [];
  }

  #createPending() {
    return new PendingMail({
      ensureDefaults: (message) => Mailer.applyFromDefault(message),
      send: async (message) => {
        if (extractAddressList(message.to).length === 0) throw missingRecipientError();
        await renderViewIfAvailable(message);
        Mailer.applyFromDefault(message);
        this.sentMessages.push({ ...message });
        return { messageId: 'fake-id', accepted: extractAddressList(message.to), rejected: [] };
      },
      queue: async (message, mailerName, finalOptions) => {
        this.queuedMessages.push({ ...message, dispatchOpts: finalOptions });
        return true;
      }
    });
  }

  /**
   * start a pending mail addressed to a recipient
   * @param {*} recipient - recipient or recipient list
   * @returns {object} pending mail builder
   */
  to(recipient) {
    return this.#createPending().to(recipient);
  }

  /**
   * start a pending mail from a sender
   * @param {string} address - sender address
   * @param {string} [name=null] - sender display name
   * @returns {object} pending mail builder
   */
  from(address, name = null) {
    return this.#createPending().from(address, name);
  }

  /**
   * start a pending mail with a subject
   * @param {string} subject - mail subject
   * @returns {object} pending mail builder
   */
  subject(subject) {
    return this.#createPending().subject(subject);
  }

  /**
   * start a pending mail with a cc recipient
   * @param {*} recipient - recipient or recipient list
   * @returns {object} pending mail builder
   */
  cc(recipient) {
    return this.#createPending().cc(recipient);
  }

  /**
   * start a pending mail with a bcc recipient
   * @param {*} recipient - recipient or recipient list
   * @returns {object} pending mail builder
   */
  bcc(recipient) {
    return this.#createPending().bcc(recipient);
  }

  /**
   * start a pending mail with a reply-to address
   * @param {string} address - reply-to address
   * @returns {object} pending mail builder
   */
  replyTo(address) {
    return this.#createPending().replyTo(address);
  }

  /**
   * start a pending mail on a named mailer
   * @param {string} name - mailer name
   * @returns {object} pending mail builder
   */
  mailer(name) {
    return this.#createPending().mailer(name);
  }

  /**
   * record a queued mail from a view name or payload object
   * @param {string|object} viewOrPayload - view name or mail payload
   * @param {object} [data={}] - view data, or dispatch options when it carries delay, retry, timeout or queue
   * @param {object} [dispatchOpts={}] - dispatch options stored on the record
   * @returns {Promise<boolean>} resolves true
   */
  queue(viewOrPayload, data = {}, dispatchOpts = {}) {
    return this.#createPending().queue(viewOrPayload, data, dispatchOpts);
  }

  /**
   * record a sent raw text mail
   * @param {string} text - mail text body
   * @param {object} [options={}] - subject, to, cc, bcc, from and replyTo overrides
   * @returns {Promise<object>} resolves a fake send result with messageId fake-id
   */
  raw(text, options = {}) {
    return this.#createPending().raw(text, options);
  }

  /**
   * record a sent mail message
   * @param {object} mailMessage - mail payload to record
   * @returns {Promise<object>} resolves a fake send result with messageId fake-id
   */
  async send(mailMessage) {
    if (!mailMessage || typeof mailMessage !== 'object') {
      throw new DiagnosticError('invalid mail message payload', {
        for: 'mail.send',
        received: typeof mailMessage,
        expected: 'a message object with to, subject, and text or html/view',
        tip: 'use Mail.to(recipient).send(view, data) or pass a message object to Mail.send()'
      });
    }
    if (extractAddressList(mailMessage.to).length === 0) throw missingRecipientError();
    const recorded = { ...mailMessage };
    await renderViewIfAvailable(recorded);
    Mailer.applyFromDefault(recorded);
    this.sentMessages.push(recorded);
    const accepted = extractAddressList(mailMessage.to);
    return { messageId: 'fake-id', accepted, rejected: [] };
  }

  /**
   * assert a mail was sent, matched by view, template or subject string, predicate, or any send when omitted
   * @param {string|Function} [predicate] - expected view, template or subject, or predicate over sent messages
   * @throws {DiagnosticError} when no sent mail matches
   */
  assertSent(predicate) {
    if (predicate === undefined) {
      if (this.sentMessages.length === 0) {
        throw new DiagnosticError('expected mail to be sent but none was sent', {
          for: 'mail.assertSent',
          received: 'sent count: 0',
          expected: 'at least one sent mail',
          tip: 'verify that Mail.send() was invoked in your test flow'
        });
      }
      return;
    }
    if (typeof predicate === 'string') {
      const found = this.sentMessages.some((m) => m.view === predicate || m.template === predicate || m.subject === predicate);
      if (!found) {
        throw new DiagnosticError(`expected mail [${predicate}] was not sent`, {
          for: 'mail.assertSent',
          received: `sent count: ${this.sentMessages.length}`,
          expected: `mail matching ${predicate}`,
          tip: 'verify that Mail.send() was invoked in your test flow'
        });
      }
      return;
    }
    if (typeof predicate === 'function') {
      const found = this.sentMessages.some(predicate);
      if (!found) {
        throw new DiagnosticError('expected mail matching predicate was not sent', {
          for: 'mail.assertSent',
          received: `sent count: ${this.sentMessages.length}`,
          expected: 'a sent mail passing predicate',
          tip: 'check the predicate logic or sent messages'
        });
      }
      return;
    }
    throw unsupportedPredicateError('mail.assertSent', predicate);
  }

  /**
   * assert a mail was queued, matched by view, template or subject string, predicate, or any queue when omitted
   * @param {string|Function} [predicate] - expected view, template or subject, or predicate over queued messages
   * @throws {DiagnosticError} when no queued mail matches
   */
  assertQueued(predicate) {
    if (predicate === undefined) {
      if (this.queuedMessages.length === 0) {
        throw new DiagnosticError('expected mail to be queued but none was queued', {
          for: 'mail.assertQueued',
          received: 'queued count: 0',
          expected: 'at least one queued mail',
          tip: 'verify that Mail.queue() was invoked'
        });
      }
      return;
    }
    if (typeof predicate === 'string') {
      const found = this.queuedMessages.some((m) => m.view === predicate || m.template === predicate || m.subject === predicate);
      if (!found) {
        throw new DiagnosticError(`expected queued mail [${predicate}] was not queued`, {
          for: 'mail.assertQueued',
          received: `queued count: ${this.queuedMessages.length}`,
          expected: `queued mail matching ${predicate}`,
          tip: 'verify that Mail.queue() was invoked'
        });
      }
      return;
    }
    if (typeof predicate === 'function') {
      const found = this.queuedMessages.some(predicate);
      if (!found) {
        throw new DiagnosticError('expected queued mail matching predicate was not found', {
          for: 'mail.assertQueued',
          received: `queued count: ${this.queuedMessages.length}`,
          expected: 'a queued mail passing predicate',
          tip: 'check the predicate logic or queued messages'
        });
      }
      return;
    }
    throw unsupportedPredicateError('mail.assertQueued', predicate);
  }

  /**
   * assert no mail was sent or queued
   * @throws {DiagnosticError} when any mail was recorded
   */
  assertNothingSent() {
    if (this.sentMessages.length > 0 || this.queuedMessages.length > 0) {
      throw new DiagnosticError('expected no mail to be sent or queued', {
        for: 'mail.assertNothingSent',
        received: `${this.sentMessages.length} sent, ${this.queuedMessages.length} queued`,
        expected: '0 sent, 0 queued',
        tip: 'ensure mail triggers were not invoked'
      });
    }
  }

  /**
   * assert exactly expectedCount mails were sent
   * @param {number} expectedCount - expected sent count
   * @throws {DiagnosticError} when the sent count differs
   */
  assertSentCount(expectedCount) {
    const total = this.sentMessages.length;
    if (total !== expectedCount) {
      throw new DiagnosticError(`expected ${expectedCount} sent mails but received ${total}`, {
        for: 'mail.assertSentCount',
        received: String(total),
        expected: String(expectedCount),
        tip: 'verify the number of sent mail invocations'
      });
    }
  }

  /** @returns {MailFake} this instance for chaining */
  reset() {
    this.sentMessages = [];
    this.queuedMessages = [];
    return this;
  }

  /** @returns {MailFake} this instance for chaining */
  restore() {
    if (typeof this.#restoreCallback === 'function') {
      this.#restoreCallback();
    }
    return this;
  }
}