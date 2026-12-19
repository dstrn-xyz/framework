/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * storage plugin: js reference implementation
 * keys persist in localStorage
 */

return {
  get: function (key) {
    try { return localStorage.getItem('dstrn_storage_' + key); }
    catch (e) { return null; }
  },
  set: function (key, value) {
    try { localStorage.setItem('dstrn_storage_' + key, String(value)); return true; }
    catch (e) { return false; }
  },
  remove: function (key) {
    try { localStorage.removeItem('dstrn_storage_' + key); return true; }
    catch (e) { return false; }
  },
};
