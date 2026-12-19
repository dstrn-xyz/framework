/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * notifications plugin: js reference implementation
 * uses the web notifications api (window.Notification)
 */

var ctr = 0;
var pending = Object.create(null);

return {
  requestPermission: function () {
    if (typeof Notification === 'undefined') return 'denied';
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    return Notification.requestPermission().then(function (p) { return p; });
  },
  show: function (title, body, id) {
    if (typeof Notification === 'undefined') throw new Error('notifications not available on this platform');
    if (Notification.permission === 'denied') throw new Error('permission denied');
    var opts = {};
    if (body) opts.body = String(body);
    var tag = id ? String(id) : ('dstrn-' + (ctr++));
    opts.tag = tag;
    var n = new Notification(String(title), opts);
    pending[tag] = n;
    n.onclose = function () { delete pending[tag]; };
    n.onerror = function () { delete pending[tag]; };
    return tag;
  },
  cancel: function (id) {
    var n = pending[String(id)];
    if (!n) return false;
    try { n.close(); } catch (e) {}
    delete pending[String(id)];
    return true;
  },
};
