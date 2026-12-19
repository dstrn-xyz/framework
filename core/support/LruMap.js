/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';

function makeNode(key, value) {
  return { key, value, prev: null, next: null };
}

class LruMap {
  #maxSize;
  #map;
  #head;
  #tail;

  constructor(maxSize) {
    if (!Number.isInteger(maxSize) || maxSize <= 0) {
      throw new DiagnosticError('LruMap maxSize must be a positive integer', {
        for: 'maxSize',
        received: maxSize,
        expected: 'a positive integer greater than 0',
        tip: 'pass a positive integer like new LruMap(200)'
      });
    }
    this.#maxSize = maxSize;
    this.#map = new Map();
    this.#head = null;
    this.#tail = null;
  }

  #touch(node) {
    if (node === this.#head) return;
    this.#unlink(node);
    this.#prepend(node);
  }

  #unlink(node) {
    const { prev, next } = node;
    if (prev) prev.next = next;
    else this.#head = next;
    if (next) next.prev = prev;
    else this.#tail = prev;
    node.prev = null;
    node.next = null;
  }

  #prepend(node) {
    node.next = this.#head;
    if (this.#head) this.#head.prev = node;
    else this.#tail = node;
    this.#head = node;
  }

  get(key) {
    const node = this.#map.get(key);
    if (!node) return undefined;
    this.#touch(node);
    return node.value;
  }

  has(key) {
    return this.#map.has(key);
  }

  set(key, value) {
    const existing = this.#map.get(key);
    if (existing) {
      existing.value = value;
      this.#touch(existing);
      return this;
    }
    const node = makeNode(key, value);
    this.#map.set(key, node);
    this.#prepend(node);
    if (this.#map.size > this.#maxSize) {
      const evicted = this.#tail;
      this.#unlink(evicted);
      this.#map.delete(evicted.key);
    }
    return this;
  }

  delete(key) {
    const node = this.#map.get(key);
    if (!node) return false;
    this.#unlink(node);
    this.#map.delete(key);
    return true;
  }

  clear() {
    this.#map.clear();
    this.#head = null;
    this.#tail = null;
  }

  get size() {
    return this.#map.size;
  }

  get maxSize() {
    return this.#maxSize;
  }

  get oldestKey() {
    return this.#tail?.key;
  }

  *entries() {
    let curr = this.#head;
    while (curr) {
      const next = curr.next;
      yield [curr.key, curr.value];
      curr = next;
    }
  }

  *keys() {
    for (const [key] of this.entries()) yield key;
  }

  *values() {
    for (const [, value] of this.entries()) yield value;
  }

  forEach(callback, thisArg) {
    for (const [key, value] of this.entries()) {
      callback.call(thisArg, value, key, this);
    }
  }

  [Symbol.iterator]() {
    return this.entries();
  }
}

export default LruMap;