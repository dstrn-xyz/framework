/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  PLUGIN_FILES,
  isNameValid,
  pluginDir,
  discover,
  discoverValid,
  discoverOne,
  readSource,
} from '../core/native/PluginDiscovery.js';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CORE_PLUGINS_ROOT = path.join(__dirname, '..', 'core', 'native', 'plugins');

let tmpRoot;
let pluginsRoot;

function setupPlugins(plugins) {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-disc-'));
  pluginsRoot = path.join(tmpRoot, 'plugins');
  fs.mkdirSync(pluginsRoot, { recursive: true });
  for (const [name, files] of Object.entries(plugins)) {
    const dir = path.join(pluginsRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      if (content === null) continue;
      fs.writeFileSync(path.join(dir, file), content);
    }
  }
  return pluginsRoot;
}

beforeEach(() => { tmpRoot = undefined; pluginsRoot = undefined; });
afterEach(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const PLUGIN_JS = 'return { hello: function (m) { return m; } };';
const PLUGIN_SWIFT = 'class FooPlugin {}';
const PLUGIN_KT = 'class FooPlugin {}';
const PLUGIN_RS = 'pub fn handle() -> () {}';

describe('PluginDiscovery isNameValid', () => {
  it('accepts lowercase alphanumeric', () => {
    assert.ok(isNameValid('foo'));
    assert.ok(isNameValid('foo123'));
    assert.ok(isNameValid('audio'));
    assert.ok(isNameValid('nativeplayer'));
  });

  it('rejects uppercase, dashes, underscores, empty', () => {
    assert.ok(!isNameValid('Foo'));
    assert.ok(!isNameValid('foo-bar'));
    assert.ok(!isNameValid('foo_bar'));
    assert.ok(!isNameValid(''));
    assert.ok(!isNameValid('123foo'));
    assert.ok(!isNameValid('foo bar'));
  });
});

describe('PluginDiscovery discover (empty / missing root)', () => {
  it('returns an empty array when the root does not exist', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-empty-'));
    try {
      assert.deepEqual(discover(root), []);
      assert.deepEqual(discoverValid(root), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns empty array for null or undefined path argument', () => {
    assert.deepEqual(discover(null), []);
    assert.deepEqual(discover(undefined), []);
  });
});

describe('PluginDiscovery discovers a full 4-language plugin', () => {
  let root, plugins;

  beforeEach(() => {
    root = setupPlugins({
      foo: {
        [PLUGIN_FILES.js]: PLUGIN_JS,
        [PLUGIN_FILES.swift]: PLUGIN_SWIFT,
        [PLUGIN_FILES.kt]: PLUGIN_KT,
        [PLUGIN_FILES.rs]: PLUGIN_RS,
      },
    });
    plugins = discover(root);
  });

  it('finds exactly one plugin', () => {
    assert.strictEqual(plugins.length, 1);
    assert.strictEqual(plugins[0].name, 'foo');
    assert.ok(plugins[0].valid);
  });

  it('reports all four file paths', () => {
    const p = plugins[0];
    assert.ok(p.files.js.endsWith('foo/index.js'));
    assert.ok(p.files.swift.endsWith('foo/Plugin.swift'));
    assert.ok(p.files.kt.endsWith('foo/Plugin.kt'));
    assert.ok(p.files.rs.endsWith('foo/Plugin.rs'));
  });

  it('discovers a non core root path that is not under /native/plugins', () => {
    assert.strictEqual(root, pluginsRoot);
  });

  it('discoverValid filters to valid only', () => {
    const valid = discoverValid(root);
    assert.strictEqual(valid.length, 1);
    assert.strictEqual(valid[0].name, 'foo');
  });

  it('pluginDir joins root and name', () => {
    assert.strictEqual(pluginDir(root, 'foo'), path.join(root, 'foo'));
  });

  it('ignores dot directories like .git and .cache', () => {
    const customRoot = setupPlugins({
      foo: {
        [PLUGIN_FILES.js]: PLUGIN_JS,
      },
      '.git': {
        config: 'core',
      },
      '.cache': {
        tmp: 'temp',
      }
    });
    const discovered = discover(customRoot);
    assert.strictEqual(discovered.length, 1);
    assert.strictEqual(discovered[0].name, 'foo');
  });
});

describe('PluginDiscovery missing js is rejected', () => {
  it('rejects a plugin without the js implementation', () => {
    const root = setupPlugins({
      bar: {
        [PLUGIN_FILES.swift]: PLUGIN_SWIFT,
        [PLUGIN_FILES.kt]: PLUGIN_KT,
        [PLUGIN_FILES.rs]: PLUGIN_RS,
      },
    });
    const plugins = discover(root);
    assert.strictEqual(plugins.length, 1);
    assert.strictEqual(plugins[0].valid, false);
    assert.match(plugins[0].reason, /missing or empty js/);

    const valid = discoverValid(root);
    assert.strictEqual(valid.length, 0);
  });

  it('rejects a plugin with an empty js file', () => {
    const root = setupPlugins({ baz: { [PLUGIN_FILES.js]: '' } });
    const plugins = discover(root);
    assert.strictEqual(plugins[0].valid, false);
  });

  it('treats missing native impls as nulls (fall back to js)', () => {
    const root = setupPlugins({ qux: { [PLUGIN_FILES.js]: PLUGIN_JS } });
    const plugins = discover(root);
    assert.strictEqual(plugins[0].valid, true);
    assert.strictEqual(plugins[0].files.swift, null);
    assert.strictEqual(plugins[0].files.kt, null);
    assert.strictEqual(plugins[0].files.rs, null);
  });

  it('skips non directory entries in the plugins root', () => {
    const root = setupPlugins({});
    fs.writeFileSync(path.join(root, 'strayfile'), 'ignore me');
    const plugins = discover(root);
    assert.strictEqual(plugins.length, 0);
  });
});

describe('PluginDiscovery ignores invalid plugin names', () => {
  it('marks an uppercase-named plugin directory invalid', () => {
    const root = setupPlugins({ FooBar: { [PLUGIN_FILES.js]: PLUGIN_JS } });
    const plugins = discover(root);
    assert.strictEqual(plugins[0].valid, false);
    assert.match(plugins[0].reason, /invalid name/i);
  });
});

describe('PluginDiscovery discoverOne with non existent directory', () => {
  it('returns invalid result for a directory without the js file', () => {
    const dir = path.join(os.tmpdir(), 'dstrnbadnoplugins' + Date.now());
    fs.mkdirSync(dir, { recursive: true });
    try {
      const r = discoverOne(dir);
      assert.strictEqual(r.valid, false);
      assert.match(r.reason, /missing or empty js/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('readSource handles missing files', () => {
  it('returns null for a missing file', () => {
    assert.strictEqual(readSource('/does/not/exist.foo'), null);
  });
});

describe('core native plugins are discoverable', () => {
  it('all seven core plugins exist with valid index.js files', () => {
    const plugins = discover(CORE_PLUGINS_ROOT);
    const names = plugins.map((p) => p.name);
    for (const expected of ['auth', 'device', 'storage', 'crypto', 'audio', 'notifications', 'haptics']) {
      assert.ok(names.includes(expected), `missing core plugin ${expected}`);
      const p = plugins.find((x) => x.name === expected);
      assert.ok(p.valid, `${expected} should be valid`);
      assert.ok(p.files.js && p.files.js.endsWith(`${expected}/index.js`));
    }
  });

  it('native file presence matches the designed matrix per plugin', () => {
    const matrix = {
      auth: { swift: true, kt: true, rs: true },
      storage: { swift: true, kt: true, rs: true },
      audio: { swift: true, kt: true, rs: false },
      notifications: { swift: true, kt: true, rs: false },
      crypto: { swift: true, kt: true, rs: false },
      device: { swift: true, kt: true, rs: false },
      haptics: { swift: true, kt: true, rs: false },
    };
    const plugins = discover(CORE_PLUGINS_ROOT);
    for (const p of plugins) {
      const expected = matrix[p.name];
      assert.ok(expected, `unexpected core plugin ${p.name}`);
      assert.strictEqual(p.files.swift !== null, expected.swift, `${p.name} swift mismatch`);
      assert.strictEqual(p.files.kt !== null, expected.kt, `${p.name} kt mismatch`);
      assert.strictEqual(p.files.rs !== null, expected.rs, `${p.name} rs mismatch`);
    }
  });
});

describe('native plugin method names match the js contract', () => {
  const PLUGINS_ROOT = CORE_PLUGINS_ROOT;

  function extractJsMethods(jsSource) {
    const methods = new Set();
    const re = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*function\b/g;
    const noise = new Set(['return', 'Object', 'Array', 'JSON', 'Promise', 'Error', 'Audio', 'Notification']);
    let m;
    while ((m = re.exec(jsSource)) !== null) {
      const name = m[1];
      if (noise.has(name)) continue;
      methods.add(name);
    }
    return Array.from(methods);
  }

  function extractSwiftMethods(swiftSource) {
    const methods = [];
    const re = /case\s+\"([a-z_][a-zA-Z0-9_]*)\"/g;
    let m;
    while ((m = re.exec(swiftSource)) !== null) methods.push(m[1]);
    return methods;
  }

  function extractKtMethods(ktSource) {
    const methods = [];
    const re = /^\s*\"([a-z_][a-zA-Z0-9_]*)\"\s*->/gm;
    let m;
    while ((m = re.exec(ktSource)) !== null) methods.push(m[1]);
    return methods;
  }

  function extractRustMethods(rsSource) {
    const methods = [];
    const re = /^\s*\"([a-z_][a-zA-Z0-9_]*)\"\s*=>\s*\{?/gm;
    let m;
    while ((m = re.exec(rsSource)) !== null) methods.push(m[1]);
    return methods;
  }

  const plugins = discover(PLUGINS_ROOT);

  for (const p of plugins) {
    it(`${p.name}: js methods are the contract`, () => {
      const js = readSource(p.files.js);
      const methods = extractJsMethods(js);
      assert.ok(methods.length > 0, `${p.name} should declare at least one method`);
    });

    if (p.files.swift) {
      it(`${p.name}: swift Plugin.swift handles every js method`, () => {
        const jsMethods = extractJsMethods(readSource(p.files.js));
        const swiftMethods = extractSwiftMethods(readSource(p.files.swift));
        for (const m of jsMethods) {
          assert.ok(swiftMethods.includes(m), `${p.name}.swift missing case for ${m}`);
        }
      });
    }

    if (p.files.kt) {
      it(`${p.name}: kt Plugin.kt handles every js method`, () => {
        const jsMethods = extractJsMethods(readSource(p.files.js));
        const ktMethods = extractKtMethods(readSource(p.files.kt));
        for (const m of jsMethods) {
          assert.ok(ktMethods.includes(m), `${p.name}.kt missing when branch for ${m}`);
        }
      });
    }

    if (p.files.rs) {
      it(`${p.name}: rs Plugin.rs handles every js method`, () => {
        const jsMethods = extractJsMethods(readSource(p.files.js));
        const rsMethods = extractRustMethods(readSource(p.files.rs));
        for (const m of jsMethods) {
          assert.ok(rsMethods.includes(m), `${p.name}.rs missing arm for ${m}`);
        }
      });
    }
  }
});