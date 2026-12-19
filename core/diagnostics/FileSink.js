/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import { projectBasePath } from '../support/BasePath.js';

export default class FileSink {
  #stream;
  #closed;

  constructor(options = {}) {
    const basePath = options.basePath || projectBasePath();
    this.filePath = options.path
      ? (path.isAbsolute(options.path) ? options.path : path.resolve(basePath, options.path))
      : path.join(basePath, 'storage/framework/tracking/requests.ndjson');
    this.#stream = null;
    this.#closed = false;
  }

  #getStream() {
    if (this.#stream && !this.#closed) return this.#stream;
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.#stream = fs.createWriteStream(this.filePath, { flags: 'a' });
    this.#stream.on('error', (err) => {
      try { this.#stream?.destroy(); } catch {}
      this.#stream = null;
    });
    return this.#stream;
  }

  handle(snapshot) {
    if (!snapshot || this.#closed) return;
    const stream = this.#getStream();
    if (!stream) return;
    const line = JSON.stringify(snapshot) + '\n';
    stream.write(line);
  }

  drain() {
    if (!this.#stream || this.#closed || this.#stream.destroyed || !this.#stream.writable) {
      return Promise.resolve();
    }
    if (!this.#stream.writableNeedDrain) {
      return new Promise((resolve) => {
        this.#stream.write('', () => resolve());
      });
    }
    return new Promise((resolve) => {
      const onDrain = () => {
        cleanup();
        this.#stream?.write('', () => resolve());
      };
      const onEnd = () => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        this.#stream?.removeListener('drain', onDrain);
        this.#stream?.removeListener('error', onEnd);
        this.#stream?.removeListener('close', onEnd);
      };
      this.#stream.once('drain', onDrain);
      this.#stream.once('error', onEnd);
      this.#stream.once('close', onEnd);
    });
  }

  close() {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    if (!this.#stream || this.#stream.destroyed) return Promise.resolve();
    return new Promise((resolve) => {
      const onFinish = () => {
        this.#stream = null;
        resolve();
      };
      this.#stream.once('error', onFinish);
      this.#stream.once('close', onFinish);
      this.#stream.end(onFinish);
    });
  }
}
