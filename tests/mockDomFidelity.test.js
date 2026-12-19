/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMockDb, createMockRes } from './_mocks.js';
import { MockElement, MockTextNode, setupDomEnvironment, mountComponent } from './_dom.js';
import {
  viewCompilerBridge,
  getMemoryDriverState,
  getDatabaseDriverState,
  getModelQueryOps,
  getSessionOps,
  updateFilesWithClassMap,
  getCssOptimizerState,
  getSocketRouterState,
  getSchedulerState,
  getModelState,
  setTableQueryState
} from './_internals.js';

describe('mock response serialization', () => {
  it('json stores the serialized body and pushes it to chunks', () => {
    const res = createMockRes();
    res.json({ a: 1 });
    assert.equal(res._state.body, '{"a":1}');
    assert.equal(res._state.headers['Content-Type'], 'application/json');
    assert.equal(Buffer.concat(res._state.chunks).toString(), '{"a":1}');
  });

  it('json throws on circular and BigInt payloads like the real response', () => {
    const res = createMockRes();
    const circular = {};
    circular.self = circular;
    assert.throws(() => res.json(circular), TypeError);
    assert.throws(() => res.json({ n: 1n }), TypeError);
  });

  it('redirect sets the Location header', () => {
    const res = createMockRes();
    res.redirect('/dashboard', 301);
    assert.equal(res._state.headers['Location'], '/dashboard');
    assert.equal(res._state.redirectUrl, '/dashboard');
    assert.equal(res._state.statusCode, 301);
  });
});

