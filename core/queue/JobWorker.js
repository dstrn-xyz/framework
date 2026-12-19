/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { workerData, parentPort } from 'worker_threads';
import { bootstrapJobWorker } from './JobBootstrap.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import RequestContext from '../http/RequestContext.js';
import { resolveBasePath } from '../support/BasePath.js';
import { loadJobClass, extractJobConfig, withJobTimeout, createJobRequest, runSendMailJob } from './JobExecution.js';

class JobWorker {
  static #cleanup = null;
  static #cwd = resolveBasePath([workerData?.cwd]);

  static async #executeJob(jobName, payload, options = {}) {
    const startTime = Date.now();
    const trackingId = options?.trackingId || null;

    let jobInstance = null;
    try {
      if (jobName === 'SendMailJob') {
        // the parent pool owns the mail timeout and terminates this worker on expiry, an internal race would report failure while the send continued detached
        await runSendMailJob(null, payload, { ...options, timeout: undefined });
        parentPort.postMessage({
          success: true,
          jobName,
          duration: Date.now() - startTime
        });
        return;
      }

    const JobClass = await loadJobClass(JobWorker.#cwd, jobName);
    jobInstance = new JobClass();
    if (typeof jobInstance.handle !== 'function') {
      throw new DiagnosticError(
        `job "${jobName}" missing handle() method`,
        {
          for: 'handle',
          received: typeof jobInstance.handle,
          expected: 'async handle(payload) method on the default exported class',
          tip: `add "async handle(payload) { ... }" to jobs/${jobName}.js`
        }
      );
    }

    if (trackingId) {
      jobInstance.trackingId = trackingId;
      jobInstance.requestId = trackingId;
    }

    const jobConfig = extractJobConfig(jobInstance, options);
    await RequestContext.run(createJobRequest(null, options), () =>
      withJobTimeout(jobName, jobConfig.timeoutMs, () => jobInstance.handle(payload)));

    parentPort.postMessage({
      success: true,
      jobName,
      duration: Date.now() - startTime
    });
  } catch (err) {
    const isObj = err && typeof err === 'object';
    let message;
    if (isObj) {
      if (typeof err.message === 'string' && err.message.length > 0) {
        message = err.message;
      } else {
        try {
          message = JSON.stringify(err);
        } catch {
          message = String(err);
        }
      }
    } else {
      message = String(err);
    }
    const stack = isObj ? (err.stack || null) : null;
    const name = isObj ? (err.name || 'Error') : 'Error';

    const extracted = extractJobConfig(jobInstance, options);
    const jobConfig = { tries: extracted.tries, timeout: extracted.timeout, backoff: extracted.backoff };
    const isTimeout = err?.isJobTimeout === true;

    parentPort.postMessage({
      success: false,
      jobName,
      duration: Date.now() - startTime,
      jobConfig,
      isTimeout,
      error: {
        message,
        stack,
        name
      }
    });
    }
  }

  static async start() {
    try {
      const ctx = await bootstrapJobWorker(JobWorker.#cwd);
      JobWorker.#cleanup = ctx.cleanup;
      parentPort.postMessage({ type: 'ready' });
    } catch (err) {
      console.error(`[job] bootstrap failed: ${err.stack || err.message}`);
      process.exit(1);
    }

    let isExecuting = false;
    let isDraining = false;

    const exitWorker = async () => {
      if (JobWorker.#cleanup) {
        try {
          await JobWorker.#cleanup();
        } catch (e) {
          console.error(`[job] cleanup failed: ${e.stack || e.message}`);
        }
      }
      process.exit(0);
    };

    parentPort.on('message', async (msg) => {
      if (!msg) return;
      if (msg.action === 'run') {
        isExecuting = true;
        try {
          await JobWorker.#executeJob(msg.jobName, msg.payload, msg.options);
        } finally {
          isExecuting = false;
          if (isDraining) {
            await exitWorker();
          }
        }
      } else if (msg.action === 'drain') {
        isDraining = true;
        if (!isExecuting) {
          await exitWorker();
        }
      }
    });
  }
}

JobWorker.start();