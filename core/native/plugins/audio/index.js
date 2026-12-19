/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * audio plugin: js reference implementation
 * uses a single window audio element and media session for metadata
 */

var el = null;

function ensureEl() {
  if (el) return el;
  el = new Audio();
  el.preload = 'auto';
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.metadata = null; } catch (e) {}
  }
  return el;
}

if (navigator && 'mediaSession' in navigator && navigator.mediaSession) {
  var setActionHandler = navigator.mediaSession.setActionHandler;
  if (typeof setActionHandler === 'function') {
    try {
      setActionHandler.call(navigator.mediaSession, 'play', function () {
        if (el) el.play();
      });
      setActionHandler.call(navigator.mediaSession, 'pause', function () {
        if (el) el.pause();
      });
      setActionHandler.call(navigator.mediaSession, 'seekto', function (details) {
        if (el && details && typeof details.seekTime === 'number') el.currentTime = details.seekTime;
      });
    } catch (e) {}
  }
}

return {
  load: function (url) {
    try {
      ensureEl();
      el.src = String(url);
      el.load();
      return true;
    } catch (e) { return false; }
  },
  play: function () {
    if (!el) return false;
    var p = el.play();
    if (p && typeof p.catch === 'function') p.catch(function () {});
    return true;
  },
  pause: function () { if (!el) return false; el.pause(); return true; },
  resume: function () {
    if (!el) return false;
    var p = el.play();
    if (p && typeof p.catch === 'function') p.catch(function () {});
    return true;
  },
  seek: function (seconds) {
    if (!el) return false;
    el.currentTime = Number(seconds);
    return true;
  },
  stop: function () {
    if (!el) return false;
    el.pause();
    el.currentTime = 0;
    return true;
  },
  setRate: function (rate, preservePitch) {
    if (!el) return false;
    el.playbackRate = Number(rate);
    if (typeof el.preservesPitch === 'boolean') {
      el.preservesPitch = !!preservePitch;
    } else if (typeof el.mozPreservesPitch === 'boolean') {
      el.mozPreservesPitch = !!preservePitch;
    }
    return true;
  },
  setMetadata: function (title, artist, album, duration, artwork) {
    if (!('mediaSession' in navigator)) return false;
    var meta = {};
    if (title) meta.title = String(title);
    if (artist) meta.artist = String(artist);
    if (album) meta.album = String(album);
    if (artwork) meta.artwork = [{ src: String(artwork) }];
    try {
      if (typeof MediaMetadata === 'function') {
        navigator.mediaSession.metadata = new MediaMetadata(meta);
      } else {
        navigator.mediaSession.metadata = meta;
      }
      if (typeof duration === 'number' && typeof navigator.mediaSession.setPositionState === 'function') {
        navigator.mediaSession.setPositionState({ duration: duration, playbackRate: el ? el.playbackRate : 1 });
      }
    } catch (e) { return false; }
    return true;
  },
};
