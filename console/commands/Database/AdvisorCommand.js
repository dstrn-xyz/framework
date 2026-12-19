/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs';
import Command from '../../Command.js';
import Database from '../../../core/database/Database.js';
import MigrationRunner from '../../../core/database/MigrationRunner.js';
import QueryAdvisor from '../../../core/database/QueryAdvisor.js';
import { groupIndexColumns } from '../../../core/database/SqlHelpers.js';
import { projectBasePath } from '../../../core/support/BasePath.js';

export default class AdvisorCommand extends Command {
  static async #populateTableSchema(db) {
    const tableCols = new Map();
    const indexCache = new Map();
    const tableNames = await (typeof db.getTableNames === 'function' ? db.getTableNames() : db.driver.getTableNames());

    const populateIndividually = async () => {
      for (const tName of tableNames) {
        const cols = await db.getTableColumns(tName);
        tableCols.set(tName, Array.from(cols));
        const indexes = await db.getTableIndexes(tName);
        indexCache.set(tName, indexes);
      }
    };

    if (db.driverName !== 'mysql') {
      await populateIndividually();
      return { tableCols, indexCache };
    }

    try {
      const [allCols, allIndexes] = await Promise.all([
        db.query('SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE()'),
        db.query('SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, NON_UNIQUE FROM information_schema.statistics WHERE TABLE_SCHEMA = DATABASE() ORDER BY SEQ_IN_INDEX')
      ]);
      for (const row of allCols || []) {
        const t = row.TABLE_NAME?.toLowerCase();
        const c = row.COLUMN_NAME?.toLowerCase();
        if (!t || !c) continue;
        if (!tableCols.has(t)) tableCols.set(t, []);
        tableCols.get(t).push(c);
      }
      const rowsByTable = new Map();
      for (const row of allIndexes || []) {
        const t = row.TABLE_NAME?.toLowerCase();
        if (!t) continue;
        if (!rowsByTable.has(t)) rowsByTable.set(t, []);
        rowsByTable.get(t).push(row);
      }
      for (const [t, rows] of rowsByTable.entries()) {
        indexCache.set(t, groupIndexColumns(rows, { key: 'INDEX_NAME', column: 'COLUMN_NAME', nonUnique: 'NON_UNIQUE' }));
      }
    } catch {
      await populateIndividually();
    }
    return { tableCols, indexCache };
  }

  static #evaluateTableRecommendations(tName, cols, indexes) {
    const recs = [];
    const indexColLists = indexes.map(i => i.columns);

    for (const col of cols) {
      if (col === 'id') continue;
      const isFk = col.endsWith('_id') || col.endsWith('_by') || col === 'follower_id' || col === 'following_id';
      if (!isFk) continue;
      const hasLeading = indexColLists.some(ic => ic[0] === col);
      if (!hasLeading) {
        recs.push({
          table: tName,
          columns: [col],
          indexName: `idx_${tName}_${col}`.slice(0, 64),
          reason: `foreign key column ${col} lacks leading index`
        });
      }
    }

    const fkCols = cols.filter(c => (c.endsWith('_id') || c === 'follower_id' || c === 'following_id') && c !== 'id');
    if (fkCols.length >= 2 && cols.length <= 6) {
      const pair = [fkCols[0], fkCols[1]];
      const hasComposite = indexColLists.some(ic => ic.length >= 2 && ic[0] === pair[0] && ic[1] === pair[1]);
      const firstColIsUnique = indexes.some(i => i.unique && i.columns.length === 1 && i.columns[0] === pair[0]);
      if (!hasComposite && !firstColIsUnique) {
        recs.push({
          table: tName,
          columns: pair,
          indexName: `idx_${tName}_${pair.join('_')}`.slice(0, 64),
          reason: `junction table lacks composite index on (${pair.join(', ')})`
        });
      }
    }

    const discriminators = ['type', 'revoked', 'status', 'action'];
    for (const fk of fkCols) {
      const fkIsUnique = indexes.some(i => i.unique && i.columns.length === 1 && i.columns[0] === fk);
      if (fkIsUnique) continue;
      for (const d of discriminators) {
        if (!cols.includes(d) || d === fk) continue;
        const pair = [fk, d];
        const hasPair = indexColLists.some(ic => ic.length >= 2 && ic[0] === pair[0] && ic[1] === pair[1]);
        if (!hasPair) {
          recs.push({
            table: tName,
            columns: pair,
            indexName: `idx_${tName}_${pair.join('_')}`.slice(0, 64),
            reason: `frequently filtered column pair (${pair.join(', ')}) lacks composite index`
          });
        }
      }
    }

    return recs;
  }
  get signature() {
    return 'advisor {--apply : automatically generate and run index migrations} {--force : force run in production}';
  }

  get description() {
    return 'analyze database tables and queries for missing indexes';
  }

  get group() {
    return 'database';
  }

  async handle(args = []) {
    const startTime = Date.now();
    this.header('database index advisor');

    const { options } = this.parseCommandArguments(args, { booleans: ['apply'] });
    const shouldApply = Boolean(options.apply);
    const db = new Database();
    const recommendations = [];

    try {
      await db.ensureDatabaseExists();

      const { tableCols, indexCache } = await AdvisorCommand.#populateTableSchema(db);

      for (const [tName, cols] of tableCols.entries()) {
        if (tName === 'migrations') continue;
        const indexes = indexCache.get(tName) || [];
        recommendations.push(...AdvisorCommand.#evaluateTableRecommendations(tName, cols, indexes));
      }

      const queryRecs = QueryAdvisor.getRecommendations();
      for (const qr of queryRecs) {
        if (!recommendations.some(r => r.table === qr.table && r.columns.join(',') === qr.columns.join(','))) {
          recommendations.push(qr);
        }
      }

      const durationMs = Date.now() - startTime;

      if (recommendations.length === 0) {
        this.completion('all tables and relationships are well indexed', durationMs);
        await db.close();
        return 0;
      }

      for (const rec of recommendations) {
        const colsStr = rec.columns.join(', ');
        this.item(rec.table, 'warn', { tag: `[${rec.indexName}]` });
        this.log(`    columns: ${colsStr}`);
        this.log(`    reason:  ${rec.reason}`);
      }

      if (shouldApply) {
        const guardCode = await this.guardProductionCode(
          Boolean(options.force),
          'app is in production, use --force to apply migrations',
          'app is in production mode. apply recommended migrations?',
          'migration cancelled'
        );
        if (guardCode !== null) {
          await db.close();
          return guardCode;
        }

        const migrationsDir = path.join(projectBasePath(), 'database', 'migrations');
        this.ensureDir(migrationsDir);

        for (let i = 0; i < recommendations.length; i++) {
          const rec = recommendations[i];
          const prefix = this.migrationTimestamp(new Date(Date.now() + i * 1000));
          const fileName = `${prefix}_add_idx_${rec.table}_${rec.columns.join('_')}.js`;
          const filePath = path.join(migrationsDir, fileName);
          const code = QueryAdvisor.generateMigrationCode(rec);
          await fs.promises.writeFile(filePath, code, 'utf8');
          this.item(fileName, 'ok', { tag: '[generated]' });
        }

        await MigrationRunner.migrate(migrationsDir, db);
        const totalMs = Date.now() - startTime;
        this.completion('all migrations applied successfully', totalMs);
        await db.close();
        return 0;
      }

      this.completion(`found ${recommendations.length} recommendation${recommendations.length === 1 ? '' : 's'} (run "dstrn advisor --apply" to generate and execute migrations)`, durationMs);
      await db.close();
      return 0;
    } catch (err) {
      const totalMs = Date.now() - startTime;
      this.completionError(`advisor failed: ${err.message}`, totalMs);
      try { await db.close(); } catch {}
      return 1;
    }
  }
}