/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import MailFake from '../core/testing/MailFake.js';
import JobFake from '../core/testing/JobFake.js';
import SocketFake from '../core/testing/SocketFake.js';
import TestClient from '../core/testing/TestClient.js';
import { parseHtml } from '../core/testing/SimulatedDom.js';

describe('mail fake predicate guards', () => {
  it('assertSent throws a diagnostic on unsupported predicate types', () => {
    const fake = new MailFake(() => {});
    for (const predicate of [{}, 42, null, ['emails.welcome'], true]) {
      assert.throws(
        () => fake.assertSent(predicate),
        (err) => err.isDiagnostic && err.for === 'mail.assertSent' && err.message.includes('unsupported predicate type')
      );
    }
    assert.throws(
      () => fake.assertSent(null),
      (err) => err.received === 'null'
    );
  });

  it('assertQueued throws a diagnostic on unsupported predicate types', () => {
    const fake = new MailFake(() => {});
    assert.throws(
      () => fake.assertQueued(42),
      (err) => err.isDiagnostic && err.for === 'mail.assertQueued' && err.message.includes('unsupported predicate type')
    );
  });

  it('supported predicate forms still pass', async () => {
    const fake = new MailFake(() => {});
    await fake.to('a@example.com').send('emails.welcome', {});
    fake.assertSent();
    fake.assertSent('emails.welcome');
    fake.assertSent((m) => m.to.includes('a@example.com'));
  });
});

describe('mail fake production mirroring', () => {
  beforeEach(() => {
    Config.register('mail', { from: 'default-sender@example.com' });
  });

  it('send rejects mail with no recipient instead of recording it', async () => {
    const fake = new MailFake(() => {});
    await assert.rejects(() => fake.send({ subject: 'hi', text: 'body' }), /missing mail recipient/);
    await assert.rejects(() => fake.subject('hi').send('emails.welcome', {}), /missing mail recipient/);
    await assert.rejects(() => fake.raw('body'), /missing mail recipient/);
    assert.equal(fake.sentMessages.length, 0);
  });

  it('send rejects a non object payload', async () => {
    const fake = new MailFake(() => {});
    await assert.rejects(() => fake.send(null), /invalid mail message payload/);
    await assert.rejects(() => fake.send('not-an-object'), /invalid mail message payload/);
    assert.equal(fake.sentMessages.length, 0);
  });

  it('send applies the configured from default and preserves an explicit from', async () => {
    const fake = new MailFake(() => {});
    await fake.send({ to: 'a@example.com', subject: 'one' });
    assert.equal(fake.sentMessages[0].from, 'default-sender@example.com');
    await fake.to('b@example.com').raw('body');
    assert.equal(fake.sentMessages[1].from, 'default-sender@example.com');
    await fake.send({ to: 'c@example.com', from: 'explicit@example.com' });
    assert.equal(fake.sentMessages[2].from, 'explicit@example.com');
  });

  it('queue applies the from default without requiring a recipient like the real queue path', async () => {
    const fake = new MailFake(() => {});
    const result = await fake.queue({ subject: 'queued' });
    assert.equal(result, true);
    assert.equal(fake.queuedMessages.length, 1);
    assert.equal(fake.queuedMessages[0].from, 'default-sender@example.com');
  });
});

describe('job and socket fake predicate guards', () => {
  it('job fake throws on unsupported predicate and name types', async () => {
    const fake = new JobFake();
    await fake.dispatch('SendWelcomeEmail', { id: 1 });
    assert.throws(() => fake.dispatched('SendWelcomeEmail', {}), TypeError);
    assert.throws(() => fake.dispatched('SendWelcomeEmail', 'nope'), TypeError);
    assert.throws(() => fake.dispatched(42), TypeError);
    assert.throws(() => fake.assertDispatched('SendWelcomeEmail', {}), TypeError);
    assert.throws(() => fake.assertNotDispatched('SendWelcomeEmail', 42), TypeError);
    assert.throws(() => fake.assertDispatchedTimes('SendWelcomeEmail', '1'), TypeError);
    assert.equal(fake.assertDispatched('SendWelcomeEmail', (p) => p.id === 1), true);
  });

  it('socket fake throws on unsupported predicate and event types', () => {
    const fake = new SocketFake();
    fake.broadcast('user:created', { id: 1 });
    assert.throws(() => fake.sent('user:created', {}), TypeError);
    assert.throws(() => fake.sent(42), TypeError);
    assert.throws(() => fake.broadcasted('user:created', 'nope'), TypeError);
    assert.throws(() => fake.assertSent('user:created', {}), TypeError);
    assert.throws(() => fake.assertBroadcast('user:created', 42), TypeError);
    assert.throws(() => fake.assertSentToUser(1, 'user:created', {}), TypeError);
    assert.throws(() => fake.assertSentToSession('s1', 'user:created', {}), TypeError);
    assert.throws(() => fake.assertSentTimes('user:created', '1'), TypeError);
    assert.equal(fake.assertBroadcast('user:created', (d) => d.id === 1), true);
  });
});

