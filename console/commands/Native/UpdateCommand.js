/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import RuntimeSync from './RuntimeSync.js';
import NativeToolchain from './NativeToolchain.js';

export default class UpdateCommand extends Command {
  get signature() {
    return 'native:update {--ios} {--android} {--desktop}';
  }

  get description() {
    return 'sync native runtime copies with the framework templates';
  }

  get group() {
    return 'native';
  }

  async handle(args = []) {
    const startTime = Date.now();
    const target = NativeToolchain.getPlatform(args);
    const projectRoot = projectBasePath();
    const platforms = target ? [target] : ['ios', 'android', 'desktop'];

    this.header(target ? `updating native ${target} runtime` : 'updating native runtimes');

    let conflicts = 0;
    let failures = 0;
    for (const platform of platforms) {
      let runtimeDir;
      try {
        runtimeDir = NativeToolchain.ensureProjectRuntime(projectRoot, platform);
      } catch (err) {
        failures++;
        this.item(platform, 'warn', { tag: `[${err.message}]` });
        continue;
      }

      let result;
      try {
        result = new RuntimeSync(projectRoot, platform, { runtimeDir }).update();
      } catch (err) {
        failures++;
        this.item(platform, 'warn', { tag: `[${err.message}]` });
        continue;
      }

      for (const rel of result.updated) {
        this.item(`${platform}/${rel}`, 'ok', { tag: '[updated]' });
      }
      for (const rel of result.added) {
        this.item(`${platform}/${rel}`, 'ok', { tag: '[added]' });
      }
      for (const rel of result.removed) {
        this.item(`${platform}/${rel}`, 'ok', { tag: '[removed]' });
      }
      for (const rel of result.missing) {
        this.item(`${platform}/${rel}`, 'warn', { tag: '[missing, not restored]' });
      }
      for (const rel of result.conflicts) {
        conflicts++;
        this.item(`${platform}/${rel}`, 'warn', { tag: '[conflict, local and upstream both changed]' });
      }

      const synced = result.updated.length + result.added.length + result.removed.length;
      if (synced === 0 && result.conflicts.length === 0 && result.missing.length === 0) {
        this.item(platform, 'ok', { tag: '[up to date]' });
      } else if (synced > 0) {
        this.item(`${platform} summary`, 'ok', { tag: `[${synced} synced, ${result.unchanged.length} unchanged]` });
      }
    }

    const durationMs = Date.now() - startTime;
    if (conflicts > 0 || failures > 0) {
      if (conflicts > 0) {
        this.log('  reconcile each conflict by editing native/runtimes/<platform>/<file> or the upstream template');
      }
      const parts = [];
      if (conflicts > 0) parts.push(`${conflicts} runtime conflict${conflicts === 1 ? '' : 's'}`);
      if (failures > 0) parts.push(`${failures} platform failure${failures === 1 ? '' : 's'}`);
      this.completionError(`update incomplete: ${parts.join(', ')}`, durationMs);
      return 1;
    }

    this.completion('update complete', durationMs);
    return 0;
  }
}
