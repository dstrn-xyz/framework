/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { pipeline } from 'stream';
import { promisify } from 'util';
import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';

const pipe = promisify(pipeline);

export default class LogsClearCommand extends Command {
  get signature() {
    return 'logs:clear {--env= : environment folder (dev|prod)} {--before= : YYYY-MM-DD} {--after= : YYYY-MM-DD} {--archive} {--preview} {--force : force operation without confirmation}';
  }

  get description() {
    return 'clear or archive logs by date range with an optional preview mode';
  }

  get group() {
    return 'system';
  }

  async handle(argv = []) {
    const { options } = this.parseCommandArguments(argv, { booleans: ['preview', 'archive', 'force'] });

    const envFilter = options.env;
    const before = options.before;
    const after = options.after;
    const preview = Boolean(options.preview);
    const archive = Boolean(options.archive);
    const force = Boolean(options.force);

    const logDir = path.join(projectBasePath(), 'logs');

    if (!fs.existsSync(logDir)) {
      this.error('log directory not found /logs');
      return 1;
    }

    let beforeDate = before ? new Date(before) : null;
    if (before && isNaN(beforeDate)) {
      this.error('invalid --before date format, use YYYY-MM-DD');
      return 1;
    }

    let afterDate = after ? new Date(after) : null;
    if (after && isNaN(afterDate)) {
      this.error('invalid --after date format, use YYYY-MM-DD');
      return 1;
    }

    let targetDirs = [];
    if (envFilter) {
      if (!/^[a-zA-Z0-9_-]+$/.test(envFilter)) {
        this.error(`invalid environment folder ${envFilter}`);
        return 1;
      }
      const dir = path.resolve(logDir, envFilter);
      if (!dir.startsWith(path.resolve(logDir) + path.sep)) {
        this.error(`invalid environment folder ${envFilter}`);
        return 1;
      }
      if (!fs.existsSync(dir)) {
        this.error(`environment folder ${envFilter} not found`);
        return 1;
      }
      targetDirs.push(dir);
    } else {
      const devDir = path.join(logDir, 'dev');
      const prodDir = path.join(logDir, 'prod');
      if (fs.existsSync(devDir)) targetDirs.push(devDir);
      if (fs.existsSync(prodDir)) targetDirs.push(prodDir);
    }

    let selected = [];
    for (const dir of targetDirs) {
      const files = fs.readdirSync(dir).filter(f => f.startsWith('dframework_') && f.endsWith('.log'));
      for (const file of files) {
        const match = file.match(/^dframework_(\d{4}-\d{2}-\d{2})\.log$/);
        if (!match) continue;
        const fileDate = new Date(match[1]);
        if (beforeDate && fileDate >= beforeDate) continue;
        if (afterDate && fileDate <= afterDate) continue;
        selected.push({ file, dir });
      }
    }

    const startTime = Date.now();

    if (preview) {
      this.header('log clear preview');
      for (const f of selected) {
        this.item(path.join(path.basename(f.dir), f.file), 'pending');
      }
      const durationMs = Date.now() - startTime;
      this.completion(`matched ${selected.length} log file${selected.length === 1 ? '' : 's'} (preview only)`, durationMs);
      return 0;
    }

    const guardCode = await this.guardConfirmationCode(
      force,
      'logs:clear requires interactive tty confirmation or --force flag',
      `this will ${archive ? 'archive and remove' : 'remove'} ${selected.length} log file${selected.length === 1 ? '' : 's'}. proceed?`,
      'operation cancelled'
    );
    if (guardCode !== null) return guardCode;

    this.header(archive ? 'archiving logs' : 'clearing logs');
    let processed = 0;
    let failed = 0;
    for (const item of selected) {
      const sourcePath = path.join(item.dir, item.file);
      const relFile = path.join(path.basename(item.dir), item.file);
      if (archive) {
        const archiveDir = path.join(item.dir, 'archives');
        const compressedPath = path.join(archiveDir, item.file + '.gz');
        try {
          this.ensureDir(archiveDir);
          const gzip = zlib.createGzip();
          await pipe(fs.createReadStream(sourcePath), gzip, fs.createWriteStream(compressedPath));
        } catch (err) {
          try { fs.unlinkSync(compressedPath); } catch { }
          this.item(relFile, 'error', { tag: 'failed to archive' });
          failed++;
          continue;
        }
      }
      try {
        fs.unlinkSync(sourcePath);
      } catch (err) {
        this.item(relFile, 'error', { tag: 'failed to remove' });
        failed++;
        continue;
      }
      this.item(relFile, 'ok', { tag: archive ? '[archived]' : '[removed]' });
      processed++;
    }

    const durationMs = Date.now() - startTime;
    if (failed > 0) {
      this.completionError(`${processed} log file${processed === 1 ? '' : 's'} ${archive ? 'archived and removed' : 'removed'}, ${failed} failed`, durationMs);
      return 1;
    }
    this.completion(`${processed} log file${processed === 1 ? '' : 's'} ${archive ? 'archived and removed' : 'removed'}`, durationMs);
    return 0;
  }
}