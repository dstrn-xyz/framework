/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

(function () {
  const win = window;
  const doc = document;

  if (win.__debugbar_loaded) return;
  if (doc.querySelector?.('#d-debugbar')) return;
  win.__debugbar_loaded = true;

  let internalMode = false;
  let internalStart = 0;
  let internalSum = 0;
  let totalListeners = 0;
  let viewMaps = null;
  let inspectorEventsBound = false;
  let cachedDomCount = 0;
  let lastDomCheck = 0;
  let minRendered = false;
  let updatePending = false;
  let compSyncPending = false;
  let serverRefreshPending = false;
  const copyButtonState = new WeakMap();
  const cleanedErrors = new WeakSet();

  const savedConf = (() => {
    try {
      const s = win.localStorage.getItem('d-debugbar-config');
      return s ? JSON.parse(s) : {};
    } catch {
      return {};
    }
  })();
  let idCounter = 0;

  function serializeSafeValue(val, seen, depth) {
    if (val === null || val === undefined) return 'null';
    if (typeof val === 'bigint') return JSON.stringify(val.toString());
    if (typeof val !== 'object') {
      const res = JSON.stringify(val);
      return res === undefined ? 'null' : res;
    }
    if (val instanceof Date) return JSON.stringify(val.toISOString());
    if (depth >= 20) return '"[MaxDepth]"';
    if (seen.has(val)) return '"[Circular]"';
    seen.add(val);
    try {
      if (Array.isArray(val)) {
        return '[' + val.map(item => serializeSafeValue(item, seen, depth + 1)).join(',') + ']';
      }
      const entries = Object.keys(val).map(k => JSON.stringify(k) + ':' + serializeSafeValue(val[k], seen, depth + 1));
      return '{' + entries.join(',') + '}';
    } finally {
      seen.delete(val);
    }
  }

  function pushBounded(arr, item, limit = 100) {
    const evicted = arr.length >= limit ? arr.shift() : null;
    arr.push(item);
    return evicted;
  }

  const Store = {
    server: { time: 0, routerTime: null, queries: [], logs: [], viewData: null, advisor: [] },
    console: [],
    network: [],
    socketEvents: [],
    socket: null,
    navigation: { page: 0, ttfb: 0, fcp: 0, lcp: 0, cls: 0 },
    config: {
      expanded: savedConf.expanded || false,
      height: savedConf.height || 400,
      width: savedConf.width || 400,
      position: savedConf.position || 'bottom',
      activeTab: savedConf.activeTab || 'viewData',
      showOverlay: savedConf.showOverlay !== false,
      hidden: savedConf.hidden === true,
      selectedNetId: null,
      netFilter: 'all',
      netSearch: '',
      netActiveTab: 'headers',
      expandedNetIds: new Set(),
      expandedSocketIds: new Set(),
      expandedConsoleIds: new Set(),
      expandedCompUids: new Set()
    },
    saveConfig() {
      try {
        win.localStorage.setItem('d-debugbar-config', JSON.stringify({
          expanded: this.config.expanded,
          height: this.config.height,
          width: this.config.width,
          position: this.config.position,
          activeTab: this.config.activeTab,
          showOverlay: this.config.showOverlay,
          hidden: this.config.hidden === true
        }));
      } catch { }
    },
    memTracker: { samples: [], maxSamples: 300 },
    cpuSamples: [],
    get internal() {
      return internalMode;
    },
    set internal(v) {
      if (v && !internalMode) {
        internalStart = performance.now();
      } else if (!v && internalMode) {
        internalSum += performance.now() - internalStart;
      }
      internalMode = v;
    }
  };

  function remapViewFrame(filePath, lineNum) {
    if (!lineNum || !viewMaps) return { filePath, lineNum };
    const vm = filePath.match(/(?:view:\/\/\/|\/views\/)([^:]+?)(?:\.d)?(?::|$)/);
    if (!vm) return { filePath, lineNum };
    const viewKey = vm[1].replace(/\.d$/, '').replace(/\//g, '.');
    const mapped = viewMaps[viewKey]?.map?.[lineNum];
    if (!mapped) return { filePath, lineNum };
    return {
      filePath: mapped.file ? `views/${mapped.file.replace(/\./g, '/')}.d` : filePath,
      lineNum: String(mapped.line)
    };
  }

  function splitLocationParts(loc) {
    const m = loc.match(/^(.*?):(\d+):(\d+)$/);
    if (m) return { filePath: m[1], lineNum: m[2] };
    const mNoCol = loc.match(/^(.*?):(\d+)$/);
    if (mNoCol) return { filePath: mNoCol[1], lineNum: mNoCol[2] };
    return { filePath: loc, lineNum: '' };
  }

  function parseFrameLocation(line) {
    const pm = line.match(/^at\s+(.+?)\s+\((.+)\)$/);
    if (pm) {
      const loc = splitLocationParts(pm[2]);
      return { fnName: pm[1], lineNum: loc.lineNum, filePath: loc.filePath };
    }
    const sm = line.match(/^at\s+(.+)$/);
    if (sm) {
      const loc = splitLocationParts(sm[1]);
      return { fnName: '', lineNum: loc.lineNum, filePath: loc.filePath };
    }
    const jsc = line.match(/^(.*?)@(.+)$/);
    if (jsc) {
      const loc = splitLocationParts(jsc[2]);
      return { fnName: jsc[1] === 'global code' ? '' : jsc[1], lineNum: loc.lineNum, filePath: loc.filePath };
    }
    if (/:\d+(?::\d+)?$/.test(line)) {
      const loc = splitLocationParts(line);
      return { fnName: '', lineNum: loc.lineNum, filePath: loc.filePath };
    }
    return { fnName: '', lineNum: '', filePath: '' };
  }

  const Utils = {
    fmt: (ms) => (!ms ? '-' : (ms < 1 ? ms.toFixed(2) + 'ms' : (ms < 1000 ? ms.toFixed(1) + 'ms' : (ms / 1000).toFixed(2) + 's'))),
    fmtBytes: (b) => {
      if (!b || b === Infinity) return '0B';
      const abs = Math.abs(b);
      const sign = b < 0 ? '-' : '';
      if (abs < 1024) return sign + abs + 'B';
      if (abs < 1048576) return sign + (abs / 1024).toFixed(1) + 'KB';
      return sign + (abs / 1048576).toFixed(1) + 'MB';
    },
    esc: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    safeJson: (v) => {
      try {
        return serializeSafeValue(v, new WeakSet(), 0);
      } catch {
        return String(v);
      }
    },
    hashStr: (str) => {
      let h = 2166136261;
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0).toString(36);
    },
    createFragment: (html) => {
      const tmpl = doc.createElement('template');
      if (tmpl && tmpl.content && typeof tmpl.content.cloneNode === 'function') {
        tmpl.innerHTML = html;
        return tmpl.content.cloneNode(true);
      }
      return tmpl;
    },
    flashCopied: (btn) => {
      if (!btn) return;
      let st = copyButtonState.get(btn);
      if (!st) {
        st = { copyTimer: null, origNodes: Array.from(btn.childNodes).map(n => n.cloneNode(true)) };
        copyButtonState.set(btn, st);
      } else if (st.copyTimer) {
        clearTimeout(st.copyTimer);
      } else {
        st.origNodes = Array.from(btn.childNodes).map(n => n.cloneNode(true));
      }
      btn.replaceChildren(Utils.createFragment('<i class="dstrn-check-line text-green"></i> copied!'));
      st.copyTimer = setTimeout(() => {
        if (st.origNodes) {
          btn.replaceChildren(...st.origNodes);
          st.origNodes = null;
        }
        st.copyTimer = null;
      }, 1500);
    },
    bindCopyButton: (btn) => {
      if (!btn) return;
      btn.onclick = () => {
        const val = btn.dataset.copyVal || '';
        try {
          if (win.navigator?.clipboard?.writeText) {
            win.navigator.clipboard.writeText(val);
          }
        } catch { }
        Utils.flashCopied(btn);
      };
    },
    sql: (sql) => {
      const k = /\b(SELECT|FROM|WHERE|AND|OR|INSERT|INTO|UPDATE|SET|DELETE|JOIN|LEFT|RIGHT|INNER|OUTER|ON|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|AS|IN|NOT|NULL|IS|LIKE|BETWEEN|EXISTS|DISTINCT|COUNT|SUM|AVG|MIN|MAX|VALUES|CREATE|ALTER|DROP|TABLE|INDEX|SHOW|TABLES|DATABASE)\b/gi;
      return Utils.esc(sql).replace(k, '<b class="text-accent-l">$1</b>');
    },
    payload: (html) => {
      const m = html.match(/<script[^>]*id="d-debugbar-payload"[^>]*>([\s\S]*?)<\/script>/);
      if (m) {
        try {
          return JSON.parse(m[1].replace(/<\\\//g, '</'));
        } catch { }
      }
      return null;
    },
    trimHtml: (html) => {
      const lines = html.split('\n');
      if (lines.length === 0) return '';
      lines[0] = lines[0].trimStart();
      if (lines.length === 1) return lines[0];

      let minIndent = Infinity;
      for (let i = 1; i < lines.length; i++) {
        const match = lines[i].match(/^(\s+)\S/);
        if (match && match[1].length < minIndent) minIndent = match[1].length;
      }

      if (minIndent === Infinity) return lines.join('\n').trim();
      return lines[0] + '\n' + lines.slice(1).map(l => l.substring(minIndent)).join('\n');
    },
    html: (html) => {
      return Utils.esc(html)
        .replace(/&lt;(\/?)([a-zA-Z0-9-]+)/g, '&lt;$1<span class="text-accent bold">$2</span>')
        .replace(/(\s)([a-zA-Z0-9-]+)=&quot;(.*?)&quot;/g, '$1<span class="text-blue">$2</span>=&quot;<span class="text-green">$3</span>&quot;');
    },
    serializeSnippet: (root, maxDepth = 2, depth = 0, indent = '') => {
      if (!root || root.nodeType !== 1) return '';
      const tag = root.tagName.toLowerCase();
      const id = Inspector.getId(root);
      const ind = indent + (depth > 0 ? '  ' : '');
      const wrap = (inner) => `<span class="dbar-node-sel pointer hover:text-accent" data-dom-node="${id}">${inner}</span>`;
      let attrs = '';
      if (root.id) attrs += ` <span class="text-blue">id</span>=<span class="text-green">"${Utils.esc(root.id)}"</span>`;
      if (root.className && typeof root.className === 'string' && root.className.trim()) {
        attrs += ` <span class="text-blue">class</span>=<span class="text-green">"${Utils.esc(root.className)}"</span>`;
      }
      if (root.hasAttribute && root.hasAttribute('data-dc-uid')) {
        attrs += ` <span class="text-blue">data-dc-uid</span>=<span class="text-green">"${Utils.esc(root.getAttribute('data-dc-uid'))}"</span>`;
      }
      const openInner = '&lt;<span class="text-accent bold">' + tag + '</span>' + attrs + '&gt;';
      const closeInner = '&lt;/<span class="text-accent bold">' + tag + '</span>&gt;';
      const opener = wrap(openInner);
      const closer = wrap(closeInner);
      const selfClosing = /^area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr$/i.test(tag);
      if (selfClosing) return ind + opener + '\n';
      if (depth >= maxDepth) {
        return ind + opener + (root.children.length ? '&hellip;' : Utils.esc((root.textContent || '').slice(0, 40))) + closer + '\n';
      }
      const kids = Array.from(root.childNodes);
      if (!kids.length) {
        const txt = (root.textContent || '').trim();
        return ind + opener + Utils.esc(txt.slice(0, 80)) + closer + '\n';
      }
      let out = ind + opener + '\n';
      for (const k of kids) {
        if (k.nodeType === 1) {
          out += Utils.serializeSnippet(k, maxDepth, depth + 1, ind);
        } else if (k.nodeType === 3) {
          const t = (k.textContent || '').trim();
          if (t) out += ind + '  ' + Utils.esc(t.slice(0, 80)) + '\n';
        }
      }
      out += ind + closer + '\n';
      return out;
    },
    stack: (rawStack) => {
      if (!rawStack) return { frames: [], html: '', topFrame: '' };
      const colors = {
        controller: 'text-accent',
        middleware: 'text-blue',
        model: 'text-green',
        view: 'text-purple',
        route: 'text-accent',
        job: 'text-blue',
        config: 'text-orange',
        command: 'text-blue',
        migration: 'text-green',
        seeder: 'text-green',
        component: 'text-cyan',
        native: 'text-accent',
        shield: 'text-yellow',
        app: 'text-content-l'
      };
      const formatFrames = (list) => {
        const html = list.map(f => `<div class="flex-row g-1 fs-08 py-025"><span class="${f.color} bold" style="min-width:7em">[${Utils.esc(f.category)}]</span><span class="text-content bold" style="min-width:12em">${Utils.esc(f.fnName)}</span><span class="text-content-d flex-1">${Utils.esc(f.filePath)}</span>${f.lineNum ? `<span class="text-accent bold">:${Utils.esc(f.lineNum)}</span>` : ''}</div>`).join('');
        const top = list[0];
        const topFrame = top ? `${(top.filePath || '').split('/').pop()}${top.lineNum ? ':' + top.lineNum : ''}` : '';
        return { frames: list, html, topFrame };
      };
      if (Array.isArray(rawStack)) {
        return formatFrames(rawStack.map(f => ({
          category: f.category || 'app',
          fnName: f.fnName || '',
          filePath: f.filePath || '',
          lineNum: f.lineNum || '',
          color: colors[f.category] || 'text-content-l'
        })));
      }
      const lines = rawStack.split('\n').filter(l => isStackFrameLine(l.trim()));
      const frames = [];
      for (const line of lines) {
        const l = line.trim();
        if (shouldSkipStackLine(l)) continue;
        let category = 'app', fnName = '', filePath = '', lineNum = '';
        if (l.includes('/controllers/')) category = 'controller';
        else if (l.includes('/middlewares/')) category = 'middleware';
        else if (l.includes('/models/')) category = 'model';
        else if (l.includes('view:///') || l.includes('/views/') || /\.d(?::|\))/.test(l)) category = 'view';
        else if (l.includes('/routes/')) category = 'route';
        else if (l.includes('/jobs/')) category = 'job';
        else if (l.includes('/components/') || /\/d[A-Z][a-zA-Z]+\.js/.test(l)) category = 'component';
        else if (l.includes('/js/native.js') || l.includes('native.js') || l.includes('transport-')) category = 'native';
        else if (l.includes('/js/shield.js') || l.includes('shield.js')) category = 'shield';

        const parsed = parseFrameLocation(l);
        fnName = parsed.fnName;
        lineNum = parsed.lineNum;
        filePath = parsed.filePath;

        if (category === 'view') {
          const remapped = remapViewFrame(filePath, lineNum);
          filePath = remapped.filePath;
          lineNum = remapped.lineNum;
        }

        const cleanPath = filePath
          .replace(/\.[a-f0-9]{32,64}\.hot\.[a-z]+$/i, '.js')
          .replace(/\.hot\.[a-z]+$/i, '.js')
          .replace(/\?.*$/, '');
        const shortFile = cleanPath
          .replace(/^https?:\/\/[^/]+\//, '')
          .replace(/^.*?(?=controllers\/|middlewares\/|models\/|routes\/|jobs\/|views\/|components\/|js\/|view:)/, '');
        frames.push({ category, fnName, filePath: shortFile, lineNum, color: colors[category] || 'text-content-l' });
      }

      return formatFrames(frames);
    }
  };

  const internalBundleRegex = /(?:^|\/|\b)(?:dstrn|debugbar|utils)(?:\.hot)?(?:\.bundle)?\.js(?::|\?|\b)/;
  const internalNativeRegex = /(?:^|\s)at (?:Array|Object|Function)\.[a-zA-Z0-9_$]+\s*\((?:<anonymous>|native)\)/;
  const internalSkipStackFns = [
    'node:', 'AsyncFunction',
    'executeInlineScript', 'executeExternalScript', 'executeScripts',
    'doSwap', 'fetchAndNavigate', 'runNavigation', 'cleanupDeep',
    'cleanRuntimeStack', 'cleanStack', 'cleanNativeStack',
    'buildFacadeMethod', 'bridgeCall', 'EventTarget.prototype.addEventListener',
    'EventTarget.prototype.removeEventListener', 'MutationObserver', 'new Function',
    'Function.apply', 'Function.call'
  ];

  function isStackFrameLine(t) {
    if (!t) return false;
    if (t.startsWith('at ')) return true;
    if (t.includes('@') && /:\d+(?::\d+)?$/.test(t)) return true;
    return /^(?:https?:\/\/|view:\/\/\/|file:\/\/|\/)/.test(t) && /:\d+(?::\d+)?$/.test(t);
  }

  function shouldSkipStackLine(line) {
    if (line.includes('[native code]')) return true;
    if (internalBundleRegex.test(line)) return true;
    if (internalNativeRegex.test(line)) return true;
    return internalSkipStackFns.some(s => line.includes(s));
  }

  function cleanStackString(raw) {
    if (!raw || typeof raw !== 'string') return raw;
    const lines = raw.split('\n');
    const firstIsHeader = lines.length > 0 && !isStackFrameLine(lines[0].trim());
    const filtered = lines.filter((l, i) => (i === 0 && firstIsHeader) || !shouldSkipStackLine(l));
    return filtered.join('\n');
  }

  function normalizeErrorMessage(msg) {
    if (!msg || typeof msg !== 'string') return '';
    return msg
      .replace(/^Unhandled rejection:\s*/i, '')
      .replace(/^Uncaught\s+(?:\w*(?:Error|Exception):\s*)?/i, '')
      .replace(/^\[[\w:-]+\]\s*/, '')
      .trim();
  }

  const seenErrors = new Set();
  function isDuplicateError(msg, stack) {
    const norm = normalizeErrorMessage(msg);
    const lines = (stack || '').split('\n');
    const topFrame = lines.slice(1).find(l => l.trim().length > 0)?.trim() || lines[0]?.trim() || '';
    const sig = `${norm}|${topFrame}`;
    if (seenErrors.has(sig)) return true;
    seenErrors.add(sig);
    if (seenErrors.size > 100) {
      const first = seenErrors.values().next().value;
      seenErrors.delete(first);
    }
    setTimeout(() => seenErrors.delete(sig), 500);
    return false;
  }

  const Engine = {
    init() {
      if (Array.isArray(win.__DF_ERR_BUF__)) {
        win.__DF_ERR_BUF__.forEach(e => {
          const entry = { ...e };
          if (!entry.stack && entry.err instanceof Error && entry.err.stack) {
            entry.stack = cleanedErrors.has(entry.err) ? entry.err.stack : cleanStackString(entry.err.stack);
          }
          if (entry.level === 'rejection') entry.level = 'error';
          entry.id = ++idCounter;
          pushBounded(Store.console, entry);
        });
        win.__DF_ERR_BUF__ = null;
      }

      win.onerror = (msg, src, line, col, err) => {
        let stack = err?.stack || null;
        if (stack && !cleanedErrors.has(err)) stack = cleanStackString(stack);
        const mStr = String(msg);
        if (isDuplicateError(mStr, stack)) return;
        const entry = { id: ++idCounter, level: 'error', msg: mStr, src, line, col, err, stack, ts: new Date().toLocaleTimeString() };
        const evicted = pushBounded(Store.console, entry);
        UI.update();
        UI.appendToList('console', UI.consoleRow(entry), evicted ? `[data-con-container="${evicted.id}"]` : null);
      };
      win.onunhandledrejection = (e) => {
        const err = e.reason;
        let stack = err?.stack || null;
        if (stack && !cleanedErrors.has(err)) stack = cleanStackString(stack);
        const mStr = `Unhandled rejection: ${String(err instanceof Error ? err.message : err)}`;
        if (isDuplicateError(mStr, stack)) return;
        const entry = { id: ++idCounter, level: 'error', msg: mStr, err, stack, ts: new Date().toLocaleTimeString() };
        const evicted = pushBounded(Store.console, entry);
        UI.update();
        UI.appendToList('console', UI.consoleRow(entry), evicted ? `[data-con-container="${evicted.id}"]` : null);
      };

      const reportError = (err, context) => {
        const msg = err instanceof Error ? err.message : String(err);
        let stack = err instanceof Error ? err.stack : null;
        if (stack && !cleanedErrors.has(err)) stack = cleanStackString(stack);
        const fullMsg = `[${context || 'app'}] ${msg}`;
        if (isDuplicateError(fullMsg, stack)) return;
        const entry = { id: ++idCounter, level: 'error', msg: fullMsg, err, stack, ts: new Date().toLocaleTimeString() };
        const evicted = pushBounded(Store.console, entry);
        UI.update();
        UI.appendToList('console', UI.consoleRow(entry), evicted ? `[data-con-container="${evicted.id}"]` : null);
      };

      if (typeof win.addEventListener === 'function') {
        win.addEventListener('d-debugbar:error', (e) => {
          const detail = e?.detail;
          if (!detail) return;
          reportError(detail.err, detail.context);
        });
      }

      try {
        const mapEl = doc.querySelector('#d-view-maps');
        if (mapEl) viewMaps = JSON.parse(mapEl.textContent);
      } catch { }

      this.listeners();
      Store.internal = true;
      this.console();
      this.network();
      this.perf();
      this.metrics();
      this.payload();
      this.sockets();
      this.components();
      this.resize();
      Store.internal = false;
      win.addEventListener('dspa:navigated', () => {
        Store.internal = true;
        this.swapRefresh();
        Store.internal = false;
      });
    },
    resize() {
      let sy, sx, sh, sw;
      let rafPending = false;
      const move = (e) => {
        if (Store.config.position === 'bottom') {
          const h = Math.max(100, Math.min(win.innerHeight * 0.9, sh + (sy - e.clientY)));
          Store.config.height = h;
          const el = doc.querySelector('.dbar-expanded');
          if (el) el.style.height = h + 'px';
        } else if (Store.config.position === 'left') {
          const w = Math.max(200, Math.min(win.innerWidth * 0.9, sw + (e.clientX - sx)));
          Store.config.width = w;
          const el = doc.querySelector('#d-debugbar');
          if (el) el.style.width = w + 'px';
          if (Store.config.expanded) doc.body.style.paddingLeft = w + 'px';
        } else {
          const w = Math.max(200, Math.min(win.innerWidth * 0.9, sw + (sx - e.clientX)));
          Store.config.width = w;
          const el = doc.querySelector('#d-debugbar');
          if (el) el.style.width = w + 'px';
          if (Store.config.expanded) doc.body.style.paddingRight = w + 'px';
        }

        if (Store.config.inspectedElement && Store.config.showOverlay && Store.config.activeTab === 'dom') {
          if (!rafPending) {
            rafPending = true;
            requestAnimationFrame(() => {
              rafPending = false;
              Inspector.drawOverlay(Store.config.inspectedElement);
            });
          }
        }
      };
      const up = () => {
        Store.saveConfig();
        doc.removeEventListener('mousemove', move);
        doc.removeEventListener('mouseup', up);
        doc.body.style.cursor = '';
      };
      doc.addEventListener('mousedown', e => {
        if (e.target.classList.contains('dbar-resizer')) {
          sy = e.clientY;
          sh = Store.config.height;
          sx = e.clientX;
          sw = Store.config.width;
          doc.addEventListener('mousemove', move);
          doc.addEventListener('mouseup', up);
          doc.body.style.cursor = Store.config.position === 'bottom' ? 'ns-resize' : 'ew-resize';
          e.preventDefault();
        }
      });
    },
    listeners() {
      totalListeners = 0;
      const refCount = new WeakMap();
      const registry = typeof FinalizationRegistry !== 'undefined' ? new FinalizationRegistry(state => {
        totalListeners -= state.c;
      }) : null;

      const oAdd = EventTarget.prototype.addEventListener;
      const oRem = EventTarget.prototype.removeEventListener;

      EventTarget.prototype.addEventListener = function (t, l, o) {
        if (!refCount.has(this)) {
          const state = { c: 0, items: [] };
          refCount.set(this, state);
          if (registry) registry.register(this, state);
        }
        if (Store.internal) return oAdd.call(this, t, l, o);
        const capture = typeof o === 'boolean' ? o : !!(o && o.capture);
        const state = refCount.get(this);
        const already = state.items.some(item => item.t === t && item.l === l && item.c === capture);
        if (!already) {
          state.items.push({ t, l, c: capture });
          state.c++;
          totalListeners++;
        }
        return oAdd.call(this, t, l, o);
      };

      EventTarget.prototype.removeEventListener = function (t, l, o) {
        if (refCount.has(this)) {
          const state = refCount.get(this);
          const capture = typeof o === 'boolean' ? o : !!(o && o.capture);
          const idx = state.items.findIndex(item => item.t === t && item.l === l && item.c === capture);
          if (idx !== -1) {
            state.items.splice(idx, 1);
            if (state.c > 0) {
              state.c--;
              totalListeners--;
            }
          }
        }
        return oRem.call(this, t, l, o);
      };
    },
    console() {
      ['log', 'info', 'warn', 'error'].forEach(l => {
        const o = win.console[l];
        win.console[l] = (...a) => {
          o.apply(win.console, a);
          const eObj = a.find(v => v instanceof Error);
          const msg = a.map(v => typeof v === 'object' && !(v instanceof Error) ? Utils.safeJson(v) : String(v instanceof Error ? v.message : v)).join(' ');
          let stack = eObj ? eObj.stack : (l === 'error' ? new Error().stack : null);
          if (stack && !cleanedErrors.has(eObj)) stack = cleanStackString(stack);
          if (l === 'error' && isDuplicateError(msg, stack)) return;
          const i = {
            id: ++idCounter,
            level: l,
            ts: new Date().toLocaleTimeString(),
            msg,
            err: eObj,
            stack
          };
          const evicted = pushBounded(Store.console, i);
          Store.internal = true;
          UI.update();
          UI.appendToList('console', UI.consoleRow(i), evicted ? `[data-con-container="${evicted.id}"]` : null);
          Store.internal = false;
        };
      });
    },
    network() {
      const f = win.fetch;
      const parseBody = (body) => {
        if (body instanceof FormData) {
          const obj = {};
          body.forEach((v, k) => { obj[k] = v instanceof File ? `[File: ${v.name}]` : v; });
          return JSON.stringify(obj);
        }
        if (body instanceof URLSearchParams) return JSON.stringify(Object.fromEntries(body.entries()));
        if (typeof body === 'object') return JSON.stringify(body);
        return body;
      };

      win.fetch = async (...a) => {
        const url = typeof a[0] === 'string' ? a[0] : a[0]?.url;
        if (typeof url === 'string' && (url.startsWith('ipc://') || url.startsWith('http://ipc.localhost') || url.startsWith('https://ipc.localhost'))) {
          return f(...a);
        }
        const opt = a[1] || {};
        let reqHeaders = {};
        if (opt.headers) {
          if (opt.headers instanceof Headers) reqHeaders = Object.fromEntries(opt.headers.entries());
          else if (Array.isArray(opt.headers)) reqHeaders = Object.fromEntries(opt.headers);
          else reqHeaders = { ...opt.headers };
        }
        const reqBody = parseBody(opt.body);
        const callStack = new Error().stack;
        const entry = { id: Math.random().toString(36).slice(2), url, method: opt.method || 'GET', start: performance.now(), status: 'pending', reqHeaders, reqBody, callStack };
        const evictedNet = pushBounded(Store.network, entry);
        UI.update();
        UI.updateTabBadge('network');
        UI.syncNetworkStart(entry, evictedNet);
        try {
          const r = await f(...a);
          entry.status = r.status;
          entry.duration = performance.now() - entry.start;
          entry.resHeaders = Object.fromEntries(r.headers.entries());

          const ct = r.headers.get('content-type') || '';
          const resBody = await r.clone().text();
          entry.resBody = resBody;

          if (ct.includes('application/json')) {
            try {
              const p = JSON.parse(resBody);
              if (p && p._debugbar) {
                const db = p._debugbar;
                delete p._debugbar;
                entry.resBody = JSON.stringify(p);
                if (db.reqHeaders) entry.reqHeaders = db.reqHeaders;
                Store.server = db;
                Store.socket = null;
                UI.scheduleServerRefresh();
              }
            } catch { }
          } else if (ct.includes('html')) {
            const p = Utils.payload(resBody);
            if (p) {
              if (p.reqHeaders) entry.reqHeaders = p.reqHeaders;
              Store.server = p;
              Store.socket = null;
              UI.scheduleServerRefresh();
              const el = doc.querySelector('#d-debugbar-payload');
              if (el) {
                const m = resBody.match(/<script[^>]*id="d-debugbar-payload"[^>]*>([\s\S]*?)<\/script>/);
                if (m) el.textContent = m[1];
              }
              const mapEl = doc.querySelector('#d-view-maps');
              if (mapEl) {
                const vm = resBody.match(/<script[^>]*id="d-view-maps"[^>]*>([\s\S]*?)<\/script>/);
                if (vm) mapEl.textContent = vm[1];
              }
            }
          }

          if (r.status >= 400) {
            const conEntry = { id: ++idCounter, level: 'error', msg: `[network] ${entry.method} ${entry.url} (${r.status})`, stack: callStack, ts: new Date().toLocaleTimeString() };
            const evictedCon = pushBounded(Store.console, conEntry);
            UI.appendToList('console', UI.consoleRow(conEntry), evictedCon ? `[data-con-container="${evictedCon.id}"]` : null);
          }

          return r;
        } catch (e) {
          entry.status = 'error';
          entry.duration = performance.now() - entry.start;
          const conEntry = { id: ++idCounter, level: 'error', msg: `[network] ${entry.method} ${entry.url}: ${e.message}`, stack: callStack, err: e, ts: new Date().toLocaleTimeString() };
          const evictedCon = pushBounded(Store.console, conEntry);
          UI.appendToList('console', UI.consoleRow(conEntry), evictedCon ? `[data-con-container="${evictedCon.id}"]` : null);
          throw e;
        } finally {
          UI.update();
          UI.updateTabBadge('network');
          UI.syncNetworkFinish(entry);
        }
      };
    },
    perf() {
      let perfTimer = null;
      let perfAttempts = 0;
      const obs = () => {
        const [n] = performance.getEntriesByType('navigation');
        if (n) {
          Store.navigation.ttfb = n.responseStart - n.startTime;
          Store.navigation.page = n.duration || (n.loadEventEnd - n.startTime);
        }
        const p = performance.getEntriesByType('paint').find(e => e.name === 'first-contentful-paint');
        if (p) Store.navigation.fcp = p.startTime;
        perfAttempts++;
        if ((n && p) || perfAttempts > 10) {
          if (perfTimer) {
            clearInterval(perfTimer);
            perfTimer = null;
          }
        }
      };
      perfTimer = setInterval(obs, 2000);
      obs();
      try {
        new PerformanceObserver(l => {
          Store.navigation.lcp = l.getEntries().pop().startTime;
          UI.update();
        }).observe({ type: 'largest-contentful-paint', buffered: true });
      } catch { }
    },
    metrics() {
      let last = performance.now();
      let busyTime = 0;
      let rafId = null;
      let lastActivity = performance.now();

      const recordActivity = () => {
        lastActivity = performance.now();
        startMeasure();
      };

      Engine.recordActivity = recordActivity;

      const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
      events.forEach(type => {
        if (typeof win.addEventListener === 'function') {
          win.addEventListener(type, recordActivity, { passive: true, capture: true });
        }
      });
      if (typeof win.addEventListener === 'function') {
        win.addEventListener('dspa:navigated', recordActivity);
        win.addEventListener('d-component:updated', recordActivity);
      }

      const measure = () => {
        const now = performance.now();
        const delta = now - last;
        if (delta > 20) {
          busyTime += (delta - 16.66);
        }
        last = now;
        rafId = requestAnimationFrame(measure);
      };

      const startMeasure = () => {
        if (rafId) return;
        last = performance.now();
        rafId = requestAnimationFrame(measure);
      };

      const stopMeasure = () => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      };

      startMeasure();

      setInterval(() => {
        if (doc.hidden) {
          stopMeasure();
          return;
        }

        const isIdle = !Store.config.expanded && (performance.now() - lastActivity > 3000);
        if (isIdle) {
          stopMeasure();
          return;
        }

        const internalLag = internalSum;
        internalSum = 0;
        const trueBusy = Math.max(0, busyTime - internalLag);
        const usage = Math.min(100, (trueBusy / 1000) * 100);
        Store.cpuSamples.push(usage);
        if (Store.cpuSamples.length > 40) Store.cpuSamples.shift();
        busyTime = 0;

        const m = win.performance?.memory;
        if (m) {
          const used = m.usedJSHeapSize;
          Store.memTracker.samples.push(used);
          if (Store.memTracker.samples.length > Store.memTracker.maxSamples) {
            Store.memTracker.samples.shift();
          }
        }

        UI.update();
      }, 1000);
    },
    getLeak() {
      const s = Store.memTracker.samples;
      if (s.length < 10) return { trend: 0, level: 'ok' };
      const trend = s[s.length - 1] - s[0];
      const mb = trend / 1048576;
      let level = 'ok';
      if (mb >= 5) level = 'bad';
      else if (mb >= 1) level = 'warn';

      let increases = 0;
      for (let i = 1; i < s.length; i++) {
        if (s[i] > s[i - 1]) increases++;
      }
      if (increases / s.length > 0.8 && mb > 0.1) {
        level = level === 'ok' ? 'warn' : level;
      }

      return { trend, level };
    },
    payload() {
      const exec = () => {
        const el = doc.querySelector('#d-debugbar-payload');
        if (el) {
          try {
            Store.server = JSON.parse(el.textContent.replace(/<\\\//g, '</'));
            UI.render();
          } catch (e) {
            console.error('[debugbar] failed to parse payload', e);
          }
          return true;
        }
        return false;
      };
      if (exec()) return;
      let attempts = 0;
      const t = setInterval(() => {
        if (exec() || ++attempts > 50) clearInterval(t);
      }, 50);
    },
    sockets() {
      let attempts = 0;
      const t = setInterval(() => {
        const ws = win.Socket?.ws;
        if (ws?.readyState === 1) {
          const originalSend = ws.send;
          ws.send = function (data) {
            try {
              const d = typeof data === 'string' ? JSON.parse(data) : {};
              const s = { id: Math.random().toString(36).slice(2), type: 'UP', event: d.event || 'send', payload: d, time: new Date().toLocaleTimeString(), duration: null };
              const evicted = pushBounded(Store.socketEvents, s);
              UI.appendToList('socket', UI.socketRow(s), evicted ? `[data-sock-container="${evicted.id}"]` : null);
            } catch { }
            return originalSend.apply(this, arguments);
          };

          ws.addEventListener('message', e => {
            try {
              const d = JSON.parse(e.data);
              if (d._debugbar) {
                Store.socket = d._debugbar;
                UI.scheduleServerRefresh();
              }
              const { _debugbar, ...actualPayload } = d;
              const s = { id: Math.random().toString(36).slice(2), type: 'DOWN', event: d.event || 'message', payload: actualPayload, metadata: _debugbar, time: new Date().toLocaleTimeString(), duration: _debugbar?.time || null };
              const evicted = pushBounded(Store.socketEvents, s);
              UI.appendToList('socket', UI.socketRow(s), evicted ? `[data-sock-container="${evicted.id}"]` : null);
            } catch { }
          });
          clearInterval(t);
        } else if (++attempts > 30) {
          clearInterval(t);
        }
      }, 500);
    },
    components() {
      win.addEventListener('d-component:updated', () => {
        UI.scheduleComponentsSync();
      });
    },
    swapRefresh() {
      const el = doc.querySelector('#d-debugbar-payload');
      if (el) {
        try {
          Store.server = JSON.parse(el.textContent.replace(/<\\\//g, '</'));
          Store.socket = null;
        } catch (e) {
          console.warn('[dbar-swap] parse failed', e.message);
        }
      }
      const mapEl = doc.querySelector('#d-view-maps');
      if (mapEl) {
        try {
          viewMaps = JSON.parse(mapEl.textContent);
        } catch { }
      } else {
        viewMaps = null;
      }
      cachedDomCount = 0;
      UI.render();
    }
  };

  function matchStyleRule(el, rule, href) {
    try {
      if (el.matches(rule.selectorText)) {
        return { selector: rule.selectorText, cssText: rule.style.cssText, href };
      }
    } catch { }
    return null;
  }

  function collectMatchedRules(el, cssRules, href) {
    const matched = [];
    for (let j = 0; j < cssRules.length; j++) {
      const rule = cssRules[j];
      if (rule.type === 1) {
        const m = matchStyleRule(el, rule, href);
        if (m) matched.push(m);
      } else if (rule.type === 4 && win.matchMedia(rule.conditionText).matches) {
        const mediaRules = rule.cssRules || [];
        const mediaHref = `${href} (${rule.conditionText})`;
        for (let k = 0; k < mediaRules.length; k++) {
          if (mediaRules[k].type === 1) {
            const m = matchStyleRule(el, mediaRules[k], mediaHref);
            if (m) matched.push(m);
          }
        }
      }
    }
    return matched;
  }

  const Inspector = {
    active: false,
    hoverEl: null,
    overlay: null,
    nodeMap: new WeakMap(),
    nodeById: new Map(),
    nextId: 1,
    drawOverlay(el) {
      if (!this.overlay) {
        this.overlay = doc.createElement('div');
        this.overlay.id = 'd-debugbar-overlay';
        this.overlay.setAttribute('d-spa-keep', '');
        this.overlay.style.cssText = 'position:fixed; pointer-events:none; z-index:999998; top:0; left:0; width:100%; height:100%; display:none;';
        this.marginBox = doc.createElement('div');
        this.marginBox.style.cssText = 'position:absolute; box-sizing:content-box; border-style:solid; border-color:rgba(255, 140, 0, 0.3); transition:all 0.1s;';
        this.overlay.appendChild(this.marginBox);
        this.paddingBox = doc.createElement('div');
        this.paddingBox.style.cssText = 'position:absolute; box-sizing:content-box; border-style:solid; border-color:rgba(76, 175, 80, 0.3); transition:all 0.1s;';
        this.overlay.appendChild(this.paddingBox);
        this.contentBox = doc.createElement('div');
        this.contentBox.style.cssText = 'position:absolute; box-sizing:border-box; background:rgba(33, 150, 243, 0.3); transition:all 0.1s;';
        this.overlay.appendChild(this.contentBox);
        this.borderBox = doc.createElement('div');
        this.borderBox.style.cssText = 'position:absolute; box-sizing:border-box; border:2px solid var(--accent); transition:all 0.1s;';
        this.overlay.appendChild(this.borderBox);
        this.gapContainer = doc.createElement('div');
        this.overlay.appendChild(this.gapContainer);
        doc.body.appendChild(this.overlay);
      }
      if (!el || !Store.config.showOverlay) {
        this.overlay.style.display = 'none';
        return;
      }
      const rect = el.getBoundingClientRect();
      const style = win.getComputedStyle(el);
      const mt = parseFloat(style.marginTop) || 0;
      const mr = parseFloat(style.marginRight) || 0;
      const mb = parseFloat(style.marginBottom) || 0;
      const ml = parseFloat(style.marginLeft) || 0;
      const pt = parseFloat(style.paddingTop) || 0;
      const pr = parseFloat(style.paddingRight) || 0;
      const pb = parseFloat(style.paddingBottom) || 0;
      const pl = parseFloat(style.paddingLeft) || 0;
      const bt = parseFloat(style.borderTopWidth) || 0;
      const br = parseFloat(style.borderRightWidth) || 0;
      const bb = parseFloat(style.borderBottomWidth) || 0;
      const bl = parseFloat(style.borderLeftWidth) || 0;
      this.marginBox.style.top = (rect.top - mt) + 'px';
      this.marginBox.style.left = (rect.left - ml) + 'px';
      this.marginBox.style.width = rect.width + 'px';
      this.marginBox.style.height = rect.height + 'px';
      this.marginBox.style.borderWidth = `${mt}px ${mr}px ${mb}px ${ml}px`;
      this.borderBox.style.top = rect.top + 'px';
      this.borderBox.style.left = rect.left + 'px';
      this.borderBox.style.width = rect.width + 'px';
      this.borderBox.style.height = rect.height + 'px';
      const cw = Math.max(0, rect.width - bl - br - pl - pr);
      const ch = Math.max(0, rect.height - bt - bb - pt - pb);
      this.paddingBox.style.top = (rect.top + bt) + 'px';
      this.paddingBox.style.left = (rect.left + bl) + 'px';
      this.paddingBox.style.width = cw + 'px';
      this.paddingBox.style.height = ch + 'px';
      this.paddingBox.style.borderWidth = `${pt}px ${pr}px ${pb}px ${pl}px`;
      this.contentBox.style.top = (rect.top + bt + pt) + 'px';
      this.contentBox.style.left = (rect.left + bl + pl) + 'px';
      this.contentBox.style.width = cw + 'px';
      this.contentBox.style.height = ch + 'px';
      this.gapContainer.replaceChildren();
      const colGap = parseFloat(style.columnGap) || 0;
      const rowGap = parseFloat(style.rowGap) || 0;
      const isGrid = style.display.includes('grid');
      const isFlex = style.display.includes('flex');
      if ((isGrid || isFlex) && (colGap > 0 || rowGap > 0)) {
        const children = Array.from(el.children).filter(c => {
          const s = win.getComputedStyle(c);
          return s.display !== 'none' && s.position !== 'absolute' && s.position !== 'fixed';
        });
        const colGaps = [];
        const rowGaps = [];
        children.forEach(c1 => {
          const r1 = c1.getBoundingClientRect();
          children.forEach(c2 => {
            if (c1 === c2) return;
            const r2 = c2.getBoundingClientRect();
            if (colGap > 0 && Math.abs(r2.left - r1.right - colGap) < 1.5) colGaps.push({ left: r1.right, width: r2.left - r1.right });
            if (rowGap > 0 && Math.abs(r2.top - r1.bottom - rowGap) < 1.5) rowGaps.push({ top: r1.bottom, height: r2.top - r1.bottom });
          });
        });
        const uniqueColGaps = [];
        colGaps.forEach(g => { if (!uniqueColGaps.some(u => Math.abs(u.left - g.left) < 1.5)) uniqueColGaps.push(g); });
        const uniqueRowGaps = [];
        rowGaps.forEach(g => { if (!uniqueRowGaps.some(u => Math.abs(u.top - g.top) < 1.5)) uniqueRowGaps.push(g); });
        const cLeft = rect.left + bl + pl;
        const cTop = rect.top + bt + pt;
        const drawn = new Set();
        const drawGap = (x, y, w, h) => {
          const key = Math.round(x) + '-' + Math.round(y) + '-' + Math.round(w) + '-' + Math.round(h);
          if (drawn.has(key)) return;
          drawn.add(key);
          const g = doc.createElement('div');
          g.style.cssText = 'position:absolute; background:rgba(156, 39, 176, 0.4); box-sizing:border-box;';
          g.style.left = x + 'px';
          g.style.top = y + 'px';
          g.style.width = w + 'px';
          g.style.height = h + 'px';
          this.gapContainer.appendChild(g);
        };
        if (isGrid) {
          uniqueColGaps.forEach(g => drawGap(g.left, cTop, g.width, ch));
          uniqueRowGaps.forEach(g => drawGap(cLeft, g.top, cw, g.height));
        } else if (isFlex) {
          uniqueRowGaps.forEach(g => drawGap(cLeft, g.top, cw, g.height));
          children.forEach(c1 => {
            const r1 = c1.getBoundingClientRect();
            children.forEach(c2 => {
              if (c1 === c2) return;
              const r2 = c2.getBoundingClientRect();
              if (colGap > 0 && Math.abs(r2.left - r1.right - colGap) < 1.5) {
                const top = Math.min(r1.top, r2.top);
                const bottom = Math.max(r1.bottom, r2.bottom);
                drawGap(r1.right, top, r2.left - r1.right, bottom - top);
              }
            });
          });
        }
      }
      this.overlay.style.display = 'block';
    },
    toggle() {
      this.active = !this.active;
      if (this.active) {
        if (!inspectorEventsBound) {
          inspectorEventsBound = true;
          doc.addEventListener('mousemove', e => {
            if (!this.active) return;
            Store.internal = true;
            const el = doc.elementFromPoint(e.clientX, e.clientY);
            if (el && el !== this.hoverEl && !el.closest('#d-debugbar')) {
              this.hoverEl = el;
              this.drawOverlay(el);
            }
            Store.internal = false;
          });
          doc.addEventListener('click', e => {
            if (!this.active) return;
            Store.internal = true;
            if (!e.target.closest('#d-debugbar')) {
              e.preventDefault();
              e.stopPropagation();
              this.active = false;
              Store.config.inspectedElement = this.hoverEl;
              const wasExpanded = Store.config.expanded;
              Store.config.activeTab = 'dom';
              Store.config.expanded = true;
              if (!wasExpanded) UI.render();
              else {
                UI.activateTab('dom');
                UI.updateInspectButton();
              }
            }
            Store.internal = false;
          }, { capture: true });
        }
      } else {
        this.drawOverlay(Store.config.inspectedElement);
      }
      UI.updateInspectButton();
      if (Store.config.expanded && Store.config.activeTab === 'dom') {
        UI.refreshPanel(false);
      }
    },
    getId(node) {
      if (!this.nodeMap.has(node)) {
        const id = this.nextId;
        this.nodeMap.set(node, id);
        this.nodeById.set(String(id), typeof WeakRef === 'function' ? new WeakRef(node) : node);
        this.nextId++;
      }
      return this.nodeMap.get(node);
    },
    getNode(id) {
      const key = String(id);
      const entry = this.nodeById.get(key);
      if (!entry) return undefined;
      if (typeof WeakRef === 'function') {
        const node = entry.deref();
        if (!node) {
          this.nodeById.delete(key);
          return undefined;
        }
        return node;
      }
      return entry;
    },
    getMatchedCSSRules(el) {
      if (!el || el.nodeType !== 1) return [];
      const rules = [];
      try {
        for (let i = 0; i < doc.styleSheets.length; i++) {
          const sheet = doc.styleSheets[i];
          const href = sheet.href ? sheet.href.split('/').pop() : '<inline>';
          let cssRules;
          try {
            cssRules = sheet.cssRules || sheet.rules;
          } catch {
            continue;
          }
          if (!cssRules) continue;
          rules.push(...collectMatchedRules(el, cssRules, href));
        }
      } catch { }
      return rules;
    }
  };

  const UI = {
    bar: null,
    restoreBtn: null,
    getDomCount(force = false) {
      const now = performance.now();
      if (!force && cachedDomCount && (now - lastDomCheck < 5000)) {
        return cachedDomCount;
      }
      lastDomCheck = now;
      const selfNodes = this.bar ? this.bar.querySelectorAll('*').length : 0;
      const total = doc.querySelectorAll ? doc.querySelectorAll('*').length : 0;
      cachedDomCount = Math.max(0, total - selfNodes);
      return cachedDomCount;
    },
    init() {
      const s = doc.createElement('style');
      s.textContent = `
        #d-debugbar { z-index: 999999; contain: layout paint style; font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 11px; }
        #d-debugbar-restore { position: fixed; right: 12px; bottom: 12px; z-index: 999999; width: 2.25rem; height: 2.25rem; border-radius: 9999px; display: none; align-items: center; justify-content: center; cursor: pointer; padding: 0; background: var(--container-d); color: var(--accent); border: var(--border-s); font-size: 1.05rem; }
        .dbar-sep { width: 1px; height: 1.1em; background: var(--separator); opacity: 0.5; }
        .dbar-resizer { position: absolute; z-index: 1000; }
        .dbar-resizer-bottom { top: -3px; left: 0; right: 0; height: 6px; cursor: ns-resize; }
        .dbar-resizer-left { top: 0; bottom: 0; right: -3px; width: 6px; cursor: ew-resize; }
        .dbar-resizer-right { top: 0; bottom: 0; left: -3px; width: 6px; cursor: ew-resize; }
        .dbar-tab { padding: .75em .4em; cursor: pointer; border-bottom: .2em solid transparent; font-size: .9em; font-weight: 600; text-transform: lowercase; transition: all .2s; flex-shrink: 0; }
        .dbar-tab.active { color: var(--accent); border-bottom-color: var(--accent); }
        .dbar-tab:hover { color: var(--content-l); }
        .dbar-tabs::-webkit-scrollbar { height: 0; background: transparent; }
        .dbar-err-pill { padding: .15em .5em; border-radius: .4em; font-weight: 700; background: var(--red); color: var(--white); box-shadow: 0 0 0 2px rgba(212,106,106,0.35); }
        .dbar-err-pill-count { background: rgba(0,0,0,0.25); padding: 0 .25em; border-radius: .25em; margin-left: .25em; }
        .dbar-scope-layout { display: flex; width: 100%; height: 100%; min-height: 0; }
        @media (max-width: 780px) {
          .dbar-scope-layout { flex-direction: column !important; }
          .dbar-scope-layout .dbar-scope-list { border-right: none !important; border-bottom: 1px solid var(--border-normal) !important; max-height: 50%; }
          .dbar-scope-layout .dbar-scope-visual { min-height: 240px; }
        }
        .dbar-scope-card { flex-shrink: 0; min-height: fit-content; }
        .dbar-scope-card.dbar-scope-active { border-color: var(--accent) !important; background: var(--container-l) !important; }
        .dbar-iso-stage { transform-style: preserve-3d; transition: transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1); }
        .dbar-iso-layer-hit { transform-style: preserve-3d; pointer-events: auto; }
        .dbar-iso-layer-plate {
          transform-style: preserve-3d;
          transition: border-color 0.24s, background 0.24s;
          background: color-mix(in srgb, var(--container) 94%, transparent);
          backdrop-filter: blur(10px);
          border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
          box-shadow: var(--shadow-l);
          will-change: transform;
        }
        .dbar-iso-layer-hit:hover .dbar-iso-layer-plate,
        .dbar-iso-layer-hit.dbar-scope-active .dbar-iso-layer-plate {
          box-shadow: var(--shadow-l);
          border-color: var(--accent-l) !important;
          background: color-mix(in srgb, var(--container-l) 98%, transparent) !important;
        }
        .dbar-net-layout { display: flex; width: 100%; height: 100%; min-height: 0; }
        @media (max-width: 780px) {
          .dbar-net-layout { flex-direction: column !important; }
          .dbar-net-layout .dbar-net-list { width: 100% !important; max-width: 100% !important; border-right: none !important; border-bottom: 1px solid var(--border-normal) !important; max-height: 45%; }
          .dbar-net-layout .dbar-net-detail { min-height: 240px; }
        }
        .dbar-net-card { flex-shrink: 0; min-height: fit-content; }
        .dbar-net-card.dbar-net-active { border-color: var(--accent) !important; background: var(--container-l) !important; }
      `;
      doc.head.appendChild(s);
      this.render();
    },
    getScopeCount() {
      const detail = { scopes: null };
      if (typeof win.dispatchEvent === 'function') {
        win.dispatchEvent(new CustomEvent('d-spa:inspect-scopes', { detail }));
      }
      if (!Array.isArray(detail.scopes)) return 0;
      let count = 0;
      for (const s of detail.scopes) {
        if (!s.aborted) count++;
      }
      return count;
    },
    getActiveScopes() {
      const detail = { scopes: null };
      if (typeof win.dispatchEvent === 'function') {
        win.dispatchEvent(new CustomEvent('d-spa:inspect-scopes', { detail }));
      }
      if (!Array.isArray(detail.scopes)) return [];
      return detail.scopes
        .filter(s => !s.aborted)
        .sort((a, b) => a.id - b.id);
    },
    errorCount() {
      const serverErr = (Store.server.logs || []).filter(l => l.level === 'error').length
        + ((Store.socket?.logs || []).filter(l => l.level === 'error')).length;
      const consoleErr = Store.console.filter(c => c.level === 'error').length;
      const netErr = Store.network.filter(n => typeof n.status === 'number' && n.status >= 500).length;
      return serverErr + consoleErr + netErr;
    },
    withInternal(fn) {
      const prev = Store.internal;
      if (!prev) Store.internal = true;
      try {
        return fn();
      } finally {
        if (!prev) Store.internal = false;
      }
    },
    syncRestore() {
      if (!this.restoreBtn) {
        const btn = doc.createElement('button');
        btn.id = 'd-debugbar-restore';
        btn.setAttribute('d-spa-keep', '');
        btn.setAttribute('title', 'show debug bar');
        const icon = doc.createElement('i');
        icon.className = 'dstrn-dframework';
        btn.appendChild(icon);
        btn.onclick = () => {
          Store.config.hidden = false;
          Store.saveConfig();
          this.render();
        };
        doc.body.appendChild(btn);
        this.restoreBtn = btn;
      }
      this.restoreBtn.style.display = Store.config.hidden ? 'flex' : 'none';
    },
    syncMinBar() {
      if (Store.config.hidden) return;
      if (!this.bar) return;
      const min = this.bar.querySelector('.dbar-min');
      if (!min) return;
      if (!minRendered) {
        const isExp = Store.config.expanded;
        const pos = isExp ? Store.config.position : 'bottom';
        min.replaceChildren(Utils.createFragment(this.renderMin(pos)));
        minRendered = true;
        return;
      }
      this.updateMin();
    },
    update() {
      if (Store.config.hidden) return;
      if (updatePending) return;
      updatePending = true;
      requestAnimationFrame(() => {
        updatePending = false;
        this.withInternal(() => this.syncMinBar());
      });
    },
    updateMin() {
      if (Store.config.hidden) return;
      const s = Store.server, n = Store.navigation, m = win.performance?.memory;
      const res = performance.getEntriesByType('resource').reduce((a, b) => a + (b.decodedBodySize || 0), 0);
      const leak = Engine.getLeak();

      const setText = (id, text, cls) => {
        const el = doc.querySelector('#' + id);
        if (el) {
          if (el.textContent !== String(text)) el.textContent = String(text);
          if (cls && el.className !== cls) el.className = cls;
        }
      };

      setText('dbar-min-server', Utils.fmt(s.routerTime || s.time));
      setText('dbar-min-queries', s.queries.length + (Store.socket?.queries.length || 0));

      const n1Count = (s.queries || []).filter(q => q.nPlusOne).length;
      const n1Wrap = doc.querySelector('#dbar-min-n1-wrap');
      if (n1Wrap) {
        n1Wrap.style.display = n1Count > 0 ? '' : 'none';
        setText('dbar-min-n1', `${n1Count} n+1`);
      }

      const advCount = (s.advisor || []).length;
      const advWrap = doc.querySelector('#dbar-min-advisor-wrap');
      if (advWrap) {
        advWrap.style.display = advCount > 0 ? '' : 'none';
        setText('dbar-min-advisor', `${advCount} advisor`);
      }

      if (m) {
        const leakColor = leak.level === 'bad' ? 'text-red' : (leak.level === 'warn' ? 'text-accent' : 'text-green');
        setText('dbar-min-mem', Utils.fmtBytes(m.usedJSHeapSize));
        setText('dbar-min-leak', Utils.fmtBytes(leak.trend), leakColor);
        setText('dbar-min-assets', Utils.fmtBytes(res));
        const avg = Store.cpuSamples.length
          ? Store.cpuSamples.reduce((a, b) => a + b, 0) / Store.cpuSamples.length
          : 0.0;
        const cpuText = avg.toFixed(1) + '%';
        setText('dbar-min-cpu', cpuText);
      }
      setText('dbar-min-dom', this.getDomCount());
      setText('dbar-min-listeners', totalListeners);
      setText('dbar-min-ttfb', Utils.fmt(n.ttfb));
      setText('dbar-min-fcp', Utils.fmt(n.fcp));
      setText('dbar-min-lcp', Utils.fmt(n.lcp));
      const errCount = this.errorCount();
      const badge = doc.querySelector('#dbar-min-errors');
      if (errCount > 0 && !badge) {
        minRendered = false;
        const min = this.bar?.querySelector('.dbar-min');
        if (min) {
          const pos = Store.config.expanded ? Store.config.position : 'bottom';
          min.replaceChildren(Utils.createFragment(this.renderMin(pos)));
          minRendered = true;
        }
      } else if (badge) {
        if (errCount > 0) {
          badge.style.display = '';
          if (badge.dataset.count !== String(errCount)) {
            badge.dataset.count = String(errCount);
            const c = badge.querySelector('.dbar-err-pill-count');
            if (c) c.textContent = String(errCount);
          }
        } else {
          badge.style.display = 'none';
        }
      }
    },
    getTabStats(tabName) {
      if (tabName === 'scope') return { count: this.getScopeCount(), hasError: false };
      if (tabName === 'components') return { count: win.dComponent?.instances?.size || 0, hasError: false };
      if (tabName === 'server') {
        const count = Store.server.logs.length + (Store.socket?.logs.length || 0);
        return { count, hasError: false };
      }
      if (tabName === 'queries') {
        const count = Store.server.queries.length + (Store.socket?.queries.length || 0);
        const hasError = Store.server.queries.some(q => q.nPlusOne);
        return { count, hasError };
      }
      if (tabName === 'console') {
        return { count: Store.console.length, hasError: Store.console.some(c => c.level === 'error') };
      }
      if (tabName === 'network') {
        const hasError = Store.network.some(n => n.status === 'error' || (typeof n.status === 'number' && n.status >= 400));
        return { count: Store.network.length, hasError };
      }
      if (tabName === 'socket') {
        const hasError = Store.socketEvents.some(s => s.type === 'DOWN' || s.type === 'ERROR');
        return { count: Store.socketEvents.length, hasError };
      }
      return { count: 0, hasError: false };
    },
    updateTabBadge(tabName) {
      if (Store.config.hidden) return;
      this.withInternal(() => {
        const tab = this.bar?.querySelector(`.dbar-tab[data-debugbartab="${tabName}"]`);
        if (!tab) return;
        const { count, hasError } = this.getTabStats(tabName);
        const countEl = tab.querySelector('.dbar-tab-count');
        if (countEl) {
          const nextText = `(${count})`;
          if (countEl.textContent !== nextText) countEl.textContent = nextText;
          countEl.style.display = count ? '' : 'none';
        }
        const dotEl = tab.querySelector('.dbar-tab-dot');
        if (dotEl) dotEl.style.display = hasError ? '' : 'none';
      });
    },
    updateInspectButton() {
      this.withInternal(() => {
        const btn = this.bar?.querySelector('.dbar-min [data-cmd="inspect"]');
        if (!btn) return;
        const label = Inspector.active ? 'cancel' : 'inspect';
        if (btn.textContent.trim() !== label) btn.textContent = label;
        btn.title = Inspector.active ? 'cancel selection' : 'select element';
        btn.className = `pointer fs-08 px-05 py-01 bdr-03 border-0 bg-transparent tr-02 ${Inspector.active ? 'text-red bold' : 'text-content-d hover:text-accent'}`;
      });
    },
    refreshPanel(preserveScroll = false) {
      if (Store.config.hidden) return;
      this.withInternal(() => {
        const panel = this.bar?.querySelector('.dbar-panel');
        if (!panel) return;
        const prevScroll = panel.scrollTop;
        const isBottom = panel.scrollHeight - panel.scrollTop <= panel.clientHeight + 10;
        panel.replaceChildren(Utils.createFragment(this.panel()));
        if (preserveScroll) {
          if (isBottom && Store.config.activeTab === 'server') panel.scrollTop = panel.scrollHeight;
          else panel.scrollTop = prevScroll;
        } else {
          panel.scrollTop = 0;
        }
      });
    },
    activateTab(tabName) {
      Store.config.activeTab = tabName;
      Store.saveConfig();
      this.withInternal(() => {
        this.bar?.querySelectorAll('.dbar-tab').forEach(t => {
          const isActive = t.dataset.debugbartab === tabName;
          t.classList.toggle('active', isActive);
          t.classList.toggle('bold', isActive);
          t.classList.toggle('text-content-d', !isActive);
        });
        this.refreshPanel(false);
      });
      requestAnimationFrame(() => {
        if (Store.config.activeTab === 'dom' && Store.config.inspectedElement) {
          Inspector.drawOverlay(Store.config.inspectedElement);
        } else {
          Inspector.drawOverlay(null);
        }
      });
    },
    scheduleComponentsSync() {
      if (compSyncPending) return;
      compSyncPending = true;
      requestAnimationFrame(() => {
        compSyncPending = false;
        this.withInternal(() => {
          this.updateTabBadge('components');
          if (Store.config.expanded && Store.config.activeTab === 'components') {
            this.syncComponents();
          }
        });
      });
    },
    scheduleServerRefresh() {
      if (serverRefreshPending) return;
      serverRefreshPending = true;
      requestAnimationFrame(() => {
        serverRefreshPending = false;
        this.withInternal(() => {
          this.syncMinBar();
          this.updateTabBadge('server');
          this.updateTabBadge('queries');
          const t = Store.config.activeTab;
          if (Store.config.expanded && (t === 'viewData' || t === 'server' || t === 'queries')) {
            this.refreshPanel(true);
          }
        });
      });
    },
    appendToList(tabName, itemHtml, evictedSelector = null) {
      this.withInternal(() => {
        this.updateTabBadge(tabName);
        if (!(Store.config.expanded && Store.config.activeTab === tabName)) return;

        const panel = this.bar?.querySelector('.dbar-panel');
        if (!panel) return;

        if (evictedSelector) {
          const evictedEl = panel.querySelector(evictedSelector);
          if (evictedEl) evictedEl.remove();
        }

        const list = panel.querySelector('.flex-column');
        if (list) {
          const isBottom = panel.scrollHeight - panel.scrollTop <= panel.clientHeight + 10;
          list.appendChild(Utils.createFragment(itemHtml));
          if (isBottom) panel.scrollTop = panel.scrollHeight;
          return;
        }

        panel.replaceChildren(Utils.createFragment(this[tabName]()));
      });
    },
    renderMin(pos = 'bottom') {
      const s = Store.server, n = Store.navigation, m = win.performance?.memory;
      const res = (performance.getEntriesByType ? performance.getEntriesByType('resource') : []).reduce((a, b) => a + (b.decodedBodySize || 0), 0);
      const leak = Engine.getLeak();

      let h = `<div class="flex-row align-center g-025 bold text-accent mr-1"><i class="dstrn-dframework"></i> debug</div>`;
      if (pos === 'bottom') h += `<div class="dbar-sep mx-05"></div>`;

      const n1Count = (s.queries || []).filter(q => q.nPlusOne).length;
      const advCount = (s.advisor || []).length;
      h += `<div class="flex-row align-center flex-wrap g-1 justify-center">
        <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">server</span><span id="dbar-min-server" class="text-green">${Utils.fmt(s.routerTime || s.time)}</span></span>
        <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">queries</span><span id="dbar-min-queries" class="text-accent">${s.queries.length + (Store.socket?.queries.length || 0)}</span></span>
        <span id="dbar-min-n1-wrap" class="flex-row g-025 fs-075 px-05 py-01 bdr-03 whitespace-nowrap bg-red text-white bold" style="display:${n1Count > 0 ? '' : 'none'}"><span id="dbar-min-n1">${n1Count} n+1</span></span>
        <span id="dbar-min-advisor-wrap" class="flex-row g-025 fs-075 px-05 py-01 bdr-03 whitespace-nowrap bg-pink text-white bold" style="display:${advCount > 0 ? '' : 'none'}"><span id="dbar-min-advisor">${advCount} advisor</span></span>`;
      if (m) {
        const leakColor = leak.level === 'bad' ? 'text-red' : (leak.level === 'warn' ? 'text-accent' : 'text-green');
        if (pos === 'bottom') h += `<div class="dbar-sep mx-025"></div>`;
        h += `<span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">page</span><span id="dbar-min-mem" class="text-purple">${Utils.fmtBytes(m.usedJSHeapSize)}</span></span>
          <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">leak</span><span id="dbar-min-leak" class="${leakColor}">${Utils.fmtBytes(leak.trend)}</span></span>
          <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">assets</span><span id="dbar-min-assets" class="text-pink">${Utils.fmtBytes(res)}</span></span>
          <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">cpu</span><span id="dbar-min-cpu" class="text-accent">0%</span></span>`;
      }
      if (pos === 'bottom') h += `<div class="dbar-sep mx-025"></div>`;
      const domCount = this.getDomCount(true);
      h += `<span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">dom</span><span id="dbar-min-dom" class="text-blue">${domCount}</span></span>
        <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">ls</span><span id="dbar-min-listeners" class="text-blue">${totalListeners}</span></span>
        ${pos === 'bottom' ? `<div class="dbar-sep mx-025"></div>` : ''}
        <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">ttfb</span><span id="dbar-min-ttfb" class="text-content">${Utils.fmt(n.ttfb)}</span></span>
        <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">fcp</span><span id="dbar-min-fcp" class="text-content">${Utils.fmt(n.fcp)}</span></span>
        <span class="flex-row g-025 fs-075 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">lcp</span><span id="dbar-min-lcp" class="text-content">${Utils.fmt(n.lcp)}</span></span>`;
      const errCount = this.errorCount();
      if (errCount > 0) {
        if (pos === 'bottom') h += `<div class="dbar-sep mx-025"></div>`;
        h += `<span id="dbar-min-errors" class="dbar-err-pill fs-075 flex-row align-center g-025" data-count="${errCount}"><span>errors</span><span class="dbar-err-pill-count">${errCount}</span></span>`;
      }
      h += `</div>
      <div class="md:flex-row flex-column align-center g-05 ml-auto border-left-s pl-1">
         <button class="pointer fs-08 px-05 py-01 bdr-03 border-0 bg-transparent tr-02 ${Inspector.active ? 'text-red bold' : 'text-content-d hover:text-accent'}" data-cmd="inspect" title="${Inspector.active ? 'cancel selection' : 'select element'}">
           ${Inspector.active ? 'cancel' : 'inspect'}
         </button>
         <button class="pointer fs-08 px-05 py-01 bdr-03 border-0 bg-transparent tr-02 text-content-d hover:text-accent" data-cmd="hide-debugbar" title="hide debug bar">hide</button>
      </div>`;
      return h;
    },
    render() {
      Store.internal = true;
      if (!this.bar) {
        this.bar = doc.createElement('div');
        this.bar.id = 'd-debugbar';
        this.bar.setAttribute('d-spa-keep', '');
        doc.body.appendChild(this.bar);
        this.bar.onmouseenter = () => {
          if (typeof Engine.recordActivity === 'function') {
            Engine.recordActivity();
          }
        };
        this.bar.onclick = (e) => handleBarClick(e);
        this.bar.onmouseover = (e) => {
          if (!Store.config.showOverlay) return;
          const scopeEl = e.target.closest('[data-scope-id]');
          if (scopeEl) {
            const sid = scopeEl.dataset.scopeId;
            const domId = scopeEl.dataset.domNode;
            const el = domId ? Inspector.getNode(domId) : null;
            if (el && Store.config.showOverlay) Inspector.drawOverlay(el);
            this.bar.querySelectorAll(`[data-scope-id="${sid}"]`).forEach(item => {
              item.classList.add('dbar-scope-active');
            });
          }
          const nodeSel = e.target.closest('.dbar-node-sel');
          if (nodeSel) {
            const el = Inspector.getNode(nodeSel.dataset.domNode);
            if (el) Inspector.drawOverlay(el);
          }
        };
        this.bar.onmouseout = (e) => {
          if (!Store.config.showOverlay) return;
          const scopeEl = e.target.closest('[data-scope-id]');
          if (scopeEl) {
            const sid = scopeEl.dataset.scopeId;
            this.bar.querySelectorAll(`[data-scope-id="${sid}"]`).forEach(item => {
              item.classList.remove('dbar-scope-active');
            });
            Inspector.drawOverlay(Store.config.activeTab === 'dom' ? Store.config.inspectedElement : null);
          }
          const nodeSel = e.target.closest('.dbar-node-sel');
          if (nodeSel) {
            Inspector.drawOverlay(Store.config.activeTab === 'dom' ? Store.config.inspectedElement : null);
          }
        };
        this.bar.addEventListener('input', (e) => {
          if (e.target.classList.contains('dbar-net-search-input')) {
            Store.config.netSearch = e.target.value;
            const clearBtn = this.bar.querySelector('[data-cmd="clear-net-search"]');
            if (clearBtn) clearBtn.style.display = Store.config.netSearch.trim() ? '' : 'none';
            const listPane = this.bar.querySelector('.dbar-net-list');
            if (listPane) {
              listPane.replaceChildren(Utils.createFragment(this.renderNetListItems()));
            }
          }
          if (e.target.classList.contains('dbar-style-editor')) {
            Store.internal = true;
            const el = Inspector.getNode(e.target.dataset.domNode);
            if (el) {
              el.style.cssText = e.target.value;
              if (Store.config.inspectedElement === el && Store.config.showOverlay) {
                Inspector.drawOverlay(el);
              }
            }
            Store.internal = false;
          }
          if (e.target.classList.contains('dbar-class-editor')) {
            Store.internal = true;
            const el = Inspector.getNode(e.target.dataset.domNode);
            if (el) {
              const newClasses = e.target.value.trim().split(/\s+/).filter(c => c);
              el.className = newClasses.join(' ');
              if (Store.config.inspectedElement === el && Store.config.showOverlay) {
                Inspector.drawOverlay(el);
              }
            }
            Store.internal = false;
          }
        });
      }

      if (Store.config.hidden) {
        this.bar.style.display = 'none';
        doc.body.style.paddingLeft = '0';
        doc.body.style.paddingRight = '0';
        doc.body.style.paddingBottom = '0';
        Inspector.drawOverlay(null);
        this.syncRestore();
        Store.internal = false;
        return;
      }
      this.bar.style.display = '';
      this.syncRestore();

      let panelScroll = 0, panelBottom = true;
      const p = this.bar.querySelector('.dbar-panel');
      if (p) {
        panelScroll = p.scrollTop;
        panelBottom = p.scrollHeight - p.scrollTop <= p.clientHeight + 10;
      }

      const isExp = Store.config.expanded;
      const pos = isExp ? Store.config.position : 'bottom';

      if (pos === 'bottom') {
        this.bar.className = 'fixed bottom-0 left-0 right-0 events-auto border-top-s bg-container-d text-content flex-column';
        this.bar.style.width = '';
      } else if (pos === 'left') {
        this.bar.className = 'fixed top-0 bottom-0 left-0 events-auto border-right-s bg-container-d text-content flex-column';
        this.bar.style.width = Store.config.width + 'px';
      } else {
        this.bar.className = 'fixed top-0 bottom-0 right-0 events-auto border-left-s bg-container-d text-content flex-column';
        this.bar.style.width = Store.config.width + 'px';
      }

      if (isExp) {
        if (pos === 'left') { doc.body.style.paddingLeft = Store.config.width + 'px'; doc.body.style.paddingRight = '0'; doc.body.style.paddingBottom = '0'; }
        else if (pos === 'right') { doc.body.style.paddingRight = Store.config.width + 'px'; doc.body.style.paddingLeft = '0'; doc.body.style.paddingBottom = '0'; }
        else { doc.body.style.paddingBottom = '0'; doc.body.style.paddingLeft = '0'; doc.body.style.paddingRight = '0'; }
      } else {
        doc.body.style.paddingLeft = '0'; doc.body.style.paddingRight = '0'; doc.body.style.paddingBottom = '0';
      }

      let html = `<div class="dbar-min flex-row align-center py-025 px-1 tr-02 pointer select-none hover:bg-container ${pos !== 'bottom' ? 'flex-wrap justify-center g-1' : ''}">
          ${this.renderMin(pos)}
        </div>`;
      if (Store.config.expanded) {
        const expStyle = Store.config.position === 'bottom' ? `height: ${Store.config.height}px` : 'flex: 1; min-height: 0;';
        html += `<div class="dbar-expanded bg-container-l flex-column select-text relative border-top-s" style="${expStyle}">
          <div class="dbar-resizer dbar-resizer-${Store.config.position}"></div>
          <div class="dbar-tabs flex-row g-15 px-2 align-center bg-container overflow-x-auto flex-nowrap border-bottom-s">
            ${this.tab('scope', 'scope', this.getScopeCount())}
            ${this.tab('dom', 'dom')}
            ${this.tab('viewData', 'view data')}
            ${this.tab('components', 'components', win.dComponent?.instances?.size || 0)}
            ${this.tab('server', 'server logs', Store.server.logs.length + (Store.socket?.logs.length || 0))}
            ${this.tab('queries', 'queries', Store.server.queries.length + (Store.socket?.queries.length || 0), Store.server.queries.some(q => q.nPlusOne))}
            ${this.tab('console', 'console logs', Store.console.length, Store.console.some(c => c.level === 'error'))}
            ${this.tab('network', 'network', Store.network.length, Store.network.some(n => n.status === 'error' || (typeof n.status === 'number' && n.status >= 400)))}
            ${this.tab('socket', 'socket', Store.socketEvents.length, Store.socketEvents.some(s => s.type === 'DOWN' || s.type === 'ERROR'))}
            <div class="flex-1 min-w-1"></div>
            <div class="flex-row g-075 align-center text-content-d fs-075 uppercase shrink-0 whitespace-nowrap">
              <span class="opacity-05 mr-025 lowercase">dock:</span>
              <span class="pointer tr-02 ${Store.config.position === 'left' ? 'text-accent bold' : 'hover:text-content-l'}" data-cmd="pos-left">left</span>
              <span class="pointer tr-02 ${Store.config.position === 'bottom' ? 'text-accent bold' : 'hover:text-content-l'}" data-cmd="pos-bottom">bottom</span>
              <span class="pointer tr-02 ${Store.config.position === 'right' ? 'text-accent bold' : 'hover:text-content-l'}" data-cmd="pos-right">right</span>
            </div>
          </div>
          <div class="dbar-panel bg-container-l flex-1 overflow-y-auto py-05">${this.panel()}</div>
        </div>`;
      }
      this.bar.replaceChildren(Utils.createFragment(html));
      minRendered = true;

      const newP = this.bar.querySelector('.dbar-panel');
      if (newP && Store.config.expanded) {
        if (panelBottom) newP.scrollTop = newP.scrollHeight;
        else newP.scrollTop = panelScroll;
      }
      Store.internal = false;
      if (Store.config.expanded && Store.config.activeTab === 'dom' && Store.config.inspectedElement) {
        requestAnimationFrame(() => {
          Inspector.drawOverlay(Store.config.inspectedElement);
        });
      }
    },
    controls(hasCollapse, hasClear = true) {
      return `<div class="flex-row justify-end g-1 px-1 py-05 border-bottom-s sticky top-0 bg-container z-10">
          ${hasCollapse ? `<div class="flex-row g-025 align-center pointer text-content-d fs-08 tr-02 hover:text-content-l" data-cmd="collapse"><i class="dstrn-up-line"></i> collapse all</div>` : ''}
          ${hasClear ? `<div class="flex-row g-025 align-center pointer text-content-d fs-08 tr-02 hover:text-red" data-cmd="clear"><i class="dstrn-delete-2-line"></i> clear</div>` : ''}
      </div>`;
    },
    tab(id, label, count, hasError = false) {
      const active = Store.config.activeTab === id ? 'active bold' : 'text-content-d';
      const showCount = count !== undefined && count !== null;
      const countHtml = showCount
        ? ` <span class="dbar-tab-count fs-08 opacity-07" style="display:${count ? '' : 'none'}">(${count})</span>`
        : '';
      const dotHtml = `<span class="dbar-tab-dot absolute bdr-circle bg-red" style="top:4px; right:-2px; width:6px; height:6px; display:${hasError ? '' : 'none'}"></span>`;
      return `<div class="dbar-tab relative ${active}" data-debugbartab="${id}">${label}${countHtml}${dotHtml}</div>`;
    },
    panel() {
      const t = Store.config.activeTab;
      if (t === 'scope') return this.scope();
      if (t === 'dom') return this.dom();
      if (t === 'viewData') return this.viewData();
      if (t === 'components') return this.components();
      if (t === 'server') return this.logs();
      if (t === 'queries') return this.queries();
      if (t === 'console') return this.console();
      if (t === 'network') return this.network();
      if (t === 'socket') return this.socket();
      return '';
    },
    scope() {
      const scopes = this.getActiveScopes();
      if (!scopes.length) {
        return `<div class="text-center fs-09 text-content-d italic p-1">no active scopes detected</div>`;
      }

      let totalTimers = 0;
      let totalRafs = 0;
      let totalSockets = 0;

      scopes.forEach(s => {
        totalTimers += s.timeouts + s.intervals;
        totalRafs += s.rafs;
        totalSockets += s.socketEvents.length;
      });

      const isSide = Store.config.position === 'left' || Store.config.position === 'right';
      let listHtml = '';
      let layersHtml = '';

      scopes.forEach((s, idx) => {
        const domId = s.node ? Inspector.getId(s.node) : '';
        const tag = s.node?.tagName ? s.node.tagName.toLowerCase() : (s.isInitial ? 'body' : 'detached');
        const idAttr = s.node?.id ? `#${s.node.id}` : '';
        const classAttr = s.node?.className && typeof s.node.className === 'string'
          ? `.${s.node.className.trim().split(/\s+/).slice(0, 2).join('.')}`
          : '';
        const nodeLabel = s.node
          ? `&lt;<span class="text-accent bold">${tag}</span>${idAttr ? `<span class="text-blue">${Utils.esc(idAttr)}</span>` : ''}${classAttr ? `<span class="text-content-d">${Utils.esc(classAttr)}</span>` : ''}&gt;`
          : '<span class="text-content-d italic">no dom container</span>';

        let leftPct = 0, topPct = 0, widthPct = 100, heightPct = 100;
        const elevationZ = idx * 36;

        if (s.node && typeof s.node.getBoundingClientRect === 'function' && s.node !== doc.body && s.node !== doc.documentElement) {
          try {
            const rect = s.node.getBoundingClientRect();
            const vw = Math.max(win.innerWidth || 1, doc.documentElement?.clientWidth || 1, 1024);
            const vh = Math.max(win.innerHeight || 1, doc.documentElement?.clientHeight || 1, 768);
            if (rect.width > 0 && rect.height > 0) {
              const rawLeft = (rect.left / vw) * 100;
              const rawTop = (rect.top / vh) * 100;
              const rawWidth = (rect.width / vw) * 100;
              const rawHeight = (rect.height / vh) * 100;
              leftPct = Math.max(0, Math.min(80, Math.round(rawLeft)));
              topPct = Math.max(0, Math.min(80, Math.round(rawTop)));
              widthPct = Math.max(20, Math.min(100 - leftPct, Math.round(rawWidth)));
              heightPct = Math.max(18, Math.min(100 - topPct, Math.round(rawHeight)));
            } else {
              leftPct = Math.min(65, 8 + (idx * 14));
              topPct = Math.min(65, 8 + (idx * 12));
              widthPct = 48;
              heightPct = 36;
            }
          } catch {
            leftPct = Math.min(65, 8 + (idx * 14));
            topPct = Math.min(65, 8 + (idx * 12));
            widthPct = 48;
            heightPct = 36;
          }
        } else if (!s.isInitial) {
          leftPct = Math.min(65, 8 + (idx * 14));
          topPct = Math.min(65, 8 + (idx * 12));
          widthPct = 48;
          heightPct = 36;
        }

        listHtml += `
          <div class="dbar-scope-card bdr-08 border-s bg-container flex-column g-05 p-075 tr-02 relative overflow-hidden" data-scope-id="${s.id}" data-dom-node="${domId}">
            <div class="flex-row justify-between align-center">
              <div class="flex-row align-center g-05">
                <span class="fs-075 px-05 py-01 bdr-03 bg-container-d ${s.isInitial ? 'text-purple' : 'text-accent'} bold border-s">#${s.id}</span>
                <span class="fs-085 bold text-content-l truncate" style="max-width: 200px;">${Utils.esc(s.name)}</span>
              </div>
              <div class="flex-row align-center g-05 fs-075">
                <span class="text-content-d">age ${s.age}</span>
              </div>
            </div>

            <div class="flex-row align-center justify-between fs-08 bg-container-d p-05 bdr-05 border-s">
              <div class="flex-row align-center g-025 truncate">
                <span class="text-content-d lowercase">target:</span>
                <span class="truncate">${nodeLabel}</span>
              </div>
              ${s.node ? `<span class="pointer text-accent hover:text-accent-l fs-075 flex-row g-025 align-center shrink-0 ml-05" data-cmd="inspect-scope-node" data-dom-node="${domId}"><i class="dstrn-search-line"></i> inspect</span>` : ''}
            </div>

            <div class="flex-row g-025 flex-wrap fs-075 text-content-d align-center">
              <span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-content-d lowercase fw-500">timeouts</span><span class="${s.timeouts ? 'text-blue bold' : 'text-content-d'}">${s.timeouts}</span></span>
              <span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-content-d lowercase fw-500">intervals</span><span class="${s.intervals ? 'text-blue bold' : 'text-content-d'}">${s.intervals}</span></span>
              <span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-content-d lowercase fw-500">raf</span><span class="${s.rafs ? 'text-purple bold' : 'text-content-d'}">${s.rafs}</span></span>
              <span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-content-d lowercase fw-500">socket</span><span class="${s.socketEvents.length ? 'text-green bold' : 'text-content-d'}">${s.socketEvents.length}</span></span>
              <span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-content-d lowercase fw-500">ls</span><span class="${s.domListeners.length ? 'text-yellow bold' : 'text-content-d'}">${s.domListeners.length}</span></span>
            </div>

            ${s.socketEvents.length ? `
              <div class="flex-column g-025 mt-025">
                <span class="fs-07 text-content-d lowercase fw-500">socket channels</span>
                <div class="flex-row g-025 flex-wrap">
                  ${s.socketEvents.map(ev => `<span class="px-05 py-01 fs-07 bdr-03 bg-container-d text-green border-s">${Utils.esc(ev)}</span>`).join('')}
                </div>
              </div>
            ` : ''}

            ${s.domListeners.length ? `
              <div class="flex-column g-025 mt-025">
                <span class="fs-07 text-content-d lowercase fw-500">dom listeners</span>
                <div class="flex-row g-025 flex-wrap">
                  ${s.domListeners.map(l => {
          const tName = l.target === win ? 'win' : (l.target === doc ? 'doc' : (l.target.tagName ? l.target.tagName.toLowerCase() : 'el'));
          return `<span class="px-05 py-01 fs-07 bdr-03 bg-container-d text-yellow border-s">${Utils.esc(tName)}:${Utils.esc(l.type)}</span>`;
        }).join('')}
                </div>
              </div>
            ` : ''}

            ${s.isInitial ? '' : `
              <div class="flex-row justify-end align-center pt-025 mt-025">
                <button class="pointer text-red hover:text-red bg-transparent border-0 fs-075 flex-row g-025 align-center p-0" data-cmd="terminate-scope" data-scope-id="${s.id}"><i class="dstrn-delete-2-line"></i> terminate scope</button>
              </div>
            `}
          </div>
        `;

        const layerTitle = Utils.esc(s.name);
        const layerSub = s.isInitial ? Utils.esc(win.location?.pathname || '/') : (s.node ? `&lt;<span class="text-accent bold">${tag}</span>${idAttr}&gt;` : 'detached');

        layersHtml += `
          <div class="dbar-iso-layer-hit absolute" data-scope-id="${s.id}" data-dom-node="${domId}" style="transform: translateZ(${elevationZ}px); left: ${leftPct}%; top: ${topPct}%; width: ${widthPct}%; height: ${heightPct}%; z-index: ${20 + idx};">
            <div class="dbar-iso-layer-plate absolute inset-0 bdr-08 border-s bg-container flex-column justify-between shadow-m p-05 pointer select-none overflow-hidden">
              <div class="flex-row justify-between align-center">
                <div class="flex-row align-center g-05 truncate">
                  <span class="fs-07 px-025 py-01 bdr-03 bg-container-d ${s.isInitial ? 'text-purple' : 'text-accent'} bold border-s">#${s.id}</span>
                  <span class="fs-075 bold text-content-l truncate">${layerTitle}</span>
                </div>
              </div>
              <div class="fs-07 text-content-d truncate my-025">${layerSub}</div>
              <div class="flex-row g-025 fs-07 text-content-d align-center g-05 border-top-s pt-025">
                <span class="text-blue">t:${s.timeouts + s.intervals}</span>
                <span class="text-purple">raf:${s.rafs}</span>
                <span class="text-green">ws:${s.socketEvents.length}</span>
                <span class="text-yellow">ls:${s.domListeners.length}</span>
              </div>
            </div>
          </div>
        `;
      });

      return `
        <div class="flex-column h-100 overflow-hidden">
          <div class="flex-row justify-between align-center px-1 py-05 bg-container border-bottom-s sticky top-0 z-10 shrink-0">
            <div class="flex-row g-1 align-center flex-wrap">
              <span class="fs-08 text-content-d lowercase">active scopes: <span class="text-accent bold">${scopes.length}</span></span>
              <div class="dbar-sep"></div>
              <span class="fs-08 text-content-d lowercase">timers: <span class="text-blue bold">${totalTimers}</span></span>
              <div class="dbar-sep"></div>
              <span class="fs-08 text-content-d lowercase">rafs: <span class="text-purple bold">${totalRafs}</span></span>
              <div class="dbar-sep"></div>
              <span class="fs-08 text-content-d lowercase">socket channels: <span class="text-green bold">${totalSockets}</span></span>
            </div>
          </div>

          <div class="dbar-scope-layout ${isSide ? 'flex-column' : 'flex-row'} flex-1 min-h-0 overflow-hidden">
            <div class="dbar-scope-list flex-1 overflow-y-auto p-1 flex-column g-075 ${isSide ? 'border-bottom-s' : 'border-right-s'}">
              ${listHtml}
            </div>

            <div class="dbar-scope-visual flex-1 overflow-hidden relative flex-column flex-center p-1 bg-container-d select-none" style="min-width: 300px;">
              <div class="w-100 h-100 flex-center relative overflow-hidden" style="perspective: 1200px; min-height: 260px;">
                <div class="dbar-iso-stage relative" style="width: 280px; height: 175px; transform-style: preserve-3d; transform: rotateX(56deg) rotateZ(-34deg) translateZ(0);">
                  <div class="absolute inset-0 bdr-08 no-events" style="border: 1px dashed color-mix(in srgb, var(--accent) 28%, transparent); transform: translateZ(0);"></div>
                  ${layersHtml}
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
    },
    inspectComponent(comp) {
      const detail = { comp, meta: null };
      if (typeof win.dispatchEvent === 'function') {
        win.dispatchEvent(new CustomEvent('d-component:inspect', { detail }));
      }
      return detail.meta;
    },
    getComponentMeta(comp) {
      const info = this.inspectComponent(comp);
      const uid = String(info?.uid || '');
      const isExp = Store.config.expandedCompUids.has(uid);
      const stateStr = comp.state ? Utils.safeJson(comp.state) : '{}';
      const mem = stateStr.length + (comp.innerHTML ? comp.innerHTML.length : 0);
      return {
        uid,
        isExp,
        memText: Utils.fmtBytes(mem),
        fxCount: String(info?.fxCount || 0),
        lsCount: String(info?.lsCount || 0),
        tag: comp.tagName.toLowerCase(),
        idStr: comp.id ? `<span class="text-content-d fs-08 ml-025">#${Utils.esc(comp.id)}</span>` : '',
        stateSig: isExp ? Utils.hashStr(stateStr) : ''
      };
    },
    componentBodyHtml(comp, uid, stateSig, propsObj, propsSig) {
      return `
        <div class="p-1 border-top-s fade-in bg-container-l fs-085 flex-column g-1" data-comp-body="${uid}">
          <div>
            <span class="text-content-d lowercase fw-500 mb-025 block bold">native state (reactive)</span>
            <div class="bg-container p-05 bdr-05 border-s" data-comp-state="${uid}" data-state-sig="${stateSig}">${this.val(comp.state)}</div>
          </div>
          <div>
            <span class="text-content-d lowercase fw-500 mb-025 block bold">props (observed)</span>
            <div class="bg-container p-05 bdr-05 border-s" data-comp-props="${uid}" data-props-sig="${propsSig}">${this.val(propsObj)}</div>
          </div>
        </div>
      `;
    },
    componentCardHtml(comp) {
      const m = this.getComponentMeta(comp);
      let bodyHtml = '';
      if (m.isExp) {
        const propsObj = this.getCompProps(comp);
        const propsSig = Utils.hashStr(Utils.safeJson(propsObj));
        bodyHtml = this.componentBodyHtml(comp, m.uid, m.stateSig, propsObj, propsSig);
      }
      return `
        <div class="border-s bdr-08 bg-container flex-column overflow-hidden" data-comp-card="${m.uid}">
          <div class="flex-row justify-between align-center p-075 pointer tr-02 hover:bg-container-l" data-comp-uid="${m.uid}">
            <div class="flex-row align-center g-05">
              <i class="dstrn-${m.isExp ? 'down' : 'right'}-line text-content-d" data-comp-chevron="${m.uid}"></i>
              <span class="bold text-accent">${m.tag}${m.idStr}</span>
            </div>
            <div class="flex-row g-025 fs-075 text-content-d align-center">
              <span class="flex-row g-025 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">mem</span><span class="text-purple" data-comp-mem="${m.uid}">${m.memText}</span></span>
              <div class="dbar-sep mx-025"></div>
              <span class="flex-row g-025 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">fx</span><span class="text-blue" data-comp-fx="${m.uid}">${m.fxCount}</span></span>
              <div class="dbar-sep mx-025"></div>
              <span class="flex-row g-025 px-025 py-01 bdr-03 whitespace-nowrap"><span class="text-content-d lowercase fw-500">ls</span><span class="text-blue" data-comp-ls="${m.uid}">${m.lsCount}</span></span>
            </div>
          </div>
          ${bodyHtml}
        </div>
      `;
    },
    patchComponentCard(card, comp) {
      const m = this.getComponentMeta(comp);
      const setNodeText = (sel, next) => {
        const el = card.querySelector(sel);
        if (el && el.textContent !== next) el.textContent = next;
      };
      setNodeText(`[data-comp-mem="${m.uid}"]`, m.memText);
      setNodeText(`[data-comp-fx="${m.uid}"]`, m.fxCount);
      setNodeText(`[data-comp-ls="${m.uid}"]`, m.lsCount);

      const chev = card.querySelector(`[data-comp-chevron="${m.uid}"]`);
      const nextChevCls = `dstrn-${m.isExp ? 'down' : 'right'}-line text-content-d`;
      if (chev && chev.className !== nextChevCls) chev.className = nextChevCls;

      const body = card.querySelector(`[data-comp-body="${m.uid}"]`);
      if (!m.isExp) {
        if (body) body.remove();
        return;
      }

      const propsObj = this.getCompProps(comp);
      const propsSig = Utils.hashStr(Utils.safeJson(propsObj));
      if (!body) {
        card.appendChild(Utils.createFragment(this.componentBodyHtml(comp, m.uid, m.stateSig, propsObj, propsSig)));
        return;
      }

      const stateEl = body.querySelector(`[data-comp-state="${m.uid}"]`);
      if (stateEl && stateEl.dataset.stateSig !== m.stateSig) {
        stateEl.dataset.stateSig = m.stateSig;
        stateEl.replaceChildren(Utils.createFragment(this.val(comp.state)));
      }

      const propsEl = body.querySelector(`[data-comp-props="${m.uid}"]`);
      if (propsEl && propsEl.dataset.propsSig !== propsSig) {
        propsEl.dataset.propsSig = propsSig;
        propsEl.replaceChildren(Utils.createFragment(this.val(propsObj)));
      }
    },
    toggleComponentCard(uid) {
      this.withInternal(() => {
        const card = this.bar?.querySelector(`[data-comp-card="${uid}"]`);
        const instances = win.dComponent?.instances;
        if (!card || !instances) return;
        for (const comp of instances) {
          if (String(this.inspectComponent(comp)?.uid || '') === String(uid)) {
            this.patchComponentCard(card, comp);
            return;
          }
        }
      });
    },
    collapseComponents() {
      Store.config.expandedCompUids.clear();
      this.withInternal(() => {
        this.bar?.querySelectorAll('.dbar-panel [data-comp-body]').forEach(el => el.remove());
        this.bar?.querySelectorAll('.dbar-panel [data-comp-chevron]').forEach(el => {
          el.className = 'dstrn-right-line text-content-d';
        });
      });
    },
    syncComponents() {
      const panel = this.bar?.querySelector('.dbar-panel');
      if (!panel) return;
      const instances = win.dComponent?.instances;
      if (!instances || instances.size === 0) {
        if (!panel.querySelector('.dbar-comp-empty')) panel.replaceChildren(Utils.createFragment(this.components()));
        return;
      }
      const list = panel.querySelector('.dbar-comp-list');
      if (!list) {
        panel.replaceChildren(Utils.createFragment(this.components()));
        return;
      }

      const activeUids = new Set();
      instances.forEach(comp => {
        const uid = this.inspectComponent(comp)?.uid;
        if (uid) activeUids.add(String(uid));
      });

      list.querySelectorAll('[data-comp-card]').forEach(card => {
        if (!activeUids.has(card.dataset.compCard)) card.remove();
      });

      let idx = 0;
      instances.forEach(comp => {
        const uid = String(this.inspectComponent(comp)?.uid || '');
        const existing = list.querySelector(`[data-comp-card="${uid}"]`);
        if (existing) {
          this.patchComponentCard(existing, comp);
          idx++;
          return;
        }
        const frag = Utils.createFragment(this.componentCardHtml(comp));
        const refNode = list.children[idx] || null;
        if (refNode) list.insertBefore(frag, refNode);
        else list.appendChild(frag);
        idx++;
      });
    },
    components() {
      const instances = win.dComponent?.instances;
      if (!instances || instances.size === 0) return `<div class="dbar-comp-empty text-center fs-09 text-content-d italic p-1">no custom components mounted</div>`;

      let html = this.controls(true, false) + '<div class="dbar-comp-list flex-column g-075 p-1">';
      instances.forEach(comp => {
        html += this.componentCardHtml(comp);
      });
      html += '</div>';
      return html;
    },
    getCompProps(comp) {
      const res = {};
      const props = comp.constructor.props || {};
      for (const name in props) {
        res[name] = comp[name];
      }
      return res;
    },
    viewData() {
      const d = Store.server.viewData;
      if (!d || Object.keys(d).length === 0) return `<div class="text-center fs-09 text-content-d italic p-1">no view data shared for this request</div>`;
      return `<div class="fs-09 text-content p-1">${this.val(d)}</div>`;
    },
    val(v, d = 0, seen = new WeakSet()) {
      if (v === null || v === undefined) return `<span class="text-content-d">null</span>`;
      if (typeof v === 'string') return `<span class="text-green break-all">"${Utils.esc(v)}"</span>`;
      if (typeof v === 'number') return `<span class="text-accent">${v}</span>`;
      if (typeof v === 'boolean') return `<span class="text-purple">${v}</span>`;
      if (typeof v === 'bigint') return `<span class="text-accent">${v}n</span>`;
      if (d >= 20) return `<span class="text-content-d">[max depth]</span>`;
      if (typeof v === 'object') {
        if (seen.has(v)) return `<span class="text-content-d">[circular]</span>`;
        seen.add(v);
        try {
          if (Array.isArray(v)) return v.length ? `[<div class="ml-15 border-left-s pl-1 mt-025 break-all max-w-100">${v.map(i => this.val(i, d + 1, seen)).join(',<br>')}</div>]` : '[]';
          const k = Object.keys(v);
          return k.length ? `{<div class="ml-15 border-left-s pl-1 mt-025 break-all max-w-100">${k.map(i => `<span class="text-blue">"${Utils.esc(i)}"</span>: ${this.val(v[i], d + 1, seen)}`).join(',<br>')}</div>}` : '{}';
        } finally {
          seen.delete(v);
        }
      }
      return `<span class="break-all">${Utils.esc(v)}</span>`;
    },
    dom() {
      const el = Store.config.inspectedElement;

      let html = `<div class="flex-row border-bottom-s bg-container px-1 py-05 align-center justify-between sticky top-0 z-10">
          <div class="flex-row g-05 align-center">
            <button class="bdr-06 px-1 py-025 pointer text-white border-0 fs-08 ${Inspector.active ? 'bg-red' : 'bg-accent'}" data-cmd="inspect">${Inspector.active ? 'cancel' : 'inspect'}</button>
            <i class="dstrn-eye-${Store.config.showOverlay ? 'line' : 'close-line'} pointer fs-11 hover:text-accent ${Store.config.showOverlay ? 'text-accent' : 'text-content-d'}" data-cmd="toggle-overlay" title="toggle overlay"></i>
            ${el ? `<i class="dstrn-close-line pointer fs-1 hover:text-red text-content-d ml-05" data-cmd="clear-inspection" title="clear selection"></i>` : ''}
             <span class="text-content-d fs-08 ml-05">select an element on the page to view details</span>
          </div>
        </div>`;

      if (!el || !el.tagName) return html + `<div class="p-1 text-center fs-09 text-content-d italic">no element selected.</div>`;

      const path = [];
      let curr = el;
      while (curr && curr.tagName) {
        path.push(curr);
        curr = curr.parentNode;
      }
      path.reverse();

      const pathHtml = `<div class="px-1 py-05 bg-container-l border-bottom-s flex-row flex-wrap g-025 fs-08">` +
        path.map((node, i) => `
            <span class="pointer hover:text-accent dbar-node-sel ${node === el ? 'bold text-accent' : 'text-content-l'}" data-dom-node="${Inspector.getId(node)}">
              ${node.tagName.toLowerCase()}${node.id ? `<span class="text-blue">#${node.id}</span>` : ''}${node.className ? `<span class="text-pink">.${Array.from(node.classList).join('.')}</span>` : ''}
            </span>
            ${i < path.length - 1 ? '<i class="dstrn-right-line text-content-d"></i>' : ''}
         `).join('') + `</div>`;

      html += pathHtml;

      const htmlPreview = Utils.serializeSnippet(el, 2);
      const fz = parseFloat(win.getComputedStyle(el).fontSize) || 16;
      const fmtEm = (px) => (px / fz).toFixed(2) + 'em';

      const isBottom = Store.config.position === 'bottom';
      html += `<div class="${isBottom ? 'flex-row' : 'flex-column'} flex-1" style="${isBottom ? 'min-height: 350px;' : ''}">
        <div class="flex-1 ${isBottom ? 'border-right-s' : 'border-bottom-s'} p-1 flex-column g-1">
           <div>
              <b class="fs-08 uppercase text-blue">element html</b>
              <div class="mt-025 bdr-05 bg-container border-s p-05 text-content lh-115 fs-08 whitespace-pre-wrap break-all">${htmlPreview}</div>
           </div>
           <div>
              <b class="fs-08 uppercase text-green">layout / box model</b>
              <div class="mt-025 flex-row g-1 bdr-05 bg-container border-s p-05 fs-08">
                 <div><span class="text-content-d">width:</span> ${el.offsetWidth}px <span class="opacity-05">(${fmtEm(el.offsetWidth)})</span></div>
                 <div><span class="text-content-d">height:</span> ${el.offsetHeight}px <span class="opacity-05">(${fmtEm(el.offsetHeight)})</span></div>
                 <div><span class="text-content-d">x:</span> ${el.offsetLeft}px <span class="opacity-05">(${fmtEm(el.offsetLeft)})</span></div>
                 <div><span class="text-content-d">y:</span> ${el.offsetTop}px <span class="opacity-05">(${fmtEm(el.offsetTop)})</span></div>
              </div>
           </div>
           <div>
             <b class="fs-08 uppercase text-purple">children</b>
             <div class="flex-column g-025 fs-085 mt-025 bdr-05 border-s bg-container p-05">
             ${Array.from(el.children).length ? Array.from(el.children).map(c => `
               <div class="pointer hover:bg-container-l p-025 dbar-node-sel" data-dom-node="${Inspector.getId(c)}">
                 <span class="text-accent">${c.tagName.toLowerCase()}</span>
                 ${c.id ? `<span class="text-blue">#${c.id}</span>` : ''}
                 ${c.className ? `<span class="text-pink">.${Array.from(c.classList).join('.')}</span>` : ''}
               </div>
             `).join('') : '<span class="text-content-d italic">no children</span>'}
             </div>
           </div>
        </div>
        <div class="flex-1 p-1 flex-column g-1">
           <div>
              <b class="fs-08 uppercase text-accent mb-025 block">computed styles</b>
              ${this.renderStyles(el)}
           </div>
        </div>
      </div>`;

      return `<div class="flex-column">${html}</div>`;
    },
    renderStyles(el) {
      const comp = win.getComputedStyle(el);
      const styles = ['display', 'position', 'flex-direction', 'align-items', 'justify-content', 'width', 'height', 'margin', 'padding', 'color', 'background-color', 'font-size', 'font-weight', 'border', 'border-radius', 'opacity', 'z-index'];
      let h = `<div class="bdr-05 border-s bg-container flex-column mb-1">`;
      styles.forEach(s => {
        const val = comp.getPropertyValue(s);
        if (val && val !== 'none' && val !== '0px' && val !== 'rgba(0, 0, 0, 0)' && val !== 'auto' && val !== 'normal' && val !== 'block' && val !== 'static') {
          h += `<div class="flex-row fs-08 border-bottom-s p-05 align-center"><span class="text-purple" style="min-width:120px;">${s}</span><span class="text-content bold flex-1 break-all">${val}</span></div>`;
        }
      });
      h += `</div>`;

      if (typeof el.style === 'object') {
        h += `<b class="fs-08 uppercase text-pink block mb-05">inline styles</b>`;
        h += `<div class="bdr-05 border-s bg-container mb-05 fs-08 flex-column">`;
        h += `<textarea class="w-100 p-05 fs-08 bg-container-d border-0 bdr-08 text-content resize-y outline-none whitespace-pre-wrap dbar-style-editor" placeholder="color: red; margin-top: 10px;" style="min-height:60px;" data-dom-node="${Inspector.getId(el)}" spellcheck="false">${el.style.cssText || ''}</textarea>`;
        h += `</div>`;
      }

      h += `<b class="fs-08 uppercase text-orange block mb-05">class list</b>`;
      h += `<div class="bdr-05 border-s bg-container mb-05 fs-08 flex-column">`;
      h += `<textarea class="w-100 p-05 fs-08 bg-container-d border-0 bdr-08 text-content resize-y outline-none whitespace-pre-wrap dbar-class-editor" placeholder="class1 class2 class3" style="min-height:60px;" data-dom-node="${Inspector.getId(el)}" spellcheck="false">${Array.from(el.classList).join(' ')}</textarea>`;
      h += `</div>`;

      const matched = Inspector.getMatchedCSSRules(el);
      if (matched.length) {
        h += `<b class="fs-08 uppercase text-blue block mt-1 mb-05">matched rules</b>`;
        matched.reverse().forEach(r => {
          h += `<div class="bdr-05 border-s bg-container mb-05 fs-08 p-05">
              <div class="flex-row justify-between align-center mb-025">
                 <span class="text-accent bold">${r.selector}</span>
                 <span class="text-content-d fs-075">${r.href}</span>
              </div>
              <div class="text-content-d pl-05 border-left-s ml-025">${r.cssText}</div>
           </div>`;
        });
      }
      return h;
    },
    logs() {
      if (!Store.server.logs.length && (!Store.socket || !Store.socket.logs.length)) return `<div class="text-center fs-09 text-content-d italic p-1">no server logs recorded</div>`;
      const levelColor = (lvl) => lvl === 'error' ? 'text-red' : (lvl === 'warn' ? 'text-accent' : (lvl === 'route' ? 'text-purple' : (lvl === 'debug' ? 'text-content-d' : 'text-blue')));
      const stripPrefix = (msg) => typeof msg === 'string' ? msg.replace(/^\[[A-Z]+\]\s*/, '') : msg;
      const renderDiag = (items) => {
        if (!Array.isArray(items) || !items.length) return '';
        return items.map(d => {
          const valClass = d.label === 'tip' ? 'text-content-d' : 'text-content';
          return `<div class="flex-row g-1 fs-08 py-025"><span class="text-content-d bold" style="min-width:7em">${Utils.esc(d.label)}</span><span class="${valClass} flex-1 break-all">${Utils.esc(d.value)}</span></div>`;
        }).join('');
      };
      const l = [...(Store.socket?.logs || []), ...Store.server.logs];
      return this.controls(false) + `<div class="flex-column">` + l.map(i => {
        const isErr = i.level === 'error';
        const diagHtml = isErr ? renderDiag(i.diagnostics) : '';
        const stackInput = i.frames?.length ? i.frames : i.stack;
        const stackHtml = (isErr && stackInput) ? Utils.stack(stackInput).html : '';
        const detailHtml = diagHtml && stackHtml ? `${diagHtml}<div class="mt-025">${stackHtml}</div>` : (diagHtml || stackHtml);
        return `
        <div class="flex-row g-1 py-025 px-1 fs-09 text-content border-bottom-s align-center">
          <span class="bold text-center ${levelColor(i.level)}" style="min-width:4.5em">${Utils.esc((i.level || 'log').toUpperCase())}</span>
          <span class="flex-1 lh-14">${Utils.esc(stripPrefix(i.msg))}</span>
          <span class="text-content-d fs-08">${i.ts || ''}</span>
        </div>${detailHtml ? `<div class="px-1 pb-05 border-bottom-s"><div class="ml-15 border-left-s pl-1 mt-025 fs-08">${detailHtml}</div></div>` : ''}`;
      }).join('') + `</div>`;
    },
    queries() {
      const s = Store.socket, q = Store.server.queries, adv = Store.server.advisor;
      let h = '';
      if (s?.queries.length) {
        h += `<div class="flex-row align-center g-05 mb-075 px-1 bold text-purple fs-08"><span class="px-05 py-01 bdr-03 uppercase fs-075 fw-700" style="border: 1px solid var(--purple); color: var(--purple-active);">SOCKET</span> recent event queries <span class="text-content-d fw-400 ml-05">(${Utils.fmt(s.time)})</span></div>`;
        h += s.queries.map((x, i) => this.qRow(x, i)).join('');
        h += `<div class="my-1 border-bottom-s opacity-02"></div>`;
      }
      const n1Queries = q.filter(x => x.nPlusOne);
      if (n1Queries.length > 0) {
        h += `<div class="flex-row align-center justify-between mx-1 mb-05 p-05 bdr bg-container border-s" style="border-left: 3px solid var(--red);">
          <div class="flex-row align-center g-05">
            <div class="fs-075 bold text-white px-1 py-025 bdr bg-red"><i class="dstrn-warning"></i></div>
            <span class="fs-08 text-content">${n1Queries.length} repeated query executions detected (consider eager loading relationships with model.with())</span>
          </div>
        </div>`;
      }
      if (adv && adv.length > 0) {
        h += `<div class="flex-row align-center justify-between mx-1 mb-05 p-05 bdr bg-container border-s" style="border-left: 3px solid var(--pink);">
          <div class="flex-row align-center g-05">
            <span class="fs-075 bold text-white px-1 py-025 bdr bg-pink"><i class="dstrn-key"></i></span>
            <span class="fs-08 text-content">${adv.length} missing index recommendation(s) detected</span>
          </div>
          <div class="dbar-advisor-all-btn text-pink fs-075 pointer">view recommendations</div>
        </div>`;
      }
      if (!q.length && !s?.queries.length) return `<div class="text-center fs-09 text-content-d italic p-1">no queries executed</div>`;
      return h + q.map((x, i) => this.qRow(x, i)).join('');
    },
    qRow(q, i) {
      const isDeduped = !!(q.cached || q.deduplicated);
      let badges = '';
      if (q.nPlusOne) {
        badges += `<button class="dbar-n1-badge fs-075 px-05 py-01 bold bdr mr-05 flex-row align-center g-025 bg-red text-white border-0 pointer" data-n1="${Utils.esc(JSON.stringify(q.nPlusOne))}">${q.nPlusOne.count} <i class="dstrn-warning"></i></button>`;
      }
      if (q.advisor) {
        badges += `<button class="dbar-advisor-badge fs-075 px-05 py-01 bold bdr mr-05 flex-row align-center g-025 bg-pink text-white border-0 pointer" data-adv="${Utils.esc(JSON.stringify(q.advisor))}"><i class="dstrn-key"></i></button>`;
      }
      if (isDeduped) {
        badges += `<span class="fs-075 px-05 py-01 bold text-green bg-container-d bdr mr-05">deduped</span>`;
      } else if (q.batched) {
        badges += `<span class="fs-075 px-05 py-01 bold text-blue bg-container-d bdr mr-05">batched (${q.batchCount || ''})</span>`;
      }
      const callerHtml = q.caller ? `<span class="text-content-d lh-1 fs-075 ml-05">${Utils.esc(q.caller)}</span>` : '';
      const msHtml = isDeduped
        ? `<span class="text-green bold text-right fs-08" style="min-width:4.5em;">0.00ms</span>`
        : `<span class="text-accent bold text-right fs-08" style="min-width:4.5em;">${Utils.fmt(q.ms)}</span>`;
      return `
        <div class="flex-row g-1 py-05 px-1 fs-09 border-bottom-s">
          <span class="text-content-d bold fs-08" style="min-width:1.5em;">${i + 1}</span>
          <div class="flex-1 lh-115 fs-09 p-05 text-content break-all bdr-08 bg-container border-s">
            <div class="flex-row align-center flex-wrap g-025">${badges}${Utils.sql(q.sql)}${callerHtml}</div>
            ${q.params ? `<div class="text-content-d fs-075 mt-025">bindings: <span class="text-content">${JSON.stringify(q.params)}</span></div>` : ''}
          </div>
          ${msHtml}
        </div>`;
    },
    consoleRow(i) {
      if (!i.id) i.id = ++idCounter;
      const isExp = Store.config.expandedConsoleIds.has(String(i.id));
      let topFrame = '';
      let stackHtml = '';
      if (i.stack || i.frames?.length) {
        const s = Utils.stack(i.frames?.length ? i.frames : i.stack);
        topFrame = s.topFrame ? `<span class="text-content-d ml-05 fs-08">(${s.topFrame})</span>` : '';
        stackHtml = s.html;
      }
      const hasStack = Boolean(stackHtml);
      return `
        <div class="border-bottom-s" data-con-container="${i.id}">
          <div class="flex-row g-1 py-025 px-1 fs-09 text-content ${hasStack ? 'pointer tr-02 hover:bg-container ' : ''}border-bottom-s align-center"${hasStack ? ` data-con-id="${i.id}"` : ''}>
            <span class="bold text-center ${i.level === 'error' ? 'text-red' : (i.level === 'warn' ? 'text-accent' : 'text-blue')}" style="min-width:3.5em">${i.level.toUpperCase()}</span>
            <span class="flex-1 overflow-hidden lh-14">${Utils.esc(i.msg)}${topFrame}</span>
            <span class="text-content-d fs-08 text-right" style="min-width:6em">${i.ts}</span>
          </div>
          ${hasStack ? `<div class="p-1 fade-in bg-container-l border-top-s" data-con-detail="${i.id}" style="display:${isExp ? 'block' : 'none'};">
            <b class="text-red fs-075 uppercase mb-05 block">stack trace:</b>
            <div class="ml-15 border-left-s pl-1 mt-025 fs-09">${stackHtml}</div>
          </div>` : ''}
        </div>`;
    },
    console() {
      if (!Store.console.length) return `<div class="text-center fs-09 text-content-d italic p-1">no console logs recorded</div>`;
      return this.controls(false) + `<div class="flex-column">` + Store.console.map(i => this.consoleRow(i)).join('') + `</div>`;
    },
    parseMaybeJson(str, maxLen = null) {
      if (!str) return `<span class="text-content-d italic">none</span>`;
      let displayStr = str;
      let truncated = false;
      if (maxLen && str.length > maxLen) {
        displayStr = str.substring(0, maxLen);
        truncated = true;
      }
      try {
        const json = JSON.parse(str);
        return `<div class="mt-025 max-w-100 overflow-x-auto break-all">${this.val(json)}</div>`;
      } catch {
        const suffix = truncated ? '&hellip;' : '';
        const code = displayStr.trim().startsWith('<') && displayStr.includes('>')
          ? Utils.html(displayStr)
          : Utils.esc(displayStr);
        return `<pre class="mt-025 p-05 bdr-08 bg-container border-s fs-08 break-all whitespace-pre-wrap text-content-l max-w-100 overflow-x-auto">${code}${suffix}</pre>`;
      }
    },
    getMethodColor(m) {
      const method = (m || 'GET').toUpperCase();
      if (method === 'GET') return 'text-green';
      if (method === 'POST') return 'text-accent';
      if (method === 'PUT' || method === 'PATCH') return 'text-yellow';
      if (method === 'DELETE') return 'text-red';
      return 'text-blue';
    },
    getStatusColor(s) {
      if (s === 'pending') return 'text-content-d';
      if (s === 'error' || (typeof s === 'number' && s >= 400)) return 'text-red';
      if (typeof s === 'number' && s >= 300) return 'text-blue';
      return 'text-green';
    },
    getStatusText(s) {
      if (s === 'error') return 'err';
      if (s === 'pending') return 'pending';
      return String(s || '-');
    },
    matchesNetFilter(n) {
      const search = (Store.config.netSearch || '').toLowerCase().trim();
      const filter = Store.config.netFilter || 'all';
      if (filter === 'errors' && n.status !== 'error' && (typeof n.status !== 'number' || n.status < 400)) return false;
      if (filter === 'fetch' && (n.status === 'error' || (typeof n.status === 'number' && n.status >= 400))) return false;
      if (search) {
        const urlMatch = (n.url || '').toLowerCase().includes(search);
        const methodMatch = (n.method || '').toLowerCase().includes(search);
        return urlMatch || methodMatch;
      }
      return true;
    },
    getFilteredNetwork() {
      return Store.network.filter(n => this.matchesNetFilter(n));
    },
    updateNetFilterButtons() {
      const filter = Store.config.netFilter || 'all';
      const activeClassMap = { all: 'text-accent', fetch: 'text-green', errors: 'text-red' };
      this.bar?.querySelectorAll('[data-cmd="set-net-filter"]').forEach(btn => {
        const key = btn.dataset.filter;
        const isAct = filter === key;
        btn.className = `pointer px-05 py-01 bdr-03 fs-08 tr-02 ${isAct ? `bg-container-d ${activeClassMap[key] || 'text-accent'} bold border-s` : 'text-content-d hover:text-content'}`;
      });
    },
    updateNetworkStats() {
      const totalCount = Store.network.length;
      const errCount = Store.network.filter(n => n.status === 'error' || (typeof n.status === 'number' && n.status >= 400)).length;
      const fetchCount = totalCount - errCount;
      const setStat = (key, val) => {
        const el = this.bar?.querySelector(`[data-net-stat="${key}"]`);
        if (el && el.textContent !== String(val)) el.textContent = String(val);
      };
      setStat('total', totalCount);
      setStat('fetch', fetchCount);
      setStat('errors', errCount);
    },
    syncNetworkStart(entry, evicted = null) {
      const clearedSelected = Boolean(evicted && Store.config.selectedNetId === evicted.id);
      if (clearedSelected) Store.config.selectedNetId = null;
      if (!(Store.config.expanded && Store.config.activeTab === 'network')) return;
      this.withInternal(() => {
        const list = this.bar?.querySelector('.dbar-net-list');
        if (!list) {
          this.refreshPanel(false);
          return;
        }
        this.updateNetworkStats();
        if (evicted) {
          const evictedEl = list.querySelector(`[data-net-id="${evicted.id}"]`);
          if (evictedEl) evictedEl.remove();
          if (clearedSelected) {
            const detail = this.bar?.querySelector('.dbar-net-detail');
            if (detail) detail.replaceChildren(Utils.createFragment(this.networkDetail(null)));
          }
        }
        if (!this.matchesNetFilter(entry)) {
          if (!list.children.length) list.replaceChildren(Utils.createFragment(this.renderNetListItems([])));
          return;
        }
        const emptyEl = list.querySelector('.dbar-net-empty');
        if (emptyEl) emptyEl.remove();
        const isBottom = list.scrollHeight - list.scrollTop <= list.clientHeight + 10;
        list.appendChild(Utils.createFragment(this.networkCardHtml(entry, false)));
        if (isBottom) list.scrollTop = list.scrollHeight;
      });
    },
    insertNetworkCardInOrder(list, entry, isSel) {
      const frag = Utils.createFragment(this.networkCardHtml(entry, isSel));
      const idx = Store.network.indexOf(entry);
      for (let i = idx + 1; i < Store.network.length; i++) {
        const nextCard = list.querySelector(`[data-net-id="${Store.network[i].id}"]`);
        if (nextCard) {
          list.insertBefore(frag, nextCard);
          return;
        }
      }
      list.appendChild(frag);
    },
    syncNetworkFinish(entry) {
      if (!Store.network.includes(entry)) return;
      if (!(Store.config.expanded && Store.config.activeTab === 'network')) return;
      this.withInternal(() => {
        const list = this.bar?.querySelector('.dbar-net-list');
        if (!list) return;
        this.updateNetworkStats();
        const card = list.querySelector(`[data-net-id="${entry.id}"]`);
        const matches = this.matchesNetFilter(entry);
        const isSel = Store.config.selectedNetId === entry.id;
        if (card && matches) {
          card.replaceWith(Utils.createFragment(this.networkCardHtml(entry, isSel)));
        } else if (card && !matches) {
          card.remove();
          if (!list.children.length) list.replaceChildren(Utils.createFragment(this.renderNetListItems([])));
        } else if (!card && matches) {
          const emptyEl = list.querySelector('.dbar-net-empty');
          if (emptyEl) emptyEl.remove();
          this.insertNetworkCardInOrder(list, entry, isSel);
        }
        if (isSel) {
          const detail = this.bar?.querySelector('.dbar-net-detail');
          if (detail) detail.replaceChildren(Utils.createFragment(this.networkDetail(entry)));
        }
      });
    },
    networkCardHtml(n, isSel = false) {
      const mColor = this.getMethodColor(n.method);
      const sColor = this.getStatusColor(n.status);
      const sText = this.getStatusText(n.status);
      const durText = n.duration !== undefined ? Utils.fmt(n.duration) : '-';
      const timeText = n.start ? new Date(n.start).toLocaleTimeString() : '';
      let shortUrl = n.url || '';
      try {
        if (shortUrl.startsWith('http://') || shortUrl.startsWith('https://')) {
          const u = new URL(shortUrl);
          shortUrl = u.pathname + u.search;
        }
      } catch { }

      return `
        <div class="dbar-net-card bdr-08 border-s bg-container flex-column g-05 p-075 tr-02 relative overflow-hidden pointer hover:bg-container-l ${isSel ? 'dbar-net-active' : ''}" data-cmd="select-net-item" data-net-id="${n.id}">
          <div class="flex-row justify-between align-center">
            <div class="flex-row align-center g-05 truncate flex-1 mr-05">
              <span class="fs-075 px-05 py-01 bdr-03 bg-container-d ${mColor} bold border-s">${Utils.esc((n.method || 'GET').toUpperCase())}</span>
              <span class="fs-085 bold text-content-l truncate flex-1" title="${Utils.esc(n.url)}">${Utils.esc(shortUrl)}</span>
            </div>
            <div class="flex-row align-center g-05 fs-075 shrink-0">
              <span class="text-content-d">${timeText}</span>
            </div>
          </div>
          <div class="flex-row g-025 flex-wrap fs-075 text-content-d align-center">
            <span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-content-d lowercase fw-500">status</span><span class="${sColor} bold">${Utils.esc(sText)}</span></span>
            <span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-content-d lowercase fw-500">time</span><span class="text-accent bold">${durText}</span></span>
            ${n.reqBody ? `<span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-purple bold">payload</span></span>` : ''}
            ${n.resBody ? `<span class="flex-row g-025 px-05 py-01 bdr-03 bg-container-d border-s whitespace-nowrap"><span class="text-blue bold">${Utils.fmtBytes(n.resBody.length)}</span></span>` : ''}
          </div>
        </div>
      `;
    },
    renderNetListItems(filtered = null) {
      const list = filtered || this.getFilteredNetwork();
      if (!list.length) {
        return `<div class="dbar-net-empty text-center fs-08 text-content-d italic p-1">no matching requests</div>`;
      }

      const selected = Store.config.selectedNetId ? Store.network.find(n => n.id === Store.config.selectedNetId) : null;
      return list.map(n => this.networkCardHtml(n, Boolean(selected && selected.id === n.id))).join('');
    },
    networkDetail(entry) {
      if (!entry) {
        return `
          <div class="flex-center flex-column h-100 p-2 text-content-d fs-085 italic text-center select-none">
            <i class="dstrn-global-line fs-2 mb-05 opacity-05"></i>
            <span>select a request from the list to inspect details</span>
          </div>
        `;
      }

      const activeSubTab = Store.config.netActiveTab || 'headers';
      const mColor = this.getMethodColor(entry.method);
      const sColor = this.getStatusColor(entry.status);
      const sText = this.getStatusText(entry.status);
      const durText = entry.duration !== undefined ? Utils.fmt(entry.duration) : '-';
      const timeText = entry.start ? new Date(entry.start).toLocaleTimeString() : '';

      let bodyContent = '';
      if (activeSubTab === 'headers') {
        const reqH = entry.reqHeaders && typeof entry.reqHeaders === 'object' ? entry.reqHeaders : {};
        const resH = entry.resHeaders && typeof entry.resHeaders === 'object' ? entry.resHeaders : {};
        const reqKeys = Object.keys(reqH);
        const resKeys = Object.keys(resH);

        bodyContent = `
          <div class="flex-column g-075 flex-1 min-w-0">
            <div class="flex-column g-025">
              <span class="fs-07 text-content-d lowercase fw-500">general</span>
              <div class="bg-container p-075 bdr-08 border-s flex-column g-025 fs-08 max-w-100 overflow-x-auto break-all">
                <div class="flex-row g-05 align-center"><span class="text-content-d shrink-0" style="min-width:95px;">request url:</span><span class="text-content break-all select-text flex-1">${Utils.esc(entry.url)}</span></div>
                <div class="flex-row g-05 align-center"><span class="text-content-d shrink-0" style="min-width:95px;">request method:</span><span class="bold ${mColor}">${Utils.esc((entry.method || 'GET').toUpperCase())}</span></div>
                <div class="flex-row g-05 align-center"><span class="text-content-d shrink-0" style="min-width:95px;">status code:</span><span class="bold ${sColor}">${Utils.esc(sText)}</span></div>
                <div class="flex-row g-05 align-center"><span class="text-content-d shrink-0" style="min-width:95px;">duration:</span><span class="text-accent bold">${durText}</span></div>
                <div class="flex-row g-05 align-center"><span class="text-content-d shrink-0" style="min-width:95px;">started at:</span><span class="text-content-d">${timeText}</span></div>
              </div>
            </div>

            <div class="flex-column g-025">
              <div class="flex-row justify-between align-center">
                <span class="fs-07 text-content-d lowercase fw-500">response headers ${resKeys.length ? `(${resKeys.length})` : ''}</span>
                ${resKeys.length ? `<button class="pointer text-accent hover:text-accent-l fs-075 flex-row g-025 align-center bg-transparent border-0 p-0" data-cmd="copy-net-content" data-copy-type="res-headers"><i class="dstrn-copy-line"></i> copy</button>` : ''}
              </div>
              <div class="bg-container p-075 bdr-08 border-s fs-08 max-w-100 overflow-x-auto break-all">
                ${resKeys.length ? this.val(resH) : `<div class="text-content-d italic">no response headers</div>`}
              </div>
            </div>

            <div class="flex-column g-025">
              <div class="flex-row justify-between align-center">
                <span class="fs-07 text-content-d lowercase fw-500">request headers ${reqKeys.length ? `(${reqKeys.length})` : ''}</span>
                ${reqKeys.length ? `<button class="pointer text-accent hover:text-accent-l fs-075 flex-row g-025 align-center bg-transparent border-0 p-0" data-cmd="copy-net-content" data-copy-type="req-headers"><i class="dstrn-copy-line"></i> copy</button>` : ''}
              </div>
              <div class="bg-container p-075 bdr-08 border-s fs-08 max-w-100 overflow-x-auto break-all">
                ${reqKeys.length ? this.val(reqH) : `<div class="text-content-d italic">no request headers</div>`}
              </div>
            </div>
          </div>
        `;
      } else if (activeSubTab === 'payload') {
        const hasPayload = Boolean(entry.reqBody);
        bodyContent = `
          <div class="flex-column g-025 flex-1 min-w-0">
            <div class="flex-row justify-between align-center">
              <span class="fs-07 text-content-d lowercase fw-500">request payload</span>
              ${hasPayload ? `<button class="pointer text-accent hover:text-accent-l fs-075 flex-row g-025 align-center bg-transparent border-0 p-0" data-cmd="copy-net-content" data-copy-type="payload"><i class="dstrn-copy-line"></i> copy</button>` : ''}
            </div>
            <div class="bg-container p-075 bdr-08 border-s fs-08 max-w-100 overflow-x-auto break-all">
              ${hasPayload ? this.parseMaybeJson(entry.reqBody, 100000) : `<div class="text-content-d italic">no payload sent with this request</div>`}
            </div>
          </div>
        `;
      } else if (activeSubTab === 'response') {
        const hasResponse = Boolean(entry.resBody);
        const resLen = entry.resBody ? Utils.fmtBytes(entry.resBody.length) : '';
        bodyContent = `
          <div class="flex-column g-025 flex-1 min-w-0">
            <div class="flex-row justify-between align-center">
              <span class="fs-07 text-content-d lowercase fw-500">response body ${resLen ? `(${resLen})` : ''}</span>
              ${hasResponse ? `<button class="pointer text-accent hover:text-accent-l fs-075 flex-row g-025 align-center bg-transparent border-0 p-0" data-cmd="copy-net-content" data-copy-type="response"><i class="dstrn-copy-line"></i> copy</button>` : ''}
            </div>
            <div class="bg-container p-075 bdr-08 border-s fs-08 max-w-100 overflow-x-auto break-all">
              ${hasResponse ? this.parseMaybeJson(entry.resBody, 100000) : `<div class="text-content-d italic">no response body received</div>`}
            </div>
          </div>
        `;
      } else if (activeSubTab === 'initiator') {
        const hasStack = Boolean(entry.callStack);
        bodyContent = `
          <div class="flex-column g-025 flex-1 min-w-0">
            <span class="fs-07 text-content-d lowercase fw-500">initiator call site</span>
            <div class="bg-container p-075 bdr-08 border-s fs-08 max-w-100 overflow-x-auto break-all">
              ${hasStack ? (Utils.stack(entry.callStack).html || '<div class="text-content-d italic">no frames</div>') : `<div class="text-content-d italic">no initiator call site recorded</div>`}
            </div>
          </div>
        `;
      }

      return `
        <div class="bdr-08 border-s bg-container flex-column g-05 p-075 tr-02 shrink-0">
          <div class="flex-row justify-between align-center g-05">
            <div class="flex-row align-center g-05 truncate flex-1">
              <span class="fs-075 px-05 py-01 bdr-03 bg-container-d ${mColor} bold border-s">${Utils.esc((entry.method || 'GET').toUpperCase())}</span>
              <span class="fs-075 px-05 py-01 bdr-03 bg-container-d ${sColor} bold border-s">${Utils.esc(sText)}</span>
              <span class="fs-085 bold text-content-l truncate flex-1" title="${Utils.esc(entry.url)}">${Utils.esc(entry.url)}</span>
            </div>
            <button class="pointer text-accent hover:text-accent-l fs-075 flex-row g-025 align-center shrink-0 bg-transparent border-0 p-0" data-cmd="copy-net-content" data-copy-val="${Utils.esc(entry.url)}"><i class="dstrn-copy-line"></i> copy url</button>
          </div>
          <div class="flex-row align-center g-025 border-top-s pt-05 mt-025 flex-wrap">
            <span class="pointer px-05 py-01 bdr-03 fs-075 tr-02 ${activeSubTab === 'headers' ? 'bg-container-d text-accent bold border-s' : 'text-content-d hover:text-content'}" data-cmd="set-net-tab" data-net-tab="headers">headers</span>
            <span class="pointer px-05 py-01 bdr-03 fs-075 tr-02 ${activeSubTab === 'payload' ? 'bg-container-d text-accent bold border-s' : 'text-content-d hover:text-content'}" data-cmd="set-net-tab" data-net-tab="payload">payload</span>
            <span class="pointer px-05 py-01 bdr-03 fs-075 tr-02 ${activeSubTab === 'response' ? 'bg-container-d text-accent bold border-s' : 'text-content-d hover:text-content'}" data-cmd="set-net-tab" data-net-tab="response">response</span>
            <span class="pointer px-05 py-01 bdr-03 fs-075 tr-02 ${activeSubTab === 'initiator' ? 'bg-container-d text-accent bold border-s' : 'text-content-d hover:text-content'}" data-cmd="set-net-tab" data-net-tab="initiator">initiator</span>
          </div>
        </div>
        ${bodyContent}
      `;
    },
    network() {
      if (!Store.network.length) return `<div class="text-center fs-09 text-content-d italic p-1">no network requests recorded</div>`;

      const search = (Store.config.netSearch || '').toLowerCase().trim();
      const filter = Store.config.netFilter || 'all';

      const filtered = this.getFilteredNetwork();
      const totalCount = Store.network.length;
      const errCount = Store.network.filter(n => n.status === 'error' || (typeof n.status === 'number' && n.status >= 400)).length;
      const fetchCount = totalCount - errCount;

      let selected = Store.config.selectedNetId ? Store.network.find(n => n.id === Store.config.selectedNetId) : null;
      if (!selected && filtered.length > 0 && Store.config.selectedNetId) {
        selected = null;
      }

      const isSide = Store.config.position === 'left' || Store.config.position === 'right';

      const toolbarHtml = `
        <div class="flex-row justify-between align-center px-1 py-05 bg-container border-bottom-s sticky top-0 z-10 shrink-0 flex-wrap g-05">
          <div class="flex-row g-1 align-center flex-wrap">
            <span class="fs-08 text-content-d lowercase">active requests: <span class="text-accent bold" data-net-stat="total">${totalCount}</span></span>
            <div class="dbar-sep"></div>
            <span class="fs-08 text-content-d lowercase">fetch: <span class="text-green bold" data-net-stat="fetch">${fetchCount}</span></span>
            <div class="dbar-sep"></div>
            <span class="fs-08 text-content-d lowercase">errors: <span class="text-red bold" data-net-stat="errors">${errCount}</span></span>
          </div>
          <div class="flex-row align-center g-075 flex-wrap">
            <div class="flex-row align-center g-025">
              <span class="pointer px-05 py-01 bdr-03 fs-08 tr-02 ${filter === 'all' ? 'bg-container-d text-accent bold border-s' : 'text-content-d hover:text-content'}" data-cmd="set-net-filter" data-filter="all">all</span>
              <span class="pointer px-05 py-01 bdr-03 fs-08 tr-02 ${filter === 'fetch' ? 'bg-container-d text-green bold border-s' : 'text-content-d hover:text-content'}" data-cmd="set-net-filter" data-filter="fetch">fetch</span>
              <span class="pointer px-05 py-01 bdr-03 fs-08 tr-02 ${filter === 'errors' ? 'bg-container-d text-red bold border-s' : 'text-content-d hover:text-content'}" data-cmd="set-net-filter" data-filter="errors">errors</span>
            </div>
            <div class="relative">
              <input type="text" class="dbar-net-search-input py-01 px-05 fs-08 bg-container-d border-s bdr-03 text-content outline-none" style="width: 140px;" placeholder="filter requests" value="${Utils.esc(Store.config.netSearch || '')}">
              <span class="absolute right-0 top-0 bottom-0 px-025 pointer text-content-d hover:text-content flex-center fs-06" data-cmd="clear-net-search" style="display:${search ? '' : 'none'}">x</span>
            </div>
            <div class="dbar-sep"></div>
            <button class="pointer text-content-d hover:text-red bg-transparent border-0 fs-08 flex-row g-025 align-center p-0" data-cmd="clear-net"><i class="dstrn-delete-2-line"></i> clear</button>
          </div>
        </div>
      `;

      return `
        <div class="flex-column h-100 overflow-hidden">
          ${toolbarHtml}
          <div class="dbar-net-layout ${isSide ? 'flex-column' : 'flex-row'} flex-1 min-h-0 overflow-hidden">
            <div class="dbar-net-list flex-1 overflow-y-auto p-1 flex-column g-05 ${isSide ? 'border-bottom-s' : 'border-right-s'}" style="${isSide ? 'max-height: 45%;' : 'width: 45%; min-width: 280px; max-width: 50%;'}">
              ${this.renderNetListItems(filtered)}
            </div>
            <div class="dbar-net-detail flex-1 overflow-y-auto p-1 flex-column g-075 bg-container-d min-h-0 min-w-0" style="${isSide ? 'min-height: 240px;' : ''}">
              ${this.networkDetail(selected)}
            </div>
          </div>
        </div>
      `;
    },
    socketRow(s) {
      const isExp = Store.config.expandedSocketIds.has(s.id);
      const statusClass = s.type === 'UP' ? 'text-accent' : 'text-purple';
      const durText = s.duration !== null ? Utils.fmt(s.duration) : '-';
      return `
          <div class="border-bottom-s" data-sock-container="${s.id}">
            <div class="flex-row justify-between align-center px-1 py-025 pointer fs-09 tr-02 g-05 text-content hover:bg-container border-bottom-s" data-sock-id="${s.id}">
              <span class="bold ${statusClass}" style="min-width:4.5em">${s.type}</span>
              <span class="text-purple bold text-center" style="min-width:3.5em">101</span>
              <span class="flex-1 overflow-ellipsis text-content-l px-1 lh-14">${Utils.esc(s.event)}</span>
              <span class="text-purple-l bold text-right" style="min-width:5.5em">${durText}</span>
              <span class="text-content-d fs-08 text-right" style="min-width:6em">${s.time}</span>
            </div>
            <div class="p-1 fade-in mb-1 fs-085" data-sock-detail="${s.id}" style="display:${isExp ? 'block' : 'none'};">
              <div class="flex-row g-1">
                <div class="flex-1 overflow-hidden">
                  <b class="text-purple fs-075 uppercase">payload:</b>
                  <div class="ml-15 border-left-s pl-1 mt-025 fs-09">${this.val(s.payload)}</div>
                </div>
                ${s.metadata ? `
                <div class="flex-1 overflow-hidden">
                  <b class="text-purple fs-075 uppercase">metadata:</b>
                  <div class="ml-15 border-left-s pl-1 mt-025 fs-09">${this.val(s.metadata)}</div>
                </div>` : ''}
              </div>
            </div>
          </div>`;
    },
    socket() {
      if (!Store.socketEvents.length) return `<div class="text-center fs-09 text-content-d italic p-1">no websocket events recorded</div>`;
      return this.controls(true) + `<div class="flex-column">` + Store.socketEvents.map(s => this.socketRow(s)).join('') + `</div>`;
    },
    openModal(contentHtml, setupFn) {
      this.closeModal();
      let modalEl;
      if (typeof win.modal === 'function') {
        modalEl = win.modal(contentHtml, (m) => {
          m.id = 'dbar-active-modal';
          m.style.zIndex = '10000000';
          const closeBtns = m.querySelectorAll('.dbar-modal-close');
          closeBtns.forEach(btn => {
            btn.onclick = () => { if (typeof m.close === 'function') m.close(); else m.remove(); };
          });
          if (typeof setupFn === 'function') setupFn(m);
        });
      } else {
        modalEl = doc.createElement('d-modal');
        modalEl.id = 'dbar-active-modal';
        modalEl.replaceChildren(Utils.createFragment(contentHtml));
        modalEl.style.zIndex = '10000000';
        doc.body.appendChild(modalEl);
        const closeBtns = modalEl.querySelectorAll('.dbar-modal-close');
        closeBtns.forEach(btn => {
          btn.onclick = () => { if (typeof modalEl.close === 'function') modalEl.close(); else modalEl.remove(); };
        });
        if (typeof setupFn === 'function') setupFn(modalEl);
        requestAnimationFrame(() => {
          if (typeof modalEl.open === 'function') modalEl.open();
          else modalEl.classList.add('open');
        });
      }
      return modalEl;
    },
    showN1Modal(info) {
      const recCode = `Model.with('${info.table || 'relation'}').where(...).get()`;
      const fullDetails = [
        `[n+1 query] table: ${info.table || 'query'}`,
        `executed: ${info.count} times in current request`,
        info.caller ? `callsite: ${info.caller}` : '',
        `query:\n${info.shape || ''}`,
        `recommendation:\n${recCode}`
      ].filter(Boolean).join('\n\n');

      const html = `
        <div class="flex-column g-1 p-1" style="min-width:320px; max-width:540px;">
          <div class="flex-row align-center justify-between">
            <div class="flex-row align-center g-05">
              <span class="fs-075 bold text-white px-1 py-025 bdr bg-red">N+1 QUERY</span>
              <span class="fs-095 bold text-content">${Utils.esc(info.table || 'query')}</span>
            </div>
            <button class="dbar-copy-btn pointer fs-075 flex-row g-025 align-center bg-container-d border-s bdr px-05 py-025 text-content hover:text-white" data-copy-val="${Utils.esc(fullDetails)}"><i class="dstrn-copy-line"></i> copy</button>
          </div>
          <div class="fs-085 text-content-d flex-column g-025">
            <div>this query pattern was executed <b class="bold text-red">${info.count} times</b> in the current request</div>
            ${info.caller ? `<div class="mt-025">callsite: <code class="px-05 py-01 bdr bg-container-d text-accent bold">${Utils.esc(info.caller)}</code></div>` : ''}
          </div>
          <div class="flex-column g-025 p-075 bdr bg-container-d border-s">
            <div class="fs-07 text-content-d bold uppercase">normalized query</div>
            <div class="fs-08 text-content break-words">${Utils.sql(info.shape || '')}</div>
          </div>
          <div class="flex-column g-025 p-075 bdr border-s" style="background:color-mix(in srgb, var(--red) 10%, transparent); border-color:var(--red);">
            <div class="fs-08 bold text-red">recommended solution</div>
            <div class="fs-08 text-content-d">eager load the relationship before looping over models:</div>
            <pre class="m-0 mt-025 p-05 bdr bg-container-d text-accent fs-08 bold">${Utils.esc(recCode)}</pre>
          </div>
          <div class="flex-row justify-end">
            <button class="dbar-modal-close btn btn-gray">close</button>
          </div>
        </div>`;
      this.openModal(html, (modalEl) => {
        Utils.bindCopyButton(modalEl.querySelector('.dbar-copy-btn'));
      });
    },
    showAdvisorModal(adv) {
      const colsStr = (adv.columns || []).join(', ');
      const migCode = adv.migrationCode || `Schema.table('${adv.table}', t => t.index([${(adv.columns || []).map(c => `'${c}'`).join(', ')}], '${adv.indexName}'));`;
      const html = `
        <div class="flex-column g-1 p-1" style="min-width:340px; max-width:580px;">
          <div class="flex-row align-center g-05">
            <span class="fs-075 bold text-white px-1 py-025 bdr bg-pink">INDEX ADVISOR</span>
            <span class="fs-095 bold text-content">table: ${Utils.esc(adv.table || '')}</span>
          </div>
          <div class="fs-085 text-content-d flex-column g-025">
            <div>diagnosis: <b class="bold text-yellow">${Utils.esc(adv.reason || 'unindexed query pattern')}</b></div>
            <div class="mt-025">suggested index: <code class="px-05 py-01 bdr bg-container-d text-pink bold">${Utils.esc(adv.indexName || '')} (${Utils.esc(colsStr)})</code></div>
          </div>
          <div class="flex-column g-025 p-075 bdr bg-container-d border-s">
            <div class="flex-row align-center justify-between">
              <div class="fs-07 text-content-d bold uppercase">migration preview</div>
              <button class="dbar-copy-btn pointer fs-075 flex-row g-025 align-center bg-container-d border-s bdr px-05 py-025 text-content hover:text-white" data-copy-val="${Utils.esc(migCode)}"><i class="dstrn-copy-line"></i> copy</button>
            </div>
            <pre class="m-0 fs-08 text-green break-words whitespace-pre-wrap">${Utils.esc(migCode)}</pre>
          </div>
          <div class="flex-row align-center justify-between mt-05">
            <span class="dbar-advisor-status fs-075 text-content-d"></span>
            <div class="flex-row g-05">
              <button class="dbar-modal-close btn btn-gray">cancel</button>
              <button class="dbar-advisor-apply-action btn btn-pink">create and run migration</button>
            </div>
          </div>
        </div>`;

      this.openModal(html, (modalEl) => {
        Utils.bindCopyButton(modalEl.querySelector('.dbar-copy-btn'));
        const applyBtn = modalEl.querySelector('.dbar-advisor-apply-action');
        const statusEl = modalEl.querySelector('.dbar-advisor-status');
        if (applyBtn) {
          applyBtn.onclick = async () => {
            applyBtn.disabled = true;
            applyBtn.textContent = 'applying migration';
            if (statusEl) statusEl.textContent = 'running migration';
            try {
              const res = await fetch('/_debugbar/advisor/apply', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  table: adv.table,
                  columns: adv.columns,
                  indexName: adv.indexName
                })
              });
              const data = await res.json();
              if (data.success) {
                applyBtn.textContent = 'applied!';
                applyBtn.className = 'btn btn-green';
                if (statusEl) {
                  statusEl.className = 'dbar-advisor-status fs-075 text-green';
                  statusEl.textContent = `migration created and applied: ${data.migration}`;
                }
                setTimeout(() => {
                  if (typeof modalEl.close === 'function') modalEl.close();
                  else modalEl.remove();
                }, 2000);
              } else {
                applyBtn.disabled = false;
                applyBtn.textContent = 'retry';
                if (statusEl) {
                  statusEl.className = 'dbar-advisor-status fs-075 text-red';
                  statusEl.textContent = data.error || 'migration failed';
                }
              }
            } catch (e) {
              applyBtn.disabled = false;
              applyBtn.textContent = 'retry';
              if (statusEl) {
                statusEl.className = 'dbar-advisor-status fs-075 text-red';
                statusEl.textContent = e.message;
              }
            }
          };
        }
      });
    },
    closeModal() {
      const existing = doc.querySelector('#dbar-active-modal');
      if (existing) {
        if (typeof existing.destroy === 'function') existing.destroy();
        else existing.remove();
      }
    }
  };

  function handleTabClick(tab) {
    UI.activateTab(tab.dataset.debugbartab);
  }

  function copyNetContent(copyBtn) {
    let textToCopy = '';
    if (copyBtn.dataset.copyVal) {
      textToCopy = copyBtn.dataset.copyVal;
    } else {
      const sel = Store.network.find(x => x.id === Store.config.selectedNetId);
      if (sel) {
        const cType = copyBtn.dataset.copyType;
        if (cType === 'res-headers') textToCopy = JSON.stringify(sel.resHeaders || {}, null, 2);
        else if (cType === 'req-headers') textToCopy = JSON.stringify(sel.reqHeaders || {}, null, 2);
        else if (cType === 'payload') textToCopy = typeof sel.reqBody === 'object' ? JSON.stringify(sel.reqBody, null, 2) : String(sel.reqBody || '');
        else if (cType === 'response') textToCopy = typeof sel.resBody === 'object' ? JSON.stringify(sel.resBody, null, 2) : String(sel.resBody || '');
      }
    }
    if (textToCopy) {
      try {
        if (win.navigator?.clipboard?.writeText) {
          win.navigator.clipboard.writeText(textToCopy);
        }
      } catch { }
      Utils.flashCopied(copyBtn);
    }
  }

  function handleNetClick(e) {
    const selNet = e.target.closest('[data-cmd="select-net-item"], [data-net-id]');
    if (selNet) {
      UI.withInternal(() => {
        const id = selNet.dataset.netId;
        const prevActive = UI.bar.querySelector('.dbar-net-card.dbar-net-active');
        if (prevActive && prevActive !== selNet) prevActive.classList.remove('dbar-net-active');
        selNet.classList.add('dbar-net-active');
        Store.config.selectedNetId = id;
        const entry = Store.network.find(x => x.id === id) || null;
        const detail = UI.bar.querySelector('.dbar-net-detail');
        if (detail) detail.replaceChildren(Utils.createFragment(UI.networkDetail(entry)));
      });
      return true;
    }
    const filterBtn = e.target.closest('[data-cmd="set-net-filter"]');
    if (filterBtn) {
      UI.withInternal(() => {
        Store.config.netFilter = filterBtn.dataset.filter;
        UI.updateNetFilterButtons();
        const listPane = UI.bar.querySelector('.dbar-net-list');
        if (listPane) listPane.replaceChildren(Utils.createFragment(UI.renderNetListItems()));
      });
      return true;
    }
    const netTabBtn = e.target.closest('[data-cmd="set-net-tab"]');
    if (netTabBtn) {
      UI.withInternal(() => {
        Store.config.netActiveTab = netTabBtn.dataset.netTab;
        const entry = Store.config.selectedNetId ? Store.network.find(x => x.id === Store.config.selectedNetId) : null;
        const detail = UI.bar.querySelector('.dbar-net-detail');
        if (detail) detail.replaceChildren(Utils.createFragment(UI.networkDetail(entry)));
      });
      return true;
    }
    const clearSearchBtn = e.target.closest('[data-cmd="clear-net-search"]');
    if (clearSearchBtn) {
      UI.withInternal(() => {
        Store.config.netSearch = '';
        const input = UI.bar.querySelector('.dbar-net-search-input');
        if (input) input.value = '';
        clearSearchBtn.style.display = 'none';
        const listPane = UI.bar.querySelector('.dbar-net-list');
        if (listPane) listPane.replaceChildren(Utils.createFragment(UI.renderNetListItems()));
      });
      return true;
    }
    const clearNetBtn = e.target.closest('[data-cmd="clear-net"]');
    if (clearNetBtn) {
      Store.network = [];
      Store.config.selectedNetId = null;
      UI.updateTabBadge('network');
      UI.update();
      UI.refreshPanel(false);
      return true;
    }
    const copyBtn = e.target.closest('[data-cmd="copy-net-content"]');
    if (copyBtn) {
      copyNetContent(copyBtn);
      return true;
    }
    return false;
  }

  function handleScopeClick(e) {
    const termScope = e.target.closest('[data-cmd="terminate-scope"]');
    if (termScope) {
      const sid = parseInt(termScope.dataset.scopeId, 10);
      const detail = { id: sid, terminated: false };
      if (typeof win.dispatchEvent === 'function') {
        win.dispatchEvent(new CustomEvent('d-spa:terminate-scope', { detail }));
      }
      if (detail.terminated) {
        Inspector.drawOverlay(null);
        UI.updateTabBadge('scope');
        UI.refreshPanel(true);
      }
      return true;
    }
    const inspScope = e.target.closest('[data-cmd="inspect-scope-node"]');
    if (inspScope) {
      const el = Inspector.getNode(inspScope.dataset.domNode);
      if (el) {
        try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { }
        Store.config.inspectedElement = el;
        UI.activateTab('dom');
      }
      return true;
    }
    const isoLayer = e.target.closest('.dbar-iso-layer-hit, .dbar-iso-layer');
    if (isoLayer && !e.target.closest('[data-cmd]')) {
      const domId = isoLayer.dataset.domNode;
      const el = domId ? Inspector.getNode(domId) : null;
      if (el) {
        try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { }
        Store.config.inspectedElement = el;
        UI.activateTab('dom');
      }
      return true;
    }
    return false;
  }

  function handleToolbarCmd(cmd) {
    const t = Store.config.activeTab;
    if (cmd.dataset.cmd === 'clear') {
      if (t === 'network') { Store.network = []; Store.config.selectedNetId = null; }
      if (t === 'socket') Store.socketEvents = [];
      if (t === 'server') { Store.server.logs = []; if (Store.socket) Store.socket.logs = []; }
      if (t === 'console') Store.console = [];
      UI.updateTabBadge(t);
      UI.update();
      UI.refreshPanel(false);
      return;
    }
    if (cmd.dataset.cmd === 'clear-inspection') {
      Store.config.inspectedElement = null;
      Inspector.drawOverlay(null);
      UI.refreshPanel(false);
      return;
    }
    if (cmd.dataset.cmd === 'toggle-overlay') {
      Store.config.showOverlay = !Store.config.showOverlay;
      Store.saveConfig();
      if (Store.config.inspectedElement && Store.config.activeTab === 'dom') {
        Inspector.drawOverlay(Store.config.inspectedElement);
      } else {
        Inspector.drawOverlay(null);
      }
      const icon = cmd.tagName === 'I' ? cmd : cmd.querySelector('i');
      if (icon) {
        icon.className = Store.config.showOverlay
          ? 'dstrn-eye-line pointer fs-11 hover:text-accent text-accent'
          : 'dstrn-eye-close-line pointer fs-11 hover:text-accent text-content-d';
      }
      return;
    }
    if (cmd.dataset.cmd === 'collapse') {
      if (t === 'network') Store.config.expandedNetIds.clear();
      if (t === 'socket') {
        Store.config.expandedSocketIds.clear();
        UI.withInternal(() => {
          UI.bar?.querySelectorAll('.dbar-panel [data-sock-detail]').forEach(el => { el.style.display = 'none'; });
        });
      }
      if (t === 'components') {
        UI.collapseComponents();
      }
      return;
    }
    if (cmd.dataset.cmd === 'pos-bottom') { Store.config.position = 'bottom'; Store.saveConfig(); UI.render(); return; }
    if (cmd.dataset.cmd === 'pos-left') { Store.config.position = 'left'; Store.saveConfig(); UI.render(); return; }
    if (cmd.dataset.cmd === 'pos-right') { Store.config.position = 'right'; Store.saveConfig(); UI.render(); return; }
    UI.refreshPanel(false);
  }

  function handleBarClick(e) {
    const tab = e.target.closest('[data-debugbartab]');
    if (tab) {
      handleTabClick(tab);
      return;
    }
    const n1Badge = e.target.closest('.dbar-n1-badge');
    if (n1Badge) {
      try {
        const data = JSON.parse(n1Badge.dataset.n1);
        UI.showN1Modal(data);
      } catch { }
      return;
    }
    const advBadge = e.target.closest('.dbar-advisor-badge');
    if (advBadge) {
      try {
        const data = JSON.parse(advBadge.dataset.adv);
        UI.showAdvisorModal(data);
      } catch { }
      return;
    }
    const advAllBtn = e.target.closest('.dbar-advisor-all-btn');
    if (advAllBtn) {
      const list = Store.server.advisor || [];
      if (list.length > 0) UI.showAdvisorModal(list[0], list);
      return;
    }
    if (handleNetClick(e)) return;

    const sockItem = e.target.closest('[data-sock-id]');
    if (sockItem) {
      const id = sockItem.dataset.sockId;
      const isExp = !Store.config.expandedSocketIds.has(id);
      if (isExp) Store.config.expandedSocketIds.add(id);
      else Store.config.expandedSocketIds.delete(id);
      UI.withInternal(() => {
        const detail = UI.bar?.querySelector(`[data-sock-detail="${id}"]`);
        if (detail) detail.style.display = isExp ? 'block' : 'none';
      });
      return;
    }
    if (handleScopeClick(e)) return;

    const nodeSel = e.target.closest('.dbar-node-sel');
    if (nodeSel) {
      const id = nodeSel.dataset.domNode;
      Store.config.inspectedElement = Inspector.getNode(id);
      UI.refreshPanel(false);
      requestAnimationFrame(() => {
        Inspector.drawOverlay(Store.config.inspectedElement);
      });
      return;
    }
    const conItem = e.target.closest('[data-con-id]');
    if (conItem) {
      const id = conItem.dataset.conId;
      const isExp = !Store.config.expandedConsoleIds.has(id);
      if (isExp) Store.config.expandedConsoleIds.add(id);
      else Store.config.expandedConsoleIds.delete(id);
      UI.withInternal(() => {
        const detail = UI.bar?.querySelector(`[data-con-detail="${id}"]`);
        if (detail) detail.style.display = isExp ? 'block' : 'none';
      });
      return;
    }
    const inspectCmd = e.target.closest('[data-cmd="inspect"]');
    if (inspectCmd) {
      Inspector.toggle();
      return;
    }
    const hideCmd = e.target.closest('[data-cmd="hide-debugbar"]');
    if (hideCmd) {
      Store.config.hidden = true;
      Store.saveConfig();
      Inspector.drawOverlay(null);
      UI.render();
      return;
    }
    const cmd = e.target.closest('[data-cmd]');
    if (cmd) {
      handleToolbarCmd(cmd);
      return;
    }
    if (e.target.closest('.dbar-min')) {
      Store.config.expanded = !Store.config.expanded;
      Store.saveConfig();
      UI.render();
      requestAnimationFrame(() => {
        if (Store.config.expanded && Store.config.activeTab === 'dom' && Store.config.inspectedElement) {
          Inspector.drawOverlay(Store.config.inspectedElement);
        } else {
          Inspector.drawOverlay(null);
        }
      });
      return;
    }
    const compItem = e.target.closest('[data-comp-uid]');
    if (compItem) {
      const uid = compItem.dataset.compUid;
      if (Store.config.expandedCompUids.has(uid)) Store.config.expandedCompUids.delete(uid);
      else Store.config.expandedCompUids.add(uid);
      UI.toggleComponentCard(uid);
    }
  }

  const boot = () => {
    if (doc.querySelector?.('#d-debugbar')) return;
    Engine.init();
    UI.init();
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();
})();