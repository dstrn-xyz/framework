/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import NativeToolchain from './NativeToolchain.js';

export default class CleanCommand extends Command {
  get signature() {
    return 'native:clean {--ios} {--android} {--desktop}';
  }

  get description() {
    return 'clean native build caches and derived data';
  }

  get group() {
    return 'native';
  }

  async handle(args = []) {
    const startTime = Date.now();
    const target = NativeToolchain.getPlatform(args);
    const projectRoot = projectBasePath();
    const projectRuntimes = path.join(projectRoot, 'native', 'runtimes');

    this.header(target ? `cleaning ${target} build artifacts` : 'cleaning native build artifacts');

    if (fs.existsSync(projectRuntimes)) {
      if (target) {
        await this.cleanPlatform(target, projectRuntimes);
      } else {
        await this.cleanPlatform('ios', projectRuntimes);
        await this.cleanPlatform('android', projectRuntimes);
        await this.cleanPlatform('desktop', projectRuntimes);
      }
    }

    if (target) {
      const targetBuild = path.join(projectRoot, 'native', 'builds', target);
      if (fs.existsSync(targetBuild)) {
        fs.rmSync(targetBuild, { recursive: true, force: true });
        this.item(`native/builds/${target}`, 'ok', { tag: '[removed]' });
      }
    } else {
      const projectBuilds = path.join(projectRoot, 'native', 'builds');
      if (fs.existsSync(projectBuilds)) {
        fs.rmSync(projectBuilds, { recursive: true, force: true });
        this.item('native/builds', 'ok', { tag: '[removed]' });
      }
    }

    const durationMs = Date.now() - startTime;
    this.completion('clean complete', durationMs);
    return 0;
  }

  async cleanPlatform(target, base) {
    const dir = path.join(base, target);
    if (!fs.existsSync(dir)) return;

    switch (target) {
      case 'ios': {
        const buildDir = path.join(dir, 'build');
        if (fs.existsSync(buildDir)) {
          fs.rmSync(buildDir, { recursive: true, force: true });
          fs.mkdirSync(buildDir, { recursive: true });
          this.item('ios runtime cache', 'ok', { tag: '[cleaned]' });
        }
        break;
      }
      case 'android': {
        const gradlew = path.join(dir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
        if (fs.existsSync(gradlew)) {
          const prep = NativeToolchain.prepareAndroidProject(dir);
          const { cmd, args } = NativeToolchain.gradleInvocation(['clean']);
          await this.runClean(cmd, args, dir, 'android', prep.env);
        }
        const buildDir = path.join(dir, 'app', 'build');
        if (fs.existsSync(buildDir)) {
          fs.rmSync(buildDir, { recursive: true, force: true });
        }
        break;
      }
      case 'desktop': {
        const tauriDir = path.join(dir, 'src-tauri');
        if (fs.existsSync(path.join(tauriDir, 'Cargo.toml'))) {
          await this.runClean(NativeToolchain.cargoCommand(), ['clean'], tauriDir, 'desktop');
        }
        break;
      }
    }
  }

  async runClean(cmd, args, cwd, label, env = process.env) {
    try {
      await NativeToolchain.execFile(cmd, args, { cwd, env });
      this.item(`${label} runtime cache`, 'ok', { tag: '[cleaned]' });
    } catch (err) {
      this.item(`${label} runtime cache`, 'warn', { tag: `[${err.message}]` });
    }
  }
}
