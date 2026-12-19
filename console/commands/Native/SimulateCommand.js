/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import http from 'http';
import https from 'https';
import readline from 'readline';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import Command from '../../Command.js';
import Config from '../../../core/support/Config.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import { sqliteFlagArgs } from '../../../core/support/SqliteFlag.js';
import AssetInjector from './AssetInjector.js';
import NativeConfig from './NativeConfig.js';
import NativeToolchain from './NativeToolchain.js';
import LogStreamer from './LogStreamer.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SYM_INSTALL_ANDROID_APK = Symbol('installAndroidApk');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// coredevice reports its own uuid but xcodebuild needs the hardware udid
const IOS_DEVICE_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8}-[0-9a-f]{16}|[0-9a-f]{40})$/i;

export function parseDeviceFlag(args = []) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg !== 'string') continue;
    if (arg === '--device') {
      const next = args[i + 1];
      return typeof next === 'string' && !next.startsWith('--') && next.trim() ? next.trim() : null;
    }
    if (arg.startsWith('--device=')) {
      const value = arg.slice('--device='.length).trim();
      return value || null;
    }
  }
  return undefined;
}

export function parseSimctlDevices(json) {
  const devices = json && typeof json === 'object' ? json.devices || {} : {};
  const targets = [];
  for (const [runtime, list] of Object.entries(devices)) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || !entry.udid) continue;
      targets.push({
        platform: 'ios',
        kind: 'simulator',
        name: entry.name || entry.udid,
        udid: entry.udid,
        state: entry.state || 'unknown',
        runtime,
        usable: entry.isAvailable !== false
      });
    }
  }
  return targets;
}

function isDevicectlUsable(state) {
  const normalized = String(state || '').trim().toLowerCase();
  return normalized.startsWith('available') || normalized.startsWith('connected') || normalized.startsWith('paired');
}

export function parseDevicectlDevices(text = '') {
  const targets = [];
  let columns = null;
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || /^[- ]+$/.test(line)) continue;
    const parts = line.split(/\s{2,}/).map(part => part.trim());
    if (!columns) {
      if ((parts[0] || '').toLowerCase() === 'name') columns = parts.map(part => part.toLowerCase());
      continue;
    }
    if (parts.length < columns.length) continue;
    const row = {};
    columns.forEach((column, index) => { row[column] = parts[index]; });
    if (!UUID_PATTERN.test(row.identifier || '')) continue;
    const state = row.state || 'unknown';
    targets.push({
      platform: 'ios',
      kind: 'device',
      name: row.name || row.identifier,
      hostname: row.hostname || '',
      identifier: row.identifier,
      // devicectl accepts either id so the coredevice uuid is the fallback when the udid column is absent
      udid: row.udid && IOS_DEVICE_ID.test(row.udid) ? row.udid : row.identifier,
      state,
      model: row.model || '',
      usable: isDevicectlUsable(state)
    });
  }
  return targets;
}

export function parseXctraceDevices(text = '') {
  const targets = [];
  let section = null;
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    const header = line.match(/^==\s*(.+?)\s*==$/);
    if (header) {
      section = header[1].toLowerCase();
      continue;
    }
    if (!section || !section.startsWith('devices')) continue;
    const match = line.match(/^(.+?)\s*\(([^()]+)\)\s*\(([0-9a-f-]{25,40})\)$/i);
    if (!match) continue;
    const [, name, osVersion, udid] = match;
    if (!IOS_DEVICE_ID.test(udid)) continue;
    if (/\bmac\b|\bmacbook\b|\bimac\b|\bmbp\b/i.test(name)) continue;
    const offline = section.includes('offline');
    targets.push({
      platform: 'ios',
      kind: 'device',
      name: name.trim(),
      udid,
      state: offline ? 'unavailable' : 'available',
      osVersion,
      usable: !offline
    });
  }
  return targets;
}

export function parseAdbDevices(text = '') {
  const targets = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*') || line.startsWith('adb')) continue;
    const tokens = line.split(/\s+/);
    if (tokens.length < 2) continue;
    const serial = tokens[0];
    let state = tokens[1];
    if (line.includes('no permissions')) state = 'unauthorized';
    const detail = tokens.slice(2).join(' ');
    const modelMatch = detail.match(/\bmodel:(\S+)/);
    // the raw model keeps adb's underscores matchable while the name stays readable
    const model = modelMatch ? modelMatch[1] : '';
    targets.push({
      platform: 'android',
      kind: serial.startsWith('emulator-') ? 'emulator' : 'device',
      serial,
      udid: serial,
      name: model ? model.replace(/_/g, ' ') : serial,
      model,
      state,
      usable: state === 'device'
    });
  }
  return targets;
}

export function matchDeviceTargets(targets = [], query = '') {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return [];
  // exact id and exact name beat fuzzy model matches so a serial never loses to a substring
  const ids = targets.filter(t => [t.udid, t.serial, t.identifier].some(v => v && String(v).toLowerCase() === needle));
  if (ids.length > 0) return ids;
  const names = targets.filter(t => t.name && String(t.name).toLowerCase() === needle);
  if (names.length > 0) return names;
  return targets.filter(t => [t.name, t.model, t.udid, t.serial, t.identifier].some(v => v && String(v).toLowerCase().includes(needle)));
}

