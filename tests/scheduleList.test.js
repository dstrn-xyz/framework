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
import Scheduler from '../core/queue/Scheduler.js';
import ScheduleListCommand from '../console/commands/ScheduleListCommand.js';

describe('ScheduleListCommand and Scheduler telemetry', () => {
  let tmpDir;
  let originalCwd;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sched-list-')));
    originalCwd = process.cwd();
    process.chdir(tmpDir);
    Config.clear();
    Config.register('app', { basePath: tmpDir, env: 'testing' });
    fs.mkdirSync(path.join(tmpDir, 'console', 'commands'), { recursive: true });
  });

  afterEach(() => {
    Config.clear();
    process.chdir(originalCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists last run status and displays registered tasks in table and json modes', async () => {
    fs.writeFileSync(path.join(tmpDir, 'console', 'commands', 'CleanupCommand.js'), `
      export default class CleanupCommand {
        async handle() { return 0; }
      }
    `);
    fs.writeFileSync(path.join(tmpDir, 'console', 'commands', 'BrokenCommand.js'), `
      export default class BrokenCommand {
        async handle() { throw new Error('cleanup failed'); }
      }
    `);
    fs.writeFileSync(path.join(tmpDir, 'console', 'Schedule.js'), `
      export default function schedule(scheduler) {
        scheduler.command('CleanupCommand').everyFiveMinutes();
        scheduler.command('BrokenCommand').hourly();
      }
    `);

    const scheduler = new Scheduler(null, { basePath: tmpDir, persistStatus: true });
    const mod = await import(path.join(tmpDir, 'console', 'Schedule.js'));
    mod.default(scheduler);
    scheduler.start();
    await scheduler.run('CleanupCommand');
    await assert.rejects(() => scheduler.run('BrokenCommand'), /cleanup failed/);

    const cmd = new ScheduleListCommand();
    const jsonLogs = [];
    const origLog = console.log;
    console.log = (...a) => jsonLogs.push(a.join(' '));
    let jsonCode;
    try {
      jsonCode = await cmd.handle(['--json']);
    } finally {
      console.log = origLog;
    }

    assert.equal(jsonCode, 0);
    const parsed = JSON.parse(jsonLogs.join('\n'));
    assert.equal(parsed.active, true);
    assert.equal(parsed.tasks.length, 2);
    assert.equal(parsed.tasks[0].name, 'CleanupCommand');
    assert.equal(parsed.tasks[0].expression, 'everyFiveMinutes');
    assert.equal(parsed.tasks[0].lastStatus, 'ok');
    assert.equal(parsed.tasks[0].lastExitCode, 0);
    assert.equal(parsed.tasks[1].name, 'BrokenCommand');
    assert.equal(parsed.tasks[1].lastStatus, 'error');
    assert.equal(parsed.tasks[1].lastExitCode, 1);

    const tableLogs = [];
    console.log = (...a) => tableLogs.push(a.join(' '));
    let tableCode;
    try {
      tableCode = await cmd.handle([]);
    } finally {
      console.log = origLog;
    }
    assert.equal(tableCode, 0);
    const tableOut = tableLogs.join('\n');
    assert.ok(tableOut.includes('CleanupCommand'));
    assert.ok(tableOut.includes('everyFiveMinutes'));
    assert.ok(tableOut.includes('ok (0)'));
    assert.ok(tableOut.includes('error (1)'));

    scheduler.stop();
  });

  it('provides option and argument fallbacks for plain command classes without extends Command', async () => {
    fs.writeFileSync(path.join(tmpDir, 'console', 'commands', 'BareCommand.js'), `
      export default class BareCommand {
        async handle() {
          const opt = this.option('mode', 'default');
          const has = this.hasOption('mode');
          const arg = this.argument(0, 'none');
          globalThis.__bare_test = { opt, has, arg };
          return 0;
        }
      }
    `);

    const scheduler = new Scheduler(null, { basePath: tmpDir, persistStatus: false });
    scheduler.command('BareCommand', ['target', '--mode=fast']);

    delete globalThis.__bare_test;
    await scheduler.run('BareCommand');

    assert.deepEqual(globalThis.__bare_test, {
      opt: 'fast',
      has: true,
      arg: 'target'
    });
    delete globalThis.__bare_test;
  });
});
