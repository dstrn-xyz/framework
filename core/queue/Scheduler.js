/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import Command from '../../console/Command.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import { stripCodeExtension } from '../support/InternalHelpers.js';
import { computeNextRun } from './ScheduleMath.js';
import {
  statusFilePath,
  shouldPersistStatus,
  writeStatusSnapshot,
  writeStatusSnapshotAsync
} from './RuntimeStatus.js';
import { registerSchedulerState, getSchedulerState as schedulerState } from './SchedulerState.js';
import { positiveInt, resolveQueueConfig } from './QueueConfig.js';

export default class Scheduler {
  static #INTERVALS = {
    everyMinute: 60 * 1000,
    everyFiveMinutes: 5 * 60 * 1000,
    everyTenMinutes: 10 * 60 * 1000,
    everyFifteenMinutes: 15 * 60 * 1000,
    everyThirtyMinutes: 30 * 60 * 1000,
    hourly: 60 * 60 * 1000,
    daily: 24 * 60 * 60 * 1000,
    weekly: 7 * 24 * 60 * 60 * 1000,
  };

  static #MAX_INTERVAL_MS = 2147483647;

  static #normalizeCommandName(name) {
    if (typeof name !== 'string') return name;
    const clean = stripCodeExtension(name.trim());
    return clean.replace(/^(\.?[\/\\])?console[\/\\]commands[\/\\]/, '');
  }

  static #readonlyError(prop) {
    return DiagnosticError.readonly('scheduler', prop);
  }

  #app;
  #basePath;
  #logger;

  /** @returns {object|null} app instance passed to the constructor */
  get app() { return this.#app; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, app is read-only
   */
  set app(_) { throw Scheduler.#readonlyError('app'); }
  /** @returns {string} resolved application base path */
  get basePath() { return this.#basePath; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, basePath is read-only
   */
  set basePath(_) { throw Scheduler.#readonlyError('basePath'); }
  /** @returns {object} scheduler logger */
  get logger() { return this.#logger; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, logger is read-only
   */
  set logger(_) { throw Scheduler.#readonlyError('logger'); }

  /**
   * @param {App|null} [app=null]
   * @param {object} [options={}]
   * @param {string} [options.basePath]
   * @param {string} [options.commandsPath]
   * @param {Logger} [options.logger]
   */
  constructor(app = null, options = {}) {
    this.#app = app;
    const base = resolveBasePath([app?.basePath, options.basePath, Config.get('app.basePath')]);
    this.#basePath = base;
    registerSchedulerState(this, {
      tasks: [],
      timers: new Map(),
      inFlight: new Set(),
      shutdownTimeout: positiveInt(options.shutdownTimeout ?? resolveQueueConfig('shutdownTimeout'), 30000),
      stopped: false,
      started: false,
      commandsPath: options.commandsPath || path.join(base, 'console', 'commands'),
      persistEnabled: shouldPersistStatus(base, options.persistStatus),
      statusThrottleTimer: null,
      generation: 0
    });
    this.#logger = options.logger || app?.logger || console;
  }

  /**
   * schedule a task (command file or function)
   * @param {string|Function} task
   * @param {Array<string>} [args]
   */
  command(task, args = []) {
    const taskObj = {
      task,
      args: Array.isArray(args) ? args : (args ? [args] : []),
      interval: null,
      intervalKey: null,
      lastRun: null,
      nextRun: null,
      lastStatus: null,
      lastExitCode: null,
      lastDurationMs: null,
      lastError: null,
      running: false,
      timerArmed: false,
    };
    schedulerState(this).tasks.push(taskObj);

    const self = this;
    const chain = Object.fromEntries(
      Object.keys(Scheduler.#INTERVALS).map(k => [k, () => {
        self.#setInterval(taskObj, k);
        return chain;
      }])
    );
    chain.name = (str) => {
      taskObj.name = str;
      return chain;
    };
    chain.every = (ms) => {
      self.#setInterval(taskObj, null, ms);
      return chain;
    };
    chain.args = (args) => {
      taskObj.args = Array.isArray(args) ? args : [args];
      return chain;
    };
    return chain;
  }

  #setInterval(taskObj, key, customMs = null) {
    const ms = customMs !== null && customMs !== undefined ? customMs : Scheduler.#INTERVALS[key];
    // intervals above the signed 32 bit setTimeout ceiling are rejected because larger delays wrap and fire immediately
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0 || ms > Scheduler.#MAX_INTERVAL_MS) {
      throw new DiagnosticError(
        `scheduled interval must be between 1 and ${Scheduler.#MAX_INTERVAL_MS} milliseconds`,
        {
          for: 'interval',
          received: String(ms),
          expected: `number between 1 and ${Scheduler.#MAX_INTERVAL_MS}`,
          tip: 'use server cron with dstrn run for intervals exceeding 24 days'
        }
      );
    }
    taskObj.interval = ms;
    taskObj.intervalKey = key;
    taskObj.scheduleFn = async () => {
      if (schedulerState(this).stopped) return;
      try {
        await this.#track(this.#runTask(taskObj));
      } catch (err) {
        this.logger.error(`[scheduler] ${taskObj.task} caused unexpected error:`, err);
      }
    };
    if (schedulerState(this).started && !schedulerState(this).stopped) {
      this.#armTimer(taskObj);
    }
    return this;
  }

  #track(promise) {
    const state = schedulerState(this);
    if (!state.inFlight) state.inFlight = new Set();
    state.inFlight.add(promise);
    promise.then(
      () => { state.inFlight.delete(promise); },
      () => { state.inFlight.delete(promise); }
    );
    return promise;
  }

  async #runTask(taskObj) {
    // the timer that fired is consumed here so a skipped tick can rearm exactly once
    taskObj.timerArmed = false;
    schedulerState(this).timers.delete(taskObj);
    if (taskObj.running) {
      this.#scheduleNext(taskObj);
      return;
    }
    taskObj.running = true;
    taskObj.lastRun = Date.now();
    try {
      await this.#executeTaskWithLogging(taskObj);
    } catch {
    } finally {
      taskObj.running = false;
      this.#persistStatus(schedulerState(this).stopped, true);
      this.#scheduleNext(taskObj);
    }
  }

  async #executeTaskWithLogging(taskObj) {
    const taskName = typeof taskObj.task === 'string'
      ? taskObj.task
      : (taskObj.task?.name || '<function>');
    const startTime = Date.now();
    taskObj.lastStatus = 'running';
    this.logger.debug(`[scheduler] running scheduled task: ${taskName}`);
    this.#persistStatus(false, false);
    try {
      const result = await this.#executeTask(taskObj);
      const duration = Date.now() - startTime;
      taskObj.lastDurationMs = duration;
      taskObj.lastExitCode = typeof result === 'number' ? result : 0;
      taskObj.lastStatus = taskObj.lastExitCode === 0 ? 'ok' : 'error';
      taskObj.lastError = taskObj.lastExitCode === 0 ? null : `exited with code ${taskObj.lastExitCode}`;
      this.logger.debug(`[scheduler] scheduled task ${taskName} completed in ${duration}ms`);
    } catch (err) {
      const duration = Date.now() - startTime;
      taskObj.lastDurationMs = duration;
      taskObj.lastExitCode = 1;
      taskObj.lastStatus = 'error';
      taskObj.lastError = err?.message || String(err);
      this.logger.error(`[scheduler] scheduled task ${taskName} failed after ${duration}ms:`, err);
      throw err;
    }
  }

  async #executeTask(taskObj) {
    if (typeof taskObj.task === 'function') {
      await taskObj.task();
    } else {
      const parts = typeof taskObj.task === 'string' ? taskObj.task.trim().split(/\s+/) : [];
      const rawCmdName = parts[0] || '';
      const cmdName = Scheduler.#normalizeCommandName(rawCmdName);
      const explicitArgs = Array.isArray(taskObj.args) ? taskObj.args : [];
      // inline parts of the command string are preserved and explicit args are appended after them
      const cmdArgs = [...parts.slice(1), ...explicitArgs];
      const commandsDir = path.resolve(schedulerState(this).commandsPath);
      const resolveCommandFile = (file) => {
        const full = path.resolve(commandsDir, file);
        return full.startsWith(commandsDir + path.sep) && fs.existsSync(full) ? full : null;
      };
      const altName = cmdName.endsWith('Command') ? cmdName.slice(0, -7) : `${cmdName}Command`;
      // js candidates for both names come first so a stray ts file never blocks an existing js command
      const candidates = [
        `${cmdName}.js`, `${altName}.js`,
        `${cmdName}.ts`, `${altName}.ts`,
        `${cmdName}.mjs`, `${altName}.mjs`
      ];
      let cmdFile = null;
      for (const candidate of candidates) {
        cmdFile = resolveCommandFile(candidate);
        if (cmdFile) break;
      }
      if (!cmdFile) {
        throw new DiagnosticError(
          `command file "${cmdName}.js" not found`,
          {
            for: 'task',
            received: taskObj.task,
            expected: `command file "${cmdName}.js" or "${cmdName}.ts" in ${commandsDir}`,
            tip: `create console/commands/${cmdName}.js or console/commands/${cmdName}.ts with a default export class`
          }
        );
      }
      const CommandClass = (await import(pathToFileURL(cmdFile).href)).default;
      if (!CommandClass) {
        throw new DiagnosticError(
          `command "${cmdName}" has no default export`,
          {
            for: 'task',
            received: taskObj.task,
            expected: 'a default exported class',
            tip: `add "export default class ..." to ${cmdFile}`
          }
        );
      }
      const cmdInstance = new CommandClass();
      if (typeof cmdInstance.handle !== 'function') {
        throw new DiagnosticError(
          `command "${cmdName}" missing handle() method`,
          {
            for: 'handle',
            received: typeof cmdInstance.handle,
            expected: 'async handle() method on command class',
            tip: `add async handle() method to ${cmdName}.js`
          }
        );
      }
      const parsed = cmdInstance.parseCommandArguments?.(cmdArgs) ?? Command.prototype.parseCommandArguments.call(cmdInstance, cmdArgs);
      if ((!cmdInstance.options || Object.keys(cmdInstance.options).length === 0) && parsed?.options) {
        cmdInstance.options = parsed.options;
      }
      if ((!cmdInstance.arguments || cmdInstance.arguments.length === 0) && parsed?.positional) {
        cmdInstance.arguments = parsed.positional;
      }
      cmdInstance.rawArgs = cmdArgs;
      if (typeof cmdInstance.option !== 'function') {
        cmdInstance.option = Command.prototype.option.bind(cmdInstance);
      }
      if (typeof cmdInstance.hasOption !== 'function') {
        cmdInstance.hasOption = Command.prototype.hasOption.bind(cmdInstance);
      }
      if (typeof cmdInstance.argument !== 'function') {
        cmdInstance.argument = Command.prototype.argument.bind(cmdInstance);
      }
      return await cmdInstance.handle(cmdArgs, cmdInstance.options);
    }
  }

  /**
   * execute a single task once without arming the recurring scheduler
   * @param {object} taskObj
   */
  async #runOnce(taskObj) {
    if (taskObj.running) return false;
    taskObj.running = true;
    taskObj.lastRun = Date.now();
    try {
      await this.#executeTaskWithLogging(taskObj);
    } finally {
      taskObj.running = false;
      this.#persistStatus(schedulerState(this).stopped, true);
    }
    return true;
  }

  #armTimer(taskObj) {
    const now = Date.now();
    taskObj.nextRun = computeNextRun(taskObj, now);
    const existing = schedulerState(this).timers.get(taskObj);
    if (existing) clearTimeout(existing);
    const handle = setTimeout(taskObj.scheduleFn, taskObj.nextRun - now);
    if (typeof handle.unref === 'function') handle.unref();
    schedulerState(this).timers.set(taskObj, handle);
    taskObj.timerArmed = true;
  }

  #scheduleNext(taskObj) {
    if (schedulerState(this).stopped || !taskObj.interval) return;
    // a timer is already armed for this task, arming again would silently consume a slot
    if (taskObj.timerArmed) return;
    this.#armTimer(taskObj);
    this.#persistStatus(false, false);
  }

  /**
   * start the scheduler loop for all registered commands.
   */
  start() {
    if (schedulerState(this).started && !schedulerState(this).stopped) return;
    schedulerState(this).stopped = false;
    schedulerState(this).started = true;
    for (const task of schedulerState(this).tasks) {
      if (typeof task.scheduleFn !== 'function') {
        this.logger.warn(`[scheduler] task "${task.task}" has no interval, call .every()/.hourly() before start()`);
        continue;
      }
      this.#armTimer(task);
    }
    this.#persistStatus(false, true);
  }

  /**
   * cancel all pending timers and drain in flight tasks. idempotent.
   * @param {number} [shutdownTimeout=null] - graceful drain timeout in milliseconds
   */
  async stop(shutdownTimeout = null) {
    const state = schedulerState(this);
    state.stopped = true;
    state.started = false;
    for (const handle of state.timers.values()) {
      clearTimeout(handle);
    }
    state.timers.clear();
    for (const task of state.tasks) {
      task.timerArmed = false;
    }
    if (state.statusThrottleTimer) {
      clearTimeout(state.statusThrottleTimer);
      state.statusThrottleTimer = null;
    }
    this.#persistStatus(true, true);

    if (!state.inFlight || state.inFlight.size === 0) return;
    const timeout = positiveInt(shutdownTimeout ?? state.shutdownTimeout, 30000);
    let timer = null;
    try {
      const drained = (async () => {
        while (state.inFlight.size > 0) {
          await Promise.allSettled([...state.inFlight]);
        }
      })();
      await Promise.race([
        drained,
        new Promise((resolve) => { timer = setTimeout(resolve, timeout); })
      ]);
      if (state.inFlight.size > 0) {
        this.logger.warn(`[scheduler] shutdown timed out after ${timeout}ms with ${state.inFlight.size} task(s) still running`);
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (state.stopped) {
      this.#persistStatus(true, true);
    }
  }

  /**
   * derive a display identifier for a scheduled task
   * @param {object} taskObj - task record with name or task fields
   * @param {number} [index=null] - task index used to name anonymous functions
   * @returns {string} task name or a positional placeholder
   */
  static taskIdentifier(taskObj, index = null) {
    if (taskObj.name) return taskObj.name;
    if (typeof taskObj.task === 'string') return taskObj.task;
    if (taskObj.task?.name && taskObj.task.name !== 'anonymous') return taskObj.task.name;
    return index !== null ? `<function#${index + 1}>` : '<function>';
  }

  /**
   * format a task schedule as a display expression
   * @param {object} taskObj - task record with intervalKey or interval fields
   * @returns {string} cron-style key, every(ms) label, or unscheduled
   */
  static formatExpression(taskObj) {
    if (taskObj.intervalKey) return taskObj.intervalKey;
    if (taskObj.interval) return `every(${taskObj.interval}ms)`;
    return 'unscheduled';
  }

  /**
   * get a status row per scheduled task
   * @returns {Array<object>} task names, expressions, intervals and run state
   */
  getTasksStatus() {
    return schedulerState(this).tasks.map((t, idx) => ({
      name: Scheduler.taskIdentifier(t, idx),
      args: t.args,
      expression: Scheduler.formatExpression(t),
      intervalMs: t.interval,
      running: Boolean(t.running),
      lastRun: t.lastRun,
      nextRun: t.nextRun,
      lastStatus: t.lastStatus,
      lastExitCode: t.lastExitCode,
      lastDurationMs: t.lastDurationMs,
      lastError: t.lastError
    }));
  }

  #persistStatus(stopped = false, sync = false) {
    if (!schedulerState(this).persistEnabled) return;
    if (stopped || sync) {
      if (schedulerState(this).statusThrottleTimer) {
        clearTimeout(schedulerState(this).statusThrottleTimer);
        schedulerState(this).statusThrottleTimer = null;
      }
      this.#writeStatus(stopped, true);
      return;
    }
    if (schedulerState(this).statusThrottleTimer) return;
    schedulerState(this).statusThrottleTimer = setTimeout(() => {
      schedulerState(this).statusThrottleTimer = null;
      this.#writeStatus(false, false);
    }, 500);
    if (typeof schedulerState(this).statusThrottleTimer.unref === 'function') {
      schedulerState(this).statusThrottleTimer.unref();
    }
  }

  #writeStatus(stopped, sync) {
    const tasks = {};
    for (const entry of this.getTasksStatus()) {
      tasks[entry.name] = entry;
    }
    const target = statusFilePath(this.basePath, 'schedule-status.json');
    const payload = {
      pid: stopped ? null : process.pid,
      started: schedulerState(this).started && !schedulerState(this).stopped,
      stopped: Boolean(stopped || schedulerState(this).stopped),
      updatedAt: Date.now(),
      tasks
    };
    if (sync || stopped) {
      // sync writes supersede any async write still in flight
      schedulerState(this).generation++;
      writeStatusSnapshot(target, payload);
      return;
    }
    const generation = schedulerState(this).generation;
    return writeStatusSnapshotAsync(target, payload, () => schedulerState(this).generation === generation).catch(() => {});
  }

  /**
   * immediately execute a scheduled task by name once.
   * does not arm the recurring scheduler.
   * @param {string} taskIdentifier - name of the task to run
   * @returns {Promise<boolean>} resolves true when the task executed and false when skipped because the task was already running
   */
  async run(taskIdentifier) {
    const cleanTarget = Scheduler.#normalizeCommandName(taskIdentifier);

    const task = schedulerState(this).tasks.find(t => {
      if (t.task === taskIdentifier || t.task === cleanTarget) return true;
      if (typeof t.task !== 'string') return false;
      const first = t.task.trim().split(/\s+/)[0];
      const cleanFirst = Scheduler.#normalizeCommandName(first);
      return first === taskIdentifier || cleanFirst === cleanTarget;
    });
    if (!task) {
      const registered = schedulerState(this).tasks.map(t => typeof t.task === 'string' ? t.task : '<function>').join(', ');
      throw new DiagnosticError(
        `scheduled task not found: ${taskIdentifier}`,
        {
          for: 'taskIdentifier',
          received: taskIdentifier,
          expected: registered ? `one of: ${registered}` : 'a registered scheduled task',
          tip: 'register task in console/Schedule.js before calling run()'
        }
      );
    }
    return this.#track(this.#runOnce(task));
  }
}