describe('simulated dom selector semantics', () => {
  it('implements checked and disabled pseudo classes', () => {
    const root = parseHtml('<form><input type="checkbox" id="a" checked><input type="checkbox" id="b"><input type="text" id="c" disabled></form>');
    assert.equal(root.querySelectorAll('input:checked').length, 1);
    assert.equal(root.querySelectorAll('#a:checked')[0].id, 'a');
    assert.equal(root.querySelectorAll('#b:checked').length, 0);
    assert.equal(root.querySelectorAll('input:disabled').length, 1);
    assert.equal(root.querySelectorAll('#c:disabled')[0].id, 'c');
    assert.equal(root.querySelectorAll('input:not(:checked)').length, 2);
  });

  it('implements the child combinator against direct children only', () => {
    const root = parseHtml('<div id="o"><span><input id="deep"></span><input id="direct"></div>');
    assert.deepEqual(root.querySelectorAll('div > input').map((el) => el.id), ['direct']);
    assert.deepEqual(root.querySelectorAll('div input').map((el) => el.id), ['deep', 'direct']);
    assert.deepEqual(root.querySelectorAll('#o>span').map((el) => el.tagName), ['SPAN']);
  });

  it('throws on unsupported selector syntax instead of silently mismatching', () => {
    const root = parseHtml('<div><input type="checkbox"></div>');
    assert.throws(() => root.querySelectorAll('input:hover'), /unsupported selector syntax/);
    assert.throws(() => root.querySelectorAll('li:nth-child(2)'), /unsupported selector syntax/);
    assert.throws(() => root.querySelectorAll('div + input'), /unsupported selector syntax/);
    assert.throws(() => root.querySelectorAll('div ~ input'), /unsupported selector syntax/);
    assert.throws(() => root.querySelectorAll('input[type~=checkbox]'), /unsupported selector syntax/);
    assert.throws(() => root.querySelectorAll('div >'), /unsupported selector syntax/);
    assert.throws(() => root.querySelectorAll('div >> span'), /unsupported selector syntax/);
  });
});

describe('test client actingAs guard and csrf priming', () => {
  let app;

  before(async () => {
    Config.register('app', {
      env: 'testing',
      debug: false,
      url: 'http://localhost',
      key: 'test-app-key-32-chars-long-abc'
    });
    app = new App({ sessionDriver: 'memory' });
    app.router.get('/ping', (req, res) => res.json({ pong: true }));
    app.router.post('/login', (req, res) => {
      if (req.body.name === 'admin') {
        res.cookie('token', 'secret123');
        return res.redirect('/dashboard');
      }
      return res.status(401).json({ error: 'unauthorized' });
    });
    app.router.get('/dashboard', (req, res) => res.send('welcome admin'));
  });

  after(async () => {
    if (app) await app.close();
  });

  it('actingAs with a non default guard writes only that guard session key', async () => {
    const client = new TestClient(app);
    client.actingAs({ id: 42 }, 'admin');
    await client.get('/ping');

    const sid = client.cookies.get(app.sessionCookieName || 'sid');
    assert.ok(sid, 'session cookie should be set');
    const data = await app.sessionStore.find(sid);
    assert.equal(data.adminId, 42);
    assert.equal(data.userId, undefined);
  });

  it('actingAs with the default guard writes the userId session key', async () => {
    const client = new TestClient(app);
    client.actingAs({ id: 7 });
    await client.get('/ping');

    const sid = client.cookies.get(app.sessionCookieName || 'sid');
    const data = await app.sessionStore.find(sid);
    assert.equal(data.userId, 7);
  });

  it('mutating dispatch primes and harvests the csrf cookie without a prior page visit', async () => {
    const client = new TestClient(app);
    const res = await client.post('/login', { name: 'admin' });
    assert.equal(res.status, 302);
    assert.ok(client.cookies.get('_csrf') || client.cookies.get('__Host-_csrf'), 'csrf cookie should be in the jar after priming or harvest');

    const again = await client.post('/login', { name: 'admin' });
    assert.equal(again.status, 302);
  });
});

