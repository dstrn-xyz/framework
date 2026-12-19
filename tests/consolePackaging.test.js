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
import Config from '../core/support/Config.js';
import version from '../core/Version.js';
import * as frameworkExports from '../core/Exports.js';
import { ensureAppKey } from '../console/KeyHelper.js';
import DeployCommand from '../console/commands/System/DeployCommand.js';
import LogsClearCommand from '../console/commands/System/LogsClearCommand.js';
import DocsPublishCommand from '../console/commands/System/DocsPublishCommand.js';
import TemplateManager from '../console/TemplateManager.js';
import ArchitectureAnalyzer from '../console/ArchitectureAnalyzer.js';
import LintCommand from '../console/commands/Architecture/LintCommand.js';
import DeadCommand from '../console/commands/Architecture/DeadCommand.js';
import ArchitectureCommand from '../console/commands/Architecture/ArchitectureCommand.js';
import NativeConfig from '../console/commands/Native/NativeConfig.js';
import HelpCommand from '../console/commands/HelpCommand.js';
import Kernel from '../console/Kernel.js';
import Terminal from '../console/Terminal.js';
import SimulateCommand from '../console/commands/Native/SimulateCommand.js';
import NativeToolchain from '../console/commands/Native/NativeToolchain.js';
import { watchdogExitCode } from '../console/commands/ServeCommand.js';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setBasePath(tmp) {
  const origApp = Config.get('app');
  const base = origApp && typeof origApp === 'object' ? origApp : {};
  Config.register('app', { ...base, basePath: tmp });
  return () => {
    Config.register('app', base);
  };
}

function captureCmd(cmd) {
  const seen = { warnings: [], infos: [], errors: [], logs: [], items: [], completions: [], completionErrors: [] };
  cmd.warn = (m) => seen.warnings.push(String(m));
  cmd.info = (m) => seen.infos.push(String(m));
  cmd.error = (m) => seen.errors.push(String(m));
  cmd.log = (m) => seen.logs.push(String(m));
  cmd.item = (name, status, options) => seen.items.push({ name: String(name), status, options });
  cmd.completion = (m) => seen.completions.push(String(m));
  cmd.completionError = (m) => seen.completionErrors.push(String(m));
  cmd.header = () => {};
  return seen;
}

