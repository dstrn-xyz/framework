/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';

export default class MakeMiddlewareCommand extends Command {
  get signature() {
    return 'make:middleware <name> {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new middleware template';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const { positional, extension } = this.parseScaffoldArgs(args);
    const raw = positional[0];
    if (!raw) {
      this.error('please provide a middleware name: dstrn make:middleware AuthMiddleware');
      return 1;
    }

    const res = this.generateClassScaffold({
      rawName: raw,
      suffix: 'Middleware',
      targetDir: 'middlewares',
      templateFile: 'middleware.js.tpl',
      extension,
      successLabel: 'middleware'
    });
    return res.code ?? 0;
  }
}
