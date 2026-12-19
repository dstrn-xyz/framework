/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { test } from 'node:test';
import assert from 'assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRAMEWORK_ROOT = path.join(__dirname, '..', 'core');
const NATIVE_PLUGINS = path.join(FRAMEWORK_ROOT, 'native', 'plugins');

let injected;
async function getInjected() {
  if (!injected) {
    injected = await import(path.join(__dirname, '..', 'core', 'native', 'PluginInjector.js'));
  }
  return injected;
}

const CORE_PLUGINS = ['audio', 'auth', 'crypto', 'device', 'haptics', 'notifications', 'storage'];

function makeTempRuntime() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-splice-'));
  return dir;
}

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function writePlugin(root, name, files) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, file), content);
  }
}

const jsImpl = (methods) => 'return {\n' + methods.map((m) => '  ' + m + ': function () { return true; },').join('\n') + '\n};\n';

test('collectPlugins returns all 7 core plugins when no user plugins root is provided', async () => {
  const { collectPlugins } = await getInjected();
  const plugins = collectPlugins(null);
  const names = plugins.map((p) => p.name);
  assert.deepEqual(names.sort(), CORE_PLUGINS.sort());
});

test('collectPlugins merges user plugins after core plugins', async () => {
  const { collectPlugins } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-user-'));
  fs.mkdirSync(path.join(tmp, 'payments'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'payments', 'index.js'),
    'return { charge: function () { return true; } };\n');
  const plugins = collectPlugins(tmp);
  const names = plugins.map((p) => p.name);
  assert.ok(names.includes('payments'));
  assert.ok(CORE_PLUGINS.every((c) => names.includes(c)));
});

test('jsMethodNames extracts every method declared as name: function', async () => {
  const { collectPlugins, jsMethodNames } = await getInjected();
  const plugins = collectPlugins(null);
  const methodMap = {};
  for (const p of plugins) methodMap[p.name] = jsMethodNames(p);
  assert.deepEqual(methodMap.audio.sort(), ['load', 'play', 'pause', 'resume', 'seek', 'stop', 'setRate', 'setMetadata'].sort());
  assert.deepEqual(methodMap.auth.sort(), ['setSession', 'getSession', 'clearSession', 'db_get', 'db_set'].sort());
  assert.deepEqual(methodMap.crypto.sort(), ['generate', 'sign', 'verify', 'digest', 'export', 'import'].sort());
  assert.deepEqual(methodMap.device.sort(), ['name', 'model', 'platform'].sort());
  assert.deepEqual(methodMap.notifications.sort(), ['cancel', 'requestPermission', 'show'].sort());
  assert.deepEqual(methodMap.storage.sort(), ['get', 'remove', 'set'].sort());
});

