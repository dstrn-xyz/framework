/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installState, hasOwnState } from '../core/support/StateRecord.js';

describe('state record helper', () => {
  it('installs a non enumerable record with an immutable binding', () => {
    const sym = Symbol('probeState');
    const obj = {};
    const record = { value: 1 };
    assert.equal(installState(obj, sym, record), record);
    const desc = Object.getOwnPropertyDescriptor(obj, sym);
    assert.equal(desc.enumerable, false);
    assert.equal(desc.writable, false);
    assert.equal(desc.configurable, false);
    assert.deepEqual(Object.keys(obj), []);
    assert.equal(Object.getOwnPropertySymbols({ ...obj }).includes(sym), false);
    assert.equal(obj[sym], record);
    assert.equal(hasOwnState(obj, sym), true);
  });

  it('throws on reinstall with a different record and keeps the same record idempotent', () => {
    const sym = Symbol('probeStateAgain');
    const obj = {};
    const first = installState(obj, sym, { n: 1 });
    assert.equal(installState(obj, sym, first), first);
    assert.throws(() => installState(obj, sym, { n: 2 }), TypeError);
    assert.equal(obj[sym].n, 1);
  });

  it('installs through a prototype accessor backed by a private field', () => {
    const sym = Symbol('probeAccessorState');
    class Backed {
      #record;
      get [sym]() { return #record in this ? this.#record : undefined; }
      set [sym](value) { this.#record = value; }
      read() { return this.#record; }
    }
    const instance = new Backed();
    const record = { n: 1 };
    assert.equal(installState(instance, sym, record), record);
    assert.equal(instance.read(), record);
    assert.equal(Object.getOwnPropertyDescriptor(instance, sym), undefined);
    assert.throws(() => installState(instance, sym, { n: 2 }), TypeError);
    const unbranded = Object.create(Backed.prototype);
    const fallback = { n: 3 };
    assert.equal(installState(unbranded, sym, fallback), fallback);
    assert.equal(unbranded[sym], fallback);
    assert.equal(hasOwnState(unbranded, sym), true);
  });

  it('keeps the wrapped record when installing through a proxy', () => {
    const sym = Symbol('probeProxyState');
    const target = {};
    const record = installState(target, sym, { n: 1 });
    const proxy = new Proxy(target, {});
    assert.equal(installState(proxy, sym, { n: 2 }), record);
    assert.equal(target[sym].n, 1);
  });

  it('distinguishes own records from inherited records on constructors', () => {
    const sym = Symbol('probeClassState');
    class Base { }
    class Child extends Base { }
    installState(Base, sym, { origin: 'base' });
    assert.equal(Object.getOwnPropertyDescriptor(Child, sym), undefined);
    assert.equal(hasOwnState(Child, sym), false);
    installState(Child, sym, { origin: 'child' });
    assert.equal(Child[sym].origin, 'child');
    assert.equal(Base[sym].origin, 'base');
  });

  it('fails loud on non object targets and frozen objects', () => {
    const sym = Symbol('probeFail');
    assert.throws(() => installState(null, sym, {}), TypeError);
    assert.throws(() => installState('text', sym, {}), TypeError);
    assert.throws(() => installState({}, sym, null), TypeError);
    const frozen = Object.freeze({});
    assert.throws(() => installState(frozen, sym, {}), (err) => err instanceof TypeError && /cannot install state record/.test(err.message));
    assert.equal(hasOwnState(null, sym), false);
    assert.equal(hasOwnState({}, sym), false);
  });
});