describe('mock database strictness', () => {
  it('throws on unrecognized statements', async () => {
    const db = createMockDb();
    await assert.rejects(() => db.query('TRUNCATE TABLE users'), /unrecognized sql statement in mock db/);
    await assert.rejects(() => db.query('PRAGMA table_info(users)'), /unrecognized sql statement in mock db/);
    await assert.rejects(() => db.query('SHOW TABLES'), /unrecognized sql statement in mock db/);
  });

  it('throws on unrecognized where conditions instead of matching every row', async () => {
    const db = createMockDb();
    db.seed('users', [{ id: 1, age: 30 }]);
    await assert.rejects(
      () => db.query('SELECT * FROM users WHERE age BETWEEN ? AND ?', [18, 40]),
      /unrecognized where condition in mock db/
    );
    await assert.rejects(
      () => db.query('SELECT * FROM users WHERE id = ? OR id = ?', [1, 2]),
      /unrecognized where condition in mock db/
    );
    await assert.rejects(
      () => db.query('SELECT * FROM users WHERE name LIKE ?', ['a%']),
      /unrecognized where condition in mock db/
    );
  });

  it('honors order by and limit instead of ignoring them', async () => {
    const db = createMockDb();
    db.seed('items', [
      { id: 2, name: 'b' },
      { id: 1, name: 'a' },
      { id: 3, name: 'c' }
    ]);
    const desc = await db.query('SELECT * FROM items ORDER BY `id` DESC LIMIT 2');
    assert.deepEqual(desc.map((r) => r.id), [3, 2]);
    const page = await db.query('SELECT * FROM items ORDER BY id ASC LIMIT 1 OFFSET 1');
    assert.deepEqual(page.map((r) => r.id), [2]);
    const offsetOnly = await db.query('SELECT * FROM items WHERE id > ? ORDER BY id ASC OFFSET 1', [0]);
    assert.deepEqual(offsetOnly.map((r) => r.id), [2, 3]);
  });

  it('throws on placeholder limits and literal insert values', async () => {
    const db = createMockDb();
    db.seed('items', [{ id: 1, name: 'a' }]);
    await assert.rejects(() => db.query('SELECT * FROM items LIMIT ?', [1]), /unrecognized limit in mock db/);
    await assert.rejects(
      () => db.query("INSERT INTO items (id, name) VALUES (9, 'nine')"),
      /unrecognized insert values in mock db/
    );
    const rows = await db.query('SELECT * FROM items');
    assert.deepEqual(rows.map((r) => r.id), [1]);
  });

  it('inserts every values group of a multi row insert and throws on arity mismatch', async () => {
    const db = createMockDb();
    const res = await db.query('INSERT INTO items (id, name) VALUES (?, ?), (?, ?)', [1, 'a', 2, 'b']);
    assert.equal(res.affectedRows, 2);
    assert.deepEqual(db.getTableRows('items').map((r) => r.name), ['a', 'b']);
    await assert.rejects(
      () => db.query('INSERT INTO items (id, name) VALUES (?)', [3]),
      /unrecognized insert values in mock db/
    );
    assert.equal(db.getTableRows('items').length, 2);
    await assert.rejects(
      () => db.query('INSERT INTO items (id, name) VALUES (?, ?), (?)', [3, 'c', 4]),
      /unrecognized insert values in mock db/
    );
    assert.equal(db.getTableRows('items').length, 2, 'a rejected multi row insert stores no partial rows');
  });

  it('does not mistake a bare limit column for a limit clause', async () => {
    const db = createMockDb();
    db.seed('items', [{ id: 1, limit: 5 }, { id: 2, limit: 1 }]);
    const rows = await db.query('SELECT * FROM items WHERE limit > ?', [3]);
    assert.deepEqual(rows.map((r) => r.id), [1]);
    const commaForm = await db.query('SELECT * FROM items ORDER BY id ASC LIMIT 1,1');
    assert.deepEqual(commaForm.map((r) => r.id), [2]);
  });

  it('throws on inserts without a column list and on unrecognized set clauses', async () => {
    const db = createMockDb();
    db.seed('items', [{ id: 1, name: 'a' }]);
    await assert.rejects(() => db.query('INSERT INTO items VALUES (?)', [9]), /unrecognized insert in mock db/);
    await assert.rejects(
      () => db.query('UPDATE items SET name = name + ? WHERE id = ?', ['x', 1]),
      /unrecognized set clause in mock db/
    );
    const rows = await db.query('SELECT * FROM items');
    assert.equal(rows[0].name, 'a');
  });

  it('update and delete honor order and limit', async () => {
    const db = createMockDb();
    db.seed('logs', [
      { id: 1, level: 'debug' },
      { id: 2, level: 'debug' },
      { id: 3, level: 'debug' }
    ]);
    const updated = await db.query('UPDATE logs SET level = ? WHERE level = ? ORDER BY id ASC LIMIT 2', ['info', 'debug']);
    assert.equal(updated.affectedRows, 2);
    assert.deepEqual(db.getTableRows('logs').map((r) => r.level), ['info', 'info', 'debug']);
    const deleted = await db.query('DELETE FROM logs WHERE level = ? ORDER BY id DESC LIMIT 1', ['info']);
    assert.equal(deleted.affectedRows, 1);
    assert.deepEqual(db.getTableRows('logs').map((r) => r.id), [1, 3]);
  });
});

describe('internals bridges reject wrong instances', () => {
  it('driver and optimizer bridges throw TypeError', () => {
    assert.throws(() => getMemoryDriverState({}), TypeError);
    assert.throws(() => getDatabaseDriverState({}), TypeError);
    assert.throws(() => updateFilesWithClassMap({}, {}), TypeError);
    assert.throws(() => getCssOptimizerState({}).updateFilesWithClassMap({}), TypeError);
  });

  it('state bridges throw TypeError when the instance record is missing', () => {
    assert.throws(() => getSchedulerState({}).tasks(), TypeError);
    assert.throws(() => getSocketRouterState({}).clients(), TypeError);
    assert.throws(() => getModelState(null), TypeError);
    assert.throws(() => getModelState({}), TypeError);
    assert.throws(() => setTableQueryState(null, {}), TypeError);
  });

  it('query, session and compiler bridges throw TypeError', async () => {
    assert.throws(() => getModelQueryOps(null), TypeError);
    assert.throws(() => getModelQueryOps({}), TypeError);
    assert.throws(() => getSessionOps(null), TypeError);
    await assert.rejects(() => viewCompilerBridge.compileViewToCode({}, 'home'), TypeError);
  });
});

