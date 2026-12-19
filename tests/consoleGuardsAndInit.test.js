/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import Config from '../core/support/Config.js';
import * as frameworkExports from '../core/Exports.js';
import KeyGenerateCommand from '../console/commands/KeyGenerateCommand.js';
import CertCommand, { SYM_CERT_ENSURE_LEGO } from '../console/commands/System/CertCommand.js';
import InitCommand from '../console/commands/InitCommand.js';
import NativeConfig from '../console/commands/Native/NativeConfig.js';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function silence(cmd) {
  cmd.completion = () => {};
  cmd.completionError = () => {};
  cmd.error = () => {};
  cmd.warn = () => {};
  cmd.info = () => {};
  cmd.log = () => {};
  cmd.header = () => {};
  cmd.item = () => {};
  return cmd;
}

describe('key generate guard, cert download bounds, and init runtime rename', () => {
  it('key:generate guards production like migrate', async () => {
    assert.ok(new KeyGenerateCommand().signature.includes('--force'));
    const tmp = makeTmp('dfw-keygen-');
    const origApp = Config.get('app');
    const base = origApp && typeof origApp === 'object' ? origApp : {};
    const origOutTty = process.stdout.isTTY;
    const envPath = path.join(tmp, '.env');
    fs.writeFileSync(envPath, 'APP_KEY=oldkeyoldkey\n');
    try {
      Config.register('app', { ...base, env: 'production', basePath: tmp });
      process.stdout.isTTY = false;

      const blocked = silence(new KeyGenerateCommand());
      assert.equal(await blocked.handle([]), 1);
      assert.match(fs.readFileSync(envPath, 'utf8'), /^APP_KEY=oldkeyoldkey$/m);

      const forced = silence(new KeyGenerateCommand());
      assert.equal(await forced.handle(['--force']), 0);
      const forcedContent = fs.readFileSync(envPath, 'utf8');
      assert.doesNotMatch(forcedContent, /oldkeyoldkey/);
      assert.match(forcedContent, /^APP_KEY=[0-9a-f]{64}$/m);

      Config.register('app', { ...base, env: 'local', basePath: tmp });
      const local = silence(new KeyGenerateCommand());
      assert.equal(await local.handle([]), 0);
    } finally {
      process.stdout.isTTY = origOutTty;
      Config.register('app', base);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('cert lego download rejects oversize declared length and streams past the cap', async (t) => {
    let legoPresent = true;
    try {
      execFileSync(process.platform === 'win32' ? 'where' : 'which', ['lego'], { stdio: 'ignore' });
    } catch {
      legoPresent = false;
    }
    if (legoPresent) {
      t.skip('lego already installed on this host');
      return;
    }

    const tmp = makeTmp('dfw-lego-');
    const origFetch = globalThis.fetch;
    let seenSignal = null;
    try {
      globalThis.fetch = async (url, init) => {
        seenSignal = init && init.signal;
        return {
          ok: true,
          status: 200,
          headers: { get: (name) => (name === 'content-length' ? String(101 * 1024 * 1024) : null) },
          body: null,
          arrayBuffer: async () => new ArrayBuffer(0)
        };
      };
      const declared = silence(new CertCommand());
      await assert.rejects(() => declared[SYM_CERT_ENSURE_LEGO](tmp), /failed to download: lego download exceeds maximum size/);
      assert.ok(seenSignal instanceof AbortSignal, 'fetch must carry an abort timeout signal');
      assert.equal(fs.existsSync(path.join(tmp, 'storage', '.bin', 'lego')), false);

      const chunk = new Uint8Array(60 * 1024 * 1024);
      let reads = 0;
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: {
          getReader: () => ({
            read: async () => {
              reads++;
              if (reads <= 2) return { done: false, value: chunk };
              return { done: true, value: undefined };
            },
            cancel: async () => {}
          })
        },
        arrayBuffer: async () => new ArrayBuffer(0)
      });
      const streamed = silence(new CertCommand());
      await assert.rejects(() => streamed[SYM_CERT_ENSURE_LEGO](tmp), /failed to download: lego download exceeds maximum size/);
      assert.equal(fs.existsSync(path.join(tmp, 'storage', '.bin', 'lego')), false);

      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => (name === 'content-length' ? '10' : null) },
        body: null,
        arrayBuffer: async () => new ArrayBuffer(0)
      });
      const bodiless = silence(new CertCommand());
      await assert.rejects(() => bodiless[SYM_CERT_ENSURE_LEGO](tmp), /failed to download: lego download response has no readable body/);
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('init renames copied runtimes from the resolved name and stays idempotent', async () => {
    const tmp = makeTmp('dfw-initname-');
    const projectDir = path.join(tmp, 'coolproj');
    fs.mkdirSync(path.join(projectDir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, 'config', 'native.js'),
      "export default { name: 'Cool App', android: { applicationId: 'com.example.coolapp', namespace: 'com.example.cool' } };\n"
    );
    try {
      const cmd = silence(new InitCommand());
      await cmd.copyNativeRuntimes(projectDir);
      const runtimes = path.join(projectDir, 'native', 'runtimes');

      const pbxproj = fs.readFileSync(path.join(runtimes, 'ios', 'coolapp.xcodeproj', 'project.pbxproj'), 'utf8');
      assert.equal(fs.existsSync(path.join(runtimes, 'ios', 'dframework.xcodeproj')), false);
      assert.match(pbxproj, /productName = coolapp;/);
      assert.match(pbxproj, /PBXNativeTarget "coolapp"/);
      assert.match(pbxproj, /PBXProject "coolapp"/);
      assert.match(pbxproj, /path = coolapp\.app;/);
      assert.match(pbxproj, /coolapp\.entitlements/);
      assert.match(pbxproj, /PRODUCT_BUNDLE_IDENTIFIER = com\.dframework\.app;/);
      assert.equal(fs.existsSync(path.join(runtimes, 'ios', 'coolapp', 'AppDelegate.swift')), true);
      assert.equal(fs.existsSync(path.join(runtimes, 'ios', 'dframework')), false);
      assert.equal(fs.existsSync(path.join(runtimes, 'ios', 'coolapp.entitlements')), true);

      const scheme = fs.readFileSync(path.join(runtimes, 'ios', 'coolapp.xcodeproj', 'xcshareddata', 'xcschemes', 'coolapp.xcscheme'), 'utf8');
      assert.match(scheme, /BuildableName = "coolapp\.app"/);
      assert.match(scheme, /BlueprintName = "coolapp"/);
      assert.match(scheme, /container:coolapp\.xcodeproj/);

      assert.match(fs.readFileSync(path.join(runtimes, 'android', 'settings.gradle'), 'utf8'), /rootProject\.name = "coolapp"/);
      const buildGradle = fs.readFileSync(path.join(runtimes, 'android', 'app', 'build.gradle'), 'utf8');
      assert.match(buildGradle, /namespace 'com\.example\.cool'/);
      assert.match(buildGradle, /applicationId "com\.example\.coolapp"/);

      const tauri = JSON.parse(fs.readFileSync(path.join(runtimes, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
      assert.equal(tauri.productName, 'Cool App');
      assert.equal(tauri.app.windows[0].title, 'Cool App');

      await cmd.copyNativeRuntimes(projectDir);
      assert.equal(fs.existsSync(path.join(runtimes, 'ios', 'coolapp.xcodeproj', 'project.pbxproj')), true);
      assert.equal(fs.existsSync(path.join(runtimes, 'ios', 'dframework.xcodeproj')), false);
      assert.match(fs.readFileSync(path.join(runtimes, 'ios', 'coolapp.xcodeproj', 'project.pbxproj'), 'utf8'), /productName = coolapp;/);
    } finally {
      NativeConfig.reset();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('init rename leaves android identity untouched without explicit config', async () => {
    const tmp = makeTmp('dfw-initplain-');
    const origApp = Config.get('app');
    const base = origApp && typeof origApp === 'object' ? origApp : {};
    const projectDir = path.join(tmp, 'plainproj');
    fs.mkdirSync(projectDir, { recursive: true });
    try {
      Config.register('app', { env: 'local' });
      const cmd = silence(new InitCommand());
      await cmd.copyNativeRuntimes(projectDir);
      const runtimes = path.join(projectDir, 'native', 'runtimes');
      assert.match(fs.readFileSync(path.join(runtimes, 'android', 'settings.gradle'), 'utf8'), /rootProject\.name = "plainproj"/);
      const buildGradle = fs.readFileSync(path.join(runtimes, 'android', 'app', 'build.gradle'), 'utf8');
      assert.match(buildGradle, /namespace 'com\.dframework'/);
      assert.match(buildGradle, /applicationId "com\.dframework\.app"/);
      const tauri = JSON.parse(fs.readFileSync(path.join(runtimes, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
      assert.equal(tauri.productName, 'plainproj');
      assert.equal(tauri.app.windows[0].title, 'plainproj');
      assert.equal(tauri.identifier, 'com.dframework.app');
    } finally {
      Config.register('app', base);
      NativeConfig.reset();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('init rename falls back to the identifier for punctuation only names', async () => {
    const tmp = makeTmp('dfw-initpunct-');
    const projectDir = path.join(tmp, 'punctproj');
    fs.mkdirSync(path.join(projectDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'config', 'native.js'), "export default { name: '!!!' };\n");
    try {
      const cmd = silence(new InitCommand());
      await cmd.copyNativeRuntimes(projectDir);
      const runtimes = path.join(projectDir, 'native', 'runtimes');
      assert.equal(fs.existsSync(path.join(runtimes, 'ios', 'app.xcodeproj', 'project.pbxproj')), true);
      const tauri = JSON.parse(fs.readFileSync(path.join(runtimes, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
      assert.equal(tauri.productName, 'app');
      assert.equal(tauri.app.windows[0].title, 'app');
      assert.equal(NativeConfig.get('name'), null);
    } finally {
      NativeConfig.reset();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('native config load returns the requested root config across roots', async () => {
    const rootA = makeTmp('dfw-native-a-');
    const rootB = makeTmp('dfw-native-b-');
    fs.mkdirSync(path.join(rootA, 'config'), { recursive: true });
    fs.mkdirSync(path.join(rootB, 'config'), { recursive: true });
    fs.writeFileSync(path.join(rootA, 'config', 'native.js'), "export default { name: 'Alpha', version: '1.1.1' };\n");
    fs.writeFileSync(path.join(rootB, 'config', 'native.js'), "export default { name: 'Beta', version: '2.2.2' };\n");
    try {
      NativeConfig.reset();
      const a = await NativeConfig.load(rootA);
      assert.equal(a.name, 'Alpha');
      assert.equal(a.version, '1.1.1');
      assert.equal(a.icon.source, path.join(fs.realpathSync(rootA), 'native/assets/icon.png'));
      a.theme.primary = '#000000';

      const b = await NativeConfig.load(rootB);
      assert.equal(b.name, 'Beta');
      assert.equal(b.version, '2.2.2');
      assert.equal(b.theme.primary, '#d3ac5f');
      assert.equal(b.icon.source, path.join(fs.realpathSync(rootB), 'native/assets/icon.png'));
      assert.equal(NativeConfig.get('name'), 'Beta');

      const aAgain = await NativeConfig.load(rootA);
      assert.equal(aAgain.name, 'Alpha');
      assert.equal(NativeConfig.get('name'), 'Alpha');
      assert.equal(NativeConfig.get('version'), '1.1.1');

      NativeConfig.reset(rootB);
      assert.equal(NativeConfig.get('name'), 'Alpha');
      NativeConfig.reset(rootA);
      assert.equal(NativeConfig.get('name'), null);
      const bAgain = await NativeConfig.load(rootB);
      assert.equal(bAgain.name, 'Beta');
    } finally {
      NativeConfig.reset();
      fs.rmSync(rootA, { recursive: true, force: true });
      fs.rmSync(rootB, { recursive: true, force: true });
    }
  });

  it('package entry documents named-only imports and trademark cites the license url', () => {
    assert.equal('default' in frameworkExports, false);
    assert.equal(frameworkExports.QueryBuilder, undefined);
    assert.equal(frameworkExports.makeQueryBuilder, undefined);
    const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    assert.match(readme, /has no default export/);
    assert.match(readme, /import \{ Model \}/);
    const trademark = fs.readFileSync(new URL('../TRADEMARK.md', import.meta.url), 'utf8');
    assert.match(trademark, /section 6 of the license at https:\/\/www\.apache\.org\/licenses\/LICENSE-2\.0/);
    const license = fs.readFileSync(new URL('../LICENSE', import.meta.url), 'utf8');
    assert.match(license, /http:\/\/www\.apache\.org\/licenses\/LICENSE-2\.0/);
    assert.doesNotMatch(license, /TERMS AND CONDITIONS FOR USE/);
  });
});
