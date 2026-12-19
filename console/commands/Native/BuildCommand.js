/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import AssetInjector from './AssetInjector.js';
import NativeConfig from './NativeConfig.js';
import NativeToolchain from './NativeToolchain.js';

export default class BuildCommand extends Command {
  get signature() {
    return 'build {--desktop|--android|--ios}';
  }

  get description() {
    return 'build a production binary for the target platform';
  }

  get group() {
    return 'native';
  }

  async handle(args = []) {
    const target = NativeToolchain.getPlatform(args);
    if (!target) {
      this.error('please specify a target: dstrn build --desktop|--android|--ios');
      return 1;
    }

    if (!(await NativeToolchain.validateEnvironment(target, this, 'build'))) {
      return 1;
    }

    const projectRoot = projectBasePath();
    const frameworkRuntimesDir = NativeToolchain.ensureProjectRuntime(projectRoot, target);
    const buildDir = path.join(projectRoot, 'native', 'builds', target);
    await NativeConfig.load(projectRoot);
    if (target === 'ios') NativeToolchain.renameIosCopyIfNeeded(projectRoot, frameworkRuntimesDir);
    const injector = new AssetInjector(projectRoot, frameworkRuntimesDir);

    this.ensureDir(buildDir);
    const targetUrl = NativeConfig.resolveUrl(target);
    this.header(`building native ${target} application`);
    this.log(`  ${this.colors.content_d}target url:${this.colors.reset} ${targetUrl}`);

    const env = {
      ...process.env,
      DSTRN_PROJECT_PATH: projectRoot,
      DSTRN_BUILD_OUTPUT: buildDir,
      DSTRN_TARGET_URL: targetUrl,
      DSTRN_ALLOWED_ORIGINS: NativeConfig.resolveAllowedOrigins(target).join(','),
    };

    switch (target) {
      case 'desktop':
        await injector.injectDesktop();
        return this.runDesktopBuild(frameworkRuntimesDir, buildDir, env);
      case 'android':
        await injector.injectAndroid();
        return this.runAndroidBuild(frameworkRuntimesDir, buildDir, env);
      case 'ios':
        await injector.injectIos();
        return this.runIosBuild(frameworkRuntimesDir, buildDir, env);
      default:
        return 1;
    }
  }

