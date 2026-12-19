/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

(function () {
  const queue = [];
  const MAX_QUEUE = 100;
  let secret = window.__dstrn_bridge_secret || '';

  function flush() {
    if (!secret || !window.dstrnAndroid) return;
    while (queue.length > 0) {
      const msg = queue.shift();
      msg.bridgeSecret = secret;
      window.dstrnAndroid.postMessage(JSON.stringify(msg));
    }
  }

  try {
    Object.defineProperty(window, '__dstrn_bridge_secret', {
      get: function () {
        return secret;
      },
      set: function (val) {
        secret = val || '';
        flush();
      },
      configurable: true,
      enumerable: false
    });
  } catch { }

  window.__dstrn_transport = function (message) {
    if (window.top && window.top !== window) return;
    if (!window.dstrnAndroid) return;
    if (secret) {
      message.bridgeSecret = secret;
      window.dstrnAndroid.postMessage(JSON.stringify(message));
      return;
    }
    if (queue.length >= MAX_QUEUE) {
      queue.shift();
    }
    queue.push(message);
  };
})();