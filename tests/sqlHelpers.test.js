/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeIdentifier,
  escapeColumn,
  sanitizeColumn,
  sqlValue,
  resolveTimestampValue,
  groupIndexColumns,
  wrapColumn,
  wrapTable
} from '../core/database/SqlHelpers.js';
import Model from '../core/database/Model.js';
import { getActiveApp, setActiveApp, clearActiveApp } from './_internals.js';
import {
  normalizeSqlShape,
  extractTable,
  extractWhereColumns,
  extractOrderByColumns,
  extractTables,
  isSelectQuery,
  extractInsertColumns
} from '../core/database/SqlInspect.js';

describe('escapeColumn', () => {
  it('escapes simple column', () => {
    assert.equal(escapeColumn('id'), '`id`');
  });

  it('escapes table.column', () => {
    assert.equal(escapeColumn('users.name'), '`users`.`name`');
  });

  it('escapes table.column with alias', () => {
    assert.equal(escapeColumn('artists.name as artist_name'), '`artists`.`name` AS `artist_name`');
    assert.equal(escapeColumn('artists.name AS artist_name'), '`artists`.`name` AS `artist_name`');
  });

  it('escapes simple column with alias', () => {
    assert.equal(escapeColumn('name as user_name'), '`name` AS `user_name`');
  });

  it('handles wildcard', () => {
    assert.equal(escapeColumn('*'), '*');
    assert.equal(escapeColumn('users.*'), '`users`.*');
  });
});

describe('escapeIdentifier', () => {
  it('wraps name in backticks', () => {
    assert.equal(escapeIdentifier('users'), '`users`');
  });

  it('escapes inner backticks', () => {
    assert.equal(escapeIdentifier('my`table'), '`my``table`');
  });

  it('handles empty string', () => {
    assert.equal(escapeIdentifier(''), '``');
  });

  it('uses grammar argument when provided', () => {
    assert.equal(escapeIdentifier('users', { wrapIdentifier: (id) => `[${id}]` }), '[users]');
    assert.equal(escapeIdentifier('users', {}), '`users`');
  });

  it('preserves wildcard without quoting', () => {
    assert.equal(escapeIdentifier('*'), '*');
  });

  it('delegates to active grammar when available on app instance', () => {
    const prev = getActiveApp();
    setActiveApp({
      db: {
        grammar: {
          wrapIdentifier: (id) => `"${id}"`
        }
      }
    });
    try {
      assert.equal(escapeIdentifier('users'), '"users"');
    } finally {
      if (prev) setActiveApp(prev);
      else clearActiveApp();
    }
  });
});

describe('sanitizeColumn', () => {
  it('keeps alphanumeric, underscore, and dot', () => {
    assert.equal(sanitizeColumn('users.name_1'), 'users.name_1');
  });

  it('strips special characters', () => {
    assert.equal(sanitizeColumn('name; DROP TABLE--'), 'nameDROPTABLE');
  });

  it('strips spaces and operators', () => {
    assert.equal(sanitizeColumn('col = 1'), 'col1');
  });

  it('throws when more than two dot separated components are present', () => {
    assert.throws(() => sanitizeColumn('users.name.last'), /table.column/);
    assert.throws(() => sanitizeColumn('a.b.c.d'), /table.column/);
  });

  it('allows table.column form', () => {
    assert.equal(sanitizeColumn('users.name'), 'users.name');
  });
});

describe('sqlValue', () => {
  it('null and undefined return NULL', () => {
    assert.equal(sqlValue(null), 'NULL');
    assert.equal(sqlValue(undefined), 'NULL');
  });

  it('number returns string representation', () => {
    assert.equal(sqlValue(42), '42');
    assert.equal(sqlValue(3.14), '3.14');
  });

  it('boolean returns 1 or 0', () => {
    assert.equal(sqlValue(true), '1');
    assert.equal(sqlValue(false), '0');
  });

  it('sql function strings are quoted like regular strings', () => {
    assert.equal(sqlValue('CURRENT_TIMESTAMP'), "'CURRENT_TIMESTAMP'");
    assert.equal(sqlValue('NOW()'), "'NOW()'");
    assert.equal(sqlValue('current_timestamp'), "'current_timestamp'");
  });

  it('regular strings are quoted', () => {
    assert.equal(sqlValue('hello'), "'hello'");
  });

  it('single quotes in strings are escaped', () => {
    assert.equal(sqlValue("it's"), "'it''s'");
  });

  it('backslashes in strings are escaped', () => {
    assert.equal(sqlValue('test\\value'), "'test\\\\value'");
    assert.equal(sqlValue("test\\'inject"), "'test\\\\''inject'");
  });

  it('mysql special characters are escaped', () => {
    assert.equal(sqlValue('test\0null'), "'test\\0null'");
    assert.equal(sqlValue('test\nnewline'), "'test\\nnewline'");
    assert.equal(sqlValue('test\rcarriage'), "'test\\rcarriage'");
    assert.equal(sqlValue('test\ttab'), "'test\\ttab'");
    assert.equal(sqlValue('test\x08backspace'), "'test\\bbackspace'");
    assert.equal(sqlValue('test\x1actrlz'), "'test\\Zctrlz'");
  });

  it('escapes strings conforming to ansi standard when isAnsi is true', () => {
    assert.equal(sqlValue("it's", false, true), "'it''s'");
    assert.equal(sqlValue('path\\to\\file', false, true), "'path\\to\\file'");
    assert.equal(sqlValue("path\\to\\'file'", false, true), "'path\\to\\''file'''");
  });
});

