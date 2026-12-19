/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { Readable, Transform } from 'stream';
import { spawn } from 'child_process';
import { pipeline } from 'stream/promises';
import unzipper from 'unzipper';
import version from '../core/Version.js';

const TEMPLATE_MARKER = '.dframework-cache-complete';
const IGNORED_ENTRIES = new Set(['.git', '.DS_Store', 'node_modules', '.vscode', '.env', TEMPLATE_MARKER]);
const GIT_CLONE_TIMEOUT_MS = 120000;
const FETCH_TIMEOUT_MS = 120000;

export default class TemplateManager {
  static MAX_EXTRACTED_SIZE = 100 * 1024 * 1024;
  static MAX_ARCHIVE_SIZE = 100 * 1024 * 1024;
  static lastGitError = null;
  static lastZipError = null;
  static getCacheDir() {
    const base = process.env.DFRAMEWORK_CACHE_DIR || path.join(os.homedir(), '.dframework', 'templates');
    return path.join(base, this.getReleaseTag());
  }

  static getReleaseTag() {
    return `v${version()}`;
  }

  static hasCachedTemplate() {
    const cacheDir = this.getCacheDir();
    try {
      return fs.existsSync(path.join(cacheDir, TEMPLATE_MARKER)) && fs.existsSync(path.join(cacheDir, 'package.json'));
    } catch {
      return false;
    }
  }

  static async fetchAndCacheTemplate({ force = false } = {}) {
    const cacheDir = this.getCacheDir();
    if (!force && this.hasCachedTemplate()) {
      return cacheDir;
    }

    const releaseTag = this.getReleaseTag();
    const repoUrl = 'https://github.com/dstrn-xyz/base-project';

    const parentDir = path.dirname(cacheDir);
    fs.mkdirSync(parentDir, { recursive: true });
    const stagingDir = fs.mkdtempSync(path.join(parentDir, `.${path.basename(cacheDir)}.staging-${process.pid}-`));

    this.lastGitError = null;
    this.lastZipError = null;

    let cloned = await this.tryGitClone(repoUrl, releaseTag, stagingDir);

    if (!cloned) {
      // a failed clone can leave partial trees behind so staging is emptied before the zip attempt
      for (const entry of fs.readdirSync(stagingDir)) {
        fs.rmSync(path.join(stagingDir, entry), { recursive: true, force: true });
      }
      cloned = await this.tryZipDownload(repoUrl, releaseTag, stagingDir);
    }

    if (!cloned) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      const details = [];
      if (this.lastGitError) details.push(`git: ${this.lastGitError}`);
      if (this.lastZipError) details.push(`zip: ${this.lastZipError}`);
      const suffix = details.length > 0 ? ` (${details.join('; ')})` : '';
      throw new Error(`failed to download base project template for ${releaseTag} from ${repoUrl}${suffix}; the base project must be tagged with the matching framework release`);
    }

    const gitDir = path.join(stagingDir, '.git');
    if (fs.existsSync(gitDir)) {
      fs.rmSync(gitDir, { recursive: true, force: true });
    }

