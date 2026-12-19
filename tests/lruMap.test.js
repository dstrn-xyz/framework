/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import LruMap from '../core/support/LruMap.js';

describe('LruMap', () => {
  it('rejects invalid maxSize', () => {
    assert.throws(() => new LruMap(0), /positive integer/);
    assert.throws(() => new LruMap(-1), /positive integer/);
    assert.throws(() => new LruMap(1.5), /positive integer/);
    assert.throws(() => new LruMap('a'), /positive integer/);
  });

  it('set/get/has/size behave like Map', () => {
    const l = new LruMap(3);
    l.set('a', 1);
    l.set('b', 2);
    assert.equal(l.get('a'), 1);
    assert.equal(l.get('b'), 2);
    assert.equal(l.has('a'), true);
    assert.equal(l.has('z'), false);
    assert.equal(l.size, 2);
    assert.equal(l.maxSize, 3);
  });

  it('evicts least recently used entry on overflow', () => {
    const l = new LruMap(2);
    l.set('a', 1);
    l.set('b', 2);
    l.get('a');
    l.set('c', 3);
    assert.equal(l.has('a'), true);
    assert.equal(l.has('b'), false);
    assert.equal(l.has('c'), true);
    assert.equal(l.size, 2);
  });

  it('get on miss returns undefined', () => {
    const l = new LruMap(2);
    l.set('a', 1);
    assert.equal(l.get('missing'), undefined);
  });

  it('delete clears entries', () => {
    const l = new LruMap(3);
    l.set('a', 1);
    l.set('b', 2);
    assert.equal(l.delete('a'), true);
    assert.equal(l.delete('a'), false);
    assert.equal(l.has('a'), false);
    assert.equal(l.size, 1);
  });

  it('clear empties everything', () => {
    const l = new LruMap(3);
    l.set('a', 1);
    l.set('b', 2);
    l.clear();
    assert.equal(l.size, 0);
    assert.equal(l.has('a'), false);
  });

  it('update via set touches the entry without growing size', () => {
    const l = new LruMap(2);
    l.set('a', 1);
    l.set('b', 2);
    l.set('a', 99);
    assert.equal(l.get('a'), 99);
    assert.equal(l.size, 2);
    l.set('c', 3);
    assert.equal(l.has('a'), true);
    assert.equal(l.has('b'), false);
  });

  it('entries yields current keys and values', () => {
    const l = new LruMap(3);
    l.set('a', 1);
    l.set('b', 2);
    const out = {};
    for (const [k, v] of l.entries()) out[k] = v;
    assert.deepEqual(out, { a: 1, b: 2 });
  });

  it('eviction order is LRU not FIFO', () => {
    const l = new LruMap(3);
    l.set('a', 1);
    l.set('b', 2);
    l.set('c', 3);
    l.get('a');
    l.set('d', 4);
    assert.equal(l.has('a'), true);
    assert.equal(l.has('b'), false);
    assert.equal(l.has('c'), true);
    assert.equal(l.has('d'), true);
  });

  it('keys values and entries iterate in current order without touching recency', () => {
    const l = new LruMap(3);
    l.set('a', 1);
    l.set('b', 2);
    l.set('c', 3);
    assert.deepEqual([...l.keys()], ['c', 'b', 'a']);
    assert.deepEqual([...l.values()], [3, 2, 1]);
    assert.deepEqual([...l.entries()], [['c', 3], ['b', 2], ['a', 1]]);
    assert.deepEqual([...l], [['c', 3], ['b', 2], ['a', 1]]);
    l.set('d', 4);
    assert.equal(l.has('a'), false);
    assert.equal(l.has('d'), true);
    assert.deepEqual([...l.keys()], ['d', 'c', 'b']);
  });

  it('keys values and entries reflect deletes', () => {
    const l = new LruMap(3);
    l.set('a', 1);
    l.set('b', 2);
    l.delete('a');
    assert.deepEqual([...l.keys()], ['b']);
    assert.deepEqual([...l.values()], [2]);
    assert.deepEqual([...l.entries()], [['b', 2]]);
  });

  it('iteration iterators are empty on an empty map', () => {
    const l = new LruMap(2);
    assert.deepEqual([...l.keys()], []);
    assert.deepEqual([...l.values()], []);
    assert.deepEqual([...l.entries()], []);
    assert.equal(l.keys().next().done, true);
  });

  it('forEach calls back with value key and map and honours thisArg', () => {
    const l = new LruMap(3);
    l.set('a', 1);
    l.set('b', 2);
    const ctx = { seen: [] };
    l.forEach(function (value, key, map) {
      assert.equal(map, l);
      this.seen.push([key, value]);
    }, ctx);
    assert.deepEqual(ctx.seen, [['b', 2], ['a', 1]]);
    l.set('c', 3);
    l.set('d', 4);
    assert.equal(l.has('a'), false);
  });

  it('oldestKey returns the key of the least recently used entry', () => {
    const l = new LruMap(3);
    assert.equal(l.oldestKey, undefined);
    l.set('a', 1);
    l.set('b', 2);
    assert.equal(l.oldestKey, 'a');
    l.get('a');
    assert.equal(l.oldestKey, 'b');
  });
});