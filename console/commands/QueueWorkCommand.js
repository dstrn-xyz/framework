/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../Command.js';
import { projectBasePath } from '../../core/support/BasePath.js';
import DatabaseQueueDriver, { SYM_RESERVE_JOB, SYM_RUN_RESERVED_JOB_ASYNC } from '../../core/queue/drivers/DatabaseQueueDriver.js';

export default class QueueWorkCommand extends Command {
  // once mode outcomes: ran-ok exits 0, requeued and ran-failed exit 1 with distinct reports (the job is preserved when requeued)
  static onceExitCode(outcome) {
    return outcome === true ? 0 : 1;
  }

  get signature() {
    return 'queue:work {--queue= : queue name to process} {--driver= : queue driver to use} {--once : process one job and exit}';
  }

  get description() {
    return 'start processing background queue jobs as a daemon';
  }

  get group() {
    return 'commands';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['once'] });
    const base = projectBasePath();
    const driver = typeof options.driver === 'string' ? options.driver : null;
    const once = Boolean(options.once);

    let app = null;
    try {
      const { default: App } = await import('../../core/App.js');
      app = new App({
        basePath: base,
        enableWatcher: false,
        enableQueue: true
      });
      await app.boot();
    } catch (err) {
      this.error(`failed to initialize application: ${err.message}`);
      return 1;
    }

    const queueInstance = app.queue;
    if (!queueInstance) {
      this.error('queue subsystem is not enabled');
      await app.close();
      return 1;
    }

    const resolvedDriverName = driver || queueInstance.driverName;
    let activeDriver;
    try {
      activeDriver = queueInstance.driver(driver);
    } catch (err) {
      this.error(err.message);
      await app.close();
      return 1;
    }

    if (resolvedDriverName === 'sync' || resolvedDriverName === 'memory' || typeof activeDriver.start !== 'function') {
      this.error(`queue driver "${resolvedDriverName}" does not support background worker processing`);
      this.log('set QUEUE_DRIVER=database in .env or specify --driver=database');
      await app.close();
      return 1;
    }

    if (options.queue) {
      activeDriver.queueName = options.queue;
    }
    const resolvedQueueName = options.queue || activeDriver.queueName || 'default';

    this.header(`queue worker started (${resolvedDriverName}:${resolvedQueueName})`);

    const cleanup = async () => {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      if (!once) {
        this.log('stopping queue worker');
      }
      await queueInstance.close();
      await app.close();
    };

    let stopping = false;
    const onSignal = async () => {
      if (stopping) {
        process.exit(1);
      }
      stopping = true;
      await cleanup();
      process.exit(0);
    };

    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    if (once) {
      if (typeof activeDriver.ensureTable === 'function') {
        await activeDriver.ensureTable();
      }
      if (activeDriver instanceof DatabaseQueueDriver) {
        const job = await activeDriver[SYM_RESERVE_JOB]();
        if (job) {
          let jobName = 'unknown';
          try {
            const parsed = JSON.parse(job.payload);
            jobName = parsed.jobName || 'unknown';
          } catch {}
          const start = Date.now();
          const outcome = await activeDriver[SYM_RUN_RESERVED_JOB_ASYNC](job);
          const duration = Date.now() - start;
          if (outcome === true) {
            this.item(jobName, 'ok', { durationMs: duration });
            this.completion('processed 1 job', duration);
            await cleanup();
            return QueueWorkCommand.onceExitCode(outcome);
          }
          if (outcome === 'requeued') {
            this.item(jobName, 'warn', { durationMs: duration });
            this.completionError('job requeued: worker unavailable, job preserved', duration);
            await cleanup();
            return QueueWorkCommand.onceExitCode(outcome);
          }
          if (outcome === 'rescheduled') {
            this.item(jobName, 'warn', { durationMs: duration });
            this.completionError('job failed, rescheduled for retry', duration);
            await cleanup();
            return QueueWorkCommand.onceExitCode(outcome);
          }
          this.item(jobName, 'error', { durationMs: duration });
          this.completionError('job failed', duration);
          await cleanup();
          return QueueWorkCommand.onceExitCode(outcome);
        } else {
          this.log('no jobs available on queue');
        }
      } else {
        this.log('driver does not support single job reservation');
      }
      await cleanup();
      return 0;
    }

    activeDriver.on('job:completed', ({ job, duration }) => {
      this.item(job.jobName, 'ok', { durationMs: duration });
    });
    activeDriver.on('job:retry', ({ job, attempt, delay }) => {
      this.item(job.jobName, 'pending', { tag: `retry ${attempt} in ${delay}ms` });
    });
    activeDriver.on('job:failed', ({ job }) => {
      this.item(job.jobName, 'error');
    });

    if (typeof activeDriver.start === 'function') {
      activeDriver.start();
    }

    return new Promise(() => {});
  }
}