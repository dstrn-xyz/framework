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
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import RuntimeSync from '../console/commands/Native/RuntimeSync.js';
import NativeToolchain from '../console/commands/Native/NativeToolchain.js';
import UpdateCommand from '../console/commands/Native/UpdateCommand.js';
import AssetInjector from '../console/commands/Native/AssetInjector.js';
import NativeConfig from '../console/commands/Native/NativeConfig.js';
import Config from '../core/support/Config.js';

const FRAMEWORK_RUNTIMES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'runtimes');

function sha(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function makeWorkspace(platform = 'ios') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-runtime-'));
  const runtimeDir = path.join(root, 'native', 'runtimes', platform);
  const templateDir = path.join(root, 'framework-runtimes', platform);
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(templateDir, { recursive: true });
  if (platform === 'ios') {
    // anchors the ios source dir so exempt paths resolve to dframework
    writeFile(templateDir, 'dframework/ViewController.swift', 'shell');
  }
  return { root, runtimeDir, templateDir };
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function readFile(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function makeSync(work, warnings = [], platform = 'ios') {
  return new RuntimeSync(work.root, platform, {
    runtimeDir: work.runtimeDir,
    templateDir: work.templateDir,
    frameworkVersion: '9.9.9',
    warn: (msg) => warnings.push(String(msg)),
  });
}

function readManifest(work) {
  return JSON.parse(fs.readFileSync(path.join(work.runtimeDir, '.dframework-runtime.json'), 'utf8'));
}

function freshCopy(work) {
  fs.cpSync(work.templateDir, work.runtimeDir, { recursive: true });
}

async function injectThenUpdate(platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dstrn-runtime-inject-${platform}-`));
  try {
    const templateDir = path.join(FRAMEWORK_RUNTIMES, platform);
    const runtimeDir = path.join(root, 'native', 'runtimes', platform);
    fs.cpSync(templateDir, runtimeDir, { recursive: true });
    writeFile(root, 'native/static/index.html', '<!doctype html><html><body>offline</body></html>');

    const sync = new RuntimeSync(root, platform, { runtimeDir, templateDir, frameworkVersion: '9.9.9' });
    sync.ensureBaseline();

    NativeConfig.reset();
    const injector = new AssetInjector(root, runtimeDir, { macosImageToolsAvailable: false });
    if (platform === 'desktop') await injector.injectDesktop();
    else await injector.injectAndroid();
    NativeConfig.reset();

    const result = sync.update();
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.updated, []);
    assert.deepEqual(result.added, []);
    assert.deepEqual(result.removed, []);

    return JSON.parse(fs.readFileSync(path.join(runtimeDir, '.dframework-runtime.json'), 'utf8'));
  } finally {
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('baseline on a fresh copy records template hashes for non exempt files only', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.templateDir, 'nested/b.txt', 'b v1');
    writeFile(work.templateDir, 'Info.plist', 'shell plist');
    freshCopy(work);

    const sync = makeSync(work);
    assert.equal(sync.ensureBaseline(), true);

    const manifest = readManifest(work);
    assert.equal(manifest.frameworkVersion, '9.9.9');
    assert.deepEqual(Object.keys(manifest.files).sort(), ['a.txt', 'nested/b.txt']);
    assert.equal(manifest.files['a.txt'], sha('a v1'));
    assert.equal(manifest.files['nested/b.txt'], sha('b v1'));
    assert.equal(sync.ensureBaseline(), false, 'an existing manifest is never rewritten');
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('android mipmap bucket names are exempt by name prefix', () => {
  const exempt = RuntimeSync.exemptPaths('android');
  assert.ok(RuntimeSync.isExempt('app/src/main/res/mipmap-mdpi/ic_launcher.png', exempt));
  assert.ok(RuntimeSync.isExempt('app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png', exempt));
  assert.ok(!RuntimeSync.isExempt('app/src/main/res/values/strings.xml.bak', exempt));
});

test('an untouched file is updated when upstream changes', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'a.txt', 'a v1');
    makeSync(work).ensureBaseline();

    writeFile(work.templateDir, 'a.txt', 'a v2');
    const result = makeSync(work).update();

    assert.deepEqual(result.updated, ['a.txt']);
    assert.equal(readFile(work.runtimeDir, 'a.txt'), 'a v2');
    assert.equal(readManifest(work).files['a.txt'], sha('a v2'));
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a user modified file with an upstream change is a preserved conflict', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'a.txt', 'a v1');
    makeSync(work).ensureBaseline();

    writeFile(work.runtimeDir, 'a.txt', 'user edit');
    writeFile(work.templateDir, 'a.txt', 'a v2');
    const result = makeSync(work).update();

    assert.deepEqual(result.conflicts, ['a.txt']);
    assert.deepEqual(result.updated, []);
    assert.equal(readFile(work.runtimeDir, 'a.txt'), 'user edit');
    assert.equal(readManifest(work).files['a.txt'], sha('a v1'), 'the baseline is not advanced past a conflict');
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a user modified file with unchanged upstream is left alone silently', () => {
  const work = makeWorkspace();
  const warnings = [];
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'a.txt', 'a v1');
    makeSync(work).ensureBaseline();

    writeFile(work.runtimeDir, 'a.txt', 'user edit');
    const result = makeSync(work, warnings).update();

    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.updated, []);
    assert.ok(result.unchanged.includes('a.txt'));
    assert.equal(readFile(work.runtimeDir, 'a.txt'), 'user edit');
    assert.deepEqual(warnings, []);
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a file already converged on upstream is recorded without a conflict', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'a.txt', 'a v1');
    makeSync(work).ensureBaseline();

    writeFile(work.runtimeDir, 'a.txt', 'a v2');
    writeFile(work.templateDir, 'a.txt', 'a v2');
    const first = makeSync(work).update();

    assert.deepEqual(first.conflicts, []);
    assert.ok(first.unchanged.includes('a.txt'));
    assert.equal(readManifest(work).files['a.txt'], sha('a v2'));

    writeFile(work.templateDir, 'a.txt', 'a v3');
    const second = makeSync(work).update();
    assert.deepEqual(second.updated, ['a.txt']);
    assert.equal(readFile(work.runtimeDir, 'a.txt'), 'a v3');
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a new upstream file is copied in and recorded', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'a.txt', 'a v1');
    makeSync(work).ensureBaseline();

    writeFile(work.templateDir, 'b.txt', 'b new');
    const result = makeSync(work).update();

    assert.deepEqual(result.added, ['b.txt']);
    assert.equal(readFile(work.runtimeDir, 'b.txt'), 'b new');
    assert.equal(readManifest(work).files['b.txt'], sha('b new'));
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a new upstream file never overwrites an existing different user file', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'a.txt', 'a v1');
    makeSync(work).ensureBaseline();

    writeFile(work.runtimeDir, 'b.txt', 'user file');
    writeFile(work.templateDir, 'b.txt', 'b upstream');
    const result = makeSync(work).update();

    assert.deepEqual(result.conflicts, ['b.txt']);
    assert.equal(readFile(work.runtimeDir, 'b.txt'), 'user file');
    assert.equal(readManifest(work).files['b.txt'], undefined);
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a removed upstream file is deleted when untouched and kept as a conflict when modified', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.templateDir, 'b.txt', 'b v1');
    writeFile(work.runtimeDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'b.txt', 'b v1');
    makeSync(work).ensureBaseline();

    fs.rmSync(path.join(work.templateDir, 'a.txt'));
    const result = makeSync(work).update();

    assert.deepEqual(result.removed, ['a.txt']);
    assert.ok(!fs.existsSync(path.join(work.runtimeDir, 'a.txt')));
    assert.equal(readManifest(work).files['a.txt'], undefined);

    writeFile(work.runtimeDir, 'b.txt', 'user edit');
    fs.rmSync(path.join(work.templateDir, 'b.txt'));
    const second = makeSync(work).update();

    assert.deepEqual(second.conflicts, ['b.txt']);
    assert.equal(readFile(work.runtimeDir, 'b.txt'), 'user edit');
    assert.equal(readManifest(work).files['b.txt'], sha('b v1'));
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a missing user file is reported and never restored', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'a.txt', 'a v1');
    makeSync(work).ensureBaseline();

    fs.rmSync(path.join(work.runtimeDir, 'a.txt'));
    const result = makeSync(work).update();

    assert.deepEqual(result.missing, ['a.txt']);
    assert.deepEqual(result.updated, []);
    assert.ok(!fs.existsSync(path.join(work.runtimeDir, 'a.txt')));
    assert.equal(readManifest(work).files['a.txt'], sha('a v1'), 'the record is kept');
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('exempt generated files are never tracked or overwritten by update', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'Info.plist', 'template plist');
    writeFile(work.templateDir, 'dframework/static/index.html', 'template static');
    writeFile(work.runtimeDir, 'Info.plist', 'injected plist');
    writeFile(work.runtimeDir, 'dframework/static/index.html', 'injected static');
    makeSync(work).ensureBaseline();

    assert.deepEqual(Object.keys(readManifest(work).files), []);

    writeFile(work.templateDir, 'Info.plist', 'template plist v2');
    writeFile(work.templateDir, 'dframework/static/index.html', 'template static v2');
    const result = makeSync(work).update();

    assert.deepEqual(result.updated, []);
    assert.deepEqual(result.conflicts, []);
    assert.equal(readFile(work.runtimeDir, 'Info.plist'), 'injected plist');
    assert.equal(readFile(work.runtimeDir, 'dframework/static/index.html'), 'injected static');
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a legacy copy without a manifest gets a conservative template baseline', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'a.txt', 'a v1');
    writeFile(work.runtimeDir, 'a.txt', 'user version');

    assert.equal(makeSync(work).ensureBaseline(), true);
    assert.equal(readManifest(work).files['a.txt'], sha('a v1'));

    const result = makeSync(work).update();
    assert.deepEqual(result.conflicts, []);
    assert.ok(result.unchanged.includes('a.txt'));
    assert.equal(readFile(work.runtimeDir, 'a.txt'), 'user version');

    writeFile(work.templateDir, 'a.txt', 'a v2');
    const second = makeSync(work).update();
    assert.deepEqual(second.conflicts, ['a.txt'], 'a conservative baseline can report a false conflict');
    assert.equal(readFile(work.runtimeDir, 'a.txt'), 'user version');
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('a legacy baseline records upgraded android copy hashes only when asked', () => {
  const work = makeWorkspace('android');
  try {
    writeFile(work.templateDir, 'build.gradle', 'classpath "8.2.0"');
    writeFile(work.templateDir, 'gradle/wrapper/gradle-wrapper.properties', 'gradle-8.2-all.zip');
    writeFile(work.templateDir, 'settings.gradle', 'settings');
    writeFile(work.runtimeDir, 'build.gradle', 'classpath "8.3.2"');
    writeFile(work.runtimeDir, 'gradle/wrapper/gradle-wrapper.properties', 'gradle-8.5-all.zip');
    writeFile(work.runtimeDir, 'settings.gradle', 'settings');

    const upgraded = ['build.gradle', 'gradle/wrapper/gradle-wrapper.properties'];
    makeSync(work, [], 'android').ensureBaseline({ copyHashes: upgraded });
    let manifest = readManifest(work);
    assert.equal(manifest.files['build.gradle'], sha('classpath "8.3.2"'));
    assert.equal(manifest.files['gradle/wrapper/gradle-wrapper.properties'], sha('gradle-8.5-all.zip'));
    assert.equal(manifest.files['settings.gradle'], sha('settings'));

    fs.rmSync(path.join(work.runtimeDir, '.dframework-runtime.json'));
    makeSync(work, [], 'android').ensureBaseline();
    manifest = readManifest(work);
    assert.equal(manifest.files['build.gradle'], sha('classpath "8.2.0"'), 'without the override the template hash is recorded');
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('update refuses to write through a symlink that escapes the runtime', () => {
  const work = makeWorkspace();
  const warnings = [];
  try {
    const outside = path.join(work.root, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, path.join(work.runtimeDir, 'linked'), 'dir');
    writeFile(work.templateDir, 'linked/file.txt', 'upstream');

    const result = makeSync(work, warnings).update();

    assert.deepEqual(result.conflicts, ['linked/file.txt']);
    assert.ok(warnings.some((w) => w.includes('not a safe regular file')));
    assert.ok(!fs.existsSync(path.join(outside, 'file.txt')));
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('update refuses to write through a final file symlink', () => {
  const work = makeWorkspace();
  try {
    const outside = path.join(work.root, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(path.join(outside, 'victim.txt'), path.join(work.runtimeDir, 'evil.txt'));
    writeFile(work.templateDir, 'evil.txt', 'upstream');

    const result = makeSync(work).update();

    assert.deepEqual(result.conflicts, ['evil.txt']);
    assert.ok(!fs.existsSync(path.join(outside, 'victim.txt')));
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('ensureProjectRuntime writes a baseline that excludes real injected files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-runtime-ensure-'));
  try {
    const runtimeDir = NativeToolchain.ensureProjectRuntime(root, 'ios');
    const manifest = JSON.parse(fs.readFileSync(path.join(runtimeDir, '.dframework-runtime.json'), 'utf8'));

    assert.equal(manifest.files['Info.plist'], undefined);
    assert.equal(manifest.files['dframework/ViewController.swift'], undefined);
    assert.equal(manifest.files['dframework.xcodeproj/project.pbxproj'], undefined);
    assert.ok(!Object.keys(manifest.files).some((rel) => rel.startsWith('dframework/static/')));
    assert.ok(manifest.files['dframework/AppDelegate.swift'], 'plain template files stay tracked');

    const before = fs.readFileSync(path.join(runtimeDir, '.dframework-runtime.json'), 'utf8');
    NativeToolchain.ensureProjectRuntime(root, 'ios');
    assert.equal(fs.readFileSync(path.join(runtimeDir, '.dframework-runtime.json'), 'utf8'), before, 'an existing manifest is kept');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('injection then update is clean for the desktop runtime', async () => {
  const manifest = await injectThenUpdate('desktop');
  assert.equal(manifest.files['src-tauri/src/main.rs'], undefined);
  assert.equal(manifest.files['src-tauri/tauri.conf.json'], undefined);
  assert.ok(manifest.files['src-tauri/Cargo.lock'], 'plain template files stay tracked');
});

test('injection then update is clean for the android runtime', async () => {
  const manifest = await injectThenUpdate('android');
  assert.equal(manifest.files['app/build.gradle'], undefined);
  assert.equal(manifest.files['app/src/main/AndroidManifest.xml'], undefined);
  assert.ok(manifest.files['app/src/main/java/com/dframework/native/Bridge.kt'], 'plain template files stay tracked');
});

test('native:update exits 1 when a platform update throws', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-runtime-update-'));
  const origApp = Config.get('app');
  const base = origApp && typeof origApp === 'object' ? origApp : {};
  const origUpdate = RuntimeSync.prototype.update;
  try {
    fs.mkdirSync(path.join(root, 'native', 'runtimes', 'ios'), { recursive: true });
    Config.register('app', { ...base, basePath: root });
    RuntimeSync.prototype.update = () => { throw new Error('boom'); };

    const cmd = new UpdateCommand();
    cmd.header = () => {};
    cmd.item = () => {};
    cmd.log = () => {};
    cmd.completion = () => {};
    let errorSummary = null;
    cmd.completionError = (summary) => { errorSummary = summary; };

    assert.equal(await cmd.handle(['--ios']), 1);
    assert.match(errorSummary, /platform failure/);
  } finally {
    RuntimeSync.prototype.update = origUpdate;
    Config.register('app', base);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('update follows the init-renamed ios source dir and xcodeproj', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'dframework/AppDelegate.swift', 'delegate v1');
    writeFile(work.templateDir, 'dframework.xcodeproj/xcshareddata/xcschemes/dframework.xcscheme', 'scheme v1');
    writeFile(work.runtimeDir, 'myapp/ViewController.swift', 'shell');
    writeFile(work.runtimeDir, 'myapp/AppDelegate.swift', 'delegate v1');
    writeFile(work.runtimeDir, 'myapp.xcodeproj/xcshareddata/xcschemes/myapp.xcscheme', 'scheme v1');

    makeSync(work).ensureBaseline();

    writeFile(work.templateDir, 'dframework/AppDelegate.swift', 'delegate v2');
    writeFile(work.templateDir, 'dframework.xcodeproj/xcshareddata/xcschemes/dframework.xcscheme', 'scheme v2');

    const result = makeSync(work).update();
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.missing, []);
    assert.equal(readFile(work.runtimeDir, 'myapp/AppDelegate.swift'), 'delegate v2');
    assert.equal(readFile(work.runtimeDir, 'myapp.xcodeproj/xcshareddata/xcschemes/myapp.xcscheme'), 'scheme v2');
    assert.equal(fs.existsSync(path.join(work.runtimeDir, 'dframework')), false);
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('update refuses to guess the ios source dir when the copy has no anchor', () => {
  const work = makeWorkspace();
  try {
    writeFile(work.templateDir, 'dframework/AppDelegate.swift', 'delegate v1');
    writeFile(work.runtimeDir, 'aaa/keep.txt', 'keep');
    makeSync(work).ensureBaseline();

    writeFile(work.templateDir, 'dframework/AppDelegate.swift', 'delegate v2');
    writeFile(work.templateDir, 'dframework/NewFile.swift', 'new file');

    const result = makeSync(work).update();
    assert.ok(result.conflicts.includes('dframework/AppDelegate.swift'));
    assert.ok(result.conflicts.includes('dframework/NewFile.swift'));
    assert.equal(fs.existsSync(path.join(work.runtimeDir, 'aaa', 'NewFile.swift')), false);
    assert.equal(fs.existsSync(path.join(work.runtimeDir, 'dframework')), false);
    assert.equal(readFile(work.runtimeDir, 'aaa/keep.txt'), 'keep');
  } finally {
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});

test('renameIosCopyIfNeeded renames a template-named copy to the app identifier', async () => {
  const work = makeWorkspace();
  try {
    writeFile(work.root, 'config/native.js', "export default { name: 'myapp' };\n");
    writeFile(work.runtimeDir, 'dframework/ViewController.swift', 'shell');
    writeFile(work.runtimeDir, 'dframework/AppDelegate.swift', 'delegate');
    writeFile(work.runtimeDir, 'dframework.entitlements', 'entitlements');
    writeFile(work.runtimeDir, 'dframework.xcodeproj/project.pbxproj', 'path = dframework;\nproductName = dframework;\n/* dframework.app */\n');
    writeFile(work.runtimeDir, 'dframework.xcodeproj/xcshareddata/xcschemes/dframework.xcscheme', 'container:dframework.xcodeproj dframework.app BlueprintName = "dframework"');

    await NativeConfig.load(work.root);
    NativeToolchain.renameIosCopyIfNeeded(work.root, work.runtimeDir);

    assert.equal(readFile(work.runtimeDir, 'myapp/AppDelegate.swift'), 'delegate');
    assert.equal(fs.existsSync(path.join(work.runtimeDir, 'myapp/ViewController.swift')), true);
    assert.equal(fs.existsSync(path.join(work.runtimeDir, 'myapp.entitlements')), true);
    assert.match(readFile(work.runtimeDir, 'myapp.xcodeproj/project.pbxproj'), /path = myapp;/);
    assert.match(readFile(work.runtimeDir, 'myapp.xcodeproj/project.pbxproj'), /productName = myapp;/);
    assert.doesNotMatch(readFile(work.runtimeDir, 'myapp.xcodeproj/project.pbxproj'), /dframework/);
    assert.match(readFile(work.runtimeDir, 'myapp.xcodeproj/xcshareddata/xcschemes/myapp.xcscheme'), /container:myapp\.xcodeproj/);
    assert.equal(fs.existsSync(path.join(work.runtimeDir, 'dframework')), false);
    assert.equal(fs.existsSync(path.join(work.runtimeDir, 'dframework.xcodeproj')), false);

    NativeToolchain.renameIosCopyIfNeeded(work.root, work.runtimeDir);
    assert.equal(readFile(work.runtimeDir, 'myapp/AppDelegate.swift'), 'delegate');
  } finally {
    NativeConfig.reset(work.root);
    fs.rmSync(work.root, { recursive: true, force: true });
  }
});
