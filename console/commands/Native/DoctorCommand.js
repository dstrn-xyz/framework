/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import NativeConfig from './NativeConfig.js';
import NativeToolchain from './NativeToolchain.js';

export default class DoctorCommand extends Command {
  get signature() {
    return 'native:doctor {--desktop : check desktop toolchain} {--android : check android toolchain} {--ios : check ios toolchain}';
  }

  get description() {
    return 'full environment diagnostic for native builds';
  }

  get group() {
    return 'native';
  }

  async handle(args = []) {
    const projectRoot = projectBasePath();
    await NativeConfig.load(projectRoot);

    const target = NativeToolchain.getPlatform(args);
    const runtimesDir = NativeToolchain.getRuntimesDir(projectRoot);
    const startTime = Date.now();
    this.header(target ? `native ${target} diagnostic` : 'native environment diagnostic');

    const cargo = NativeToolchain.cargoCommand();
    const adb = NativeToolchain.findAndroidBinary('adb');

    const groups = [
      {
        id: 'general',
        required: true,
        items: [
          { name: 'config/native.js', check: () => this.checkFile(path.join(projectRoot, 'config', 'native.js')) },
          { name: 'icon file', check: () => this.checkIcon() },
          { name: 'icon format', check: () => this.checkIconFormat() },
          { name: 'node.js', check: () => this.checkCommand(process.execPath, ['--version']) },
        ]
      },
      {
        id: 'desktop',
        section: 'desktop',
        required: target === 'desktop',
        items: [
          { name: 'desktop runtime', check: () => this.checkDir(path.join(runtimesDir, 'desktop', 'src-tauri')) },
          { name: 'rust', check: () => this.checkCommand('rustc', ['--version']) },
          { name: 'cargo', check: () => this.checkCommand(cargo, ['--version']) },
          { name: 'tauri cli', check: () => this.checkCommand(cargo, ['tauri', '--version']) },
        ]
      },
      {
        id: 'ios',
        section: 'ios',
        required: target === 'ios',
        hostSupported: process.platform === 'darwin',
        items: [
          { name: 'ios runtime', check: () => this.checkDir(path.join(runtimesDir, 'ios')) },
          { name: 'xcode', check: () => this.checkCommand('xcodebuild', ['-version']) },
          { name: 'ios simulator', check: () => this.checkSimulator() },
        ]
      },
      {
        id: 'android',
        section: 'android',
        required: target === 'android',
        items: [
          { name: 'android runtime', check: () => this.checkDir(path.join(runtimesDir, 'android', 'app')) },
          { name: 'android sdk', check: () => this.checkAndroidSdk() },
          { name: 'adb', check: () => this.checkCommand(adb, ['--version']) },
          { name: 'java', check: () => NativeToolchain.checkJava() },
          { name: 'gradle wrapper', check: () => this.checkFile(path.join(runtimesDir, 'android', 'gradlew')) },
        ]
      }
    ];

    const activeGroups = target
      ? groups.filter(g => g.id === 'general' || g.id === target)
      : groups;

    const evaluated = await Promise.all(activeGroups.map(async (group) => {
      if (group.hostSupported === false && !target) {
        return {
          ...group,
          results: group.items.map(item => ({ name: item.name, status: 'skip', detail: 'macos required', ok: true }))
        };
      }
      const results = await Promise.all(group.items.map(async (item) => {
        const res = await item.check();
        return { name: item.name, status: res.ok ? 'ok' : 'warn', detail: res.detail, ok: res.ok };
      }));
      return { ...group, results };
    }));

    let requiredFailed = false;
    let warnCount = 0;

    for (const group of evaluated) {
      if (group.section) {
        this.log(`\n  ${this.colors.content_d}${group.section}${this.colors.reset}`);
      }
      for (const r of group.results) {
        if (!r.ok) {
          warnCount++;
          if (group.required) requiredFailed = true;
        }
        this.item(r.name, r.status, { tag: r.detail ? `[${r.detail}]` : '' });
      }
    }

    const durationMs = Date.now() - startTime;

    if (requiredFailed) {
      this.completionError('some required checks failed', durationMs);
      return 1;
    }

    if (warnCount > 0) {
      this.completion(`checks complete (${warnCount} optional warning${warnCount === 1 ? '' : 's'})`, durationMs);
      return 0;
    }

    this.completion('all checks passed', durationMs);
    return 0;
  }

  checkFile(p) {
    const exists = fs.existsSync(p);
    return { ok: exists, detail: exists ? '' : 'not found' };
  }

  checkDir(p) {
    const exists = fs.existsSync(p);
    return { ok: exists, detail: exists ? p.split(/runtimes[/\\]/).pop() : 'not found' };
  }

  async checkIcon() {
    const source = NativeConfig.get('icon.source');
    if (!source || !fs.existsSync(source)) {
      return { ok: false, detail: 'icon file not found' };
    }
    const stats = fs.statSync(source);
    return { ok: true, detail: `${Math.round(stats.size / 1024)}KB` };
  }

  async checkIconFormat() {
    const source = NativeConfig.get('icon.source');
    if (!source || !fs.existsSync(source)) {
      return { ok: false, detail: 'no icon to check' };
    }

    if (process.platform !== 'darwin') {
      return { ok: true, detail: 'RGBA' };
    }

    try {
      const output = await NativeToolchain.execFile('sips', ['-g', 'space', source]);
      const match = output.match(/space:\s*(\S+)/);
      const space = match ? match[1] : 'unknown';
      if (space === 'RGB') return { ok: true, detail: 'RGBA' };
      return { ok: false, detail: `${space} (should be RGB/RGBA, will be auto-converted)` };
    } catch {
      return { ok: false, detail: 'unable to inspect icon' };
    }
  }

  async checkSimulator() {
    if (process.platform !== 'darwin') {
      return { ok: false, detail: 'macos required' };
    }
    try {
      const out = await NativeToolchain.execFile('xcrun', ['simctl', 'list', 'runtimes', '--json']);
      const parsed = JSON.parse(out);
      const iosRuntime = (parsed.runtimes || []).find(r => r.platform === 'iOS' || r.name?.startsWith('iOS'));
      if (iosRuntime) return { ok: true, detail: iosRuntime.name };
      if (parsed.runtimes?.length) return { ok: true, detail: `${parsed.runtimes.length} runtime(s)` };
      return { ok: true, detail: 'available' };
    } catch {
      return { ok: false, detail: 'not found' };
    }
  }

  async checkAndroidSdk() {
    const found = NativeToolchain.findAndroidSdk();
    if (found) return { ok: true, detail: found };
    return { ok: false, detail: 'ANDROID_HOME not set' };
  }

  async checkCommand(file, args = []) {
    try {
      const out = await NativeToolchain.execFile(file, args);
      const version = out.trim().split('\n')[0].slice(0, 60);
      return { ok: true, detail: version };
    } catch {
      return { ok: false, detail: 'not installed' };
    }
  }
}
