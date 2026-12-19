/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'node:path';
import Command from '../../Command.js';
import Inflector from '../../../core/support/Inflector.js';

export default class MakeTestCommand extends Command {
  get signature() {
    return 'make:test <name> {--feature : create a feature test} {--browser : create a browser test} {--unit : create a unit test} {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new test file';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const { options, positional } = this.parseCommandArguments(args, {
      booleans: ['feature', 'browser', 'unit', 'ts']
    });
    const extension = options.ts ? '.ts' : '.js';

    const raw = positional[0];
    if (!raw) {
      this.error('please provide a test name: dstrn make:test UserTest');
      return 1;
    }

    let type = 'feature';
    if (options.browser) {
      type = 'browser';
    } else if (options.unit) {
      type = 'unit';
    }

    const targetDir = type === 'browser' ? 'tests/browser' : (type === 'unit' ? 'tests/unit' : 'tests/feature');
    const templateFile = `test_${type}.js.tpl`;

    const subDir = path.dirname(raw);
    const base = path.basename(raw).replace(/\.test\.(js|ts|mjs)$/i, '').replace(/\.(js|ts|mjs)$/i, '');
    let name = Inflector.pascalCase(base);
    if (!name.endsWith('Test')) {
      name += 'Test';
    }

    const fileName = subDir !== '.' ? path.join(subDir, `${name}.test${extension}`) : `${name}.test${extension}`;
    const cleanBase = name.replace(/Test$/, '').toLowerCase();
    const title = `${cleanBase || 'example'} ${type} test`;

    const res = this.generateFromTemplate({
      name,
      fileName,
      targetDir,
      templateFile,
      extension,
      placeholders: { name, title },
      successLabel: `${type} test`
    });
    return res.code ?? 0;
  }
}
