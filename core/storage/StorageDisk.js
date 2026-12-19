/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

/** disk backed file storage with optional aes-256-gcm encryption */
export default class StorageDisk {
  #slotWaiters;
  #waiterHead;
  #realRootCache = new Map();

  /**
   * @param {string} rootPath - absolute root directory for this disk
   * @param {string|null} [encryptionKey=null] - if set, files are encrypted/decrypted automatically
   * @param {string} [name=default] - disk name used in diagnostics
   */
  constructor(rootPath, encryptionKey = null, name = 'default') {
    if (encryptionKey === '') {
      throw new DiagnosticError(
        `storage disk encryption key is present but empty for disk "${name}"`,
        {
          for: 'encryptionKey',
          received: 'empty string',
          expected: 'a non empty encryption key, or null to disable encryption',
          tip: 'set a real key value or remove the key entirely; an unset environment variable must not silently store plaintext'
        }
      );
    }
    this.root = rootPath;
    this.name = name;
    this.encryptionKey = encryptionKey ? crypto.createHash('sha256').update(encryptionKey).digest() : null;
    this.maxConcurrent = 50;
    this.activeOps = 0;
    this.#slotWaiters = [];
    this.#waiterHead = 0;
    this.maxPathDepth = 10;
    this.minDiskSpace = 100 * 1024 * 1024;
  }

