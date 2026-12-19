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
const RUNTIMES = path.join(__dirname, '..', 'runtimes');

function read(p) {
  return fs.readFileSync(p, 'utf8');
}

describe('haptics native parity', () => {
  describe('matrix: desktop defers haptics to js fallback', () => {
    it('haptics has index.js', () => {
      assert.ok(fs.existsSync(path.join(PLUGINS, 'haptics', 'index.js')));
    });

    it('haptics has Plugin.swift for ios', () => {
      assert.ok(fs.existsSync(path.join(PLUGINS, 'haptics', 'Plugin.swift')));
    });

    it('haptics has Plugin.kt for android', () => {
      assert.ok(fs.existsSync(path.join(PLUGINS, 'haptics', 'Plugin.kt')));
    });

    it('haptics has no Plugin.rs (js fallback on desktop)', () => {
      assert.ok(!fs.existsSync(path.join(PLUGINS, 'haptics', 'Plugin.rs')));
    });
  });

  describe('ios haptics Plugin.swift contract', () => {
    const src = read(path.join(PLUGINS, 'haptics', 'Plugin.swift'));

    it('handles impact with UIImpactFeedbackGenerator', () => {
      assert.ok(src.includes('case "impact":'));
      assert.ok(src.includes('UIImpactFeedbackGenerator'));
      assert.ok(src.includes('generator.impactOccurred()'));
    });

    it('handles notification with UINotificationFeedbackGenerator', () => {
      assert.ok(src.includes('case "notification":'));
      assert.ok(src.includes('UINotificationFeedbackGenerator'));
      assert.ok(src.includes('generator.notificationOccurred('));
    });

    it('handles selection with UISelectionFeedbackGenerator', () => {
      assert.ok(src.includes('case "selection":'));
      assert.ok(src.includes('UISelectionFeedbackGenerator'));
      assert.ok(src.includes('generator.selectionChanged()'));
    });

    it('handles vibrate with AudioServicesPlaySystemSound', () => {
      assert.ok(src.includes('case "vibrate":'));
      assert.ok(src.includes('AudioServicesPlaySystemSound'));
    });
  });

  describe('android haptics Plugin.kt contract', () => {
    const src = read(path.join(PLUGINS, 'haptics', 'Plugin.kt'));

    it('resolves vibrator service safely across api levels', () => {
      assert.ok(src.includes('VIBRATOR_MANAGER_SERVICE'));
      assert.ok(src.includes('VIBRATOR_SERVICE'));
    });

    it('handles impact using VibrationEffect', () => {
      assert.ok(src.includes('"impact" ->'));
      assert.ok(src.includes('VibrationEffect.createPredefined'));
      assert.ok(src.includes('VibrationEffect.createOneShot'));
    });

    it('handles notification using waveform or predefined feedback', () => {
      assert.ok(src.includes('"notification" ->'));
      assert.ok(src.includes('createWaveform') || src.includes('createPredefined'));
    });

    it('handles selection using tick effect', () => {
      assert.ok(src.includes('"selection" ->'));
      assert.ok(src.includes('EFFECT_TICK') || src.includes('10L'));
    });

    it('handles vibrate with duration parameter', () => {
      assert.ok(src.includes('"vibrate" ->'));
      assert.ok(src.includes('optLong("duration"'));
    });
  });

  describe('android manifest wiring', () => {
    const manifest = read(path.join(RUNTIMES, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'));

    it('declares VIBRATE permission', () => {
      assert.ok(manifest.includes('android.permission.VIBRATE'));
    });
  });

  describe('js fallback reference implementation', () => {
    it('uses navigator.vibrate when available', () => {
      const src = read(path.join(PLUGINS, 'haptics', 'index.js'));
      let vibratePattern = null;
      const fakeNavigator = {
        vibrate: (pattern) => {
          vibratePattern = pattern;
          return true;
        }
      };

      const fn = new Function('navigator', src);
      const mod = fn(fakeNavigator);

      assert.strictEqual(mod.selection(), true);
      assert.strictEqual(vibratePattern, 8);

      assert.strictEqual(mod.impact('light'), true);
      assert.strictEqual(vibratePattern, 10);

      assert.strictEqual(mod.impact('heavy'), true);
      assert.strictEqual(vibratePattern, 30);

      assert.strictEqual(mod.notification('success'), true);
      assert.deepStrictEqual(vibratePattern, [15, 60, 15]);

      assert.strictEqual(mod.vibrate(50), true);
      assert.strictEqual(vibratePattern, 50);
    });

    it('returns false gracefully when navigator.vibrate is unavailable', () => {
      const src = read(path.join(PLUGINS, 'haptics', 'index.js'));
      const fn = new Function('navigator', src);
      const mod = fn({});

      assert.strictEqual(mod.selection(), false);
      assert.strictEqual(mod.impact('medium'), false);
      assert.strictEqual(mod.notification('error'), false);
      assert.strictEqual(mod.vibrate(20), false);
    });
  });

  describe('global haptic utility and deduplication', () => {
    const utilsCode = read(path.join(__dirname, '../core/js/utils.js'));
    let originalWindow;
    let originalDocument;
    let calls;

    beforeEach(() => {
      calls = [];
      originalWindow = globalThis.window;
      originalDocument = globalThis.document;

      globalThis.window = {
        dNative: {
          haptics: {
            selection: () => { calls.push('selection'); return Promise.resolve(true); },
            impact: (s) => { calls.push(`impact:${s}`); return Promise.resolve(true); },
            notification: (t) => { calls.push(`notification:${t}`); return Promise.resolve(true); },
            vibrate: (d) => { calls.push(`vibrate:${d}`); return Promise.resolve(true); }
          }
        }
      };
      globalThis.document = {
        addEventListener: () => {},
        removeEventListener: () => {}
      };
      new Function(utilsCode)();
    });

    afterEach(() => {
      globalThis.window = originalWindow;
      globalThis.document = originalDocument;
    });

    it('routes through utils.js haptic helper', () => {
      assert.strictEqual(typeof window.haptic, 'function');
      window.haptic('selection');
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0], 'selection');
    });

    it('drops rapid duplicate calls within cooldown window', () => {
      calls = [];
      window.haptic('selection');
      window.haptic('selection');
      window.haptic('selection');
      assert.strictEqual(calls.length, 1);
    });

    it('allows higher priority error haptics to override active low priority cooldown', () => {
      calls = [];
      window.haptic('selection');
      window.haptic('error');
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[0], 'selection');
      assert.strictEqual(calls[1], 'notification:error');
    });

    it('allows heavy haptics to override active low priority cooldown', () => {
      calls = [];
      window.haptic('selection');
      window.haptic('heavy');
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[0], 'selection');
      assert.strictEqual(calls[1], 'impact:heavy');
    });

    it('allows impact haptics to override active low priority cooldown and normalizes style to medium', () => {
      calls = [];
      window.haptic('selection');
      window.haptic('impact');
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[0], 'selection');
      assert.strictEqual(calls[1], 'impact:medium');
    });

    it('respects haptic=false opt-out on target element', () => {
      calls = [];
      const disabledEl = {
        closest: (sel) => sel === '[haptic="false"]' ? true : null
      };

      window.haptic('selection', disabledEl);
      assert.strictEqual(calls.length, 0);
    });

    it('allows high priority haptics to fire after opted-out interactions', () => {
      calls = [];
      const disabledEl = {
        closest: (sel) => sel === '[haptic="false"]' ? true : null
      };

      window.haptic('selection', disabledEl);
      assert.strictEqual(calls.length, 0);

      window.haptic('error');
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0], 'notification:error');
    });

    it('bypasses dom traversal when call is suppressed by cooldown', () => {
      calls = [];
      let closestChecked = false;
      const targetEl = {
        closest: (sel) => {
          closestChecked = true;
          return sel === '[haptic="false"]' ? false : null;
        }
      };

      window.haptic('selection', targetEl);
      assert.strictEqual(closestChecked, true);

      closestChecked = false;
      window.haptic('selection', targetEl);
      assert.strictEqual(closestChecked, false);
      assert.strictEqual(calls.length, 1);
    });

    it('bypasses dom traversal when opted-out call is suppressed by cooldown', () => {
      calls = [];
      let closestCount = 0;
      const disabledEl = {
        closest: (sel) => {
          closestCount++;
          return sel === '[haptic="false"]' ? true : null;
        }
      };

      window.haptic('selection', disabledEl);
      assert.strictEqual(closestCount, 1);
      assert.strictEqual(calls.length, 0);

      window.haptic('selection', disabledEl);
      assert.strictEqual(closestCount, 1);
      assert.strictEqual(calls.length, 0);
    });

    it('routes vibrate calls with number duration', () => {
      calls = [];
      window.haptic(100);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0], 'vibrate:100');
    });

    it('routes vibrate calls with string argument using default duration', () => {
      calls = [];
      window.haptic('vibrate');
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0], 'vibrate:40');
    });

    it('routes vibrate calls with string and duration arguments', () => {
      calls = [];
      window.haptic('vibrate', 120);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0], 'vibrate:120');
    });

    it('safely catches rejected promises without unhandled rejections', async () => {
      globalThis.window.dNative.haptics.impact = () => Promise.reject(new Error('native bridge timeout'));
      assert.doesNotThrow(() => {
        window.haptic('heavy');
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  });
});
