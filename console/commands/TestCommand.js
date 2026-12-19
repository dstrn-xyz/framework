/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import Command from '../Command.js';
import { projectBasePath } from '../../core/support/BasePath.js';
import { sqliteFlagArgs } from '../../core/support/SqliteFlag.js';
import Env from '../../core/support/Env.js';

export default class TestCommand extends Command {
  get signature() {
    return 'test [target] {--watch : run tests in watch mode} {--only : run only marked tests} {--raw : use standard node test output} {--reporter= : custom test reporter}';
  }

  get description() {
    return 'run application tests';
  }

  get group() {
    return 'commands';
  }

  async handle(args = []) {
    const { options, positional } = this.parseCommandArguments(args, {
      booleans: ['watch', 'only', 'raw']
    });

    const flags = [...sqliteFlagArgs()];

    if (options.watch) {
      flags.push('--watch');
    }
    if (options.only) {
      flags.push('--test-only');
    }

    const reporterPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../core/testing/TestReporter.js');
    if (options.reporter === true) {
      this.error('--reporter requires a reporter path');
      return 1;
    }
    if (typeof options.reporter === 'string' && options.reporter.trim()) {
      flags.push(`--test-reporter=${options.reporter.trim()}`);
    } else if (!options.raw && fs.existsSync(reporterPath)) {
      flags.push(`--test-reporter=${reporterPath}`);
    }

    const basePath = projectBasePath();
    const testTargets = [];
    if (positional.length > 0) {
      for (const target of positional) {
        const resolved = path.resolve(basePath, target);
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
          testTargets.push(`${target}/**/*.test.js`, `${target}/**/*.test.ts`, `${target}/**/*.test.mjs`);
        } else {
          testTargets.push(target);
        }
      }
    } else {
      const testsDir = path.join(basePath, 'tests');
      if (!fs.existsSync(testsDir)) {
        this.error('tests directory not found');
        return 1;
      }
      testTargets.push('tests/**/*.test.js', 'tests/**/*.test.ts', 'tests/**/*.test.mjs');
    }

    const envTestingFile = path.join(basePath, '.env.testing');
    if (!fs.existsSync(envTestingFile)) {
      this.error('.env.testing file not found; please create a .env.testing file for your test environment');
      return 1;
    }

    const env = { ...process.env };
    // keys the parent loaded from .env must not leak into the child as host vars, otherwise .env is not ignored in testing
    for (const key of Env.loadedEnvKeys()) {
      delete env[key];
    }
    env.APP_ENV = 'testing';

    const result = spawnSync(process.execPath, [...flags, '--test', ...testTargets], {
      stdio: 'inherit',
      cwd: basePath,
      env
    });

    if (result.error) {
      this.error(`failed to run tests: ${result.error.message}`);
      return 1;
    }

    if (result.status !== null && result.status !== undefined) {
      return result.status;
    }
    return result.signal ? 1 : 0;
  }
}
