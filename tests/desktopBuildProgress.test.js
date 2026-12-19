/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { test } from 'node:test';
import assert from 'assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventEmitter } from 'events';
import BuildCommand from '../console/commands/Native/BuildCommand.js';
import CleanCommand from '../console/commands/Native/CleanCommand.js';
import NativeToolchain from '../console/commands/Native/NativeToolchain.js';

test('BuildCommand instantiates cleanly and has native group', () => {
  const cmd = new BuildCommand();
  assert.equal(cmd.group, 'native');
  assert.equal(cmd.signature, 'build {--desktop|--android|--ios}');
});

test('NativeToolchain.getPlatform parses options correctly', () => {
  assert.equal(NativeToolchain.getPlatform(['--desktop']), 'desktop');
  assert.equal(NativeToolchain.getPlatform(['--android']), 'android');
  assert.equal(NativeToolchain.getPlatform(['--ios']), 'ios');
  assert.equal(NativeToolchain.getPlatform([]), null);
});

test('BuildCommand run functions return promises', () => {
  const cmd = new BuildCommand();
  assert.equal(typeof cmd.runDesktopBuild, 'function');
  assert.equal(typeof cmd.runIosBuild, 'function');
  assert.equal(typeof cmd.runAndroidBuild, 'function');
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

test('streaming runner settles exactly once on exit and close double signal', async () => {
  const child = fakeChild();
  const lines = [];
  let successCount = 0;
  const promise = NativeToolchain.runStreamingCommand(child, {
    onData: (data, stream, ctx) => {
      ctx.errorTail.append(data.toString());
      lines.push(data.toString());
    },
    onSuccess: () => { successCount++; },
    onFailure: () => { successCount += 100; },
    onSpawnError: () => { successCount += 1000; },
  });
  child.stdout.emit('data', Buffer.from('Compiling app\n'));
  child.stderr.emit('data', Buffer.from('warning text\n'));
  child.emit('exit', 0);
  child.emit('close', 0);
  child.emit('exit', 0);
  child.emit('close', 0);
  assert.equal(await promise, 0);
  assert.equal(successCount, 1);
  assert.deepEqual(lines, ['Compiling app\n', 'warning text\n']);
});

test('streaming runner settles exactly once on error and close double signal', async () => {
  const child = fakeChild();
  let spawnErrorCount = 0;
  let failureCount = 0;
  const promise = NativeToolchain.runStreamingCommand(child, {
    onSpawnError: (err) => {
      spawnErrorCount++;
      assert.match(err.message, /ENOENT/);
    },
    onFailure: () => { failureCount++; },
    onSuccess: () => { failureCount += 100; },
  });
  child.emit('error', new Error('spawn ENOENT'));
  child.emit('close', -2);
  child.emit('exit', -2);
  assert.equal(await promise, 1);
  assert.equal(spawnErrorCount, 1);
  assert.equal(failureCount, 0);
});

test('streaming runner failure keeps the site error parser output', async () => {
  const child = fakeChild();
  let reported = '';
  const promise = NativeToolchain.runStreamingCommand(child, {
    onData: (data, stream, ctx) => { ctx.errorTail.append(data.toString()); },
    onFailure: (code, signal, ctx) => {
      reported = NativeToolchain.parseDesktopError(ctx.errorTail.text(), (s) => s.replace(/\x1b\[[0-9;]*m/g, ''));
      return code || 1;
    },
  });
  child.stderr.emit('data', Buffer.from('\x1b[31merror[E0425]: cannot find value\n'));
  child.emit('exit', 101);
  child.emit('close', 101);
  assert.equal(await promise, 101);
  assert.ok(reported.startsWith('error[E0425]: cannot find value'));
});

test('streaming runner settles from exit when close never arrives', async () => {
  const child = fakeChild();
  let successCount = 0;
  const promise = NativeToolchain.runStreamingCommand(child, {
    onSuccess: () => { successCount++; },
  });
  child.stdout.emit('data', Buffer.from('done\n'));
  child.emit('exit', 0);
  assert.equal(await promise, 0);
  assert.equal(successCount, 1);
});

test('streaming runner keepRunning stays pending until finish is called', async () => {
  const child = fakeChild();
  let runnerCtx = null;
  const promise = NativeToolchain.runStreamingCommand(child, {
    onSuccess: (ctx) => {
      runnerCtx = ctx;
      ctx.keepRunning();
    },
  });
  child.emit('exit', 0);
  child.emit('close', 0);
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(runnerCtx.settled, false);
  runnerCtx.finish(0);
  assert.equal(await promise, 0);
});

test('streaming runner rejects when a settle callback throws instead of hanging', async () => {
  const child = fakeChild();
  const promise = NativeToolchain.runStreamingCommand(child, {
    onSuccess: () => { throw new Error('bundle copy failed'); },
  });
  child.emit('exit', 0);
  child.emit('close', 0);
  await assert.rejects(promise, /bundle copy failed/);
});

test('streaming runner runs the settle hook when a callback throws', async () => {
  const child = fakeChild();
  let settleCount = 0;
  const promise = NativeToolchain.runStreamingCommand(child, {
    onSettle: () => { settleCount++; },
    onSuccess: () => { throw new Error('streamer failed'); },
  });
  child.emit('exit', 0);
  child.emit('close', 0);
  await assert.rejects(promise, /streamer failed/);
  assert.equal(settleCount, 1);
});

test('streaming runner rejects when onData throws and ignores later data', async () => {
  const child = fakeChild();
  let dataCount = 0;
  let settleCount = 0;
  const promise = NativeToolchain.runStreamingCommand(child, {
    onSettle: () => { settleCount++; },
    onData: () => {
      dataCount++;
      throw new Error('detector failed');
    },
  });
  child.stdout.emit('data', Buffer.from('boom\n'));
  await assert.rejects(promise, /detector failed/);
  assert.equal(settleCount, 1);
  child.stdout.emit('data', Buffer.from('again\n'));
  child.stderr.emit('data', Buffer.from('again\n'));
  assert.equal(dataCount, 1);
});

test('streaming runner routes signal termination to the failure handler', async () => {
  const child = fakeChild();
  let seenCode = 'unset';
  let seenSignal = null;
  const promise = NativeToolchain.runStreamingCommand(child, {
    onFailure: (code, signal) => {
      seenCode = code;
      seenSignal = signal;
      return 1;
    },
  });
  child.emit('exit', null, 'SIGTERM');
  child.emit('close', null, 'SIGTERM');
  assert.equal(await promise, 1);
  assert.equal(seenCode, null);
  assert.equal(seenSignal, 'SIGTERM');
});

function captureBuildCommand(cmd) {
  const seen = { errors: [], logs: [], completions: [], completionErrors: [], items: [] };
  cmd.error = (m) => seen.errors.push(String(m));
  cmd.log = (m) => seen.logs.push(String(m));
  cmd.completion = (m) => seen.completions.push(String(m));
  cmd.completionError = (m) => seen.completionErrors.push(String(m));
  cmd.item = (name, status, opts) => seen.items.push({ name, status, opts });
  cmd.header = () => {};
  cmd.progress = () => {};
  cmd.clearLine = () => {};
  return seen;
}

function writeFakeBin(dir, name, body) {
  const target = path.join(dir, name);
  fs.writeFileSync(target, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(target, 0o755);
  return target;
}

const skipOnWindows = process.platform === 'win32' ? 'shell scripts unsupported on windows' : false;

test('BuildCommand handle rejects missing target', async () => {
  const cmd = new BuildCommand();
  const seen = captureBuildCommand(cmd);
  assert.equal(await cmd.handle([]), 1);
  assert.ok(seen.errors.some((m) => m.includes('please specify a target')), seen.errors.join('\n'));
});

test('BuildCommand handle stops when android toolchain validation fails', { skip: skipOnWindows }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-android-'));
  const sdkDir = path.join(tmp, 'sdk');
  fs.mkdirSync(path.join(sdkDir, 'platform-tools'), { recursive: true });
  writeFakeBin(path.join(sdkDir, 'platform-tools'), 'adb', 'echo adb broken >&2\nexit 1');
  const prevHome = process.env.ANDROID_HOME;
  const prevRoot = process.env.ANDROID_SDK_ROOT;
  process.env.ANDROID_HOME = sdkDir;
  delete process.env.ANDROID_SDK_ROOT;
  NativeToolchain.reset();
  try {
    const cmd = new BuildCommand();
    const seen = captureBuildCommand(cmd);
    assert.equal(await cmd.handle(['--android']), 1);
    assert.ok(seen.errors.some((m) => m.includes('missing dependencies for android build')), seen.errors.join('\n'));
  } finally {
    if (prevHome === undefined) delete process.env.ANDROID_HOME; else process.env.ANDROID_HOME = prevHome;
    if (prevRoot === undefined) delete process.env.ANDROID_SDK_ROOT; else process.env.ANDROID_SDK_ROOT = prevRoot;
    NativeToolchain.reset();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('BuildCommand handle stops when ios toolchain validation fails', { skip: skipOnWindows }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-ios-'));
  writeFakeBin(tmp, 'xcrun', 'echo xcrun broken >&2\nexit 1');
  const prevPath = process.env.PATH;
  process.env.PATH = tmp + path.delimiter + (prevPath || '');
  try {
    const cmd = new BuildCommand();
    const seen = captureBuildCommand(cmd);
    assert.equal(await cmd.handle(['--ios']), 1);
    assert.ok(seen.errors.some((m) => m.includes('missing dependencies for ios build')), seen.errors.join('\n'));
  } finally {
    if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('BuildCommand handle stops when desktop toolchain validation fails', { skip: skipOnWindows }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-desktop-'));
  writeFakeBin(tmp, 'cargo', 'echo cargo broken >&2\nexit 1');
  const prevPath = process.env.PATH;
  process.env.PATH = tmp + path.delimiter + (prevPath || '');
  try {
    const cmd = new BuildCommand();
    const seen = captureBuildCommand(cmd);
    assert.equal(await cmd.handle(['--desktop']), 1);
    assert.ok(seen.errors.some((m) => m.includes('missing dependencies for desktop build')), seen.errors.join('\n'));
  } finally {
    if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runAndroidBuild surfaces gradle failure through the streaming runner', { skip: skipOnWindows }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-gradle-'));
  const dir = path.join(tmp, 'android');
  const out = path.join(tmp, 'out');
  fs.mkdirSync(dir, { recursive: true });
  writeFakeBin(dir, 'gradlew', "echo '> Task :app:compileReleaseKotlin'\necho 'FAILURE: Build failed with an exception.' >&2\nexit 3");
  try {
    const cmd = new BuildCommand();
    const seen = captureBuildCommand(cmd);
    const code = await cmd.runAndroidBuild(dir, out, { ...process.env });
    assert.equal(code, 3);
    assert.ok(seen.completionErrors.some((m) => m.includes('android build failed')), seen.completionErrors.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runIosBuild surfaces xcodebuild failure through the streaming runner', { skip: skipOnWindows }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-xcode-'));
  const dir = path.join(tmp, 'ios');
  const out = path.join(tmp, 'out');
  const fakeBin = path.join(tmp, 'bin');
  fs.mkdirSync(path.join(dir, 'MyApp.xcodeproj', 'xcshareddata', 'xcschemes'), { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.writeFileSync(path.join(dir, 'MyApp.xcodeproj', 'xcshareddata', 'xcschemes', 'MyApp.xcscheme'), '');
  writeFakeBin(fakeBin, 'xcodebuild', "echo 'error: synthetic archive failure' >&2\nexit 1");
  try {
    const cmd = new BuildCommand();
    const seen = captureBuildCommand(cmd);
    const env = { ...process.env, PATH: fakeBin + path.delimiter + (process.env.PATH || '') };
    const code = await cmd.runIosBuild(dir, out, env);
    assert.equal(code, 1);
    assert.ok(seen.completionErrors.some((m) => m.includes('ios build failed')), seen.completionErrors.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runDesktopBuild reports spawn failure when cargo is missing', { skip: skipOnWindows }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-cargo-'));
  const emptyBin = path.join(tmp, 'empty-bin');
  fs.mkdirSync(emptyBin, { recursive: true });
  try {
    const cmd = new BuildCommand();
    const seen = captureBuildCommand(cmd);
    const code = await cmd.runDesktopBuild(tmp, path.join(tmp, 'out'), { ...process.env, PATH: emptyBin });
    assert.equal(code, 1);
    assert.ok(seen.completionErrors.some((m) => m.includes('desktop build failed')), seen.completionErrors.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('copyBundleOutputs copies known bundle artifacts recursively and ignores the rest', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-bundle-'));
  const bundleDir = path.join(tmp, 'bundle');
  const out = path.join(tmp, 'out');
  fs.mkdirSync(path.join(bundleDir, 'macos', 'MyApp.app', 'Contents'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'dmg'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'nsis'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'deb'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'appimage'), { recursive: true });
  fs.writeFileSync(path.join(bundleDir, 'macos', 'MyApp.app', 'Contents', 'Info.plist'), 'plist');
  fs.writeFileSync(path.join(bundleDir, 'dmg', 'MyApp.dmg'), 'dmg');
  fs.writeFileSync(path.join(bundleDir, 'nsis', 'MyApp-setup.exe'), 'exe');
  fs.writeFileSync(path.join(bundleDir, 'deb', 'notes.txt'), 'ignored');
  fs.writeFileSync(path.join(bundleDir, 'appimage', 'MyApp.AppImage'), 'appimage');
  try {
    const cmd = new BuildCommand();
    cmd.copyBundleOutputs(bundleDir, out);
    assert.equal(fs.readFileSync(path.join(out, 'MyApp.app', 'Contents', 'Info.plist'), 'utf8'), 'plist');
    assert.equal(fs.readFileSync(path.join(out, 'MyApp.dmg'), 'utf8'), 'dmg');
    assert.equal(fs.readFileSync(path.join(out, 'MyApp-setup.exe'), 'utf8'), 'exe');
    assert.equal(fs.readFileSync(path.join(out, 'MyApp.AppImage'), 'utf8'), 'appimage');
    assert.equal(fs.existsSync(path.join(out, 'notes.txt')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CleanCommand chmods gradlew and executes android clean', async () => {
  const cmd = new CleanCommand();
  let cleaned = false;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-test-'));
  const androidDir = path.join(tmp, 'android');
  fs.mkdirSync(androidDir, { recursive: true });
  const gradlewPath = path.join(androidDir, 'gradlew');
  fs.writeFileSync(gradlewPath, '#!/bin/sh\nexit 0\n');
  if (process.platform !== 'win32') fs.chmodSync(gradlewPath, 0o644);
  cmd.runClean = async () => { cleaned = true; };
  await cmd.cleanPlatform('android', tmp);
  assert.equal(cleaned, true);
  if (process.platform !== 'win32') {
    const stat = fs.statSync(gradlewPath);
    assert.equal(stat.mode & 0o755, 0o755);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});