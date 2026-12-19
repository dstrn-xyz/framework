/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import { execSync } from 'node:child_process';
import SmtpTransport from '../core/mail/transports/SmtpTransport.js';
import WebhookTransport from '../core/mail/transports/WebhookTransport.js';
import SesTransport from '../core/mail/transports/SesTransport.js';
import LogTransport from '../core/mail/transports/LogTransport.js';

function createSmtpSocket({ quitCode = 221, quitWriteThrows = false, destroyThrows = false, destroyEmitsClose = false } = {}) {
  const socket = new EventEmitter();
  socket.destroyed = false;
  socket.destroyCalls = 0;
  socket.write = (data, cb) => {
    const text = data.toString('utf8');
    if (quitWriteThrows && text.startsWith('QUIT')) throw new Error('quit write boom');
    process.nextTick(() => {
      if (text.endsWith('\r\n.\r\n')) socket.emit('data', Buffer.from('250 2.0.0 Ok\r\n'));
      else if (text.startsWith('EHLO')) socket.emit('data', Buffer.from('250 Ok\r\n'));
      else if (text.startsWith('MAIL FROM:')) socket.emit('data', Buffer.from('250 Ok\r\n'));
      else if (text.startsWith('RCPT TO:')) socket.emit('data', Buffer.from('250 Ok\r\n'));
      else if (text.startsWith('DATA')) socket.emit('data', Buffer.from('354 End data\r\n'));
      else if (text.startsWith('QUIT')) socket.emit('data', Buffer.from(`${quitCode} Bye\r\n`));
      else socket.emit('data', Buffer.from('250 Ok\r\n'));
    });
    if (cb) cb();
  };
  socket.end = () => { socket.destroyed = true; };
  socket.destroy = () => {
    socket.destroyCalls++;
    socket.destroyed = true;
    if (destroyThrows) throw new Error('destroy boom');
    if (destroyEmitsClose) process.nextTick(() => socket.emit('close', false));
  };
  setTimeout(() => socket.emit('data', Buffer.from('220 ready\r\n')), 0);
  return socket;
}

describe('smtp quit handling', () => {
  it('still reports success when QUIT fails after DATA was accepted', async () => {
    const socket = createSmtpSocket({ quitCode: 500 });
    const transport = new SmtpTransport({ createConnection: () => socket });

    const receipt = await transport.send({
      from: 'sender@example.com',
      to: ['user@example.com'],
      subject: 'hi',
      text: 'body'
    });

    assert.ok(receipt.messageId);
    assert.deepEqual(receipt.accepted, ['user@example.com']);
  });

  it('still reports success when the QUIT write throws synchronously', async () => {
    const socket = createSmtpSocket({ quitWriteThrows: true, destroyEmitsClose: true });
    const transport = new SmtpTransport({ createConnection: () => socket });

    const receipt = await transport.send({
      from: 'sender@example.com',
      to: ['user@example.com'],
      subject: 'hi',
      text: 'body'
    });

    assert.ok(receipt.messageId);
    assert.deepEqual(receipt.accepted, ['user@example.com']);
  });

  it('still reports success when destroying the socket after a failed QUIT throws', async () => {
    const socket = createSmtpSocket({ quitCode: 500, destroyThrows: true });
    const transport = new SmtpTransport({ createConnection: () => socket });

    const receipt = await transport.send({
      from: 'sender@example.com',
      to: ['user@example.com'],
      subject: 'hi',
      text: 'body'
    });

    assert.ok(receipt.messageId);
    assert.deepEqual(receipt.accepted, ['user@example.com']);
  });
});

