/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

window.__dstrn_transport = function(message) {
  if (message.type === 'log' || message.type === 'error') return;
  if (window.top && window.top !== window) return;
  const invoke = (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke)
    || (window.__TAURI__ && window.__TAURI__.invoke);
  if (invoke) {
    const args = message.args || [];
    const params = (Array.isArray(args) && args.length > 0) ? args[0] : {};
    const frameOrigin = (window.location && window.location.origin) ? window.location.origin : null;
    invoke("native_call", { id: message.id, token: message.token, module: message.module, method: message.method, params: params, frame_origin: frameOrigin })
      .then(function (res) {
        if (res && typeof res === 'object') {
          window.__dstrnNativeResponse(res);
        } else {
          window.__dstrnNativeResponse({ id: message.id, token: message.token, success: true, result: res });
        }
      })
      .catch(function (err) {
        window.__dstrnNativeResponse({ id: message.id, token: message.token, success: false, result: String(err) });
      });
  }
};
