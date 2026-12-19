/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { resolveQueueConfig } from './QueueConfig.js';
import { resolveJobDispatchOptions } from './DispatchContext.js';
import { getBoundMethod } from '../support/RuntimeRegistry.js';
import { getRequestCold } from '../http/RequestState.js';
import QueueDriver from './drivers/QueueDriver.js';
import MemoryQueueDriver from './drivers/MemoryQueueDriver.js';
import SyncQueueDriver from './drivers/SyncQueueDriver.js';
import DatabaseQueueDriver from './drivers/DatabaseQueueDriver.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

export default class Queue extends QueueDriver {
  #drivers;

  /**
   * create a queue facade delegating to the configured driver instance
   * @param {object} [app=null] - app instance owning the queue
   * @param {object} [options={}] - queue options, driver name taken from options.driver or config
   */
  constructor(app = null, options = {}) {
    super(app, options);
    this.driverName = options.driver || resolveQueueConfig('driver', 'memory');
    const drivers = new Map();
    this.#drivers = drivers;

    return new Proxy(this, {
      get(target, prop, receiver) {
        if (prop in target || typeof prop === 'symbol') {
          const val = Reflect.get(target, prop, target);
          if (typeof val === 'function' && typeof prop === 'string') {
            return getBoundMethod(target, prop, val);
          }
          return val;
        }
        const d = target.driver();
        if (d && (prop in d || d[prop] !== undefined)) {
          const val = d[prop];
          if (typeof val === 'function') {
            return getBoundMethod(d, prop, val);
          }
          return val;
        }
        return undefined;
      },
      set(target, prop, value, receiver) {
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return Reflect.set(target, prop, value, receiver);
        }
        const d = target.driver();
        if (d) {
          d[prop] = value;
          return true;
        }
        return Reflect.set(target, prop, value, receiver);
      },
      has(target, prop) {
        if (prop in target || typeof prop === 'symbol') {
          return true;
        }
        const d = target.driver();
        return d ? (prop in d || d[prop] !== undefined) : false;
      }
    });
  }

  /**
   * initialize the active driver
   * @returns {*} driver init result, or the driver itself when it defines no init
   */
  init() {
    const d = this.driver();
    return typeof d.init === 'function' ? d.init() : d;
  }

  /**
   * start the active driver
   * @returns {*} driver start result, or the driver itself when it defines no start
   */
  start() {
    const d = this.driver();
    return typeof d.start === 'function' ? d.start() : d;
  }

  /**
   * get a status snapshot from the active driver or a stopped fallback
   * @returns {object} driver status snapshot with pid, driver, running and updatedAt
   */
  getStatusSnapshot() {
    const d = this.driver();
    if (typeof d?.getStatusSnapshot === 'function') {
      return d.getStatusSnapshot();
    }
    return {
      pid: process.pid,
      driver: this.driverName,
      running: false,
      updatedAt: Date.now()
    };
  }

  /**
   * get the driver instance for a name, creating and wiring it on first use
   * @param {string} [name=null] - driver name, the configured driver when omitted
   * @returns {object} queue driver instance
   * @throws {DiagnosticError} when the driver name is unsupported
   */
  driver(name = null) {
    const selected = name || this.driverName;
    if (this.#drivers.has(selected)) {
      return this.#drivers.get(selected);
    }

    let instance;
    if (selected === 'memory') {
      instance = new MemoryQueueDriver(this.app, { ...this.options, logger: this.logger });
    } else if (selected === 'sync') {
      instance = new SyncQueueDriver(this.app, { ...this.options, logger: this.logger });
    } else if (selected === 'database') {
      instance = new DatabaseQueueDriver(this.app, { ...this.options, logger: this.logger });
    } else {
      throw new DiagnosticError(`unsupported queue driver "${selected}"`, {
        for: 'queue.driver',
        received: selected,
        expected: 'one of: sync, memory, database',
        tip: 'set QUEUE_DRIVER to sync, memory, or database'
      });
    }

    instance.on('job:failed', (data) => this.emit('job:failed', data));
    instance.on('job:completed', (data) => this.emit('job:completed', data));
    instance.on('job:retry', (data) => this.emit('job:retry', data));
    instance.on('error', (err) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
    });
    this.#drivers.set(selected, instance);
    return instance;
  }

  /**
   * dispatch a job through the active driver, recording it on the current request when tracking
   * @param {string} jobName - name of the job to dispatch
   * @param {object} [payload={}] - job payload
   * @param {object} [options={}] - dispatch options, merged with request dispatch context
   * @returns {*} result of the driver dispatch call
   */
  dispatch(jobName, payload = {}, options = {}) {
    const { options: mergedOptions, trackingId, req } = resolveJobDispatchOptions(options);
    const trackingJobs = req ? getRequestCold(req)?.trackingJobs : null;

    let entry = null;
    if (trackingJobs) {
      entry = {
        name: jobName,
        payload,
        options: mergedOptions || options,
        trackingId,
        dispatchedAt: Date.now()
      };
      trackingJobs.push(entry);
    }

    const rollback = () => {
      if (!entry) return;
      const index = trackingJobs.lastIndexOf(entry);
      if (index !== -1) trackingJobs.splice(index, 1);
    };

    try {
      const result = this.driver().dispatch(jobName, payload, mergedOptions || options);
      if (result && typeof result.then === 'function') {
        return Promise.resolve(result).then((value) => {
          if (value === false) rollback();
          return value;
        }, (err) => {
          rollback();
          throw err;
        });
      }
      if (result === false) rollback();
      return result;
    } catch (err) {
      rollback();
      throw err;
    }
  }

  /**
   * close the active driver, or every created driver when more than one exists
   * @param {number} [shutdownTimeout=null] - graceful shutdown timeout in milliseconds
   * @returns {Promise<*>|*} driver close result, or a promise of all results
   */
  close(shutdownTimeout = null) {
    const d = this.driver();
    if (this.#drivers.size <= 1) {
      return d.close(shutdownTimeout);
    }
    const promises = Array.from(this.#drivers.values()).map((drv) => drv.close(shutdownTimeout));
    return Promise.all(promises);
  }
}