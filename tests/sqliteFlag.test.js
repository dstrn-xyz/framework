import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { needsSqliteFlag, sqliteFlagArgs } from '../core/support/SqliteFlag.js';

describe('sqlite flag gating', () => {
  it('requires the flag on node 22.5 through 22.12', () => {
    assert.equal(needsSqliteFlag('22.5.0'), true);
    assert.equal(needsSqliteFlag('22.10.0'), true);
    assert.equal(needsSqliteFlag('22.11.0'), true);
    assert.equal(needsSqliteFlag('22.12.0'), true);
  });

  it('requires the flag on node 23.0 through 23.3', () => {
    assert.equal(needsSqliteFlag('23.0.0'), true);
    assert.equal(needsSqliteFlag('23.3.0'), true);
  });

  it('does not require the flag below 22.5 or from 22.13 and 23.4 on', () => {
    assert.equal(needsSqliteFlag('22.4.0'), false);
    assert.equal(needsSqliteFlag('22.13.0'), false);
    assert.equal(needsSqliteFlag('23.4.0'), false);
    assert.equal(needsSqliteFlag('23.11.0'), false);
    assert.equal(needsSqliteFlag('24.0.0'), false);
    assert.equal(needsSqliteFlag('20.19.0'), false);
  });

  it('returns the flag argument only when gated', () => {
    assert.deepEqual(sqliteFlagArgs('22.9.0'), ['--experimental-sqlite']);
    assert.deepEqual(sqliteFlagArgs('24.15.0'), []);
  });
});
