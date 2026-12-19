/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import fs from 'fs';
import Command from '../Command.js';
import TemplateManager from '../TemplateManager.js';
import { ensureAppKey } from '../KeyHelper.js';
import NativeConfig from './Native/NativeConfig.js';
import { spawn } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function toIdentifier(raw) {
  const cleaned = String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!cleaned) return 'app';
  return /^[0-9]/.test(cleaned) ? `app${cleaned}` : cleaned;
}

function toDisplayName(raw) {
  return String(raw || '').replace(/[\r\n/\\]/g, '').trim();
}

function renameCopiedPath(src, dest) {
  if (src === dest || !fs.existsSync(src)) return;
  if (fs.existsSync(dest)) {
    fs.rmSync(src, { recursive: true, force: true });
    return;
  }
  fs.renameSync(src, dest);
}

function replaceInFile(file, replacements) {
  if (!fs.existsSync(file)) return;
  let content = fs.readFileSync(file, 'utf8');
  const original = content;
  for (const [pattern, replacement] of replacements) {
    content = content.replaceAll(pattern, () => replacement);
  }
  if (content !== original) fs.writeFileSync(file, content, 'utf8');
}

async function loadExplicitNativeConfig(projectRoot) {
  const configPath = path.join(projectRoot, 'config', 'native.js');
  if (!fs.existsSync(configPath)) return {};
  try {
    const mod = await import(pathToFileURL(configPath).href);
    return mod.default || {};
  } catch {
    return {};
  }
}

export default class InitCommand extends Command {
  get signature() {
    return 'init <dir>';
  }

  get description() {
    return 'scaffold a minimal dframework project in a new directory';
  }

  async handle(args = []) {
    const target = args[0] || 'dproject';
    const targetDir = this.resolveTargetDir(target);

    if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
      this.error(`directory ${targetDir} already exists and is not empty`);
      return 1;
    }

    this.header(`scaffolding project in ${targetDir}`);

    fs.mkdirSync(targetDir, { recursive: true });

    try {
      await TemplateManager.scaffoldProject(targetDir);
      await this.copyNativeRuntimes(targetDir);
      this.item('template files', 'ok');

      const keyResult = ensureAppKey(targetDir);
      this.item('application key', 'ok', { tag: keyResult.generated ? '[generated]' : '[present]' });
    } catch (err) {
      this.completionError(err.message);
      try {
        if (targetDir !== process.cwd()) {
          fs.rmSync(targetDir, { recursive: true, force: true });
        }
      } catch {}
      return 1;
    }

    if (!process.stdout.isTTY) {
      this.log('installing dependencies');
    }

    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const installer = spawn(npmCmd, ['install', '--silent'], {
      cwd: targetDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32'
    });

    let dots = 0;
    this.progress('installing dependencies');
    const interval = setInterval(() => {
      dots = (dots + 1) % 4;
      this.progress(`installing dependencies${'.'.repeat(dots)}`);
    }, 400);

    let stderrBuf = '';
    installer.stderr.on('data', (chunk) => { stderrBuf += chunk.toString(); });

