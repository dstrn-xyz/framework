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

export default class RollbackCommand extends Command {
  get signature() {
    return 'migrate:rollback {--force : force operation to run in production}';
  }

  get description() {
    return 'rollback the last migration batch';
  }

  get group() {
    return 'database';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['force'] });

    const guardCode = await this.guardProductionCode(
      Boolean(options.force),
      'app is in production, use --force to rollback migrations',
      'app is in production mode. rollback migrations?',
      'rollback cancelled'
    );
    if (guardCode !== null) return guardCode;

    const base = projectBasePath();
    const db = new Database();
    const migrationsDir = path.join(base, 'database', 'migrations');
    this.ensureDir(migrationsDir);

    try {
      await MigrationRunner.rollback(migrationsDir, db);
      await db.close();
      return 0;
    } catch (e) {
      this.error(`rollback failed: ${e.message}`);
      try { await db?.close?.(); } catch {}
      return 1;
    }
  }
}
