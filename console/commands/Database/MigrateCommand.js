/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import Command from '../../Command.js';
import MigrationRunner from '../../../core/database/MigrationRunner.js';
import Database from '../../../core/database/Database.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import SchemaDumper from '../../../core/database/SchemaDumper.js';

export default class MigrateCommand extends Command {
  get signature() {
    return 'migrate {--schema-path= : custom schema dump file path to load on fresh databases} {--force : force operation to run in production}';
  }

  get description() {
    return 'run pending migrations';
  }

  get group() {
    return 'database';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['force'] });

    const guardCode = await this.guardProductionCode(
      Boolean(options.force),
      'app is in production, use --force to run migrations',
      'app is in production mode. run migrations?',
      'migration cancelled'
    );
    if (guardCode !== null) return guardCode;

    const base = projectBasePath();
    const db = new Database();
    const migrationsDir = path.join(base, 'database', 'migrations');
    this.ensureDir(migrationsDir);

    const schemaPath = options['schema-path']
      ? SchemaDumper.resolveSchemaPath(base, db.driverName || 'sqlite', options['schema-path'])
      : null;

    try {
      await MigrationRunner.migrate(migrationsDir, db, { schemaPath });
      await db.close();
      return 0;
    } catch (e) {
      this.error(`migration failed: ${e.message}`);
      try { await db?.close?.(); } catch {}
      return 1;
    }
  }
}
