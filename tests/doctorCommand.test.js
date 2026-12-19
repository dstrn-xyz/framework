/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Config from '../core/support/Config.js';
import Kernel from '../console/Kernel.js';
import TemplateManager from '../console/TemplateManager.js';
import DoctorCommand from '../console/commands/System/DoctorCommand.js';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFramework(tmpRoot, { version: pkgVersion = '0.21.0', enginesNode = '>=22.0.0', addonSize = 0 } = {}) {
  const root = path.join(tmpRoot, `framework-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(path.join(root, 'dfws'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: '@dstrn/framework', version: pkgVersion, engines: { node: enginesNode } }));
  if (addonSize > 0) {
    const addonName = `dfws_${process.platform}_${process.arch}_${process.versions.modules}.node`;
    fs.writeFileSync(path.join(root, 'dfws', addonName), Buffer.alloc(addonSize, 1));
  }
  return root;
}

function captureAll() {
  const lines = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...a) => lines.push(a.join(' '));
  console.error = (...a) => lines.push(a.join(' '));
  return {
    lines,
    restore() {
      console.log = origLog;
      console.error = origError;
    }
  };
}

async function runJson(cmd, args = ['--json']) {
  const cap = captureAll();
  let code;
  try {
    code = await cmd.handle(args);
  } finally {
    cap.restore();
  }
  return { code, report: JSON.parse(cap.lines.join('\n')) };
}

function checkById(report, id) {
  return report.checks.find((check) => check.id === id);
}

describe('DoctorCommand', () => {
  let tmpRoot;
  let projectDir;
  let cacheBase;
  let originalCacheDir;

  beforeEach(() => {
    tmpRoot = makeTmp('dfw-doctor-');
    projectDir = path.join(tmpRoot, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    cacheBase = path.join(tmpRoot, 'cache');
    originalCacheDir = process.env.DFRAMEWORK_CACHE_DIR;
    process.env.DFRAMEWORK_CACHE_DIR = cacheBase;
    Config.clear();
    Config.register('app', { basePath: projectDir, name: 'demo', env: 'local', port: 8250 });
  });

  afterEach(() => {
    Config.clear();
    if (originalCacheDir === undefined) delete process.env.DFRAMEWORK_CACHE_DIR;
    else process.env.DFRAMEWORK_CACHE_DIR = originalCacheDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function writeTemplateCache(dir, pkgVersion) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.dframework-cache-complete'), 'v0\n');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'dproject', version: pkgVersion }));
  }

  it('is registered in Kernel.commands and exposes the json flag', () => {
    assert.ok(Kernel.commands['doctor'], 'doctor command should be registered in Kernel.commands');
    assert.equal(Kernel.commands['status'], undefined);
    const cmd = new DoctorCommand();
    assert.match(cmd.signature, /^doctor \{--json/);
  });

  it('reports environment failures with exact fixes and exits 1', async () => {
    Config.register('app', { basePath: projectDir, name: 'demo', env: 'local', port: 8250, transport: 'native' });
    fs.mkdirSync(path.join(projectDir, 'controllers'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'controllers', 'home.ts'), 'export default class Home {}\n');
    const frameworkRoot = makeFramework(tmpRoot);
    const cmd = new DoctorCommand({ frameworkRoot, nodeVersion: '22.9.0', argv: [] });

    const { code, report } = await runJson(cmd);

    assert.equal(code, 1);
    assert.equal(report.project.name, 'demo');
    assert.equal(report.project.env, 'local');
    assert.equal(report.project.port, 8250);
    assert.equal(report.summary.fail, 2);

    assert.equal(checkById(report, 'node').status, 'ok');
    assert.equal(checkById(report, 'sqlite').status, 'warn');
    assert.equal(checkById(report, 'sqlite').fix, 'node --experimental-sqlite node_modules/dframework/bin/cli.js doctor');

    const appKey = checkById(report, 'app_key');
    assert.equal(appKey.status, 'fail');
    assert.equal(appKey.fix, 'dstrn key:generate');

    const addon = checkById(report, 'addon');
    assert.equal(addon.status, 'warn');
    assert.match(addon.detail, /dfws_.*\.node missing \(expected release v0\.21\.0\)/);
    assert.equal(addon.fix, 'node node_modules/dframework/dfws/fetch.mjs');

    const transport = checkById(report, 'transport');
    assert.equal(transport.status, 'fail');
    assert.equal(transport.fix, 'node node_modules/dframework/dfws/fetch.mjs');

    const template = checkById(report, 'template');
    assert.equal(template.status, 'warn');
    assert.equal(template.fix, 'node node_modules/dframework/scripts/postinstall.mjs');

    const ts = checkById(report, 'typescript');
    assert.equal(ts.status, 'warn');
    assert.match(ts.fix, /22\.18/);
  });

  it('passes a ready project and prints doctor cross references', async () => {
    fs.writeFileSync(path.join(projectDir, '.env'), 'APP_KEY=secret-key\n');
    Config.register('app', { basePath: projectDir, name: 'demo', env: 'local', port: 8250, key: 'secret-key', transport: 'http' });
    fs.mkdirSync(path.join(projectDir, 'models'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'models', 'user.ts'), 'export default class User {}\n');
    writeTemplateCache(TemplateManager.getCacheDir(), '0.21.0');
    const frameworkRoot = makeFramework(tmpRoot, { addonSize: 12000 });
    const cmd = new DoctorCommand({ frameworkRoot, nodeVersion: '22.19.0', argv: [] });

    const json = await runJson(cmd);
    assert.equal(json.code, 0);
    assert.deepEqual(json.report.summary, { ok: 7, warn: 0, fail: 0 });
    assert.equal(checkById(json.report, 'addon').status, 'ok');
    assert.equal(checkById(json.report, 'transport').detail, 'http (configured)');
    assert.equal(checkById(json.report, 'typescript').status, 'ok');

    const cap = captureAll();
    let humanCode;
    try {
      humanCode = await cmd.handle([]);
    } finally {
      cap.restore();
    }
    assert.equal(humanCode, 0);
    const output = cap.lines.join('\n');
    assert.ok(output.includes('dstrn architecture'));
    assert.ok(output.includes('dstrn native:doctor'));
    assert.ok(!output.includes('fix:'));
  });

  it('fails node below the engines floor and warns on template version mismatch', async () => {
    fs.writeFileSync(path.join(projectDir, '.env'), 'APP_KEY=secret-key\n');
    Config.register('app', { basePath: projectDir, key: 'secret-key' });
    writeTemplateCache(TemplateManager.getCacheDir(), '0.20.0');
    const frameworkRoot = makeFramework(tmpRoot, { version: '0.21.0' });
    const cmd = new DoctorCommand({ frameworkRoot, nodeVersion: '20.11.0', argv: [] });

    const { code, report } = await runJson(cmd);

    assert.equal(code, 1);
    const node = checkById(report, 'node');
    assert.equal(node.status, 'fail');
    assert.equal(node.fix, 'nvm install 22 && nvm use 22');
    assert.equal(checkById(report, 'sqlite').status, 'ok');
    assert.equal(checkById(report, 'typescript'), undefined);

    const template = checkById(report, 'template');
    assert.equal(template.status, 'warn');
    assert.match(template.detail, /0\.20\.0 does not match framework 0\.21\.0/);

    // an unset app.transport falls back to http instead of failing like explicit native
    const transport = checkById(report, 'transport');
    assert.equal(transport.status, 'warn');
    assert.match(transport.detail, /http fallback/);
    assert.equal(report.summary.fail, 1);
  });

  it('warns when .env lacks APP_KEY and when the addon file is truncated', async () => {
    fs.writeFileSync(path.join(projectDir, '.env'), 'APP_NAME=demo\n');
    Config.register('app', { basePath: projectDir, key: 'secret-key', transport: 'native' });
    const frameworkRoot = makeFramework(tmpRoot, { addonSize: 100 });
    const cmd = new DoctorCommand({ frameworkRoot, nodeVersion: '22.19.0', argv: [] });

    const { code, report } = await runJson(cmd);

    assert.equal(code, 1);
    const appKey = checkById(report, 'app_key');
    assert.equal(appKey.status, 'warn');
    assert.match(appKey.detail, /missing from \.env/);
    assert.equal(appKey.fix, 'dstrn key:generate');

    const addon = checkById(report, 'addon');
    assert.equal(addon.status, 'warn');
    assert.match(addon.detail, /too small to be usable/);

    const transport = checkById(report, 'transport');
    assert.equal(transport.status, 'fail');
  });

  it('detects .ts files outside the main app dirs and ignores declaration files', async () => {
    fs.writeFileSync(path.join(projectDir, '.env'), 'APP_KEY=secret-key\n');
    Config.register('app', { basePath: projectDir, key: 'secret-key' });
    const frameworkRoot = makeFramework(tmpRoot, { addonSize: 12000 });

    fs.mkdirSync(path.join(projectDir, 'routes'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'routes', 'web.ts'), 'export default class Web {}\n');
    fs.writeFileSync(path.join(projectDir, 'routes', 'types.d.ts'), 'declare global {}\n');

    const cmd = new DoctorCommand({ frameworkRoot, nodeVersion: '22.9.0', argv: [] });
    const { report } = await runJson(cmd);
    const ts = checkById(report, 'typescript');
    assert.equal(ts.status, 'warn');
    assert.match(ts.detail, /^1 \.ts files detected/);
  });

  it('omits the typescript check when only declaration files exist', async () => {
    fs.writeFileSync(path.join(projectDir, '.env'), 'APP_KEY=secret-key\n');
    Config.register('app', { basePath: projectDir, key: 'secret-key' });
    const frameworkRoot = makeFramework(tmpRoot, { addonSize: 12000 });
    fs.mkdirSync(path.join(projectDir, 'models'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'models', 'global.d.ts'), 'declare global {}\n');

    const cmd = new DoctorCommand({ frameworkRoot, nodeVersion: '22.9.0', argv: [] });
    const { report } = await runJson(cmd);
    assert.equal(checkById(report, 'typescript'), undefined);
  });
});
