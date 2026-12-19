/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import Inflector from '../../../core/support/Inflector.js';

export default class MakeModelCommand extends Command {
  get signature() {
    return 'make:model <name> {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new model template';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const { positional, extension } = this.parseScaffoldArgs(args);
    const rawName = positional[0];
    if (!rawName) {
      this.error('please provide a model name: dstrn make:model User');
      return 1;
    }

    const res = this.generateClassScaffold({
      rawName,
      targetDir: 'models',
      templateFile: 'model.js.tpl',
      extension,
      extraPlaceholders: ({ name }) => ({
        tableName: Inflector.inferTableName(name)
      }),
      successLabel: 'model'
    });
    return res.code ?? 0;
  }
}
