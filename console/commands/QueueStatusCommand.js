/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import Command from '../Command.js';
import { resolveQueueConfig, nonNegativeInt } from '../../core/queue/QueueConfig.js';
import { projectBasePath } from '../../core/support/BasePath.js';
import Database from '../../core/database/Database.js';
import {
  statusFilePath,
  readStatusSnapshot,
  isPidAlive
} from '../../core/queue/RuntimeStatus.js';

export default class QueueStatusCommand extends Command {
  static #formatMs(ms) {
    if (ms === null || ms === undefined) return '-';
    if (ms < 1000) return `${ms}ms`;
    const sec = Math.round(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    const rem = sec % 60;
    return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
  }
  get signature() {
    return 'queue:status {--queue= : filter by queue name} {--driver= : queue driver to inspect} {--json : output as json}';
  }

  get description() {
    return 'display queue worker pool health, pending jobs, failures, and retry backoffs';
  }

  get group() {
    return 'commands';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['json'] });
    const isJson = Boolean(options.json);
    const base = projectBasePath();
    const driver = typeof options.driver === 'string' && options.driver.trim()
      ? options.driver.trim()
      : resolveQueueConfig('driver', 'memory');
    const queueFilter = typeof options.queue === 'string' && options.queue.trim()
      ? options.queue.trim()
      : null;

    const queueStatusPath = statusFilePath(base, 'queue-status.json');
    const workerSnapshot = readStatusSnapshot(queueStatusPath);
    if (!workerSnapshot && fs.existsSync(queueStatusPath)) {
      this.warn('queue status file unreadable, worker status may be stale');
    }
    const workerAlive = Boolean(workerSnapshot?.pid && !workerSnapshot?.stopped && isPidAlive(workerSnapshot.pid));
    const maxWorkers = nonNegativeInt(resolveQueueConfig('maxWorkers'), 4);

    const report = {
      driver,
      worker: {
        status: workerAlive ? 'running' : 'offline',
        pid: workerAlive ? workerSnapshot.pid : null,
        maxWorkers: workerSnapshot?.maxWorkers ?? maxWorkers,
        activeWorkers: workerAlive ? (workerSnapshot.activeJobs?.length ?? workerSnapshot.activeWorkers ?? 0) : 0,
        idleWorkers: workerAlive ? (workerSnapshot.idleWorkers ?? 0) : 0,
        totalWorkers: workerAlive ? (workerSnapshot.totalWorkers ?? workerSnapshot.activeWorkers ?? 0) : 0,
        activeJobs: workerAlive ? (workerSnapshot.activeJobs || []) : [],
        updatedAt: workerSnapshot?.updatedAt || null
      },
      totals: { pending: 0, reserved: 0, retrying: 0, failed: 0 },
      queues: [],
      backoffs: []
    };

    if (driver === 'database') {
      const dbStats = await this.#collectDatabaseStats(queueFilter);
      if (dbStats.error) {
        if (isJson) {
          console.log(JSON.stringify({ ...report, error: dbStats.error }, null, 2));
        } else {
          this.completionError(`failed to query database queue: ${dbStats.error}`);
        }
        return 1;
      }
      report.totals = dbStats.totals;
      report.queues = dbStats.queues;
      report.backoffs = dbStats.backoffs;
    } else if (driver === 'memory' && workerAlive) {
      report.totals.pending = workerSnapshot.pending ?? 0;
      report.totals.retrying = workerSnapshot.retries ?? 0;
    }

    if (isJson) {
      console.log(JSON.stringify(report, null, 2));
      return 0;
    }

    this.#renderHuman(report);
    return 0;
  }

  async #collectDatabaseStats(queueFilter) {
    const db = new Database();
    try {
      await db.ensureDatabaseExists();
      const now = Date.now();
      const hasJobs = typeof db.hasTable === 'function' ? await db.hasTable('jobs') : false;
      const hasFailed = typeof db.hasTable === 'function' ? await db.hasTable('failed_jobs') : false;

      const byQueue = new Map();
      const totals = { pending: 0, reserved: 0, retrying: 0, failed: 0 };

      const getBucket = (q) => {
        if (!byQueue.has(q)) {
          byQueue.set(q, { queue: q, pending: 0, reserved: 0, retrying: 0, failed: 0, nextRetryInMs: null });
        }
        return byQueue.get(q);
      };

      if (hasJobs) {
        const whereClause = queueFilter ? 'WHERE queue = ?' : '';
        const statsSql = `SELECT queue, SUM(CASE WHEN reserved_at IS NOT NULL THEN 1 ELSE 0 END) AS reserved_count, SUM(CASE WHEN reserved_at IS NULL AND attempts > 0 AND available_at > ? THEN 1 ELSE 0 END) AS retrying_count, SUM(CASE WHEN reserved_at IS NULL AND (attempts = 0 OR available_at <= ?) THEN 1 ELSE 0 END) AS pending_count, MIN(CASE WHEN reserved_at IS NULL AND attempts > 0 AND available_at > ? THEN available_at ELSE NULL END) AS min_retry_at FROM jobs ${whereClause} GROUP BY queue`;
        const statsParams = queueFilter ? [now, now, now, queueFilter] : [now, now, now];
        const statsRows = await db.query(statsSql, statsParams);
        for (const row of statsRows || []) {
          const q = row.queue || 'default';
          const bucket = getBucket(q);
          const reserved = Number(row.reserved_count) || 0;
          const retrying = Number(row.retrying_count) || 0;
          const pending = Number(row.pending_count) || 0;
          const minRetryAt = row.min_retry_at !== null && row.min_retry_at !== undefined ? Number(row.min_retry_at) : null;

          bucket.reserved += reserved;
          bucket.retrying += retrying;
          bucket.pending += pending;
          totals.reserved += reserved;
          totals.retrying += retrying;
          totals.pending += pending;

          if (minRetryAt && minRetryAt > now) {
            bucket.nextRetryInMs = minRetryAt - now;
          }
        }
      }

      if (hasFailed) {
        const whereClause = queueFilter ? 'WHERE queue = ?' : '';
        const failedSql = `SELECT queue, COUNT(*) AS failed_count FROM failed_jobs ${whereClause} GROUP BY queue`;
        const failedParams = queueFilter ? [queueFilter] : [];
        const failedRows = await db.query(failedSql, failedParams);
        for (const row of failedRows || []) {
          const q = row.queue || 'default';
          const bucket = getBucket(q);
          const failed = Number(row.failed_count) || 0;
          bucket.failed += failed;
          totals.failed += failed;
        }
      }

      const backoffs = [];
      if (hasJobs && totals.retrying > 0) {
        const backoffSql = `SELECT id, queue, payload, attempts, available_at FROM jobs WHERE reserved_at IS NULL AND attempts > 0 AND available_at > ? ${queueFilter ? 'AND queue = ?' : ''} ORDER BY available_at ASC LIMIT 10`;
        const backoffParams = queueFilter ? [now, queueFilter] : [now];
        const backoffRows = await db.query(backoffSql, backoffParams);
        for (const row of backoffRows || []) {
          const availableAt = Number(row.available_at) || 0;
          backoffs.push({
            id: row.id,
            queue: row.queue || 'default',
            jobName: this.#parseJobName(row.payload),
            attempts: Number(row.attempts) || 0,
            availableAt,
            retryInMs: availableAt - now
          });
        }
      }

      return {
        totals,
        queues: Array.from(byQueue.values()).sort((a, b) => a.queue.localeCompare(b.queue)),
        backoffs
      };
    } catch (err) {
      return { error: err?.message || String(err) };
    } finally {
      await db.close().catch(() => {});
    }
  }

  #parseJobName(rawPayload) {
    try {
      const parsed = JSON.parse(rawPayload);
      return parsed?.jobName || 'unknown';
    } catch {
      return 'unknown';
    }
  }

  #renderHuman(report) {
    const c = this.colors;
    const w = report.worker;
    this.header(`queue status (${report.driver})`);
    this.log(`  ${c.content_d}worker pool:${c.reset} ${w.status}${w.pid ? ` (pid ${w.pid})` : ''}`);
    this.log(`  ${c.content_d}workers:${c.reset}     ${w.activeWorkers} active / ${w.idleWorkers} idle / ${w.maxWorkers} max`);
    this.log(`  ${c.content_d}totals:${c.reset}      ${report.totals.pending} pending, ${report.totals.reserved} reserved, ${report.totals.retrying} retrying, ${report.totals.failed} failed`);

    if (report.driver !== 'database' && w.status === 'offline') {
      this.log(`\n  ${c.content_d}note: "${report.driver}" queue runs in process; start "dstrn serve" or configure QUEUE_DRIVER=database${c.reset}\n`);
      this.completion(`queue status (${report.driver}): worker offline`);
      return;
    }

    if (report.queues.length > 0) {
      this.log('');
      const rows = report.queues.map(q => [
        q.queue,
        q.pending,
        q.reserved,
        q.retrying,
        q.failed,
        QueueStatusCommand.#formatMs(q.nextRetryInMs)
      ]);
      this.log(this.table(['queue', 'pending', 'reserved', 'retrying', 'failed', 'next retry'], rows));
    }

    if (report.backoffs.length > 0) {
      this.log('');
      const backoffRows = report.backoffs.slice(0, 10).map(b => [
        b.id,
        b.queue,
        b.jobName,
        b.attempts,
        QueueStatusCommand.#formatMs(b.retryInMs)
      ]);
      this.log(this.table(['job id', 'queue', 'name', 'attempts', 'retry in'], backoffRows));
    }

    this.completion(`queue status (${report.driver}): ${report.totals.pending} pending, ${report.totals.reserved} reserved, ${report.totals.retrying} retrying, ${report.totals.failed} failed`);
  }
}
