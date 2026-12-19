/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

// user code may be written in js or ts, mjs stays for legacy modules
export const CODE_FILE_EXTENSIONS = ['.js', '.ts', '.mjs'];

export function isCodeFile(file) {
  // declaration files carry no runtime code so scans must never import them
  if (/\.d\.ts$/i.test(file)) return false;
  return CODE_FILE_EXTENSIONS.includes(path.extname(file).toLowerCase());
}

export function stripCodeExtension(file) {
  return isCodeFile(file) ? file.slice(0, -path.extname(file).length) : file;
}

// resolve a path without extension to the first existing code file, js wins over ts
export function resolveCodeFile(basePath) {
  for (const ext of CODE_FILE_EXTENSIONS) {
    const candidate = `${basePath}${ext}`;
    if (isCodeFile(candidate) && existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * recursively walk a directory tree, returning absolute file paths
 * @param {string} dir - root directory
 * @param {object} [opts]
 * @param {(fullPath: string, entry: import('fs').Dirent) => boolean} [opts.filter] - per file predicate; receives full path and dirent
 * @returns {Promise<string[]>} matching absolute paths
 */
export async function walkDir(dir, opts = {}) {
  const results = [];
  if (!existsSync(dir)) return results;

  const { filter } = opts;
  const stack = [dir];

  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        if (!filter || filter(full, entry)) results.push(full);
      }
    }
  }

  return results;
}

/**
 * synchronous recursive walker
 * @param {string} dir - root directory
 * @param {object} [opts]
 * @param {(fullPath: string, entry: import('fs').Dirent) => boolean} [opts.filter] - per file predicate
 * @returns {string[]} matching absolute paths
 */
export function walkDirSync(dir, opts = {}) {
  const results = [];
  if (!existsSync(dir)) return results;

  const { filter } = opts;
  const stack = [dir];

  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        if (!filter || filter(full, entry)) results.push(full);
      }
    }
  }

  return results;
}

export async function readJsonManifest(manifestPath) {
  try {
    return JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw new Error(`failed to read manifest at ${manifestPath}: ${err.message}`, { cause: err });
  }
}

export async function writeJsonManifest(manifestPath, data) {
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  const tmpPath = `${manifestPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(data), 'utf8');
    await fs.rename(tmpPath, manifestPath);
  } catch (err) {
    try { await fs.unlink(tmpPath); } catch { }
    throw err;
  }
}
