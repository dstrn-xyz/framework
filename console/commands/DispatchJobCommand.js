/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import util from 'util';
import { pathToFileURL } from 'url';
import Command from '../Command.js';
import { projectBasePath } from '../../core/support/BasePath.js';
import { resolveCodeFile, stripCodeExtension } from '../../core/support/InternalHelpers.js';
import { bootstrapJobWorker } from '../../core/queue/JobBootstrap.js';
import Request from '../../core/http/Request.js';
import RequestContext from '../../core/http/RequestContext.js';
import { initRequestJobContext } from '../../core/http/RequestState.js';
import { getActiveApp } from '../../core/support/RuntimeRegistry.js';
import Config from '../../core/support/Config.js';

export default class DispatchJobCommand extends Command {
  get signature() {
    return 'dispatch <job> {--payload= : json payload for the job handle method} {--tracking-id= : optional tracking correlation id}';
  }

  get description() {
    return 'dispatch a background job from the command line';
  }

  get group() {
    return 'commands';
  }

  async handle(args = []) {
    const { options, positional } = this.parseCommandArguments(args, { booleans: [] });
    const rawJobName = positional[0];

    if (!rawJobName) {
      this.error('missing job name');
      this.log('usage: dstrn dispatch ExampleJob [--payload \'{"key":"value"}\'] [--tracking-id=id]');
      return 1;
    }

    const base = projectBasePath();
    let cleanName = stripCodeExtension(rawJobName);
    cleanName = cleanName.replace(/^(\.?[\/\\])?jobs[\/\\]/, '');
    const jobsDir = path.resolve(base, 'jobs');
    const jobBase = path.resolve(jobsDir, cleanName);
    const jobPath = jobBase.startsWith(jobsDir + path.sep) ? resolveCodeFile(jobBase) : null;
    if (!jobPath) {
      this.error(`job file jobs/${cleanName} not found`);
      this.log(`looked for ${jobBase}.js and ${jobBase}.ts`);
      return 1;
    }

    let payload = {};
    const rawPayload = options.payload ?? null;

    if (rawPayload !== null) {
      if (typeof rawPayload !== 'string') {
        this.error('--payload must be valid json');
        return 1;
      }
      try {
        payload = JSON.parse(rawPayload);
      } catch (e) {
        this.error('--payload must be valid json');
        return 1;
      }
    }

    let cleanup = null;
    try {
      const ctx = await bootstrapJobWorker(base);
      cleanup = ctx.cleanup;
    } catch (err) {
      this.error(`failed to bootstrap job worker: ${err.message}`);
      return 1;
    }

    let JobClass;
    try {
      JobClass = (await import(pathToFileURL(jobPath).href)).default;
    } catch (err) {
      this.error(`failed to load job "${cleanName}": ${err.message}`);
      if (cleanup) { try { await cleanup(); } catch (e) { this.warn(`cleanup failed: ${e.message}`); } }
      return 1;
    }

    if (!JobClass) {
      this.error(`job "${cleanName}" has no default export`);
      if (cleanup) { try { await cleanup(); } catch (e) { this.warn(`cleanup failed: ${e.message}`); } }
      return 1;
    }

    const instance = new JobClass();
    if (typeof instance.handle !== 'function') {
      this.error(`job "${cleanName}" missing handle() method`);
      if (cleanup) { try { await cleanup(); } catch (e) { this.warn(`cleanup failed: ${e.message}`); } }
      return 1;
    }

    this.header(`dispatching ${cleanName}`);

    const trackingId = options['tracking-id'] || null;
    if (trackingId) {
      instance.trackingId = trackingId;
      instance.requestId = trackingId;
    }

    const start = Date.now();
    let result;

    const runHandle = async () => instance.handle(payload);
    const jobCtx = new Request(null, getActiveApp());
    initRequestJobContext(jobCtx, trackingId, false);
    try {
      result = await RequestContext.run(jobCtx, runHandle);
    } catch (err) {
      const ms = Date.now() - start;
      this.item(cleanName, 'error', { durationMs: ms });
      this.completionError('job failed', ms);
      if (Config.get('app.debug')) console.error(err);
      if (cleanup) {
        try { await cleanup(); } catch (e) { this.warn(`cleanup failed: ${e.message}`); }
      }
      return 1;
    }

    const ms = Date.now() - start;
    this.item(cleanName, 'ok', { durationMs: ms });
    this.completion('job dispatched', ms);
    if (result !== undefined) {
      try {
        this.log(JSON.stringify(result, null, 2));
      } catch {
        this.log(util.inspect(result, { depth: 4 }));
      }
      this.log('');
    }

    if (cleanup) {
      try { await cleanup(); } catch (e) { this.warn(`cleanup failed: ${e.message}`); }
    }
    return 0;
  }
}