describe('normalizeSqlShape', () => {
  it('normalizes whitespace and parameterizes literals and in lists', () => {
    const raw = "SELECT * FROM `users` WHERE `status` = 'active' AND `age` >= 21 AND `id` IN (1, 2, 3)";
    assert.equal(normalizeSqlShape(raw), 'SELECT * FROM `users` WHERE `status` = ? AND `age` >= ? AND `id` IN (?)');
  });

  it('returns empty string for non string inputs', () => {
    assert.equal(normalizeSqlShape(null), '');
    assert.equal(normalizeSqlShape(undefined), '');
  });
});

describe('extractTable', () => {
  it('extracts table name from sql query', () => {
    assert.equal(extractTable('SELECT * FROM users WHERE id = 1'), 'users');
    assert.equal(extractTable('SELECT * FROM `orders` WHERE id = 1'), 'orders');
    assert.equal(extractTable('SELECT * FROM db.posts WHERE id = 1'), 'posts');
  });

  it('returns null for queries without from clause or non string inputs', () => {
    assert.equal(extractTable('SELECT 1'), null);
    assert.equal(extractTable(null), null);
  });
});

describe('extractWhereColumns', () => {
  it('extracts unique columns used in where clauses', () => {
    const cols = extractWhereColumns('SELECT * FROM `users` WHERE `email` = ? AND `status` IN (?, ?) ORDER BY `created_at` DESC');
    assert.deepEqual(cols, ['email', 'status']);
  });

  it('ignores sql keywords and returns empty for queries without where clause', () => {
    assert.deepEqual(extractWhereColumns('SELECT * FROM users'), []);
    assert.deepEqual(extractWhereColumns(null), []);
  });
});

describe('extractOrderByColumns', () => {
  it('extracts column names from order by clause', () => {
    const cols = extractOrderByColumns('SELECT * FROM users ORDER BY `created_at` DESC, `id` ASC LIMIT 10');
    assert.deepEqual(cols, ['created_at', 'id']);
  });

  it('returns empty array when order by is missing or input is not string', () => {
    assert.deepEqual(extractOrderByColumns('SELECT * FROM users'), []);
    assert.deepEqual(extractOrderByColumns(null), []);
  });

  it('extracts column names from table qualified order by clause', () => {
    const cols = extractOrderByColumns('SELECT * FROM users ORDER BY users.created_at DESC, `users`.`id` ASC');
    assert.deepEqual(cols, ['created_at', 'id']);
  });
});

describe('extractTables', () => {
  it('extracts table names from standard and ansi quoted queries', () => {
    assert.deepEqual(extractTables('SELECT * FROM "users" WHERE id = 1'), ['users']);
    assert.deepEqual(extractTables('SELECT * FROM `users` WHERE id = 1'), ['users']);
    assert.deepEqual(extractTables('SELECT * FROM "public"."orders" JOIN "users" ON "orders"."user_id" = "users"."id"'), ['orders', 'users']);
  });

  it('extracts tables from mutations', () => {
    assert.deepEqual(extractTables('INSERT INTO "posts" ("title") VALUES (\'hello\')'), ['posts']);
    assert.deepEqual(extractTables('UPDATE "posts" SET "title" = \'hello\''), ['posts']);
    assert.deepEqual(extractTables('DELETE FROM "posts" WHERE id = 1'), ['posts']);
    assert.deepEqual(extractTables('TRUNCATE TABLE "posts"'), ['posts']);
    assert.deepEqual(extractTables('REPLACE INTO "posts" ("title") VALUES (\'hello\')'), ['posts']);
    assert.deepEqual(extractTables('DROP TABLE IF EXISTS "posts"'), ['posts']);
    assert.deepEqual(extractTables('DROP TABLE IF EXISTS "posts", "comments"'), ['posts', 'comments']);
    assert.deepEqual(extractTables('ALTER TABLE "posts" ADD COLUMN "views" INT'), ['posts']);
    assert.deepEqual(extractTables('VACUUM'), ['*']);
    assert.deepEqual(extractTables('SET time_zone = \'+00:00\''), []);
    assert.deepEqual(extractTables(''), []);
    assert.deepEqual(extractTables('   \n  '), []);
    assert.deepEqual(extractTables('-- just a comment'), []);
    assert.deepEqual(extractTables('/* multiline comment */'), []);
  });
});

