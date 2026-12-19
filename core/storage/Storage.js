/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fsSync from 'fs';
import path from 'path';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import StorageDisk from './StorageDisk.js';

/** manages multiple storage disks, lazily instantiated from config */
class Storage {
  #basePath;
  #disks;
  #symlinkChecked;
  #logger;

  static #migrateDirectoryContents(srcDir, destDir) {
    let files;
    try {
      files = fsSync.readdirSync(srcDir);
    } catch {
      return false;
    }
    let complete = true;
    for (const file of files) {
      const src = path.join(srcDir, file);
      const dest = path.join(destDir, file);
      if (fsSync.existsSync(dest)) {
        complete = false;
        continue;
      }
      try {
        fsSync.renameSync(src, dest);
      } catch {
        complete = false;
      }
    }
    return complete;
  }

  static #pathsOverlap(a, b) {
    if (a === b) return true;
    const aPrefix = a.endsWith(path.sep) ? a : a + path.sep;
    const bPrefix = b.endsWith(path.sep) ? b : b + path.sep;
    return a.startsWith(bPrefix) || b.startsWith(aPrefix);
  }
  /**
   * create a disk manager bound to a base path
   * @param {string} [basePath=null] - application base path, resolved from config when omitted
   */
  constructor(basePath = null) {
    this.#basePath = basePath;
    this.#disks = new Map();
    this.#symlinkChecked = false;
    this.#logger = null;
  }

  /**
   * bind the manager to an app instance, dropping every cached disk
   * @param {object} app - app instance with basePath and logger
   */
  init(app) {
    this.#basePath = app.basePath;
    this.#logger = app.logger;
    this.#disks.clear();
    this.#symlinkChecked = false;
  }

  /** drop every cached disk instance so the next access rebuilds it from config */
  clearDisks() {
    this.#disks.clear();
    this.#symlinkChecked = false;
  }

  /**
   * link public/storage to the public disk root once per process, skipping overlapping roots
   * @param {string} [basePath=null] - application base path, the bound base path when omitted
   */
  ensurePublicSymlink(basePath = null) {
    if (this.#symlinkChecked) return;
    this.#symlinkChecked = true;

    try {
      const base = resolveBasePath([basePath, this.#basePath, Config.get('app.basePath')]);
      const publicDir = path.resolve(base, 'public');
      const configuredRoot = Config.get('storage.disks.public.root');
      const storagePublicDir = configuredRoot && typeof configuredRoot === 'string' && configuredRoot.trim()
        ? (path.isAbsolute(configuredRoot) ? configuredRoot : path.resolve(base, configuredRoot))
        : path.resolve(base, 'storage', 'public');
      const symlinkPath = path.join(publicDir, 'storage');
      const resolvedStorage = path.resolve(storagePublicDir);
      const resolvedSymlink = path.resolve(symlinkPath);

      if (resolvedStorage === resolvedSymlink) {
        fsSync.mkdirSync(resolvedStorage, { recursive: true });
        return;
      }

      if (Storage.#pathsOverlap(resolvedStorage, resolvedSymlink)) {
        fsSync.mkdirSync(resolvedStorage, { recursive: true });
        (this.#logger || console).warn('skipping public storage symlink because public disk root overlaps public/storage');
        return;
      }

      fsSync.mkdirSync(resolvedStorage, { recursive: true });
      fsSync.mkdirSync(publicDir, { recursive: true });

      try {
        const stats = fsSync.lstatSync(resolvedSymlink);
        if (stats.isSymbolicLink()) {
          const target = fsSync.readlinkSync(resolvedSymlink);
          const resolvedTarget = path.isAbsolute(target) ? target : path.resolve(path.dirname(resolvedSymlink), target);
          if (path.resolve(resolvedTarget) === resolvedStorage) return;
        }
        if (stats.isDirectory()) {
          if (Storage.#pathsOverlap(fsSync.realpathSync(resolvedStorage), fsSync.realpathSync(resolvedSymlink))) {
            return;
          }
          const migrated = Storage.#migrateDirectoryContents(resolvedSymlink, resolvedStorage);
          if (!migrated) {
            (this.#logger || console).warn(`skipping public storage symlink because migration from "${resolvedSymlink}" to "${resolvedStorage}" was incomplete; source directory left intact`);
            return;
          }
          fsSync.rmSync(resolvedSymlink, { recursive: true, force: true });
        } else {
          fsSync.unlinkSync(resolvedSymlink);
        }
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }

      if (process.platform === 'win32') {
        fsSync.symlinkSync(resolvedStorage, resolvedSymlink, 'junction');
      } else {
        fsSync.symlinkSync(path.relative(publicDir, resolvedStorage), resolvedSymlink, 'dir');
      }
    } catch (err) {
      (this.#logger || console).error('failed to create public storage symlink: ' + err.message);
    }
  }

  /**
   * get a storage disk instance by name
   * @param {string} [name='public'] - disk name from config/storage.js disks
   * @returns {StorageDisk}
   */
  disk(name = null) {
    const targetName = name || Config.get('storage.default', 'public');
    if (this.#disks.has(targetName)) return this.#disks.get(targetName);

    const disks = Config.get('storage.disks');
    if (!disks || !disks[targetName]) {
      throw new DiagnosticError(
        `storage disk "${targetName}" not configured`,
        {
          for: 'name',
          received: targetName,
          expected: `one of the configured disks: ${disks ? Object.keys(disks).join(', ') : '(none configured)'}`,
          tip: 'add the disk to disks in config/storage.js, or use an existing disk like "public"'
        }
      );
    }

    const { root, encryptionKey } = disks[targetName];
    if (!root || typeof root !== 'string' || !root.trim()) {
      throw new DiagnosticError(
        `storage disk "${targetName}" is missing a root path`,
        {
          for: 'root',
          received: String(root),
          expected: 'a non empty string path for the disk root directory',
          tip: `define root in config/storage.js under disks.${targetName}`
        }
      );
    }
    const base = resolveBasePath([this.#basePath, Config.get('app.basePath')]);
    const resolvedRoot = path.isAbsolute(root) ? root : path.resolve(base, root);
    const disk = new StorageDisk(resolvedRoot, encryptionKey, targetName);
    this.#disks.set(targetName, disk);
    return disk;
  }

  /**
   * store a file on the default disk
   * @param {string} relativePath - path relative to disk root
   * @param {Buffer|string|object} data - file content, string, or multiparty file object
   * @returns {Promise<string>} stored relative path
   */
  put(relativePath, data) {
    return this.disk().put(relativePath, data);
  }

  /**
   * retrieve a file from the default disk
   * @param {string} relativePath - path relative to disk root
   * @param {string|null} [encoding=null] - output encoding (utf8, base64, etc), null returns Buffer
   * @returns {Promise<Buffer|string>} file contents
   */
  get(relativePath, encoding = null) {
    return this.disk().get(relativePath, encoding);
  }

  /**
   * delete a file from the default disk
   * @param {string} relativePath - path relative to disk root
   * @returns {Promise<boolean>} true if deleted, false if not found
   */
  delete(relativePath) {
    return this.disk().delete(relativePath);
  }

  /**
   * check if a file exists on the default disk
   * @param {string} relativePath - path relative to disk root
   * @returns {Promise<boolean>}
   */
  exists(relativePath) {
    return this.disk().exists(relativePath);
  }

  /**
   * move a file within the default disk
   * @param {string} from - source path
   * @param {string} to - destination path
   * @returns {Promise<boolean>} true if moved successfully, false on error
   */
  move(from, to) {
    return this.disk().move(from, to);
  }

  /**
   * copy a file within the default disk
   * @param {string} from - source path
   * @param {string} to - destination path
   * @returns {Promise<boolean>} true if copied successfully, false on error
   */
  copy(from, to) {
    return this.disk().copy(from, to);
  }

  /**
   * get the absolute path of a file on the default disk
   * lexical resolution only, symlinks are not checked, see disk resolveSafePath
   * @param {string} relativePath - path relative to disk root
   * @returns {string} absolute path
   */
  path(relativePath) {
    return this.disk().path(relativePath);
  }

  /**
   * normalize file input to a buffer
   * @param {Buffer|string|object|Array} file - file data or multiparty file
   * @returns {Promise<Buffer>|Buffer}
   */
  normalizeFile(file) {
    return this.disk().normalizeFile(file);
  }
}

const storage = new Storage();
export default storage;