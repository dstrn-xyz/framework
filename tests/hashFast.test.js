/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Hash from '../core/support/Hash.js';
import Config from '../core/support/Config.js';
import { resetPepperCache } from './_internals.js';

describe('Hash.fast pepper enforcement', () => {
  beforeEach(() => {
    Config.register('app', {});
    resetPepperCache();
  });

  it('throws when APP_KEY is missing', () => {
    assert.throws(
      () => Hash.fast('token'),
      { message: /APP_KEY is not configured/ }
    );
  });

  it('revalidates and updates pepper when APP_KEY changes or is cleared', () => {
    Config.register('app', { key: 'configured-app-key-1234567890' });
    const h1 = Hash.fast('token');
    assert.equal(Hash.fast('token'), h1);

    Config.register('app', { key: 'rotated-app-key-0987654321' });
    const h2 = Hash.fast('token');
    assert.notEqual(h1, h2);

    Config.register('app', {});
    assert.throws(
      () => Hash.fast('token'),
      { message: /APP_KEY is not configured/ }
    );
  });

  it('uses the new pepper after _resetPepperCache', () => {
    Config.register('app', { key: 'first-key-aaaaaaaaaaaaaaaaaa' });
    const h1 = Hash.fast('token');

    Config.register('app', { key: 'second-key-bbbbbbbbbbbbbbbbb' });
    resetPepperCache();
    const h2 = Hash.fast('token');

    assert.notEqual(h1, h2);
  });

  it('produces a deterministic hash for the same key and input', () => {
    Config.register('app', { key: 'stable-key-33333333333333' });
    const a = Hash.fast('value');
    const b = Hash.fast('value');
    assert.equal(a, b);
    assert.equal(a.length, 64);
  });
});