/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Mailer from '../core/mail/Mailer.js';
import LogTransport from '../core/mail/transports/LogTransport.js';
import SmtpTransport from '../core/mail/transports/SmtpTransport.js';
import WebhookTransport from '../core/mail/transports/WebhookTransport.js';
import SesTransport from '../core/mail/transports/SesTransport.js';
import Mail, { getActiveMailFake, registerMailFake } from '../core/facades/Mail.js';
import MailFake from '../core/testing/MailFake.js';
import Config from '../core/support/Config.js';
import App from '../core/App.js';
import { EventEmitter } from 'events';

registerMailFake(MailFake);

const createSmtpSocket = ({ rcptCode = 250 } = {}) => {
  const socket = new EventEmitter();
  const writes = [];
  socket.destroyed = false;
  socket.write = (data, cb) => {
    const text = data.toString('utf8');
    writes.push(text);
    process.nextTick(() => {
      if (text.endsWith('\r\n.\r\n')) socket.emit('data', Buffer.from('250 2.0.0 Ok\r\n'));
      else if (text.startsWith('EHLO')) socket.emit('data', Buffer.from('250 Ok\r\n'));
      else if (text.startsWith('MAIL FROM:')) socket.emit('data', Buffer.from('250 Ok\r\n'));
      else if (text.startsWith('RCPT TO:')) socket.emit('data', Buffer.from(`${rcptCode} Ok\r\n`));
      else if (text.startsWith('DATA')) socket.emit('data', Buffer.from('354 End data\r\n'));
      else if (text.startsWith('QUIT')) socket.emit('data', Buffer.from('221 Bye\r\n'));
      else socket.emit('data', Buffer.from('250 Ok\r\n'));
    });
    if (cb) cb();
  };
  socket.end = () => { socket.destroyed = true; };
  socket.destroy = () => { socket.destroyed = true; };
  setTimeout(() => socket.emit('data', Buffer.from('220 ready\r\n')), 0);

  return {
    socket,
    payload: () => writes.find(w => w.endsWith('\r\n.\r\n'))
  };
};