    if (!fs.existsSync(path.join(stagingDir, 'package.json'))) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw new Error(`downloaded base project template for ${releaseTag} is incomplete: missing package.json`);
    }

    // swap by rename inside the cache parent so an interrupted install never leaves a partial cache behind the marker check
    try {
      fs.writeFileSync(path.join(stagingDir, TEMPLATE_MARKER), `${releaseTag}\n`, 'utf8');
    } catch (err) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw err;
    }
    try {
      this.replaceDirectoryByRename(stagingDir, cacheDir);
    } catch (err) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw err;
    }

    return cacheDir;
  }

  /** @internal shared by template cache installs and docs publishing, not a public api */
  static replaceDirectoryByRename(stagingDir, destDir, { backupDir = null, onBackupMoved = null, onRestoreFailed = null, onBackupRemoveFailed = null } = {}) {
    const parentDir = path.dirname(destDir);
    const backup = backupDir || path.join(parentDir, `.${path.basename(destDir)}.old-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

    if (!fs.existsSync(destDir)) {
      fs.renameSync(stagingDir, destDir);
      return null;
    }

    fs.renameSync(destDir, backup);
    if (onBackupMoved) {
      try { onBackupMoved(backup); } catch { }
    }

    try {
      fs.renameSync(stagingDir, destDir);
    } catch (err) {
      if (fs.existsSync(backup)) {
        try {
          fs.renameSync(backup, destDir);
        } catch (restoreErr) {
          if (onRestoreFailed) {
            try { onRestoreFailed(backup, restoreErr); } catch { }
          }
        }
      }
      throw err;
    }

    try {
      fs.rmSync(backup, { recursive: true, force: true });
    } catch (rmErr) {
      if (!onBackupRemoveFailed) throw rmErr;
      try { onBackupRemoveFailed(backup, rmErr); } catch { }
    }
    return backup;
  }

  static ensureFrameworkDependency(targetDir) {
    const targetPkgPath = path.join(targetDir, 'package.json');
    if (!fs.existsSync(targetPkgPath)) return false;
    try {
      const targetPkg = JSON.parse(fs.readFileSync(targetPkgPath, 'utf8'));
      const coreVersion = version();
      targetPkg.name = path.basename(targetDir);
      if (!targetPkg.dependencies || !targetPkg.dependencies.dframework || targetPkg.dependencies.dframework.startsWith('file:')) {
        targetPkg.dependencies = targetPkg.dependencies || {};
        targetPkg.dependencies.dframework = `npm:@dstrn/framework@^${coreVersion}`;
      }
      fs.writeFileSync(targetPkgPath, JSON.stringify(targetPkg, null, 2) + '\n', 'utf8');
      return true;
    } catch (err) {
      throw new Error(`failed to update framework dependency in ${targetPkgPath}: ${err?.message || err}`, { cause: err });
    }
  }

  static async scaffoldProject(targetDir, options = {}) {
    if (!this.hasCachedTemplate()) {
      await this.fetchAndCacheTemplate(options);
    }
    const cacheDir = this.getCacheDir();
    this.copyRecursive(cacheDir, targetDir, IGNORED_ENTRIES);
    const updated = this.ensureFrameworkDependency(targetDir);
    if (!updated) {
      throw new Error(`failed to update framework dependency in ${targetDir}: missing package.json in scaffolded project`);
    }
  }

  static tryGitClone(repoUrl, branch, targetDir) {
    return new Promise((resolve) => {
      const args = ['clone', '--depth', '1'];
      if (branch) {
        args.push('--branch', branch);
      }
      args.push(repoUrl, targetDir);

      let stderr = '';
      let settled = false;
      let timedOut = false;
      const proc = spawn('git', args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      });
      const timer = setTimeout(() => {
        timedOut = true;
        try { proc.kill('SIGKILL'); } catch { }
      }, GIT_CLONE_TIMEOUT_MS);
      const done = (ok, message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!ok) {
          const detail = (message || stderr.trim().slice(-2048) || 'git clone failed').slice(0, 2048);
          TemplateManager.lastGitError = detail;
        }
        resolve(ok);
      };
      if (proc.stderr) {
        proc.stderr.on('data', (chunk) => {
          stderr = (stderr + chunk.toString()).slice(-4096);
        });
      }
      proc.on('error', (err) => done(false, err?.message || String(err)));
      proc.on('close', (code) => {
        if (timedOut) {
          done(false, `git clone timed out after ${GIT_CLONE_TIMEOUT_MS}ms`);
          return;
        }
        done(code === 0, code === 0 ? null : (stderr.trim().slice(-2048) || `git clone failed with exit code ${code}`));
      });
    });
  }

  // streaming parse never surfaces external file attributes, so symlink
  // modes are read from the central directory of the spooled archive file
  // with small positional reads and those entries (and anything under them)
  // are skipped during extraction
  static async #symlinkPathsInFile(filePath) {
    const paths = new Set();
    const handle = await fs.promises.open(filePath, 'r');
    try {
      const { size } = await handle.stat();
      if (size < 22) return paths;
      const tailSize = Math.min(size, 65557);
      const tail = Buffer.alloc(tailSize);
      const { bytesRead } = await handle.read(tail, 0, tailSize, size - tailSize);
      let eocd = -1;
      for (let i = bytesRead - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
      }
      if (eocd < 0) return paths;
      const total = tail.readUInt16LE(eocd + 10);
      let offset = tail.readUInt32LE(eocd + 16);
      // zip64 sentinel values put the directory beyond the 32 bit fields and
      // no symlink modes could be read from it, so refuse the archive instead
      // of silently degrading symlink entries to plain files
      if (total === 0xffff || offset === 0xffffffff) {
        throw new Error('zip64 archives are not supported');
      }
      for (let n = 0; n < total; n++) {
        const header = Buffer.alloc(46);
        const read = await handle.read(header, 0, 46, offset);
        if (read.bytesRead < 46 || header.readUInt32LE(0) !== 0x02014b50) break;
        const nameLength = header.readUInt16LE(28);
        const extraLength = header.readUInt16LE(30);
        const commentLength = header.readUInt16LE(32);
        const fileMode = (header.readUInt32LE(38) >>> 16) & 0o170000;
        if (fileMode === 0o120000 && nameLength > 0) {
          const nameBuffer = Buffer.alloc(nameLength);
          const nameRead = await handle.read(nameBuffer, 0, nameLength, offset + 46);
          if (nameRead.bytesRead === nameLength) {
            paths.add(nameBuffer.toString('utf8').replace(/\\/g, '/'));
          }
        }
        offset += 46 + nameLength + extraLength + commentLength;
      }
      return paths;
    } finally {
      await handle.close();
    }
  }

  // callers always extract into fresh temp dirs so pre-existing symlink
  // plants inside the destination are out of scope and this stays an
  // internal helper because the spool write trades init time disk io for
  // a central directory that streaming parse cannot surface
  /** @internal used by download flows and tests only, not a public api */
  static async extractZipGuarded(sourceStream, destDir) {
    const destRoot = path.resolve(destDir);
    const destPrefix = destRoot.endsWith(path.sep) ? destRoot : destRoot + path.sep;
    // the archive streams to a spool file on disk (never buffered in memory)
    // so the central directory can be read back for symlink modes, then a
    // second pass streams the spool file through the parser to disk
    const spoolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dframework-zip-'));
    const spoolFile = path.join(spoolDir, 'archive.zip');
    try {
      let archiveBytes = 0;
      const archiveCounter = new Transform({
        transform(chunk, encoding, callback) {
          archiveBytes += chunk.length;
          if (archiveBytes > TemplateManager.MAX_ARCHIVE_SIZE) {
            callback(new Error('repository archive exceeds size limit'));
            return;
          }
          callback(null, chunk);
        }
      });
      await pipeline(sourceStream, archiveCounter, fs.createWriteStream(spoolFile));
      const symlinkPaths = await TemplateManager.#symlinkPathsInFile(spoolFile);
      const underSymlink = (name) => {
        const parts = name.split('/').filter(Boolean);
        let prefix = '';
        for (const part of parts) {
          prefix = prefix ? `${prefix}/${part}` : part;
          if (symlinkPaths.has(prefix)) return true;
        }
        return false;
      };
      const parser = unzipper.Parse({ forceStream: true });
      const parserDone = pipeline(fs.createReadStream(spoolFile), parser);
      parserDone.catch(() => {});
      const maxExtractedSize = TemplateManager.MAX_EXTRACTED_SIZE;
      let extractedBytes = 0;
      try {
        for await (const entry of parser) {
          const entryName = String(entry.path).replace(/\\/g, '/');
          const target = path.resolve(destRoot, entryName);
          const inside = target === destRoot || target.startsWith(destPrefix);
          // an entry naming the destination itself has nothing to extract and
          // writing a stream to a directory would fail the whole archive
          if (!inside || target === destRoot || underSymlink(entryName)) {
            entry.autodrain();
            continue;
          }
          if (entry.type === 'Directory') {
            fs.mkdirSync(target, { recursive: true });
            entry.autodrain();
            continue;
          }
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const counter = new Transform({
            transform(chunk, encoding, callback) {
              extractedBytes += chunk.length;
              if (extractedBytes > maxExtractedSize) {
                callback(new Error('extracted archive exceeds size limit'));
                return;
              }
              callback(null, chunk);
            }
          });
          await pipeline(entry, counter, fs.createWriteStream(target));
        }
      } catch (err) {
        parser.destroy(err);
        throw err;
      } finally {
        await parserDone.catch(() => {});
      }
    } finally {
      fs.rmSync(spoolDir, { recursive: true, force: true });
    }
  }

  static #fetchArchive(url) {
    return fetch(url, {
      headers: { 'User-Agent': 'dframework' },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
  }

  static async #extractResponseToDir(res, targetDir, { ignored = IGNORED_ENTRIES, tempPrefix = 'dframework-zip-', onExtracted = null } = {}) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix));
    try {
      // stream straight into the guarded spool so the archive is never
      // buffered whole in memory; the spool counter enforces the cap
      if (res.body) {
        await this.extractZipGuarded(Readable.fromWeb(res.body), tempDir);
      } else {
        const buffer = Buffer.from(await res.arrayBuffer());
        if (buffer.length > TemplateManager.MAX_ARCHIVE_SIZE) {
          throw Object.assign(new Error('repository archive exceeds size limit'), { code: 'archive-too-large' });
        }
        await this.extractZipGuarded(Readable.from([buffer]), tempDir);
      }
      if (onExtracted) onExtracted();
      const entries = fs.readdirSync(tempDir);
      if (entries.length === 0) return false;
      const isSingleDir = entries.length === 1 && fs.statSync(path.join(tempDir, entries[0])).isDirectory();
      if (isSingleDir) {
        this.copyRecursive(path.join(tempDir, entries[0]), targetDir, ignored);
      } else {
        for (const entry of entries) {
          this.copyRecursive(path.join(tempDir, entry), path.join(targetDir, entry), ignored);
        }
      }
      return true;
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  static async tryZipDownload(repoUrl, branch, targetDir) {
    const zipUrls = [
      `${repoUrl}/archive/refs/heads/${branch}.zip`,
      `${repoUrl}/archive/refs/tags/${branch}.zip`
    ];

    for (const downloadUrl of zipUrls) {
      try {
        const res = await this.#fetchArchive(downloadUrl);

        if (!res.ok) {
          TemplateManager.lastZipError = `http ${res.status} for ${downloadUrl}`;
          continue;
        }

        const maxBytes = TemplateManager.MAX_ARCHIVE_SIZE;
        const contentLength = parseInt(res.headers.get('content-length'), 10);
        if (contentLength && contentLength > maxBytes) {
          TemplateManager.lastZipError = `archive exceeds size limit for ${downloadUrl}`;
          continue;
        }

        if (contentLength && contentLength <= 100) {
          TemplateManager.lastZipError = `archive too small for ${downloadUrl}`;
          continue;
        }

        const copied = await this.#extractResponseToDir(res, targetDir);
        if (!copied) {
          TemplateManager.lastZipError = `empty archive for ${downloadUrl}`;
          continue;
        }
        return true;
      } catch (err) {
        if (err?.code === 'archive-too-large') continue;
        TemplateManager.lastZipError = (err?.message || String(err)).slice(0, 2048);
      }
    }
    return false;
  }

  static async downloadAndExtractRepo(repoUrl, targetDir, { tempPrefix = 'dframework-', ignored = IGNORED_ENTRIES, logMessages = {}, logger = null } = {}) {
    if (!repoUrl) {
      throw new Error('repository URL is required');
    }

    const downloadMsg = logMessages.downloading || `downloading from ${repoUrl}`;
    if (typeof logger === 'function') logger(downloadMsg);
    else if (logger?.log) logger.log(downloadMsg);

    const res = await this.#fetchArchive(repoUrl);

    if (!res.ok) {
      throw new Error(`failed to download repository (http ${res.status})`);
    }

    const extractMsg = logMessages.extracting || 'extracting contents';
    if (typeof logger === 'function') logger(extractMsg);
    else if (logger?.log) logger.log(extractMsg);

    const contentLength = parseInt(res.headers?.get('content-length') || '0', 10);
    if (contentLength > TemplateManager.MAX_ARCHIVE_SIZE) {
      throw new Error('repository archive exceeds size limit');
    }

    // the guarded extractor spool enforces the archive cap itself so the
    // download stream is not counted twice
    await this.#extractResponseToDir(res, targetDir, {
      ignored,
      tempPrefix,
      onExtracted: () => {
        const copyMsg = logMessages.copying || 'copying contents';
        if (typeof logger === 'function') logger(copyMsg);
        else if (logger?.log) logger.log(copyMsg);
      }
    });
  }

  static copyRecursive(src, dest, ignored = IGNORED_ENTRIES) {
    fs.cpSync(src, dest, {
      recursive: true,
      filter: (source) => !ignored.has(path.basename(source))
    });
  }
}