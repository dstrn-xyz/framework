/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { EventEmitter } from 'events';
import Config from '../../support/Config.js';
import { resolveBasePath } from '../../support/BasePath.js';
import {
  statusFilePath,
  shouldPersistStatus,
  writeStatusSnapshot,
  writeStatusSnapshotAsync
} from '../RuntimeStatus.js';

import { installState } from '../../support/StateRecord.js';
import DiagnosticError from '../../diagnostics/DiagnosticError.js';

export const SYM_DRIVER_STATUS_META = Symbol('driverStatusMeta');

/**
 * persist a driver status snapshot when the driver opted into status files
 * @param {object} driver - queue driver carrying status metadata
 * @param {object} snapshot - status snapshot to persist
 * @param {boolean} [sync=false] - write synchronously instead of in the background
 */
export function writeDriverStatus(driver, snapshot, sync = false) {
  const meta = driver && typeof driver === 'object' ? driver[SYM_DRIVER_STATUS_META] : null;
  if (!meta?.enabled || !meta.basePath) return;
  const target = statusFilePath(meta.basePath, 'queue-status.json');
  if (sync) {
    // sync writes bump the generation so an async snapshot already in flight drops itself instead of overwriting this one
    meta.generation = (meta.generation || 0) + 1;
    writeStatusSnapshot(target, snapshot);
  } else {
    const generation = meta.generation || 0;
    writeStatusSnapshotAsync(target, snapshot, () => meta.generation === generation).catch(() => {});
  }
}

export function emitDriverEvent(driver, event, payload, jobName) {
  try {
    driver.emit(event, payload);
  } catch (err) {
    driver.logger.error(`[job] [${jobName}] error in ${event} listener: ${err?.message ?? String(err)}`);
  }
}

export default class QueueDriver extends EventEmitter {
  #app;
  #options;
  #logger;

  /**
   * @param {object} [app=null] - app instance owning the driver
   * @param {object} [options={}] - driver options, logger taken from options or the app
   */
  constructor(app = null, options = {}) {
    super();
    this.#app = app;
    this.#options = options;
    this.#logger = options.logger || app?.logger || console;
    const base = resolveBasePath([app?.basePath, options.basePath, Config.get('app.basePath')], null);
    installState(this, SYM_DRIVER_STATUS_META, {
      basePath: base || null,
      enabled: shouldPersistStatus(base, options.persistStatus),
      generation: 0
    });
  }

  /** @returns {object|null} app instance passed to the constructor */
  get app() { return this.#app; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, app is read-only
   */
  set app(_) { throw DiagnosticError.readonly('queue driver', 'app'); }
  /** @returns {object} options passed to the constructor */
  get options() { return this.#options; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, options is read-only
   */
  set options(_) { throw DiagnosticError.readonly('queue driver', 'options'); }
  /** @returns {object} driver logger */
  get logger() { return this.#logger; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, logger is read-only
   */
  set logger(_) { throw DiagnosticError.readonly('queue driver', 'logger'); }

  /**
   * dispatch a job, implemented by concrete drivers
   * @param {string} jobName - name of the job to dispatch
   * @param {object} [payload={}] - job payload
   * @param {object} [options={}] - dispatch options
   * @throws {Error} always in the base class, drivers must override
   */
  dispatch(jobName, payload = {}, options = {}) {
    throw new Error('dispatch() must be implemented by queue driver');
  }

  /** @returns {Promise<QueueDriver>} resolves to this driver */
  init() {
    return Promise.resolve(this);
  }

  /** @returns {QueueDriver} this driver */
  start() {
    return this;
  }

  /**
   * close the driver
   * @param {number} [shutdownTimeout=null] - graceful shutdown timeout in milliseconds
   * @returns {Promise<void>} resolves when closed
   */
  close(shutdownTimeout = null) {
    return Promise.resolve();
  }
}