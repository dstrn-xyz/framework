/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { execFile as cpExecFile, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { projectBasePath } from '../../../core/support/BasePath.js';
import NativeConfig from './NativeConfig.js';
import RuntimeSync from './RuntimeSync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default class NativeToolchain {
  static #binaryCache = new Map();
  static #javaInfoCache = new Map();
  static #sdkCache = undefined;
  static #javaCache = undefined;

  static reset() {
    NativeToolchain.#binaryCache.clear();
    NativeToolchain.#javaInfoCache.clear();
    NativeToolchain.#sdkCache = undefined;
    NativeToolchain.#javaCache = undefined;
  }

  static getPlatform(args = []) {
    if (args.includes('--desktop')) return 'desktop';
    if (args.includes('--android')) return 'android';
    if (args.includes('--ios')) return 'ios';
    return null;
  }

  static cargoCommand() {
    return process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  }

  static gradleInvocation(gradleArgs = []) {
    if (process.platform === 'win32') {
      return { cmd: 'cmd.exe', args: ['/c', 'gradlew.bat', ...gradleArgs] };
    }
    return { cmd: './gradlew', args: gradleArgs };
  }

  static resolveIosProject(dir) {
    const fallback = { projectName: 'dframework', scheme: 'dframework', projectPath: path.join(dir, 'dframework.xcodeproj') };
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return fallback;
    }
    const proj = entries.find(e => e.isDirectory() && e.name.endsWith('.xcodeproj'));
    if (!proj) return fallback;
    const projectName = proj.name.slice(0, -'.xcodeproj'.length) || 'dframework';
    let scheme = projectName;
    try {
      const schemes = fs.readdirSync(path.join(dir, proj.name, 'xcshareddata', 'xcschemes'))
        .filter(n => n.endsWith('.xcscheme'))
        .map(n => n.slice(0, -'.xcscheme'.length))
        .sort();
      if (schemes.length && !schemes.includes(scheme)) scheme = schemes[0];
    } catch {}
    return { projectName, scheme, projectPath: path.join(dir, proj.name) };
  }

  static resolveIosEntitlements(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    const files = entries.filter(e => e.isFile() && e.name.endsWith('.entitlements')).map(e => e.name).sort();
    if (files.length === 0) return null;
    const preferred = `${NativeToolchain.resolveIosProject(dir).projectName}.entitlements`;
    return path.join(dir, files.includes(preferred) ? preferred : files[0]);
  }

  static renameIosCopyIfNeeded(projectRoot, iosDir) {
    const resolvedName = NativeConfig.get('name');
    const rawName = (typeof resolvedName === 'string' && resolvedName.trim() && resolvedName !== 'dframework')
      ? resolvedName
      : path.basename(path.resolve(projectRoot));
    const cleaned = String(rawName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const identifier = !cleaned ? 'app' : (/^[0-9]/.test(cleaned) ? `app${cleaned}` : cleaned);
    if (identifier === 'dframework') return;

    const renamePath = (src, dest) => {
      if (src === dest || !fs.existsSync(src)) return;
      if (fs.existsSync(dest)) {
        fs.rmSync(src, { recursive: true, force: true });
        return;
      }
      fs.renameSync(src, dest);
    };
    const replaceInFile = (file, replacements) => {
      if (!fs.existsSync(file)) return;
      let content = fs.readFileSync(file, 'utf8');
      const original = content;
      for (const [pattern, replacement] of replacements) {
        content = content.replaceAll(pattern, () => replacement);
      }
      if (content !== original) fs.writeFileSync(file, content, 'utf8');
    };

    const templateProject = path.join(iosDir, 'dframework.xcodeproj');
    if (!fs.existsSync(templateProject) || fs.existsSync(path.join(iosDir, `${identifier}.xcodeproj`))) return;

    const sourceDir = NativeToolchain.resolveIosSourceDir(iosDir);
    renamePath(sourceDir, path.join(iosDir, identifier));

    let rootEntries = [];
    try { rootEntries = fs.readdirSync(iosDir, { withFileTypes: true }); } catch { rootEntries = []; }
    for (const entry of rootEntries) {
      if (entry.isFile() && entry.name.endsWith('.entitlements')) {
        renamePath(path.join(iosDir, entry.name), path.join(iosDir, `${identifier}.entitlements`));
      }
    }

    renamePath(templateProject, path.join(iosDir, `${identifier}.xcodeproj`));

    const projectDir = path.join(iosDir, `${identifier}.xcodeproj`);
    renamePath(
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

  static resolveIosSourceDir(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return path.join(dir, 'dframework');
    }
    const dirs = entries.filter(e => e.isDirectory()).map(e => e.name).sort();
    for (const name of dirs) {
      if (fs.existsSync(path.join(dir, name, 'ViewController.swift'))) return path.join(dir, name);
    }
    return path.join(dir, dirs.includes('dframework') ? 'dframework' : (dirs[0] || 'dframework'));
  }

  static execFile(file, args = [], options = {}) {
    return new Promise((resolve, reject) => {
      cpExecFile(file, args, options, (err, stdout, stderr) => {
        if (err) {
          const detail = [stderr, stdout]
            .map((s) => (s || '').toString().trim())
            .filter(Boolean)
            .join('\n');
          return reject(new Error(detail || err.message));
        }
        resolve((stdout || '').toString());
      });
    });
  }

  static parseJavaMajor(versionLine) {
    const match = String(versionLine || '').match(/version "(\d+)(?:\.(\d+))?/);
    if (!match) return null;
    const first = parseInt(match[1], 10);
    if (first === 1) return parseInt(match[2] || '0', 10);
    return first;
  }

  static inspectJavaHome(javaHome) {
    if (!javaHome || !fs.existsSync(javaHome)) return null;
    if (NativeToolchain.#javaInfoCache.has(javaHome)) {
      return NativeToolchain.#javaInfoCache.get(javaHome);
    }

    const binName = process.platform === 'win32' ? 'java.exe' : 'java';
    const bin = path.join(javaHome, 'bin', binName);
    if (!fs.existsSync(bin)) {
      NativeToolchain.#javaInfoCache.set(javaHome, null);
      return null;
    }

    const result = spawnSync(bin, ['-version'], { stdio: 'pipe' });
    const ver = (result.stderr?.toString() || result.stdout?.toString() || '').trim().split('\n')[0];
    const valid = !result.error && result.status === 0;
    const major = valid ? NativeToolchain.parseJavaMajor(ver) : null;
    const supported = valid && major !== null && major >= 17 && major <= 21;
    const info = { path: javaHome, version: ver, major, supported, valid };
    NativeToolchain.#javaInfoCache.set(javaHome, info);
    return info;
  }

  static #findPathJavaHome() {
    const locator = process.platform === 'win32' ? 'where' : 'which';
    const found = spawnSync(locator, ['java'], { stdio: 'pipe' });
    if (found.status !== 0 || !found.stdout) return null;
    const firstBin = found.stdout.toString().trim().split(/\r?\n/)[0]?.trim();
    if (!firstBin) return null;
    try {
      const realBin = fs.realpathSync(firstBin);
      return path.dirname(path.dirname(realBin));
    } catch {
      return null;
    }
  }

  static findJavaHome() {
    if (NativeToolchain.#javaCache !== undefined) return NativeToolchain.#javaCache;

    let fallback = null;
    const evaluateCandidate = (candidate) => {
      const info = NativeToolchain.inspectJavaHome(candidate);
      if (!info) return null;
      if (info.supported) return info.path;
      if (info.valid && !fallback) fallback = info.path;
      return null;
    };

    const directCandidates = [
      process.env.JAVA_HOME,
      '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
      '/Applications/Android Studio.app/Contents/jre/Contents/Home',
      'C:\\Program Files\\Android\\Android Studio\\jbr',
      'C:\\Program Files\\Android\\Android Studio\\jre',
    ];

    for (const candidate of directCandidates) {
      const found = evaluateCandidate(candidate);
      if (found) {
        NativeToolchain.#javaCache = found;
        return found;
      }
    }

    if (process.platform === 'darwin') {
      for (const ver of ['21', '17']) {
        const res = spawnSync('/usr/libexec/java_home', ['-v', ver], { stdio: 'pipe' });
        if (res.status === 0 && res.stdout) {
          const found = evaluateCandidate(res.stdout.toString().trim());
          if (found) {
            NativeToolchain.#javaCache = found;
            return found;
          }
        }
      }
    }

    const pathJava = NativeToolchain.#findPathJavaHome();
    if (pathJava) {
      const found = evaluateCandidate(pathJava);
      if (found) {
        NativeToolchain.#javaCache = found;
        return found;
      }
    }

    NativeToolchain.#javaCache = fallback;
    return fallback;
  }

  static checkJava() {
    const javaHome = NativeToolchain.findJavaHome();
    if (!javaHome) {
      return { ok: false, detail: 'no JAVA_HOME, PATH jdk, or android studio jbr found' };
    }
    const info = NativeToolchain.inspectJavaHome(javaHome);
    if (!info) {
      return { ok: false, detail: `java binary missing in ${javaHome}` };
    }
    if (!info.valid) {
      return { ok: false, detail: info.version ? `${info.path} (${info.version})` : `unable to execute java in ${info.path}` };
    }
    if (!info.supported) {
      const reason = info.major !== null ? `jdk ${info.major}, requires 17 to 21` : 'unsupported jdk version, requires 17 to 21';
      return { ok: false, detail: `${info.path} (${reason})` };
    }
    return { ok: true, detail: info.version ? `${info.path} (${info.version})` : info.path };
  }

  static findAndroidSdk() {
    if (NativeToolchain.#sdkCache !== undefined) return NativeToolchain.#sdkCache;

    const paths = [
      process.env.ANDROID_HOME,
      process.env.ANDROID_SDK_ROOT,
      path.join(process.env.HOME || '', 'Library/Android/sdk'),
      path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk'),
      path.join(process.env.HOME || '', 'Android', 'Sdk'),
    ];

    for (const p of paths) {
      if (p && fs.existsSync(p)) {
        NativeToolchain.#sdkCache = p;
        return p;
      }
    }

    NativeToolchain.#sdkCache = null;
    return null;
  }

  static findAndroidBinary(name) {
    if (NativeToolchain.#binaryCache.has(name)) return NativeToolchain.#binaryCache.get(name);

    const binary = name + (process.platform === 'win32' ? '.exe' : '');
    const sdkDir = NativeToolchain.findAndroidSdk();

    if (sdkDir) {
      const subPaths = [
        path.join('platform-tools', binary),
        path.join('emulator', binary),
        path.join('cmdline-tools', 'latest', 'bin', binary),
        path.join('tools', binary),
        path.join('tools', 'bin', binary)
      ];

      for (const sub of subPaths) {
        const full = path.join(sdkDir, sub);
        if (fs.existsSync(full)) {
          NativeToolchain.#binaryCache.set(name, full);
          return full;
        }
      }
    }

    NativeToolchain.#binaryCache.set(name, name);
    return name;
  }

  static findApk(dir, variant = 'release') {
    const apkDir = path.join(dir, 'app', 'build', 'outputs', 'apk', variant);
    if (!fs.existsSync(apkDir)) return null;
    const apks = fs.readdirSync(apkDir).filter(f => f.endsWith('.apk'));
    return apks.length > 0 ? path.join(apkDir, apks[0]) : null;
  }

  static getRuntimesDir(projectRoot = projectBasePath()) {
    const projectRuntimes = path.join(projectRoot, 'native', 'runtimes');
    if (fs.existsSync(projectRuntimes)) return projectRuntimes;
    return path.join(__dirname, '..', '..', '..', 'runtimes');
  }

  static ensureProjectRuntime(projectRoot, platform) {
    const masterDir = path.join(__dirname, '..', '..', '..', 'runtimes', platform);
    const targetDir = path.join(projectRoot, 'native', 'runtimes', platform);

    if (!fs.existsSync(masterDir)) {
      throw new Error(`framework runtime template for ${platform} not found at ${masterDir}`);
    }

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
      fs.cpSync(masterDir, targetDir, { recursive: true });
      RuntimeSync.ensureBaseline(targetDir, masterDir, platform);
      return targetDir;
    }

    if (platform === 'android') {
      NativeToolchain.#upgradeAndroidRuntime(targetDir);
    }

    if (platform === 'ios') {
      NativeToolchain.#upgradeIosRuntime(targetDir, masterDir);
    }

    // the legacy upgrade above rewrites these files so the baseline must record the upgraded copy
    const copyHashes = platform === 'android'
      ? ['build.gradle', 'gradle/wrapper/gradle-wrapper.properties']
      : [];
    RuntimeSync.ensureBaseline(targetDir, masterDir, platform, { copyHashes });

    return targetDir;
  }

  static #upgradeIosRuntime(targetDir, masterDir) {
    const src = NativeToolchain.resolveIosEntitlements(masterDir);
    const dest = NativeToolchain.resolveIosEntitlements(targetDir)
      || (src ? path.join(targetDir, path.basename(src)) : path.join(targetDir, 'dframework.entitlements'));
    if (!fs.existsSync(dest) && src && fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
    }
  }

  static #upgradeAndroidRuntime(targetDir) {
    const buildGradlePath = path.join(targetDir, 'build.gradle');
    if (fs.existsSync(buildGradlePath)) {
      const content = fs.readFileSync(buildGradlePath, 'utf8');
      const legacyAgp = /com\.android\.tools\.build:gradle:8\.[0-2](?:\.\d+)?/;
      if (legacyAgp.test(content)) {
        fs.writeFileSync(buildGradlePath, content.replace(legacyAgp, 'com.android.tools.build:gradle:8.3.2'));
      }
    }

    const wrapperProps = path.join(targetDir, 'gradle', 'wrapper', 'gradle-wrapper.properties');
    if (fs.existsSync(wrapperProps)) {
      const props = fs.readFileSync(wrapperProps, 'utf8');
      const legacyGradle = /gradle-(?:[0-7](?:\.\d+)+|8\.[0-3](?:\.\d+)?)(?:-\w+)?\.zip/;
      if (legacyGradle.test(props)) {
        fs.writeFileSync(wrapperProps, props.replace(legacyGradle, 'gradle-8.5-all.zip'));
      }
    }
  }

  static prepareAndroidProject(dir, baseEnv = process.env, deviceId = null) {
    const gradlewPath = path.join(dir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
    if (process.platform !== 'win32' && fs.existsSync(gradlewPath)) {
      try { fs.chmodSync(gradlewPath, 0o755); } catch {}
    }

    const sdkDir = NativeToolchain.findAndroidSdk();
    if (sdkDir) {
      const propSdkDir = process.platform === 'win32' ? sdkDir.replace(/\\/g, '/') : sdkDir;
      fs.writeFileSync(path.join(dir, 'local.properties'), `sdk.dir=${propSdkDir}\n`);
    }

    const adbPath = NativeToolchain.findAndroidBinary('adb');
    const javaHome = NativeToolchain.findJavaHome();
    const env = { ...baseEnv };
    if (javaHome) env.JAVA_HOME = javaHome;
    if (sdkDir) {
      env.ANDROID_HOME = sdkDir;
      env.ANDROID_SDK_ROOT = sdkDir;
      const adbDir = path.dirname(adbPath);
      if (adbDir && adbDir !== '.') {
        const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
        const existing = env[pathKey] || '';
        if (!existing.split(path.delimiter).includes(adbDir)) {
          env[pathKey] = existing ? `${adbDir}${path.delimiter}${existing}` : adbDir;
        }
      }
    }
    if (deviceId) env.ANDROID_SERIAL = deviceId;

    return { env };
  }

  static async validateEnvironment(target, cmd, mode = 'build') {
    const verb = mode === 'simulate' ? 'simulation' : 'build';
    try {
      if (target === 'desktop') {
        const cargo = NativeToolchain.cargoCommand();
        await NativeToolchain.execFile(cargo, ['--version']);
        await NativeToolchain.execFile(cargo, ['tauri', '--version']);
        return true;
      }

      if (target === 'android') {
        const adb = NativeToolchain.findAndroidBinary('adb');
        await NativeToolchain.execFile(adb, ['--version']);
        if (!NativeToolchain.findAndroidSdk()) {
          throw new Error('android sdk not found');
        }
        const javaCheck = NativeToolchain.checkJava();
        if (!javaCheck.ok) {
          throw new Error(javaCheck.detail);
        }
        return true;
      }

      if (target === 'ios') {
        if (mode === 'simulate') {
          await NativeToolchain.execFile('xcrun', ['simctl', 'help']);
        } else {
          await NativeToolchain.execFile('xcrun', ['--version']);
          await NativeToolchain.execFile('xcodebuild', ['-version']);
        }
        return true;
      }

      return true;
    } catch (err) {
      cmd.error(`missing dependencies for ${target} ${verb}: ${err.message}`);
      if (target === 'desktop') {
        cmd.log('  please install rust and tauri cli: cargo install tauri-cli');
      } else if (target === 'android') {
        cmd.log('  please install android sdk, platform tools (adb), and jdk 17 to 21');
      } else if (target === 'ios') {
        cmd.log('  please install the full xcode application and active command line tools');
      }
      return false;
    }
  }

  static createProgress(cmd, defaultLabel) {
    let currentPct = 5;
    let active = false;
    return {
      update: (pct, label = defaultLabel) => {
        const num = Number(pct);
        if (!Number.isFinite(num)) return;
        currentPct = Math.max(currentPct, Math.min(99, num));
        cmd.progress(label, currentPct);
        active = true;
      },
      clear: () => {
        if (active) {
          cmd.clearLine();
          active = false;
        }
      }
    };
  }

  static createOutputTail(limit = 32768) {
    const chunks = [];
    let totalLength = 0;
    return {
      append(chunk) {
        const text = String(chunk || '');
        if (!text) return;
        chunks.push(text);
        totalLength += text.length;
        while (totalLength > limit && chunks.length > 1) {
          totalLength -= chunks.shift().length;
        }
        if (totalLength > limit && chunks.length === 1) {
          chunks[0] = chunks[0].slice(-limit);
          totalLength = chunks[0].length;
        }
      },
      text() {
        const joined = chunks.join('');
        return joined.length > limit ? joined.slice(-limit) : joined;
      }
    };
  }

  static runStreamingCommand(child, options = {}) {
    const {
      onData = null,
      onSuccess = null,
      onFailure = null,
      onSpawnError = null,
      onSettle = null,
      progress = null,
    } = options;

    return new Promise((resolve, reject) => {
      const errorTail = NativeToolchain.createOutputTail();
      let settled = false;
      let handled = false;
      let keepRunning = false;
      let drainTimer = null;

      const clearDrainTimer = () => {
        if (drainTimer) {
          clearTimeout(drainTimer);
          drainTimer = null;
        }
      };

      const runSettleHook = (code) => {
        try {
          if (onSettle) onSettle(code);
        } catch {}
      };

      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearDrainTimer();
        runSettleHook(1);
        reject(err);
      };

      const ctx = {
        errorTail,
        progress,
        get settled() { return settled; },
        finish(code = 0) {
          if (settled) return;
          settled = true;
          clearDrainTimer();
          runSettleHook(code);
          resolve(code);
        },
        keepRunning() {
          keepRunning = true;
        },
      };

      const handleData = (stream) => (data) => {
        if (settled || !onData) return;
        try {
          onData(data, stream, ctx);
        } catch (callbackErr) {
          fail(callbackErr);
        }
      };
      if (child.stdout) child.stdout.on('data', handleData('stdout'));
      if (child.stderr) child.stderr.on('data', handleData('stderr'));

      child.on('error', async (err) => {
        if (handled || settled) return;
        handled = true;
        clearDrainTimer();
        try {
          if (onSpawnError) await onSpawnError(err, ctx);
          if (!settled) ctx.finish(1);
        } catch (callbackErr) {
          fail(callbackErr);
        }
      });

      const handleTerminal = async (code, signal) => {
        if (handled || settled) return;
        handled = true;
        clearDrainTimer();
        try {
          if (code === 0) {
            if (onSuccess) await onSuccess(ctx);
            if (!settled && !keepRunning) ctx.finish(0);
            return;
          }
          let failureCode;
          if (onFailure) failureCode = await onFailure(code, signal, ctx);
          if (!settled && !keepRunning) ctx.finish(typeof failureCode === 'number' ? failureCode : (code || 1));
        } catch (callbackErr) {
          fail(callbackErr);
        }
      };

      // close fires after stdio drains so error tails are complete before parsers run, but a grandchild holding the pipe can delay close indefinitely so exit settles after a short drain grace
      child.on('exit', (code, signal) => {
        if (handled || settled || drainTimer) return;
        drainTimer = setTimeout(() => {
          drainTimer = null;
          handleTerminal(code, signal);
        }, 250);
      });

      child.on('close', (code, signal) => {
        handleTerminal(code, signal);
      });
    });
  }

  static parseDesktopError(errorOutput, stripColors) {
    const cleanText = stripColors ? stripColors(errorOutput) : String(errorOutput || '');
    const lines = cleanText.split('\n').map(l => l.trim()).filter(Boolean);
    const match = lines.find(l => /^(?:error(?:\[[^\]]+\])?:|panicked at|could not compile|process didn't exit)/i.test(l));
    return match || 'check your desktop environment';
  }

  static parseIosError(errorOutput, stripColors) {
    const cleanText = stripColors ? stripColors(errorOutput) : String(errorOutput || '');
    const lines = cleanText.split('\n').map(l => l.trim()).filter(Boolean);
    const match = lines.find(l => /(?:^|:\s)error:/i.test(l));
    return match || 'check your xcode environment';
  }

  static parseGradleError(errorOutput) {
    const rawLines = String(errorOutput || '').split('\n').map(l => l.trim()).filter(Boolean);
    const whatWentWrongIdx = rawLines.findIndex(l => l.includes('* What went wrong:'));
    if (whatWentWrongIdx !== -1) {
      const details = [];
      for (let i = whatWentWrongIdx + 1; i < rawLines.length && details.length < 6; i++) {
        const line = rawLines[i];
        if (line.startsWith('* Try:') || line.startsWith('* Exception is:')) break;
        details.push(line);
      }
      if (details.length > 0) return details;
    }

    const compileErrors = rawLines.filter(l =>
      l.startsWith('e: ') ||
      /:\s*error:\s*/i.test(l) ||
      /AAPT:\s*error:/i.test(l)
    );
    if (compileErrors.length > 0) return compileErrors.slice(0, 6);

    const filtered = rawLines
      .filter(l => !l.startsWith('> Task :') || l.endsWith('FAILED'))
      .filter(l => /error|failed|exception|caused by/i.test(l))
      .filter(l => !l.includes('checkKotlinGradlePluginConfigurationErrors'))
      .slice(-5);

    if (filtered.length > 0) return filtered;
    return rawLines.length > 0 ? rawLines.slice(-3) : ['check your android environment'];
  }
}
