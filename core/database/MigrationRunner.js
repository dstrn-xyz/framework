/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'node:url';
import makeSchema from './Schema.js';
import makeQueryBuilder from './QueryBuilder.js';
import { raw } from './SqlHelpers.js';
import { makeTxDb, naturalSort, withGlobalTxContext, isCodeFile, stripCodeExtension, resolveCodeFile } from '../support/InternalHelpers.js';
import { projectBasePath } from '../support/BasePath.js';
import SchemaDumper from './SchemaDumper.js';
import { withRunLock } from './ModelState.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Terminal from '../../console/Terminal.js';

export function isMigrationApplied(appliedNames, file) {
  const stem = stripCodeExtension(file);
  for (const applied of appliedNames) {
    if (stripCodeExtension(applied) === stem) return true;
  }
  return false;
}

/** runs database migrations up and down, tracking state in a migrations table */
export default class MigrationRunner {
  static #resolveMigrationFn(mod, name) {
    if (typeof mod?.[name] === 'function') return mod[name];
    if (name === 'up' && typeof mod?.default === 'function') return mod.default;
    if (mod?.default && typeof mod.default === 'object' && typeof mod.default[name] === 'function') return mod.default[name];
    return null;
  }

  /**
   * ensure the state tracking table exists
   * @param {DB} db - database connection
   * @returns {Promise<void>}
   */
  static async ensureMigrationsTable(db) {
    const Schema = makeSchema(db);
    await Schema.create('migrations', (table) => {
      table.increments('id');
      table.string('name').notNullable().unique();
      table.integer('batch');
      table.datetime('migrated_at').defaultTo(raw('CURRENT_TIMESTAMP'));
    });
  }

  /**
   * list all applied migrations
   * @param {DB} db - database connection
   * @returns {Promise<{set: Set<string>, rows: Array}>}
   */
  static async listApplied(db) {
    const rows = await db.query('SELECT id, name, batch FROM migrations ORDER BY id ASC');
    const set = new Set(rows.map(r => r.name));
    return { set, rows };
  }

  /**
   * run pending migrations
   * @param {string} migrationsDir - absolute path to migrations folder
   * @param {DB} db - database connection
   * @returns {Promise<void>}
   */
  static async migrate(migrationsDir, db, options = {}) {
    return withRunLock(async () => {
      const releaseLock = await MigrationRunner.#acquireMigrationLock(db);
      try {
        return await MigrationRunner.#runMigrate(migrationsDir, db, options);
      } finally {
        if (releaseLock) await releaseLock();
      }
    });
  }

  static async #acquireMigrationLock(db) {
    const driverName = db?.driverName;
    try {
      if (driverName === 'pgsql' && db.pool && typeof db.pool.connect === 'function') {
        const client = await db.pool.connect();
        let locked = false;
        try {
          const deadline = Date.now() + 30000;
          while (!locked) {
            const res = await client.query("SELECT pg_try_advisory_lock(hashtext('dframework_migrations')) AS locked");
            locked = res?.rows?.[0]?.locked === true;
            if (!locked) {
              if (Date.now() >= deadline) {
                client.release?.();
                throw new DiagnosticError('timed out waiting for the migration lock', {
                  for: 'migrations.lock',
                  received: 'timeout after 30 seconds',
                  expected: 'migration lock acquired within 30 seconds',
                  tip: 'check for a stuck migration process holding the lock'
                });
              }
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          }
        } catch (err) {
          if (!err?.isDiagnostic) client.release?.(err);
          throw err;
        }
        return async () => {
          try {
            await client.query("SELECT pg_advisory_unlock(hashtext('dframework_migrations'))");
            client.release?.();
          } catch (err) {
            // an unlock failure must never mask the migration outcome so the suspect client is destroyed and the failure only logged
            try { client.release?.(err); } catch { }
            console.warn(`migration lock release failed: ${err?.message || err}`);
          }
        };
      }
      if (driverName === 'mysql' && db.pool && typeof db.pool.getConnection === 'function') {
        const conn = await db.pool.getConnection();
        let got;
        try {
          const [rows] = await conn.query("SELECT GET_LOCK('dframework_migrations', 30) AS got_lock");
          got = rows?.[0]?.got_lock ?? (rows?.[0] ? Object.values(rows[0])[0] : undefined);
        } catch (err) {
          conn.release?.();
          throw err;
        }
        if (Number(got) !== 1) {
          conn.release?.();
          throw new DiagnosticError('timed out waiting for the migration lock', {
            for: 'migrations.lock',
            received: got ?? null,
            expected: 'migration lock acquired within 30 seconds',
            tip: 'check for a stuck migration process holding the lock'
          });
        }
        return async () => {
          try {
            await conn.query("SELECT RELEASE_LOCK('dframework_migrations')");
            conn.release?.();
          } catch (err) {
            try {
              if (typeof conn.destroy === 'function') conn.destroy();
              else conn.release?.();
            } catch { }
            console.warn(`migration lock release failed: ${err?.message || err}`);
          }
        };
      }
    } catch (err) {
      if (err?.isDiagnostic) throw err;
      throw new DiagnosticError(`failed to acquire the migration lock: ${err?.message || err}`, {
        for: 'migrations.lock',
        received: err?.message || String(err),
        expected: 'migration lock acquired',
        cause: err,
        tip: 'check database connectivity before running migrations'
      });
    }
    // sqlite serializes through the in-process run lock plus the recheck inside each file transaction
    return null;
  }

  static async #runMigrate(migrationsDir, db, options = {}) {
    const runStartTime = process.hrtime.bigint();
    try {
      await db.ensureDatabaseExists();
      await this.ensureMigrationsTable(db);
      let { set, rows } = await this.listApplied(db);
      const projectRoot = projectBasePath(path.resolve(migrationsDir, '..', '..'));
      let loadedSchema = null;

      if (rows.length === 0) {
        const explicitCliPath = options.schemaPath;
        const schemaPath = SchemaDumper.resolveSchemaPath(projectRoot, db.driverName || 'sqlite', explicitCliPath);
        if (explicitCliPath && !fs.existsSync(schemaPath)) {
          throw new DiagnosticError(`schema dump file "${explicitCliPath}" not found`, {
            for: 'schema path',
            received: schemaPath,
            expected: 'existing schema dump file path',
            tip: 'verify schema path or run "dstrn migrate:squash"'
          });
        }
        if (fs.existsSync(schemaPath)) {
          const schemaStart = process.hrtime.bigint();
          await SchemaDumper.load(db, schemaPath);
          const durationMs = Number(process.hrtime.bigint() - schemaStart) / 1e6;
          loadedSchema = { path: schemaPath, durationMs };
          ({ set, rows } = await this.listApplied(db));
        }
      }

      const maxBatch = rows.reduce((max, r) => Math.max(max, Number(r.batch) || 0), 0);
      const nextBatch = maxBatch + 1;

      const files = fs.existsSync(migrationsDir) ? fs.readdirSync(migrationsDir).filter(f => isCodeFile(f)).sort(naturalSort) : [];
      const pending = files.filter(f => !isMigrationApplied(set, f));

      if (pending.length === 0) {
        if (loadedSchema) {
          Terminal.header('running migrations');
          Terminal.item(path.relative(projectRoot, loadedSchema.path), 'ok', { tag: '[schema]', durationMs: loadedSchema.durationMs });
          Terminal.completion('loaded schema, no pending migrations');
          return;
        }
        Terminal.completion('no pending migrations');
        return;
      }

      Terminal.header('running migrations');
      if (loadedSchema) {
        Terminal.item(path.relative(projectRoot, loadedSchema.path), 'ok', { tag: '[schema]', durationMs: loadedSchema.durationMs });
      }
      
      let migratedCount = 0;
      for (const file of pending) {
        const startTime = process.hrtime.bigint();
        const fullPath = path.resolve(migrationsDir, file);
        let up;
        try {
          const mod = await import(pathToFileURL(fullPath).href + `?update=${Date.now()}`);
          up = MigrationRunner.#resolveMigrationFn(mod, 'up');
          if (typeof up !== 'function') {
            const exportsFound = Object.keys(mod).filter(k => k !== 'default').map(k => `${k}: ${typeof mod[k]}`).join(', ');
            throw new DiagnosticError(
              `migration ${file} does not export async function up()`,
              {
                for: 'migration',
                received: exportsFound || '(no exports)',
                expected: 'export async function up() { ... }',
              }
            );
          }
        } catch (err) {
          Terminal.item(file, 'error');
          throw err;
        }

        let txDb;
        let alreadyApplied = false;
        try {
          await db.transaction(async (conn) => {
            txDb = makeTxDb(db, conn);
            // recheck inside the transaction so a concurrent run that already applied this file wins without rerunning its body
            const fresh = await MigrationRunner.listApplied(txDb);
            if (isMigrationApplied(fresh.set, file)) {
              alreadyApplied = true;
              return;
            }
            const Schema = makeSchema(txDb);
            const qb = makeQueryBuilder(txDb);
            const txContext = {
              Schema,
              table: (name) => qb.table(name),
              db: txDb,
              query: (sql, params = []) => txDb.query(sql, params)
            };

            await withGlobalTxContext(txDb, txContext, async () => {
              await up(txContext);
              await txDb.query('INSERT INTO migrations (name, batch) VALUES (?, ?)', [file, nextBatch]);
            }, Schema);
          });
        } catch (e) {
          Terminal.item(file, 'error');
          throw e;
        }

        if (alreadyApplied) {
          Terminal.item(file, 'skip', { tag: '[skipped: already applied]' });
          continue;
        }

        const diff = Number(process.hrtime.bigint() - startTime);
        const timeMs = diff / 1e6;
        Terminal.item(file, 'ok', { tag: `[batch: ${nextBatch}]`, durationMs: timeMs });
        migratedCount++;
      }

      const totalDiff = Number(process.hrtime.bigint() - runStartTime);
      const totalMs = totalDiff / 1e6;
      Terminal.completion(`migrated ${migratedCount} migration${migratedCount === 1 ? '' : 's'}`, totalMs);
    } catch (e) {
      const totalDiff = Number(process.hrtime.bigint() - runStartTime);
      const totalMs = totalDiff / 1e6;
      const errMsg = e?.message || String(e);
      Terminal.completionError(`migration failed: ${errMsg}`, totalMs);
      if (db?.driverName === 'mysql') {
        Terminal.log(`${Terminal.colors.dim}note: mysql implicitly commits ddl statements (create/alter/drop); check database schema if partially applied${Terminal.colors.reset}\n`);
      }
      throw e;
    }
  }

  /**
   * rollback the last batch of applied migrations
   * @param {string} migrationsDir - absolute path to migrations folder
   * @param {DB} db - database connection
   * @returns {Promise<void>}
   */
  static async rollback(migrationsDir, db) {
    return withRunLock(async () => {
      const releaseLock = await MigrationRunner.#acquireMigrationLock(db);
      try {
        return await MigrationRunner.#runRollback(migrationsDir, db);
      } finally {
        if (releaseLock) await releaseLock();
      }
    });
  }

  static async #runRollback(migrationsDir, db) {
    const runStartTime = process.hrtime.bigint();
    try {
      await this.ensureMigrationsTable(db);
      const rows = await db.query('SELECT id, name, batch FROM migrations ORDER BY id ASC');
      if (!rows.length) {
        Terminal.completion('no migrations have been applied');
        return;
      }
      const maxBatch = rows.reduce((max, r) => Math.max(max, Number(r.batch) || 0), 0);
      const toRollback = rows.filter(r => Number(r.batch) === maxBatch).sort((a, b) => b.id - a.id);

      if (toRollback.length === 0) {
        Terminal.completion('nothing to rollback');
        return;
      }

      Terminal.header(`rolling back batch ${maxBatch}`);

      const prepared = new Map();
      for (const r of toRollback) {
        const file = r.name;
        // the recorded name may be stale after a js to ts rename, so resolve by stem first
        const fullPath = resolveCodeFile(path.join(migrationsDir, stripCodeExtension(file))) || path.resolve(migrationsDir, file);
        if (!fs.existsSync(fullPath)) {
          prepared.set(r, { status: 'missing' });
          continue;
        }
        let mod;
        try {
          mod = await import(pathToFileURL(fullPath).href + `?update=${Date.now()}`);
        } catch (err) {
          Terminal.item(file, 'error');
          throw err;
        }
        const down = MigrationRunner.#resolveMigrationFn(mod, 'down');
        prepared.set(r, typeof down === 'function' ? { status: 'ready', down } : { status: 'nodown' });
      }

      let rolledBackCount = 0;
      let skippedCount = 0;

      for (const r of toRollback) {
        const startTime = process.hrtime.bigint();
        const file = r.name;
        const entry = prepared.get(r);

        if (entry.status === 'missing') {
          Terminal.item(file, 'skip', { tag: '[skipped: file not found]' });
          skippedCount++;
          continue;
        }

        if (entry.status === 'nodown') {
          Terminal.item(file, 'skip', { tag: '[skipped: no down() function]' });
          skippedCount++;
          continue;
        }
        const down = entry.down;
        
        try {
          await db.transaction(async (conn) => {
            const txDb = makeTxDb(db, conn);
            const txSchema = makeSchema(txDb);
            const txQb = makeQueryBuilder(txDb);
            const txContext = {
              Schema: txSchema,
              table: (name) => txQb.table(name),
              db: txDb,
              query: (sql, params = []) => txDb.query(sql, params)
            };

            await withGlobalTxContext(txDb, txContext, async () => {
              await down(txContext);
              await txDb.query('DELETE FROM migrations WHERE name = ?', [file]);
            }, txSchema);
          });
        } catch (e) {
          Terminal.item(file, 'error');
          throw e;
        }
        
        rolledBackCount++;
        const diff = Number(process.hrtime.bigint() - startTime);
        const timeMs = diff / 1e6;
        Terminal.item(file, 'ok', { tag: `[batch: ${r.batch}]`, durationMs: timeMs });
      }

      const totalDiff = Number(process.hrtime.bigint() - runStartTime);
      const totalMs = totalDiff / 1e6;
      const skipSummary = skippedCount > 0 ? ` (${skippedCount} skipped)` : '';
      Terminal.completion(`rolled back ${rolledBackCount} migration${rolledBackCount === 1 ? '' : 's'}${skipSummary}`, totalMs);
    } catch (e) {
      const totalDiff = Number(process.hrtime.bigint() - runStartTime);
      const totalMs = totalDiff / 1e6;
      const errMsg = e?.message || String(e);
      Terminal.completionError(`rollback failed: ${errMsg}`, totalMs);
      if (db?.driverName === 'mysql') {
        Terminal.log(`${Terminal.colors.dim}note: mysql implicitly commits ddl statements (create/alter/drop); check database schema if partially applied${Terminal.colors.reset}\n`);
      }
      throw e;
    }
  }
}