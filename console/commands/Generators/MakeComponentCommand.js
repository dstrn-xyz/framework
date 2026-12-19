/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';

export default class MakeComponentCommand extends Command {
  get signature() {
    return 'make:component <name>';
  }

  get description() {
    return 'create a new component template';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const raw = args[0];
    if (!raw) {
      this.error('please provide a component name: dstrn make:component MyButton');
      return 1;
    }

    const res = this.generateClassScaffold({
      rawName: raw,
      targetDir: 'public/js/components',
      templateFile: 'component.js.tpl',
      extraPlaceholders: ({ base }) => {
        let tagName = base.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
        if (!tagName.includes('-')) {
          tagName = `d-${tagName}`;
        }
        return { tagName };
      },
      successLabel: 'component'
    });
    return res.code ?? 0;
  }
}
