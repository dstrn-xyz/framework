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
import { spawnSync } from 'node:child_process';
import InitCommand from '../console/commands/InitCommand.js';
import TemplateManager from '../console/TemplateManager.js';
import DeadCommand from '../console/commands/Architecture/DeadCommand.js';
import ArchitectureCommand from '../console/commands/Architecture/ArchitectureCommand.js';
import ArchitectureAnalyzer from '../console/ArchitectureAnalyzer.js';
import NativeStatusCommand from '../console/commands/Native/StatusCommand.js';
import NativeConfig from '../console/commands/Native/NativeConfig.js';
import KeyGenerateCommand from '../console/commands/KeyGenerateCommand.js';
import CertObtainCommand from '../console/commands/System/CertObtainCommand.js';
import CertRenewCommand from '../console/commands/System/CertRenewCommand.js';
import CertStatusCommand from '../console/commands/System/CertStatusCommand.js';
import VersionCommand from '../console/commands/System/VersionCommand.js';
import version from '../core/Version.js';
import Kernel from '../console/Kernel.js';

function captureCommand(cmd) {
  const seen = { headers: [], logs: [], items: [], completions: [], errors: [], completionErrors: [] };
  cmd.header = (m) => seen.headers.push(m);
  cmd.log = (m) => seen.logs.push(String(m));
  cmd.item = (name, status, opts) => seen.items.push({ name, status, opts });
  cmd.completion = (m) => seen.completions.push(m);
  cmd.completionError = (m) => seen.completionErrors.push(m);
  cmd.error = (m) => seen.errors.push(m);
  cmd.warn = (m) => seen.errors.push(m);
  cmd.progress = () => {};
  cmd.clearLine = () => {};
  return seen;
}

