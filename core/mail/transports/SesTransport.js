/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from 'node:crypto';
import Transport from './Transport.js';
import DiagnosticError from '../../diagnostics/DiagnosticError.js';
import { formatRecipient, extractAddressList } from '../recipient.js';

export default class SesTransport extends Transport {
  static #hmac(key, data, encoding) {
    const h = crypto.createHmac('sha256', key).update(data, 'utf8');
    return encoding ? h.digest(encoding) : h.digest();
  }

  static #buildSigV4Headers(method, urlString, region, key, secret, bodyString) {
    const parsed = new URL(urlString);
    const host = parsed.host;
    const pathname = parsed.pathname;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);

    const payloadHash = crypto.createHash('sha256').update(bodyString, 'utf8').digest('hex');
    const signedHeaders = 'content-type;host;x-amz-date';
    const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-amz-date:${amzDate}\n`;
    const canonicalRequest = [method, pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const canonicalHash = crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');

    const credentialScope = `${dateStamp}/${region}/ses/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, canonicalHash].join('\n');

    const kDate = SesTransport.#hmac(`AWS4${secret}`, dateStamp);
    const kRegion = SesTransport.#hmac(kDate, region);
    const kService = SesTransport.#hmac(kRegion, 'ses');
    const kSigning = SesTransport.#hmac(kService, 'aws4_request');
    const signature = SesTransport.#hmac(kSigning, stringToSign, 'hex');

    return {
      'Content-Type': 'application/json',
      'Host': host,
      'X-Amz-Date': amzDate,
      'Authorization': `AWS4-HMAC-SHA256 Credential=${key}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    };
  }
  constructor(options = {}) {
    super();
    this.region = options.region || 'us-east-1';
    this.key = options.key || null;
    this.secret = options.secret || null;
    this.endpoint = options.endpoint || `https://email.${this.region}.amazonaws.com`;
    this.timeout = Transport.resolveTimeout(options, 4294967295);
  }

  async send(mailMessage) {
    const toRecipients = extractAddressList(mailMessage.to);
    const fromAddress = formatRecipient(mailMessage.from);

    const destination = {
      ToAddresses: toRecipients
    };
    if (mailMessage.cc) {
      const ccList = extractAddressList(mailMessage.cc);
      if (ccList.length > 0) {
        destination.CcAddresses = ccList;
      }
    }
    if (mailMessage.bcc) {
      const bccList = extractAddressList(mailMessage.bcc);
      if (bccList.length > 0) {
        destination.BccAddresses = bccList;
      }
    }

    const bodyContent = {};
    if (mailMessage.html) {
      bodyContent.Html = { Data: mailMessage.html };
    }
    if (mailMessage.text) {
      bodyContent.Text = { Data: mailMessage.text };
    }
    if (!bodyContent.Html && !bodyContent.Text) {
      bodyContent.Text = { Data: '' };
    }

    const payload = {
      FromEmailAddress: fromAddress,
      Destination: destination,
      Content: {
        Simple: {
          Subject: { Data: mailMessage.subject || '' },
          Body: bodyContent
        }
      }
    };

    if (mailMessage.replyTo) {
      const replyToList = extractAddressList(mailMessage.replyTo);
      if (replyToList.length > 0) {
        payload.ReplyToAddresses = replyToList;
      }
    }

    const targetUrl = this.endpoint.endsWith('/v2/email/outbound-emails')
      ? this.endpoint
      : `${this.endpoint.replace(/\/$/, '')}/v2/email/outbound-emails`;

    const bodyString = JSON.stringify(payload);
    let headers = { 'Content-Type': 'application/json' };

    if (this.key && this.secret) {
      headers = SesTransport.#buildSigV4Headers('POST', targetUrl, this.region, this.key, this.secret, bodyString);
    }

    const signal = this.timeoutSignal();
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: bodyString,
      signal
    });

    if (!res.ok) {
      const errorText = await Transport.readCappedText(res);
      throw new DiagnosticError(`ses delivery failed with status ${res.status}`, {
        for: 'mail.ses',
        received: String(res.status),
        expected: '2xx success status code',
        tip: `ses response: ${errorText || 'empty response'}`
      });
    }

    const data = await res.json().catch(() => ({}));
    return Transport.makeReceipt(data.MessageId || `ses-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, toRecipients);
  }
}
