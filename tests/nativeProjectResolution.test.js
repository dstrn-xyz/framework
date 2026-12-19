/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import NativeToolchain from '../console/commands/Native/NativeToolchain.js';
import NativeConfig from '../console/commands/Native/NativeConfig.js';
import AssetInjector from '../console/commands/Native/AssetInjector.js';

const tmpDirs = [];

function makeTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  NativeConfig.reset();
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ios project resolution', () => {
  it('resolves a renamed xcode project and scheme', () => {
    const dir = makeTmp('dfw-iosproj-');
    const projDir = path.join(dir, 'MyApp.xcodeproj', 'xcshareddata', 'xcschemes');
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'MyApp.xcscheme'), '<Scheme></Scheme>');
    const resolved = NativeToolchain.resolveIosProject(dir);
    assert.equal(resolved.projectName, 'MyApp');
    assert.equal(resolved.scheme, 'MyApp');
    assert.equal(resolved.projectPath, path.join(dir, 'MyApp.xcodeproj'));
  });

  it('falls back to dframework when no xcode project exists', () => {
    const dir = makeTmp('dfw-iosproj-empty-');
    const resolved = NativeToolchain.resolveIosProject(dir);
    assert.equal(resolved.projectName, 'dframework');
    assert.equal(resolved.scheme, 'dframework');
  });

  it('prefers the project named entitlements file', () => {
    const dir = makeTmp('dfw-iosent-');
    fs.mkdirSync(path.join(dir, 'MyApp.xcodeproj'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Other.entitlements'), '<plist></plist>');
    fs.writeFileSync(path.join(dir, 'MyApp.entitlements'), '<plist></plist>');
    assert.equal(NativeToolchain.resolveIosEntitlements(dir), path.join(dir, 'MyApp.entitlements'));
  });

  it('finds the source folder that holds ViewController.swift', () => {
    const dir = makeTmp('dfw-iossrc-');
    fs.mkdirSync(path.join(dir, 'MyApp'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'MyApp', 'ViewController.swift'), '// vc');
    assert.equal(NativeToolchain.resolveIosSourceDir(dir), path.join(dir, 'MyApp'));
  });
});

describe('android identity injection', () => {
  it('coerces a float build number to an integer versionCode and heals corrupted values', async () => {
    const projectRoot = makeTmp('dfw-androidproj-');
    fs.mkdirSync(path.join(projectRoot, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(projectRoot, 'config', 'native.js'),
      `export default { name: 'MyApp', identifier: 'com.example.myapp', build: 1.1, android: { minSdk: 24, targetSdk: 34, permissions: ['INTERNET'] } };\n`
    );

    const runtimesDir = makeTmp('dfw-androidrt-');
    fs.mkdirSync(path.join(runtimesDir, 'app', 'src', 'main', 'res', 'values'), { recursive: true });
    fs.writeFileSync(path.join(runtimesDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml'), '<resources></resources>');
    fs.writeFileSync(
      path.join(runtimesDir, 'app', 'src', 'main', 'AndroidManifest.xml'),
      '<manifest><application android:label="x" android:exported="true"></application></manifest>'
    );
    const gradlePath = path.join(runtimesDir, 'app', 'build.gradle');
    fs.writeFileSync(gradlePath, 'android {\n    defaultConfig {\n        applicationId "com.old.app"\n        versionCode 1.1.1\n        versionName "1.0.0"\n        minSdk 24\n        targetSdk 34\n    }\n}\n');

    NativeConfig.reset();
    const injector = new AssetInjector(projectRoot, runtimesDir);
    await injector.init();
    injector.injectAndroidIdentity();

    const gradle = fs.readFileSync(gradlePath, 'utf8');
    assert.match(gradle, /versionCode 1\n/);
    assert.doesNotMatch(gradle, /versionCode 1\.1/);
    assert.match(gradle, /applicationId "com\.example\.myapp"/);
  });
});
