/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import AuthResolver, { resolveGuardSessionKey } from '../core/session/AuthResolver.js';
import { Auth } from '../core/facades/Auth.js';
import DatabaseSessionDriver from '../core/session/DatabaseSessionDriver.js';
import TestClient from '../core/testing/TestClient.js';
import SocketFake from '../core/testing/SocketFake.js';
import MailFake from '../core/testing/MailFake.js';
import Mailer from '../core/mail/Mailer.js';
import SmtpTransport from '../core/mail/transports/SmtpTransport.js';
import SesTransport from '../core/mail/transports/SesTransport.js';
import WebhookTransport from '../core/mail/transports/WebhookTransport.js';
import { LocaleManager } from '../core/support/Locale.js';
import { detectLocaleFromCookies } from '../core/http/RouteRuntime.js';
import Request from '../core/http/Request.js';
import RequestContext from '../core/http/RequestContext.js';
import { Session } from '../core/facades/Session.js';
import SessionBase from '../core/session/Session.js';
import { redact } from '../core/support/Redact.js';
import Logger from '../core/diagnostics/Logger.js';
import RequestTracker from '../core/diagnostics/RequestTracker.js';
import Model from '../core/database/Model.js';
import * as Helpers from '../core/support/Helpers.js';
import { reqBridge } from './_internals.js';

describe('auth sessionKey resolver', () => {
  it('resolves the same key for a non web default guard at every site', async () => {
    Config.register('auth', {
      default: 'admin',
      guards: {
        admin: { model: 'Admin' },
        web: { model: 'User' },
        partner: { model: 'Partner', sessionKey: 'custom_partner_token' }
      }
    });
    const resolver = new AuthResolver({});
    assert.equal(resolver.getSessionKey('admin'), 'userId');
    assert.equal(resolver.getSessionKey('web'), 'userId');
    assert.equal(resolver.getSessionKey('partner'), 'custom_partner_token');
    assert.equal(resolveGuardSessionKey('admin', 'admin', null), 'userId');
    assert.equal(resolveGuardSessionKey('partner', 'admin', null), 'partnerId');

    const saved = [];
    const driver = new DatabaseSessionDriver({
      grammar: {
        compileUpsert: () => 'INSERT INTO sessions',
        compileTableCreation: () => 'CREATE TABLE IF NOT EXISTS sessions (id TEXT)',
        compileIndex: () => 'CREATE INDEX IF NOT EXISTS idx_sessions ON sessions (expires_at)'
      },
      query: async (sql, params) => {
        if (sql.includes('INSERT INTO sessions')) saved.push(params[2]);
        return [];
      }
    });
    Config.register('app', { key: '12345678901234567890123456789012' });
    await driver.save('s1', { userId: 42, adminId: 99 }, Date.now() + 60000);
    await driver.save('s2', { custom_partner_token: 7 }, Date.now() + 60000);
    assert.deepEqual(saved, ['42', '7']);

    Config.register('auth', {
      default: 'admin',
      guards: {
        admin: { model: 'Admin', sessionKey: 'admin_token' },
        web: { model: 'User', sessionKey: 'web_token' }
      }
    });
    await driver.save('s3', { userId: 9 }, Date.now() + 60000);
    assert.equal(saved[2], null);
  });

  it('auth facade and test client write the resolved key for a non web default guard', async () => {
    Config.register('app', { env: 'testing', debug: false, key: 'test-app-key-32-chars-long-abc' });
    Config.register('auth', {
      default: 'admin',
      guards: {
        admin: { model: 'Admin' },
        web: { model: 'User' }
      }
    });
    const app = new App({ enableWatcher: false, enableQueue: false });
    try {
      const writes = [];
      const req = new Request({ url: '/', method: 'GET', headers: {} }, app);
      reqBridge.ensureCold(req).sessionHelper = {
        get: async () => ({}),
        set: async (data) => { writes.push({ ...data }); },
        put: async (data) => { writes.push({ ...data }); },
        forget: async () => {},
        regenerate: async () => {}
      };
      await RequestContext.run(req, async () => {
        await Auth.login({ id: 42 });
        await Auth.guard('admin').login({ id: 43 });
      });
      assert.equal(writes[0].userId, 42);
      assert.equal(writes[0].adminId, undefined);
      assert.equal(writes[1].userId, 43);

      const client = new TestClient(app);
      client.actingAs({ id: 7 }, 'admin');
      app.router.get('/ping', (q, res) => res.json({ pong: true }));
      await client.get('/ping');
      const sid = client.cookies.get(app.sessionCookieName || 'sid');
      const data = await app.sessionStore.find(sid);
      assert.equal(data.userId, 7);
      assert.equal(data.adminId, undefined);
    } finally {
      await app.close();
    }
  });
});

