/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs';
import Command from '../../Command.js';
import MigrationRunner from '../../../core/database/MigrationRunner.js';
import Database from '../../../core/database/Database.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import { naturalSort, isCodeFile, stripCodeExtension } from '../../../core/support/InternalHelpers.js';

export default class MigrationStatusCommand extends Command {
  get signature() {
    return 'migrate:status';
  }

  get description() {
    return 'show the status of each migration';
  }

  get group() {
    return 'database';
  }

  async handle() {
    const base = projectBasePath();
    const db = new Database();
    const migrationsDir = path.join(base, 'database', 'migrations');
    this.ensureDir(migrationsDir);

    try {
      await MigrationRunner.ensureMigrationsTable(db);
      const { rows: appliedRows } = await MigrationRunner.listApplied(db);

      const files = fs.existsSync(migrationsDir)
        ? fs.readdirSync(migrationsDir).filter(f => isCodeFile(f)).sort(naturalSort)
        : [];

      if (files.length === 0 && appliedRows.length === 0) {
        this.completion('no migrations found');
        await db.close();
        return 0;
      }

      const startTime = Date.now();
      this.header('migration status');

      const fileStems = new Set(files.map(stripCodeExtension));
      const appliedStems = new Set(appliedRows.map(r => stripCodeExtension(r.name)));
      const isAppliedFile = (file) => appliedStems.has(stripCodeExtension(file));
      const appliedMap = new Map(appliedRows.map(r => [stripCodeExtension(r.name), r]));
      let appliedCount = 0;

      for (const row of appliedRows) {
        if (!fileStems.has(stripCodeExtension(row.name))) {
          appliedCount++;
          const tag = `[batch: ${row.batch}] [squashed]`;
          this.item(row.name, 'ok', { tag });
        }
      }

      for (const file of files) {
        const isApplied = isAppliedFile(file);
        if (isApplied) appliedCount++;
        const row = appliedMap.get(stripCodeExtension(file));
        const tag = isApplied && row ? `[batch: ${row.batch}]` : '';
        this.item(file, isApplied ? 'ok' : 'pending', { tag });
      }

      const totalCount = appliedRows.length + files.filter(f => !isAppliedFile(f)).length;
      const pendingCount = files.length - files.filter(f => isAppliedFile(f)).length;
      const totalMs = Date.now() - startTime;
      this.completion(`${totalCount} migration${totalCount === 1 ? '' : 's'} (${appliedCount} applied, ${pendingCount} pending)`, totalMs);
      await db.close();
      return 0;
    } catch (e) {
      const msg = e?.message || String(e);
      this.completionError(`migration status failed: ${msg}`);
      await db?.close?.();
      return 1;
    }
  }
}