    return new Promise((resolve) => {
      installer.on('error', () => {
        clearInterval(interval);
        this.clearLine();
        this.completionError('npm is not installed or not in PATH');
        this.log('run the following manually:');
        this.log(`  cd ${target}`);
        this.log(`  npm install\n`);
        resolve(1);
      });

      installer.on('close', (code) => {
        clearInterval(interval);
        this.clearLine();
        if (code !== 0) {
          this.completionError('npm install failed');
          const trimmed = stderrBuf.trim();
          if (trimmed) {
            this.log(`npm stderr:\n${trimmed}\n`);
          }
          this.log('try running manually:');
          this.log(`  cd ${target}`);
          this.log(`  npm install\n`);
          resolve(1);
          return;
        }

        this.item('dependencies', 'ok');
        this.completion(`project created at ${targetDir}`);
        this.log('next steps:');
        this.log(`  cd ${target}`);
        this.log(`  dstrn serve`);
        this.log(`  dstrn doctor\n`);
        resolve(0);
      });
    });
  }

  async copyNativeRuntimes(targetDir) {
    const frameworkRuntimesDir = path.join(__dirname, '..', '..', 'runtimes');
    if (!fs.existsSync(frameworkRuntimesDir)) return;
    const dest = path.join(targetDir, 'native', 'runtimes');
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(frameworkRuntimesDir, dest, { recursive: true });
    await this.#renameCopiedRuntimes(targetDir, dest);
  }

  async #renameCopiedRuntimes(targetDir, dest) {
    const explicit = await loadExplicitNativeConfig(targetDir);
    try {
      const resolved = await NativeConfig.load(targetDir);
      const rawName = (typeof explicit.name === 'string' && explicit.name.trim())
        ? explicit.name
        : (resolved.name && resolved.name !== 'dframework' ? resolved.name : path.basename(targetDir));
      const identifier = toIdentifier(rawName);
      const cleanedDisplay = toDisplayName(rawName);
      const displayName = /[a-zA-Z0-9]/.test(cleanedDisplay) ? cleanedDisplay : identifier;

      this.#renameCopiedIos(dest, identifier);
      this.#renameCopiedAndroid(dest, identifier, explicit);
      this.#renameCopiedDesktop(dest, displayName);
    } finally {
      NativeConfig.reset(targetDir);
    }
  }

  #renameCopiedIos(dest, identifier) {
    const iosDir = path.join(dest, 'ios');
    if (!fs.existsSync(iosDir)) return;

    renameCopiedPath(path.join(iosDir, 'dframework'), path.join(iosDir, identifier));
    renameCopiedPath(path.join(iosDir, 'dframework.entitlements'), path.join(iosDir, `${identifier}.entitlements`));
    renameCopiedPath(path.join(iosDir, 'dframework.xcodeproj'), path.join(iosDir, `${identifier}.xcodeproj`));

    const projectDir = path.join(iosDir, `${identifier}.xcodeproj`);
    renameCopiedPath(
      path.join(projectDir, 'xcshareddata', 'xcschemes', 'dframework.xcscheme'),
      path.join(projectDir, 'xcshareddata', 'xcschemes', `${identifier}.xcscheme`)
    );

    replaceInFile(path.join(projectDir, 'project.pbxproj'), [
      ['/* dframework.app */', `/* ${identifier}.app */`],
      ['path = dframework.app;', `path = ${identifier}.app;`],
      ['dframework.entitlements', `${identifier}.entitlements`],
      ['path = dframework;', `path = ${identifier};`],
      ['name = dframework;', `name = ${identifier};`],
      ['productName = dframework;', `productName = ${identifier};`],
      ['PBXNativeTarget "dframework"', `PBXNativeTarget "${identifier}"`],
      ['PBXProject "dframework"', `PBXProject "${identifier}"`],
      ['/* dframework */', `/* ${identifier} */`]
    ]);

    replaceInFile(path.join(projectDir, 'xcshareddata', 'xcschemes', `${identifier}.xcscheme`), [
      ['container:dframework.xcodeproj', `container:${identifier}.xcodeproj`],
      ['dframework.app', `${identifier}.app`],
      ['BlueprintName = "dframework"', `BlueprintName = "${identifier}"`]
    ]);
  }

  #renameCopiedAndroid(dest, identifier, explicit) {
    const androidDir = path.join(dest, 'android');
    if (!fs.existsSync(androidDir)) return;

    replaceInFile(path.join(androidDir, 'settings.gradle'), [
      [/rootProject\.name\s*=\s*"dframework"/g, `rootProject.name = "${identifier}"`]
    ]);

    const explicitNamespace = explicit.android && typeof explicit.android.namespace === 'string' && explicit.android.namespace.trim()
      ? explicit.android.namespace.trim()
      : null;
    const explicitApplicationId = explicit.android && typeof explicit.android.applicationId === 'string' && explicit.android.applicationId.trim()
      ? explicit.android.applicationId.trim()
      : null;
    if (!explicitNamespace && !explicitApplicationId) return;

    const replacements = [];
    if (explicitNamespace) {
      replacements.push([/namespace\s+['"]com\.dframework['"]/g, `namespace '${explicitNamespace}'`]);
    }
    if (explicitApplicationId) {
      replacements.push([/applicationId\s+"com\.dframework\.app"/g, `applicationId "${explicitApplicationId}"`]);
    }
    replaceInFile(path.join(androidDir, 'app', 'build.gradle'), replacements);
  }

  #renameCopiedDesktop(dest, displayName) {
    const tauriConf = path.join(dest, 'desktop', 'src-tauri', 'tauri.conf.json');
    if (!fs.existsSync(tauriConf)) return;
    replaceInFile(tauriConf, [
      [/"productName"\s*:\s*"dframework"/g, `"productName": ${JSON.stringify(displayName)}`],
      [/"title"\s*:\s*"dframework"/g, `"title": ${JSON.stringify(displayName)}`]
    ]);
  }
}