describe('resolveTimestampValue', () => {
  it('returns date as is when no cast is configured', () => {
    const date = new Date('2026-01-01T00:00:00Z');
    assert.equal(resolveTimestampValue({}, date), date);
  });

  it('formats timestamp when model has uncast method', () => {
    const date = new Date('2026-01-01T00:00:00Z');
    class DateModel extends Model {
      static casts = { updated_at: 'date' };
    }
    assert.equal(resolveTimestampValue(DateModel, date), '2026-01-01');
  });

  it('resolves cast for specific column when provided', () => {
    const date = new Date('2026-01-01T00:00:00Z');
    class MultiCastModel extends Model {
      static casts = { created_at: 'datetime', updated_at: 'date' };
    }
    assert.equal(resolveTimestampValue(MultiCastModel, date, 'created_at'), '2026-01-01 00:00:00');
    assert.equal(resolveTimestampValue(MultiCastModel, date, 'updated_at'), '2026-01-01');
  });

  it('does not inherit updated_at cast when column has no cast configured', () => {
    const date = new Date('2026-01-01T00:00:00Z');
    const modelClass = {
      getCasts: () => ({ updated_at: 'date' }),
      _uncastValue: (val, type) => (type === 'date' ? '2026-01-01' : val)
    };
    assert.equal(resolveTimestampValue(modelClass, date, 'created_at'), date);
  });
});

describe('groupIndexColumns', () => {
  it('groups raw index rows with default mysql key names', () => {
    const rows = [
      { Key_name: 'PRIMARY', Column_name: 'id', Non_unique: 0 },
      { Key_name: 'idx_user_email', Column_name: 'email', Non_unique: 0 },
      { Key_name: 'idx_composite', Column_name: 'tenant_id', Non_unique: 1 },
      { Key_name: 'idx_composite', Column_name: 'created_at', Non_unique: 1 }
    ];
    const grouped = groupIndexColumns(rows);
    assert.deepEqual(grouped, [
      { name: 'PRIMARY', unique: true, primary: true, columns: ['id'] },
      { name: 'idx_user_email', unique: true, primary: false, columns: ['email'] },
      { name: 'idx_composite', unique: false, primary: false, columns: ['tenant_id', 'created_at'] }
    ]);
  });

  it('supports custom field mappings for information schema', () => {
    const rows = [
      { INDEX_NAME: 'users_email_idx', COLUMN_NAME: 'email', NON_UNIQUE: 0 }
    ];
    const grouped = groupIndexColumns(rows, { key: 'INDEX_NAME', column: 'COLUMN_NAME', nonUnique: 'NON_UNIQUE' });
    assert.deepEqual(grouped, [
      { name: 'users_email_idx', unique: true, primary: false, columns: ['email'] }
    ]);
  });
});

describe('isSelectQuery', () => {
  it('identifies select and explain queries', () => {
    assert.equal(isSelectQuery('SELECT * FROM users'), true);
    assert.equal(isSelectQuery('  select id from posts'), true);
    assert.equal(isSelectQuery('EXPLAIN SELECT * FROM users'), true);
    assert.equal(isSelectQuery('SHOW TABLES'), true);
    assert.equal(isSelectQuery('PRAGMA table_info(users)'), true);
  });

  it('identifies cte queries and mutation ctes', () => {
    assert.equal(isSelectQuery('WITH active AS (SELECT * FROM users) SELECT * FROM active'), true);
    assert.equal(isSelectQuery('WITH updated AS (UPDATE users SET active = 1 RETURNING id) SELECT * FROM updated'), false);
    assert.equal(isSelectQuery('INSERT INTO users VALUES (1)'), false);
    assert.equal(isSelectQuery('UPDATE users SET name = "a"'), false);
    assert.equal(isSelectQuery('DELETE FROM users'), false);
  });
});

describe('wrapColumn, wrapTable', () => {
  const grammar = {
    wrapColumn: (col) => `[col:${col}]`,
    wrapTable: (tbl) => `[tbl:${tbl}]`
  };

  it('uses grammar methods when grammar is provided', () => {
    assert.equal(wrapColumn('users.id', grammar), '[col:users.id]');
    assert.equal(wrapTable('users', grammar), '[tbl:users]');
  });

  it('falls back to default escaping when grammar is null or missing methods', () => {
    assert.equal(wrapColumn('id', null), '`id`');
    assert.equal(wrapTable('users', null), '`users`');
  });
});

describe('extractInsertColumns', () => {
  it('extracts lowercase column names from insert sql', () => {
    assert.deepEqual(extractInsertColumns('INSERT INTO users (id, name, EMAIL) VALUES (1, "a", "b")'), ['id', 'name', 'email']);
    assert.deepEqual(extractInsertColumns('INSERT INTO `users` (`id`, `name`) VALUES (1, "a")'), ['id', 'name']);
    assert.deepEqual(extractInsertColumns('INSERT INTO "users" ("first_name", "last_name") VALUES ("a", "b")'), ['first_name', 'last_name']);
  });

  it('returns empty array when query is not an insert or has no column list', () => {
    assert.deepEqual(extractInsertColumns('INSERT INTO users DEFAULT VALUES'), []);
    assert.deepEqual(extractInsertColumns('SELECT * FROM users'), []);
    assert.deepEqual(extractInsertColumns(null), []);
  });
});