describe('mock dom selector semantics', () => {
  it('matches checked and disabled and honors the child combinator', () => {
    const root = new MockElement('SECTION');
    const outer = new MockElement('DIV');
    outer.setAttribute('id', 'o');
    const input = new MockElement('INPUT');
    input.setAttribute('type', 'checkbox');
    input.checked = true;
    const nested = new MockElement('SPAN');
    const deep = new MockElement('INPUT');
    nested.appendChild(deep);
    outer.appendChild(input);
    outer.appendChild(nested);
    root.appendChild(outer);
    assert.deepEqual(root.querySelectorAll('input:checked'), [input]);
    assert.deepEqual(root.querySelectorAll('#o > input'), [input]);
    assert.deepEqual(root.querySelectorAll('#o input'), [input, deep]);
    assert.throws(() => root.querySelectorAll('#o >> input'), /unsupported selector syntax/);
    assert.throws(() => root.querySelectorAll('#o >'), /unsupported selector syntax/);
  });
});

describe('mock dom event, clone and focus semantics', () => {
  it('stopImmediatePropagation halts remaining listeners and bubbling', () => {
    const parent = new MockElement('DIV');
    const child = new MockElement('BUTTON');
    parent.appendChild(child);
    const calls = [];
    child.addEventListener('click', (event) => {
      calls.push('first');
      event.stopImmediatePropagation();
    });
    child.addEventListener('click', () => calls.push('second'));
    parent.addEventListener('click', () => calls.push('parent'));
    child.click();
    assert.deepEqual(calls, ['first']);
  });

  it('deep clone copies text nodes in order', () => {
    const el = new MockElement('DIV');
    el.appendChild(new MockTextNode('a'));
    const span = new MockElement('SPAN');
    span.appendChild(new MockTextNode('b'));
    el.appendChild(span);
    el.appendChild(new MockTextNode('c'));

    const clone = el.cloneNode(true);
    assert.notEqual(clone, el);
    assert.deepEqual(clone.childNodes.map((n) => n.nodeType), [3, 1, 3]);
    assert.equal(clone.textContent, 'abc');
    assert.equal(clone.children[0].tagName, 'SPAN');
    assert.notEqual(clone.children[0], span);
  });

  it('focus and blur maintain document activeElement', () => {
    const teardown = setupDomEnvironment();
    try {
      const el = globalThis.document.createElement('div');
      globalThis.document.body.appendChild(el);
      assert.equal(globalThis.document.activeElement, globalThis.document.body);
      el.focus();
      assert.equal(globalThis.document.activeElement, el);
      el.blur();
      assert.equal(globalThis.document.activeElement, globalThis.document.body);
    } finally {
      teardown();
    }
    assert.equal(globalThis.window, undefined);
    assert.equal(globalThis.document, undefined);
  });

  it('mountComponent throws with the last snapshot when the tree never stabilizes', async () => {
    const teardown = setupDomEnvironment();
    let timer = null;
    try {
      const el = new MockElement('DIV');
      let tick = 0;
      el.connectedCallback = () => {
        timer = setInterval(() => {
          tick += 1;
          el.textContent = `tick-${tick}`;
        }, 2);
      };
      await assert.rejects(
        () => mountComponent(el),
        (err) => err.message.includes('did not reach a stable snapshot') && err.message.includes('tick-')
      );
    } finally {
      if (timer) clearInterval(timer);
      teardown();
    }
  });

  it('mountComponent returns the element once the tree is stable', async () => {
    const teardown = setupDomEnvironment();
    try {
      const el = new MockElement('DIV');
      el.connectedCallback = () => {};
      const mounted = await mountComponent(el);
      assert.equal(mounted, el);
    } finally {
      teardown();
    }
  });
});
