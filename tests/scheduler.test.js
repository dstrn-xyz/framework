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
import Scheduler from '../core/queue/Scheduler.js';
import { getSchedulerState } from './_internals.js';
import { computeNextRun } from '../core/queue/ScheduleMath.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import { writeStatusSnapshot, writeStatusSnapshotAsync } from '../core/queue/RuntimeStatus.js';

function makeLogger(collect = true) {
  const entries = [];
  return {
    debug: (m) => { if (collect) entries.push({ level: 'debug', m }); },
    info: (m) => { if (collect) entries.push({ level: 'info', m }); },
    warn: (m) => { if (collect) entries.push({ level: 'warn', m }); },
    error: (m, e) => { if (collect) entries.push({ level: 'error', m, e }); },
    entries,
  };
}

describe('Scheduler', () => {
  const schedulerOps = (s) => getSchedulerState(s);

const trackers = new Set();
  const schedulers = new Set();

  function tracked(name) {
    const t = {
      name,
      runs: 0,
      lastRunAt: 0,
      async run() {
        t.runs++;
        t.lastRunAt = Date.now();
        if (t.throwError) throw new Error(`${t.name} exploded`);
        if (t.delay) await new Promise(r => setTimeout(r, t.delay));
      },
      throwError: false,
      delay: 0,
    };
    trackers.add(t);
    return t;
  }

  function makeScheduler(commandsPath = null, opts = {}) {
    const s = new Scheduler(null, { ...opts, commandsPath });
    schedulers.add(s);
    return s;
  }

  async function waitFor(cond, timeout = 3000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (cond()) return true;
      await new Promise(r => setTimeout(r, 5));
    }
    return cond();
  }

  afterEach(() => {
    for (const s of schedulers) s.stop();
    schedulers.clear();
    trackers.clear();
  });

  it('commands a task and accepts intervals', () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    const chain = s.command('foo');
    assert.equal(typeof chain.hourly, 'function');
    assert.equal(typeof chain.every, 'function');
    chain.hourly();
    assert.equal(schedulerOps(s).tasks()[0].interval, 60 * 60 * 1000);
  });

  it('rejects intervals exceeding 32 bit maximum with diagnostic error', () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    assert.throws(
      () => s.command('foo').every(2147483648),
      /scheduled interval must be between 1 and 2147483647 milliseconds/
    );
  });

  it('rejects non positive and invalid interval values', () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    assert.throws(() => s.command('foo').every(0), /scheduled interval must be between/);
    assert.throws(() => s.command('foo').every(-1000), /scheduled interval must be between/);
    assert.throws(() => s.command('foo').every(NaN), /scheduled interval must be between/);
    assert.throws(() => s.command('foo').every('invalid'), /scheduled interval must be between/);
  });

  it('start() skips tasks without scheduleFn and continues with the rest', async () => {
    const logger = makeLogger();
    const s = makeScheduler(null, { logger });

    schedulerOps(s).tasks().push({ task: 'orphan', interval: null, lastRun: null });

    const good = tracked('good');
    s.command(good.run).every(30);

    s.start();

    const warns = logger.entries.filter(e => e.level === 'warn');
    assert.equal(warns.length, 1);
    assert.match(warns[0].m, /has no interval/);

    assert.equal(good.runs, 0, 'should not execute immediately at start()');
    assert.ok(await waitFor(() => good.runs === 1), 'good task should run after configured interval');
  });

  it('a failed task does not retry immediately (no retry storm)', async () => {
    const logger = makeLogger();
    const s = makeScheduler(null, { logger });

    const t = tracked('slowFailing');
    t.delay = 10;
    t.throwError = true;
    s.command(t.run).every(60);

    s.start();

    assert.ok(await waitFor(() => t.runs === 1), 'task should have run once after interval');

    await new Promise(r => setTimeout(r, 25));
    assert.equal(t.runs, 1, 'failed task should not immediately retry');

    const errors = logger.entries.filter(e => e.level === 'error');
    assert.ok(errors.length >= 1, 'failure should be logged');
  });

  it('failed task arms next run at the configured interval', async () => {
    const logger = makeLogger();
    const s = makeScheduler(null, { logger });

    const t = tracked('failingFast');
    t.throwError = true;
    s.command(t.run).every(40);

    s.start();
    assert.ok(await waitFor(() => t.runs === 1), 'first run after 40ms');
    assert.ok(await waitFor(() => t.runs === 2), 'second run after another 40ms');
  });

  it('stop() cancels pending timers', async () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });

    const t = tracked('spinning');
    s.command(t.run).every(5000);

    s.start();
    assert.equal(t.runs, 0, 'should not run immediately');
    assert.equal(schedulerOps(s).timers().size, 1, 'one pending timer should be armed');

    s.stop();
    assert.equal(schedulerOps(s).timers().size, 0);
    assert.equal(schedulerOps(s).stopped(), true);
  });

  it('stop() is idempotent', () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    s.stop();
    s.stop();
    assert.equal(schedulerOps(s).stopped(), true);
  });

  it('scheduleFn does nothing after stop()', async () => {
    const logger = makeLogger();
    const s = makeScheduler(null, { logger });

    const t = tracked('finisher');
    s.command(t.run).every(20);

    s.start();
    assert.ok(await waitFor(() => t.runs === 1));

    s.stop();
    await new Promise(r => setTimeout(r, 35));
    assert.equal(t.runs, 1, 'no further runs after stop()');
  });

  it('run() executes once and does not arm the recurring scheduler', async () => {
    const logger = makeLogger();
    const s = makeScheduler(null, { logger });

    const t = tracked('oneShot');
    s.command(t.run).every(5000);

    await s.run(t.run);
    assert.equal(t.runs, 1);
    assert.equal(schedulerOps(s).timers().size, 0, 'run() should not arm the recurring scheduler');
  });

  it('run() does not execute when task is currently running', async () => {
    const logger = makeLogger();
    const s = makeScheduler(null, { logger });

    const t = tracked('busyTask');
    t.delay = 50;
    s.command(t.run).every(5000);

    const first = s.run(t.run);
    await s.run(t.run);
    await first;

    assert.equal(t.runs, 1);
  });

  it('reschedules recurring task when execution is skipped while running', async () => {
    const logger = makeLogger();
    const s = makeScheduler(null, { logger });

    const t = tracked('busyRecurring');
    t.delay = 30;
    s.command(t.run).every(20);
    s.start();

    const manual = s.run(t.run);
    await new Promise(r => setTimeout(r, 25));
    await manual;

    assert.ok(await waitFor(() => t.runs >= 2));
    s.stop();
  });

  it('run() throws on unknown task', async () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    await assert.rejects(
      () => s.run('does-not-exist'),
      /scheduled task not found/
    );
  });

  it('run() propagates errors after logging', async () => {
    const logger = makeLogger();
    const s = makeScheduler(null, { logger });

    const t = tracked('explode');
    t.throwError = true;
    s.command(t.run).every(5000);

    await assert.rejects(
      () => s.run(t.run),
      /explode exploded/
    );

    const errors = logger.entries.filter(e => e.level === 'error');
    assert.ok(errors.length >= 1, 'error should be logged');
  });

  it('rejects command task names attempting path traversal', async () => {
    const s = makeScheduler(process.cwd(), { logger: makeLogger(false) });
    s.command('../../malicious').everyMinute();
    await assert.rejects(
      () => s.run('../../malicious'),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.ok(err.message.includes('not found'));
        return true;
      }
    );
  });

  it('schedules next execution after task finishes without runaway loop', async () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    let runCount = 0;
    const task = async () => {
      runCount++;
      await new Promise(r => setTimeout(r, 20));
    };
    s.command(task).every(10);
    s.start();

    assert.ok(await waitFor(() => runCount >= 1));
    s.stop();
  });

  it('calculates nextRun anchored to target interval', () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    let count = 0;
    s.command(() => { count++; }).every(100);

    const task = schedulerOps(s).tasks()[0];
    assert.ok(task);
    assert.equal(task.interval, 100);

    const before = Date.now();
    s.start();
    assert.ok(task.nextRun >= before + 100, 'first slot is one interval after start');
    assert.ok(task.nextRun < before + 200, 'first slot stays on the start anchored grid');
    s.stop();
  });

  it('computeNextRun skips missed slots on the anchored grid', () => {
    assert.equal(computeNextRun({ interval: 100, nextRun: 1000 }, 1250), 1300);
    assert.equal(computeNextRun({ interval: 100, nextRun: 1000 }, 1100), 1200);
    assert.equal(computeNextRun({ interval: 100, nextRun: 1000 }, 1050), 1100);
    assert.equal(computeNextRun({ interval: 100, nextRun: null }, 1000), 1100);
  });

  it('stale async status writes are skipped when the generation guard flips', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-status-gen-'));
    try {
      const target = path.join(base, 'schedule-status.json');
      writeStatusSnapshot(target, { started: false, stopped: true });
      let allowed = true;
      const pending = writeStatusSnapshotAsync(target, { started: true, stopped: false }, () => allowed);
      allowed = false;
      await pending;
      assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { started: false, stopped: true });

      await writeStatusSnapshotAsync(target, { started: true, stopped: false }, () => true);
      assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { started: true, stopped: false });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('stop() during a running task persists the real stopped state', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sched-stop-'));
    try {
      fs.mkdirSync(path.join(base, 'config'), { recursive: true });
      fs.writeFileSync(path.join(base, 'config', 'app.js'), 'export default {};');
      const s = makeScheduler(null, { logger: makeLogger(false), basePath: base });
      const t = tracked('stopMidTask');
      t.delay = 80;
      s.command(t.run).every(20);
      s.start();

      assert.ok(await waitFor(() => t.runs === 1));
      s.stop();
      assert.ok(await waitFor(() => schedulerOps(s).tasks()[0].running === false));

      const status = JSON.parse(fs.readFileSync(path.join(base, 'storage', 'framework', 'schedule-status.json'), 'utf8'));
      assert.equal(status.stopped, true);
      assert.equal(status.started, false);
      assert.equal(status.pid, null);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('resets stopped flag and executes tasks when restarted', async () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    let runCount = 0;
    s.command(() => { runCount++; }).every(10);

    s.start();
    s.stop();
    assert.equal(schedulerOps(s).stopped(), true);

    s.start();
    assert.equal(schedulerOps(s).stopped(), false);
    assert.ok(await waitFor(() => runCount >= 1), 'task must execute after scheduler is restarted');
    s.stop();
  });

  it('throws diagnostic error when command file lacks default export', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sched-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'MissingExport.js'), 'export const named = 1;');
      const s = makeScheduler(tmpDir, { logger: makeLogger(false) });
      s.command('MissingExport').everyMinute();
      await assert.rejects(
        async () => {
          await s.run('MissingExport');
        },
        (err) => {
          assert.ok(err instanceof DiagnosticError);
          assert.ok(err.message.includes('has no default export'));
          return true;
        }
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('arms timer immediately when task is added after scheduler has started', async () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    s.start();
    let executed = false;
    s.command(() => { executed = true; }).every(10);
    assert.equal(schedulerOps(s).timers().size, 1);
    assert.ok(await waitFor(() => executed === true));
    s.stop();
  });

  it('start is idempotent when called repeatedly', async () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    let runCount = 0;
    s.command(() => { runCount++; }).every(20);
    s.start();
    const timerBefore = schedulerOps(s).timers().values().next().value;
    s.start();
    const timerAfter = schedulerOps(s).timers().values().next().value;
    assert.equal(timerBefore, timerAfter);
    assert.ok(await waitFor(() => runCount >= 1));
    s.stop();
  });

  it('executes scheduled command strings with arguments and options', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sched-args-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'SyncCommand.js'),
        `export default class SyncCommand {
          async handle(args, options) {
            globalThis.__df_sched_arg_result = {
              args,
              options,
              limit: this.option('limit'),
              full: this.hasOption('full'),
              target: this.argument(0)
            };
          }
        }`
      );
      const s = makeScheduler(tmpDir, { logger: makeLogger(false) });
      s.command('SyncCommand --full --limit=50 users').every(1000);
      await s.run('SyncCommand --full --limit=50 users');
      assert.deepEqual(globalThis.__df_sched_arg_result, {
        args: ['--full', '--limit=50', 'users'],
        options: Object.assign(Object.create(null), { full: true, limit: '50' }),
        limit: '50',
        full: true,
        target: 'users'
      });
    } finally {
      delete globalThis.__df_sched_arg_result;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('merges inline command string args with explicit args', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sched-merge-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'MergeCommand.js'),
        `export default class MergeCommand {
          async handle(args, options) {
            globalThis.__df_sched_merge_result = { args, full: this.hasOption('full') };
          }
        }`
      );
      const s = makeScheduler(tmpDir, { logger: makeLogger(false) });
      s.command('MergeCommand --full').args(['extra']).every(1000);
      await s.run('MergeCommand');
      assert.deepEqual(globalThis.__df_sched_merge_result, { args: ['--full', 'extra'], full: true });
    } finally {
      delete globalThis.__df_sched_merge_result;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes scheduled command via run() using command identifier prefix matching', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sched-prefix-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'BackupRunCommand.js'),
        `export default class BackupRunCommand {
          async handle(args, options) {
            globalThis.__df_sched_prefix_result = {
              clean: this.hasOption('clean'),
              args
            };
          }
        }`
      );
      const s = makeScheduler(tmpDir, { logger: makeLogger(false) });
      s.command('BackupRunCommand --clean').every(1000);
      await s.run('BackupRunCommand');
      assert.deepEqual(globalThis.__df_sched_prefix_result, {
        clean: true,
        args: ['--clean']
      });
    } finally {
      delete globalThis.__df_sched_prefix_result;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('normalizes command paths and js extension in command registration and run', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sched-norm-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'PruneCommand.js'),
        `export default class PruneCommand {
          async handle() {
            globalThis.__df_sched_norm_ran = true;
          }
        }`
      );
      const s = makeScheduler(tmpDir, { logger: makeLogger(false) });
      s.command('console/commands/PruneCommand.js --all').every(1000);
      await s.run('PruneCommand');
      assert.equal(globalThis.__df_sched_norm_ran, true);

      globalThis.__df_sched_norm_ran = false;
      await s.run('./console/commands/PruneCommand.js');
      assert.equal(globalThis.__df_sched_norm_ran, true);

      globalThis.__df_sched_norm_ran = false;
      await s.run('PruneCommand.js');
      assert.equal(globalThis.__df_sched_norm_ran, true);
    } finally {
      delete globalThis.__df_sched_norm_ran;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('calculates calendar daily and weekly intervals preserving wall clock time', () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    s.command(() => {}).daily();
    s.command(() => {}).weekly();

    const dailyTask = schedulerOps(s).tasks()[0];
    const weeklyTask = schedulerOps(s).tasks()[1];

    const now = new Date(2026, 2, 29, 3, 30, 0).getTime();
    const nextDaily = computeNextRun(dailyTask, now);
    const nextDailyDate = new Date(nextDaily);
    assert.equal(nextDailyDate.getHours(), 3);
    assert.equal(nextDailyDate.getMinutes(), 30);
    assert.equal(nextDailyDate.getDate(), 30);

    const nextWeekly = computeNextRun(weeklyTask, now);
    const nextWeeklyDate = new Date(nextWeekly);
    assert.equal(nextWeeklyDate.getHours(), 3);
    assert.equal(nextWeeklyDate.getMinutes(), 30);
    assert.equal(nextWeeklyDate.getDate(), 5);
  });

  it('allows chaining task configuration methods after interval definition', () => {
    const s = makeScheduler(null, { logger: makeLogger(false) });
    const chain = s.command('foo').everyMinute().args(['--flag']);
    assert.equal(schedulerOps(s).tasks()[0].interval, 60 * 1000);
    assert.deepEqual(schedulerOps(s).tasks()[0].args, ['--flag']);
    assert.equal(typeof chain.every, 'function');
  });

  it('stop() waits for an in flight task instead of returning immediately', async () => {
    const entries = [];
    const logger = {
      debug: () => {},
      info: () => {},
      warn: (m) => entries.push(m),
      error: () => {}
    };
    const s = makeScheduler(null, { logger, persistStatus: false });

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let started = false;
    let finished = false;
    const fn = async () => {
      started = true;
      await gate;
      finished = true;
    };
    s.command(fn).every(5000);

    const runPromise = s.run(fn);
    assert.ok(await waitFor(() => started));

    let stopped = false;
    const stopPromise = s.stop(2000).then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(stopped, false, 'stop waits for the running task');
    assert.equal(finished, false);

    release();
    await runPromise;
    await stopPromise;
    assert.equal(stopped, true);
    assert.equal(finished, true);
  });

  it('stop() times out the drain instead of hanging on a stuck task', async () => {
    const warnings = [];
    const logger = {
      debug: () => {},
      info: () => {},
      warn: (m) => warnings.push(m),
      error: () => {}
    };
    const s = makeScheduler(null, { logger, persistStatus: false });
    const fn = async () => { await new Promise(() => {}); };
    s.command(fn).every(5000);

    const runPromise = s.run(fn);
    runPromise.catch(() => {});
    const start = Date.now();
    await s.stop(60);
    assert.ok(Date.now() - start < 2000, 'stop returns after the drain timeout');
    assert.ok(warnings.some((m) => /shutdown timed out/.test(m)));
  });
});