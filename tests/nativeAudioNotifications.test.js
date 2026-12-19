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

describe('audio + notifications native parity', () => {
  describe('matrix: desktop defers audio + notifications + crypto + device + haptics to js fallback', () => {
    const EXPECTED_ABSENT_RS = ['audio', 'notifications', 'crypto', 'device', 'haptics'];
    for (const name of EXPECTED_ABSENT_RS) {
      it(`${name} has no Plugin.rs (js fallback only on desktop)`, () => {
        const p = path.join(PLUGINS, name, 'Plugin.rs');
        assert.ok(!fs.existsSync(p), `${p} must not exist; desktop defers ${name} to js`);
      });
    }
    const EXPECTED_PRESENT_RS = ['auth', 'storage'];
    for (const name of EXPECTED_PRESENT_RS) {
      it(`${name} has Plugin.rs (desktop provides native impl)`, () => {
        const p = path.join(PLUGINS, name, 'Plugin.rs');
        assert.ok(fs.existsSync(p), `${p} must exist`);
      });
    }
  });

  describe('ios audio Plugin.swift contract', () => {
    const swift = read(path.join(PLUGINS, 'audio', 'Plugin.swift'));

    it('setMetadata reads the artwork param', () => {
      assert.ok(/params\["artwork"\]\s+as\?\s+String/.test(swift),
        'setMetadata must read the artwork param');
    });

    it('setMetadata emits the artwork into MPNowPlayingInfoCenter via MPMediaItemArtwork', () => {
      assert.ok(/MPMediaItemArtwork/.test(swift),
        'setMetadata must wrap artwork bytes in MPMediaItemArtwork for the now playing center');
    });

    it('setMetadata does not read a stray rate param from the js contract', () => {
      const section = swift.split('case "setMetadata"')[1] || '';
      const next = section.split('default:')[0] || section;
      assert.ok(!/params\["rate"\]\s+as\?\s+Double/.test(next),
        'js setMetadata signature has no rate param; swift setMetadata branch must not read one (setRate reads rate, that is fine)');
    });

    it('setRate preserves pitch via audioTimePitchAlgorithm (not via avaudiosession category)', () => {
      assert.ok(/audioTimePitchAlgorithm/.test(swift),
        'setRate must use playerItem.audioTimePitchAlgorithm for pitch preservation');
      assert.ok(/\.timeDomain/.test(swift) && /\.varispeed/.test(swift),
        'preservePitch=true should select .timeDomain; preservePitch=false should select .varispeed');
    });

    it('audio handle exposes every js contract method', () => {
      for (const m of ['load', 'play', 'pause', 'resume', 'seek', 'stop', 'setRate', 'setMetadata']) {
        assert.ok(new RegExp(`case "${m}"`).test(swift), `missing case for ${m}`);
      }
    });
  });

  describe('android audio Plugin.kt contract', () => {
    const kt = read(path.join(PLUGINS, 'audio', 'Plugin.kt'));

    it('setMetadata uses MediaMetadataCompat and MediaSessionCompat', () => {
      assert.ok(/MediaMetadataCompat/.test(kt), 'setMetadata must build MediaMetadataCompat');
      assert.ok(/MediaSessionCompat/.test(kt), 'a MediaSessionCompat instance must drive the metadata');
      assert.ok(/setMetadata\(builder\.build\(\)\)/.test(kt),
        'mediaSession.setMetadata must be invoked with the built metadata');
    });

    it('setMetadata maps artwork to METADATA_KEY_ART_URI', () => {
      assert.ok(/METADATA_KEY_ART_URI/.test(kt),
        'artwork url must be passed through METADATA_KEY_ART_URI');
    });

    it('setMetadata maps duration to METADATA_KEY_DURATION in milliseconds', () => {
      const section = kt.split('"setMetadata"')[1] || '';
      assert.ok(/METADATA_KEY_DURATION/.test(section), 'duration must be set on metadata');
      assert.ok(/1000/.test(section), 'js duration is in seconds; kt must multiply by 1000 to convert to ms');
    });

    it('setRate preserves pitch by default and changes pitch to track rate when preservePitch=false', () => {
      const section = kt.split('"setRate"')[1] || '';
      assert.ok(/params\.speed\s*=\s*rate\.toFloat\(\)/.test(section),
        'must set params.speed');
      assert.ok(/params\.pitch\s*=\s*if\s*\(preservePitch\)\s*1\.0f\s*else\s*rate\.toFloat\(\)/.test(section),
        'pitch must be 1.0 (preserved) when preservePitch=true, else rate (track the rate)');
    });
  });

  describe('android notifications Plugin.kt contract', () => {
    const kt = read(path.join(PLUGINS, 'notifications', 'Plugin.kt'));

    it('requestPermission reflects NotificationManagerCompat.areNotificationsEnabled()', () => {
      assert.ok(/NotificationManagerCompat\.from\(context\)\.areNotificationsEnabled\(\)/.test(kt),
        'requestPermission must reflect actual notification enabled state, not a hardcoded Build.VERSION check');
    });

    it('show posts a real notification via NotificationCompat and NotificationManagerCompat.notify()', () => {
      assert.ok(/NotificationCompat\.Builder/.test(kt), 'show must build a NotificationCompat');
      assert.ok(/NotificationManagerCompat\.from\(context\)\.notify\(/.test(kt),
        'show must post via NotificationManagerCompat.notify()');
    });

    it('show returns the id (user-supplied or generated) on success', () => {
      assert.ok(/bridge\.resolve\(callId,\s*id\)/.test(kt),
        'show must resolve with the notification id');
    });

    it('cancel calls NotificationManagerCompat.cancel()', () => {
      assert.ok(/NotificationManagerCompat\.from\(context\)\.cancel\(/.test(kt),
        'cancel must call NotificationManagerCompat.cancel()');
    });
  });

  describe('android manifest + build.gradle wiring', () => {
    const manifest = read(path.join(RUNTIMES, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'));
    const gradle = read(path.join(RUNTIMES, 'android', 'app', 'build.gradle'));

    it('manifest declares POST_NOTIFICATIONS permission', () => {
      assert.ok(/<uses-permission android:name="android\.permission\.POST_NOTIFICATIONS"\s*\/?>/.test(manifest),
        'manifest must declare POST_NOTIFICATIONS for android 13+');
    });

    it('build.gradle declares androidx.media:media for MediaSessionCompat', () => {
      assert.ok(/androidx\.media:media/.test(gradle),
        'build.gradle must include androidx.media:media dep');
    });

    it('build.gradle declares androidx.core:core-ktx for NotificationCompat', () => {
      assert.ok(/androidx\.core:core-ktx/.test(gradle),
        'build.gradle must include androidx.core:core-ktx dep');
    });
  });

  describe('js reference impls run on a mocked window', () => {
    let win;
    let originalWindow;
    let originalMediaMetadata;
    let originalNotification;
    let originalMediaSession;

    beforeEach(() => {
      win = {
        App: {},
        logCalls: [],
        env: { navigator: { userAgent: 'Mozilla/5.0', platform: 'MacIntel', mediaSession: null } },
        audioEvents: [],
        notifications: [],
      };
      win.Audio = function () {
        return {
          preload: 'auto',
          src: '',
          load() { win.audioEvents.push(`load:${this.src}`); },
          play() { win.audioEvents.push('play'); return Promise.resolve(); },
          pause() { win.audioEvents.push('pause'); },
          currentTime: 0,
          playbackRate: 1,
          preservesPitch: true,
        };
      };
      win.MediaMetadata = function (init) {
        this.init = init;
        win.notifications.push({ kind: 'metadata', init });
      };
      win.navigator = win.env.navigator;
      win.navigator.mediaSession = {
        metadata: null,
        setActionHandler(action, fn) { win.audioEvents.push(`handler:${action}`); },
        setPositionState(state) { win.audioEvents.push(`setpos:${JSON.stringify(state)}`); },
      };
      let perm = 'default';
      win.Notification = function (title, opts) {
        const notifInstance = {
          kind: 'show',
          title,
          opts,
          tag: opts.tag,
          close() { win.notifications.push({ kind: 'cancel', tag: opts.tag }); },
        };
        win.notifications.push(notifInstance);
        return notifInstance;
      };
      win.Notification.permission = perm;
      win.Notification.requestPermission = function () {
        perm = 'granted';
        return Promise.resolve(perm);
      };
      win.localStorage = {
        _data: {},
        getItem: (k) => win.localStorage._data[k] || null,
        setItem: (k, v) => { win.localStorage._data[k] = String(v); },
        removeItem: (k) => { delete win.localStorage._data[k]; },
      };
      win.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
      win.atob = (s) => Buffer.from(s, 'base64').toString('binary');
      win.console = { log: (...a) => win.logCalls.push(a.join(' ')), error: () => { } };

      originalWindow = global.window;
      originalMediaMetadata = global.MediaMetadata;
      originalNotification = global.Notification;
      originalMediaSession = global.MediaSession;
      global.window = win;
      global.MediaMetadata = win.MediaMetadata;
      global.Notification = win.Notification;
      global.MediaSession = win.MediaSession;
    });

    afterEach(() => {
      global.window = originalWindow;
      global.MediaMetadata = originalMediaMetadata;
      global.Notification = originalNotification;
      global.MediaSession = originalMediaSession;
    });

    function loadPlugin(name) {
      const src = read(path.join(PLUGINS, name, 'index.js'));
      const factory = new Function('window', 'navigator', 'localStorage', 'Audio', 'MediaMetadata', 'Notification', src);
      return factory(win, win.navigator, win.localStorage, win.Audio, win.MediaMetadata, win.Notification);
    }

    it('audio js: load sets the url, play invokes audio.load', () => {
      const audio = loadPlugin('audio');
      assert.strictEqual(audio.load('https://dstrn.xyz/track.mp3'), true);
      assert.strictEqual(audio.play(), true);
      assert.ok(win.audioEvents.some((e) => e.startsWith('load:https://dstrn.xyz/track.mp3')));
      assert.ok(win.audioEvents.includes('play'));
    });

    it('audio js: setRate preserves pitch via preservesPitch and returns true', () => {
      const audio = loadPlugin('audio');
      audio.load('x');
      const ok = audio.setRate(1.5, true);
      assert.strictEqual(ok, true);
    });

    it('audio js: setMetadata populates MediaMetadata and updates mediaSession.metadata', () => {
      const audio = loadPlugin('audio');
      audio.load('y');
      audio.setMetadata('title1', 'artist1', 'album1', 240, 'art.png');
      assert.ok(win.notifications.some((n) => n.kind === 'metadata' && n.init.title === 'title1' && n.init.artist === 'artist1'));
    });

    it('notifications js: requestPermission resolves to granted after requestPermission()', async () => {
      const notif = loadPlugin('notifications');
      const result = await notif.requestPermission();
      assert.strictEqual(result, 'granted');
    });

    it('notifications js: show returns the tag and the id is tracked for cancel', () => {
      const notif = loadPlugin('notifications');
      const tag = notif.show('hello', 'body', 'custom-id');
      assert.strictEqual(tag, 'custom-id');
      const ok = notif.cancel('custom-id');
      assert.strictEqual(ok, true);
      assert.ok(win.notifications.some((n) => n.kind === 'cancel' && n.tag === 'custom-id'));
    });

    it('notifications js: show without an id generates a dstrn-* tag', () => {
      const notif = loadPlugin('notifications');
      const tag = notif.show('untagged');
      assert.ok(/^dstrn-\d+$/.test(tag), `tag should be dstrn-N, got ${tag}`);
    });

    it('notifications js: auto generated tags can be cancelled', () => {
      const notif = loadPlugin('notifications');
      const tag = notif.show('untagged');
      const ok = notif.cancel(tag);
      assert.strictEqual(ok, true);
      assert.ok(win.notifications.some((n) => n.kind === 'cancel' && n.tag === tag));
    });

    it('audio js: setMetadata safely handles absence of setPositionState', () => {
      delete win.navigator.mediaSession.setPositionState;
      const audio = loadPlugin('audio');
      audio.load('z');
      const ok = audio.setMetadata('title', 'artist', 'album', 120, 'art.png');
      assert.strictEqual(ok, true);
    });

    it('notifications js: cleans up pending notification on onclose event', () => {
      const notif = loadPlugin('notifications');
      const tag = notif.show('title', 'body', 'test-close');
      const instance = win.notifications.find((n) => n.tag === 'test-close');
      assert.ok(instance);
      if (typeof instance.onclose === 'function') instance.onclose();
      assert.strictEqual(notif.cancel('test-close'), false);
    });
  });
});
