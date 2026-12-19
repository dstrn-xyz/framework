/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * device plugin: js reference implementation
 * returns platform/device info via navigator
 */

return {
  name: function () { return (navigator.userAgent || 'unknown'); },
  model: function () { return (navigator.platform || 'unknown'); },
  platform: function () {
    return (typeof window !== 'undefined' && window.__TAURI__) ? 'desktop' : 'web';
  },
};