describe('Mailer and Transports', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-mail-'));
    Config.clear();
    Config.register('app', { basePath: tmpDir, env: 'testing', key: 'testkey' });
    Config.register('mail', {
      default: 'log',
      mailers: {
        log: { transport: 'log' },
        smtp: { transport: 'smtp', host: '127.0.0.1', port: 1025 },
        webhook: { transport: 'webhook', url: 'https://example.com/webhook' }
      },
      from: { address: 'no-reply@example.com', name: 'dframework' }
    });
  });

  afterEach(() => {
    Mail.restore();
    Config.clear();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it('LogTransport records and formats sent messages', async () => {
    const logs = [];
    const mockLogger = { info: (m) => logs.push(m) };
    const transport = new LogTransport({}, mockLogger);

    const receipt = await transport.send({
      to: ['user@example.com'],
      subject: 'welcome',
      from: 'admin@example.com',
      text: 'hello world'
    });

    assert.ok(receipt.messageId);
    assert.deepEqual(receipt.accepted, ['user@example.com']);
    assert.equal(transport.sentMessages.length, 1);
    assert.ok(logs.some((l) => l.includes('user@example.com') && l.includes('welcome') && l.includes('admin@example.com')));
  });

  it('SmtpTransport conducts complete minimal SMTP handshake over TCP', async () => {
    const commandsReceived = [];
    const { EventEmitter } = await import('events');
    const mockSocket = new EventEmitter();
    mockSocket.destroyed = false;
    mockSocket.write = (data, cb) => {
      const text = data.toString('utf8');
      commandsReceived.push(text.trim());

      process.nextTick(() => {
        if (text.startsWith('EHLO')) {
          mockSocket.emit('data', Buffer.from('250-mail.example.com\r\n250 HELP\r\n'));
        } else if (text.startsWith('MAIL FROM:')) {
          mockSocket.emit('data', Buffer.from('250 2.1.0 Ok\r\n'));
        } else if (text.startsWith('RCPT TO:')) {
          mockSocket.emit('data', Buffer.from('250 2.1.5 Ok\r\n'));
        } else if (text.startsWith('DATA')) {
          mockSocket.emit('data', Buffer.from('354 End data with <CR><LF>.<CR><LF>\r\n'));
        } else if (text.endsWith('\r\n.\r\n') || text === '.\r\n' || text === '.') {
          mockSocket.emit('data', Buffer.from('250 2.0.0 Ok: queued\r\n'));
        } else if (text.startsWith('QUIT')) {
          mockSocket.emit('data', Buffer.from('221 2.0.0 Bye\r\n'));
        }
      });
      if (cb) cb();
    };
    mockSocket.end = () => { mockSocket.destroyed = true; };
    mockSocket.destroy = () => { mockSocket.destroyed = true; };

    const transport = new SmtpTransport({
      host: '127.0.0.1',
      port: 1025,
      createConnection: () => {
        process.nextTick(() => {
          mockSocket.emit('data', Buffer.from('220 mail.example.com ESMTP ready\r\n'));
        });
        return mockSocket;
      }
    });

    const receipt = await transport.send({
      to: ['customer@example.com'],
      from: { address: 'sales@example.com', name: 'Sales' },
      subject: 'Invoice #101',
      text: 'Thank you for your purchase.'
    });

    assert.ok(receipt.messageId.startsWith('smtp-'));
    assert.deepEqual(receipt.accepted, ['customer@example.com']);
    assert.ok(commandsReceived.some((c) => c.startsWith('EHLO')));
    assert.ok(commandsReceived.some((c) => c.startsWith('MAIL FROM:<sales@example.com>')));
    assert.ok(commandsReceived.some((c) => c.startsWith('RCPT TO:<customer@example.com>')));
  });

  it('WebhookTransport sends JSON payload via fetch', async () => {
    const originalFetch = globalThis.fetch;
    let requestCaptured = null;

    globalThis.fetch = async (url, opts) => {
      requestCaptured = { url, opts };
      return {
        ok: true,
        status: 200,
        text: async () => 'ok'
      };
    };

    try {
      const transport = new WebhookTransport({ url: 'https://api.example.com/mail' });
      const receipt = await transport.send({
        to: ['api@example.com'],
        subject: 'alert',
        text: 'system healthy'
      });

      assert.ok(receipt.messageId.startsWith('webhook-'));
      assert.equal(requestCaptured.url, 'https://api.example.com/mail');
      const body = JSON.parse(requestCaptured.opts.body);
      assert.equal(body.subject, 'alert');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('SesTransport sends payload to SES endpoint', async () => {
    const originalFetch = globalThis.fetch;
    let requestCaptured = null;

    globalThis.fetch = async (url, opts) => {
      requestCaptured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ MessageId: 'ses-msg-12345' }),
        text: async () => '{"MessageId":"ses-msg-12345"}'
      };
    };

    try {
      const transport = new SesTransport({
        region: 'us-west-2',
        key: 'AKIAIOSFODNN7EXAMPLE',
        secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
      });
      const receipt = await transport.send({
        to: ['user@aws.com'],
        from: 'sender@aws.com',
        replyTo: 'support@aws.com',
        subject: 'welcome cloud',
        html: '<p>hello cloud</p>'
      });

      assert.equal(receipt.messageId, 'ses-msg-12345');
      assert.ok(requestCaptured.url.includes('email.us-west-2.amazonaws.com'));
      assert.ok(requestCaptured.opts.headers.Authorization.startsWith('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/'));
      assert.ok(requestCaptured.opts.headers['X-Amz-Date']);
      const body = JSON.parse(requestCaptured.opts.body);
      assert.deepEqual(body.ReplyToAddresses, ['support@aws.com']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('SesTransport sends cc and bcc destinations and falls back to empty text body', async () => {
    const originalFetch = globalThis.fetch;
    let requestCaptured = null;

    globalThis.fetch = async (url, opts) => {
      requestCaptured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ MessageId: 'ses-cc-bcc-1' }),
        text: async () => '{"MessageId":"ses-cc-bcc-1"}'
      };
    };

    try {
      const transport = new SesTransport({
        region: 'eu-west-1',
        key: 'AKIAIOSFODNN7EXAMPLE',
        secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
      });
      const receipt = await transport.send({
        to: ['user@aws.com'],
        cc: [{ address: 'copy@aws.com', name: 'Copy User' }, 'second@aws.com'],
        bcc: 'hidden@aws.com',
        from: 'sender@aws.com',
        replyTo: 'support@aws.com',
        subject: 'routing test'
      });

      assert.equal(receipt.messageId, 'ses-cc-bcc-1');
      assert.deepEqual(receipt.accepted, ['user@aws.com']);
      assert.ok(requestCaptured.url.includes('email.eu-west-1.amazonaws.com'));
      assert.ok(requestCaptured.opts.headers.Authorization.startsWith('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/'));
      const body = JSON.parse(requestCaptured.opts.body);
      assert.deepEqual(body.Destination.ToAddresses, ['user@aws.com']);
      assert.deepEqual(body.Destination.CcAddresses, ['copy@aws.com', 'second@aws.com']);
      assert.deepEqual(body.Destination.BccAddresses, ['hidden@aws.com']);
      assert.deepEqual(body.ReplyToAddresses, ['support@aws.com']);
      assert.deepEqual(body.Content.Simple.Body, { Text: { Data: '' } });
      assert.equal(body.Content.Simple.Subject.Data, 'routing test');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('compiles .d views without injecting browser css or js assets', async () => {
    const viewsDir = path.join(tmpDir, 'views', 'emails');
    fs.mkdirSync(viewsDir, { recursive: true });
    fs.writeFileSync(
      path.join(viewsDir, 'welcome.d'),
      '<h1>welcome {{ user.name }}</h1>'
    );

    const app = new App({
      basePath: tmpDir,
      viewsPath: path.join(tmpDir, 'views'),
      enableWatcher: false,
      enableQueue: false
    });

    try {
      const mailer = new Mailer(app);
      let capturedMessage = null;
      mailer.driver = () => ({
        send: async (msg) => {
          capturedMessage = msg;
          return { messageId: 'test-id', accepted: msg.to, rejected: [] };
        }
      });

      await mailer.to('recipient@example.com')
        .subject('welcome template')
        .send('emails.welcome', { user: { name: 'Alice' } });

      assert.ok(capturedMessage);
      assert.ok(capturedMessage.html.includes('welcome Alice'));
      assert.equal(capturedMessage.html.includes('dstrn.css'), false);
      assert.equal(capturedMessage.html.includes('dstrn.js'), false);

      const syncRendered = app.views.renderSync('emails.welcome', { user: { name: 'Bob' } }, null, null, null, { suppressAssets: true });
      assert.ok(syncRendered.includes('welcome Bob'));
      assert.equal(syncRendered.includes('dstrn.css'), false);
      assert.equal(syncRendered.includes('dstrn.js'), false);
    } finally {
      await app.close();
    }
  });

  it('Mail facade supports Mail.fake() and test assertions', async () => {
    const fake = Mail.fake();
    assert.equal(getActiveMailFake(), fake);

    await Mail.to('test1@example.com')
      .replyTo('support@example.com')
      .subject('order confirmation')
      .send('emails.order', { id: 99 });

    fake.assertSent('order confirmation');
    fake.assertSent((m) => m.to.includes('test1@example.com') && m.replyTo === 'support@example.com');
    fake.assertSentCount(1);

    await Mail.to('test2@example.com')
      .subject('queued notification')
      .queue('emails.notify', { id: 100 });

    fake.assertQueued('queued notification');
    fake.assertQueued((m) => m.to.includes('test2@example.com'));

    Mail.restore();
    assert.equal(getActiveMailFake(), null);
  });

  it('supports mailer switching and recipient normalization', async () => {
    const originalFetch = globalThis.fetch;
    let requestCaptured = null;

    globalThis.fetch = async (url, opts) => {
      requestCaptured = { url, opts };
      return { ok: true, status: 200, text: async () => 'ok' };
    };

    try {
      await Mail.mailer('webhook')
        .to({ email: 'client@example.com', name: 'Client' })
        .subject('switched mailer')
        .raw('content via webhook');

      assert.ok(requestCaptured);
      assert.equal(requestCaptured.url, 'https://example.com/webhook');
      const body = JSON.parse(requestCaptured.opts.body);
      assert.equal(body.subject, 'switched mailer');
      assert.deepEqual(body.to, [{ address: 'client@example.com', name: 'Client' }]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('formats recipient objects with name and address across transports and handles dot stuffing', async () => {
    const logs = [];
    const mockLogger = { info: (m) => logs.push(m) };
    const logTransport = new LogTransport({}, mockLogger);

    await logTransport.send({
      to: [{ address: 'jane@example.com', name: 'Jane Doe' }],
      from: { address: 'admin@example.com', name: 'Admin Team' },
      subject: 'formatted log test',
      text: 'hello'
    });

    assert.ok(logs.some((l) => l.includes('"Jane Doe" <jane@example.com>') && l.includes('"Admin Team" <admin@example.com>')));

    const dataWritten = [];
    const { EventEmitter } = await import('events');
    const mockSocket = new EventEmitter();
    mockSocket.destroyed = false;
    mockSocket.write = (data, cb) => {
      const text = data.toString('utf8');
      dataWritten.push(text);
      process.nextTick(() => {
        if (text.startsWith('EHLO')) {
          mockSocket.emit('data', Buffer.from('250-mail.example.com\r\n250 HELP\r\n'));
        } else if (text.startsWith('MAIL FROM:')) {
          mockSocket.emit('data', Buffer.from('250 2.1.0 Ok\r\n'));
        } else if (text.startsWith('RCPT TO:')) {
          mockSocket.emit('data', Buffer.from('250 2.1.5 Ok\r\n'));
        } else if (text.startsWith('DATA')) {
          mockSocket.emit('data', Buffer.from('354 End data with <CR><LF>.<CR><LF>\r\n'));
        } else if (text.endsWith('\r\n.\r\n')) {
          mockSocket.emit('data', Buffer.from('250 2.0.0 Ok: queued\r\n'));
        } else if (text.startsWith('QUIT')) {
          mockSocket.emit('data', Buffer.from('221 2.0.0 Bye\r\n'));
        }
      });
      if (cb) cb();
    };
    mockSocket.end = () => { mockSocket.destroyed = true; };
    mockSocket.destroy = () => { mockSocket.destroyed = true; };

    const smtpTransport = new SmtpTransport({
      host: '127.0.0.1',
      port: 1025,
      createConnection: () => {
        process.nextTick(() => mockSocket.emit('data', Buffer.from('220 mail ready\r\n')));
        return mockSocket;
      }
    });

    await smtpTransport.send({
      to: [{ address: 'recipient@example.com', name: 'Recipient' }],
      from: { address: 'sender@example.com', name: 'Sender' },
      subject: 'dot stuffing test',
      text: '.this line starts with a dot\nnormal line'
    });

    const dataPayload = dataWritten.find((d) => d.includes('..this line starts with a dot'));
    assert.ok(dataPayload);
    assert.ok(dataPayload.includes('To: "Recipient" <recipient@example.com>'));
    assert.ok(dataPayload.includes('From: "Sender" <sender@example.com>'));

    const originalFetch = globalThis.fetch;
    let sesCaptured = null;
    globalThis.fetch = async (url, opts) => {
      sesCaptured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ MessageId: 'ses-123' })
      };
    };

    try {
      const sesTransport = new SesTransport({ region: 'us-east-1' });
      await sesTransport.send({
        to: [{ address: 'ses-user@example.com', name: 'SES User' }],
        from: { address: 'ses-from@example.com', name: 'SES App' },
        subject: 'ses formatted',
        html: '<p>content</p>',
        text: 'content'
      });

      assert.ok(sesCaptured);
      const sesBody = JSON.parse(sesCaptured.opts.body);
      assert.deepEqual(sesBody.Destination.ToAddresses, ['ses-user@example.com']);
      assert.equal(sesBody.Destination.CcAddresses, undefined);
      assert.equal(sesBody.Destination.BccAddresses, undefined);
      assert.equal(sesBody.FromEmailAddress, '"SES App" <ses-from@example.com>');
      assert.ok(sesBody.Content.Simple.Body.Html);
      assert.ok(sesBody.Content.Simple.Body.Text);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('validates message payload on direct Mail.send', async () => {
    await assert.rejects(
      () => Mail.send('emails.welcome'),
      (err) => err.isDiagnostic && err.message.includes('invalid mail message payload')
    );
  });

  it('encodes non ASCII subjects using RFC 2047 MIME encoded-word syntax', async () => {
    const smtp = createSmtpSocket();
    const smtpTransport = new SmtpTransport({ createConnection: () => smtp.socket });
    await smtpTransport.send({
      to: ['user@example.com'],
      from: 'admin@example.com',
      subject: 'こんにちは世界'
    });

    const mime = smtp.payload();
    const encoded = Buffer.from('こんにちは世界').toString('base64');
    assert.ok(mime.includes(`=?UTF-8?B?${encoded}?=`));
  });

  it('escapes quotes in recipient names', async () => {
    const smtp = createSmtpSocket();
    const transport = new SmtpTransport({ createConnection: () => smtp.socket });
    await transport.send({
      to: [{ address: 'danger@example.com', name: 'John "Danger" Doe' }],
      from: 'admin@example.com',
      subject: 'test'
    });

    assert.ok(smtp.payload().includes('"John \\"Danger\\" Doe" <danger@example.com>'));
  });

  it('throws diagnostic error if Mail.assertSent is called without Mail.fake()', () => {
    assert.throws(
      () => Mail.assertSent('emails.welcome'),
      (err) => err.isDiagnostic && err.message.includes('Cannot call Mail.assertSent() before Mail.fake()')
    );
    assert.throws(
      () => Mail.assertSentCount(1),
      (err) => err.isDiagnostic && err.message.includes('Cannot call Mail.assertSentCount() before Mail.fake()')
    );
  });

  it('MailFake preserves recipient objects and Tester helpers work', async () => {
    const { Tester } = await import('../core/testing/Tester.js');
    Tester.fakeMail();

    await Mail.to({ address: 'vip@example.com', name: 'VIP User' }).raw('hello', { subject: 'test' });

    Tester.assertSentMail((m) => m.to.some((r) => r.name === 'VIP User' && r.address === 'vip@example.com'));
    Tester.restore();
  });

  it('MailFake and Tester assertSentMailCount verify exact counts', async () => {
    const { Tester } = await import('../core/testing/Tester.js');
    const { MailFake: ExportedMailFake } = await import('../core/testing/index.js');
    assert.equal(typeof ExportedMailFake, 'function');

    Tester.fakeMail();
    assert.throws(
      () => Tester.assertSentMailCount(1),
      (err) => err.message.includes('expected 1 sent mails but received 0')
    );

    await Mail.to('a@example.com').raw('body', { subject: 'first' });
    await Mail.to('b@example.com').raw('body', { subject: 'second' });

    Tester.assertSentMailCount(2);
    Mail.assertSentCount(2);
    Tester.restore();
  });

  it('appendRecipients handles string, object, and array inputs cleanly', async () => {
    const { appendRecipients } = await import('../core/mail/recipient.js');
    const list = [];
    appendRecipients(list, 'single@example.com');
    appendRecipients(list, { address: 'obj@example.com', name: 'Object' });
    appendRecipients(list, ['arr1@example.com', { address: 'arr2@example.com', name: 'Arr2' }]);

    assert.equal(list.length, 4);
    assert.equal(list[0], 'single@example.com');
    assert.equal(list[1].address, 'obj@example.com');
    assert.equal(list[2], 'arr1@example.com');
    assert.equal(list[3].address, 'arr2@example.com');
  });

  it('SmtpTransport normalizes bare newlines to CRLF in MIME stream', async () => {
    const smtp = createSmtpSocket();
    const transport = new SmtpTransport({ createConnection: () => smtp.socket });
    await transport.send({
      to: ['user@example.com'],
      from: 'admin@example.com',
      subject: 'newline normalization',
      text: 'line1\nline2\r\nline3\n'
    });

    const capturedData = smtp.payload();
    assert.ok(capturedData);
    assert.equal(capturedData.includes('line1\r\nline2\r\nline3\r\n'), true);
    assert.equal(/([^\r]\n)/.test(capturedData), false);
  });

  it('validates recipient presence and throws DiagnosticError when omitted', async () => {
    const mailer = new Mailer();
    await assert.rejects(
      () => mailer.send({ subject: 'no recipient', text: 'hello' }),
      (err) => err.isDiagnostic && err.message.includes('missing mail recipient')
    );
    await assert.rejects(
      () => mailer.send({ to: [], subject: 'empty recipients', text: 'hello' }),
      (err) => err.isDiagnostic && err.message.includes('missing mail recipient')
    );
  });

  it('MailFake records the view property like the production pending mail', async () => {
    Mail.fake();
    await Mail.to('viewer@example.com').send('emails.welcome', { user: 'Bob' });

    Mail.assertSent((m) => m.view === 'emails.welcome' && m.template === undefined);
    Mail.assertSent('emails.welcome');
    Mail.restore();
  });

  it('cleans up global Mail facade reference when app closes', async () => {
    const app = new App({
      basePath: tmpDir,
      enableWatcher: false,
      enableQueue: false
    });
    await app.boot();
    assert.ok(globalThis.Mail);

    await app.close();
    assert.equal(globalThis.Mail, undefined);
  });

  it('MailFake restore and reset methods manage fake state and message history', async () => {
    const fake = Mail.fake();
    assert.equal(getActiveMailFake(), fake);

    await Mail.to('test@example.com').raw('hello');
    assert.equal(fake.sentMessages.length, 1);

    fake.reset();
    assert.equal(fake.sentMessages.length, 0);

    fake.restore();
    assert.equal(getActiveMailFake(), null);
  });

  it('assertSent and assertQueued without predicate verify presence of messages', async () => {
    Mail.fake();
    assert.throws(
      () => Mail.assertSent(),
      (err) => err.isDiagnostic && err.message.includes('expected mail to be sent but none was sent')
    );
    assert.throws(
      () => Mail.assertQueued(),
      (err) => err.isDiagnostic && err.message.includes('expected mail to be queued but none was queued')
    );

    await Mail.to('sent@example.com').raw('sent');
    await Mail.to('queued@example.com').queue('emails.queued');

    assert.doesNotThrow(() => Mail.assertSent());
    assert.doesNotThrow(() => Mail.assertQueued());
    Mail.restore();
  });

  it('SmtpTransport accepts RFC 5321 code 251 for recipient verification', async () => {
    const smtp = createSmtpSocket({ rcptCode: 251 });
    const transport = new SmtpTransport({ createConnection: () => smtp.socket });
    const result = await transport.send({
      to: ['forward@example.com'],
      from: 'admin@example.com',
      text: 'forwarded message'
    });
    assert.deepEqual(result.accepted, ['forward@example.com']);
  });

  it('extractRecipientAddress strips angle brackets from object address fields', async () => {
    const { extractRecipientAddress } = await import('../core/mail/recipient.js');
    assert.equal(extractRecipientAddress({ address: 'Support <support@example.com>' }), 'support@example.com');
    assert.equal(extractRecipientAddress({ email: 'sales@example.com' }), 'sales@example.com');
    assert.equal(extractRecipientAddress('User <user@example.com>'), 'user@example.com');
  });

  it('Mailer.handleQueuedMail executes queued mail payload', async () => {
    const app = new App({ basePath: tmpDir, enableWatcher: false, enableQueue: false });
    await app.boot();
    Mail.fake();

    await Mailer.handleQueuedMail(app, {
      message: { to: 'queued@example.com', text: 'queued content' }
    });

    Mail.assertSent((m) => m.text === 'queued content');
    Mail.restore();
    await app.close();
  });

  it('Mail.raw delivers to single recipient without duplication under fake', async () => {
    Mail.fake();
    await Mail.raw('plain text message', { to: 'single@example.com', subject: 'greeting' });

    const fake = getActiveMailFake();
    assert.equal(fake.sentMessages.length, 1);
    assert.deepEqual(fake.sentMessages[0].to, ['single@example.com']);
    Mail.assertSent('greeting');
    Mail.restore();
  });

  it('PendingMail.send and queue support payload object in place of view name', async () => {
    Mail.fake();
    await Mail.to('direct@example.com')
      .subject('direct object')
      .send({ text: 'direct body content' });

    Mail.assertSent('direct object');
    Mail.assertSent((m) => m.text === 'direct body content');

    await Mail.to('direct-queue@example.com')
      .subject('queued direct object')
      .queue({ text: 'queued direct content' });

    Mail.assertQueued('queued direct object');
    Mail.assertQueued((m) => m.text === 'queued direct content');
    Mail.restore();
  });

  it('caches bound methods on facade and handles unbooted then inspection safely', () => {
    const method1 = Mail.to;
    const method2 = Mail.to;
    assert.equal(method1, method2);
    assert.equal('to' in Mail, true);
    assert.equal('send' in Mail, true);
    assert.equal(Mail.then, undefined);
  });

  it('sanitizes newline and carriage return characters from recipient addresses', async () => {
    const { extractRecipientAddress, formatRecipient, normalizeRecipient } = await import('../core/mail/recipient.js');
    const dirty = 'attacker@example.com\r\nRCPT TO:evil@example.com';
    assert.equal(extractRecipientAddress(dirty), 'attacker@example.comRCPT TO:evil@example.com');
    assert.equal(formatRecipient({ address: dirty, name: 'Attacker\r\nName' }), '"AttackerName" <attacker@example.comRCPT TO:evil@example.com>');
    assert.equal(normalizeRecipient('user@example.com\r\n'), 'user@example.com');
  });

  it('Mail.raw preserves all address options and Helpers exports Mail facade', async () => {
    const Helpers = await import('../core/support/Helpers.js');
    assert.ok(Helpers.Mail);
    assert.equal(typeof Helpers.Mail.send, 'function');

    Mail.fake();
    await Mail.raw('alert body', {
      to: 'target@example.com',
      from: 'sender@example.com',
      cc: 'manager@example.com',
      bcc: 'audit@example.com',
      replyTo: 'replies@example.com',
      subject: 'security notice'
    });

    Mail.assertSent((m) => {
      return m.subject === 'security notice' &&
        m.from === 'sender@example.com' &&
        m.replyTo === 'replies@example.com' &&
        m.cc.some((c) => (typeof c === 'string' ? c : c.address) === 'manager@example.com') &&
        m.bcc.some((b) => (typeof b === 'string' ? b : b.address) === 'audit@example.com');
    });
    Mail.restore();
  });

  it('normalizes encryption options to lowercase and maps starttls to tls', () => {
    const uppercaseTransport = new SmtpTransport({ encryption: 'TLS' });
    assert.equal(uppercaseTransport.encryption, 'tls');

    const starttlsTransport = new SmtpTransport({ encryption: 'STARTTLS' });
    assert.equal(starttlsTransport.encryption, 'tls');

    const sslTransport = new SmtpTransport({ encryption: 'SSL' });
    assert.equal(sslTransport.encryption, 'ssl');

    const defaultTlsTransport = new SmtpTransport({ port: 587 });
    assert.equal(defaultTlsTransport.encryption, null);

    const defaultSslTransport = new SmtpTransport({ port: 465 });
    assert.equal(defaultSslTransport.encryption, 'ssl');
  });

  it('supports arbitrary method chaining order on Mail facade and Mailer', async () => {
    Mail.fake();

    await Mail.subject('welcome notice').to('user@example.com').send('emails.welcome', { name: 'alice' });
    await Mail.from('support@example.com').subject('password reset').to('bob@example.com').queue('emails.reset');
    await Mail.queue({ to: 'charlie@example.com', subject: 'digest', text: 'weekly digest' }, { delay: 50 });

    Mail.assertSent((m) => m.subject === 'welcome notice' && m.to[0] === 'user@example.com');
    Mail.assertQueued((m) => m.subject === 'password reset' && m.from === 'support@example.com');
    Mail.assertQueued((m) => m.subject === 'digest' && m.dispatchOpts?.delay === 50);

    Mail.restore();
  });

  it('folds HTML bodies and lines exceeding RFC 5322 limit using base64 transfer encoding', async () => {
    const smtp = createSmtpSocket();
    const transport = new SmtpTransport({ createConnection: () => smtp.socket });
    const longHtml = '<p>' + 'x'.repeat(1500) + '</p>';
    await transport.send({
      to: ['user@example.com'],
      from: 'admin@example.com',
      subject: 'long template',
      html: longHtml
    });

    const mime = smtp.payload().slice(0, -5);
    assert.ok(mime.includes('Content-Transfer-Encoding: base64'));
    const lines = mime.split('\r\n');
    for (const line of lines) {
      assert.ok(line.length <= 998);
    }

    const blankIndex = lines.indexOf('');
    const bodyLines = lines.slice(blankIndex + 1);
    const decoded = Buffer.from(bodyLines.join(''), 'base64').toString('utf8');
    assert.equal(decoded, longHtml);
  });

  it('WebhookTransport rejects when url is missing', async () => {
    const transport = new WebhookTransport({});
    await assert.rejects(
      () => transport.send({ to: ['user@example.com'], subject: 'hi', text: 'body' }),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.match(err.message, /missing webhook url/);
        return true;
      }
    );
  });

  it('WebhookTransport rejects on non 2xx responses', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      text: async () => 'server exploded'
    });
    try {
      const transport = new WebhookTransport({ url: 'https://api.example.com/mail' });
      await assert.rejects(
        () => transport.send({ to: ['user@example.com'], subject: 'hi', text: 'body' }),
        (err) => {
          assert.equal(err.isDiagnostic, true);
          assert.match(err.message, /status 500/);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('SesTransport rejects on non 2xx responses', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 403,
      text: async () => 'forbidden'
    });
    try {
      const transport = new SesTransport({
        region: 'us-east-1',
        key: 'AKIAEXAMPLE',
        secret: 'secretvalue'
      });
      await assert.rejects(
        () => transport.send({ to: ['user@aws.com'], from: 'sender@aws.com', subject: 'hi', text: 'body' }),
        (err) => {
          assert.equal(err.isDiagnostic, true);
          assert.match(err.message, /status 403/);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('Mailer rejects unsupported transport names', () => {
    Config.register('mail', {
      default: 'bogus',
      mailers: { bogus: { transport: 'pigeon' } },
      from: { address: 'no-reply@example.com' }
    });
    const mailer = new Mailer();
    assert.throws(
      () => mailer.driver('bogus'),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.match(err.message, /unsupported mail transport "pigeon"/);
        return true;
      }
    );
  });

  it('base Transport send is unimplemented', async () => {
    const { default: BaseTransport } = await import('../core/mail/transports/Transport.js');
    await assert.rejects(() => new BaseTransport().send({}), /must be implemented/);
  });

  it('SmtpTransport rejects when the server refuses the connection', async () => {
    const transport = new SmtpTransport({ host: '127.0.0.1', port: 1, timeout: 3000 });
    await assert.rejects(
      () => transport.send({ to: ['user@example.com'], from: 'sender@example.com', subject: 'hi', text: 'body' }),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.match(err.message, /failed to connect/);
        return true;
      }
    );
  });

  it('SmtpTransport rejects on an unexpected greeting response', async () => {
    const { socket } = createSmtpSocket();
    socket.write = (data, cb) => { if (cb) cb(); };
    setTimeout(() => socket.emit('data', Buffer.from('554 go away\r\n')), 0);
    const transport = new SmtpTransport({
      host: '127.0.0.1',
      port: 1025,
      createConnection: () => socket
    });
    await assert.rejects(
      () => transport.send({ to: ['user@example.com'], from: 'sender@example.com', subject: 'hi', text: 'body' }),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.match(err.message, /unexpected smtp response/);
        return true;
      }
    );
  });

  it('SmtpTransport rejects when the connection closes mid handshake', async () => {
    const socket = new EventEmitter();
    socket.destroyed = false;
    socket.write = (data, cb) => {
      const text = data.toString('utf8');
      process.nextTick(() => {
        if (text.startsWith('EHLO')) socket.emit('close', false);
      });
      if (cb) cb();
    };
    socket.end = () => { socket.destroyed = true; };
    socket.destroy = () => { socket.destroyed = true; };
    setTimeout(() => socket.emit('data', Buffer.from('220 ready\r\n')), 0);

    const transport = new SmtpTransport({
      host: '127.0.0.1',
      port: 1025,
      createConnection: () => socket
    });
    await assert.rejects(
      () => transport.send({ to: ['user@example.com'], from: 'sender@example.com', subject: 'hi', text: 'body' }),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.match(err.message, /closed unexpectedly/);
        return true;
      }
    );
  });
});