describe('smtp connect timeout', () => {
  it('rejects when a connection attempt never completes', async () => {
    const transport = new SmtpTransport({
      timeout: 60,
      createConnection: () => new Promise(() => {})
    });

    const start = Date.now();
    await assert.rejects(
      () => transport.send({ from: 'sender@example.com', to: ['user@example.com'], subject: 'hi', text: 'body' }),
      /timed out/
    );
    assert.ok(Date.now() - start < 3000);
  });

  it('destroys a socket that only arrives after the connect timeout', async () => {
    const socket = createSmtpSocket({});
    let destroyCalls = 0;
    socket.destroy = () => { destroyCalls++; socket.destroyed = true; };
    const transport = new SmtpTransport({
      timeout: 60,
      createConnection: () => new Promise((resolve) => setTimeout(() => resolve(socket), 150))
    });

    await assert.rejects(
      () => transport.send({ from: 'sender@example.com', to: ['user@example.com'], subject: 'hi', text: 'body' }),
      /timed out/
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(destroyCalls, 1);
  });

  it('survives a late socket whose destroy throws after the connect timeout', async () => {
    const socket = createSmtpSocket({ destroyThrows: true });
    const transport = new SmtpTransport({
      timeout: 60,
      createConnection: () => new Promise((resolve) => setTimeout(() => resolve(socket), 150))
    });

    await assert.rejects(
      () => transport.send({ from: 'sender@example.com', to: ['user@example.com'], subject: 'hi', text: 'body' }),
      /timed out/
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(socket.destroyCalls, 1);
  });

  it('times out a connect to a blackholed host', async () => {
    const transport = new SmtpTransport({ host: '192.0.2.1', port: 587, timeout: 200 });

    const start = Date.now();
    await assert.rejects(
      () => transport.send({ from: 'sender@example.com', to: ['user@example.com'], subject: 'hi', text: 'body' }),
      /smtp/
    );
    assert.ok(Date.now() - start < 5000);
  });
});

describe('fetch transport timeouts', () => {
  it('passes an abort signal to webhook fetch', async () => {
    const originalFetch = globalThis.fetch;
    let capturedSignal = null;
    globalThis.fetch = async (url, opts) => {
      capturedSignal = opts.signal;
      return { ok: true, status: 200, text: async () => '' };
    };
    try {
      const transport = new WebhookTransport({ url: 'https://api.example.com/mail', timeout: 30 });
      await transport.send({ to: ['user@example.com'], subject: 'hi', text: 'body' });
      assert.ok(capturedSignal instanceof AbortSignal);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(capturedSignal.aborted, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('clamps an absurd webhook timeout instead of throwing on signal creation', async () => {
    const originalFetch = globalThis.fetch;
    let capturedSignal = null;
    globalThis.fetch = async (url, opts) => {
      capturedSignal = opts.signal;
      return { ok: true, status: 200, text: async () => '' };
    };
    try {
      const transport = new WebhookTransport({ url: 'https://api.example.com/mail', timeout: 9999999999 });
      const receipt = await transport.send({ to: ['user@example.com'], subject: 'hi', text: 'body' });
      assert.ok(receipt.messageId);
      assert.ok(capturedSignal instanceof AbortSignal);
      assert.equal(transport.timeout, 4294967295);
      transport.timeout = 9999999999;
      const mutatedReceipt = await transport.send({ to: ['user@example.com'], subject: 'hi', text: 'body' });
      assert.ok(mutatedReceipt.messageId);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('passes an abort signal to ses fetch', async () => {
    const originalFetch = globalThis.fetch;
    let capturedSignal = null;
    globalThis.fetch = async (url, opts) => {
      capturedSignal = opts.signal;
      return { ok: true, status: 200, json: async () => ({ MessageId: 'ses-1' }), text: async () => '' };
    };
    try {
      const transport = new SesTransport({ region: 'us-east-1', timeout: 30 });
      await transport.send({ from: 'sender@example.com', to: ['user@example.com'], subject: 'hi', text: 'body' });
      assert.ok(capturedSignal instanceof AbortSignal);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(capturedSignal.aborted, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('clamps an absurd ses timeout instead of throwing on signal creation', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ MessageId: 'ses-clamp' }),
      text: async () => ''
    });
    try {
      const transport = new SesTransport({ region: 'us-east-1', timeout: 9999999999 });
      const receipt = await transport.send({ from: 'sender@example.com', to: ['user@example.com'], subject: 'hi', text: 'body' });
      assert.equal(receipt.messageId, 'ses-clamp');
      assert.equal(transport.timeout, 4294967295);
      transport.timeout = 9999999999;
      const mutatedReceipt = await transport.send({ from: 'sender@example.com', to: ['user@example.com'], subject: 'hi', text: 'body' });
      assert.equal(mutatedReceipt.messageId, 'ses-clamp');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('clamps an absurd smtp timeout', () => {
    const transport = new SmtpTransport({ timeout: 9999999999 });
    assert.equal(transport.timeout, 2147483647);
  });
});

const hasOpenSsl = (() => {
  try {
    execSync('openssl version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('smtp real tls transports', { skip: !hasOpenSsl && 'openssl not available' }, () => {
  let tmpDir;
  let tlsKey;
  let tlsCert;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-smtp-tls-'));
    const keyPath = path.join(tmpDir, 'key.pem');
    const certPath = path.join(tmpDir, 'cert.pem');
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${keyPath}" -out "${certPath}" -days 1 -subj "/CN=127.0.0.1"`, { stdio: 'ignore' });
    tlsKey = fs.readFileSync(keyPath);
    tlsCert = fs.readFileSync(certPath);
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function attachSmtpScript(stream, state, onStartTls = null) {
    let buffer = '';
    let inData = false;
    stream.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx === -1) return;
          state.data = buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          inData = false;
          stream.write('250 2.0.0 Ok\r\n');
          continue;
        }
        const lineEnd = buffer.indexOf('\r\n');
        if (lineEnd === -1) return;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        state.commands.push(line);
        if (line.startsWith('EHLO')) stream.write('250-localhost\r\n250 OK\r\n');
        else if (line.startsWith('STARTTLS')) {
          stream.removeAllListeners('data');
          if (onStartTls) onStartTls(stream);
        }
        else if (line.startsWith('MAIL FROM:') || line.startsWith('RCPT TO:')) stream.write('250 OK\r\n');
        else if (line === 'DATA') {
          inData = true;
          stream.write('354 End data\r\n');
        } else if (line.startsWith('QUIT')) {
          stream.write('221 Bye\r\n');
          stream.end();
        } else stream.write('250 OK\r\n');
      }
    });
  }

  async function listen(server) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return server.address().port;
  }

  it('delivers mail over direct ssl tls.connect', async () => {
    const state = { commands: [], encrypted: null, data: null };
    const sockets = new Set();
    const server = tls.createServer({ key: tlsKey, cert: tlsCert }, (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      state.encrypted = socket.encrypted === true;
      socket.write('220 tls-ready\r\n');
      attachSmtpScript(socket, state);
    });
    const port = await listen(server);
    try {
      const transport = new SmtpTransport({
        host: '127.0.0.1',
        port,
        encryption: 'ssl',
        rejectUnauthorized: false,
        timeout: 10000
      });
      const receipt = await transport.send({
        from: 'sender@example.com',
        to: ['user@example.com'],
        cc: ['copy@example.com'],
        subject: 'tls direct',
        text: 'over tls'
      });
      assert.ok(receipt.messageId);
      assert.deepEqual(receipt.accepted, ['user@example.com', 'copy@example.com']);
      assert.equal(state.encrypted, true);
      assert.ok(state.commands.some((c) => c.startsWith('MAIL FROM:<sender@example.com>')), state.commands.join('\n'));
      assert.equal(state.commands.filter((c) => c.startsWith('RCPT TO:')).length, 2);
      assert.ok(String(state.data).includes('Subject: tls direct'));
      assert.ok(String(state.data).includes('over tls'));
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('upgrades a plaintext session through STARTTLS', async () => {
    const state = { commands: [], encrypted: null, data: null, plainCommands: 0 };
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.write('220 plain-ready\r\n');
      attachSmtpScript(socket, state, (plainSocket) => {
        state.plainCommands = state.commands.length;
        plainSocket.write('220 Ready to start TLS\r\n', () => {
          const secureSocket = new tls.TLSSocket(plainSocket, { isServer: true, key: tlsKey, cert: tlsCert });
          sockets.add(secureSocket);
          secureSocket.on('close', () => sockets.delete(secureSocket));
          secureSocket.once('secure', () => {
            state.encrypted = secureSocket.encrypted === true;
            attachSmtpScript(secureSocket, state);
          });
        });
      });
    });
    const port = await listen(server);
    try {
      const transport = new SmtpTransport({
        host: '127.0.0.1',
        port,
        encryption: 'tls',
        rejectUnauthorized: false,
        timeout: 10000
      });
      const receipt = await transport.send({
        from: 'sender@example.com',
        to: ['user@example.com'],
        subject: 'tls upgrade',
        text: 'after upgrade'
      });
      assert.ok(receipt.messageId);
      assert.deepEqual(receipt.accepted, ['user@example.com']);
      assert.equal(state.encrypted, true);
      assert.ok(state.commands.includes('STARTTLS'));
      assert.ok(state.plainCommands >= 2, 'EHLO and STARTTLS happen before the upgrade');
      assert.ok(state.commands.filter((c) => c.startsWith('EHLO')).length >= 2, 'client reissues EHLO over tls');
      assert.ok(String(state.data).includes('Subject: tls upgrade'));
      assert.ok(String(state.data).includes('after upgrade'));
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('log transport retention', () => {
  it('retains only the newest 100 messages', async () => {
    const transport = new LogTransport({}, { info: () => {} });

    for (let i = 0; i < 105; i++) {
      await transport.send({
        from: 'sender@example.com',
        to: ['user@example.com'],
        subject: `msg-${i}`,
        text: 'body'
      });
    }

    assert.equal(transport.sentMessages.length, 100);
    assert.equal(transport.sentMessages[0].message.subject, 'msg-5');
    assert.equal(transport.sentMessages[99].message.subject, 'msg-104');
  });
});

describe('mail transport buffering caps', () => {
  function smtpSocket(onWrite) {
    const socket = new EventEmitter();
    socket.destroyed = false;
    socket.write = (data) => { if (onWrite) onWrite(data.toString('utf8'), socket); };
    socket.end = () => { socket.destroyed = true; };
    socket.destroy = () => { socket.destroyed = true; };
    return socket;
  }

  it('rejects an oversized smtp response without a complete line', async () => {
    const socket = smtpSocket();
    const transport = new SmtpTransport({
      createConnection: () => {
        setTimeout(() => socket.emit('data', Buffer.from('x'.repeat(70000))), 0);
        return socket;
      }
    });

    await assert.rejects(
      transport.send({ from: 'a@example.com', to: ['b@example.com'], subject: 'hi', text: 'body' }),
      /exceeded 65536 byte limit/
    );
  });

  it('parses fragmented multiline smtp responses across chunk boundaries', async () => {
    const socket = smtpSocket((text, sock) => {
      const emitChunks = (chunks) => { for (const chunk of chunks) sock.emit('data', Buffer.from(chunk)); };
      if (text.startsWith('EHLO')) emitChunks(['250-mail\r', '\n250 HELP\r\n']);
      else if (text.startsWith('MAIL FROM:')) emitChunks(['250 ', 'Ok\r\n']);
      else if (text.startsWith('RCPT TO:')) emitChunks(['250 Ok\r', '\n']);
      else if (text.startsWith('DATA')) emitChunks(['354 End\r\n']);
      else if (text.endsWith('\r\n.\r\n')) emitChunks(['250 queued\r\n']);
      else if (text.startsWith('QUIT')) emitChunks(['221 Bye\r\n']);
    });
    const transport = new SmtpTransport({
      createConnection: () => {
        setTimeout(() => socket.emit('data', Buffer.from('220 rea')), 0);
        setTimeout(() => socket.emit('data', Buffer.from('dy\r\n')), 5);
        return socket;
      }
    });

    const receipt = await transport.send({
      from: 'a@example.com',
      to: ['b@example.com'],
      subject: 'hi',
      text: 'body'
    });
    assert.ok(receipt.messageId.startsWith('smtp-'));
    assert.deepEqual(receipt.accepted, ['b@example.com']);
  });

  it('caps the ses error body read', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('x'.repeat(200000), { status: 500 });
    try {
      const transport = new SesTransport({ region: 'us-east-1' });
      await assert.rejects(
        transport.send({ from: 'a@example.com', to: ['b@example.com'], subject: 'hi', text: 'body' }),
        (err) => {
          assert.match(err.message, /status 500/);
          assert.ok(err.tip.length <= 65536 + 32, `error tip capped, got ${err.tip.length}`);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('stops reading a webhook error body once the cap is exceeded', async () => {
    const originalFetch = globalThis.fetch;
    let reads = 0;
    let cancelled = false;
    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      body: {
        getReader: () => ({
          read: async () => {
            reads++;
            return { done: false, value: new Uint8Array(40000).fill(120) };
          },
          cancel: async () => { cancelled = true; },
          releaseLock: () => {}
        })
      },
      text: async () => 'x'.repeat(200000)
    });
    try {
      const transport = new WebhookTransport({ url: 'https://example.com/mail' });
      await assert.rejects(
        transport.send({ to: ['b@example.com'], subject: 'hi', text: 'body' }),
        (err) => {
          assert.match(err.message, /status 502/);
          assert.ok(err.tip.length <= 65536 + 32, `error tip capped, got ${err.tip.length}`);
          return true;
        }
      );
      assert.equal(cancelled, true);
      assert.equal(reads, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