export function orderTargets(targets = []) {
  const rank = (t) => (t.kind === 'device' ? 0 : t.kind === 'emulator' ? 1 : 2);
  return [...targets].sort((a, b) => rank(a) - rank(b));
}

export function formatTargetLabel(target = {}) {
  const id = target.udid || target.identifier || target.serial || '';
  const name = target.name || target.model || id;
  const model = target.model && target.model !== name ? ` - ${target.model}` : '';
  const kind = target.kind || 'device';
  const state = target.usable === false && target.state ? `, ${target.state}` : '';
  return `${name}${model} (${id}) [${kind}${state}]`;
}

function targetStateHint(target = {}) {
  const state = String(target.state || '').toLowerCase();
  if (state === 'unauthorized') return 'unauthorized, authorize usb debugging on the device';
  if (state === 'offline') return 'offline, reconnect it';
  if (state === 'unavailable') return 'unavailable, check connection and trust';
  return target.state || 'unavailable';
}

export function androidDeviceUrl(devUrl, serial) {
  if (!String(serial || '').startsWith('emulator-')) return devUrl;
  return String(devUrl).replace(/\b(?:localhost|127\.0\.0\.1)\b/, '10.0.2.2');
}

export function selectDefaultTarget(targets = [], preferred = null) {
  if (preferred && preferred.usable) return preferred;
  const usable = targets.filter(t => t.usable);
  return usable.length === 1 ? usable[0] : null;
}

export function iosLaunchCommands(target = {}, { appPath, identifier, devUrl } = {}) {
  const deviceId = target.udid || target.identifier;
  if (target.kind === 'device') {
    return [
      ['xcrun', ['devicectl', 'device', 'install', 'app', '--device', deviceId, appPath]],
      ['xcrun', ['devicectl', 'device', 'process', 'launch', '--device', deviceId, '--terminate-existing', '--environment-variables', JSON.stringify({ DSTRN_DEV_URL: devUrl }), identifier]]
    ];
  }
  return [
    ['open', ['-a', 'Simulator']],
    ['xcrun', ['simctl', 'install', deviceId, appPath]],
    ['xcrun', ['simctl', 'launch', deviceId, identifier, '--env', `DSTRN_DEV_URL=${devUrl}`]]
  ];
}

