/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';

export default class MakeJobCommand extends Command {
  get signature() {
    return 'make:job <name> {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new job template';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const { positional, extension } = this.parseScaffoldArgs(args);
    const raw = positional[0];
    if (!raw) {
      this.error('please provide a job name: dstrn make:job ProcessVideo');
      return 1;
    }

    const res = this.generateClassScaffold({
      rawName: raw,
      targetDir: 'jobs',
      templateFile: 'job.js.tpl',
      extension,
      successLabel: 'job'
    });
    return res.code ?? 0;
  }
}
