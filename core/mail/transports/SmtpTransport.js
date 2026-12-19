/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import net from 'net';
import tls from 'tls';
import Transport from './Transport.js';
import DiagnosticError from '../../diagnostics/DiagnosticError.js';
import { formatRecipient, formatRecipientList, extractRecipientAddress, extractAddressList } from '../recipient.js';
import { createStateAccessors } from '../../support/StateRecord.js';

const SYM_SOCKET_BUFFER = Symbol('smtpSocketBuffer');

const MAX_SMTP_BUFFER_BYTES = 65536;

const socketBufferAccessors = createStateAccessors(SYM_SOCKET_BUFFER, () => ({
  buffer: '',
  offset: 0,
  scanPos: 0,
  lines: [],
  linePos: 0,
  lineBytes: 0,
  pending: [],
  pendingBytes: 0
}));

function socketBufferRecord(socket) {
  return socketBufferAccessors.ensure(socket);
}

function bufferedBytes(record) {
  return (record.buffer.length - record.offset) + record.lineBytes + record.pendingBytes;
}

function extractBufferedLines(record) {
  for (;;) {
    const idx = record.buffer.indexOf('\r\n', record.scanPos);
    if (idx === -1) {
      record.scanPos = Math.max(record.offset, record.buffer.length - 1);
      break;
    }
    const line = record.buffer.slice(record.offset, idx);
    record.offset = idx + 2;
    record.scanPos = record.offset;
    record.lines.push(line);
    record.lineBytes += line.length + 2;
    if (record.offset >= 8192) {
      record.buffer = record.buffer.slice(record.offset);
      record.scanPos -= record.offset;
      record.offset = 0;
    }
  }
  if (record.offset === record.buffer.length) {
    record.buffer = '';
    record.offset = 0;
    record.scanPos = 0;
  }
}

export default class SmtpTransport extends Transport {

