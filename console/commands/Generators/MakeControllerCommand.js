/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';

export default class MakeControllerCommand extends Command {
  get signature() {
    return 'make:controller <name> {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new controller template';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const { positional, extension } = this.parseScaffoldArgs(args);
    const raw = positional[0];
    if (!raw) {
      this.error('please provide a controller name: dstrn make:controller UserController');
      return 1;
    }

    const res = this.generateClassScaffold({
      rawName: raw,
      suffix: 'Controller',
      targetDir: 'controllers',
      templateFile: 'controller.js.tpl',
      extension,
      successLabel: 'controller'
    });
    return res.code ?? 0;
  }
}
