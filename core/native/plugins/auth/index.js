/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * auth plugin: js reference implementation
 * session id is stored at dstrn.session.id in localStorage
 * db key/value store is namespaced under dstrn.db.<key> so it cannot collide with the
 * session key (mirrors the ios UserDefaults prefix and the android dedicated prefs file)
 */

var SESSION_KEY = 'dstrn.session.id';
var DB_PREFIX = 'dstrn.db.';

return {
  setSession: function (id) {
    try { localStorage.setItem(SESSION_KEY, String(id)); return true; }
    catch (e) { return false; }
  },
  getSession: function () {
    try { return localStorage.getItem(SESSION_KEY); }
    catch (e) { return null; }
  },
  clearSession: function () {
    try { localStorage.removeItem(SESSION_KEY); return true; }
    catch (e) { return false; }
  },
  db_get: function (key) {
    try { return localStorage.getItem(DB_PREFIX + key); }
    catch (e) { return null; }
  },
  db_set: function (key, value) {
    try { localStorage.setItem(DB_PREFIX + key, value); return true; }
    catch (e) { return false; }
  },
};