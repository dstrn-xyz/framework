/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { projectBasePath } from '../../../core/support/BasePath.js';
import Command from '../../Command.js';
import TranslationAnalyzer from '../../TranslationAnalyzer.js';

export default class LangLintCommand extends Command {
  get signature() {
    return 'lang:lint {--strict : fail on unused translation keys}';
  }

  get description() {
    return 'check translation keys across locales and verify view references';
  }

  get group() {
    return 'architecture';
  }

  async handle(args = []) {
    const startTime = Date.now();
    this.header('translation verification');

    const { options } = this.parseCommandArguments(args, { booleans: ['strict'] });
    const isStrict = Boolean(options.strict);
    const analyzer = new TranslationAnalyzer(projectBasePath());
    const result = await analyzer.analyze();

    const durationMs = Date.now() - startTime;
    if (result.totalIssues === 0 && result.unusedKeys.length === 0) {
      this.completion('all translation keys are complete and verified', durationMs);
      return 0;
    }

    if (result.totalIssues > 0) {
      this.#printIssues(result);
      this.completionError(`found ${result.totalIssues} translation issue${result.totalIssues === 1 ? '' : 's'}`, durationMs);
      return 1;
    }

    this.#printUnused(result.unusedKeys);
    if (isStrict) {
      this.completionError(`found ${result.unusedKeys.length} unused translation key${result.unusedKeys.length === 1 ? '' : 's'}`, durationMs);
      return 1;
    }

    this.completion(`found ${result.unusedKeys.length} unused translation key${result.unusedKeys.length === 1 ? '' : 's'}`, durationMs);
    return 0;
  }

  #printIssues(result) {
    if (result.fileErrors.length > 0) {
      this.log('invalid translation files:');
      for (const fe of result.fileErrors) {
        this.item(fe.file, 'error', { tag: fe.error });
      }
    }

    if (result.missingInReferences.length > 0) {
      this.log('missing translations:');
      for (const item of result.missingInReferences) {
        const tag = !item.definedInAny ? `'${item.key}' not defined` : `'${item.key}' missing in [${item.missingLocales.join(', ')}]`;
        this.item(`${item.file}:${item.line}`, 'error', { tag });
      }
    }

    if (result.asymmetricKeys.length > 0) {
      this.log('asymmetric translation keys:');
      for (const k of result.asymmetricKeys) {
        this.item(`${k.locale}: ${k.key}`, 'warn', { tag: `defined in [${k.definedIn.join(', ')}]` });
      }
    }

    if (result.unusedKeys.length > 0) {
      this.#printUnused(result.unusedKeys);
    }
  }

  #printUnused(unusedKeys) {
    this.log('unused translation keys:');
    for (const item of unusedKeys) {
      this.item(item.key, 'warn', { tag: `[${item.definedIn.join(', ')}]` });
    }
  }
}