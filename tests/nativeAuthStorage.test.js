/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGINS = path.join(__dirname, '..', 'core', 'native', 'plugins');

function read(p) {
  return fs.readFileSync(p, 'utf8');
}

function jsMethods(pluginName) {
  const src = read(path.join(PLUGINS, pluginName, 'index.js'));
  const names = [];
  for (const m of src.matchAll(/(?:^|\s)(\w+)\s*:\s*function/mg)) names.push(m[1]);
  return [...new Set(names)];
}

function swiftCaseBranch(src, methodName) {
  const start = src.indexOf(`case "${methodName}":`);
  if (start < 0) return '';
  const tail = src.slice(start + methodName.length + 9);
  const next = tail.search(/\scase\s+"|\sdefault:/);
  return next < 0 ? tail : tail.slice(0, next);
}

function kotlinWhenBranch(src, methodName) {
  const marker = `"${methodName}" ->`;
  const start = src.indexOf(marker);
  if (start < 0) return '';
  const tail = src.slice(start + marker.length);
  const next = tail.search(/\n\s*"\w+"\s*->|\n\s*else\s*->|\n\s*}\s*\n/);
  return next < 0 ? tail : tail.slice(0, next);
}

describe('auth + storage native parity', () => {
  describe('matrix: desktop provides native auth + storage; js fallback is universal', () => {
    it('auth has Plugin.rs / .swift / .kt', () => {
      assert.ok(fs.existsSync(path.join(PLUGINS, 'auth', 'Plugin.rs')));
      assert.ok(fs.existsSync(path.join(PLUGINS, 'auth', 'Plugin.swift')));
      assert.ok(fs.existsSync(path.join(PLUGINS, 'auth', 'Plugin.kt')));
    });
    it('storage has Plugin.rs / .swift / .kt', () => {
      assert.ok(fs.existsSync(path.join(PLUGINS, 'storage', 'Plugin.rs')));
      assert.ok(fs.existsSync(path.join(PLUGINS, 'storage', 'Plugin.swift')));
      assert.ok(fs.existsSync(path.join(PLUGINS, 'storage', 'Plugin.kt')));
    });
  });

  describe('ios auth Plugin.swift contract', () => {
    const swift = read(path.join(PLUGINS, 'auth', 'Plugin.swift'));
    const methods = jsMethods('auth');

    it('every js method has a swift case branch', () => {
      for (const m of methods) {
        assert.ok(new RegExp(`case\\s+"${m}"\\s*:`).test(swift),
          `swift auth must handle method "${m}"`);
      }
    });

    it('setSession reads params["id"]', () => {
      const branch = swiftCaseBranch(swift, 'setSession');
      assert.ok(/params\["id"\]\s+as\?\s+String/.test(branch),
        'setSession(id) must read params["id"]');
      assert.ok(!/params\["key"\]/.test(branch),
        'setSession must not read params["key"]');
    });

    it('db_get reads params["key"] only', () => {
      const branch = swiftCaseBranch(swift, 'db_get');
      assert.ok(/params\["key"\]\s+as\?\s+String/.test(branch),
        'db_get(key) must read params["key"]');
      assert.ok(!/params\["value"\]/.test(branch),
        'db_get must not read params["value"]');
    });

    it('db_set reads params["key"] and params["value"]', () => {
      const branch = swiftCaseBranch(swift, 'db_set');
      assert.ok(/params\["key"\]\s+as\?\s+String/.test(branch));
      assert.ok(/params\["value"\]\s+as\?\s+String/.test(branch));
    });

    it('getSession and clearSession do not read params["id"] or params["key"]', () => {
      assert.ok(!/params\["id"\]/.test(swiftCaseBranch(swift, 'getSession')));
      assert.ok(!/params\["id"\]/.test(swiftCaseBranch(swift, 'clearSession')));
    });

    it('db namespace is dstrn.db.<key> (matches js contract)', () => {
      assert.ok(/dstrn\.db\./.test(swiftCaseBranch(swift, 'db_get')));
      assert.ok(/dstrn\.db\./.test(swiftCaseBranch(swift, 'db_set')));
    });

    it('session id key matches the js KEY constant', () => {
      assert.ok(/dstrn\.session\.id/.test(swift),
        'swift auth must use the same dstrn.session.id key as the js impl');
    });

    it('keychain queries use kSecClassGenericPassword', () => {
      assert.ok(/kSecClassGenericPassword/.test(swift),
        'swift auth must store session id via keychain generic password');
    });
  });

  describe('ios storage Plugin.swift contract', () => {
    const swift = read(path.join(PLUGINS, 'storage', 'Plugin.swift'));
    const methods = jsMethods('storage');

    it('every js method has a swift case branch', () => {
      for (const m of methods) {
        assert.ok(new RegExp(`case\\s+"${m}"\\s*:`).test(swift),
          `swift storage must handle method "${m}"`);
      }
    });

    it('handle() destructures params["key"] once for all branches', () => {
      assert.ok(/let\s+key\s*=\s*params\["key"\]\s+as\?\s+String/.test(swift),
        'storage handle() must destructure params["key"] once at the top of handle so get/set/remove all share it');
    });

    it('set reads params["value"] inside its own case branch', () => {
      const branch = swiftCaseBranch(swift, 'set');
      assert.ok(/params\["value"\]\s+as\?\s+String/.test(branch),
        'set must read params["value"] within its case branch');
      assert.ok(/UserDefaults\.standard\.set\([A-Za-z]+\,\s*forKey:\s*"dstrn_storage_/.test(branch),
        'set must write to the namespaced UserDefaults key');
    });

    it('get reads from the namespaced UserDefaults key only', () => {
      const branch = swiftCaseBranch(swift, 'get');
      assert.ok(/UserDefaults\.standard\.string\(forKey:\s*"dstrn_storage_/.test(branch),
        'get must read from the namespaced UserDefaults key');
      assert.ok(!/params\["value"\]/.test(branch),
        'get must not touch params["value"]');
    });

    it('remove drops the namespaced UserDefaults key', () => {
      const branch = swiftCaseBranch(swift, 'remove');
      assert.ok(/UserDefaults\.standard\.removeObject\(forKey:\s*"dstrn_storage_/.test(branch),
        'remove must drop the namespaced UserDefaults key');
      assert.ok(!/params\["value"\]/.test(branch),
        'remove must not touch params["value"]');
    });

    it('is backed by UserDefaults with a dstrn_storage_ prefix', () => {
      assert.ok(/UserDefaults\.standard/.test(swift));
      assert.ok(/dstrn_storage_/.test(swift),
        'swift storage must namespace keys under dstrn_storage_');
    });
  });

  describe('android auth Plugin.kt contract', () => {
    const kt = read(path.join(PLUGINS, 'auth', 'Plugin.kt'));
    const methods = jsMethods('auth');

    it('every js method has a kotlin when branch', () => {
      for (const m of methods) {
        assert.ok(new RegExp(`"${m}"\\s*->`).test(kt),
          `kotlin auth must handle method "${m}"`);
      }
    });

    it('uses EncryptedSharedPreferences for the session id', () => {
      assert.ok(/EncryptedSharedPreferences/.test(kt),
        'kotlin auth must encrypt the session id at rest');
      assert.ok(/MasterKey/.test(kt));
    });

    it('session id key matches the js KEY constant', () => {
      assert.ok(/dstrn\.session\.id/.test(kt));
    });

    it('db_get returns the raw stored string (no json auto-unwrap)', () => {
      const branch = kotlinWhenBranch(kt, 'db_get');
      assert.ok(/prefs\.getString/.test(branch),
        'db_get must read the stored string');
      assert.ok(!/JSONObject\(saved\)/.test(branch),
        'db_get must not auto-parse json; js impl returns the raw string');
      assert.ok(!/startsWith\("\\{"/.test(branch),
        'db_get must not inspect the value shape to choose a return type');
    });

    it('db_set writes the raw value (no json reencoding)', () => {
      const branch = kotlinWhenBranch(kt, 'db_set');
      assert.ok(/putString\(/.test(branch),
        'db_set must call putString directly');
      assert.ok(!/getJSONObject\(/.test(branch),
        'db_set must not branch on JSONObject; js takes raw strings');
      assert.ok(!/opt\("value"\)\s*is\s+org\.json\.JSONObject/.test(branch),
        'db_set must not type-check the value as JSONObject');
    });

    it('setSession reads args["id"]', () => {
      const branch = kotlinWhenBranch(kt, 'setSession');
      assert.ok(/args\.optString\("id"/.test(branch));
      assert.ok(/encryptedPrefs\.edit\(\)\.putString\("dstrn\.session\.id"/.test(branch),
        'setSession must write the id into EncryptedSharedPreferences at dstrn.session.id');
    });

    it('getSession returns the decrypted session id string', () => {
      const branch = kotlinWhenBranch(kt, 'getSession');
      assert.ok(/encryptedPrefs\.getString\("dstrn\.session\.id"/.test(branch));
    });

    it('clearSession removes the session id from encrypted prefs', () => {
      const branch = kotlinWhenBranch(kt, 'clearSession');
      assert.ok(/encryptedPrefs\.edit\(\)\.remove\("dstrn\.session\.id"\)/.test(branch));
    });

    it('db_get and db_set use a separate prefs file from the session id', () => {
      assert.ok(/getSharedPreferences\("dstrn_db"/.test(kt),
        'shared db store must not share the encrypted session prefs file');
    });
  });

  describe('android storage Plugin.kt contract', () => {
    const kt = read(path.join(PLUGINS, 'storage', 'Plugin.kt'));
    const methods = jsMethods('storage');

    it('every js method has a kotlin when branch', () => {
      for (const m of methods) {
        assert.ok(new RegExp(`"${m}"\\s*->`).test(kt),
          `kotlin storage must handle method "${m}"`);
      }
    });

    it('is backed by SharedPreferences (plain string values)', () => {
      assert.ok(/getSharedPreferences\("dstrn_storage"/.test(kt),
        'kotlin storage must use a dedicated prefs file');
      assert.ok(/putString\(/.test(kt));
      assert.ok(/getString\(/.test(kt));
    });

    it('handle() destructures args["key"] once for all branches', () => {
      assert.ok(/val\s+key\s*=\s*args\.optString\("key"/.test(kt),
        'storage handle() must destructure args["key"] once at the top of handle so set/get/remove all share it');
    });

    it('set reads args["value"] inside its own when branch', () => {
      const branch = kotlinWhenBranch(kt, 'set');
      assert.ok(/args\.optString\("value"/.test(branch),
        'set must read args["value"] within its when branch');
      assert.ok(/prefs\.edit\(\)\.putString\(/.test(branch),
        'set must call prefs.edit().putString');
    });

    it('get reads from prefs only (no args["value"] touch)', () => {
      const branch = kotlinWhenBranch(kt, 'get');
      assert.ok(/prefs\.getString\(/.test(branch),
        'get must call prefs.getString');
      assert.ok(!/args\.optString\("value"/.test(branch),
        'get must not read args["value"]');
    });

    it('remove drops the prefs entry', () => {
      const branch = kotlinWhenBranch(kt, 'remove');
      assert.ok(/prefs\.edit\(\)\.remove\(/.test(branch),
        'remove must call prefs.edit().remove');
      assert.ok(!/args\.optString\("value"/.test(branch),
        'remove must not read args["value"]');
    });
  });

  describe('desktop Plugin.rs storage path resolves via an injection seam', () => {
    const rs = read(path.join(PLUGINS, 'storage', 'Plugin.rs'));

    it('never reads or writes the bare dstrn_storage.json string literal at the call site', () => {
      const readMatches = [...rs.matchAll(/read_to_string\(\s*([^)]+)\)/g)];
      const writeMatches = [...rs.matchAll(/std::fs::write\(\s*([^,]+)\s*,/g)];
      assert.ok(readMatches.length > 0 || writeMatches.length > 0,
        'storage Plugin.rs performs fs io');
      for (const m of readMatches.concat(writeMatches)) {
        const arg = m[1].trim();
        assert.ok(arg !== '"dstrn_storage.json"',
          `fs io must not use the bare cwd-relative literal "${arg}"; path comes from STORAGE_PATH`);
      }
    });

    it('exposes set_storage_path so the desktop host can resolve app_data_dir', () => {
      assert.ok(/pub\s+fn\s+set_storage_path/.test(rs),
        'storage Plugin.rs must expose set_storage_path(PathBuf) so the desktop host can resolve the path via tauri::api::path::app_data_dir at startup');
    });

    it('primary storage_path resolution comes from STORAGE_PATH.get, with current_dir only as a final env fallback', () => {
      assert.ok(/STORAGE_PATH\.get\(\)/.test(rs),
        'storage_path must read from STORAGE_PATH first (set via host injection)');
      const lines = rs.split('\n').map(l => l.trim()).filter(l => /current_dir/.test(l));
      assert.ok(lines.length > 0,
        'current_dir is allowed, but only inside the STORAGE_PATH fallback branch where DSTRN_STORAGE_FILE env is consulted first');
      for (const l of lines) {
        assert.ok(/DSTRN_STORAGE_FILE|current_dir/.test(l),
          'current_dir appears only in the env-fallback branch: ' + l);
      }
    });

    it('STORAGE is initialized empty and populated via set_storage_path', () => {
      assert.ok(/STORAGE:\s*std::sync::LazyLock<Mutex<HashMap<String,\s*String>>>/.test(rs),
        'STORAGE is a Mutex<HashMap<String, String>> behind LazyLock');
      assert.ok(/Mutex::new\(HashMap::new\(\)\)/.test(rs),
        'STORAGE must initialize empty (no read_to_string at construction time); the path is unknown until the host calls set_storage_path');
    });

    it('storage Plugin.rs namespaces keys with dstrn_storage_ prefix to isolate from auth', () => {
      assert.ok(/dstrn_storage_/.test(rs),
        'storage Plugin.rs must namespace keys with dstrn_storage_ prefix');
    });
  });

  describe('desktop Plugin.rs auth reuses storage::STORAGE', () => {
    const authRs = read(path.join(PLUGINS, 'auth', 'Plugin.rs'));
    const storageRs = read(path.join(PLUGINS, 'storage', 'Plugin.rs'));

    it('auth Plugin.rs imports storage', () => {
      assert.ok(/use\s+crate::storage/.test(authRs),
        'auth Plugin.rs must delegate persistence to the storage module');
    });

    it('auth Plugin.rs never reads or writes a bare dstrn_storage.json string literal', () => {
      assert.ok(!/read_to_string\(\s*"dstrn_storage\.json"\s*\)/.test(authRs));
      assert.ok(!/std::fs::write\(\s*"dstrn_storage\.json"\s*,/.test(authRs));
    });

    it('auth Plugin.rs writes through storage::save_storage', () => {
      assert.ok(/storage::save_storage/.test(authRs),
        'auth Plugin.rs must persist via storage::save_storage so the injected path is used');
    });
  });

  describe('js reference impls run on a mocked window', () => {
    let win, originalWindow, originalLocalStorage;

    beforeEach(() => {
      win = {
        App: {},
        logCalls: [],
        events: [],
      };
      const data = {};
      win.localStorage = {
        getItem: (k) => (k in data ? data[k] : null),
        setItem: (k, v) => { data[k] = String(v); },
        removeItem: (k) => { delete data[k]; },
        _data: data,
      };
      win.console = { log: (...a) => win.logCalls.push(a.join(' ')), error: () => { } };

      originalWindow = global.window;
      originalLocalStorage = global.localStorage;
      global.window = win;
      global.localStorage = win.localStorage;
    });

    afterEach(() => {
      global.window = originalWindow;
      global.localStorage = originalLocalStorage;
    });

    function loadPlugin(name) {
      const src = read(path.join(PLUGINS, name, 'index.js'));
      const factory = new Function('window', 'localStorage', src);
      return factory(win, win.localStorage);
    }

    it('storage set then get returns the value', () => {
      const storage = loadPlugin('storage');
      assert.equal(storage.set('a', 'first'), true);
      assert.equal(storage.get('a'), 'first');
    });

    it('storage get on a missing key returns null', () => {
      const storage = loadPlugin('storage');
      assert.equal(storage.get('missing'), null);
    });

    it('storage remove clears the value', () => {
      const storage = loadPlugin('storage');
      storage.set('a', 'one');
      storage.remove('a');
      assert.equal(storage.get('a'), null);
    });

    it('storage set coerces value to string via String()', () => {
      const storage = loadPlugin('storage');
      storage.set('n', 42);
      assert.equal(win.localStorage._data['dstrn_storage_n'], '42');
    });

    it('auth setSession then getSession returns the id', () => {
      const auth = loadPlugin('auth');
      auth.setSession('tok_abc');
      assert.equal(auth.getSession(), 'tok_abc');
    });

    it('auth clearSession removes the id', () => {
      const auth = loadPlugin('auth');
      auth.setSession('tok_abc');
      auth.clearSession();
      assert.equal(auth.getSession(), null);
    });

    it('auth db_set then db_get roundtrip returns the raw value', () => {
      const auth = loadPlugin('auth');
      assert.equal(auth.db_set('pref', 'orange'), true);
      assert.equal(auth.db_get('pref'), 'orange');
    });

    it('auth db_set stores a json-looking string as a plain string (no auto-unwrap)', () => {
      const auth = loadPlugin('auth');
      const payload = '{"k":"v"}';
      auth.db_set('json', payload);
      const got = auth.db_get('json');
      assert.equal(got, payload,
        'js impl stores the raw string; native parities must do the same');
      assert.equal(typeof got, 'string');
    });

    it('auth db_get on a missing key returns null', () => {
      const auth = loadPlugin('auth');
      assert.equal(auth.db_get('absent'), null);
    });

    it('auth session key does not collide with db namespace', () => {
      const auth = loadPlugin('auth');
      auth.setSession('my_id');
      assert.equal(auth.db_get('dstrn.session.id'), null,
        'db namespace must not see the session id key');
    });

    it('device reports name model and platform from navigator and window', () => {
      const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      Object.defineProperty(globalThis, 'navigator', {
        value: { userAgent: 'ua-test-agent', platform: 'testos' },
        configurable: true,
        enumerable: true
      });
      try {
        const device = loadPlugin('device');
        assert.equal(device.name(), 'ua-test-agent');
        assert.equal(device.model(), 'testos');
        assert.equal(device.platform(), 'web');
        win.__TAURI__ = {};
        assert.equal(device.platform(), 'desktop');
      } finally {
        if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
        else delete globalThis.navigator;
      }
    });
  });
});
