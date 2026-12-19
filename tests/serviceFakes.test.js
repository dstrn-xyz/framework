/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import {
  test,
  it,
  describe,
  Tester,
  testApp
} from '../core/testing/index.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import assert from 'node:assert/strict';
import { Job, Socket } from '../core/support/Helpers.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';

describe('service fakes and tester facade', () => {
  test('fakes job dispatches and provides assertion methods on fake instance', async () => {
    const fakeInstance = Job.fake();

    fakeInstance.assertNothingDispatched();

    await Job.dispatch('SendWelcomeEmail', { userId: 42, email: 'alex@example.com' }, { tries: 3 });
    await Job.dispatch('GenerateThumbnail', { imageId: 101 });
    await Job.dispatch('SendWelcomeEmail', { userId: 43, email: 'sam@example.com' });
    let chainedDispatched = false;
    await Job.dispatch('ChainedPromiseJob', { id: 7 }).then((res) => {
      chainedDispatched = res;
    });
    assert.equal(chainedDispatched, true);

    fakeInstance.assertDispatched('SendWelcomeEmail');
    fakeInstance.assertDispatched('SendWelcomeEmail', (payload) => payload.userId === 42);
    fakeInstance.assertDispatched('SendWelcomeEmail', (payload, options) => options.tries === 3);
    fakeInstance.assertDispatchedTimes('SendWelcomeEmail', 2);
    fakeInstance.assertDispatchedTimes('GenerateThumbnail', 1);
    fakeInstance.assertNotDispatched('BillingNotificationJob');

    const matches = fakeInstance.dispatched('SendWelcomeEmail');
    assert.equal(matches.length, 2);
    assert.equal(fakeInstance.jobs.length, 4);

    fakeInstance.reset();
    fakeInstance.assertNothingDispatched();
    fakeInstance.restore();
  });

  test('prevents assertions directly on global Job facade and throws DiagnosticError', async () => {
    assert.throws(() => {
      Job.assertDispatched('SendWelcomeEmail');
    }, (err) => {
      return err instanceof DiagnosticError && err.message.includes('cannot be called on the facade');
    });
  });

  test('prevents assertions directly on global Socket facade and throws DiagnosticError', async () => {
    assert.throws(() => {
      Socket.assertBroadcast('order.created');
    }, (err) => {
      return err instanceof DiagnosticError && err.message.includes('cannot be called on the facade');
    });
  });

  test('fakes jobs and socket events directly on testApp client', async () => {
    const fakeApp = {
      boot: async () => {},
      _pipeline: { handler: () => () => {} }
    };
    const app = await testApp(fakeApp);
    app.fake({ jobs: true, socket: true });

    app.assertNothingDispatched();
    app.assertNothingSent();

    await Job.dispatch('ShipOrderJob', { orderId: 77 });
    Socket.broadcast('order.shipped', { orderId: 77 });
    Socket.toUser(5, 'order.notification', { status: 'shipped' });

    app.assertDispatched('ShipOrderJob');
    app.assertDispatched('ShipOrderJob', (p) => p.orderId === 77);
    app.assertDispatchedTimes('ShipOrderJob', 1);
    app.assertNotDispatched('CancelOrderJob');

    app.assertBroadcast('order.shipped');
    app.assertNotBroadcast('order.failed');
    app.assertSentToUser(5, 'order.notification');
    app.assertNotSentToUser(99, 'order.notification');

    app.restore();
  });

  test('supports fluent chaining and liveNotify on SocketFake', async () => {
    const socketFake = Socket.fake();

    Socket.toUsers([10, 20]).emit('chat.invite', { roomId: 'lobby' });
    Socket.toSession('sess_1').emit('cart.refreshed', { count: 4 });
    Socket.guard('admin').toUsers([99]).emit('system.alert', { level: 'crit' });
    Socket.liveNotify('posts', 'created', { id: 1 });

    socketFake.assertSentToUser(10, 'chat.invite');
    socketFake.assertSentToUser(20, 'chat.invite');
    socketFake.assertSentToSession('sess_1', 'cart.refreshed');
    socketFake.assertSentToUser(99, 'system.alert');
    socketFake.assertSent('live:posts');

    socketFake.restore();
  });

  test('supports Tester facade for fakes and assertions', async () => {
    Tester.fake({ jobs: true, socket: true });

    Tester.assertNothingDispatched();
    Tester.assertNothingSent();

    await Job.dispatch('ProcessRefundJob', { refundId: 501 });
    Socket.broadcast('refund.issued', { refundId: 501 });
    Socket.toUser(101, 'refund.notification', { amount: 50 });
    Socket.revokeUser(101);

    Tester.assertDispatched('ProcessRefundJob');
    Tester.assertDispatchedTimes('ProcessRefundJob', 1);
    Tester.assertNotDispatched('UnknownJob');

    Tester.assertBroadcast('refund.issued');
    Tester.assertSentToUser(101, 'refund.notification');
    Tester.assertRevoked(101);

    Tester.restore();
  });

  test('attaches Tester to global scope in test environment', async () => {
    assert.ok(globalThis.Tester);
    assert.equal(typeof globalThis.Tester.route, 'function');
    assert.equal(typeof globalThis.Tester.get, 'function');
    assert.equal(typeof globalThis.Tester.post, 'function');
    assert.equal(typeof globalThis.Tester.delete, 'function');
    assert.equal(globalThis.Tester.del, undefined);
  });

  test('supports string and array options in Tester.fake and client.fake', async () => {
    Tester.fake('jobs');
    await Job.dispatch('SingleStringFakeJob', { val: 1 });
    Tester.assertDispatched('SingleStringFakeJob');
    Tester.restore();

    Tester.fake(['jobs', 'socket']);
    await Job.dispatch('ArrayFakeJob', { val: 2 });
    Socket.broadcast('array.broadcast', { val: 3 });
    Tester.assertDispatched('ArrayFakeJob');
    Tester.assertBroadcast('array.broadcast');
    Tester.restore();

    const fakeApp = {
      boot: async () => {},
      _pipeline: { handler: () => () => {} }
    };
    const client = await testApp(fakeApp);
    client.fake('jobs');
    await Job.dispatch('ClientStringFakeJob');
    client.assertDispatched('ClientStringFakeJob');
    client.restore();
  });

  test('resolves user ids from models with custom primary keys in SocketFake', async () => {
    const socketFake = Socket.fake();
    const customModel = {
      getKey() { return 'uuid-987'; }
    };

    Socket.toUser(customModel, 'user.alert', { msg: 'custom key' });
    socketFake.assertSentToUser('uuid-987', 'user.alert');

    const compositeModel = {
      getKey() { return { tenant_id: 1, user_id: 42 }; }
    };
    Socket.toUser(compositeModel, 'composite.alert');
    socketFake.assertSentToUser(compositeModel, 'composite.alert');

    socketFake.restore();
  });

  test('prevents assertions on client before faking and throws DiagnosticError', async () => {
    const fakeApp = {
      boot: async () => {},
      _pipeline: { handler: () => () => {} }
    };
    const client = await testApp(fakeApp);
    assert.throws(() => {
      client.assertDispatched('SomeJob');
    }, (err) => {
      return err instanceof DiagnosticError && err.message.includes('Cannot assert on jobs before faking');
    });
    assert.throws(() => {
      client.assertBroadcast('some.event');
    }, (err) => {
      return err instanceof DiagnosticError && err.message.includes('Cannot assert on socket events before faking');
    });
  });

  test('verifies req.capture is removed and Tracker facade is global', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const { Tracker: ExportedTracker } = await import('../core/Exports.js');

    const req = new Request({ method: 'GET', url: '/', headers: {} });
    assert.equal(req.capture, undefined);
    assert.ok(ExportedTracker);
    assert.equal(typeof ExportedTracker.sink, 'function');
  });

  test('executes transaction helper and rolls back changes via Tester', async () => {
    let rolledBack = false;
    const fakeDb = {
      transaction: async (fn) => {
        try {
          await fn({});
        } catch (e) {
          if (e.message === '__test_rollback__') {
            rolledBack = true;
          }
        }
      }
    };
    const fakeApp = {
      boot: async () => {},
      db: fakeDb,
      _pipeline: { handler: () => () => {} }
    };

    const client = await testApp(fakeApp);
    const txResult = await client.useTransaction(async () => {
      return 12345;
    });
    assert.equal(rolledBack, true);
    assert.equal(txResult, 12345);
    assert.equal(typeof it.transaction, 'function');
  });

  test('rejects unnamed test definitions and throws DiagnosticError', async () => {
    assert.throws(() => {
      test(async () => {});
    }, (err) => {
      return err instanceof DiagnosticError && err.message.includes('test requires a descriptive title string');
    });

    assert.throws(() => {
      it(async () => {});
    }, (err) => {
      return err instanceof DiagnosticError && err.message.includes('test requires a descriptive title string');
    });
  });

  test('dispatches request method through client and Tester facade', async () => {
    let dispatchedMethod = null;
    let dispatchedUri = null;
    const fakeApp = new App({ enableWatcher: false, enableQueue: false });
    fakeApp.router.add('PATCH', '/api/options', (req, res) => {
      dispatchedMethod = req.method;
      dispatchedUri = req.url;
      res.json({ ok: true });
    }).csrf(false).shield(false);
    fakeApp.router.get('/api/test-custom', (req, res) => {
      dispatchedMethod = req.method;
      dispatchedUri = req.url;
      res.json({ ok: true });
    });

    try {
      const client = await testApp(fakeApp);
      const clientRes = await client.request('PATCH', '/api/options');
      assert.equal(dispatchedMethod, 'PATCH');
      assert.equal(dispatchedUri, '/api/options');
      clientRes.assertOk();

      const testerRes = await Tester.request('GET', '/api/test-custom');
      assert.equal(dispatchedMethod, 'GET');
      assert.equal(dispatchedUri, '/api/test-custom');
      testerRes.assertOk();
    } finally {
      await fakeApp.close();
    }
  });

  test('toggles database transactions via Tester helper', async () => {
    Tester.useDatabaseTransactions();
    const { areTransactionsEnabled } = await import('../core/testing/Tester.js');
    assert.equal(areTransactionsEnabled(), true);

    Tester.withoutDatabaseTransactions();
    assert.equal(areTransactionsEnabled(), false);
  });

  test('RequestTracker capture automatically retrieves req and res from context', async () => {
    const RequestTracker = (await import('../core/diagnostics/RequestTracker.js')).default;
    const RequestContext = (await import('../core/http/RequestContext.js')).default;

    const mockRes = { statusCode: 200 };
    const mockReq = new Request({
      method: 'GET',
      url: '/context-auto',
      path: '/context-auto',
      headers: { host: 'localhost' }
    }, null);
    mockReq.res = mockRes;

    const snapshot = RequestContext.runSync(mockReq, () => {
      return RequestTracker.capture(new Error('unhandled payment failure'), 402);
    });

    assert.ok(snapshot);
    assert.equal(snapshot.path, '/context-auto');
    assert.equal(snapshot.statusCode, 402);
    assert.equal(snapshot.error.message, 'unhandled payment failure');
  });

  test('MailFake assertions throw on mismatch', async () => {
    const { default: MailFake } = await import('../core/testing/MailFake.js');
    const fake = new MailFake(() => {});

    assert.throws(() => fake.assertSent(), /expected mail to be sent but none was sent/);
    assert.throws(() => fake.assertSent('emails.welcome'), /was not sent/);
    assert.throws(() => fake.assertQueued(), /expected mail to be queued but none was queued/);
    assert.throws(() => fake.assertQueued('emails.welcome'), /was not queued/);

    await fake.to('a@example.com').send('emails.welcome', {});
    fake.assertSent('emails.welcome');
    assert.throws(() => fake.assertSent('emails.goodbye'), /was not sent/);
    assert.throws(() => fake.assertSent((m) => m.subject === 'nope'), /was not sent/);
    assert.throws(() => fake.assertNothingSent(), /expected no mail to be sent or queued/);
    assert.throws(() => fake.assertSentCount(2), /expected 2 sent mails but received 1/);

    await fake.queue('emails.queued', {});
    fake.assertQueued('emails.queued');
    assert.throws(() => fake.assertQueued((m) => m.view === 'emails.missing'), /was not found/);
    fake.restore();
  });

});
