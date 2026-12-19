/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import { isCodeFile, stripCodeExtension } from '../../../core/support/InternalHelpers.js';
import Database from '../../../core/database/Database.js';
import MigrationRunner from '../../../core/database/MigrationRunner.js';
import SchemaDumper from '../../../core/database/SchemaDumper.js';

export default class MigrateSquashCommand extends Command {
  get signature() {
    return 'migrate:squash {--schema-path= : output file path for the schema dump} {--prune : delete squashed migration files} {--force : run without confirmation}';
  }

  get description() {
    return 'squash applied migrations into a single schema snapshot file';
  }

  get group() {
    return 'database';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['prune', 'force'] });
    const force = Boolean(options.force);
    const prune = Boolean(options.prune);

    const prodGuardCode = await this.guardProductionCode(
      force,
      'app is in production, use --force to squash migrations',
      'app is in production mode. squash migrations?',
      'migration squash cancelled'
    );
    if (prodGuardCode !== null) return prodGuardCode;

    if (prune) {
      const pruneGuardCode = await this.guardConfirmationCode(
        force,
        'use --force with --prune in non interactive mode',
        'this will delete squashed migration files from database/migrations. continue?',
        'migration squash cancelled'
      );
      if (pruneGuardCode !== null) return pruneGuardCode;
    }

    const db = new Database();
    const base = projectBasePath();
    const migrationsDir = path.join(base, 'database', 'migrations');

    try {
      await db.ensureDatabaseExists();
      await MigrationRunner.ensureMigrationsTable(db);
      const { set: appliedSet, rows } = await MigrationRunner.listApplied(db);

      if (rows.length === 0) {
        this.completion('no applied migrations to squash');
        await db.close();
        return 0;
      }

      const driverName = db.driverName || 'sqlite';
      const schemaPath = SchemaDumper.resolveSchemaPath(base, driverName, options['schema-path']);

      this.ensureDir(path.dirname(schemaPath));
      const startTime = Date.now();
      const sql = await SchemaDumper.dump(db, rows);
      await fs.promises.writeFile(schemaPath, sql, 'utf8');

      const relSchema = path.relative(base, schemaPath);
      this.header('squashing migrations');
      this.item(relSchema, 'ok', { tag: `[${rows.length} applied]` });

      let prunedCount = 0;
      if (prune && fs.existsSync(migrationsDir)) {
        const files = fs.readdirSync(migrationsDir).filter(f => isCodeFile(f));
        const appliedStems = new Set([...appliedSet].map(stripCodeExtension));
        for (const file of files) {
          if (!appliedStems.has(stripCodeExtension(file))) continue;
          fs.unlinkSync(path.join(migrationsDir, file));
          prunedCount++;
        }
      }

      const pruneNote = prune ? ` and pruned ${prunedCount} file${prunedCount === 1 ? '' : 's'}` : '';
      this.completion(`squashed ${rows.length} migration${rows.length === 1 ? '' : 's'}${pruneNote}`, Date.now() - startTime);
      await db.close();
      return 0;
    } catch (err) {
      this.completionError(`migration squash failed: ${err?.message || String(err)}`);
      await db.close().catch(() => {});
      return 1;
    }
  }
}
