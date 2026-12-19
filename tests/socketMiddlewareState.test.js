/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import SocketRouter from '../core/socket/SocketRouter.js';
import { getSocketRouterState } from './_internals.js';

describe('socket middleware state', () => {
  it('does not leak chained middleware into later plain routes via on()', () => {
    const router = new SocketRouter(null);
    const auth = async (req, res, next) => next();
    const handler = async () => {};

    router.middleware(auth).on('first:event', handler);
    router.on('second:event', handler);

    const events = getSocketRouterState(router).events();
    assert.deepEqual(events['first:event'].middleware, [auth]);
    assert.deepEqual(events['second:event'].middleware, []);
    assert.equal('currentMiddleware' in router, false);
    assert.deepEqual(getSocketRouterState(router).currentMiddleware(), []);
  });

  it('does not leak chained middleware into later plain routes via group()', () => {
    const router = new SocketRouter(null);
    const auth = async (req, res, next) => next();
    const handler = async () => {};

    router.middleware(auth).group({}, () => {
      router.on('grouped:event', handler);
    });
    router.on('plain:event', handler);

    const events = getSocketRouterState(router).events();
    assert.deepEqual(events['grouped:event'].middleware, [auth]);
    assert.deepEqual(events['plain:event'].middleware, []);
    assert.equal('currentMiddleware' in router, false);
  });

  it('restores middleware state when a chained group callback throws', () => {
    const router = new SocketRouter(null);
    const auth = async (req, res, next) => next();
    const handler = async () => {};

    assert.throws(() => {
      router.middleware(auth).group({}, () => {
        throw new Error('group failed');
      });
    });

    assert.deepEqual(getSocketRouterState(router).currentMiddleware(), []);
    router.on('after:event', handler);
    const events = getSocketRouterState(router).events();
    assert.deepEqual(events['after:event'].middleware, []);
  });

  it('normalizes middleware factories at registration time', () => {
    const router = new SocketRouter(null);
    let factoryCalls = 0;
    const mwFn = async (req, res, next) => next();
    const factory = {
      middleware: () => {
        factoryCalls++;
        return mwFn;
      }
    };
    const handler = async () => {};

    router.middleware(factory).on('factory:event', handler);

    const events = getSocketRouterState(router).events();
    assert.deepEqual(events['factory:event'].middleware, [mwFn]);
    assert.equal(factoryCalls, 1);
  });

  it('leaves async middleware factories unresolved at registration', () => {
    const router = new SocketRouter(null);
    let factoryCalls = 0;
    const factory = {
      middleware: async () => {
        factoryCalls++;
        return async (req, res, next) => next();
      }
    };
    const handler = async () => {};

    router.middleware(factory).on('async-factory:event', handler);

    const events = getSocketRouterState(router).events();
    assert.equal(factoryCalls, 0);
    assert.equal(events['async-factory:event'].middleware[0], factory);
  });

  it('keeps sync factories returning a promise unresolved at registration', () => {
    const router = new SocketRouter(null);
    let factoryCalls = 0;
    const mwFn = async (req, res, next) => next();
    const factory = {
      middleware: () => {
        factoryCalls++;
        return Promise.resolve(mwFn);
      }
    };
    const handler = async () => {};

    router.middleware(factory).on('promise-factory:event', handler);

    const events = getSocketRouterState(router).events();
    assert.equal(factoryCalls, 1);
    assert.equal(events['promise-factory:event'].middleware[0], factory);
  });

  it('registers sync factories returning a catch less thenable', async () => {
    const router = new SocketRouter(null);
    let factoryCalls = 0;
    const mwFn = async (req, res, next) => next();
    const factory = {
      middleware: () => {
        factoryCalls++;
        return {
          then(onFulfilled) {
            onFulfilled(mwFn);
          }
        };
      }
    };
    const handler = async () => {};

    assert.doesNotThrow(() => router.middleware(factory).on('thenable-factory:event', handler));

    const events = getSocketRouterState(router).events();
    assert.equal(factoryCalls, 1);
    assert.equal(events['thenable-factory:event'].middleware[0], factory);
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('swallows rejecting promise probes at registration', async () => {
    const router = new SocketRouter(null);
    const factory = {
      middleware: () => Promise.reject(new Error('probe boom'))
    };
    const handler = async () => {};

    assert.doesNotThrow(() => router.middleware(factory).on('rejecting-factory:event', handler));

    const events = getSocketRouterState(router).events();
    assert.equal(events['rejecting-factory:event'].middleware[0], factory);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('surfaces sync factory errors at registration', () => {
    const router = new SocketRouter(null);

    assert.throws(() => router.middleware({
      middleware: () => {
        throw new Error('factory boom');
      }
    }), /factory boom/);
  });

  it('rejects invalid handler entries at registration', () => {
    const router = new SocketRouter(null);

    assert.throws(() => router.on('bad:event', 42), /invalid socket handler or middleware/);
    assert.throws(() => router.on('bad2:event', async (req, res, next) => next(), null), /invalid socket handler or middleware/);
    assert.throws(() => router.on('bad3:event'), /invalid socket handler or middleware/);
  });

  it('registers routes from a callback only group', () => {
    const router = new SocketRouter(null);
    const handler = async () => {};

    router.group(() => {
      router.on('cb:event', handler);
    });

    const events = getSocketRouterState(router).events();
    assert.ok(events['cb:event']);
    assert.deepEqual(events['cb:event'].middleware, []);
  });
});
