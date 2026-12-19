/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMockDb } from './_mocks.js';

describe('mock database sql verification and emulation', () => {
  let db;

  beforeEach(() => {
    db = createMockDb();
  });

  it('detects parameter count mismatch when placeholders exceed provided params', async () => {
    await assert.rejects(
      () => db.query('SELECT * FROM users WHERE email = ? AND status = ?', ['testdstrn.xyz']),
      (err) => {
        assert.ok(err.message.includes('sql parameter mismatch'));
        assert.ok(err.message.includes('expected 2'));
        assert.ok(err.message.includes('received 1'));
        return true;
      }
    );
  });

  it('detects parameter count mismatch when params exceed placeholders', async () => {
    await assert.rejects(
      () => db.query('SELECT * FROM users WHERE email = ?', ['testdstrn.xyz', 'active']),
      (err) => {
        assert.ok(err.message.includes('sql parameter mismatch'));
        assert.ok(err.message.includes('expected 1'));
        assert.ok(err.message.includes('received 2'));
        return true;
      }
    );
  });

  it('ignores question marks inside string literals and backticks', async () => {
    const res = await db.query("SELECT * FROM users WHERE note = 'what?' AND `col?` = ?", ['ok']);
    assert.ok(Array.isArray(res));
    assert.equal(db.calls.length, 1);
  });

  it('executes insert and stores rows in memory', async () => {
    const insertRes = await db.query('INSERT INTO `users` (`name`, `email`) VALUES (?, ?)', ['tarou', 'taroudstrn.xyz']);
    assert.equal(insertRes.affectedRows, 1);
    assert.equal(insertRes.insertId, 1);

    const selectRes = await db.query('SELECT * FROM users');
    assert.equal(selectRes.length, 1);
    assert.equal(selectRes[0].name, 'tarou');
    assert.equal(selectRes[0].email, 'taroudstrn.xyz');
    assert.equal(selectRes[0].id, 1);
  });

  it('supports seed helper and table queries', async () => {
    db.table('posts').seed('posts', [
      { id: 10, title: 'first post', author_id: 1 },
      { id: 11, title: 'second post', author_id: 2 }
    ]);

    const rows = await db.table('posts').query('SELECT * FROM posts');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].title, 'first post');
    assert.equal(rows[1].title, 'second post');

    const countRes = await db.query('SELECT COUNT(*) FROM posts');
    assert.equal(countRes[0].count, 2);
  });

  it('executes update and delete operations on in memory table', async () => {
    db.seed('items', [
      { id: 1, name: 'alpha' },
      { id: 2, name: 'beta' }
    ]);

    const updateRes = await db.query('UPDATE items SET name = ? WHERE id = ?', ['gamma', 1]);
    assert.equal(updateRes.affectedRows, 1);

    const afterUpdate = await db.query('SELECT * FROM items WHERE id = ?', [1]);
    assert.equal(afterUpdate.length, 1);
    assert.equal(afterUpdate[0].name, 'gamma');

    const deleteRes = await db.query('DELETE FROM items WHERE id = ?', [1]);
    assert.equal(deleteRes.affectedRows, 1);

    const remaining = await db.query('SELECT * FROM items');
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, 2);
    assert.equal(remaining[0].name, 'beta');
  });
});
