/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import { stripCodeExtension } from '../../../core/support/InternalHelpers.js';

export default class MakeMigrationCommand extends Command {
  get signature() {
    return 'make:migration <name> {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new migration template';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const { positional, extension } = this.parseScaffoldArgs(args);
    const name = positional[0];
    if (!name) {
      this.error('please provide a migration name: dstrn make:migration create_users_table');
      return 1;
    }

    const migrationsDir = path.resolve(projectBasePath(), 'database', 'migrations');
    this.ensureDir(migrationsDir);

    const timestamp = this.migrationTimestamp();
    const cleanName = stripCodeExtension(name);
    const filename = `${timestamp}_${cleanName}${extension}`;

    const match = cleanName.match(/^(?:create_|add_.*_to_|remove_.*_from_|update_.*_in_|delete_.*_from_)?(.*?)(?:_table)?$/);
    const tableName = (match && match[1]) ? match[1] : cleanName;

    const res = this.generateFromTemplate({
      name,
      targetDir: migrationsDir,
      templateFile: 'migration.js.tpl',
      fileName: filename,
      extension,
      placeholders: { name: tableName, table: tableName },
      successLabel: 'migration'
    });
    return res.code ?? 0;
  }
}
