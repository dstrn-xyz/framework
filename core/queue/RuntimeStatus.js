/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import path from 'node:path';

export function statusFilePath(basePath, fileName) {
  return path.join(basePath, 'storage', 'framework', fileName);
}

export function shouldPersistStatus(basePath, explicitFlag = undefined) {
  if (explicitFlag === true) return true;
  if (explicitFlag === false) return false;
  if (!basePath) return false;
  return fs.existsSync(path.join(basePath, 'config', 'app.js')) ||
    fs.existsSync(path.join(basePath, 'console', 'Schedule.js'));
}

const pendingWrites = new Map();
const pendingGuards = new Map();
const activeWrites = new Set();

export async function writeStatusSnapshotAsync(filePath, payload, guard = null) {
  if (!filePath) return;
  pendingWrites.set(filePath, payload);
  pendingGuards.set(filePath, guard);
  if (activeWrites.has(filePath)) {
    return;
  }
  activeWrites.add(filePath);

  const dir = path.dirname(filePath);
  try {
    await fs.promises.mkdir(dir, { recursive: true });
  } catch {
  }

  try {
    while (pendingWrites.has(filePath)) {
      const current = pendingWrites.get(filePath);
      const currentGuard = pendingGuards.get(filePath) || null;
      // a stale write whose generation moved on is dropped instead of overwriting a newer sync snapshot
      if (currentGuard && !currentGuard()) {
        pendingWrites.delete(filePath);
        pendingGuards.delete(filePath);
        break;
      }
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      try {
        await fs.promises.writeFile(tmp, JSON.stringify(current));
        if (currentGuard && !currentGuard()) {
          await fs.promises.unlink(tmp).catch(() => {});
        } else {
          fs.renameSync(tmp, filePath);
        }
      } catch {
        try { await fs.promises.unlink(tmp); } catch { }
      }
      if (pendingWrites.get(filePath) === current) {
        pendingWrites.delete(filePath);
        pendingGuards.delete(filePath);
      }
    }
  } finally {
    activeWrites.delete(filePath);
    pendingGuards.delete(filePath);
  }
}

export function writeStatusSnapshot(filePath, payload) {
  // a sync snapshot supersedes any async write still pending for the same file
  pendingWrites.delete(filePath);
  pendingGuards.delete(filePath);
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, filePath);
  } catch {
  }
}

export function readStatusSnapshot(filePath) {
  if (pendingWrites.has(filePath)) {
    return pendingWrites.get(filePath);
  }
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}