export default class SimulateCommand extends Command {
  [SYM_INSTALL_ANDROID_APK](adbPath, deviceId, identifier, apk) { return this.#installAndroidApk(adbPath, deviceId, identifier, apk); }
  #cleanup = null;
  #stdinListener = null;
  get signature() {
    return 'simulate {--desktop|--android|--ios} {--device= : name, udid or serial of the target device}';
  }

  get description() {
    return 'run the application in a platform simulator or runtime';
  }

  get group() {
    return 'native';
  }

  async handle(args = []) {
    const platform = NativeToolchain.getPlatform(args);
    if (!platform) {
      this.error('please specify a platform: dstrn simulate --desktop|--android|--ios');
      return 1;
    }

    const deviceQuery = parseDeviceFlag(args);
    if (deviceQuery === null) {
      this.error('--device requires a name, udid or serial value');
      return 1;
    }
    if (deviceQuery && platform === 'desktop') {
      this.error('--device only applies to ios and android targets, remove it for desktop');
      return 1;
    }

    this.header(`simulating native ${platform} application`);

    if (!(await NativeToolchain.validateEnvironment(platform, this, 'simulate'))) {
      return 1;
    }

    const projectRoot = projectBasePath();
    await NativeConfig.load(projectRoot);
    const frameworkRuntimesDir = NativeToolchain.ensureProjectRuntime(projectRoot, platform);
    if (platform === 'ios') NativeToolchain.renameIosCopyIfNeeded(projectRoot, frameworkRuntimesDir);

    const devUrl = this.resolveSimulateUrl(platform);
    const targetUrl = NativeConfig.resolveUrl(platform);

    const env = {
      ...process.env,
      DSTRN_PROJECT_PATH: projectRoot,
      DSTRN_DEV_URL: devUrl,
      DSTRN_TARGET_URL: targetUrl,
      DSTRN_ALLOWED_ORIGINS: NativeConfig.resolveAllowedOrigins(platform).join(','),
    };
    process.env.DSTRN_DEV_URL = devUrl;

    const injector = new AssetInjector(projectRoot, frameworkRuntimesDir);

    switch (platform) {
      case 'desktop':
        await injector.injectDesktop({ targetUrl: devUrl });
        return this.runDesktop(frameworkRuntimesDir, env, devUrl);
      case 'android':
        await injector.injectAndroid();
        return this.runAndroid(frameworkRuntimesDir, env, devUrl, deviceQuery);
      case 'ios':
        await injector.injectIos();
        return this.runIos(frameworkRuntimesDir, env, devUrl, deviceQuery);
      default:
        return 1;
    }
  }

  #bindSignals() {
    const onSigInt = () => {
      this.#restoreStdin();
      if (this.#cleanup) this.#cleanup();
      process.exit(130);
    };
    const onSigTerm = () => {
      this.#restoreStdin();
      if (this.#cleanup) this.#cleanup();
      process.exit(143);
    };
    process.once('SIGINT', onSigInt);
    process.once('SIGTERM', onSigTerm);
    return () => {
      process.removeListener('SIGINT', onSigInt);
      process.removeListener('SIGTERM', onSigTerm);
    };
  }

  #restoreStdin() {
    if (this.#stdinListener) {
      process.stdin.removeListener('data', this.#stdinListener);
      this.#stdinListener = null;
    }
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
      try { process.stdin.setRawMode(false); } catch {}
    }
    if (process.stdin.isTTY) {
      process.stdin.pause();
    }
  }

  resolveDevUrl(rawUrl, port) {
    return NativeConfig.buildUrl(rawUrl, port);
  }

  resolveSimulateUrl(platform) {
    const base = this.resolveDevUrl(Config.get('app.url', 'http://localhost'), Config.get('app.port', 8250));
    const platformIndex = platform ? NativeConfig.get(`${platform}.index`, null) : null;
    const explicit = platformIndex || NativeConfig.get('index', null);
    if (!explicit) return base;

    try {
      const indexUrl = new URL(explicit);
      const baseUrl = new URL(base);
      const pathname = indexUrl.pathname === '/' ? '' : indexUrl.pathname;
      return `${baseUrl.origin}${pathname}${indexUrl.search}${indexUrl.hash}`;
    } catch {
      return base;
    }
  }

  async runDesktop(dir, env, devUrl) {
    const devServer = await this.ensureDevServer(devUrl, env);
    this.log(`  ${this.colors.content_d}dev server:${this.colors.reset} ${devUrl}`);
    this.log(`  ${this.colors.content_d}target:${this.colors.reset}     desktop`);

    const child = spawn(NativeToolchain.cargoCommand(), ['--color', 'always', 'tauri', 'dev'], {
      cwd: dir,
      env: { ...env, CARGO_TERM_PROGRESS_WHEN: 'always' },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      detached: process.platform !== 'win32'
    });

    this.#cleanup = () => {
      this.#killProcess(devServer);
      this.#killProcess(child);
    };

    const unbindSignals = this.#bindSignals();

    const progress = NativeToolchain.createProgress(this, 'initializing runtime');
    let successLogged = false;
    let buildStarted = false;

    return NativeToolchain.runStreamingCommand(child, {
      progress,
      onSettle: () => {
        unbindSignals();
        this.#restoreStdin();
      },
      onData: (data, stream, ctx) => {
        const msg = data.toString().trim();
        if (!msg) return;
        ctx.errorTail.append(msg + '\n');

        const cleanMatch = msg.match(/Cleaning.*?(?:\[.*?\])?\s*([\d.]+)\s*%/i);
        if (cleanMatch && !successLogged) {
          buildStarted = true;
          const percent = Math.round(parseFloat(cleanMatch[1]));
          if (percent >= 0 && percent <= 100) {
            progress.update(percent, 'initializing runtime');
            return;
          }
        }

        const m = msg.match(/(\d+)\/(\d+)/);
        if (m && msg.includes('[') && msg.includes(']') && !successLogged) {
          buildStarted = true;
          const percent = Math.round((parseInt(m[1], 10) / parseInt(m[2], 10)) * 100);
          if (percent >= 0 && percent <= 100) {
            progress.update(percent, 'initializing runtime');
            return;
          }
        }

        const cleanLine = this.cleanRuntimeLine(msg);
        if (!successLogged && (
          cleanLine.includes('Running `') ||
          cleanLine.includes('Running target/') ||
          cleanLine.includes('Finished `dev` profile') ||
          cleanLine.includes('Finished dev profile') ||
          cleanLine.toLowerCase().includes('dev server') ||
          cleanLine.includes('ready in')
        )) {
          successLogged = true;
          progress.clear();
          this.completion('application ready');
          this.listenForRefresh('desktop', { devUrl }, () => ctx.finish(0));
          return;
        }

        const noise = ['Cleaning', 'Building', 'Watching', 'Compiling', 'Finished', 'Running', 'DevCommand', 'Info'];
        if (!successLogged && !buildStarted && !noise.some(word => msg.includes(word))) {
          if (cleanLine) {
            console.log(`  ${this.colors.cyan}[runtime]${this.colors.reset} ${cleanLine}`);
          }
        } else if (successLogged && cleanLine && !noise.some(word => cleanLine.includes(word))) {
          console.log(`  ${this.colors.cyan}[runtime]${this.colors.reset} ${cleanLine}`);
        }
      },
      onSpawnError: (err) => {
        progress.clear();
        this.#cleanup();
        this.completionError(`desktop simulation failed: ${err.message}`);
      },
      onSuccess: (ctx) => {
        progress.clear();
        this.#killProcess(devServer);
        ctx.finish(0);
      },
      onFailure: (code, signal, ctx) => {
        progress.clear();
        this.#killProcess(devServer);
        this.completionError('desktop simulation failed');
        const cleanedLines = ctx.errorTail.text()
          .split('\n')
          .map(l => this.cleanRuntimeLine(l))
          .filter(Boolean);

        const errorLines = cleanedLines.filter(l =>
          /error:|failed|panic|could not compile|process didn't exit/i.test(l)
        );
        const linesToDisplay = errorLines.length > 0
          ? errorLines
          : (cleanedLines.length > 0 ? [cleanedLines[cleanedLines.length - 1]] : []);

        for (const line of linesToDisplay) {
          this.log(`    ${line}`);
        }
        return code || 1;
      },
    });
  }

