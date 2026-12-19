/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';

export default class MakeCommandCommand extends Command {
  get signature() {
    return 'make:command <name> {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new console command template';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const { positional, extension } = this.parseScaffoldArgs(args);
    const raw = positional[0];
    if (!raw) {
      this.error('please provide a command name: dstrn make:command MyCommand');
      return 1;
    }

    const res = this.generateClassScaffold({
      rawName: raw,
      suffix: 'Command',
      targetDir: 'console/commands',
      templateFile: 'command.js.tpl',
      extension,
      successLabel: 'command'
    });
    return res.code ?? 0;
  }
}