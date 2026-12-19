/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const PLUGINS = path.join(ROOT, 'core', 'native', 'plugins');
const ANDROID_MAIN = path.join(ROOT, 'runtimes', 'android', 'app', 'src', 'main', 'java', 'com', 'dframework');

function read(p) {
  return fs.readFileSync(p, 'utf8');
}

function kotlinBranch(src, methodName) {
  const marker = `"${methodName}" ->`;
  const start = src.indexOf(marker);
  if (start < 0) return '';
  const tail = src.slice(start + marker.length);
  const next = tail.search(/\n\s*"\w+"\s*->|\n\s*else\s*->/);
  return next < 0 ? tail : tail.slice(0, next);
}

describe('android DSTRN_DEV_URL intent extra debug gate', () => {
  const main = read(path.join(ANDROID_MAIN, 'MainActivity.kt'));

  it('both intent reads are gated on BuildConfig.DEBUG', () => {
    assert.ok(/if \(BuildConfig\.DEBUG\) intent\.getStringExtra\("DSTRN_DEV_URL"\) else null/.test(main),
      'startup must ignore the DSTRN_DEV_URL extra in release builds');
    assert.ok(/if \(BuildConfig\.DEBUG\) intent\?\.getStringExtra\("DSTRN_DEV_URL"\) else null/.test(main),
      'onNewIntent must ignore the DSTRN_DEV_URL extra in release builds');
  });

  it('no ungated DSTRN_DEV_URL read remains in MainActivity', () => {
    const lines = main.split('\n').filter(l => l.includes('getStringExtra("DSTRN_DEV_URL")'));
    assert.equal(lines.length, 2, 'expected exactly the startup and onNewIntent reads');
    for (const line of lines) {
      assert.ok(line.includes('BuildConfig.DEBUG'),
        `every DSTRN_DEV_URL read must sit behind the debug gate: ${line.trim()}`);
    }
  });

  it('the developer configured target url path is untouched', () => {
    assert.ok(/R\.string\.dstrn_target_url/.test(main),
      'release builds must still load the build-time spliced target url');
  });

  it('the loaded target url is not rewritten to the emulator host', () => {
    const start = main.indexOf('val targetUrl');
    const end = main.indexOf('if (targetUrl.isNotEmpty()');
    assert.ok(start >= 0 && end > start, 'target url must be resolved before it is used');
    const declaration = main.slice(start, end);
    assert.ok(!/\.replace\(/.test(declaration),
      'the target url must load verbatim; simulate already rewrites the dev url before launch');
    assert.ok(/val targetUrl = if \(devUrl != null\) \{\s*devUrl/.test(main),
      'the dev url intent extra must be loaded as-is');
  });

  it('the bundled fallback page stays reachable', () => {
    assert.ok(/file:\/\/\/android_asset\/static\/index\.html/.test(main),
      'an unreachable target url must still fall back to the bundled static page');
  });
});

describe('android audio crash guard', () => {
  const kt = read(path.join(PLUGINS, 'audio', 'Plugin.kt'));

  for (const method of ['play', 'pause', 'resume', 'seek', 'setRate']) {
    it(`${method} resolves false instead of crashing on a player state error`, () => {
      const branch = kotlinBranch(kt, method);
      assert.ok(branch.length > 0, `${method} branch must exist`);
      assert.ok(/try\s*\{/.test(branch), `${method} body must run inside try/catch`);
      assert.ok(/catch \(e: Exception\)/.test(branch), `${method} must catch player exceptions`);
      assert.ok(/bridge\.resolve\(callId,\s*false\)/.test(branch),
        `${method} must resolve false when the player call throws`);
      const trueAt = branch.indexOf('bridge.resolve(callId, true)');
      const catchAt = branch.indexOf('} catch');
      assert.ok(trueAt >= 0 && catchAt > trueAt,
        `${method} must resolve true inside the try so success and failure cannot both resolve`);
    });
  }
});

describe('android notifications permission request', () => {
  const kt = read(path.join(PLUGINS, 'notifications', 'Plugin.kt'));
  const bridge = read(path.join(ANDROID_MAIN, 'native', 'Bridge.kt'));
  const main = read(path.join(ANDROID_MAIN, 'MainActivity.kt'));

  it('requestPermission asks the bridge requester on API 33 and above when not enabled', () => {
    const branch = kotlinBranch(kt, 'requestPermission');
    assert.ok(branch.length > 0, 'requestPermission branch must exist');
    assert.ok(/Build\.VERSION_CODES\.TIRAMISU/.test(branch),
      'the system request only exists from API 33 up');
    assert.ok(/bridge\.permissionRequester/.test(branch),
      'requestPermission must delegate to the bridge permission requester');
    assert.ok(/POST_NOTIFICATIONS/.test(branch),
      'requestPermission must request the POST_NOTIFICATIONS permission');
  });

  it('requestPermission still resolves from enabled state without a requester', () => {
    const branch = kotlinBranch(kt, 'requestPermission');
    assert.ok(/areNotificationsEnabled\(\)/.test(branch),
      'pre-33 and already-enabled paths must resolve from current state');
    assert.ok(/bridge\.resolve\(callId,\s*"denied"\)/.test(branch),
      'without a wired requester the call must resolve denied, never hang');
  });

  it('the plugin keeps the generated-registry constructor shape', () => {
    assert.ok(/class NotificationsPlugin\(private val context: Context,\s*private val bridge: Bridge\)/.test(kt),
      'PluginRegistry constructs plugins as (context, bridge); the permission hook must ride on Bridge');
  });

  it('Bridge exposes the permission requester hook', () => {
    assert.ok(/var permissionRequester/.test(bridge),
      'Bridge must carry the activity backed permission requester');
  });

  it('MainActivity wires the hook to an activity-result permission request', () => {
    assert.ok(/registerForActivityResult\(ActivityResultContracts\.RequestPermission\(\)\)/.test(main),
      'MainActivity must register the RequestPermission activity-result contract');
    assert.ok(/permissionRequester = \{ permission, callback ->/.test(main),
      'MainActivity must hand its launcher to the bridge');
    assert.ok(/permissionLauncher\.launch\(permission\)/.test(main),
      'the bridge hook must launch the permission request');
  });

  it('the launch is staged on the UI thread behind its pending callback', () => {
    assert.ok(/runOnUiThread/.test(main),
      'the bridge hook runs on the JavaBridge thread; launch must be posted to the UI thread');
    const addAt = main.indexOf('pendingPermissionCallbacks.add(callback)');
    const launchAt = main.indexOf('permissionLauncher.launch(permission)');
    assert.ok(addAt >= 0 && launchAt > addAt,
      'the callback must be registered before launch so the result cannot fire first');
    assert.ok(Math.abs(main.indexOf('permissionLauncher.launch(permission)') - main.lastIndexOf('try', launchAt)) < 200,
      'a failed launch must fall back instead of stranding the pending call');
  });

  it('the permission result fans out to every pending callback', () => {
    assert.ok(/pendingPermissionCallbacks\.clear\(\)/.test(main),
      'pending callbacks must be cleared after the result fires');
    assert.ok(/callbacks\.forEach \{ it\(granted\) \}/.test(main),
      'concurrent permission calls must all resolve from the one system answer');
  });

  it('the requester callback maps the system answer to granted or denied', () => {
    const branch = kotlinBranch(kt, 'requestPermission');
    assert.ok(/if \(granted\) "granted" else "denied"/.test(branch),
      'the system answer must resolve granted or denied, never hang');
    assert.ok(/SDK_INT < Build\.VERSION_CODES\.TIRAMISU \|\| enabled/.test(branch),
      'pre-33 and already-enabled calls must skip the system request');
  });
});
