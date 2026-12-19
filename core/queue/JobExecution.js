/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import { pathToFileURL } from 'url';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Request from '../http/Request.js';
import RequestContext from '../http/RequestContext.js';
import { initRequestJobContext } from '../http/RequestState.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';
import { resolveCodeFile, stripCodeExtension } from '../support/InternalHelpers.js';
import { positiveInt } from './QueueConfig.js';

let MailerClass = null;

export async function loadJobClass(cwd, jobName) {
  const jobsDir = path.resolve(cwd, 'jobs');
  const jobBase = path.resolve(jobsDir, stripCodeExtension(jobName));
  const jobPath = jobBase.startsWith(jobsDir + path.sep) ? resolveCodeFile(jobBase) : null;
  if (!jobPath) {
    throw new DiagnosticError(
      'job file not found',
      {
        for: 'jobName',
        received: jobName,
        expected: `a class file at ${path.join(jobsDir, '<name>.js')} or ${path.join(jobsDir, '<name>.ts')}`,
        tip: `looked for ${jobBase}.js and ${jobBase}.ts; create jobs/${jobName}.js or jobs/${jobName}.ts with a default export`
      }
    );
  }

  const JobClass = (await import(pathToFileURL(jobPath).href)).default;
  if (!JobClass) {
    throw new DiagnosticError(
      `job "${jobName}" has no default export`,
      {
        for: 'jobName',
        received: jobName,
        expected: 'a default exported class',
        tip: `add "export default class ${jobName}" (or matching name) to ${jobPath}`
      }
    );
  }
  return JobClass;
}

export function extractJobConfig(jobInstance, options = {}, timeoutFallback = 0) {
  const classTries = jobInstance?.tries ?? jobInstance?.constructor?.tries ?? jobInstance?.retry ?? jobInstance?.constructor?.retry;
  const classBackoff = jobInstance?.backoff ?? jobInstance?.constructor?.backoff;
  const rawTimeout = options?.timeout ?? jobInstance?.timeout ?? jobInstance?.constructor?.timeout;
  const maxTries = positiveInt(options?.retry ?? options?.tries ?? classTries, 1);
  const timeoutMs = positiveInt(rawTimeout, positiveInt(timeoutFallback, 0));
  return {
    maxTries,
    tries: maxTries,
    backoff: positiveInt(options?.backoff ?? classBackoff, 1000),
    timeoutMs,
    timeout: timeoutMs
  };
}

export async function withJobTimeout(jobName, timeoutMs, runHandler) {
  if (!(timeoutMs > 0)) {
    return runHandler();
  }
  const handlePromise = (async () => runHandler())();
  let timeoutId;
  let timedOut = false;
  try {
    return await Promise.race([
      handlePromise,
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          const timeoutError = new Error(`job "${jobName}" timed out after ${timeoutMs}ms`);
          timeoutError.isJobTimeout = true;
          reject(timeoutError);
        }, timeoutMs);
        if (timeoutId.unref) timeoutId.unref();
      })
    ]);
  } catch (err) {
    // the raced handler keeps running after a timeout, so its late rejection must not surface as unhandled
    if (timedOut) handlePromise.catch(() => {});
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export function createJobRequest(app, options = {}) {
  const jobCtx = new Request(null, app || getActiveApp());
  initRequestJobContext(jobCtx, options?.trackingId || null, Boolean(options?.log));
  return jobCtx;
}

export async function runSendMailJob(app, payload, options = {}) {
  if (!MailerClass) {
    MailerClass = (await import('../mail/Mailer.js')).default;
  }
  const activeApp = app || getActiveApp();
  const timeoutMs = positiveInt(options?.timeout, 0);
  await RequestContext.run(createJobRequest(activeApp, options), () =>
    withJobTimeout('SendMailJob', timeoutMs, () => MailerClass.handleQueuedMail(activeApp, payload)));
}