describe('globals lifecycle', () => {
  it('app close removes every installed global and re-install works', async () => {
    const installedKeys = Object.keys(Helpers).filter((key) => key !== 'default' && key !== 'SYM_TRANSLATE_SYNC');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-globals-'));
    try {
      const first = new App({ basePath: tmpDir, enableWatcher: false, enableQueue: false });
      assert.equal('SYM_TRANSLATE_SYNC' in globalThis, false);
      assert.ok(installedKeys.length > 0);
      assert.equal(globalThis[installedKeys[0]], Helpers[installedKeys[0]]);
      await first.close();
      for (const key of installedKeys) {
        assert.equal(key in globalThis, false, key);
      }
      assert.equal('app' in globalThis, false);
      assert.equal('Config' in globalThis, false);
      assert.equal('Storage' in globalThis, false);
      assert.equal('Mail' in globalThis, false);
      assert.equal('SYM_TRANSLATE_SYNC' in globalThis, false);

      const second = new App({ basePath: tmpDir, enableWatcher: false, enableQueue: false });
      assert.equal(globalThis[installedKeys[0]], Helpers[installedKeys[0]]);
      await second.close();
      assert.equal(installedKeys[0] in globalThis, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('clear restores a foreign global that install overwrote', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-globals-'));
    globalThis.Mail = 'foreign-stub';
    try {
      const appInstance = new App({ basePath: tmpDir, enableWatcher: false, enableQueue: false });
      await appInstance.close();
      assert.equal(globalThis.Mail, 'foreign-stub');
    } finally {
      delete globalThis.Mail;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('socket fake normalization', () => {
  it('normalizes plain and model ids like the real router', () => {
    const fake = new SocketFake();
    fake.toUser({ id: 5 }, 'user.alert', { ok: true });
    fake.assertSentToUser(5, 'user.alert');
    fake.assertSentToUser({ id: 5 }, 'user.alert');
    fake.toUsers([{ id: 1 }, { id: 2 }], 'multi.alert', {});
    fake.assertSentToUser(1, 'multi.alert');
    fake.assertSentToUser(2, 'multi.alert');
    const entry = fake.sent('multi.alert')[0];
    assert.deepEqual(entry.users, ['1', '2']);
  });

  it('rejects invalid targets like the real surface', () => {
    const fake = new SocketFake();
    assert.equal(fake.toUser(null, 'e', {}), undefined);
    assert.equal(fake.toUser('', 'e', {}), undefined);
    assert.equal(fake.toSession(null, 'e', {}), undefined);
    assert.equal(fake.toSession('', 'e', {}), undefined);
    assert.equal(fake.revokeUser(null), undefined);
    assert.equal(fake.events.length, 0);
    assert.throws(() => fake.to(null, 'e', {}), /valid WebSocket/);
    assert.throws(() => fake.to({}, 'e', {}), /valid WebSocket/);
    assert.throws(() => fake.to('ws', 'e', {}), /valid WebSocket/);
    const ws = { send() {} };
    fake.to(ws, 'direct', { ok: 1 });
    assert.equal(fake.events.length, 1);
    const closed = new SocketFake();
    assert.equal(closed.to({ send() {}, readyState: 3 }, 'evt', {}), undefined);
    assert.equal(closed.to({ send() {}, readyState: undefined }, 'evt', {}), undefined);
    assert.equal(closed.events.length, 0);
    closed.to({ send() {}, readyState: 1 }, 'evt', {});
    assert.equal(closed.events.length, 1);
    fake.toSession('sess-1', 'cart', {});
    fake.assertSentToSession('sess-1', 'cart');
  });
});

describe('session facade ttl', () => {
  it('passes ttl through the facade to storage', async () => {
    let storedTtl = null;
    const store = {
      find: async () => null,
      set: async (sid, data, ttl) => { storedTtl = ttl; return true; },
      destroy: async () => true
    };
    const req = {
      app: { sessionDriver: 'stealth', sessionCookieName: 'sid', sessionStore: store },
      cookies: {},
      res: null,
      headers: {}
    };
    req.session = new SessionBase(req);
    await RequestContext.run(req, async () => {
      await Session.set('theme', 'dark', 60000);
    });
    assert.equal(storedTtl, 60000);
  });
});

describe('pending mail parity', () => {
  afterEach(() => {
    Config.clear();
  });

  it('fake send raw and queue shapes equal the production pending shapes', async () => {
    Config.register('mail', { from: 'default-sender@example.com', default: 'log', mailers: { log: { transport: 'log' } } });
    const mailer = new Mailer(null);
    let captured = null;
    mailer.driver = () => ({
      send: async (msg) => {
        captured = { ...msg };
        return { messageId: 'prod', accepted: [], rejected: [] };
      }
    });
    await mailer.to('a@example.com').subject('hello').send({ text: 'body', attachments: [{ filename: 'a.txt' }] });
    const fake = new MailFake(() => {});
    await fake.to('a@example.com').subject('hello').send({ text: 'body', attachments: [{ filename: 'a.txt' }] });
    assert.deepEqual(fake.sentMessages[0], captured);
    assert.equal('template' in fake.sentMessages[0], false);

    await mailer.to('b@example.com').subject('raw subject').raw('raw body');
    await fake.to('b@example.com').subject('raw subject').raw('raw body');
    assert.deepEqual(fake.sentMessages[1], captured);

    const seenJob = globalThis.Job;
    delete globalThis.Job;
    try {
      let queued = null;
      const queueApp = {
        queue: {
          dispatch: (name, payload, opts) => {
            queued = { name, payload, opts };
            return true;
          }
        }
      };
      const queueMailer = new Mailer(queueApp);
      await queueMailer.to('c@example.com').subject('queued').queue('emails.queued', { id: 1 });
      await fake.to('c@example.com').subject('queued').queue('emails.queued', { id: 1 });
      const { dispatchOpts, ...fakeQueued } = fake.queuedMessages[0];
      assert.deepEqual(fakeQueued, queued.payload.message);
      assert.equal(fakeQueued.mailer, null);
      assert.equal(fakeQueued.view, 'emails.queued');
      assert.deepEqual(fakeQueued.data, { id: 1 });
      assert.deepEqual(dispatchOpts, {});
      assert.equal('template' in fakeQueued, false);

      await queueMailer.queue({ to: 'd@example.com', subject: 'object queue', text: 'body' }, { delay: 50 });
      await fake.queue({ to: 'd@example.com', subject: 'object queue', text: 'body' }, { delay: 50 });
      const secondFake = fake.queuedMessages[1];
      assert.deepEqual(secondFake.dispatchOpts, { delay: 50 });
      assert.deepEqual(queued.opts, { delay: 50 });
      assert.equal(secondFake.from, 'default-sender@example.com');
    } finally {
      if (seenJob !== undefined) globalThis.Job = seenJob;
    }
  });
});

describe('locale parity', () => {
  function reqWithCookieAndHeader(cookie, header) {
    const req = new Request({ url: '/', method: 'GET', headers: {} }, null);
    reqBridge.setCookies(req, cookie ? { locale: cookie } : {});
    reqBridge.setHeaders(req, header ? { 'accept-language': header } : {});
    return req;
  }

  it('cookie and request detection agree including long tags', () => {
    assert.equal(LocaleManager.detect({}, { locale: 'zh-Hans-CN' }), detectLocaleFromCookies(reqWithCookieAndHeader('zh-Hans-CN', null)));
    assert.equal(LocaleManager.detect({}, { locale: 'abcdefghij' }), 'abcdefghij');
    assert.equal(detectLocaleFromCookies(reqWithCookieAndHeader('abcdefghij', null)), 'abcdefghij');
    assert.equal(LocaleManager.detect({ 'accept-language': 'en-abcdefghij, en;q=0.9' }), 'en-abcdefghij');
    assert.equal(detectLocaleFromCookies(reqWithCookieAndHeader(null, 'en-abcdefghij, en;q=0.9')), 'en-abcdefghij');
    assert.equal(LocaleManager.detect({ 'accept-language': 'abcdefghij-!' }), 'abcdefghij');
    assert.equal(detectLocaleFromCookies(reqWithCookieAndHeader(null, 'abcdefghij-!')), 'abcdefghij');
    assert.equal(LocaleManager.detect({ 'accept-language': 'fr;q=0.9' }, { locale: 'de-DE' }), 'de-DE');
    assert.equal(detectLocaleFromCookies(reqWithCookieAndHeader('de-DE', 'fr;q=0.9')), 'de-DE');
    const capitalized = reqWithCookieAndHeader(null, null);
    reqBridge.setHeaders(capitalized, { 'Accept-Language': 'fr-FR' });
    assert.equal(detectLocaleFromCookies(capitalized), 'fr-FR');
  });
});

describe('model hidden redaction', () => {
  class Account {
    static hidden = ['ssn_note', 'internal_flag'];
    constructor() {
      this.id = 1;
      this.name = 'Ada';
      this.ssn_note = 'hidden-note-value';
      this.internal_flag = true;
    }
  }

  it('redacts hidden fields on model-like objects without touching plain data', () => {
    const out = redact(new Account());
    assert.equal(out.name, 'Ada');
    assert.equal(out.ssn_note, '[REDACTED]');
    assert.equal(out.internal_flag, '[REDACTED]');
    const nested = redact({ wrapper: [new Account()] });
    assert.equal(nested.wrapper[0].ssn_note, '[REDACTED]');
    assert.equal(nested.wrapper[0].name, 'Ada');
    const plain = redact({ ssn_note: 'visible', internal_flag: true });
    assert.equal(plain.ssn_note, 'visible');
    assert.equal(plain.internal_flag, true);
    const withProfile = new Account();
    withProfile.profile = { ssn_note: 'plain-public' };
    assert.equal(redact(withProfile).profile.ssn_note, 'plain-public');
    const withAttributes = new Account();
    withAttributes.attributes = { ssn_note: 'nested-hidden', name: 'Nested' };
    const attributesOut = redact(withAttributes);
    assert.equal(attributesOut.attributes.ssn_note, '[REDACTED]');
    assert.equal(attributesOut.attributes.name, 'Nested');
    const hostile = new Proxy({}, { get() { throw new Error('boom'); } });
    assert.doesNotThrow(() => redact(hostile));
  });

  it('redacts hidden fields on real models while visible fields pass', () => {
    class Member extends Model {
      static hidden = ['player_note'];
    }
    const member = new Member({ id: 3, name: 'Bo', player_note: 'hidden-value' });
    const out = redact(member);
    assert.equal(out.name, 'Bo');
    assert.equal(out.player_note, undefined);
    assert.equal(JSON.stringify(out).includes('hidden-value'), false);
  });

  it('logger and request tracker do not leak hidden model fields', async () => {
    const logs = [];
    const originalLog = console.log;
    console.log = (...args) => { logs.push(args.join(' ')); };
    const logger = new Logger({ env: 'production', level: 'info', basePath: os.tmpdir() });
    try {
      logger.info(new Account());
      logger.table([new Account()]);
    } finally {
      console.log = originalLog;
      await logger.close();
    }
    const joined = logs.join('\n');
    assert.equal(joined.includes('Ada'), true);
    assert.equal(joined.includes('hidden-note-value'), false);

    const req = new Request({ url: '/x', method: 'GET', headers: { host: 'localhost' } }, null);
    req.user = new Account();
    const snapshot = RequestTracker.capture(req);
    assert.equal(snapshot.user.name, 'Ada');
    assert.equal(snapshot.user.ssn_note, '[REDACTED]');

    const plainReq = new Request({ url: '/x', method: 'GET', headers: { host: 'localhost' } }, null);
    plainReq.user = { name: 'Ada', ssn_note: 'visible' };
    const plainSnapshot = RequestTracker.capture(plainReq);
    assert.equal(plainSnapshot.user.ssn_note, 'visible');
  });
});

describe('transport timeout caps', () => {
  it('preserves the current per transport cap and zero semantics', () => {
    assert.equal(new SmtpTransport({ timeout: 0 }).timeout, 15000);
    assert.equal(new SmtpTransport({ timeout: 9999999999 }).timeout, 2147483647);
    assert.equal(new SesTransport({ timeout: 0 }).timeout, 0);
    assert.equal(new SesTransport({ timeout: 9999999999 }).timeout, 4294967295);
    assert.equal(new WebhookTransport({ timeout: 0 }).timeout, 0);
    assert.equal(new WebhookTransport({ timeout: 9999999999 }).timeout, 4294967295);
  });
});