  cleanRuntimeLine(msg) {
    return this.stripColors(msg)
      .replace(/\[tauri\]\s+/g, '')
      .split('\n')
      .map(line => line.trim())
      .find(Boolean) || '';
  }

  prepareDesktopConfig(dir, devUrl) {
    const configPath = path.join(dir, 'src-tauri', 'tauri.conf.json');
    if (!fs.existsSync(configPath)) return;

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.build = config.build || {};

    if (config.build.devUrl !== devUrl) {
      config.build.devUrl = devUrl;
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
    }
  }

  async ensureDevServer(devUrl, env) {
    if (await this.isReachable(devUrl)) return null;

    const entry = path.resolve(__dirname, '..', '..', '..', 'bin', 'cli.js');
    // spawn ignores the execArgv option so the flag goes in argv or the
    // dev server boots without it on flag gated node versions
    const child = spawn(process.execPath, [...sqliteFlagArgs(), entry, 'serve'], {
      cwd: env?.DSTRN_PROJECT_PATH || projectBasePath(),
      env: { ...env, DSTRN_WORKER: '1', DSTRN_SUPERVISED: '0' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      shell: false,
      detached: process.platform !== 'win32'
    });

    let exited = false;
    let lastOutput = '';

    const collect = (data) => {
      lastOutput = (lastOutput + data.toString()).slice(-2000);
    };

    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('exit', () => { exited = true; });

    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (await this.isReachable(devUrl)) return child;
      if (exited) {
        const detail = lastOutput.trim().split('\n').pop();
        throw new Error(detail || `framework server exited before ${devUrl} became reachable`);
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }

    this.killTree(child.pid);
    throw new Error(`framework server did not become reachable at ${devUrl}`);
  }

  isReachable(url) {
    return new Promise((resolve) => {
      const parsed = new URL(url);
      const client = parsed.protocol === 'https:' ? https : http;
      const req = client.request(parsed, { method: 'GET', timeout: 1000 }, (res) => {
        res.resume();
        resolve(res.statusCode < 500);
      });

      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
      req.end();
    });
  }

  async runAndroid(dir, env, devUrl, deviceQuery) {
    const adbPath = NativeToolchain.findAndroidBinary('adb');
    const emulator = NativeToolchain.findAndroidBinary('emulator');

    await NativeToolchain.execFile(adbPath, ['start-server']).catch(() => {});

    let targets = await this.listAndroidTargets(adbPath);
    let launchedAvd = null;
    let waitingLineActive = false;

    if (!deviceQuery && !targets.some(t => t.usable)) {
      const pending = targets.some(t => t.state === 'offline');
      if (!pending) {
        const avds = await this.getAndroidAVDs(emulator);
        if (avds.length > 0) {
          launchedAvd = avds[0];
          const emuProc = spawn(emulator, ['-avd', launchedAvd], { stdio: 'ignore', detached: true });
          emuProc.on('error', () => {});
          emuProc.unref();
        }
      }

      if (launchedAvd || pending) {
        let attempts = 0;
        if (process.stdout.isTTY) {
          process.stdout.write(`  ${this.colors.content_d}waiting for device to boot${this.colors.reset}`);
          waitingLineActive = true;
        }
        while (attempts < 30) {
          targets = await this.listAndroidTargets(adbPath);
          if (targets.some(t => t.usable)) break;
          if (process.stdout.isTTY) process.stdout.write('.');
          await new Promise(r => setTimeout(r, 2000));
          attempts++;
        }
      }
    }

    if (waitingLineActive) {
      this.clearLine();
      waitingLineActive = false;
    }

    // adb order is the old devices[0] behaviour for non tty runs
    const defaultTarget = deviceQuery ? null : (targets.find(t => t.usable) || null);
    const target = await this.#chooseTarget('android', targets, deviceQuery, defaultTarget);
    if (!target) return 1;

    const deviceId = target.serial;
    const devServer = await this.ensureDevServer(devUrl, env);
    this.log(`  ${this.colors.content_d}dev server:${this.colors.reset} ${devUrl}`);

    this.#cleanup = () => {
      this.#killProcess(devServer);
    };

    const unbindSignals = this.#bindSignals();

    const booted = await this.waitForBoot(adbPath, deviceId, false);
    if (!booted) {
      this.completionError('timed out waiting for android device to boot');
      unbindSignals();
      this.#cleanup();
      return 1;
    }

    const targetLabel = launchedAvd
      ? `${launchedAvd} (${deviceId})`
      : (target.name && target.name !== deviceId ? `${target.name} (${deviceId})` : await this.getDeviceLabel(adbPath, deviceId));
    this.log(`  ${this.colors.content_d}target:${this.colors.reset}     ${targetLabel}`);

    const prep = NativeToolchain.prepareAndroidProject(dir, env, deviceId);
    const { cmd, args } = NativeToolchain.gradleInvocation(['assembleDebug', '--console=plain']);

    const child = spawn(cmd, args, { cwd: dir, env: prep.env, stdio: 'pipe' });
    const progress = NativeToolchain.createProgress(this, 'initializing runtime');

    return NativeToolchain.runStreamingCommand(child, {
      progress,
      onSettle: () => {
        unbindSignals();
        this.#restoreStdin();
      },
      onData: (data, stream, ctx) => {
        const msg = data.toString();
        ctx.errorTail.append(msg);
        if (stream !== 'stdout') return;
        const match = msg.match(/(\d+)%/);
        if (match) {
          progress.update(parseInt(match[1], 10), 'initializing runtime');
        }
      },
      onSpawnError: (err) => {
        progress.clear();
        this.completionError(`simulation failed: ${err.message}`);
        this.#cleanup();
      },
      onFailure: (code, signal, ctx) => {
        progress.clear();
        this.completionError('android simulation failed');
        for (const line of NativeToolchain.parseGradleError(ctx.errorTail.text())) {
          this.log(`    ${line}`);
        }
        this.#cleanup();
        return code || 1;
      },
      onSuccess: async (ctx) => {
        const apk = NativeToolchain.findApk(dir, 'debug');
        if (!apk) {
          progress.clear();
          this.completionError('failed to locate compiled android debug apk');
          this.#cleanup();
          ctx.finish(1);
          return;
        }

        const identifier = NativeConfig.get('identifier', 'com.dframework.app');
        const installed = await this.#installAndroidApk(adbPath, deviceId, identifier, apk);
        if (!installed) {
          progress.clear();
          this.#cleanup();
          ctx.finish(1);
          return;
        }

        progress.clear();
        this.completion('application ready');

        const streamer = new LogStreamer({ platform: 'android', adbPath, deviceId });
        streamer.start();

        const originalCleanup = this.#cleanup;
        this.#cleanup = () => {
          try { streamer.stop(); } catch {}
          if (originalCleanup) originalCleanup();
        };

        const androidUrl = androidDeviceUrl(devUrl, deviceId);
        if (androidUrl === devUrl && /\b(?:localhost|127\.0\.0\.1)\b/.test(devUrl)) {
          this.warn('physical android device cannot reach localhost, set app.url to a lan address');
        }
        const activity = `${identifier}/com.dframework.MainActivity`;
        const startArgs = [
          '-s', deviceId,
          'shell', 'am', 'start',
          '-n', activity,
          '-a', 'android.intent.action.MAIN',
          '-c', 'android.intent.category.LAUNCHER',
          '--es', 'DSTRN_DEV_URL', androidUrl
        ];
        try {
          const out = await NativeToolchain.execFile(adbPath, startArgs);
          if (out && out.includes('Error:')) {
            await NativeToolchain.execFile(adbPath, ['-s', deviceId, 'shell', 'monkey', '-p', identifier, '-c', 'android.intent.category.LAUNCHER', '1']).catch(() => {});
          }
        } catch {
          await NativeToolchain.execFile(adbPath, ['-s', deviceId, 'shell', 'monkey', '-p', identifier, '-c', 'android.intent.category.LAUNCHER', '1']).catch(() => {});
        }
        ctx.keepRunning();
        this.listenForRefresh('android', { adbPath, deviceId, devUrl }, () => ctx.finish(0));
      },
    });
  }

  async #installAndroidApk(adbPath, deviceId, identifier, apk) {
    const installArgs = ['-s', deviceId, 'install', '-r', '-d', apk];
    const runInstall = async () => {
      const out = await NativeToolchain.execFile(adbPath, installArgs);
      if (out && (out.includes('Failure [') || out.includes('INSTALL_FAILED_'))) {
        throw new Error(out.trim());
      }
    };

    try {
      await runInstall();
      return true;
    } catch (err) {
      return this.#retryAndroidInstall(adbPath, deviceId, identifier, runInstall, err.message || '');
    }
  }

  async #retryAndroidInstall(adbPath, deviceId, identifier, runInstall, msg) {
    const isTransient = /can't find service: package|device offline|waiting for device|not found|broken pipe|protocol fault|closed/i.test(msg);
    if (isTransient) {
      const booted = await this.waitForBoot(adbPath, deviceId);
      if (booted) {
        try {
          await runInstall();
          return true;
        } catch (retryErr) {
          msg = retryErr.message || msg;
        }
      }
    }

    if (msg.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE')) {
      try {
        await NativeToolchain.execFile(adbPath, ['-s', deviceId, 'uninstall', identifier]).catch(() => {});
        await runInstall();
        return true;
      } catch (retryErr) {
        msg = retryErr.message || msg;
      }
    }

    this.clearLine();
    this.completionError(`android installation failed: ${msg}`);
    return false;
  }

  async runIos(dir, env, devUrl, deviceQuery) {
    const simulators = (await this.listIosSimulators()).filter(s => s.runtime.includes('iOS'));
    const physicalDevices = await this.getPhysicalIosDevices();
    // without a flag the simulator side collapses to the best simulator so the picker only opens for real ambiguity
    const best = deviceQuery ? null : await this.getBestSimulator(simulators);
    const candidates = deviceQuery
      ? [...physicalDevices, ...simulators]
      : [...physicalDevices, ...(best ? [best] : [])];

    const target = await this.#chooseTarget('ios', candidates, deviceQuery, best);
    if (!target) return 1;

    const devServer = await this.ensureDevServer(devUrl, env);
    this.log(`  ${this.colors.content_d}dev server:${this.colors.reset} ${devUrl}`);

    this.#cleanup = () => {
      this.#killProcess(devServer);
    };

    const unbindSignals = this.#bindSignals();

    const physical = target.kind === 'device';
    this.log(`  ${this.colors.content_d}target:${this.colors.reset}     ${target.name} (${target.udid})${physical ? ' [device]' : ''}`);

    if (!physical && target.state !== 'Booted') {
      try {
        await NativeToolchain.execFile('xcrun', ['simctl', 'boot', target.udid]);
      } catch {
        await NativeToolchain.execFile('xcrun', ['simctl', 'boot', 'booted']).catch(() => {});
      }
    }

    const buildDir = path.join(dir, 'build');
    if (!fs.existsSync(buildDir)) fs.mkdirSync(buildDir, { recursive: true });

    const iosProject = NativeToolchain.resolveIosProject(dir);

    const result = spawn('xcodebuild', [
      '-project', iosProject.projectPath,
      '-scheme', iosProject.scheme,
      '-destination', `id=${target.udid}`,
      `CONFIGURATION_BUILD_DIR=${buildDir}`,
      'build'
    ], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], shell: false });

    const progress = NativeToolchain.createProgress(this, 'initializing runtime');
    let stepCount = 0;
    const TOTAL_STEPS = 15;

    return NativeToolchain.runStreamingCommand(result, {
      progress,
      onSettle: () => {
        unbindSignals();
        this.#restoreStdin();
      },
      onData: (data, stream, ctx) => {
        const msg = data.toString().trim();
        ctx.errorTail.append(msg + '\n');

        for (const line of msg.split('\n')) {
          if (line.includes('Compile') || line.includes('Link') || line.includes('Copy') || line.includes('Touch')) {
            stepCount++;
            const percent = Math.min(Math.round((stepCount / TOTAL_STEPS) * 100), 99);
            progress.update(percent, 'initializing runtime');
          }
        }
      },
      onSpawnError: (err) => {
        progress.clear();
        this.completionError(`simulation failed: ${err.message}`);
        this.#cleanup();
      },
      onFailure: (code, signal, ctx) => {
        progress.clear();
        const realError = NativeToolchain.parseIosError(ctx.errorTail.text(), (s) => this.stripColors(s));
        this.completionError(`simulation failed: ${realError}`);
        if (physical && /signing|provisioning|development team|team id|certificate|code_sign/i.test(ctx.errorTail.text())) {
          this.log(`  ${this.colors.content_d}physical device builds need signing, set ios.teamId in config/native.js${this.colors.reset}`);
        }
        this.#cleanup();
        return code || 1;
      },
      onSuccess: async (ctx) => {
        progress.clear();
        this.completion('application ready');

        const appPath = path.join(buildDir, `${iosProject.projectName}.app`);
        const identifier = NativeConfig.get('identifier', 'com.dframework.app');
        try {
          if (physical && /\b(?:localhost|127\.0\.0\.1)\b/.test(devUrl)) {
            this.warn('physical ios device cannot reach localhost, set app.url to a lan address');
          }
          for (const [command, commandArgs] of iosLaunchCommands(target, { appPath, identifier, devUrl })) {
            await NativeToolchain.execFile(command, commandArgs);
          }
        } catch (err) {
          this.error(`failed to launch application: ${err.message}`);
          if (physical && /code signature|signing|provisioning|0xe800801c|MIInstallerError/i.test(err.message)) {
            this.log(`  ${this.colors.content_d}physical device builds need signing, set ios.teamId in config/native.js${this.colors.reset}`);
          }
        }

        // log streamer attaches through simctl spawn booted so physical devices skip it
        const streamer = physical ? null : new LogStreamer({ platform: 'ios', processName: iosProject.projectName });
        if (streamer) streamer.start();

        const keepalive = setInterval(() => {}, 60000);
        const originalCleanup = this.#cleanup;
        this.#cleanup = () => {
          clearInterval(keepalive);
          if (streamer) {
            try { streamer.stop(); } catch {}
          }
          if (originalCleanup) originalCleanup();
        };

        ctx.keepRunning();
        this.listenForRefresh('ios', { devUrl, iosTarget: target }, () => ctx.finish(0));
      },
    });
  }

  async listAndroidTargets(adb) {
    try {
      const out = await NativeToolchain.execFile(adb, ['devices', '-l']);
      return parseAdbDevices(out);
    } catch {
      return [];
    }
  }

  async waitForBoot(adbPath, deviceId, showDots = false) {
    const args = deviceId ? ['-s', deviceId] : [];
    await NativeToolchain.execFile(adbPath, [...args, 'wait-for-device'], { timeout: 30000 }).catch(() => {});
    let attempts = 0;
    let startedOwnLine = false;
    while (attempts < 60) {
      const ready = await NativeToolchain.execFile(adbPath, [
        ...args,
        'shell',
        'if [ "$(getprop sys.boot_completed)" = "1" ]; then pm path android; fi'
      ], { timeout: 10000 }).then(out => out.includes('package:')).catch(() => false);
      if (ready) {
        if (startedOwnLine) this.clearLine();
        return true;
      }
      if (!showDots && !startedOwnLine && process.stdout.isTTY) {
        process.stdout.write(`  ${this.colors.content_d}waiting for device to boot${this.colors.reset}`);
        startedOwnLine = true;
      }
      if ((showDots || startedOwnLine) && process.stdout.isTTY) process.stdout.write('.');
      await new Promise(r => setTimeout(r, 1000));
      attempts++;
    }
    if (startedOwnLine) this.clearLine();
    return false;
  }

  async getDeviceLabel(adbPath, deviceId) {
    try {
      const out = await NativeToolchain.execFile(adbPath, ['-s', deviceId, 'emu', 'avd', 'name']);
      const firstLine = out.trim().split('\n')[0]?.trim();
      if (firstLine && firstLine !== 'OK' && !firstLine.includes(' ')) {
        return `${firstLine} (${deviceId})`;
      }
    } catch {}
    return deviceId;
  }

  async getAndroidAVDs(emulator) {
    try {
      const out = await NativeToolchain.execFile(emulator, ['-list-avds']);
      return out.trim().split('\n').filter(l => l.length > 0);
    } catch {
      return [];
    }
  }

  async listIosSimulators() {
    try {
      const out = await NativeToolchain.execFile('xcrun', ['simctl', 'list', 'devices', 'available', '-j']);
      return parseSimctlDevices(JSON.parse(out));
    } catch {
      return [];
    }
  }

  async getPhysicalIosDevices() {
    try {
      const out = await NativeToolchain.execFile('xcrun', ['devicectl', 'list', 'devices', '--columns', 'UDID']);
      return parseDevicectlDevices(out);
    } catch {}
    try {
      const out = await NativeToolchain.execFile('xcrun', ['xctrace', 'list', 'devices']);
      return parseXctraceDevices(out);
    } catch {
      return [];
    }
  }

  #pickBestSimulator(simulators = []) {
    const runtimes = [...new Set(simulators.map(s => s.runtime))].filter(r => r.includes('iOS')).sort().reverse();

    for (const runtime of runtimes) {
      const devices = simulators.filter(s => s.runtime === runtime);
      const booted = devices.find(d => d.state === 'Booted');
      if (booted) return booted;

      const iphone = devices.find(d => d.usable && d.name.toLowerCase().includes('iphone'));
      if (iphone) return iphone;
    }
    return null;
  }

  async getBestSimulator(simulators = null) {
    return this.#pickBestSimulator(simulators || await this.listIosSimulators());
  }

  async #chooseTarget(platform, targets, query, defaultTarget = null) {
    if (query) {
      const matches = orderTargets(matchDeviceTargets(targets, query));
      if (matches.length === 0) {
        this.completionError(`no ${platform} target matches "${query}"`);
        this.#logTargets(targets, 'detected targets');
        return null;
      }
      if (matches.length > 1) {
        this.completionError(`--device "${query}" matches more than one ${platform} target`);
        this.#logTargets(matches, 'matches');
        return null;
      }
      const [match] = matches;
      if (!match.usable) {
        this.completionError(`${platform} target is ${targetStateHint(match)}: ${formatTargetLabel(match)}`);
        return null;
      }
      return match;
    }

    const usable = orderTargets(targets.filter(t => t.usable));
    if (usable.length === 0) {
      this.completionError(`no usable ${platform} targets found`);
      this.#logTargets(targets, 'detected targets');
      this.log(`  connect a device or start a simulator, or pass --device=<name|udid|serial>`);
      return null;
    }

    if (process.stdin.isTTY && process.stdout.isTTY) {
      if (usable.length === 1) return usable[0];
      const picked = await this.#pickTarget(platform, usable);
      if (!picked) {
        this.completionError('no target selected');
        return null;
      }
      return picked;
    }

    // non tty runs keep the old deterministic default instead of failing on a pooled phone plus simulator
    const fallback = selectDefaultTarget(targets, defaultTarget);
    if (fallback) return fallback;

    this.completionError(`multiple ${platform} targets found, pass --device=<name|udid|serial>`);
    this.#logTargets(orderTargets(targets), 'detected targets');
    return null;
  }

  #logTargets(targets, title) {
    if (!targets || targets.length === 0) return;
    this.log(`  ${this.colors.content_d}${title}:${this.colors.reset}`);
    for (const target of targets) {
      const state = target.usable ? '' : ` - ${targetStateHint(target)}`;
      this.log(`    ${formatTargetLabel(target)}${state}`);
    }
  }

  async #pickTarget(platform, targets) {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const { content_d: DIM, cyan: CYAN, reset: RESET } = this.colors;
    let index = 0;
    let printed = false;

    const render = () => {
      if (printed) readline.moveCursor(process.stdout, 0, -targets.length);
      for (let i = 0; i < targets.length; i++) {
        readline.clearLine(process.stdout, 0);
        readline.cursorTo(process.stdout, 0);
        const label = formatTargetLabel(targets[i]);
        process.stdout.write(i === index ? `  ${CYAN}> ${label}${RESET}\n` : `    ${label}\n`);
      }
      printed = true;
    };

    this.log(`  ${DIM}select a ${platform} target${RESET}`);
    render();

    return new Promise((resolve) => {
      function finish(value) {
        process.stdin.removeListener('keypress', onKey);
        process.stdin.removeListener('end', onEnd);
        process.stdin.removeListener('close', onEnd);
        if (typeof process.stdin.setRawMode === 'function') process.stdin.setRawMode(false);
        process.stdin.pause();
        resolve(value);
      }
      function onEnd() {
        finish(null);
      }
      const onKey = (_, key) => {
        if (!key) return;
        if (key.name === 'up' || key.name === 'k') {
          index = (index - 1 + targets.length) % targets.length;
          render();
        } else if (key.name === 'down' || key.name === 'j') {
          index = (index + 1) % targets.length;
          render();
        } else if (key.name === 'return' || key.name === 'enter') {
          finish(targets[index]);
        } else if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
          finish(null);
        }
      };
      process.stdin.on('keypress', onKey);
      process.stdin.on('end', onEnd);
      process.stdin.on('close', onEnd);
    });
  }

  listenForRefresh(platform, opts = {}, onQuit = null) {
    if (!process.stdin.isTTY) return;

    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');

    this.log(`  ${this.colors.content_d}press R to refresh, Q to quit${this.colors.reset}\n`);

    const onData = (key) => {
      if (key === 'r' || key === 'R') {
        this.triggerRefresh(platform, opts);
      }

      if (key === 'q' || key === 'Q' || key === '\u0003') {
        this.#restoreStdin();
        if (this.#cleanup) this.#cleanup();
        if (onQuit) {
          onQuit();
        } else {
          process.exit(0);
        }
      }
    };
    this.#stdinListener = onData;
    process.stdin.on('data', onData);
  }

  triggerRefresh(platform, opts = {}) {
    const devUrl = opts.devUrl || process.env.DSTRN_DEV_URL || 'http://localhost:8250';

    switch (platform) {
      case 'ios': {
        const identifier = NativeConfig.get('identifier', 'com.dframework.app');
        const target = opts.iosTarget;
        if (target && target.kind === 'device') {
          const relaunch = spawn('xcrun', [
            'devicectl', 'device', 'process', 'launch',
            '--device', target.udid || target.identifier,
            '--terminate-existing',
            '--environment-variables', JSON.stringify({ DSTRN_DEV_URL: devUrl }),
            identifier
          ], { stdio: 'ignore', shell: false });
          relaunch.on('error', () => {});
          break;
        }
        const simulatorId = target && target.udid ? target.udid : 'booted';
        const termProc = spawn('xcrun', ['simctl', 'terminate', simulatorId, identifier], { stdio: 'ignore', shell: false });
        termProc.on('error', () => {});
        setTimeout(() => {
          const launchProc = spawn('xcrun', ['simctl', 'launch', simulatorId, identifier, '--env', `DSTRN_DEV_URL=${devUrl}`], { stdio: 'ignore', shell: false });
          launchProc.on('error', () => {});
        }, 500);
        break;
      }
      case 'android':
        if (opts.adbPath) {
          const adbArgs = opts.deviceId ? ['-s', opts.deviceId] : [];
          const keyProc = spawn(opts.adbPath, [...adbArgs, 'shell', 'input', 'keyevent', 'KEYCODE_DPAD_UP'], { stdio: 'ignore', shell: false });
          keyProc.on('error', () => {});
          const identifier = NativeConfig.get('identifier', 'com.dframework.app');
          const androidUrl = androidDeviceUrl(devUrl, opts.deviceId);
          const amProc = spawn(opts.adbPath, [
            ...adbArgs,
            'shell', 'am', 'start',
            '-n', `${identifier}/com.dframework.MainActivity`,
            '-a', 'android.intent.action.MAIN',
            '-c', 'android.intent.category.LAUNCHER',
            '--es', 'DSTRN_DEV_URL', androidUrl
          ], { stdio: 'ignore', shell: false });
          amProc.on('error', () => {});
        }
        break;
      case 'desktop':
        break;
    }

    this.log(LogStreamer.formatEntry('info', 'runtime', 'refreshed'));
  }

  #killProcess(proc) {
    if (!proc || !proc.pid) return;
    if (proc.exitCode !== null && proc.exitCode !== undefined) return;
    if (proc.killed) return;
    this.killTree(proc.pid);
  }

  killTree(pid) {
    if (!pid) return;
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {}
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {}
      }
    }
  }
}
