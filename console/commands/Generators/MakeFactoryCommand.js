/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'node:path';
import Command from '../../Command.js';
import Inflector from '../../../core/support/Inflector.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import { resolveCodeFile } from '../../../core/support/InternalHelpers.js';

export default class MakeFactoryCommand extends Command {
  get signature() {
    return 'make:factory <name> {--model= : target model class name} {--ts : generate a typescript file}';
  }

  get description() {
    return 'create a new model factory template';
  }

  get group() {
    return 'generators';
  }

  async handle(args = []) {
    const { options, positional } = this.parseCommandArguments(args, { booleans: ['ts'] });
    const extension = options.ts ? '.ts' : '.js';
    const rawName = positional[0];
    if (!rawName) {
      this.error('please provide a factory name: dstrn make:factory UserFactory');
      return 1;
    }

    const res = this.generateClassScaffold({
      rawName,
      suffix: 'Factory',
      targetDir: 'database/factories',
      templateFile: 'factory.js.tpl',
      extraPlaceholders: ({ name, subDir }) => {
        const rawModel = typeof options.model === 'string' && options.model.trim()
          ? options.model.trim()
          : null;
        // the import extension must match the model file on disk, the --ts flag is only a guess for missing files
        const modelBase = rawModel
          ? rawModel.replace(/^[/\\]+/, '').replace(/\.(js|ts|mjs)$/i, '')
          : name.replace(/Factory$/, '');
        const modelName = Inflector.pascalCase(path.basename(modelBase));
        const resolvedModel = resolveCodeFile(path.join(projectBasePath(), 'models', modelBase));
        const modelRel = path.relative(projectBasePath(), resolvedModel || path.join(projectBasePath(), 'models', `${modelBase}${extension}`));
        const targetDir = subDir && subDir !== '.' ? path.join('database', 'factories', subDir) : path.join('database', 'factories');
        let relPath = path.relative(targetDir, modelRel).split(path.sep).join('/');
        if (!relPath.startsWith('.')) {
          relPath = `./${relPath}`;
        }
        return {
          modelName,
          modelImport: `import ${modelName} from '${relPath}';`
        };
      },
      extension,
      successLabel: 'factory'
    });
    return res.code ?? 0;
  }
}