  /**
   * create the parent directory of a file path when missing
   * @param {string} filePath - absolute file path whose directory is created
   * @returns {Promise<void>} resolves when the directory exists
   */
  async ensureDir(filePath) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
  }

  /**
   * normalize file input to a buffer or a promise of one for on-disk upload objects
   * @param {Buffer|string|object|Array} file - buffer, string, multiparty file object, or array led by one
   * @returns {Promise<Buffer>|Buffer} the file contents
   * @throws {DiagnosticError} for unsupported input shapes
   */
  normalizeFile(file) {
    if (Buffer.isBuffer(file)) return file;

    if (Array.isArray(file) && file.length > 0 && file[0]?.path) {
      return fs.readFile(file[0].path);
    }

    if (file && typeof file === 'object' && file.path) {
      return fs.readFile(file.path);
    }

    if (typeof file === 'string') return Buffer.from(file);

    throw new DiagnosticError(
      `unsupported file format`,
      {
        for: 'file',
        received: typeof file,
        expected: 'Buffer | string | multiparty file object (with .path)',
        tip: 'normalize the file before passing to put(); see Storage.normalizeFile'
      }
    );
  }

  #throwDanglingSymlink(rootPath, relativePath, linkPath) {
    throw new DiagnosticError(
      `path traversal detected`,
      {
        for: 'relativePath',
        received: relativePath,
        expected: `a path resolving under ${rootPath}`,
        tip: `dangling symlink at "${linkPath}" cannot be proven to stay inside the disk root because its target chain does not resolve; create the target inside the disk or remove the symlink`
      }
    );
  }

  #throwSymlinkEscape(rootPath, relativePath, resolvedTarget) {
    throw new DiagnosticError(
      `path traversal detected`,
      {
        for: 'relativePath',
        received: relativePath,
        expected: `a path resolving under ${rootPath}`,
        tip: `resolved target "${resolvedTarget}" escapes the disk root through a symlink; remove the symlink or store the target inside the disk`
      }
    );
  }

  #isWithinRoot(rootPath, realRoot, target) {
    return target === realRoot || target === rootPath
      || target.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep)
      || target.startsWith(rootPath.endsWith(path.sep) ? rootPath : rootPath + path.sep);
  }

  async #realRootAsync(rootPath) {
    if (this.#realRootCache.has(rootPath)) return this.#realRootCache.get(rootPath);
    let realRoot;
    try { realRoot = await fs.realpath(rootPath); } catch { return null; }
    this.#realRootCache.set(rootPath, realRoot);
    return realRoot;
  }

  async #assertNoSymlinkEscapeAsync(rootPath, segments, relativePath, normalizedTarget) {
    const realRoot = await this.#realRootAsync(rootPath);
    if (!realRoot) return false;
    let realTarget = null;
    try { realTarget = await fs.realpath(normalizedTarget); } catch { }
    if (realTarget) {
      if (!this.#isWithinRoot(rootPath, realRoot, realTarget)) {
        this.#throwSymlinkEscape(rootPath, relativePath, realTarget);
      }
      return true;
    }

    let realParent = null;
    try { realParent = await fs.realpath(path.dirname(normalizedTarget)); } catch { }
    if (realParent) {
      if (!this.#isWithinRoot(rootPath, realRoot, realParent)) {
        this.#throwSymlinkEscape(rootPath, relativePath, realParent);
      }
      let finalStats = null;
      try { finalStats = await fs.lstat(normalizedTarget); } catch { }
      if (finalStats?.isSymbolicLink()) {
        let linkText = null;
        try { linkText = await fs.readlink(normalizedTarget); } catch { }
        if (linkText !== null) {
          const lexicalTarget = path.resolve(path.dirname(normalizedTarget), linkText);
          let resolvedTarget = null;
          try { resolvedTarget = await fs.realpath(lexicalTarget); } catch { }
          if (!resolvedTarget) {
            this.#throwDanglingSymlink(rootPath, relativePath, normalizedTarget);
          }
          if (!this.#isWithinRoot(rootPath, realRoot, resolvedTarget)) {
            this.#throwSymlinkEscape(rootPath, relativePath, resolvedTarget);
          }
        }
      }
      return false;
    }

    const prefixes = [];
    let current = rootPath;
    for (const segment of segments) {
      current = path.join(current, segment);
      prefixes.push(current);
    }
    const statsList = await Promise.all(prefixes.map(async (prefix) => {
      try { return await fs.lstat(prefix); } catch { return null; }
    }));
    const checks = [];
    for (let i = 0; i < prefixes.length; i++) {
      const stats = statsList[i];
      if (!stats) break;
      if (!stats.isSymbolicLink()) continue;
      const prefix = prefixes[i];
      checks.push((async () => {
        let resolvedTarget = null;
        try { resolvedTarget = await fs.realpath(prefix); } catch { }
        if (!resolvedTarget) {
          this.#throwDanglingSymlink(rootPath, relativePath, prefix);
        }
        if (!this.#isWithinRoot(rootPath, realRoot, resolvedTarget)) {
          this.#throwSymlinkEscape(rootPath, relativePath, resolvedTarget);
        }
      })());
    }
    await Promise.all(checks);
    return false;
  }

  #resolveLexical(root, relativePath) {
    if (typeof relativePath !== 'string' || !relativePath.trim()) {
      throw new DiagnosticError(
        `path cannot resolve to root`,
        {
          for: 'relativePath',
          received: relativePath,
          expected: 'a non empty relative file path',
          tip: 'specify a valid file path within the storage disk'
        }
      );
    }
    const cleanRelative = String(relativePath).replace(/\\/g, '/').replace(/^\/+/, '');
    const normalizedRelative = path.normalize(cleanRelative).split(path.sep).join('/');
    if (normalizedRelative.includes('\0')) {
      throw new DiagnosticError(
        `path contains null bytes`,
        {
          for: 'relativePath',
          received: relativePath,
          expected: 'a string with no \\0 characters',
          tip: 'sanitize the user supplied path before passing to storage operations'
        }
      );
    }
    const rootPath = path.resolve(root);
    const targetPath = path.resolve(rootPath, normalizedRelative);
    const normalizedRoot = rootPath.endsWith(path.sep) ? rootPath : rootPath + path.sep;
    const normalizedTarget = path.normalize(targetPath);
    if (normalizedTarget === rootPath || !normalizedTarget.startsWith(normalizedRoot)) {
      throw new DiagnosticError(
        normalizedTarget === rootPath ? `path cannot resolve to root` : `path traversal detected`,
        {
          for: 'relativePath',
          received: relativePath,
          expected: `a path resolving under ${rootPath}`,
          tip: normalizedTarget === rootPath ? 'specify a file path instead of targeting disk root' : `resolved target "${normalizedTarget}" escapes the disk root; check for ".." in the path`
        }
      );
    }
    const segments = normalizedRelative.split('/').filter(p => p && p !== '.');
    return { normalizedTarget, rootPath, segments };
  }

  #assertPathDepth(segments, relativePath) {
    if (segments.length > this.maxPathDepth) {
      throw new DiagnosticError(
        `path depth exceeds limit`,
        {
          for: 'relativePath',
          received: { depth: segments.length, path: relativePath },
          expected: `at most ${this.maxPathDepth} segments`,
          tip: 'flatten the directory structure or raise storage.maxPathDepth'
        }
      );
    }
  }

  async #resolveSafeAsync(root, relativePath) {
    const { normalizedTarget, rootPath, segments } = this.#resolveLexical(root, relativePath);
    const existed = await this.#assertNoSymlinkEscapeAsync(rootPath, segments, relativePath, normalizedTarget);
    this.#assertPathDepth(segments, relativePath);
    return { normalizedTarget, existed };
  }

  /**
   * resolve a path with symlink escape checks, for callers that open files
   * themselves instead of using the disk operations
   * @param {string} relativePath - path relative to disk root
   * @returns {Promise<string>} absolute path
   */
  async resolveSafePath(relativePath) {
    const { normalizedTarget } = await this.#resolveSafeAsync(this.root, relativePath);
    return normalizedTarget;
  }

  /**
   * check free space on the disk root beyond the reserved minimum
   * @param {number} requiredBytes - bytes the caller wants to write
   * @returns {Promise<boolean>} true when enough space remains, true when the filesystem cannot be probed
   */
  async checkDiskSpace(requiredBytes) {
    try {
      const stats = await fs.statfs(this.root);
      const available = stats.bavail * stats.bsize;
      return available >= requiredBytes + this.minDiskSpace;
    } catch (err) {
      return true;
    }
  }

  /**
   * take one of the bounded concurrent operation slots, queueing when full
   * @returns {Promise<void>} resolves when a slot is held
   */
  acquireSlot() {
    if (this.activeOps < this.maxConcurrent) {
      this.activeOps++;
      return Promise.resolve();
    }
    return new Promise(resolve => this.#slotWaiters.push(resolve));
  }

  /** release a held operation slot, waking the oldest waiter when queued */
  releaseSlot() {
    this.activeOps--;
    if (this.#waiterHead < this.#slotWaiters.length) {
      this.activeOps++;
      const next = this.#slotWaiters[this.#waiterHead++];
      if (this.#waiterHead >= this.#slotWaiters.length) {
        this.#slotWaiters = [];
        this.#waiterHead = 0;
      } else if (this.#waiterHead > 256) {
        this.#slotWaiters = this.#slotWaiters.slice(this.#waiterHead);
        this.#waiterHead = 0;
      }
      next();
    }
  }

  async #withSlot(operation) {
    await this.acquireSlot();
    try {
      return await operation();
    } finally {
      this.releaseSlot();
    }
  }

  async #assertDiskSpace(sizeBytes) {
    const hasSpace = await this.checkDiskSpace(sizeBytes);
    if (!hasSpace) {
      throw new DiagnosticError(
        `insufficient disk space on disk "${this.name}"`,
        {
          for: 'data',
          received: { sizeBytes, root: this.root },
          expected: 'file size + minDiskSpace available on the filesystem',
          tip: 'free space on the volume or lower storage.minDiskSpace'
        }
      );
    }
  }

  async #transfer(from, to, operation) {
    return this.#withSlot(async () => {
      try {
        const [{ normalizedTarget: src }, { normalizedTarget: dest }] = await Promise.all([
          this.#resolveSafeAsync(this.root, from),
          this.#resolveSafeAsync(this.root, to)
        ]);
        await this.ensureDir(dest);
        await operation(src, dest);
        return true;
      } catch (e) {
        if (e.isDiagnostic) throw e;
        return false;
      }
    });
  }

  /**
   * store a file, creates directories automatically
   * @param {string} relativePath - path relative to disk root
   * @param {Buffer|string|object} data - file content, string, or multiparty file object
   * @returns {Promise<string>} stored relative path
   */
  async put(relativePath, data) {
    return this.#withSlot(async () => {
      const { normalizedTarget: fullPath } = await this.#resolveSafeAsync(this.root, relativePath);
      await this.ensureDir(fullPath);

      const isMultipartyFile = data && typeof data === 'object' && data.path;
      
      if (isMultipartyFile) {
        const fileSize = data.size || (await fs.stat(data.path)).size;
        await this.#assertDiskSpace(fileSize);

        if (!this.encryptionKey) {
          await fs.copyFile(data.path, fullPath);
          return relativePath;
        }

        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', this.encryptionKey, iv);
        const fileHandle = await fs.open(fullPath, 'w');
        try {
          const header = Buffer.concat([iv, Buffer.alloc(16)]);
          await fileHandle.write(header, 0, 28, 0);

          const readStream = fsSync.createReadStream(data.path);
          const writeStream = fsSync.createWriteStream(fullPath, { fd: fileHandle.fd, start: 28, autoClose: false });
          await pipeline(readStream, cipher, writeStream);

          const authTag = cipher.getAuthTag();
          await fileHandle.write(authTag, 0, 16, 12);
        } finally {
          await fileHandle.close();
        }
        return relativePath;
      }

      let buffer = await this.normalizeFile(data);

      if (!isMultipartyFile) {
        await this.#assertDiskSpace(buffer.length);
      }

      if (this.encryptionKey) {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', this.encryptionKey, iv);
        const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
        const authTag = cipher.getAuthTag();
        buffer = Buffer.concat([iv, authTag, encrypted]);
      }

      await fs.writeFile(fullPath, buffer);
      return relativePath;
    });
  }

  /**
   * retrieve a file
   * @param {string} relativePath - path relative to disk root
   * @param {string|null} [encoding=null] - output encoding (utf8, base64, etc), null returns Buffer
   * @returns {Promise<Buffer|string>} file contents
   */
  async get(relativePath, encoding = null) {
    return this.#withSlot(async () => {
      const { normalizedTarget: fullPath } = await this.#resolveSafeAsync(this.root, relativePath);
      let buffer = await fs.readFile(fullPath);

      if (this.encryptionKey) {
        if (buffer.length < 28) {
          throw new DiagnosticError(
            'encrypted file corrupted or truncated',
            {
              for: 'relativePath',
              received: relativePath,
              expected: 'a valid encrypted buffer of at least 28 bytes',
              tip: 'verify file was written with the active disk encryption key'
            }
          );
        }
        const iv = buffer.slice(0, 12);
        const authTag = buffer.slice(12, 28);
        const encrypted = buffer.slice(28);
        const decipher = crypto.createDecipheriv('aes-256-gcm', this.encryptionKey, iv);
        decipher.setAuthTag(authTag);
        buffer = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      }

      return encoding ? buffer.toString(encoding) : buffer;
    });
  }

  /**
   * delete a file
   * @param {string} relativePath - path relative to disk root
   * @returns {Promise<boolean>} true if deleted, false if not found
   */
  async delete(relativePath) {
    return this.#withSlot(async () => {
      const { normalizedTarget: fullPath } = await this.#resolveSafeAsync(this.root, relativePath);
      try {
        await fs.unlink(fullPath);
        return true;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        return false;
      }
    });
  }

  /**
   * check if a file exists
   * @param {string} relativePath - path relative to disk root
   * @returns {Promise<boolean>}
   */
  async exists(relativePath) {
    return this.#withSlot(async () => {
      try {
        const { normalizedTarget, existed } = await this.#resolveSafeAsync(this.root, relativePath);
        if (existed) return true;
        await fs.access(normalizedTarget);
        return true;
      } catch (e) {
        if (e?.isDiagnostic) throw e;
        return false;
      }
    });
  }

  /**
   * move a file within the disk
   * @param {string} from - source path
   * @param {string} to - destination path
   * @returns {Promise<boolean>} true if moved successfully, false on error
   */
  async move(from, to) {
    return this.#transfer(from, to, (src, dest) => fs.rename(src, dest));
  }

  /**
   * copy a file within the disk
   * @param {string} from - source path
   * @param {string} to - destination path
   * @returns {Promise<boolean>} true if copied successfully, false on error
   */
  async copy(from, to) {
    return this.#transfer(from, to, (src, dest) => fs.copyFile(src, dest));
  }

  /**
   * get the absolute path of a file
   * lexical resolution only with no filesystem access, so it never blocks
   * the event loop; symlinks inside the path are not checked here, use
   * resolveSafePath() or the disk operations when opening the file
   * @param {string} relativePath - path relative to disk root
   * @returns {string} absolute path
   */
  path(relativePath) {
    const { normalizedTarget, segments } = this.#resolveLexical(this.root, relativePath);
    this.#assertPathDepth(segments, relativePath);
    return normalizedTarget;
  }
}