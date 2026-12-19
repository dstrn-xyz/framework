/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import makeSchema from '../core/database/Schema.js';

function createCapturingDb() {
  const captured = [];
  return {
    captured,
    async query(sql, params = []) {
      captured.push({ sql, params });
      return [];
    },
    cfg: { name: 'test_db' }
  };
}

describe('Schema', () => {
  let db, schema;

  beforeEach(() => {
    db = createCapturingDb();
    schema = makeSchema(db);
  });

  describe('column types', () => {
    it('increments creates auto increment primary key', async () => {
      await schema.create('users', t => { t.increments(); });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes('`id` INT'));
      assert.ok(sql.includes('AUTO_INCREMENT'));
      assert.ok(sql.includes('PRIMARY KEY'));
      assert.ok(sql.includes('UNSIGNED'));
    });

    it('bigIncrements creates BIGINT auto increment', async () => {
      await schema.create('users', t => { t.bigIncrements(); });
      assert.ok(db.captured[0].sql.includes('BIGINT'));
    });

    it('string creates VARCHAR with length', async () => {
      await schema.create('users', t => { t.string('name', 100); });
      assert.ok(db.captured[0].sql.includes('VARCHAR(100)'));
    });

    it('string defaults to 255 length', async () => {
      await schema.create('users', t => { t.string('name'); });
      assert.ok(db.captured[0].sql.includes('VARCHAR(255)'));
    });

    it('text creates TEXT column', async () => {
      await schema.create('posts', t => { t.text('body'); });
      assert.ok(db.captured[0].sql.includes('`body` TEXT'));
    });

    it('integer creates INT column', async () => {
      await schema.create('t', t => { t.integer('count'); });
      assert.ok(db.captured[0].sql.includes('`count` INT'));
    });

    it('bigInteger creates BIGINT column', async () => {
      await schema.create('t', t => { t.bigInteger('big'); });
      assert.ok(db.captured[0].sql.includes('BIGINT'));
    });

    it('float creates FLOAT column', async () => {
      await schema.create('t', t => { t.float('score', '3,2'); });
      assert.ok(db.captured[0].sql.includes('FLOAT(3,2)'));
    });

    it('decimal creates DECIMAL column', async () => {
      await schema.create('t', t => { t.decimal('price'); });
      assert.ok(db.captured[0].sql.includes('DECIMAL(10,2)'));
    });

    it('boolean creates TINYINT(1)', async () => {
      await schema.create('t', t => { t.boolean('active'); });
      assert.ok(db.captured[0].sql.includes('TINYINT(1)'));
    });

    it('json creates JSON column', async () => {
      await schema.create('t', t => { t.json('data'); });
      assert.ok(db.captured[0].sql.includes('`data` JSON'));
    });

    it('datetime creates DATETIME column', async () => {
      await schema.create('t', t => { t.datetime('starts_at'); });
      assert.ok(db.captured[0].sql.includes('DATETIME'));
    });

    it('date creates DATE column', async () => {
      await schema.create('t', t => { t.date('birthday'); });
      assert.ok(db.captured[0].sql.includes('DATE'));
    });

    it('time creates TIME column', async () => {
      await schema.create('t', t => { t.time('alarm'); });
      assert.ok(db.captured[0].sql.includes('TIME'));
    });

    it('enum creates ENUM column with values', async () => {
      await schema.create('t', t => { t.enum('status', ['active', 'inactive']); });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes("ENUM('active','inactive')"));
    });

    it('enum supports modifiers', async () => {
      await schema.create('t', t => { t.enum('role', ['admin', 'user']).defaultTo('user').nullable(); });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes("ENUM('admin','user')"));
      assert.ok(sql.includes("DEFAULT 'user'"));
      assert.ok(sql.includes('NULL'));
      assert.ok(!sql.includes('NOT NULL'));
    });

    it('enum throws DiagnosticError on empty or non array values', async () => {
      await assert.rejects(
        () => schema.create('t', t => { t.enum('status', []); }),
        (err) => {
          assert.equal(err.isDiagnostic, true);
          assert.ok(err.message.includes('requires a non empty array'));
          return true;
        }
      );
      await assert.rejects(
        () => schema.create('t', t => { t.enum('status', 'invalid'); }),
        (err) => {
          assert.equal(err.isDiagnostic, true);
          assert.ok(err.message.includes('requires a non empty array'));
          return true;
        }
      );
    });
  });

  describe('modifiers', () => {
    it('nullable adds NULL', async () => {
      await schema.create('t', t => { t.string('bio').nullable(); });
      assert.ok(db.captured[0].sql.includes('NULL'));
      assert.ok(!db.captured[0].sql.includes('NOT NULL'));
    });

    it('notNullable adds NOT NULL', async () => {
      await schema.create('t', t => { t.string('name').notNullable(); });
      assert.ok(db.captured[0].sql.includes('NOT NULL'));
    });

    it('unsigned adds UNSIGNED', async () => {
      await schema.create('t', t => { t.integer('age').unsigned(); });
      assert.ok(db.captured[0].sql.includes('UNSIGNED'));
    });

    it('defaultTo adds DEFAULT', async () => {
      await schema.create('t', t => { t.integer('status').defaultTo(0); });
      assert.ok(db.captured[0].sql.includes('DEFAULT 0'));
    });

    it('defaultTo with string', async () => {
      await schema.create('t', t => { t.string('role').defaultTo('user'); });
      assert.ok(db.captured[0].sql.includes("DEFAULT 'user'"));
    });

    it('defaultTo with CURRENT_TIMESTAMP', async () => {
      const { raw } = await import('../core/database/SqlHelpers.js');
      await schema.create('t', t => { t.datetime('created').defaultTo(raw('CURRENT_TIMESTAMP')); });
      assert.ok(db.captured[0].sql.includes('DEFAULT CURRENT_TIMESTAMP'));
    });

    it('comment adds COMMENT', async () => {
      await schema.create('t', t => { t.string('name').comment('user name'); });
      assert.ok(db.captured[0].sql.includes('COMMENT'));
    });
  });

  describe('indexes', () => {
    it('unique adds UNIQUE KEY', async () => {
      await schema.create('t', t => { t.string('email').unique(); });
      assert.ok(db.captured[0].sql.includes('UNIQUE KEY'));
    });

    it('index adds KEY', async () => {
      await schema.create('t', t => { t.string('name').index(); });
      assert.ok(db.captured[0].sql.includes('KEY'));
    });

    it('composite unique', async () => {
      await schema.create('t', t => {
        t.string('provider');
        t.string('provider_id');
        t.unique(['provider', 'provider_id']);
      });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes('UNIQUE KEY'));
      assert.ok(sql.includes('`provider`'));
      assert.ok(sql.includes('`provider_id`'));
    });

    it('composite primary', async () => {
      await schema.create('t', t => {
        t.integer('a');
        t.integer('b');
        t.primary(['a', 'b']);
      });
      assert.ok(db.captured[0].sql.includes('PRIMARY KEY'));
    });

    it('increments followed by primary([]) throws (5.17)', async () => {
      await assert.rejects(
        () => schema.create('t', t => {
          t.increments();
          t.primary(['id', 'tenant_id']);
        }),
        /primary key already declared/
      );
    });

    it('increments followed by primary() on a column throws (5.17)', async () => {
      await assert.rejects(
        () => schema.create('t', t => {
          t.increments();
          t.integer('x');
          t.primary();
        }),
        /primary key already declared/
      );
    });

    it('increments alone produces AUTO_INCREMENT and a single PRIMARY KEY index', async () => {
      await schema.create('t', t => { t.increments(); });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes('AUTO_INCREMENT'), sql);
      const pkMatches = sql.match(/PRIMARY KEY/g) || [];
      assert.equal(pkMatches.length, 1, `expected 1 PRIMARY KEY clause, got ${pkMatches.length} in: ${sql}`);
    });

    it('bigIncrements alone produces BIGINT AUTO_INCREMENT and a single PRIMARY KEY index', async () => {
      await schema.create('t', t => { t.bigIncrements(); });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes('BIGINT'), sql);
      assert.ok(sql.includes('AUTO_INCREMENT'), sql);
      const pkMatches = sql.match(/PRIMARY KEY/g) || [];
      assert.equal(pkMatches.length, 1, `expected 1 PRIMARY KEY clause, got ${pkMatches.length} in: ${sql}`);
    });
  });

  describe('timestamps', () => {
    it('adds created_at and updated_at', async () => {
      await schema.create('t', t => { t.timestamps(); });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes('`created_at`'));
      assert.ok(sql.includes('`updated_at`'));
      assert.ok(sql.includes('ON UPDATE CURRENT_TIMESTAMP'));
    });
  });

  describe('foreign keys', () => {
    it('generates FOREIGN KEY clause', async () => {
      await schema.create('posts', t => {
        t.increments();
        t.integer('user_id').unsigned();
        t.foreign('user_id').references('id', 'users').onDelete('cascade');
      });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes('FOREIGN KEY'));
      assert.ok(sql.includes('REFERENCES `users`(`id`)'));
      assert.ok(sql.includes('ON DELETE CASCADE'));
    });

    it('generates FOREIGN KEY with onUpdate and onDelete', async () => {
      await schema.create('posts', t => {
        t.increments();
        t.integer('user_id').unsigned();
        t.foreign('user_id').references('id', 'users').onDelete('set null').onUpdate('cascade');
      });
      const sql = db.captured[0].sql;
      assert.ok(sql.includes('FOREIGN KEY'));
      assert.ok(sql.includes('REFERENCES `users`(`id`)'));
      assert.ok(sql.includes('ON DELETE SET NULL'));
      assert.ok(sql.includes('ON UPDATE CASCADE'));
    });

    it('compiles standalone foreign key toSql without grammar argument', async () => {
      let capturedFk;
      await schema.create('posts', t => {
        capturedFk = t.foreign('user_id').references('id', 'users');
      });
      const sql = capturedFk.toSql();
      assert.ok(sql.includes('FOREIGN KEY (`user_id`) REFERENCES `users`(`id`)'));
    });

    it('rejects invalid onDelete actions', async () => {
      await assert.rejects(
        schema.create('posts', t => {
          t.increments();
          t.foreign('user_id').references('id', 'users').onDelete('CASCADE; DROP TABLE users');
        }),
        /invalid foreign key onDelete action/
      );
    });

    it('rejects invalid onUpdate actions', async () => {
      await assert.rejects(
        schema.create('posts', t => {
          t.increments();
          t.foreign('user_id').references('id', 'users').onUpdate('INVALID_ACTION');
        }),
        /invalid foreign key onUpdate action/
      );
    });
  });

  describe('create', () => {
    it('produces CREATE TABLE IF NOT EXISTS', async () => {
      await schema.create('items', t => { t.increments(); });
      const sql = db.captured[0].sql;
      assert.ok(sql.startsWith('CREATE TABLE IF NOT EXISTS'));
      assert.ok(sql.includes('`items`'));
      assert.ok(sql.includes('ENGINE=InnoDB'));
      assert.ok(sql.includes('utf8mb4'));
    });
  });

  describe('drop', () => {
    it('produces DROP TABLE IF EXISTS', async () => {
      await schema.drop('old_table');
      assert.ok(db.captured[0].sql.includes('DROP TABLE IF EXISTS'));
    });
  });

  describe('table alter', () => {
    it('produces ALTER TABLE ADD COLUMN', async () => {
      await schema.table('users', t => { t.string('phone'); });
      const call = db.captured.find(c => c.sql.includes('ALTER TABLE'));
      assert.ok(call);
      assert.ok(call.sql.includes('ADD COLUMN'));
    });

    it('produces ALTER TABLE ADD INDEX with name', async () => {
      await schema.table('track_assets', t => { t.index(['track_id', 'type'], 'idx_track_assets_comp'); });
      const call = db.captured.find(c => c.sql.includes('ADD INDEX `idx_track_assets_comp`'));
      assert.ok(call);
      assert.ok(call.sql.includes('(`track_id`,`type`)'));
    });

    it('produces ALTER TABLE DROP INDEX', async () => {
      await schema.table('track_assets', t => { t.dropIndex('idx_track_assets_comp'); });
      const call = db.captured.find(c => c.sql.includes('DROP INDEX `idx_track_assets_comp`'));
      assert.ok(call);
    });

    it('produces ALTER TABLE DROP COLUMN for dropColumn', async () => {
      await schema.table('users', t => { t.dropColumn('old_field'); });
      const call = db.captured.find(c => c.sql.includes('ALTER TABLE `users` DROP COLUMN `old_field`'));
      assert.ok(call);
    });

    it('produces single ALTER TABLE with multiple DROP COLUMN clauses for dropColumns', async () => {
      await schema.table('users', t => { t.dropColumns('field_a', 'field_b'); });
      const calls = db.captured.filter(c => c.sql.includes('DROP COLUMN'));
      assert.equal(calls.length, 1);
      assert.ok(calls[0].sql.includes('DROP COLUMN `field_a`, DROP COLUMN `field_b`'));
    });

    it('combines multiple column additions and modifications into a single ALTER TABLE', async () => {
      await schema.table('users', t => {
        t.string('first_name');
        t.string('last_name');
        t.string('email', 150).modify();
      });
      const calls = db.captured.filter(c => c.sql.includes('ALTER TABLE `users`'));
      assert.equal(calls.length, 1);
      assert.ok(calls[0].sql.includes('MODIFY COLUMN `email` VARCHAR(150) NOT NULL, ADD COLUMN `first_name` VARCHAR(255) NOT NULL, ADD COLUMN `last_name` VARCHAR(255) NOT NULL'));
    });

    it('produces ALTER TABLE RENAME COLUMN', async () => {
      await schema.table('users', t => { t.renameColumn('username', 'handle'); });
      const call = db.captured.find(c => c.sql.includes('ALTER TABLE `users` RENAME COLUMN `username` TO `handle`'));
      assert.ok(call);
    });

    it('produces ALTER TABLE MODIFY COLUMN via direct modify method', async () => {
      await schema.table('users', t => { t.modify('bio', 'TEXT', { nullable: true }); });
      const call = db.captured.find(c => c.sql.includes('ALTER TABLE `users` MODIFY COLUMN `bio` TEXT NULL'));
      assert.ok(call);
    });

    it('produces ALTER TABLE MODIFY COLUMN via fluent modify chain', async () => {
      await schema.table('users', t => { t.string('email', 150).nullable().modify(); });
      const call = db.captured.find(c => c.sql.includes('ALTER TABLE `users` MODIFY COLUMN `email` VARCHAR(150) NULL'));
      assert.ok(call);
    });

    it('produces ALTER TABLE DROP FOREIGN KEY', async () => {
      await schema.table('posts', t => { t.dropForeign('fk_posts_user_id'); });
      const call = db.captured.find(c => c.sql.includes('ALTER TABLE `posts` DROP FOREIGN KEY `fk_posts_user_id`'));
      assert.ok(call);
    });

    it('wraps foreign key constraint failure in DiagnosticError when dropping column', async () => {
      const failingDb = {
        async query(sql) {
          if (sql.includes('DROP COLUMN')) {
            const err = new Error('Cannot drop column: needed in a foreign key constraint');
            err.errno = 1828;
            throw err;
          }
          return [];
        },
        cfg: { name: 'test_db' }
      };
      const customSchema = makeSchema(failingDb);
      await assert.rejects(
        () => customSchema.table('users', t => { t.dropColumn('role_id'); }),
        (err) => {
          assert.equal(err.isDiagnostic, true);
          assert.ok(err.message.includes('foreign key constraint'));
          return true;
        }
      );
    });
  });
});