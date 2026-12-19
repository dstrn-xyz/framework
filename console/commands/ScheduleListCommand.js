/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Command from '../Command.js';
import { projectBasePath } from '../../core/support/BasePath.js';
import Scheduler from '../../core/queue/Scheduler.js';
import {
  statusFilePath,
  readStatusSnapshot,
  isPidAlive
} from '../../core/queue/RuntimeStatus.js';

export default class ScheduleListCommand extends Command {
  static #formatIsoOrDash(ts) {
    if (!ts) return '-';
    return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
  }

  static #formatExitStatus(entry) {
    if (!entry || !entry.lastStatus) return 'pending';
    if (entry.lastStatus === 'running') return 'running';
    if (entry.lastStatus === 'ok') {
      const dur = entry.lastDurationMs !== null && entry.lastDurationMs !== undefined ? ` (${entry.lastDurationMs}ms)` : '';
      return `ok (0)${dur}`;
    }
    const code = entry.lastExitCode !== null && entry.lastExitCode !== undefined ? entry.lastExitCode : 1;
    return `error (${code})`;
  }
  get signature() {
    return 'schedule:list {--json : output as json}';
  }

  get description() {
    return 'list registered scheduled tasks, intervals, next runs, and last exit statuses';
  }

  get group() {
    return 'commands';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['json'] });
    const isJson = Boolean(options.json);
    const base = projectBasePath();
    const scheduleFile = path.join(base, 'console', 'Schedule.js');

    if (!fs.existsSync(scheduleFile)) {
      const empty = { pid: null, active: false, tasks: [] };
      if (isJson) {
        console.log(JSON.stringify(empty, null, 2));
      } else {
        this.completion('no console/Schedule.js file found');
      }
      return 0;
    }

    const scheduler = new Scheduler(null, { basePath: base, persistStatus: false });
    try {
      const mod = await import(pathToFileURL(scheduleFile).href + `?update=${Date.now()}`);
      const scheduleDef = mod.default;
      if (typeof scheduleDef !== 'function') {
        throw new Error('console/Schedule.js must export a default function');
      }
      scheduleDef(scheduler);
    } catch (err) {
      if (isJson) {
        console.log(JSON.stringify({ error: err?.message || String(err) }, null, 2));
      } else {
        this.error(`failed to load schedule: ${err?.message || String(err)}`);
      }
      return 1;
    }

    const scheduleStatusPath = statusFilePath(base, 'schedule-status.json');
    const persisted = readStatusSnapshot(scheduleStatusPath);
    if (!persisted && fs.existsSync(scheduleStatusPath)) {
      this.warn('schedule status file unreadable, scheduler status may be stale');
    }
    const active = Boolean(persisted?.started === true && persisted?.pid && isPidAlive(persisted.pid));
    const persistedTasks = persisted?.tasks || {};
    const now = Date.now();

    const tasks = scheduler.getTasksStatus().map((task) => {
      const saved = persistedTasks[task.name];
      const lastRun = saved?.lastRun ?? task.lastRun;
      let nextRun = saved?.nextRun ?? task.nextRun;
      if (!nextRun && task.intervalMs) {
        nextRun = (lastRun || now) + task.intervalMs;
      }
      return {
        ...task,
        lastRun,
        nextRun,
        running: active ? Boolean(saved?.running) : false,
        lastStatus: saved?.lastStatus ?? task.lastStatus,
        lastExitCode: saved?.lastExitCode ?? task.lastExitCode,
        lastDurationMs: saved?.lastDurationMs ?? task.lastDurationMs,
        lastError: saved?.lastError ?? task.lastError
      };
    });

    const report = {
      pid: active ? persisted.pid : null,
      active,
      tasks
    };

    if (isJson) {
      console.log(JSON.stringify(report, null, 2));
      return 0;
    }

    if (tasks.length === 0) {
      this.completion('no scheduled tasks registered');
      return 0;
    }

    this.header(`scheduled tasks (${active ? `running pid ${persisted.pid}` : 'scheduler offline'})`);
    const rows = tasks.map(t => [
      t.name,
      t.expression,
      ScheduleListCommand.#formatIsoOrDash(t.nextRun),
      ScheduleListCommand.#formatIsoOrDash(t.lastRun),
      ScheduleListCommand.#formatExitStatus(t)
    ]);
    this.log(this.table(['task', 'interval', 'next run', 'last run', 'last status'], rows));
    this.completion(`${tasks.length} task${tasks.length === 1 ? '' : 's'} registered`);
    return 0;
  }
}
