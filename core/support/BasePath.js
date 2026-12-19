/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Config from './Config.js';

export function resolveBasePath(candidates = [], fallback = process.cwd()) {
  for (const candidate of candidates) {
    if (candidate) return candidate;
  }
  return fallback;
}

export function projectBasePath(fallback = process.cwd()) {
  return resolveBasePath([Config.get('app.basePath')], fallback);
}