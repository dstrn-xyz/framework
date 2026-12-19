/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export function needsSqliteFlag(version = process.versions.node) {
  const [major, minor] = String(version).split('.').map(Number);
  return (major === 22 && minor >= 5 && minor <= 12) || (major === 23 && minor <= 3);
}

export function sqliteFlagArgs(version = undefined) {
  return needsSqliteFlag(version) ? ['--experimental-sqlite'] : [];
}