/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { appendRecipients } from './recipient.js';

export default class PendingMail {
  #sendOp;
  #queueOp;
  #ensureDefaults;

  constructor({ send, queue, ensureDefaults = null } = {}) {
    this.#sendOp = send;
    this.#queueOp = queue;
    this.#ensureDefaults = ensureDefaults;
    this.mailerName = null;
    this.message = {
      to: [],
      cc: [],
      bcc: [],
      from: null,
      replyTo: null,
      subject: '',
      html: null,
      text: null
    };
  }

  mailer(name) {
    this.mailerName = name;
    return this;
  }

  to(recipient) {
    appendRecipients(this.message.to, recipient);
    return this;
  }

  cc(recipient) {
    appendRecipients(this.message.cc, recipient);
    return this;
  }

  bcc(recipient) {
    appendRecipients(this.message.bcc, recipient);
    return this;
  }

  from(address, name = null) {
    this.message.from = name ? { address, name } : address;
    return this;
  }

  replyTo(address) {
    this.message.replyTo = address;
    return this;
  }

  subject(subject) {
    this.message.subject = subject;
    return this;
  }

  raw(text, options = {}) {
    this.message.text = text;
    if (options.subject) this.message.subject = options.subject;
    if (options.to) this.to(options.to);
    if (options.cc) this.cc(options.cc);
    if (options.bcc) this.bcc(options.bcc);
    if (options.from) this.message.from = options.from;
    if (options.replyTo) this.replyTo(options.replyTo);
    return this.#sendOp(this.message, this.mailerName);
  }

  async send(viewOrPayload, data = {}) {
    if (viewOrPayload && typeof viewOrPayload === 'object') {
      Object.assign(this.message, viewOrPayload);
    } else {
      this.message.view = viewOrPayload;
      this.message.data = data;
    }
    return this.#sendOp(this.message, this.mailerName);
  }

  async queue(viewOrPayload, data = {}, dispatchOptions = {}) {
    this.#ensureDefaults?.(this.message);
    let finalOptions = dispatchOptions;
    if (viewOrPayload && typeof viewOrPayload === 'object') {
      Object.assign(this.message, viewOrPayload);
      if (data && typeof data === 'object') {
        const hasOptions = data.delay !== undefined || data.retry !== undefined || data.timeout !== undefined || data.queue !== undefined;
        if (hasOptions && Object.keys(dispatchOptions).length === 0) {
          finalOptions = data;
        } else if (!hasOptions) {
          this.message.data = data;
        }
      }
    } else {
      this.message.view = viewOrPayload;
      this.message.data = data;
    }
    this.message.mailer = this.mailerName || null;
    return this.#queueOp(this.message, this.mailerName, finalOptions);
  }
}
