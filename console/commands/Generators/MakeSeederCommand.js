/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import Inflector from '../../../core/support/Inflector.js';
import { stripCodeExtension } from '../../../core/support/InternalHelpers.js';

export default class MakeSeederCommand extends Command {
  get signature() {
    return 'make:seeder <name> {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new seeder template';
  }

  get group() {
    return 'generators';
  }

  seederFileToTableName(file) {
    file = file.replace(/\.(js|ts|mjs)$/, '');
    file = file.replace(/TableSeeder$/i, '').replace(/Seeder$/i, '');
    return Inflector.inferTableName(file);
  }

  async handle(args = []) {
    const { positional, extension } = this.parseScaffoldArgs(args);
    const name = positional[0];
    if (!name) {
      this.error('please provide a seeder name: dstrn make:seeder UserTableSeeder');
      return 1;
    }

    const file = `${stripCodeExtension(name)}${extension}`;
    const tableName = this.seederFileToTableName(file);

    const res = this.generateFromTemplate({
      name,
      targetDir: 'database/seeders',
      templateFile: 'seeder.js.tpl',
      fileName: file,
      extension,
      placeholders: { tableName },
      successLabel: 'seeder'
    });
    return res.code ?? 0;
  }
}
