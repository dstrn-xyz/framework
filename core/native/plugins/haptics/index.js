/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

return {
  impact: function (style) {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
    let duration = 15;
    if (style === 'light') duration = 10;
    else if (style === 'heavy') duration = 30;
    else if (style === 'rigid') duration = 12;
    else if (style === 'soft') duration = 20;
    try {
      return navigator.vibrate(duration);
    } catch {
      return false;
    }
  },

  notification: function (type) {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
    let pattern = [15, 60, 15];
    if (type === 'warning') pattern = [30, 60, 30];
    else if (type === 'error') pattern = [40, 60, 40, 60, 40];
    try {
      return navigator.vibrate(pattern);
    } catch {
      return false;
    }
  },

  selection: function () {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
    try {
      return navigator.vibrate(8);
    } catch {
      return false;
    }
  },

  vibrate: function (duration) {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
    const ms = typeof duration === 'number' && duration > 0 ? duration : 40;
    try {
      return navigator.vibrate(ms);
    } catch {
      return false;
    }
  }
};