describe('console packaging safety', () => {
  it('deploy dry-run creates no env file, cert dirs, or deploy dir', async () => {
    const appDir = path.join(makeTmp('dfw-deploy-'), 'app');
    fs.mkdirSync(appDir, { recursive: true });
    try {
      const cmd = new DeployCommand();
      captureCmd(cmd);
      const code = await cmd.handle([`--dir=${appDir}`, '--domain=dry.example.com', '--email=admin@example.com', '--dry-run']);
      assert.equal(code, 0);
      assert.equal(fs.existsSync(path.join(appDir, '.env')), false);
      assert.equal(fs.existsSync(path.join(appDir, 'storage', 'certs')), false);
      assert.equal(fs.existsSync(path.join(appDir, 'deploy')), false);
    } finally {
      fs.rmSync(path.dirname(appDir), { recursive: true, force: true });
    }
  });

  it('ensureAppKey tightens permissions when the existing key is untouched', async () => {
    const tmp = makeTmp('dfw-key-');
    try {
      const envPath = path.join(tmp, '.env');
      fs.writeFileSync(envPath, 'APP_KEY=existingkey123\n');
      if (process.platform !== 'win32') fs.chmodSync(envPath, 0o644);
      const result = ensureAppKey(tmp);
      assert.equal(result.generated, false);
      assert.equal(result.key, 'existingkey123');
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('logs:clear requires confirmation without force and counts archive failures', async () => {
    const tmp = makeTmp('dfw-logs-');
    const restoreBase = setBasePath(tmp);
    const origOutTty = process.stdout.isTTY;
    const origInTty = process.stdin.isTTY;
    process.stdout.isTTY = false;
    process.stdin.isTTY = false;
    try {
      const prodDir = path.join(tmp, 'logs', 'prod');
      fs.mkdirSync(prodDir, { recursive: true });
      const logPath = path.join(prodDir, 'dframework_2026-01-01.log');
      fs.writeFileSync(logPath, 'entry\n');

      const blocked = new LogsClearCommand();
      captureCmd(blocked);
      assert.equal(await blocked.handle([]), 1);
      assert.equal(fs.existsSync(logPath), true);

      const forced = new LogsClearCommand();
      captureCmd(forced);
      assert.equal(await forced.handle(['--force']), 0);
      assert.equal(fs.existsSync(logPath), false);

      fs.writeFileSync(logPath, 'entry\n');
      fs.writeFileSync(path.join(prodDir, 'archives'), 'not a directory');
      const archiveCmd = new LogsClearCommand();
      const seen = captureCmd(archiveCmd);
      assert.equal(await archiveCmd.handle(['--force', '--archive']), 1);
      assert.equal(fs.existsSync(logPath), true);
      assert.ok(seen.completionErrors.some(m => m.includes('failed')));
    } finally {
      process.stdout.isTTY = origOutTty;
      process.stdin.isTTY = origInTty;
      restoreBase();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('watchdog maps signal killed children to 128 plus signal', () => {
    assert.equal(watchdogExitCode(5, null), 5);
    assert.equal(watchdogExitCode(0, null), 0);
    assert.equal(watchdogExitCode(null, 'SIGTERM'), 143);
    assert.equal(watchdogExitCode(null, 'SIGKILL'), 137);
    assert.equal(watchdogExitCode(null, null), 1);
  });

  it('simulate wait-for-device passes a 30s timeout', async () => {
    const origExec = NativeToolchain.execFile;
    const captured = [];
    NativeToolchain.execFile = async (file, args, options = {}) => {
      captured.push({ args, options });
      if (args.includes('wait-for-device')) return '';
      return 'package:com.example.app';
    };
    try {
      const cmd = new SimulateCommand();
      const ready = await cmd.waitForBoot('adb', null, false);
      assert.equal(ready, true);
      const waitCall = captured.find(c => c.args.includes('wait-for-device'));
      assert.ok(waitCall, 'wait-for-device call expected');
      assert.equal(waitCall.options.timeout, 30000);
      const shellCall = captured.find(c => c.args.includes('shell'));
      assert.ok(shellCall, 'shell poll call expected');
      assert.equal(shellCall.options.timeout, 10000);
    } finally {
      NativeToolchain.execFile = origExec;
    }
  });

  it('version resolves from package.json and release tag follows it', () => {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(version(), pkg.version);
    assert.match(version(), /^\d+\.\d+\.\d+/);
    assert.equal(TemplateManager.getReleaseTag(), `v${pkg.version}`);
  });

  it('analyzer flags incomplete analysis and lint family exits 1', async () => {
    const tmp = makeTmp('dfw-analyzer-');
    try {
      fs.mkdirSync(path.join(tmp, 'routes'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'routes', 'broken.js'), "import missing from './does-not-exist.js';\nexport default missing;\n");
      const analyzer = new ArchitectureAnalyzer(tmp);
      const graph = await analyzer.analyze();
      const app = globalThis.__dframework_app;
      globalThis.__dframework_app = undefined;
      if (app && typeof app.logger?.close === 'function') {
        try { await app.logger.close(); } catch { }
      }
      assert.equal(graph.incomplete, true);
      assert.ok(graph.loadErrors.length >= 1);

      const origAnalyze = ArchitectureAnalyzer.prototype.analyze;
      ArchitectureAnalyzer.prototype.analyze = async () => graph;
      try {
        const lint = new LintCommand();
        captureCmd(lint);
        assert.equal(await lint.handle(), 1);
        const dead = new DeadCommand();
        captureCmd(dead);
        assert.equal(await dead.handle(), 1);
        const architecture = new ArchitectureCommand();
        captureCmd(architecture);
        assert.equal(await architecture.handle(), 1);
      } finally {
        ArchitectureAnalyzer.prototype.analyze = origAnalyze;
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('native config load failure is logged and defaults are used', async () => {
    const tmp = makeTmp('dfw-nativecfg-');
    const warnings = [];
    const origWarn = Terminal.warn;
    try {
      fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'config', 'native.js'), "throw new Error('broken native config');\n");
      NativeConfig.reset();
      Terminal.warn = (m) => warnings.push(String(m));
      const resolved = await NativeConfig.load(tmp);
      assert.ok(warnings.some(m => m.includes('broken native config')));
      assert.equal(resolved.identifier, 'com.dframework.app');
    } finally {
      Terminal.warn = origWarn;
      NativeConfig.reset();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('help logs commands that fail to load', async () => {
    Kernel.commands['broken-command'] = 'nonexistent/BrokenCommand.js';
    try {
      const cmd = new HelpCommand();
      const seen = captureCmd(cmd);
      assert.equal(await cmd.handle(['broken-command']), 1);
      assert.ok(seen.warnings.some(m => m.includes('failed to load command "broken-command"')));
    } finally {
      delete Kernel.commands['broken-command'];
    }
  });

  it('docs publish guards incomplete folders, logs urls, and writes a marker', async () => {
    const tmp = makeTmp('dfw-docs-');
    const restoreBase = setBasePath(tmp);
    const origDownload = TemplateManager.downloadAndExtractRepo;
    const calls = [];
    TemplateManager.downloadAndExtractRepo = async (url, destDir) => {
      calls.push(url);
      if (url.includes('/tags/')) throw new Error('tag archive missing');
      fs.mkdirSync(destDir, { recursive: true });
      fs.writeFileSync(path.join(destDir, 'doc.md'), 'docs\n');
    };
    try {
      const dest = path.join(tmp, 'documentation');
      fs.mkdirSync(dest, { recursive: true });
      fs.writeFileSync(path.join(dest, 'manual.md'), 'partial\n');

      const blocked = new DocsPublishCommand();
      captureCmd(blocked);
      assert.equal(await blocked.handle([]), 1);
      assert.equal(calls.length, 0);

      const forced = new DocsPublishCommand();
      const seen = captureCmd(forced);
      assert.equal(await forced.handle(['--force']), 0);
      assert.equal(calls.length, 2);
      assert.ok(seen.warnings.some(m => m.includes('/tags/')));
      assert.ok(seen.infos.some(m => m.includes('/heads/main.zip')));
      assert.equal(fs.existsSync(path.join(dest, 'doc.md')), true);
      assert.equal(fs.existsSync(path.join(dest, '.dframework-docs-complete')), true);
      assert.equal(fs.existsSync(path.join(dest, 'manual.md')), false);

      const again = new DocsPublishCommand();
      captureCmd(again);
      assert.equal(await again.handle([]), 0);
      assert.equal(calls.length, 2);
    } finally {
      TemplateManager.downloadAndExtractRepo = origDownload;
      restoreBase();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('docs publish rejects empty archives and leaves no staging behind', async () => {
    const tmp = makeTmp('dfw-docs-empty-');
    const restoreBase = setBasePath(tmp);
    const origDownload = TemplateManager.downloadAndExtractRepo;
    const calls = [];
    TemplateManager.downloadAndExtractRepo = async (url) => {
      calls.push(url);
    };
    try {
      const cmd = new DocsPublishCommand();
      captureCmd(cmd);
      assert.equal(await cmd.handle([]), 1);
      assert.equal(calls.length, 2);
      assert.equal(fs.existsSync(path.join(tmp, 'documentation')), false);
      assert.equal(fs.readdirSync(tmp).filter(n => n.startsWith('.documentation-')).length, 0);
    } finally {
      TemplateManager.downloadAndExtractRepo = origDownload;
      restoreBase();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('docs publish rejects a marker-only archive', async () => {
    const tmp = makeTmp('dfw-docs-markeronly-');
    const restoreBase = setBasePath(tmp);
    const origDownload = TemplateManager.downloadAndExtractRepo;
    TemplateManager.downloadAndExtractRepo = async (url, destDir) => {
      fs.mkdirSync(destDir, { recursive: true });
      fs.writeFileSync(path.join(destDir, '.dframework-docs-complete'), 'planted\n');
    };
    try {
      const cmd = new DocsPublishCommand();
      captureCmd(cmd);
      assert.equal(await cmd.handle([]), 1);
      assert.equal(fs.existsSync(path.join(tmp, 'documentation')), false);
      assert.equal(fs.readdirSync(tmp).filter(n => n.startsWith('.documentation-')).length, 0);

      const dest = path.join(tmp, 'documentation');
      fs.mkdirSync(dest, { recursive: true });
      fs.writeFileSync(path.join(dest, '.dframework-docs-complete'), '');
      const blocked = new DocsPublishCommand();
      captureCmd(blocked);
      assert.equal(await blocked.handle([]), 1);
    } finally {
      TemplateManager.downloadAndExtractRepo = origDownload;
      restoreBase();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('docs publish aborts when the folder appears during download', async () => {
    const tmp = makeTmp('dfw-docs-appear-');
    const restoreBase = setBasePath(tmp);
    const origDownload = TemplateManager.downloadAndExtractRepo;
    const dest = path.join(tmp, 'documentation');
    TemplateManager.downloadAndExtractRepo = async (url, destDir) => {
      fs.mkdirSync(dest, { recursive: true });
      fs.writeFileSync(path.join(dest, 'manual.md'), 'manual\n');
      fs.mkdirSync(destDir, { recursive: true });
      fs.writeFileSync(path.join(destDir, 'doc.md'), 'docs\n');
    };
    try {
      const cmd = new DocsPublishCommand();
      captureCmd(cmd);
      assert.equal(await cmd.handle([]), 1);
      assert.equal(fs.readFileSync(path.join(dest, 'manual.md'), 'utf8'), 'manual\n');
      assert.equal(fs.existsSync(path.join(dest, 'doc.md')), false);
      assert.equal(fs.readdirSync(tmp).filter(n => n.startsWith('.documentation-')).length, 0);
    } finally {
      TemplateManager.downloadAndExtractRepo = origDownload;
      restoreBase();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('logs:clear counts archive setup failures per file', async () => {
    const tmp = makeTmp('dfw-logs-setup-');
    const restoreBase = setBasePath(tmp);
    const origOutTty = process.stdout.isTTY;
    const origInTty = process.stdin.isTTY;
    process.stdout.isTTY = false;
    process.stdin.isTTY = false;
    const prodDir = path.join(tmp, 'logs', 'prod');
    try {
      fs.mkdirSync(prodDir, { recursive: true });
      const logPath = path.join(prodDir, 'dframework_2026-01-02.log');
      fs.writeFileSync(logPath, 'entry\n');
      if (process.platform !== 'win32') fs.chmodSync(prodDir, 0o555);
      const cmd = new LogsClearCommand();
      const seen = captureCmd(cmd);
      assert.equal(await cmd.handle(['--force', '--archive']), 1);
      assert.equal(fs.existsSync(logPath), true);
      assert.ok(seen.completionErrors.some(m => m.includes('failed')));
    } finally {
      if (process.platform !== 'win32') {
        try { fs.chmodSync(prodDir, 0o755); } catch { }
      }
      process.stdout.isTTY = origOutTty;
      process.stdin.isTTY = origInTty;
      restoreBase();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('QueryBuilder is not exposed from the package root', async () => {
    assert.equal(frameworkExports.QueryBuilder, undefined);
    assert.equal(frameworkExports.makeQueryBuilder, undefined);
    const { default: makeQueryBuilder } = await import('../core/database/QueryBuilder.js');
    const db = { query: async (sql, params = []) => [{ sql, params }] };
    const qb = makeQueryBuilder(db);
    assert.equal(typeof qb.table, 'function');
    assert.deepEqual(await qb.raw('select 1', []), [{ sql: 'select 1', params: [] }]);
  });
});
