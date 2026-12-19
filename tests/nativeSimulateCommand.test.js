/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import SimulateCommand from '../console/commands/Native/SimulateCommand.js';
import { simulateOps } from './_internals.js';
import NativeToolchain from '../console/commands/Native/NativeToolchain.js';
import NativeConfig from '../console/commands/Native/NativeConfig.js';
import LogStreamer from '../console/commands/Native/LogStreamer.js';
import Config from '../core/support/Config.js';

function captureSimulate(cmd) {
  const seen = { errors: [], logs: [], headers: [] };
  cmd.error = (m) => seen.errors.push(String(m));
  cmd.log = (m) => seen.logs.push(String(m));
  cmd.header = (m) => seen.headers.push(String(m));
  return seen;
}

async function withNativeConfig(source, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-native-index-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'native.js'), source);
  NativeConfig.reset();
  await NativeConfig.load(root);
  try {
    await run();
  } finally {
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('native simulate command', () => {
  it('handle rejects a missing platform', async () => {
    const command = new SimulateCommand();
    const seen = captureSimulate(command);
    assert.equal(await command.handle([]), 1);
    assert.ok(seen.errors.some((m) => m.includes('please specify a platform')), seen.errors.join('\n'));
  });

  it('handle stops when android toolchain validation fails', { skip: process.platform === 'win32' && 'shell scripts unsupported on windows' }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-simulate-sdk-'));
    const adbPath = path.join(tmp, 'sdk', 'platform-tools', 'adb');
    fs.mkdirSync(path.dirname(adbPath), { recursive: true });
    fs.writeFileSync(adbPath, '#!/bin/sh\necho adb broken >&2\nexit 1\n');
    fs.chmodSync(adbPath, 0o755);
    const prevHome = process.env.ANDROID_HOME;
    const prevRoot = process.env.ANDROID_SDK_ROOT;
    process.env.ANDROID_HOME = path.join(tmp, 'sdk');
    delete process.env.ANDROID_SDK_ROOT;
    NativeToolchain.reset();
    try {
      const command = new SimulateCommand();
      const seen = captureSimulate(command);
      assert.equal(await command.handle(['--android']), 1);
      assert.ok(seen.errors.some((m) => m.includes('missing dependencies for android simulation')), seen.errors.join('\n'));
    } finally {
      if (prevHome === undefined) delete process.env.ANDROID_HOME; else process.env.ANDROID_HOME = prevHome;
      if (prevRoot === undefined) delete process.env.ANDROID_SDK_ROOT; else process.env.ANDROID_SDK_ROOT = prevRoot;
      NativeToolchain.reset();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
  it('resolves desktop dev urls with an explicit port', () => {
    const command = new SimulateCommand();

    assert.strictEqual(command.resolveDevUrl('http://localhost', 8250), 'http://localhost:8250');
    assert.strictEqual(command.resolveDevUrl('http://localhost:3000', 8250), 'http://localhost:3000');
    assert.strictEqual(command.resolveDevUrl('localhost', 8250), 'http://localhost:8250');
  });

  it('resolves identical urls through resolveDevUrl and resolveUrl across schemes ports and hosts', () => {
    const command = new SimulateCommand();
    const origApp = Config.get('app');
    const base = origApp && typeof origApp === 'object' ? origApp : {};
    const cases = [
      ['http://localhost', 8250, 'http://localhost:8250'],
      ['http://localhost', 80, 'http://localhost'],
      ['https://localhost', 8250, 'https://localhost:8250'],
      ['https://localhost', 443, 'https://localhost'],
      ['https://example.com', 443, 'https://example.com'],
      ['https://example.com', 8443, 'https://example.com:8443'],
      ['http://example.com', 80, 'http://example.com'],
      ['http://example.com', 8080, 'http://example.com:8080'],
      ['http://example.com:3000', 8250, 'http://example.com:3000'],
      ['http://example.com:80', 8250, 'http://example.com'],
      ['https://example.com:443', 8250, 'https://example.com'],
      ['https://example.com:8443', 443, 'https://example.com:8443'],
      ['localhost', 8250, 'http://localhost:8250'],
      ['http://localhost:8250/app/', 8250, 'http://localhost:8250/app'],
      ['http://[::1]', 8250, 'http://[::1]:8250'],
      ['http://[::1]:80', 8250, 'http://[::1]'],
    ];
    try {
      NativeConfig.reset();
      for (const [rawUrl, port, expected] of cases) {
        assert.strictEqual(command.resolveDevUrl(rawUrl, port), expected, `resolveDevUrl ${rawUrl} ${port}`);
        Config.register('app', { ...base, url: rawUrl, port });
        assert.strictEqual(NativeConfig.resolveUrl(), expected, `resolveUrl ${rawUrl} ${port}`);
      }

      assert.strictEqual(command.resolveDevUrl('http://user:pass@example.com', 8250), 'http://user:pass@example.com:8250');
      assert.strictEqual(command.resolveDevUrl('https://example.com/app?x=1#frag', 443), 'https://example.com/app?x=1#frag');
      Config.register('app', { ...base, url: 'http://user:pass@example.com', port: 8250 });
      assert.strictEqual(NativeConfig.resolveUrl(), 'http://example.com:8250');
      Config.register('app', { ...base, url: 'https://example.com/app?x=1#frag', port: 443 });
      assert.strictEqual(NativeConfig.resolveUrl(), 'https://example.com/app');
      assert.deepEqual(NativeConfig.resolveAllowedOrigins(), ['https://example.com']);
    } finally {
      Config.register('app', base);
      NativeConfig.reset();
    }
  });

  it('resolves a platform index before the global index and the global index for other platforms', async () => {
    await withNativeConfig(`export default {
      index: 'http://localhost:826/global',
      android: { index: 'http://localhost:826/m' },
    };`, () => {
      assert.strictEqual(NativeConfig.resolveUrl('android'), 'http://localhost:826/m');
      assert.strictEqual(NativeConfig.resolveUrl('ios'), 'http://localhost:826/global');
      assert.strictEqual(NativeConfig.resolveUrl('desktop'), 'http://localhost:826/global');
      assert.strictEqual(NativeConfig.resolveUrl(), 'http://localhost:826/global');
      assert.deepStrictEqual(NativeConfig.resolveAllowedOrigins('android'), ['http://localhost:826']);
      assert.deepStrictEqual(NativeConfig.resolveAllowedOrigins('ios'), ['http://localhost:826']);
    });
  });

  it('falls back to the app url and port when no index is configured', async () => {
    const base = Config.get('app');
    await withNativeConfig('export default {};', () => {
      try {
        Config.register('app', { ...(base && typeof base === 'object' ? base : {}), url: 'http://localhost', port: 8250 });
        assert.strictEqual(NativeConfig.resolveUrl('android'), 'http://localhost:8250');
        assert.strictEqual(NativeConfig.resolveUrl('ios'), 'http://localhost:8250');
        assert.strictEqual(NativeConfig.resolveUrl(), 'http://localhost:8250');
      } finally {
        Config.register('app', base);
      }
    });
  });

  it('resolves the simulate url from the dev host and port plus the explicit index path', async () => {
    const command = new SimulateCommand();
    const base = Config.get('app');
    await withNativeConfig(`export default {
      index: 'http://localhost:826/global?x=1#frag',
      android: { index: 'http://localhost:826/m' },
    };`, () => {
      try {
        Config.register('app', { ...(base && typeof base === 'object' ? base : {}), url: 'http://localhost', port: 8250 });
        assert.strictEqual(command.resolveSimulateUrl('android'), 'http://localhost:8250/m');
        assert.strictEqual(command.resolveSimulateUrl('ios'), 'http://localhost:8250/global?x=1#frag');
        assert.strictEqual(command.resolveSimulateUrl('desktop'), 'http://localhost:8250/global?x=1#frag');
      } finally {
        Config.register('app', base);
      }
    });
  });

  it('returns the dev url unchanged from resolveSimulateUrl when no explicit index exists', async () => {
    const command = new SimulateCommand();
    const base = Config.get('app');
    await withNativeConfig('export default {};', () => {
      try {
        Config.register('app', { ...(base && typeof base === 'object' ? base : {}), url: 'https://example.com', port: 3000 });
        assert.strictEqual(command.resolveSimulateUrl('android'), 'https://example.com:3000');
        assert.strictEqual(command.resolveSimulateUrl(), 'https://example.com:3000');
      } finally {
        Config.register('app', base);
      }
    });
  });

  it('writes the resolved dev url into the tauri config', () => {
    const command = new SimulateCommand();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-sim-'));
    const tauriDir = path.join(root, 'src-tauri');
    fs.mkdirSync(tauriDir, { recursive: true });

    const configPath = path.join(tauriDir, 'tauri.conf.json');
    fs.writeFileSync(configPath, JSON.stringify({
      build: { devUrl: 'http://localhost:8250', frontendDist: '../dist' }
    }));

    command.prepareDesktopConfig(root, 'http://localhost:3000');

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.strictEqual(config.build.devUrl, 'http://localhost:3000');
    assert.strictEqual(config.build.frontendDist, '../dist');
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('ships with restrictive CSP in default desktop runtime config', () => {
    const defaultTauriConfigPath = path.join(
      path.dirname(new URL(import.meta.url).pathname),
      '../runtimes/desktop/src-tauri/tauri.conf.json'
    );
    const config = JSON.parse(fs.readFileSync(defaultTauriConfigPath, 'utf8'));
    assert.strictEqual(
      config.app?.security?.csp,
      "default-src 'self'; script-src 'self'; connect-src 'self' ipc: http://ipc.localhost ws: wss:"
    );
  });

  it('execFile runs commands with argument arrays without shell injection', async () => {
    await assert.doesNotReject(async () => {
      await NativeToolchain.execFile(process.execPath, ['-e', 'process.exit(0)']);
    });
  });

  it('formats refresh notification with timestamp and runtime level', () => {
    const command = new SimulateCommand();
    let logged = '';
    command.log = (msg) => { logged = msg; };
    command.triggerRefresh('desktop');
    assert.match(logged, /\d{2}:\d{2}:\d{2}/);
    assert.match(logged, /info/);
    assert.match(logged, /runtime/);
    assert.match(logged, /refreshed/);
  });

  it('resolves device label or falls back to device id', async () => {
    const command = new SimulateCommand();
    const label = await command.getDeviceLabel('non-existent-adb', 'emulator-5554');
    assert.strictEqual(label, 'emulator-5554');
  });

  it('detects boot completion via sys.boot_completed property', async () => {
    if (process.platform === 'win32') return;
    const command = new SimulateCommand();
    const mockBin = path.join(os.tmpdir(), 'mock-adb.sh');
    fs.writeFileSync(mockBin, '#!/bin/sh\ncase "$*" in\n  *pm*path*android*) echo "package:/system/framework/framework-res.apk" ;;\n  *) exit 0 ;;\nesac\n', { mode: 0o755 });
    try {
      const booted = await command.waitForBoot(mockBin, 'test-device');
      assert.strictEqual(booted, true);
    } finally {
      try { fs.unlinkSync(mockBin); } catch {}
    }
  });

  it('finds compiled apk in target variant directory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-apk-'));
    const apkDir = path.join(root, 'app', 'build', 'outputs', 'apk', 'debug');
    fs.mkdirSync(apkDir, { recursive: true });
    const apkFile = path.join(apkDir, 'app-debug.apk');
    fs.writeFileSync(apkFile, 'mock-apk');

    const found = NativeToolchain.findApk(root, 'debug');
    assert.strictEqual(found, apkFile);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('respects custom dev url passed in refresh options', () => {
    const command = new SimulateCommand();
    let logged = '';
    command.log = (msg) => { logged = msg; };
    command.triggerRefresh('android', { devUrl: 'http://localhost:3000' });
    assert.match(logged, /refreshed/);
  });

  it('parses gradle errors and bounds output tail', () => {
    const gradleLog = `
> Task :app:compileDebugKotlin FAILED
* What went wrong:
Execution failed for task ':app:compileDebugKotlin'.
> Compilation error. See log for more details
* Try:
> Run with --stacktrace option.
`;
    const parsed = NativeToolchain.parseGradleError(gradleLog);
    assert.strictEqual(parsed.length, 2);
    assert.ok(parsed[0].includes('Execution failed'));

    const tail = NativeToolchain.createOutputTail(10);
    tail.append('1234567890abcdef');
    assert.strictEqual(tail.text(), '7890abcdef');
  });

  it('parses java major version strings across formats', () => {
    assert.strictEqual(NativeToolchain.parseJavaMajor('openjdk version "17.0.10" 2024-01-16'), 17);
    assert.strictEqual(NativeToolchain.parseJavaMajor('java version "1.8.0_402"'), 8);
    assert.strictEqual(NativeToolchain.parseJavaMajor('openjdk version "22.0.1" 2024-04-16'), 22);
  });

  it('handles android apk install retry failure without throwing', async () => {
    if (process.platform === 'win32') return;
    const command = new SimulateCommand();
    command.clearLine = () => {};
    let errMsg = '';
    command.completionError = (msg) => { errMsg = msg; };

    const mockAdb = path.join(os.tmpdir(), 'mock-fail-adb.sh');
    fs.writeFileSync(mockAdb, '#!/bin/sh\nif [ "$3" = "uninstall" ]; then exit 0; fi\necho "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]" >&2\nexit 1\n', { mode: 0o755 });
    try {
      const ok = await simulateOps(command).installAndroidApk(mockAdb, 'emulator-5554', 'com.test.app', '/tmp/fake.apk');
      assert.strictEqual(ok, false);
      assert.ok(errMsg.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE'));
    } finally {
      try { fs.unlinkSync(mockAdb); } catch {}
    }
  });

  it('stores adbPath and deviceId on LogStreamer', () => {
    const streamer = new LogStreamer({ platform: 'android', adbPath: '/sdk/adb', deviceId: 'emulator-5554' });
    assert.strictEqual(streamer.adbPath, '/sdk/adb');
    assert.strictEqual(streamer.deviceId, 'emulator-5554');
  });

  it('buffers partial log lines across stream chunks in LogStreamer', () => {
    const streamer = new LogStreamer({ platform: 'android' });
    const writes = [];
    const origWrite = process.stdout.write;
    process.stdout.write = (chunk) => { writes.push(chunk); return true; };

    try {
      streamer.pipeOutput('[dstrn:info] runtime: hel');
      assert.strictEqual(writes.length, 0);
      streamer.pipeOutput('lo world\n');
      assert.strictEqual(writes.length, 1);
      assert.ok(writes[0].includes('hello world'));
    } finally {
      process.stdout.write = origWrite;
    }
  });

  it('upgrades legacy gradle wrapper alongside agp in ensureProjectRuntime', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-rt-'));
    const androidDir = path.join(root, 'native', 'runtimes', 'android');
    const wrapperDir = path.join(androidDir, 'gradle', 'wrapper');
    fs.mkdirSync(wrapperDir, { recursive: true });
    fs.writeFileSync(path.join(androidDir, 'build.gradle'), 'classpath "com.android.tools.build:gradle:8.2.0"');
    fs.writeFileSync(path.join(wrapperDir, 'gradle-wrapper.properties'), 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.2-all.zip');

    try {
      NativeToolchain.ensureProjectRuntime(root, 'android');
      const gradle = fs.readFileSync(path.join(androidDir, 'build.gradle'), 'utf8');
      const props = fs.readFileSync(path.join(wrapperDir, 'gradle-wrapper.properties'), 'utf8');
      assert.ok(gradle.includes('com.android.tools.build:gradle:8.3.2'));
      assert.ok(props.includes('gradle-8.5-all.zip'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('copies missing entitlements file during ensureProjectRuntime for ios', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-rt-ios-'));
    const iosDir = path.join(root, 'native', 'runtimes', 'ios');
    fs.mkdirSync(iosDir, { recursive: true });

    try {
      NativeToolchain.ensureProjectRuntime(root, 'ios');
      const entitlementsPath = path.join(iosDir, 'dframework.entitlements');
      assert.ok(fs.existsSync(entitlementsPath));
      const content = fs.readFileSync(entitlementsPath, 'utf8');
      assert.ok(content.includes('keychain-access-groups'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('parses desktop compiler errors without matching crate names', () => {
    const output = 'Compiling thiserror v1.0.50\n\x1b[31merror[E0425]\x1b[0m: cannot find value `x` in this scope';
    const parsed = NativeToolchain.parseDesktopError(output, (s) => s.replace(/\x1b\[[0-9;]*m/g, ''));
    assert.ok(parsed.startsWith('error[E0425]: cannot find value'));
  });

  it('cleans up dev server and returns 1 when desktop spawn fails', async () => {
    const command = new SimulateCommand();
    command.log = () => {};
    command.clearLine = () => {};
    let errMsg = '';
    command.completionError = (msg) => { errMsg = msg; };

    const killedPids = [];
    command.ensureDevServer = async () => ({ pid: 999999, killed: false });
    command.killTree = (pid) => { killedPids.push(pid); };

    const origCargo = NativeToolchain.cargoCommand;
    NativeToolchain.cargoCommand = () => 'non-existent-dframework-cargo-bin';

    try {
      const code = await command.runDesktop(os.tmpdir(), { ...process.env }, 'http://localhost:8250');
      assert.strictEqual(code, 1);
      assert.deepStrictEqual(killedPids, [999999]);
      assert.ok(errMsg.includes('desktop simulation failed'));
    } finally {
      NativeToolchain.cargoCommand = origCargo;
    }
  });

  it('combines stderr and stdout when execFile rejects', async () => {
    await assert.rejects(
      () => NativeToolchain.execFile(process.execPath, ['-e', 'console.log("Failure [INSTALL_FAILED_TEST]"); console.error("adb: failed to install app.apk:"); process.exit(1);']),
      (err) => err.message.includes('adb: failed to install app.apk:') && err.message.includes('Failure [INSTALL_FAILED_TEST]')
    );
  });

  it('waits for boot and retries android installation on transient package service failure', async () => {
    if (process.platform === 'win32') return;
    const command = new SimulateCommand();
    command.log = () => {};
    command.clearLine = () => {};
    command.completionError = () => {};

    let bootChecks = 0;
    let installCalls = 0;
    const origExec = NativeToolchain.execFile;
    NativeToolchain.execFile = async (bin, args) => {
      if (args.includes('install')) {
        installCalls++;
        if (installCalls === 1) {
          throw new Error("adb: failed to install app.apk:\ncmd: Can't find service: package");
        }
        return 'Success';
      }
      if (args.includes('shell')) {
        bootChecks++;
        return 'package:/system/framework/framework-res.apk';
      }
      return '';
    };

    try {
      const ok = await simulateOps(command).installAndroidApk('adb', 'emulator-5554', 'com.test.app', '/tmp/app.apk');
      assert.strictEqual(ok, true);
      assert.strictEqual(installCalls, 2);
      assert.ok(bootChecks >= 1);
    } finally {
      NativeToolchain.execFile = origExec;
    }
  });
});
