/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import Command from '../../Command.js';
import SeederRunner from '../../../core/database/SeederRunner.js';
import Database from '../../../core/database/Database.js';
import { projectBasePath } from '../../../core/support/BasePath.js';

export default class SeedCommand extends Command {
  get signature() {
    return 'seed [name] {--force : force operation to run in production}';
  }

  get description() {
    return 'run database seeders';
  }

  get group() {
    return 'database';
  }

  async handle(args = []) {
    const { options, positional } = this.parseCommandArguments(args, { booleans: ['force'] });
    const targetSeeder = positional[0] || null;

    const guardCode = await this.guardProductionCode(
      Boolean(options.force),
      'app is in production, use --force to run seeders',
      'app is in production mode. run seeders?',
      'seeding cancelled'
    );
    if (guardCode !== null) return guardCode;

    const base = projectBasePath();
    const db = new Database();
    const seedsDir = path.join(base, 'database', 'seeders');
    this.ensureDir(seedsDir);

    try {
      await SeederRunner.seed(seedsDir, db, targetSeeder);
      await db.close();
      return 0;
    } catch (e) {
      this.error(`seeding failed: ${e.message}`);
      try { await db?.close?.(); } catch {}
      return 1;
    }
  }
}
