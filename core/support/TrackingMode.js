/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export function resolveTrackingMode(cfg, debugEnabled = false) {
  if (cfg === true) return 'all';
  if (cfg === 'off' || cfg === false) return 'off';
  if (typeof cfg === 'string') return cfg;
  if (cfg && typeof cfg === 'object') {
    if (cfg.enabled === false) return 'off';
    return cfg.mode || (debugEnabled ? 'all' : 'off');
  }
  return debugEnabled ? 'all' : 'off';
}