  async runDesktopBuild(dir, out, env) {
    const child = spawn(NativeToolchain.cargoCommand(), ['tauri', 'build', '--', '--message-format=json-render-diagnostics'], { cwd: dir, env, stdio: 'pipe' });
    const progress = NativeToolchain.createProgress(this, 'compiling native assets');
    let buffer = '';
    let compiledCount = 0;
    let totalToCompile = 0;

    progress.update(5, 'preparing native build');

    return NativeToolchain.runStreamingCommand(child, {
      progress,
      onData: (data, stream, ctx) => {
        if (stream === 'stdout') {
          buffer += data.toString();
          const lines = buffer.split('\n');
          buffer = lines.pop();

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const json = JSON.parse(line);
              if (json.reason === 'compiler-artifact' && json.fresh === false) {
                compiledCount++;
                const targetPct = Math.min(80, 10 + Math.round((compiledCount / Math.max(totalToCompile, compiledCount, 1)) * 70));
                progress.update(targetPct, 'compiling native assets');
              } else if (json.reason === 'build-finished') {
                progress.update(85, 'bundling desktop application');
              }
            } catch {}
          }
          return;
        }

        const text = data.toString();
        ctx.errorTail.append(text);

        if (text.includes('Compiling ')) {
          const matches = text.match(/Compiling\s+/g);
          if (matches) {
            totalToCompile += matches.length;
            const targetPct = Math.min(80, 10 + Math.round((compiledCount / Math.max(totalToCompile, 1)) * 70));
            progress.update(targetPct, 'compiling native assets');
          }
        } else if (text.includes('Bundling') || text.includes('Finished')) {
          progress.update(90, 'bundling desktop application');
        }
      },
      onSpawnError: (err) => {
        progress.clear();
        this.completionError(`desktop build failed: ${err.message}`);
      },
      onSuccess: () => {
        progress.clear();
        const bundleDir = path.join(dir, 'src-tauri', 'target', 'release', 'bundle');
        this.ensureDir(out);
        this.copyBundleOutputs(bundleDir, out);
        this.item(out, 'ok', { tag: '[desktop bundle]' });
        this.completion('desktop build completed');
      },
      onFailure: (code, signal, ctx) => {
        progress.clear();
        const realError = NativeToolchain.parseDesktopError(ctx.errorTail.text(), (s) => this.stripColors(s));
        this.completionError(`desktop build failed: ${realError}`);
        return code || 1;
      },
    });
  }

  copyBundleOutputs(bundleDir, out) {
    if (!fs.existsSync(bundleDir)) return;
    const targets = [
      { dir: 'macos', ext: '.app', recursive: true },
      { dir: 'dmg', ext: '.dmg', recursive: false },
      { dir: 'msi', ext: '.msi', recursive: false },
      { dir: 'nsis', ext: '.exe', recursive: false },
      { dir: 'deb', ext: '.deb', recursive: false },
      { dir: 'appimage', ext: '.appimage', recursive: false }
    ];

    for (const target of targets) {
      const targetPath = path.join(bundleDir, target.dir);
      if (!fs.existsSync(targetPath)) continue;
      for (const f of fs.readdirSync(targetPath)) {
        if (!f.toLowerCase().endsWith(target.ext)) continue;
        const src = path.join(targetPath, f);
        const dest = path.join(out, f);
        if (target.recursive) {
          fs.cpSync(src, dest, { recursive: true });
        } else {
          fs.copyFileSync(src, dest);
        }
      }
    }
  }

  async runAndroidBuild(dir, out, env) {
    const prep = NativeToolchain.prepareAndroidProject(dir, env);
    const { cmd, args } = NativeToolchain.gradleInvocation(['assembleRelease']);
    const child = spawn(cmd, args, { cwd: dir, env: prep.env, stdio: 'pipe' });
    const progress = NativeToolchain.createProgress(this, 'compiling android application');
    let stepCount = 0;

    progress.update(5, 'preparing android build');

    return NativeToolchain.runStreamingCommand(child, {
      progress,
      onData: (data, stream, ctx) => {
        const text = data.toString();
        ctx.errorTail.append(text);
        if (text.includes('> Task :')) {
          stepCount++;
          const targetPct = Math.min(85, 10 + Math.round((stepCount / 20) * 75));
          progress.update(targetPct, 'compiling android application');
        } else if (text.includes('BUILD SUCCESSFUL')) {
          progress.update(95, 'packaging android application');
        }
      },
      onSpawnError: (err) => {
        progress.clear();
        this.completionError(`android build failed: ${err.message}`);
      },
      onSuccess: () => {
        progress.clear();
        const apk = NativeToolchain.findApk(dir, 'release');
        if (apk) {
          this.ensureDir(out);
          const dest = path.join(out, path.basename(apk));
          fs.copyFileSync(apk, dest);
          this.item(dest, 'ok', { tag: '[android apk]' });
        }
        this.completion('android build completed');
      },
      onFailure: (code, signal, ctx) => {
        progress.clear();
        const lines = NativeToolchain.parseGradleError(ctx.errorTail.text());
        this.completionError(`android build failed: ${lines[0]}`);
        for (const line of lines.slice(1)) {
          this.log(`    ${line}`);
        }
        return code || 1;
      },
    });
  }

  async runIosBuild(dir, out, env) {
    const iosProject = NativeToolchain.resolveIosProject(dir);
    const archivePath = path.join(out, `${iosProject.projectName}.xcarchive`);
    const child = spawn('xcodebuild', ['-project', iosProject.projectPath, '-scheme', iosProject.scheme, 'archive', '-archivePath', archivePath], { cwd: dir, env, stdio: 'pipe' });
    const progress = NativeToolchain.createProgress(this, 'archiving ios application');
    let stepCount = 0;

    progress.update(5, 'preparing ios build');

    return NativeToolchain.runStreamingCommand(child, {
      progress,
      onData: (data, stream, ctx) => {
        const text = data.toString();
        ctx.errorTail.append(text);
        const matches = text.match(/(CompileSwift|CompileC|Ld|CodeSign|GenerateDSYMFile|Touch|Validate|Strip)/g);
        if (matches) {
          stepCount += matches.length;
          const targetPct = Math.min(90, 10 + Math.round((stepCount / 15) * 80));
          progress.update(targetPct, 'archiving ios application');
        } else if (text.includes('ARCHIVE SUCCEEDED')) {
          progress.update(95, 'archiving ios application');
        }
      },
      onSpawnError: (err) => {
        progress.clear();
        this.completionError(`ios build failed: ${err.message}`);
      },
      onSuccess: () => {
        progress.clear();
        this.item(archivePath, 'ok', { tag: '[ios archive]' });
        this.completion('ios build completed');
      },
      onFailure: (code, signal, ctx) => {
        progress.clear();
        const realError = NativeToolchain.parseIosError(ctx.errorTail.text(), (s) => this.stripColors(s));
        this.completionError(`ios build failed: ${realError}`);
        return code || 1;
      },
    });
  }
}
