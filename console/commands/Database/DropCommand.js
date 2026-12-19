/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import Database from '../../../core/database/Database.js';
import Config from '../../../core/support/Config.js';
import { resolveEnvName } from '../../../core/support/Env.js';

export default class DropCommand extends Command {
  get signature() {
    return 'drop {--force : force the operation without confirmation}';
  }

  get description() {
    return 'drop all tables in the database (with confirmation)';
  }

  get group() {
    return 'database';
  }

  async handle(args = []) {
    if (resolveEnvName(Config.get('app.env')) === 'production') {
      this.error('dropping database tables is disabled in production');
      return 1;
    }

    const { options } = this.parseCommandArguments(args, { booleans: ['force'] });
    const force = Boolean(options.force);
    const db = new Database();
    const dbName = db.cfg.name;

    try {
      const exists = await db.databaseExists();
      if (!exists) {
        this.error(`database "${dbName}" does not exist`);
        return 1;
      }

      const guardCode = await this.guardConfirmationCode(
        force,
        'drop command requires interactive tty confirmation or --force flag',
        `this will drop all tables in database "${dbName}". proceed?`,
        'operation cancelled'
      );
      if (guardCode !== null) return guardCode;

      await db.dropAllTables();
      this.completion(`all tables in database "${dbName}" dropped successfully`);
      return 0;
    } catch (e) {
      this.completionError(`failed to drop tables in database "${dbName}": ${e.message}`);
      return 1;
    } finally {
      try { await db.close(); } catch {}
    }
  }
}