  static #encodeMimeHeader(text) {
    if (!text) return '';
    if (/^[\x20-\x7E]*$/.test(text)) return text;
    return `=?UTF-8?B?${Buffer.from(text).toString('base64')}?=`;
  }
  constructor(options = {}) {
    super();
    this.options = options;
    this.host = options.host || '127.0.0.1';
    this.port = parseInt(options.port, 10) || 587;
    const rawEnc = options.encryption ? String(options.encryption).toLowerCase().trim() : null;
    this.encryption = (rawEnc === 'starttls' ? 'tls' : rawEnc) || (this.port === 465 ? 'ssl' : null);
    this.username = options.username || null;
    this.password = options.password || null;
    this.timeout = Transport.resolveTimeout(options, 2147483647, 15000, true);
  }

  async send(mailMessage) {
    let socket = null;
    let timer = null;

    try {
      socket = await this.#connect();
      timer = setTimeout(() => {
        if (socket && !socket.destroyed) {
          socket.destroy(new Error(`smtp connection timed out after ${this.timeout}ms`));
        }
      }, this.timeout);
      if (timer.unref) timer.unref();

      await this.#readResponse(socket, 220);
      await this.#sendCommand(socket, 'EHLO localhost', 250);

      if (this.encryption === 'tls') {
        await this.#sendCommand(socket, 'STARTTLS', 220);
        socket = await this.#upgradeToTls(socket);
        await this.#sendCommand(socket, 'EHLO localhost', 250);
      }

      if (this.username && this.password) {
        await this.#authenticate(socket);
      }

      const fromAddr = extractRecipientAddress(mailMessage.from);
      await this.#sendCommand(socket, `MAIL FROM:<${fromAddr}>`, 250);

      const allRecipients = this.#gatherRecipients(mailMessage);
      for (const recipient of allRecipients) {
        await this.#sendCommand(socket, `RCPT TO:<${recipient}>`, [250, 251]);
      }

      await this.#sendCommand(socket, 'DATA', 354);
      const rawPayload = this.#buildMime(mailMessage);
      await this.#sendData(socket, rawPayload, 250);
      try {
        await this.#sendCommand(socket, 'QUIT', 221);
      } catch {
        try {
          if (socket && !socket.destroyed && typeof socket.destroy === 'function') socket.destroy();
        } catch {}
      }

      return Transport.makeReceipt(`smtp-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, allRecipients);
    } finally {
      if (timer) clearTimeout(timer);
      if (socket && !socket.destroyed) {
        try { socket.end(); } catch {}
      }
    }
  }

  #connect() {
    if (typeof this.options?.createConnection === 'function') {
      let timedOut = false;
      let timer = null;
      const creation = Promise.resolve().then(() => this.options.createConnection(this));
      creation.then((lateSocket) => {
        if (timedOut && lateSocket && !lateSocket.destroyed && typeof lateSocket.destroy === 'function') {
          try { lateSocket.destroy(); } catch {}
        }
      }, () => {});
      const timeoutPromise = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new DiagnosticError(`smtp connection timed out after ${this.timeout}ms`, {
            for: 'smtp.connect',
            received: `no connection to ${this.host}:${this.port} within ${this.timeout}ms`,
            expected: 'a reachable smtp server',
            tip: 'verify host, port, and network connectivity in config/mail.js'
          }));
        }, this.timeout);
      });
      return Promise.race([creation, timeoutPromise]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const clearConnectTimer = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };
      const onError = (err) => {
        if (settled) return;
        settled = true;
        clearConnectTimer();
        reject(new DiagnosticError(`failed to connect to smtp server at ${this.host}:${this.port}`, {
          for: 'smtp.connect',
          received: err.message,
          expected: 'a reachable smtp server',
          tip: 'verify host, port, and network connectivity in config/mail.js'
        }));
      };
      const armConnectTimer = (socket) => {
        timer = setTimeout(() => {
          const err = new Error(`smtp connection timed out after ${this.timeout}ms`);
          try {
            if (socket && !socket.destroyed) socket.destroy(err);
          } catch {}
          onError(err);
        }, this.timeout);
      };

      if (this.encryption === 'ssl') {
        const socket = tls.connect(this.port, this.host, {
          rejectUnauthorized: this.options.rejectUnauthorized !== false,
          servername: this.host
        }, () => {
          if (settled) return;
          settled = true;
          clearConnectTimer();
          socket.removeListener('error', onError);
          resolve(socket);
        });
        armConnectTimer(socket);
        socket.once('error', onError);
        return;
      }

      const socket = net.connect(this.port, this.host, () => {
        if (settled) return;
        settled = true;
        clearConnectTimer();
        socket.removeListener('error', onError);
        resolve(socket);
      });
      armConnectTimer(socket);
      socket.once('error', onError);
    });
  }

  #upgradeToTls(socket) {
    return new Promise((resolve, reject) => {
      const secureSocket = tls.connect({
        socket,
        rejectUnauthorized: this.options.rejectUnauthorized !== false,
        servername: this.host
      }, () => {
        const source = socketBufferRecord(socket);
        const buffer = source.buffer.slice(source.offset);
        socketBufferAccessors.register(secureSocket, {
          ...source,
          buffer,
          offset: 0,
          scanPos: buffer.length > 0 ? buffer.length - 1 : 0
        });
        resolve(secureSocket);
      });
      secureSocket.once('error', reject);
    });
  }

  #gatherRecipients(mailMessage) {
    const recipients = new Set();
    const addAll = (val) => {
      for (const email of extractAddressList(val)) {
        recipients.add(email);
      }
    };

    addAll(mailMessage.to);
    addAll(mailMessage.cc);
    addAll(mailMessage.bcc);
    return Array.from(recipients);
  }

  #sendCommand(socket, command, expectedCode) {
    const promise = this.#readResponse(socket, expectedCode);
    promise.catch(() => {});
    socket.write(`${command}\r\n`);
    return promise;
  }

  #sendData(socket, data, expectedCode) {
    const promise = this.#readResponse(socket, expectedCode);
    promise.catch(() => {});
    const normalized = String(data).replace(/\r?\n/g, '\r\n');
    const stuffed = normalized.replace(/^\./gm, '..');
    socket.write(`${stuffed}\r\n.\r\n`);
    return promise;
  }

  #readResponse(socket, expectedCode) {
    socketBufferRecord(socket);

    return new Promise((resolve, reject) => {
      const checkBuffer = () => {
        const record = socketBufferRecord(socket);
        while (record.linePos < record.lines.length) {
          const line = record.lines[record.linePos++];
          record.lineBytes -= line.length + 2;
          record.pending.push(line);
          record.pendingBytes += line.length + 2;
          if (line.length < 3 || !/^\d{3}/.test(line)) continue;
          if (line.length > 3 && line[3] === '-') continue;

          const allLines = record.pending.join('\r\n');
          record.pending = [];
          record.pendingBytes = 0;
          if (record.linePos === record.lines.length) {
            record.lines = [];
            record.linePos = 0;
          } else if (record.linePos > 8192) {
            record.lines = record.lines.slice(record.linePos);
            record.linePos = 0;
          }
          const code = parseInt(line.slice(0, 3), 10);
          cleanup();

          const isMatch = Array.isArray(expectedCode)
            ? expectedCode.includes(code)
            : (!expectedCode || code === expectedCode);

          if (!isMatch) {
            reject(new DiagnosticError(`unexpected smtp response: ${line}`, {
              for: 'smtp.response',
              received: String(code),
              expected: Array.isArray(expectedCode) ? expectedCode.join(' or ') : String(expectedCode),
              tip: 'check smtp credentials, sender authorization, and recipient format'
            }));
            return true;
          }

          resolve({ code, line, all: allLines });
          return true;
        }
        record.lines = [];
        record.linePos = 0;
        return false;
      };

      const cleanup = () => {
        socket.removeListener('data', onData);
        socket.removeListener('error', onError);
        socket.removeListener('close', onClose);
        socket.removeListener('end', onEnd);
      };

      const onClose = (hadError) => {
        cleanup();
        reject(new DiagnosticError(`smtp connection closed unexpectedly by remote host ${this.host}:${this.port}`, {
          for: 'smtp.socket',
          received: hadError ? 'closed with transmission error' : 'closed by remote server',
          expected: 'active smtp session',
          tip: 'check remote smtp server status, rate limits, and network connection'
        }));
      };

      const onEnd = () => {
        cleanup();
        reject(new DiagnosticError(`smtp connection terminated unexpectedly by remote host ${this.host}:${this.port}`, {
          for: 'smtp.socket',
          received: 'tcp fin received',
          expected: 'active smtp session',
          tip: 'check smtp credentials and recipient limits'
        }));
      };

      const onData = (chunk) => {
        const record = socketBufferRecord(socket);
        record.buffer += chunk.toString('utf8');
        extractBufferedLines(record);
        if (bufferedBytes(record) > MAX_SMTP_BUFFER_BYTES) {
          record.buffer = '';
          record.offset = 0;
          record.scanPos = 0;
          record.lines = [];
          record.linePos = 0;
          record.lineBytes = 0;
          record.pending = [];
          record.pendingBytes = 0;
          cleanup();
          reject(new DiagnosticError(`smtp response exceeded ${MAX_SMTP_BUFFER_BYTES} byte limit`, {
            for: 'smtp.response',
            received: `${MAX_SMTP_BUFFER_BYTES}+ bytes buffered without a complete response`,
            expected: `a complete smtp response within ${MAX_SMTP_BUFFER_BYTES} bytes`,
            tip: 'check smtp server status, rate limits, and network connection'
          }));
          return;
        }
        checkBuffer();
      };

      const onError = (err) => {
        cleanup();
        reject(err);
      };

      socket.on('data', onData);
      socket.once('error', onError);
      socket.once('close', onClose);
      socket.once('end', onEnd);
      checkBuffer();
    });
  }

  async #authenticate(socket) {
    await this.#sendCommand(socket, 'AUTH LOGIN', 334);
    const userB64 = Buffer.from(this.username).toString('base64');
    await this.#sendCommand(socket, userB64, 334);
    const passB64 = Buffer.from(this.password).toString('base64');
    await this.#sendCommand(socket, passB64, 235);
  }

  #buildMime(mailMessage) {
    const formattedFrom = formatRecipient(mailMessage.from);
    const toHeader = formatRecipientList(mailMessage.to);

    const headers = [
      `From: ${formattedFrom}`,
      `To: ${toHeader}`,
      `Subject: ${SmtpTransport.#encodeMimeHeader(mailMessage.subject || '')}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0'
    ];

    if (mailMessage.cc) {
      const ccHeader = formatRecipientList(mailMessage.cc);
      if (ccHeader) headers.push(`Cc: ${ccHeader}`);
    }
    if (mailMessage.replyTo) {
      headers.push(`Reply-To: ${formatRecipient(mailMessage.replyTo)}`);
    }

    const isHtml = Boolean(mailMessage.html);
    const body = mailMessage.html || mailMessage.text || '';
    const hasLongLine = body.split(/\r?\n/).some((line) => line.length > 998);

    if (isHtml || hasLongLine) {
      headers.push(isHtml ? 'Content-Type: text/html; charset=utf-8' : 'Content-Type: text/plain; charset=utf-8');
      headers.push('Content-Transfer-Encoding: base64');
      const b64 = Buffer.from(body, 'utf8').toString('base64');
      const folded = b64.match(/.{1,76}/g)?.join('\r\n') || '';
      return `${headers.join('\r\n')}\r\n\r\n${folded}`;
    }

    headers.push('Content-Type: text/plain; charset=utf-8');
    return `${headers.join('\r\n')}\r\n\r\n${body}`;
  }
}