/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Config from '../core/support/Config.js';

describe('Config deep freeze', () => {
  it('deeply freezes configuration objects and nested properties', () => {
    const rawConfig = {
      app: {
        name: 'dframework',
        meta: {
          version: '1.0',
          tags: ['web', 'native']
        }
      }
    };

    Config.register('testFreeze', rawConfig);
    const resolved = Config.get('testFreeze');

    assert.ok(Object.isFrozen(resolved));
    assert.ok(Object.isFrozen(resolved.app));
    assert.ok(Object.isFrozen(resolved.app.meta));
    assert.ok(Object.isFrozen(resolved.app.meta.tags));

    assert.throws(() => {
      resolved.app.name = 'mutated';
    }, TypeError);

    assert.throws(() => {
      resolved.app.meta.version = '2.0';
    }, TypeError);

    assert.throws(() => {
      resolved.app.meta.tags.push('new');
    }, TypeError);
  });

  it('freezes nested objects even when parent is already frozen', () => {
    const nested = { secret: '123' };
    const preFrozen = Object.freeze({
      child: nested
    });

    Config.register('preFrozenTest', preFrozen);
    const resolved = Config.get('preFrozenTest');

    assert.ok(Object.isFrozen(resolved));
    assert.ok(Object.isFrozen(resolved.child));
    assert.throws(() => {
      resolved.child.secret = 'mutated';
    }, TypeError);
  });
});