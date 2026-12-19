/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../Command.js';
import { projectBasePath } from '../../core/support/BasePath.js';
import { forceAppKey } from '../KeyHelper.js';

export default class KeyGenerateCommand extends Command {
  get signature() {
    return 'key:generate {--force : force operation to run in production}';
  }

  get description() {
    return 'generate a random application key and write it to the .env file';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['force'] });

    const guardCode = await this.guardProductionCode(
      Boolean(options.force),
      'app is in production, use --force to generate a new application key',
      'app is in production mode. generate a new application key?',
      'key generation cancelled'
    );
    if (guardCode !== null) return guardCode;

    forceAppKey(projectBasePath());
    this.completion('APP_KEY generated and written to .env');
    return 0;
  }
}