describe('console command behavioral coverage', () => {
  it('InitCommand refuses a non empty directory', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-init-'));
    const origCwd = process.cwd();
    const cmd = new InitCommand();
    const seen = captureCommand(cmd);
    try {
      process.chdir(parent);
      fs.mkdirSync(path.join(parent, 'occupied'), { recursive: true });
      fs.writeFileSync(path.join(parent, 'occupied', 'file.txt'), 'x');
      const code = await cmd.handle(['occupied']);
      assert.equal(code, 1);
      assert.ok(seen.errors.some((m) => m.includes('already exists and is not empty')));
    } finally {
      process.chdir(origCwd);
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('InitCommand removes the target directory when scaffolding fails', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-init-fail-'));
    const origCwd = process.cwd();
    const origScaffold = TemplateManager.scaffoldProject;
    TemplateManager.scaffoldProject = async () => { throw new Error('scaffold exploded'); };
    const cmd = new InitCommand();
    captureCommand(cmd);
    try {
      process.chdir(parent);
      const code = await cmd.handle(['brokenproj']);
      assert.equal(code, 1);
      assert.equal(fs.existsSync(path.join(parent, 'brokenproj')), false);
    } finally {
      TemplateManager.scaffoldProject = origScaffold;
      process.chdir(origCwd);
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('InitCommand scaffolds, keys, and installs successfully', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-init-ok-'));
    const origCwd = process.cwd();
    const origScaffold = TemplateManager.scaffoldProject;
    TemplateManager.scaffoldProject = async (targetDir) => {
      fs.writeFileSync(path.join(targetDir, 'package.json'), '{"name":"init-test","private":true}');
    };
    const cmd = new InitCommand();
    const seen = captureCommand(cmd);
    try {
      process.chdir(parent);
      const code = await cmd.handle(['goodproj']);
      assert.equal(code, 0, seen.completionErrors.join('; '));
      const envContent = fs.readFileSync(path.join(parent, 'goodproj', '.env'), 'utf8');
      assert.match(envContent, /^APP_KEY=[0-9a-f]{64}$/m);
      assert.equal(fs.existsSync(path.join(parent, 'goodproj', 'native', 'runtimes')), true);
      assert.ok(seen.completions.some((m) => m.includes('project created')));
    } finally {
      TemplateManager.scaffoldProject = origScaffold;
      process.chdir(origCwd);
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('DeadCommand returns 0 when nothing is unreachable and 1 when nodes are unreachable', async () => {
    const origAnalyze = ArchitectureAnalyzer.prototype.analyze;
    const origFind = ArchitectureAnalyzer.findUnreachableNodes;
    try {
      ArchitectureAnalyzer.prototype.analyze = async () => ({ nodes: [], edges: [] });
      ArchitectureAnalyzer.findUnreachableNodes = () => [];
      const clean = new DeadCommand();
      const cleanSeen = captureCommand(clean);
      assert.equal(await clean.handle(), 0);
      assert.ok(cleanSeen.completions.some((m) => m.includes('no dead code found')));

      ArchitectureAnalyzer.findUnreachableNodes = () => [{ name: 'OrphanThing', type: 'Command' }];
      const dirty = new DeadCommand();
      const dirtySeen = captureCommand(dirty);
      assert.equal(await dirty.handle(), 1);
      assert.ok(dirtySeen.items.some((i) => i.name === 'OrphanThing'));
      assert.ok(dirtySeen.completionErrors.some((m) => m.includes('1 unreachable')));
    } finally {
      ArchitectureAnalyzer.prototype.analyze = origAnalyze;
      ArchitectureAnalyzer.findUnreachableNodes = origFind;
    }
  });

  it('ArchitectureCommand scores a clean graph 100 and a penalized graph below threshold', async () => {
    const origAnalyze = ArchitectureAnalyzer.prototype.analyze;
    const origFind = ArchitectureAnalyzer.findUnreachableNodes;
    const origIsViolation = ArchitectureAnalyzer.isViolation;
    try {
      ArchitectureAnalyzer.prototype.analyze = async () => ({ nodes: [], edges: [] });
      ArchitectureAnalyzer.findUnreachableNodes = () => [];
      ArchitectureAnalyzer.isViolation = () => false;
      const clean = new ArchitectureCommand();
      const cleanSeen = captureCommand(clean);
      assert.equal(await clean.handle(), 0);
      assert.ok(cleanSeen.completions.some((m) => m.includes('health score 100')));

      ArchitectureAnalyzer.findUnreachableNodes = () => Array.from({ length: 7 }, (_, i) => ({ name: `n${i}`, type: 'Command' }));
      ArchitectureAnalyzer.isViolation = () => true;
      ArchitectureAnalyzer.prototype.analyze = async () => ({
        nodes: [{ id: 'a', type: 'Command' }, { id: 'b', type: 'Command' }],
        edges: [{ source: 'a', target: 'b' }]
      });
      const dirty = new ArchitectureCommand();
      const dirtySeen = captureCommand(dirty);
      assert.equal(await dirty.handle(), 1);
      assert.ok(dirtySeen.completionErrors.some((m) => m.includes('health score 60')));
    } finally {
      ArchitectureAnalyzer.prototype.analyze = origAnalyze;
      ArchitectureAnalyzer.findUnreachableNodes = origFind;
      ArchitectureAnalyzer.isViolation = origIsViolation;
    }
  });

  it('Native StatusCommand renders resolved defaults in an empty project', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-native-status-'));
    const origCwd = process.cwd();
    const cmd = new NativeStatusCommand();
    const seen = captureCommand(cmd);
    NativeConfig.reset();
    try {
      process.chdir(tmp);
      const code = await cmd.handle([]);
      assert.equal(code, 0);
      assert.ok(seen.headers.some((m) => m.includes('native configuration')));
      assert.ok(seen.logs.some((m) => m.includes('com.dframework.app')));
    } finally {
      NativeConfig.reset();
      process.chdir(origCwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('KeyGenerateCommand rotates the key collapsing duplicates', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-keygen-'));
    const origCwd = process.cwd();
    const cmd = new KeyGenerateCommand();
    const seen = captureCommand(cmd);
    try {
      process.chdir(tmp);
      fs.writeFileSync(path.join(tmp, '.env'), 'APP_KEY=firstold\nAPP_KEY=secondold\n');
      const code = await cmd.handle(['--force']);
      assert.equal(code, 0);
      const content = fs.readFileSync(path.join(tmp, '.env'), 'utf8');
      const keyLines = content.split('\n').filter((l) => l.startsWith('APP_KEY='));
      assert.equal(keyLines.length, 1);
      assert.match(keyLines[0], /^APP_KEY=[0-9a-f]{64}$/);
      assert.equal(fs.statSync(path.join(tmp, '.env')).mode & 0o777, 0o600);
      assert.ok(seen.completions.some((m) => m.includes('APP_KEY generated')));
    } finally {
      process.chdir(origCwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ensureAppKey generates when the last duplicate APP_KEY line is empty', async () => {
    const { ensureAppKey } = await import('../console/KeyHelper.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-ensure-key-'));
    try {
      fs.writeFileSync(path.join(tmp, '.env'), 'APP_KEY=presetkey\nAPP_KEY=\n');
      const result = ensureAppKey(tmp);
      assert.equal(result.generated, true);
      const content = fs.readFileSync(path.join(tmp, '.env'), 'utf8');
      const keyLines = content.split('\n').filter((l) => l.startsWith('APP_KEY='));
      assert.equal(keyLines.length, 1);
      assert.equal(keyLines[0], `APP_KEY=${result.key}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ensureAppKey reads export prefixed quoted keys with spaces', async () => {
    const { ensureAppKey } = await import('../console/KeyHelper.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-ensure-export-'));
    try {
      fs.writeFileSync(path.join(tmp, '.env'), 'export APP_KEY="quoted key with spaces"\n');
      const result = ensureAppKey(tmp);
      assert.deepEqual(result, { key: 'quoted key with spaces', generated: false });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('forceAppKey collapses export prefixed duplicates', async () => {
    const { forceAppKey } = await import('../console/KeyHelper.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-force-export-'));
    try {
      fs.writeFileSync(path.join(tmp, '.env'), 'export APP_KEY=oldone\nAPP_KEY=secondold\nOTHER=keep\n');
      const result = forceAppKey(tmp);
      const content = fs.readFileSync(path.join(tmp, '.env'), 'utf8');
      const keyLines = content.split('\n').filter((l) => l.includes('APP_KEY='));
      assert.equal(keyLines.length, 1);
      assert.equal(keyLines[0], `APP_KEY=${result.key}`);
      assert.ok(content.includes('OTHER=keep'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('CertObtainCommand dispatches obtain through the lego runner', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-cert-obtain-'));
    const cmd = new CertObtainCommand({ ensureLego: async () => 'lego' });
    const seen = captureCommand(cmd);
    try {
      const code = await cmd.handle(['--domain=example.com', '--email=you@example.com', `--dir=${tmp}`]);
      assert.equal(code, 1);
      assert.ok(seen.headers.some((m) => m.includes('obtaining certificate for example.com')));
      assert.ok(seen.errors.some((m) => m.includes('acme challenge failed')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('CertRenewCommand dispatches renew through the lego runner', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-cert-renew-'));
    const cmd = new CertRenewCommand({ ensureLego: async () => 'lego' });
    const seen = captureCommand(cmd);
    try {
      const code = await cmd.handle(['--domain=example.com', '--email=you@example.com', `--dir=${tmp}`]);
      assert.equal(code, 1);
      assert.ok(seen.headers.some((m) => m.includes('renewing certificate for example.com')));
      assert.ok(seen.errors.some((m) => m.includes('renewal challenge failed')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('CertStatusCommand reports no certificates in an empty dir', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-cert-status-'));
    const cmd = new CertStatusCommand();
    const seen = captureCommand(cmd);
    try {
      const code = await cmd.handle([`--dir=${tmp}`]);
      assert.equal(code, 0);
      assert.ok(seen.completions.some((m) => m.includes('no certificates found')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('VersionCommand outputs exactly the framework version', async () => {
    const cmd = new VersionCommand();
    const seen = captureCommand(cmd);
    const code = await cmd.handle();
    assert.equal(code, 0);
    assert.deepEqual(seen.logs, [version()]);
  });

  it('scaffolded middleware template runs through MiddlewareRunner with three arg calling', async () => {
    const { default: MiddlewareRunner } = await import('../core/http/MiddlewareRunner.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-mw-template-'));
    try {
      const template = fs.readFileSync(path.resolve('core/templates/middleware.js.tpl'), 'utf8');
      assert.ok(template.includes('async check(req, res, next)'), 'template must declare the three argument form');
      const rendered = template.replaceAll('{name}', 'ScaffoldedMw');
      fs.mkdirSync(path.join(tmp, 'middlewares'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'middlewares', 'ScaffoldedMw.js'), rendered);

      const req = { method: 'GET', path: '/anything' };
      const res = {};

      const { default: ScaffoldedMw } = await import(path.join(tmp, 'middlewares', 'ScaffoldedMw.js'));
      const instance = new ScaffoldedMw();
      let directNextCalls = 0;
      await instance.check(req, res, () => { directNextCalls++; });
      assert.equal(directNextCalls, 1, 'template check must treat the third argument as next');

      const order = [];
      const router = { env: 'testing', app: { basePath: tmp } };
      const handler = (req2, res2, next) => { order.push('handler'); next(); };
      await MiddlewareRunner.run(['ScaffoldedMw@check', handler], req, res, router);
      assert.deepEqual(order, ['handler']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('every Kernel command path dynamically imports a command class with handle', async () => {
    const kernelUrl = new URL('../console/Kernel.js', import.meta.url);
    const paths = [...new Set(Object.values(Kernel.commands))];
    assert.ok(paths.length >= 40);
    for (const relPath of paths) {
      const mod = await import(new URL(relPath, kernelUrl).href);
      assert.equal(typeof mod.default, 'function', relPath);
      assert.equal(typeof mod.default.prototype.handle, 'function', relPath);
    }
  });

  it('bin cli exits 1 with stderr output for unknown commands', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-cli-unknown-'));
    const cliPath = path.resolve('bin/cli.js');
    try {
      const result = spawnSync(process.execPath, [cliPath, 'definitely-not-a-command'], { cwd: tmp, encoding: 'utf8', timeout: 30000 });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /not found/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('bin cli catch reports boot failures and exits 1', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-cli-bootfail-'));
    const cliPath = path.resolve('bin/cli.js');
    try {
      fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'config', 'app.js'), 'export default {};');
      fs.mkdirSync(path.join(tmp, '.env'));
      const result = spawnSync(process.execPath, [cliPath, 'version'], { cwd: tmp, encoding: 'utf8', timeout: 30000 });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /EISDIR/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