describe('socket fake assertion clusters', () => {
  it('records every send shape and asserts positives and negatives per cluster', () => {
    const fake = new SocketFake(() => {});
    const ws = { send() {}, readyState: 1 };

    assert.equal(fake.assertNothingSent(), true);

    fake.broadcast('news.updated', { id: 1 });
    fake.setState('theme', { mode: 'dark' });
    fake.liveNotify('users', 'updated', { id: 2 });
    fake.toUser(101, 'user.ping', { n: 1 });
    fake.toUser({ id: 102 }, 'user.model', { n: 2 });
    fake.toUsers([201, 202], 'multi.ping', { n: 3 });
    fake.toSession('sess-1', 'session.ping', { n: 4 });
    fake.to(ws, 'direct.ping', { n: 5 });
    fake.guard('admin').toUser(55, 'guard.ping', { n: 6 });
    fake.guard('admin').toUsers([56], 'guard.multi', { n: 7 });
    fake.revokeUser(101, 'web');
    fake.toUserState(101, 'theme', { mode: 'light' });
    fake.toSessionState('sess-1', 'theme', { mode: 'solar' });

    assert.equal(fake.assertBroadcast('news.updated', (data) => data.id === 1), true);
    assert.equal(fake.assertNotBroadcast('user.ping'), true);
    assert.equal(fake.assertSent('live:users'), true);
    assert.equal(fake.assertSent('direct.ping', (data) => data.n === 5), true);
    assert.equal(fake.assertNotSent('never.sent'), true);
    assert.equal(fake.assertSentToUser(101, 'user.ping'), true);
    assert.equal(fake.assertSentToUser({ id: 102 }, 'user.model'), true);
    assert.equal(fake.assertSentToUser(202, 'multi.ping'), true);
    assert.equal(fake.assertSentToUser(55, 'guard.ping'), true);
    assert.equal(fake.assertSentToUser(56, 'guard.multi'), true);
    assert.equal(fake.assertNotSentToUser(999, 'user.ping'), true);
    assert.equal(fake.assertSentToSession('sess-1', 'session.ping'), true);
    assert.equal(fake.assertNotSentToSession('sess-1', 'user.ping'), true);
    assert.equal(fake.assertSentTimes('news.updated', 1), true);
    assert.equal(fake.assertRevoked(101, 'web'), true);
    assert.equal(fake.assertRevoked(101), true);

    assert.equal(fake.sent('user.ping').length, 1);
    assert.equal(fake.sent(null, (data) => data?.n === 3).length, 1);
    assert.equal(fake.broadcasted().length, 1);
    assert.equal(fake.broadcasted('news.updated').length, 1);
    assert.ok(fake.events.some((e) => e.type === 'setState'));
    assert.ok(fake.events.some((e) => e.type === 'toUserState'));
    assert.ok(fake.events.some((e) => e.type === 'toSessionState'));

    assert.throws(() => fake.assertBroadcast('missing'), /expected event \[missing\] to be broadcasted/);
    assert.throws(() => fake.assertNotBroadcast('news.updated'), /expected event \[news\.updated\] not to be broadcasted/);
    assert.throws(() => fake.assertSent('missing'), /expected event \[missing\] to be sent$/);
    assert.throws(() => fake.assertNotSent('news.updated'), /expected event \[news\.updated\] not to be sent/);
    assert.throws(() => fake.assertSentToUser(999, 'user.ping'), /expected event \[user\.ping\] to be sent to user/);
    assert.throws(() => fake.assertNotSentToUser(101, 'user.ping'), /expected event \[user\.ping\] not to be sent to user/);
    assert.throws(() => fake.assertSentToSession('other', 'session.ping'), /expected event \[session\.ping\] to be sent to session \[other\]/);
    assert.throws(() => fake.assertNotSentToSession('sess-1', 'session.ping'), /not to be sent to session/);
    assert.throws(() => fake.assertSentTimes('news.updated', 2), /expected event \[news\.updated\] to be sent 2 times but was sent 1 times/);
    assert.throws(() => fake.assertSentTimes('news.updated', 'one'), (err) => err instanceof TypeError);
    assert.throws(() => fake.assertRevoked(101, 'admin'), /expected user .* session to be revoked/);
    assert.throws(() => fake.assertNothingSent(), /expected no socket events to be sent/);
    assert.throws(() => fake.sent(42), (err) => err instanceof TypeError);
    assert.throws(() => fake.sent('x', 'nope'), (err) => err instanceof TypeError);

    assert.equal(fake.reset(), fake);
    assert.equal(fake.assertNothingSent(), true);
    assert.deepEqual(fake.events, []);
  });

  it('chainable emit and setState forms record through the same assertions', () => {
    const fake = new SocketFake(() => {});
    const ws = { send() {}, readyState: 1 };

    fake.toUser(9).emit('chain.ping', { ok: true });
    fake.toUser(9).setState('theme', { mode: 'dark' });
    fake.toUsers([9]).emit('chain.multi', { ok: true });
    fake.toUsers([9]).setState('theme', { mode: 'light' });
    fake.toSession('sess-9').emit('chain.session', { ok: true });
    fake.toSession('sess-9').setState('theme', { mode: 'solar' });
    fake.to(ws).emit('chain.direct', { ok: true });
    fake.to(ws).setState('theme', { mode: 'contrast' });
    fake.guard('admin').toUser(10).emit('chain.guard', { ok: true });
    fake.guard('admin').toUsers([11]).emit('chain.guard-multi', { ok: true });

    assert.equal(fake.assertSentToUser(9, 'chain.ping'), true);
    assert.equal(fake.assertSentToUser(9, 'chain.multi'), true);
    assert.equal(fake.assertSentToSession('sess-9', 'chain.session'), true);
    assert.equal(fake.assertSent('chain.direct'), true);
    assert.equal(fake.assertSentToUser(10, 'chain.guard'), true);
    assert.equal(fake.assertSentToUser(11, 'chain.guard-multi'), true);
    assert.ok(fake.events.some((e) => e.type === 'toUserState'));
    assert.ok(fake.events.some((e) => e.type === 'toUsersState'));
    assert.ok(fake.events.some((e) => e.type === 'toSessionState'));
    assert.ok(fake.events.some((e) => e.type === 'toState'));
  });

  it('Tester socket delegations resolve assertions against the standalone fake', async () => {
    const { Tester } = await import('../core/testing/Tester.js');
    const { Socket } = await import('../core/facades/index.js');

    Tester.fakeSocket();
    try {
      Socket.broadcast('tester.news', { id: 9 });
      Socket.toUser(301, 'tester.user', { ok: true });
      Socket.toSession('tester-sess', 'tester.session', { ok: true });
      Socket.revokeUser(301);

      assert.equal(Tester.assertBroadcast('tester.news'), true);
      assert.equal(Tester.assertSentToUser(301, 'tester.user'), true);
      assert.equal(Tester.assertSentToSession('tester-sess', 'tester.session'), true);
      assert.equal(Tester.assertRevoked(301), true);
      assert.equal(Tester.assertSent('tester.news'), true);
      assert.equal(Tester.assertNotSent('tester.absent'), true);
      assert.equal(Tester.assertSentTimes('tester.news', 1), true);
      assert.equal(Tester.sent('tester.user').length, 1);
      assert.equal(Tester.broadcasted('tester.news').length, 1);
      assert.throws(() => Tester.assertNothingSent(), /expected no socket events/);
    } finally {
      Tester.restore();
    }
  });
});
