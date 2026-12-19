/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import QueueDriver, { emitDriverEvent } from './QueueDriver.js';
import DiagnosticError from '../../diagnostics/DiagnosticError.js';
import RequestContext from '../../http/RequestContext.js';
import { resolveBasePath } from '../../support/BasePath.js';
import { delayToMs, positiveInt, resolveQueueConfig } from '../QueueConfig.js';
import { loadJobClass, extractJobConfig, withJobTimeout, createJobRequest, runSendMailJob } from '../JobExecution.js';

function wait(ms) {
  // the timer stays ref'd because dispatch is awaited directly and an unref'd wait would let the process exit mid job
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export default class SyncQueueDriver extends QueueDriver {
  #closed;

  constructor(app = null, options = {}) {
    super(app, options);
    this.#closed = false;
    this.defaultTimeout = positiveInt(options.timeout ?? resolveQueueConfig('timeout'), 60000);
  }

  dispatch(jobName, payload = {}, options = {}) {
    if (this.#closed) return false;
    return this.#execute(jobName, payload, options, 1);
  }

  async #execute(jobName, payload, options, attempt) {
    const startTime = Date.now();
    const fallbackConfig = extractJobConfig(null, options, this.defaultTimeout);
    // retry config resolves once from the first class instance so class level tries and backoff apply like the worker drivers
    let resolved = null;
    const delayMs = delayToMs(options.delay);
    if (delayMs > 0) await wait(delayMs);

    for (let currentAttempt = attempt; ; currentAttempt++) {
      if (this.#closed) return false;
      let succeeded = false;
      try {
        if (jobName === 'SendMailJob') {
          if (!resolved) {
            resolved = extractJobConfig(null, options, this.defaultTimeout);
          }
          await runSendMailJob(this.app, payload, { ...options, timeout: resolved.timeoutMs });
          succeeded = true;
        } else {
          const cwd = resolveBasePath([this.app?.basePath]);
          const JobClass = await loadJobClass(cwd, jobName);
          const jobInstance = new JobClass();
          if (!resolved) {
            resolved = extractJobConfig(jobInstance, options, this.defaultTimeout);
          }
          if (typeof jobInstance.handle !== 'function') {
            throw new DiagnosticError(`job "${jobName}" missing handle() method`, {
              for: 'handle',
              received: 'undefined',
              expected: 'handle(payload) method',
              tip: `define async handle(payload) in jobs/${jobName}.js`
            });
          }

          const trackingId = options.trackingId || null;
          if (trackingId) {
            jobInstance.trackingId = trackingId;
            jobInstance.requestId = trackingId;
          }

          await RequestContext.run(createJobRequest(this.app, options), () =>
            withJobTimeout(jobName, resolved.timeoutMs, () => jobInstance.handle(payload)));
          succeeded = true;
        }
      } catch (err) {
        const maxTries = resolved?.maxTries ?? fallbackConfig.maxTries;
        // a timed out mail send keeps running detached, so retrying it would deliver a second copy
        const mailTimedOut = jobName === 'SendMailJob' && err?.isJobTimeout === true;
        if (currentAttempt < maxTries && !this.#closed && !mailTimedOut) {
          const backoff = resolved?.backoff ?? fallbackConfig.backoff;
          const delay = Math.min(backoff * Math.pow(2, currentAttempt - 1), 2147483647);
          emitDriverEvent(this, 'job:retry', {
            job: { jobName, payload, options },
            error: err,
            attempt: currentAttempt,
            delay
          }, jobName);
          if (delay > 0) await wait(delay);
          continue;
        }

        this.logger.error(`[job] [${jobName}] sync execution failed permanently: ${err?.message ?? String(err)}`);
        emitDriverEvent(this, 'job:failed', {
          job: { jobName, payload, options },
          error: err,
          attempts: currentAttempt
        }, jobName);
        return false;
      }

      // lifecycle emits run after the execution try so a throwing listener can never re execute a finished job
      if (succeeded) {
        emitDriverEvent(this, 'job:completed', {
          job: { jobName, payload, options },
          duration: Date.now() - startTime
        }, jobName);
        return true;
      }
    }
  }

  close() {
    this.#closed = true;
    return Promise.resolve();
  }
}