test('jsMethodNames extracts modern es6 methods and arrow functions', async () => {
  const { jsMethodNames } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-es6-'));
  const pluginFile = path.join(tmp, 'index.js');
  fs.writeFileSync(pluginFile, `
    return {
      async fetchItems(query) { return []; },
      saveItem(item) { return true; },
      deleteItem: (id) => { return true; },
      clearAll: async () => { return true; },
      status: 'active'
    };
  `);

  const methods = jsMethodNames({
    name: 'custom_es6',
    files: { js: pluginFile }
  });

  assert.deepEqual(methods.sort(), ['fetchItems', 'saveItem', 'deleteItem', 'clearAll'].sort());
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('jsMethodNames preserves methods when code contains URLs with double slashes', async () => {
  const { jsMethodNames } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-url-'));
  const pluginFile = path.join(tmp, 'index.js');
  fs.writeFileSync(pluginFile, `
    const apiEndpoint = "https://api.example.com/v1";
    // single line comment
    /* multi line comment */
    return {
      fetchData() {
        return fetch("https://service.internal/path");
      },
      submitData: async (payload) => {
        return true;
      }
    };
  `);

  const methods = jsMethodNames({
    name: 'custom_url',
    files: { js: pluginFile }
  });

  assert.deepEqual(methods.sort(), ['fetchData', 'submitData'].sort());
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('jsMethodNames ignores nested methods inside function bodies', async () => {
  const { jsMethodNames } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-nested-'));
  const pluginFile = path.join(tmp, 'index.js');
  fs.writeFileSync(pluginFile, `
    function helper() { return { helperMethod() {} }; }
    return {
      run() {
        const nested = { ignoredMethod() {} };
        return true;
      }
    };
  `);

  const methods = jsMethodNames({
    name: 'custom_nested',
    files: { js: pluginFile }
  });

  assert.deepEqual(methods, ['run']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('jsMethodNames extracts methods from generated plugin template and handles empty return', async () => {
  const { jsMethodNames } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-tpl-'));
  const tplFile = path.join(tmp, 'index.js');
  const emptyFile = path.join(tmp, 'empty.js');
  const tplContent = fs.readFileSync(path.resolve('core/templates/native_plugin_js.tpl'), 'utf8');
  fs.writeFileSync(tplFile, tplContent);
  fs.writeFileSync(emptyFile, 'return {};');

  const tplMethods = jsMethodNames({ name: 'tpl', files: { js: tplFile } });
  assert.deepEqual(tplMethods, ['hello']);

  const emptyMethods = jsMethodNames({ name: 'empty', files: { js: emptyFile } });
  assert.deepEqual(emptyMethods, []);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('buildNativeMethodsMapping only includes plugins with a native file for that platform', async () => {
  const { buildNativeMethodsMapping } = await getInjected();
  const desktop = buildNativeMethodsMapping('desktop', null);
  assert.deepEqual(Object.keys(desktop).sort(), ['auth', 'storage'].sort(),
    'desktop only ships auth+storage as native; audio/crypto/device/haptics/notifications fall back to JS');
  assert.deepEqual(desktop.auth.sort(), ['setSession', 'getSession', 'clearSession', 'db_get', 'db_set'].sort());
  assert.deepEqual(desktop.storage.sort(), ['get', 'remove', 'set'].sort());

  const ios = buildNativeMethodsMapping('ios', null);
  assert.deepEqual(Object.keys(ios).sort(), CORE_PLUGINS.sort(),
    'ios ships all 7 core plugins as native');

  const android = buildNativeMethodsMapping('android', null);
  assert.deepEqual(Object.keys(android).sort(), CORE_PLUGINS.sort(),
    'android ships all 7 core plugins as native');
});

test('buildNativeMethodsMapping registers only declared branches per platform and ignores nested switches', async () => {
  const { buildNativeMethodsMapping } = await getInjected();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-native-'));
  try {
    writePlugin(root, 'payments', {
      'index.js': jsImpl(['charge', 'refund', 'status']),
      'Plugin.swift': [
        'struct PaymentsPlugin {',
        '    weak var bridge: Bridge?',
        '    func handle(method: String, params: [String: Any], callId: String) {',
        '        switch method {',
        '        case "charge":',
        '            switch params["style"] as? String ?? "" {',
        '            case "refund":',
        '                bridge?.resolve(callId: callId, result: true)',
        '            default:',
        '                bridge?.resolve(callId: callId, result: true)',
        '            }',
        '        default:',
        '            bridge?.reject(callId: callId, error: "payments: unknown method \\(method)")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
      'Plugin.kt': [
        'class PaymentsPlugin(private val context: Context, private val bridge: Bridge) {',
        '    fun handle(method: String, args: org.json.JSONObject, callId: String) {',
        '        when (method) {',
        '            "charge" -> bridge.resolve(callId, true)',
        '            "refund" -> bridge.resolve(callId, true)',
        '            else -> bridge.reject(callId, "payments: unknown method $method")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
      'Plugin.rs': [
        'pub fn handle(method: &str, params: &serde_json::Value) -> (bool, serde_json::Value, serde_json::Value) {',
        '    match method {',
        '        "refund" => (true, serde_json::json!(true), serde_json::json!(null)),',
        '        "status" => (true, serde_json::json!(true), serde_json::json!(null)),',
        '        _ => (false, serde_json::json!(null), serde_json::json!("payments: unknown method")),',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
    writePlugin(root, 'greeter', {
      'index.js': jsImpl(['hello', 'bye']),
      'Plugin.swift': [
        'class GreeterPlugin {',
        '    weak var bridge: Bridge?',
        '    func handle(method: String, params: [String: Any], callId: String) {',
        '        if method == "hello" {',
        '            bridge?.resolve(callId: callId, result: true)',
        '        } else {',
        '            bridge?.reject(callId: callId, error: "unknown method: \\(method)")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
    writePlugin(root, 'blank', {
      'index.js': jsImpl(['ping']),
      'Plugin.swift': [
        'struct BlankPlugin {',
        '    weak var bridge: Bridge?',
        '    func handle(method: String, params: [String: Any], callId: String) {',
        '        switch method {',
        '        default:',
        '            bridge?.reject(callId: callId, error: "blank: unknown method \\(method)")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });

    const ios = buildNativeMethodsMapping('ios', root);
    assert.deepEqual(ios.payments, ['charge'], 'nested swift case must not register refund');
    assert.deepEqual(ios.greeter, ['hello'], 'if-form dispatch registers only the compared method');
    assert.strictEqual(ios.blank, undefined, 'native file with no declared branches registers nothing');

    const android = buildNativeMethodsMapping('android', root);
    assert.deepEqual([...android.payments].sort(), ['charge', 'refund']);

    const desktop = buildNativeMethodsMapping('desktop', root);
    assert.deepEqual([...desktop.payments].sort(), ['refund', 'status']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildNativeMethodsMapping keeps every core plugin method registered on ios and android', async () => {
  const { buildNativeMethodsMapping } = await getInjected();
  const ios = buildNativeMethodsMapping('ios', null);
  assert.deepEqual([...ios.storage].sort(), ['get', 'remove', 'set']);
  assert.deepEqual([...ios.crypto].sort(), ['digest', 'export', 'generate', 'import', 'sign', 'verify']);
  assert.deepEqual([...ios.haptics].sort(), ['impact', 'notification', 'selection', 'vibrate']);
  const android = buildNativeMethodsMapping('android', null);
  assert.deepEqual([...android.audio].sort(), ['load', 'pause', 'play', 'resume', 'seek', 'setMetadata', 'setRate', 'stop']);
});

test('buildNativeMethodsMapping requires the dispatch subject to be the handle param', async () => {
  const { buildNativeMethodsMapping } = await getInjected();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-native-'));
  try {
    writePlugin(root, 'switchfirst', {
      'index.js': jsImpl(['charge', 'refund', 'status']),
      'Plugin.swift': [
        'struct SwitchfirstPlugin {',
        '    weak var bridge: Bridge?',
        '    func handle(method: String, params: [String: Any], callId: String) {',
        '        let style = params["style"] as? String ?? ""',
        '        switch style {',
        '        case "refund":',
        '            bridge?.resolve(callId: callId, result: true)',
        '        default:',
        '            break',
        '        }',
        '        switch method {',
        '        case "charge":',
        '            bridge?.resolve(callId: callId, result: true)',
        '        default:',
        '            bridge?.reject(callId: callId, error: "switchfirst: unknown method \\(method)")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
    writePlugin(root, 'onlylocal', {
      'index.js': jsImpl(['charge', 'refund']),
      'Plugin.swift': [
        'struct OnlylocalPlugin {',
        '    weak var bridge: Bridge?',
        '    func handle(method: String, params: [String: Any], callId: String) {',
        '        let style = params["style"] as? String ?? ""',
        '        switch style {',
        '        case "charge":',
        '            bridge?.resolve(callId: callId, result: true)',
        '        default:',
        '            bridge?.reject(callId: callId, error: "onlylocal: unknown method \\(method)")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
    writePlugin(root, 'onlylocalkt', {
      'index.js': jsImpl(['charge', 'refund']),
      'Plugin.kt': [
        'class OnlylocalktPlugin(private val context: Context, private val bridge: Bridge) {',
        '    fun handle(method: String, args: org.json.JSONObject, callId: String) {',
        '        val kind = args.optString("kind", "")',
        '        when (kind) {',
        '            "charge" -> bridge.resolve(callId, true)',
        '            else -> bridge.reject(callId, "onlylocalkt: unknown method $method")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
    writePlugin(root, 'onlylocalrs', {
      'index.js': jsImpl(['charge', 'refund']),
      'Plugin.rs': [
        'pub fn handle(method: &str, params: &serde_json::Value) -> (bool, serde_json::Value, serde_json::Value) {',
        '    let kind = params["kind"].as_str().unwrap_or("");',
        '    match kind {',
        '        "charge" => (true, serde_json::json!(true), serde_json::json!(null)),',
        '        _ => (false, serde_json::json!(null), serde_json::json!("onlylocalrs: unknown method")),',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
    writePlugin(root, 'mixedform', {
      'index.js': jsImpl(['charge', 'refund', 'status']),
      'Plugin.swift': [
        'struct MixedformPlugin {',
        '    weak var bridge: Bridge?',
        '    func handle(method: String, params: [String: Any], callId: String) {',
        '        let style = params["style"] as? String ?? ""',
        '        switch style {',
        '        case "refund":',
        '            break',
        '        default:',
        '            break',
        '        }',
        '        if method == "charge" {',
        '            bridge?.resolve(callId: callId, result: true)',
        '        } else if method == "status" {',
        '            bridge?.resolve(callId: callId, result: true)',
        '        } else {',
        '            bridge?.reject(callId: callId, error: "mixedform: unknown method \\(method)")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
    writePlugin(root, 'subjectless', {
      'index.js': jsImpl(['charge', 'refund']),
      'Plugin.kt': [
        'class SubjectlessPlugin(private val context: Context, private val bridge: Bridge) {',
        '    fun handle(method: String, args: org.json.JSONObject, callId: String) {',
        '        when {',
        '            method == "charge" -> bridge.resolve(callId, true)',
        '            else -> bridge.reject(callId, "subjectless: unknown method $method")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });

    const ios = buildNativeMethodsMapping('ios', root);
    assert.deepEqual(ios.switchfirst, ['charge'], 'later dispatch on method wins over earlier local switch');
    assert.strictEqual(ios.onlylocal, undefined, 'only dispatch on a local registers nothing');
    assert.deepEqual(ios.mixedform, ['charge', 'status'], 'inner local switch cases must not register over if-form comparisons');

    const android = buildNativeMethodsMapping('android', root);
    assert.strictEqual(android.onlylocalkt, undefined, 'only when on a local registers nothing');
    assert.deepEqual(android.subjectless, ['charge'], 'subject-less when keeps working through comparisons');

    const desktop = buildNativeMethodsMapping('desktop', root);
    assert.strictEqual(desktop.onlylocalrs, undefined, 'only match on a local registers nothing');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildNativeMethodsMapping ignores triple quoted string content', async () => {
  const { buildNativeMethodsMapping } = await getInjected();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-native-'));
  try {
    writePlugin(root, 'ktraw', {
      'index.js': jsImpl(['charge', 'refund', 'status']),
      'Plugin.kt': [
        'class KtrawPlugin(private val context: Context, private val bridge: Bridge) {',
        '    fun handle(method: String, args: org.json.JSONObject, callId: String) {',
        '        val banner = """{ "status" -> } // { """',
        '        when (method) {',
        '            "charge" -> {',
        '                val body = """} { "refund" -> { """',
        '                bridge.resolve(callId, body)',
        '            }',
        '            else -> bridge.reject(callId, "ktraw: unknown method $method")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
    writePlugin(root, 'swiftraw', {
      'index.js': jsImpl(['charge', 'refund', 'status']),
      'Plugin.swift': [
        'struct SwiftrawPlugin {',
        '    weak var bridge: Bridge?',
        '    func handle(method: String, params: [String: Any], callId: String) {',
        '        let banner = """{ "status": } // { """',
        '        switch method {',
        '        case "charge":',
        '            let body = """} { "refund": """',
        '            bridge?.resolve(callId: callId, result: body)',
        '        default:',
        '            bridge?.reject(callId: callId, error: "swiftraw: unknown method \\(method)")',
        '        }',
        '    }',
        '}',
        '',
      ].join('\n'),
    });

    const android = buildNativeMethodsMapping('android', root);
    assert.deepEqual(android.ktraw, ['charge'], 'triple quoted content must not register phantom kotlin methods');

    const ios = buildNativeMethodsMapping('ios', root);
    assert.deepEqual(ios.swiftraw, ['charge'], 'triple quoted content must not register phantom swift methods');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ios splice and polyfill follow the init-renamed source folder', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const { default: PolyfillBuilder } = await import('../console/commands/Native/PolyfillBuilder.js');
  const runtime = makeTempRuntime();
  try {
    fs.mkdirSync(path.join(runtime, 'myapp'), { recursive: true });
    fs.writeFileSync(path.join(runtime, 'myapp', 'ViewController.swift'), 'shell');

    spliceNativeImplementation('ios', runtime, null);
    assert.ok(fileExists(path.join(runtime, 'myapp', 'Plugins.swift')), 'Plugins.swift lands in the renamed source folder');
    assert.ok(!fs.existsSync(path.join(runtime, 'dframework')), 'no template-named tree is recreated');

    PolyfillBuilder.injectIos(runtime, null);
    assert.ok(fileExists(path.join(runtime, 'myapp', 'polyfill', 'bridge.js')), 'polyfill lands in the renamed source folder');
    assert.ok(!fs.existsSync(path.join(runtime, 'dframework')), 'polyfill stays out of the template-named tree');
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('ios splice writes Plugins.swift containing every plugin struct and a PluginRegistry dispatch', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const runtime = makeTempRuntime();
  try {
    spliceNativeImplementation('ios', runtime, null);
    const pluginsFile = path.join(runtime, 'dframework', 'Plugins.swift');
    assert.ok(fileExists(pluginsFile), 'Plugins.swift generated');

    const src = fs.readFileSync(pluginsFile, 'utf8');

    CORE_PLUGINS.forEach((p) => {
      const cap = p.charAt(0).toUpperCase() + p.slice(1);
      assert.ok(src.includes('struct ' + cap + 'Plugin') || src.includes('class ' + cap + 'Plugin'),
        'Plugins.swift contains the ' + cap + 'Plugin type');
      assert.ok(src.includes('case "' + p + '":'),
        'Plugins.swift dispatches to ' + p);
    });

    assert.ok(src.includes('class PluginRegistry'),
      'Plugins.swift declares the PluginRegistry');
    assert.ok(src.includes('func dispatch(name: String, method: String, params: [String: Any], callId: String, bridge: Bridge?)'),
      'PluginRegistry has the dispatch function');
    assert.ok(src.includes('func nativeMethodsMapping() -> [String: [String]]'),
      'PluginRegistry has nativeMethodsMapping');

    const importLines = src.split('\n').filter((l) => /^import\s+\w+/.test(l.trim()));
    const seen = new Set();
    for (const l of importLines) {
      const name = l.trim().match(/^import\s+(\w+)/)[1];
      assert.ok(!seen.has(name), 'duplicate import: ' + name);
      seen.add(name);
    }
    for (const expected of ['Foundation', 'Security', 'UIKit', 'AVFoundation', 'MediaPlayer', 'UserNotifications', 'CryptoKit']) {
      assert.ok(seen.has(expected), 'import for ' + expected + ' present');
    }
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('ios Plugins.swift contains no TODO markers', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const runtime = makeTempRuntime();
  try {
    spliceNativeImplementation('ios', runtime, null);
    const src = fs.readFileSync(path.join(runtime, 'dframework', 'Plugins.swift'), 'utf8');
    assert.ok(!/TODO/.test(src), 'Plugins.swift has no TODO stubs');
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('the runtime template host files carry no TODO markers', () => {
  const runtimeDir = path.join(FRAMEWORK_ROOT, '..', 'runtimes');
  const hosts = [
    path.join(runtimeDir, 'ios', 'dframework', 'ViewController.swift'),
    path.join(runtimeDir, 'ios', 'dframework', 'AppDelegate.swift'),
    path.join(runtimeDir, 'ios', 'dframework', 'Bridge.swift'),
    path.join(runtimeDir, 'android', 'app', 'src', 'main', 'java', 'com', 'dframework', 'MainActivity.kt'),
    path.join(runtimeDir, 'android', 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Bridge.kt'),
    path.join(runtimeDir, 'desktop', 'src-tauri', 'src', 'main.rs'),
    path.join(runtimeDir, 'desktop', 'src-tauri', 'src', 'bridge.rs'),
  ];
  for (const p of hosts) {
    assert.ok(fileExists(p), 'host file exists: ' + p);
    const src = fs.readFileSync(p, 'utf8');
    assert.ok(!/TODO/.test(src), 'no TODO marker left in ' + p);
  }
});

test('android splice writes Plugins.kt and dispatch is wired', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const runtime = makeTempRuntime();
  try {
    spliceNativeImplementation('android', runtime, null);
    const pluginsFile = path.join(runtime, 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Plugins.kt');
    assert.ok(fileExists(pluginsFile), 'Plugins.kt generated');

    const src = fs.readFileSync(pluginsFile, 'utf8');

    CORE_PLUGINS.forEach((p) => {
      const cap = p.charAt(0).toUpperCase() + p.slice(1);
      assert.ok(src.includes('class ' + cap + 'Plugin'),
        'Plugins.kt contains the ' + cap + 'Plugin class');
      assert.ok(src.includes('"' + p + '" -> '),
        'Plugins.kt dispatches to ' + p);
    });

    assert.ok(/package\s+com\.dframework\.native/.test(src),
      'Plugins.kt belongs to the com.dframework.native package');
    assert.ok(src.includes('class PluginRegistry(private val context: Context, private val bridge: Bridge)'),
      'PluginRegistry takes (context, bridge)');
    assert.ok(src.includes('fun dispatch(module: String, method: String, args: JSONObject, callId: String)'),
      'PluginRegistry has dispatch(module, method, args, callId)');
    assert.ok(src.includes('fun nativeMethodsMapping(): Map<String, Array<String>>'),
      'PluginRegistry has nativeMethodsMapping()');

    const packageLines = src.split('\n').filter((l) => /^package\s+/.test(l.trim()));
    assert.equal(packageLines.length, 1, 'Plugins.kt has exactly one package declaration');

    const importLines = src.split('\n').filter((l) => /^import\s+/.test(l.trim()));
    const seen = new Set();
    for (const l of importLines) {
      const name = l.trim().match(/^import\s+(\S+)/)[1];
      assert.ok(!seen.has(name), 'duplicate import: ' + name);
      seen.add(name);
    }
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('android plugins all expose (context, bridge) constructor shape', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const runtime = makeTempRuntime();
  try {
    spliceNativeImplementation('android', runtime, null);
    const src = fs.readFileSync(path.join(runtime, 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Plugins.kt'), 'utf8');
    CORE_PLUGINS.forEach((p) => {
      const cap = p.charAt(0).toUpperCase() + p.slice(1);
      const re = new RegExp('class ' + cap + 'Plugin\\(private val context:\\s*Context,\\s*private val bridge:\\s*Bridge\\)');
      assert.ok(re.test(src), cap + 'Plugin constructor signature is (context: Context, bridge: Bridge)');
    });
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('desktop splice writes plugins.rs plus per plugin auth.rs and storage.rs files at src-tauri/src', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const runtime = makeTempRuntime();
  try {
    spliceNativeImplementation('desktop', runtime, null);

    const pluginsFile = path.join(runtime, 'src-tauri', 'src', 'plugins.rs');
    assert.ok(fileExists(pluginsFile), 'plugins.rs generated');

    const src = fs.readFileSync(pluginsFile, 'utf8');

    assert.ok(/pub (mod|use crate::)auth;/.test(src), 'plugins.rs declares pub mod auth or pub use crate::auth');
    assert.ok(/pub (mod|use crate::)storage;/.test(src), 'plugins.rs declares pub mod storage or pub use crate::storage');
    assert.ok(!/pub mod audio;/.test(src), 'audio has no Plugin.rs on desktop, falls back to JS');
    assert.ok(!/pub mod crypto;/.test(src), 'crypto has no Plugin.rs on desktop');
    assert.ok(!/pub mod device;/.test(src), 'device has no Plugin.rs on desktop');
    assert.ok(!/pub mod haptics;/.test(src), 'haptics has no Plugin.rs on desktop');
    assert.ok(!/pub mod notifications;/.test(src), 'notifications has no Plugin.rs on desktop');

    assert.ok(src.includes('pub fn dispatch(module: &str, method: &str, params: &serde_json::Value) -> (bool, serde_json::Value, serde_json::Value)'),
      'plugins.rs exposes dispatch()');
    assert.ok(src.includes('"auth" => auth::handle(method, params),') || src.includes('"auth" => crate::auth::handle(method, params),'),
      'dispatch routes auth to handle');
    assert.ok(src.includes('"storage" => storage::handle(method, params),') || src.includes('"storage" => crate::storage::handle(method, params),'),
      'dispatch routes storage to handle');
    assert.ok(/_ => \(false, serde_json::json!\(null\), serde_json::json!\(format!\("native: unknown module \{\}", module\)\)\),/.test(src),
      'dispatch falls back with an unknown-module error');

    assert.ok(src.includes('pub fn native_methods_mapping() -> std::collections::HashMap<String, Vec<String>>'),
      'plugins.rs exposes native_methods_mapping');
    assert.ok(src.includes('map.insert("auth".to_string(), vec!["setSession".to_string(), "getSession".to_string(), "clearSession".to_string(), "db_get".to_string(), "db_set".to_string()])') || src.includes('map.insert("auth".to_string(), vec!["setSession", "getSession", "clearSession", "db_get", "db_set"])'),
      'native_methods_mapping includes auth');
    assert.ok(src.includes('map.insert("storage".to_string(), vec!["get".to_string(), "set".to_string(), "remove".to_string()])') || src.includes('map.insert("storage".to_string(), vec!["get", "set", "remove"])'),
      'native_methods_mapping includes storage');

    assert.ok(fileExists(path.join(runtime, 'src-tauri', 'src', 'auth.rs')),
      'auth.rs copied verbatim');
    assert.ok(fileExists(path.join(runtime, 'src-tauri', 'src', 'storage.rs')),
      'storage.rs copied verbatim');

    const authRs = fs.readFileSync(path.join(runtime, 'src-tauri', 'src', 'auth.rs'), 'utf8');
    assert.ok(/use crate::storage;/.test(authRs),
      'auth.rs uses crate::storage (works since main.rs declares mod storage)');
    assert.ok(/pub fn handle/.test(authRs), 'auth.rs exposes pub fn handle');

    const storageRs = fs.readFileSync(path.join(runtime, 'src-tauri', 'src', 'storage.rs'), 'utf8');
    assert.ok(/pub fn handle/.test(storageRs), 'storage.rs exposes pub fn handle');
    assert.ok(/pub fn set_storage_path/.test(storageRs), 'storage.rs exposes the path injection seam');
    assert.ok(/pub static STORAGE/.test(storageRs), 'storage.rs exposes the static STORAGE lazily');
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('a user plugin with its own Plugin.swift is spliced into the iOS Plugins.swift', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-user-'));
  try {
    fs.mkdirSync(path.join(tmp, 'payments'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'payments', 'index.js'),
      'return { charge: function () { return true; } };\n');
    fs.writeFileSync(path.join(tmp, 'payments', 'Plugin.swift'),
      'struct PaymentsPlugin {\n    var bridge: Bridge?\n    func handle(method: String, params: [String: Any], callId: String) {\n        switch method {\n        case "charge": bridge?.resolve(callId: callId, result: true)\n        default: bridge?.reject(callId: callId, error: "payments: unknown method \\(method)")\n        }\n    }\n}\n');

    const runtime = makeTempRuntime();
    try {
      spliceNativeImplementation('ios', runtime, tmp);
      const src = fs.readFileSync(path.join(runtime, 'dframework', 'Plugins.swift'), 'utf8');
      assert.ok(src.includes('struct PaymentsPlugin'), 'user PaymentsPlugin appears in Plugins.swift');
      assert.ok(src.includes('case "payments":'),
        'dispatch has a payments case');
    } finally {
      fs.rmSync(runtime, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('substituting plugins into native.js produces a window.__dstrn_install_plugins call with every core plugin', async () => {
  const { substitutePlugins } = await getInjected();
  const bridgePath = path.join(FRAMEWORK_ROOT, 'js', 'native.js');
  const bridge = fs.readFileSync(bridgePath, 'utf8');
  const substituted = substitutePlugins(bridge, null);
  assert.ok(substituted.includes('window.__dstrn_install_plugins({'),
    'substitution produced a window.__dstrn_install_plugins call');
  CORE_PLUGINS.forEach((p) => {
    assert.ok(substituted.includes('"' + p + '":'),
      'substituted bridge installs the ' + p + ' plugin');
  });
  assert.ok(!/\/\* @dstrn-plugins \*\//.test(substituted),
    'placeholder marker was consumed, not left in the substituted source');
});

test('NativeConfig.resolveAllowedOrigins returns a deduped array with no trailing slash', async () => {
  const NativeConfig = await import(path.join(__dirname, '..', 'console', 'commands', 'Native', 'NativeConfig.js'));
  NativeConfig.default.reset();
  const origins = NativeConfig.default.resolveAllowedOrigins();
  assert.ok(Array.isArray(origins), 'returns an array');
  assert.ok(origins.every((o) => !o.endsWith('/')), 'origins do not end with a trailing slash');
  assert.ok(new Set(origins).size === origins.length, 'no duplicate origins');
  assert.deepEqual(NativeConfig.default.resolveAllowedOrigins('android'), origins, 'platform argument keeps the same origin set when no platform index is set');
});

test('android splice handles wildcard and aliased kotlin imports properly', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-user-kt-'));
  try {
    fs.mkdirSync(path.join(tmp, 'wildcard'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'wildcard', 'index.js'),
      'return { test: function () { return true; } };\n');
    fs.writeFileSync(path.join(tmp, 'wildcard', 'Plugin.kt'),
      'package com.dframework.native\n\nimport java.util.*\nimport java.net.URL as JavaURL\nimport org.json.JSONObject\n\nclass WildcardPlugin(private val context: Context, private val bridge: Bridge) {\n    fun handle(method: String, args: JSONObject, callId: String) {\n        bridge.resolve(callId, true)\n    }\n}\n');

    const runtime = makeTempRuntime();
    try {
      spliceNativeImplementation('android', runtime, tmp);
      const src = fs.readFileSync(path.join(runtime, 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Plugins.kt'), 'utf8');
      assert.ok(src.includes('import java.util.*'), 'Plugins.kt hoists wildcard import');
      assert.ok(src.includes('import java.net.URL as JavaURL'), 'Plugins.kt hoists aliased import');
      const classBody = src.slice(src.indexOf('class WildcardPlugin'));
      assert.ok(!classBody.includes('import java.util.*'), 'class body does not retain wildcard import');
      assert.ok(!classBody.includes('import java.net.URL'), 'class body does not retain aliased import');
    } finally {
      fs.rmSync(runtime, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('android splice strips custom and nested kotlin package declarations', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-custom-pkg-'));
  try {
    fs.mkdirSync(path.join(tmp, 'custompkg'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'custompkg', 'index.js'),
      'return { test: function () { return true; } };\n');
    fs.writeFileSync(path.join(tmp, 'custompkg', 'Plugin.kt'),
      'package com.dframework.native.plugins;\n\nimport org.json.JSONObject\n\nclass CustompkgPlugin(private val context: Context, private val bridge: Bridge) {\n    fun handle(method: String, args: JSONObject, callId: String) {\n        bridge.resolve(callId, true)\n    }\n}\n');

    const runtime = makeTempRuntime();
    try {
      spliceNativeImplementation('android', runtime, tmp);
      const src = fs.readFileSync(path.join(runtime, 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Plugins.kt'), 'utf8');
      assert.ok(!src.includes('package com.dframework.native.plugins'), 'custom package directive must be stripped from plugin body');
      assert.ok(src.includes('object CustompkgNamespace {'), 'plugin must be wrapped in namespace object');
    } finally {
      fs.rmSync(runtime, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('swift and kotlin splicing isolates plugins within namespaces to avoid top level type collisions', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-collision-'));
  try {
    fs.mkdirSync(path.join(tmp, 'alpha'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'alpha', 'index.js'), 'return { ping: function () { return true; } };\n');
    fs.writeFileSync(path.join(tmp, 'alpha', 'Plugin.swift'), 'struct Helper {}\nstruct AlphaPlugin { var bridge: Bridge?\n func handle(method: String, params: [String: Any], callId: String) {} }\n');
    fs.writeFileSync(path.join(tmp, 'alpha', 'Plugin.kt'), 'class Helper\nclass AlphaPlugin(private val context: Context, private val bridge: Bridge) { fun handle(method: String, args: JSONObject, callId: String) {} }\n');

    fs.mkdirSync(path.join(tmp, 'beta'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'beta', 'index.js'), 'return { pong: function () { return true; } };\n');
    fs.writeFileSync(path.join(tmp, 'beta', 'Plugin.swift'), 'struct Helper {}\nstruct BetaPlugin { var bridge: Bridge?\n func handle(method: String, params: [String: Any], callId: String) {} }\n');
    fs.writeFileSync(path.join(tmp, 'beta', 'Plugin.kt'), 'class Helper\nclass BetaPlugin(private val context: Context, private val bridge: Bridge) { fun handle(method: String, args: JSONObject, callId: String) {} }\n');

    const runtimeIos = makeTempRuntime();
    try {
      spliceNativeImplementation('ios', runtimeIos, tmp);
      const swiftSrc = fs.readFileSync(path.join(runtimeIos, 'dframework', 'Plugins.swift'), 'utf8');
      assert.ok(swiftSrc.includes('enum AlphaNamespace {'), 'Alpha plugin wrapped in namespace');
      assert.ok(swiftSrc.includes('enum BetaNamespace {'), 'Beta plugin wrapped in namespace');
    } finally {
      fs.rmSync(runtimeIos, { recursive: true, force: true });
    }

    const runtimeAndroid = makeTempRuntime();
    try {
      spliceNativeImplementation('android', runtimeAndroid, tmp);
      const ktSrc = fs.readFileSync(path.join(runtimeAndroid, 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Plugins.kt'), 'utf8');
      assert.ok(ktSrc.includes('object AlphaNamespace {'), 'Alpha plugin wrapped in object namespace');
      assert.ok(ktSrc.includes('object BetaNamespace {'), 'Beta plugin wrapped in object namespace');
    } finally {
      fs.rmSync(runtimeAndroid, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('swift and kotlin splicing derives matching class names and variable identifiers', async () => {
  const { spliceNativeImplementation } = await getInjected();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-kebab-'));
  try {
    fs.mkdirSync(path.join(tmp, 'sensor'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'sensor', 'index.js'), 'return { read: function () { return true; } };\n');
    fs.writeFileSync(path.join(tmp, 'sensor', 'Plugin.swift'), 'class SensorPlugin {\n    var bridge: Bridge?\n    func handle(method: String, params: [String: Any], callId: String) {}\n}\n');
    fs.writeFileSync(path.join(tmp, 'sensor', 'Plugin.kt'), 'class SensorPlugin(private val context: Context, private val bridge: Bridge) {\n    fun handle(method: String, args: JSONObject, callId: String) {}\n}\n');

    const runtimeIos = makeTempRuntime();
    try {
      spliceNativeImplementation('ios', runtimeIos, tmp);
      const swiftSrc = fs.readFileSync(path.join(runtimeIos, 'dframework', 'Plugins.swift'), 'utf8');
      assert.ok(swiftSrc.includes('enum SensorNamespace {'));
      assert.ok(swiftSrc.includes('private var sensorPlugin: SensorNamespace.SensorPlugin?'));
      assert.ok(swiftSrc.includes('case "sensor":'));
      assert.ok(swiftSrc.includes('sensorPlugin = SensorNamespace.SensorPlugin(bridge: bridge)'));
    } finally {
      fs.rmSync(runtimeIos, { recursive: true, force: true });
    }

    const runtimeAndroid = makeTempRuntime();
    try {
      spliceNativeImplementation('android', runtimeAndroid, tmp);
      const ktSrc = fs.readFileSync(path.join(runtimeAndroid, 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Plugins.kt'), 'utf8');
      assert.ok(ktSrc.includes('object SensorNamespace {'));
      assert.ok(ktSrc.includes('private val sensorPlugin by lazy { SensorNamespace.SensorPlugin(context, bridge) }'));
      assert.ok(ktSrc.includes('"sensor" -> { sensorPlugin.handle(method, args, callId) }'));
    } finally {
      fs.rmSync(runtimeAndroid, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});