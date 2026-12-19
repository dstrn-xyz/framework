/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

window.__dstrn_transport = function(message) {
  if (window.top && window.top !== window) return;
  if (!window.webkit?.messageHandlers?.dstrn) return;
  window.webkit.messageHandlers.dstrn.postMessage(message);
};
