/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export default class MemorySink {
  #buffer;
  #head;
  #size;

  constructor(options = {}) {
    this.maxEntries = Number.isInteger(options.maxEntries) ? options.maxEntries : 100;
    this.#buffer = new Array(this.maxEntries);
    this.#head = 0;
    this.#size = 0;
  }

  get snapshots() {
    if (this.#size === 0) return [];
    const result = new Array(this.#size);
    const start = this.#size < this.maxEntries ? 0 : this.#head;
    for (let i = 0; i < this.#size; i++) {
      result[i] = this.#buffer[(start + i) % this.maxEntries];
    }
    return result;
  }

  handle(snapshot) {
    if (!snapshot) return;
    this.#buffer[this.#head] = snapshot;
    this.#head = (this.#head + 1) % this.maxEntries;
    if (this.#size < this.maxEntries) {
      this.#size++;
    }
  }

  latest() {
    if (this.#size === 0) return null;
    const lastIndex = (this.#head - 1 + this.maxEntries) % this.maxEntries;
    return this.#buffer[lastIndex];
  }

  find(predicate) {
    const all = this.snapshots;
    if (typeof predicate !== 'function') return all;
    return all.filter(predicate);
  }

  clear() {
    this.#buffer = new Array(this.maxEntries);
    this.#head = 0;
    this.#size = 0;
    return this;
  }

  drain() {
    return Promise.resolve();
  }

  close() {
    this.clear();
    return Promise.resolve();
  }
}
