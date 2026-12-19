/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

!function () {
  if (window.dstrn_native) return;

  var challenge = null, difficulty = 3, powNonce = null, powPromise = null, powGen = 0;

  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256Hex(str) {
    var words = [];
    var len = str.length;
    for (var i = 0; i < len; i++) {
      words[i >> 2] |= (str.charCodeAt(i) & 0xff) << (24 - (i % 4) * 8);
    }
    words[len >> 2] |= 0x80 << (24 - (len % 4) * 8);
    words[(((len + 8) >> 6) + 1) * 16 - 1] = len * 8;

    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    var w = new Array(64);

    for (var i = 0; i < words.length; i += 16) {
      for (var j = 0; j < 16; j++) w[j] = words[i + j] | 0;
      for (var j = 16; j < 64; j++) {
        var s0 = ((w[j - 15] >>> 7) | (w[j - 15] << 25)) ^ ((w[j - 15] >>> 18) | (w[j - 15] << 14)) ^ (w[j - 15] >>> 3);
        var s1 = ((w[j - 2] >>> 17) | (w[j - 2] << 15)) ^ ((w[j - 2] >>> 19) | (w[j - 2] << 13)) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
      }

      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (var j = 0; j < 64; j++) {
        var s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ ((~e) & g);
        var temp1 = (h + s1 + ch + K[j] + w[j]) | 0;
        var s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (s0 + maj) | 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) | 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) | 0;
      }

      h0 = (h0 + a) | 0;
      h1 = (h1 + b) | 0;
      h2 = (h2 + c) | 0;
      h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0;
      h5 = (h5 + f) | 0;
      h6 = (h6 + g) | 0;
      h7 = (h7 + h) | 0;
    }

    return (
      (h0 >>> 0).toString(16).padStart(8, "0") +
      (h1 >>> 0).toString(16).padStart(8, "0") +
      (h2 >>> 0).toString(16).padStart(8, "0") +
      (h3 >>> 0).toString(16).padStart(8, "0") +
      (h4 >>> 0).toString(16).padStart(8, "0") +
      (h5 >>> 0).toString(16).padStart(8, "0") +
      (h6 >>> 0).toString(16).padStart(8, "0") +
      (h7 >>> 0).toString(16).padStart(8, "0")
    );
  }

  function readChallenge() {
    var meta = document.querySelector('meta[name="shield-challenge"]');
    if (!meta) return false;
    var c = meta.content;
    var d = parseInt(meta.getAttribute("data-d")) || 3;
    if (c === challenge && d === difficulty) return false;
    challenge = c;
    difficulty = d;
    powNonce = null;
    return true;
  }

  function solvePow() {
    var gen = ++powGen;
    var target = "0".repeat(difficulty);
    var c = challenge;
    var aborted = false;
    var timeoutId = null;
    var solver = new Promise(function (resolve) {
      var n = 0, max = 500000, batchSize = 2000;
      function runBatch() {
        if (gen !== powGen || aborted) return resolve(null);
        var end = Math.min(n + batchSize, max);
        for (; n < end; n++) {
          if (sha256Hex(c + ":" + n).startsWith(target)) {
            powNonce = n;
            if (timeoutId) clearTimeout(timeoutId);
            return resolve(n);
          }
        }
        if (n < max) {
          if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
            window.requestIdleCallback(runBatch);
          } else {
            setTimeout(runBatch, 0);
          }
        } else {
          resolve(null);
        }
      }
      runBatch();
    });
    var timeout = new Promise(function (resolve) {
      timeoutId = setTimeout(function () {
        aborted = true;
        resolve(null);
      }, 5000);
    });
    powPromise = Promise.race([solver, timeout]);
    return powPromise;
  }

  var env = collectEnvironment();
  var beh = { m: 0, k: 0, p: 0, s: false, tc: false, fb: false, vc: false, hi: false };
  var mouseDeltas = [], keyDeltas = [], lastKeyTime = 0;

  function collectEnvironment() {
    var e = {
      sw: screen.width || 0,
      sh: screen.height || 0,
      ow: window.outerWidth || 0,
      dp: window.devicePixelRatio || 0,
      cd: screen.colorDepth || 0,
      hc: navigator.hardwareConcurrency || 0,
      mt: navigator.maxTouchPoints || 0,
      np: (navigator.plugins ? navigator.plugins.length : 0),
      la: (navigator.languages ? navigator.languages.join(",") : (navigator.language || "")),
      pf: navigator.platform || "",
      pl: (navigator.plugins ? navigator.plugins.length + "" : ""),
      wd: !!navigator.webdriver,
      ph: !!(window.callPhantom || window._phantom),
      nm: !!window.__nightmare,
      cv: "",
      gl: "",
      au: 0,
      tp: 0,
      cr: false,
      tz: ""
    };

    try { e.tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (ex) { }

    try {
      if (window.chrome && typeof window.chrome === "object") {
        e.cr = !!(window.chrome.runtime || window.chrome.app);
      }
    } catch (ex) { }

    try {
      var t0 = performance.now(), t1 = performance.now();
      e.tp = t1 - t0;
    } catch (ex) { }

    try {
      var cvs = document.createElement("canvas");
      cvs.width = 200; cvs.height = 50;
      var ctx = cvs.getContext("2d");
      if (ctx) {
        ctx.textBaseline = "top";
        ctx.font = "14px Arial";
        ctx.fillStyle = "#f60";
        ctx.fillRect(10, 1, 62, 20);
        ctx.fillStyle = "#069";
        ctx.fillText("dShield\ud83d\udee1\ufe0f", 2, 15);
        ctx.fillStyle = "rgba(102,204,0,0.7)";
        ctx.fillText("dShield\ud83d\udee1\ufe0f", 4, 17);
        var data = cvs.toDataURL();
        var h = 0;
        for (var i = 0; i < data.length; i++) {
          h = ((h << 5) - h + data.charCodeAt(i)) | 0;
        }
        e.cv = (h >>> 0).toString(36);
      }
    } catch (ex) { }

    try {
      var gl = document.createElement("canvas").getContext("webgl") ||
        document.createElement("canvas").getContext("experimental-webgl");
      if (gl) {
        var ext = gl.getExtension("WEBGL_debug_renderer_info");
        if (ext) e.gl = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "";
        else e.gl = gl.getParameter(gl.RENDERER) || "";
      }
    } catch (ex) { }

    try {
      var actx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 44100, 44100);
      var osc = actx.createOscillator();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(10000, actx.currentTime);
      var comp = actx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-50, actx.currentTime);
      comp.knee.setValueAtTime(40, actx.currentTime);
      comp.ratio.setValueAtTime(12, actx.currentTime);
      comp.attack.setValueAtTime(0, actx.currentTime);
      comp.release.setValueAtTime(0.25, actx.currentTime);
      osc.connect(comp);
      comp.connect(actx.destination);
      osc.start(0);
      actx.startRendering().then(function (buf) {
        var d = buf.getChannelData(0), sum = 0;
        for (var i = 4500; i < 5000; i++) sum += Math.abs(d[i]);
        env.au = Math.round(sum * 1000000) / 1000;
      }).catch(function () { });
    } catch (ex) { }

    return e;
  }

  function variance(arr) {
    if (arr.length < 3) return 0;
    var sum = 0, sq = 0;
    for (var i = 0; i < arr.length; i++) { sum += arr[i]; sq += arr[i] * arr[i]; }
    var mean = sum / arr.length;
    var v = sq / arr.length - mean * mean;
    return Math.min(1, Math.sqrt(Math.abs(v)) / (Math.abs(mean) || 1));
  }

  document.addEventListener("mousemove", function (ev) {
    if (mouseDeltas.length < 60) mouseDeltas.push(ev.clientX ^ ev.clientY);
  }, { passive: true });

  document.addEventListener("keydown", function () {
    var now = performance.now();
    if (lastKeyTime > 0 && keyDeltas.length < 40) keyDeltas.push(now - lastKeyTime);
    lastKeyTime = now;
  }, { passive: true });

  document.addEventListener("pointerdown", function () { beh.p++; }, { passive: true });
  document.addEventListener("scroll", function () { beh.s = true; }, { passive: true, once: true });
  document.addEventListener("touchstart", function () { beh.tc = true; }, { passive: true, once: true });

  var hadFocus = false;
  window.addEventListener("focus", function () { if (hadFocus) beh.fb = true; }, { passive: true });
  window.addEventListener("blur", function () { hadFocus = true; }, { passive: true });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) beh.vc = true;
  }, { passive: true, once: true });

  if (readChallenge()) solvePow();

  async function buildToken() {
    if (readChallenge()) solvePow();
    if (powPromise) await powPromise;
    if (powNonce === null || challenge === null) return null;

    beh.m = variance(mouseDeltas);
    beh.k = variance(keyDeltas);
    beh.hi = !!document.querySelector("input, textarea");

    var payload = JSON.stringify({
      c: challenge,
      n: powNonce,
      t: Date.now(),
      e: env,
      b: beh
    });

    try {
      return btoa(unescape(encodeURIComponent(payload)));
    } catch (ex) {
      return btoa(payload.replace(/[^\x00-\x7F]/g, ""));
    }
  }

  function isSameOrigin(targetUrl) {
    if (!targetUrl) return true;
    try {
      var loc = (typeof window !== "undefined" && window.location) ? window.location : null;
      var base = (loc && loc.origin && loc.origin !== "null") ? loc.origin : ((loc && loc.href) ? loc.href : "");
      if (!base) return true;
      var target = new URL(targetUrl, base);
      if (loc && loc.origin && loc.origin !== "null") {
        return target.origin === loc.origin;
      }
      return target.protocol === loc.protocol && target.host === loc.host;
    } catch (e) {
      return false;
    }
  }

  const retriedInits = new WeakSet();
  const shieldingForms = new WeakSet();

  function attachShieldToken(targetInit, token) {
    targetInit.headers = targetInit.headers || {};
    if (targetInit.headers instanceof Headers) {
      targetInit.headers.set("X-Shield-Token", token);
    } else if (Array.isArray(targetInit.headers)) {
      targetInit.headers = [...targetInit.headers, ["X-Shield-Token", token]];
    } else {
      targetInit.headers = Object.assign({}, targetInit.headers, { "X-Shield-Token": token });
    }
  }

  function mergeInputHeaders(targetInit, inputHeaders) {
    if (!targetInit.headers) {
      targetInit.headers = {};
      if (typeof inputHeaders.forEach === 'function') {
        inputHeaders.forEach(function (v, k) { targetInit.headers[k] = v; });
      } else {
        Object.assign(targetInit.headers, inputHeaders);
      }
      return;
    }
    if (typeof inputHeaders.forEach === 'function') {
      if (targetInit.headers instanceof Headers) {
        inputHeaders.forEach(function (v, k) { if (!targetInit.headers.has(k)) targetInit.headers.set(k, v); });
      } else if (Array.isArray(targetInit.headers)) {
        var existingKeys = new Set(targetInit.headers.map(function (pair) { return pair[0].toLowerCase(); }));
        inputHeaders.forEach(function (v, k) { if (!existingKeys.has(k.toLowerCase())) targetInit.headers.push([k, v]); });
      } else {
        inputHeaders.forEach(function (v, k) { if (!(k in targetInit.headers)) targetInit.headers[k] = v; });
      }
      return;
    }
    if (typeof inputHeaders === 'object') {
      for (var hk in inputHeaders) {
        if (targetInit.headers instanceof Headers) {
          if (!targetInit.headers.has(hk)) targetInit.headers.set(hk, inputHeaders[hk]);
        } else if (Array.isArray(targetInit.headers)) {
          targetInit.headers.push([hk, inputHeaders[hk]]);
        } else if (!(hk in targetInit.headers)) {
          targetInit.headers[hk] = inputHeaders[hk];
        }
      }
    }
  }

  async function handleShieldRetry(response, input, init) {
    if (retriedInits.has(init)) return null;
    try {
      var clonedResponse = response.clone();
      var data = await clonedResponse.json();
      var newChallenge = data?._shield?.flagged ? data._shield.challenge : null;
      if (!newChallenge || !newChallenge.c || typeof newChallenge.d !== "number") return null;

      var meta = document.querySelector('meta[name="shield-challenge"]');
      if (!meta) return null;

      meta.content = newChallenge.c;
      meta.setAttribute("data-d", newChallenge.d);
      challenge = newChallenge.c;
      difficulty = newChallenge.d;
      powNonce = null;
      await solvePow();

      var newToken = await buildToken().catch(function () { return null; });
      if (!newToken) return null;

      var retryInit = Object.assign({}, init);
      retriedInits.add(retryInit);
      attachShieldToken(retryInit, newToken);
      return origFetch.call(window, input, retryInit);
    } catch (e) {
      return null;
    }
  }

  var origFetch = window.fetch;
  window.fetch = async function (input, init) {
    init = init || {};
    var method = "GET";
    if (init.method) {
      method = init.method;
    } else if (input && typeof input === "object" && input.method) {
      method = input.method;
    }
    method = method.toUpperCase();

    var reqUrl = typeof input === "string" ? input : (input ? (input.url || input.href || "") : "");
    if (input && input.headers) {
      mergeInputHeaders(init, input.headers);
    }
    if (isSameOrigin(reqUrl) && (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE")) {
      var token = await buildToken().catch(function () { return null; });
      if (token) {
        attachShieldToken(init, token);
      }
    }

    var response = await origFetch.call(window, input, init);

    if (isSameOrigin(reqUrl) && response.status === 403 && (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE")) {
      var retried = await handleShieldRetry(response, input, init);
      if (retried) return retried;
    }

    return response;
  };

  document.addEventListener("submit", function (ev) {
    var form = ev.target;
    if (shieldingForms.has(form)) return;
    if (form.closest && form.closest("d-form")) return;

    var getAttr = typeof form.getAttribute === "function" ? form.getAttribute("method") : "";
    var method = (getAttr || (typeof form.method === "string" ? form.method : "") || "GET").toUpperCase();
    if (method !== "POST") return;

    var action = (typeof form.action === "string" && form.action) ? form.action : (form.getAttribute ? form.getAttribute("action") : "") || "";
    if (!isSameOrigin(action)) return;

    var existing = form.querySelector('input[name="_shield"]');
    if (existing && existing.value) return;

    var submitter = ev.submitter || null;
    ev.preventDefault();
    shieldingForms.add(form);

    function submitForm() {
      if (typeof form.requestSubmit === "function") {
        try {
          if (submitter) {
            form.requestSubmit(submitter);
          } else {
            form.requestSubmit();
          }
          shieldingForms.delete(form);
          return;
        } catch (e) { }
      }
      try {
        if (typeof HTMLFormElement !== "undefined" && HTMLFormElement.prototype && typeof HTMLFormElement.prototype.submit === "function") {
          HTMLFormElement.prototype.submit.call(form);
          shieldingForms.delete(form);
          return;
        }
      } catch (e) { }
      if (typeof form.submit === "function") {
        try { form.submit(); } catch (e) { }
      }
      shieldingForms.delete(form);
    }

    buildToken().then(function (token) {
      if (token) {
        var input = form.querySelector('input[name="_shield"]');
        if (!input) {
          input = document.createElement("input");
          input.type = "hidden";
          input.name = "_shield";
          form.appendChild(input);
        }
        input.value = token;
      }
      submitForm();
    }).catch(function () {
      submitForm();
    }).finally(function () {
      setTimeout(function () { shieldingForms.delete(form); }, 50);
    });
  }, { capture: true });
}();