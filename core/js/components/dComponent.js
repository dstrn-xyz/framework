/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

const dComponent = (() => {
  let nextUid = 0;
  let activeLocale = null;
  const componentTranslations = {};
  const userTranslations = {};
  const globalDelegates = new Map();
  const DELEGATED_EVENTS = new Set([
    "click", "dblclick", "mousedown", "mouseup", "mousemove",
    "keydown", "keyup", "keypress", "focusin", "focusout"
  ]);
  const fragmentCache = new Map();
  const pendingMounts = new Set();
  let mountFlushScheduled = false;
  const pendingUpdates = new Set();
  let updateFlushScheduled = false;
  let viewportObserver = null;
  const formTags = new Set();
  const controlTags = new Set();
  let macCached = null;
  let debugbarPending = false;
  let activeEffect = null;
  let activeComponent = null;
  let isCheckingDeps = false;

  const elementState = new WeakMap();
  const classMeta = new WeakMap();
  const wrappedErrorHandlers = new WeakMap();

  function createState() {
    return {
      uid: null,
      initialized: false,
      updatePending: false,
      isSyncingAttr: false,
      isRendering: false,
      needsRender: false,
      skipProxyRender: false,
      isProgrammaticUpdate: false,
      originalHTML: null,
      originalChildren: null,
      shakeSeq: 0,
      shakeRaf: null,
      shakeTimer: null,
      shakeClearedInFrame: false,
      internals: null,
      props: Object.create(null),
      jsSetProps: null,
      pendingAttrWrites: null,
      coercedAttrs: null,
      disconnectTimeout: null,
      locale: "",
      handlingIdProp: false,
      idAttrNotified: false,
      stateProxy: null,
      stateTarget: null,
      shadowState: undefined,
      proxyCache: null,
      refsCache: null,
      timeouts: null,
      intervals: null,
      rafs: null,
      domListeners: null,
      renderListeners: null,
      listeners: null,
      effects: null,
      mounting: false,
      formSynced: false,
      errorEl: null,
      pendingErrorHaptic: false,
      skipHaptic: false
    };
  }

  function getState(el) {
    let st = elementState.get(el);
    if (!st) {
      st = createState();
      elementState.set(el, st);
    }
    return st;
  }

  function cloneDefault(val) {
    if (Array.isArray(val)) return val.map(v => cloneDefault(v));
    if (val && typeof val === "object" && Object.getPrototypeOf(val) === Object.prototype) {
      const out = {};
      for (const [k, v] of Object.entries(val)) out[k] = cloneDefault(v);
      return out;
    }
    return val;
  }

  // non plain assignments keep their identity in a shadow slot behind an own accessor so later plain assignments can clear the shadow and re-enter the merge path
  function installStateShadowAccessor(el, st) {
    if (Object.prototype.hasOwnProperty.call(el, "state")) return;
    Object.defineProperty(el, "state", {
      configurable: true,
      enumerable: false,
      get: () => (st.shadowState !== undefined ? st.shadowState : st.stateProxy),
      set: (next) => {
        if (st.isRendering) return;
        assignStateValue(el, st, next);
      }
    });
  }

  function assignStateValue(el, st, v) {
    if (v === null || v === undefined) {
      st.shadowState = undefined;
      if (Object.prototype.hasOwnProperty.call(el, "state")) delete el.state;
      if (!st.stateProxy) el.state;
      const target = st.stateTarget;
      let changed = false;
      for (const k of Object.keys(target)) {
        delete target[k];
        changed = true;
      }
      st.proxyCache = new WeakMap();
      if (changed) el.update(!st.skipProxyRender);
      return;
    }
    const proto = typeof v === "object" ? Object.getPrototypeOf(v) : null;
    const isPlain = typeof v === "object" && !Array.isArray(v) && (proto === Object.prototype || proto === null);
    if (!isPlain) {
      st.shadowState = v;
      installStateShadowAccessor(el, st);
      return;
    }
    st.shadowState = undefined;
    if (Object.prototype.hasOwnProperty.call(el, "state")) delete el.state;
    if (!st.stateProxy) el.state;
    const target = st.stateTarget;
    let changed = false;
    for (const k of Object.keys(target)) {
      if (!Object.prototype.hasOwnProperty.call(v, k)) {
        delete target[k];
        changed = true;
      }
    }
    for (const k of Object.keys(v)) {
      if (target[k] !== v[k]) {
        target[k] = v[k];
        changed = true;
      }
    }
    st.proxyCache = new WeakMap();
    if (changed) el.update(!st.skipProxyRender);
  }

  function interpolate(text, params) {
    if (typeof text !== "string" || !params) return text;
    return text.replace(/:([a-zA-Z0-9_]+)/g, (match, p1) => {
      return params[p1] !== undefined ? String(params[p1]) : match;
    });
  }

  function lookup(dict, key) {
    if (!dict || !key) return undefined;
    if (dict[key] !== undefined) return dict[key];
    const parts = key.split(".");
    let cur = dict;
    for (const part of parts) {
      if (!cur || cur[part] === undefined) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function resolveDictValue(dict, key, params) {
    if (!dict || !key) return undefined;
    const val = lookup(dict, key);
    if (val === undefined) return undefined;
    return typeof val === "string" ? interpolate(val, params) : val;
  }

  function translate(locale, tag, key, params, fallbackStr, ctorTranslations = null) {
    if (!key) return fallbackStr || "";
    const candidates = [locale];
    if (locale && locale.includes("-")) {
      const base = locale.split("-")[0];
      if (!candidates.includes(base)) candidates.push(base);
    }
    if (!candidates.includes("en")) candidates.push("en");

    for (const cand of candidates) {
      const userDict = userTranslations[cand];
      const compDict = componentTranslations[cand];
      const tagKey = tag ? `${tag}.${key}` : "";
      let found;
      if (tagKey) {
        found = resolveDictValue(userDict, tagKey, params);
        if (found !== undefined) return found;
      }
      found = resolveDictValue(ctorTranslations?.[cand], key, params);
      if (found !== undefined) return found;
      if (tagKey) {
        found = resolveDictValue(compDict, tagKey, params);
        if (found !== undefined) return found;
      }
      found = resolveDictValue(userDict, key, params);
      if (found !== undefined) return found;
      found = resolveDictValue(compDict, key, params);
      if (found !== undefined) return found;
    }

    if (fallbackStr !== null && fallbackStr !== undefined) {
      return typeof fallbackStr === "string" ? interpolate(fallbackStr, params) : fallbackStr;
    }
    return key;
  }

  function notifyLocaleChanged(locale) {
    for (const inst of dComponent.instances) {
      const st = elementState.get(inst);
      if (!inst.isConnected || !st?.initialized) continue;
      if (typeof inst.onLocaleChanged === "function") inst.onLocaleChanged(locale);
      inst.update();
    }
  }

  function coerce(value, type) {
    const targetType = type || "string";
    if (targetType === "boolean" && (value === null || value === undefined)) return false;
    if (value === null || value === undefined) return null;
    switch (targetType) {
      case "number": return Number(value);
      case "boolean":
        if (typeof value === "string") {
          const lower = value.trim().toLowerCase();
          return lower !== "false" && lower !== "0";
        }
        return !!value;
      case "string": return String(value);
      case "object":
      case "array":
        if (typeof value === "string") {
          try { return JSON.parse(value); } catch { return value; }
        }
        return value;
      default: return value;
    }
  }

  function normalizeProp(value, config) {
    if (typeof config?.normalize === "function") {
      return config.normalize(value);
    }
    return coerce(value, config?.type);
  }

  function ensureViewportObserver() {
    if (viewportObserver || typeof IntersectionObserver === "undefined") return;
    viewportObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const comp = entry.target;
        if (!comp || comp.hasAttribute("d-no-optimize")) continue;
        if (!entry.isIntersecting) {
          comp.setAttribute("d-offscreen", "");
          if (typeof comp.offscreen === "function") comp.offscreen();
        } else {
          comp.removeAttribute("d-offscreen");
          if (typeof comp.onscreen === "function") comp.onscreen();
        }
      }
    }, { rootMargin: "100px" });
  }

  function setupDelegator(type) {
    if (globalDelegates.has(type)) return;
    globalDelegates.set(type, new WeakMap());
    document.addEventListener(type, (e) => {
      const typeMap = globalDelegates.get(e.type);
      if (!typeMap) return;

      const path = e.composedPath ? e.composedPath() : [];
      let current = path.length > 0 ? path[0] : e.target;
      let i = 0;

      while (current && current !== document) {
        const handlers = typeMap.get(current);
        if (handlers) {
          for (const handler of handlers) handler.call(current, e);
        }
        if (e.cancelBubble) break;
        current = path.length > 0 ? path[++i] : current.parentNode;
      }
    }, { capture: ["focus", "blur", "focusin", "focusout"].includes(type) });
  }

  function notifyDebugbar() {
    if (typeof __DF_DEBUG__ !== "undefined" && !__DF_DEBUG__) return;
    if (typeof window === "undefined" || typeof window.dispatchEvent !== "function" || typeof CustomEvent !== "function") return;
    if (debugbarPending) return;
    debugbarPending = true;
    queueMicrotask(() => {
      debugbarPending = false;
      window.dispatchEvent(new CustomEvent("d-component:updated"));
    });
  }

  function removeAttrSilently(el, st, attr) {
    st.isSyncingAttr = true;
    try {
      el.removeAttribute(attr);
    } finally {
      st.isSyncingAttr = false;
    }
  }

  function syncAttr(el, st, name, value, config) {
    const attr = (config.attribute || name).toLowerCase();
    const type = config.type || "string";

    st.isSyncingAttr = true;
    try {
      if (type === "boolean") {
        if (value) {
          if (el.getAttribute(attr) !== "") el.setAttribute(attr, "");
        } else if (el.hasAttribute(attr)) {
          el.removeAttribute(attr);
        }
        return;
      }

      if (value == null || (config.omitEmpty && !value) || dComponent.isFileValue(value)) {
        if (el.hasAttribute(attr)) el.removeAttribute(attr);
        return;
      }

      let str = value;
      if (type === "object" || type === "array" || typeof value === "object") {
        try { str = JSON.stringify(value); } catch { str = String(value); }
      }
      const next = String(str);
      if (el.getAttribute(attr) !== next) el.setAttribute(attr, next);
    } finally {
      st.isSyncingAttr = false;
    }
  }

  function flushPendingAttrWrites(el, st) {
    if (!st.pendingAttrWrites?.size) return;
    for (const [n, { coerced, config }] of st.pendingAttrWrites) {
      syncAttr(el, st, n, coerced, config);
    }
    st.pendingAttrWrites.clear();
  }

  function replaceChildrenNodes(el, nodes = []) {
    if (typeof el.replaceChildren === "function") {
      el.replaceChildren(...nodes);
      return;
    }
    while (el.firstChild) el.removeChild(el.firstChild);
    for (const n of nodes) {
      if (n) el.appendChild(n);
    }
  }

  function cancelShake(el, st) {
    st.shakeSeq = (st.shakeSeq || 0) + 1;
    if (st.shakeRaf) {
      el.cancelAnimationFrame(st.shakeRaf);
      st.shakeRaf = null;
    }
    if (st.shakeTimer) {
      el.clearTimeout(st.shakeTimer);
      st.shakeTimer = null;
    }
  }

  function scheduleShakeFrame(el, st, fn) {
    const seq = st.shakeSeq || 0;
    const run = () => {
      if ((st.shakeSeq || 0) !== seq) return;
      fn();
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      return el.requestAnimationFrame(run);
    }
    queueMicrotask(run);
    return null;
  }

  function ensureErrorElement(el, st, msg = "") {
    if (!st.errorEl || st.errorEl.parentNode !== el) {
      st.errorEl = document.createElement("div");
      st.errorEl.className = "error-message";
      st.errorEl.textContent = msg;
      st.errorEl.addEventListener("click", (e) => e.stopPropagation?.());
      el.appendChild(st.errorEl);
    } else if (st.errorEl.textContent !== msg) {
      st.errorEl.textContent = msg;
    }
    return st.errorEl;
  }

  function applyError(el, st, triggerHaptic = false) {
    const msg = el.error ? String(el.error).trim() : "";
    if (msg) {
      el.classList.add("error", "invalid");
      el.closest?.("d-form")?.invalidateErrorState?.();
      el.shake();
      if (triggerHaptic) dComponent.triggerHaptic("error", el);
      ensureErrorElement(el, st, msg);
      return;
    }
    cancelShake(el, st);
    if (el.classList.contains("shaking")) {
      st.shakeClearedInFrame = true;
      scheduleShakeFrame(el, st, () => { st.shakeClearedInFrame = false; });
    }
    el.classList.remove("error", "invalid", "shaking");
    if (st.errorEl) {
      st.errorEl.remove();
      st.errorEl = null;
    }
  }

  function notifyErrorSet(el, st, oldVal, triggerHaptic) {
    const onSet = classMeta.get(el.constructor)?.props?.error?.onSet;
    if (typeof onSet === "function") {
      onSet.call(el, el.error, oldVal);
      return;
    }
    applyError(el, st, Boolean(el.error) && triggerHaptic);
  }

  function applyInitialError(el, st) {
    if (!el.constructor.form || !el.error) {
      st.pendingErrorHaptic = false;
      return;
    }
    const fireHaptic = Boolean(st.pendingErrorHaptic);
    st.pendingErrorHaptic = false;
    st.skipHaptic = !fireHaptic;
    try {
      notifyErrorSet(el, st, "", fireHaptic);
    } finally {
      st.skipHaptic = false;
    }
  }

  function showErrorImpl(el, message = "", triggerHaptic = true) {
    const st = getState(el);
    const next = message ? String(message).trim() : "";
    st.skipHaptic = !triggerHaptic;
    try {
      if (!st.initialized) {
        st.pendingErrorHaptic = Boolean(next && triggerHaptic);
        if (el.error !== next) el.error = next;
        return;
      }
      if (el.error === next) {
        notifyErrorSet(el, st, el.error, triggerHaptic);
        return;
      }
      el.error = next;
    } finally {
      st.skipHaptic = false;
    }
  }

  function clearErrorImpl(el) {
    const st = getState(el);
    st.pendingErrorHaptic = false;
    if (!dComponent.hasErrorState(el)) return;
    const onClear = classMeta.get(el.constructor)?.props?.error?.onClear;
    if (typeof onClear === "function") onClear.call(el, el.error);
    if (el.error === "") {
      if (el.hasAttribute("error")) removeAttrSilently(el, st, "error");
      applyError(el, st, false);
      return;
    }
    el.error = "";
  }

  function appendFormEntry(fd, fieldName, v) {
    if (typeof File !== "undefined" && v instanceof File) {
      fd.append(fieldName, v);
      return true;
    }
    const isFileList = typeof FileList !== "undefined" && v instanceof FileList;
    if (isFileList || Array.isArray(v)) {
      const hasFile = typeof File !== "undefined";
      const items = isFileList ? Array.from(v) : v;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        fd.append(fieldName, (hasFile && item instanceof File) ? item : String(item));
      }
      return true;
    }
    return false;
  }

  function isEmptyFormValue(config, v) {
    return Boolean(config?.formOmitEmpty && (v == null || v === "" || (Array.isArray(v) && v.length === 0)));
  }

  function syncSingleFormProp(el, st, prop, config, elName) {
    const v = st.props[prop];
    if (isEmptyFormValue(config, v)) {
      el.setFormValue(null);
      return;
    }
    if (typeof File !== "undefined" && v instanceof File) {
      el.setFormValue(v);
      return;
    }
    const isFileList = typeof FileList !== "undefined" && v instanceof FileList;
    if (isFileList || Array.isArray(v)) {
      if (!elName || (Array.isArray(v) && v.length === 0)) {
        el.setFormValue(null);
        return;
      }
      const fd = new FormData();
      appendFormEntry(fd, elName, v);
      el.setFormValue(fd);
      return;
    }
    el.setFormValue(v != null ? String(v) : null);
  }

  function defaultSyncForm(el, st) {
    if (!st.internals) return;
    if (el.disabled) {
      el.setFormValue(null);
      return;
    }
    const meta = classMeta.get(el.constructor);
    const props = meta?.props || el.constructor.props || {};
    const formProps = meta?.formProps || [];
    if (formProps.length === 0) return;

    const elName = el.name || el.getAttribute("name");
    if (formProps.length === 1) {
      const prop = formProps[0];
      syncSingleFormProp(el, st, prop, props[prop], elName);
      return;
    }

    const fd = new FormData();
    for (const name of formProps) {
      const v = st.props[name];
      if (isEmptyFormValue(props[name], v)) continue;
      const fieldName = elName || name;
      if (!appendFormEntry(fd, fieldName, v) && v != null) {
        fd.append(fieldName, String(v));
      }
    }
    el.setFormValue(fd);
  }

  function syncFormInternal(el, st) {
    if (typeof el.syncForm === "function" && el.syncForm !== dComponent.prototype.syncForm) {
      el.syncForm();
      if (st.updatePending || st.mounting) st.formSynced = true;
      return;
    }
    defaultSyncForm(el, st);
  }

  function readAttributes(el, st) {
    const meta = classMeta.get(el.constructor);
    const props = meta?.props || el.constructor.props || {};
    const entries = meta?.propEntries || Object.entries(props);
    for (const [name, config] of entries) {
      if (name === "id" && meta?.useNativeId) continue;
      if (st.jsSetProps?.has(name) || st.coercedAttrs?.has(name)) continue;
      const attr = (config.attribute || name).toLowerCase();
      if (!el.hasAttribute(attr)) continue;
      const raw = el.getAttribute(attr);
      const val = normalizeProp(raw, config);
      st.props[name] = val;
      if (config.omitEmpty && !val) {
        removeAttrSilently(el, st, attr);
      }
    }
  }

  function resolveStatePath(el, dotted) {
    let cur = el.state;
    for (const part of dotted.split(".")) {
      if (cur === null || cur === undefined) return cur;
      cur = cur[part];
    }
    return cur;
  }

  function runSingleEffect(el, eff) {
    let changed = false;
    if (eff.getDeps) {
      const deps = eff.getDeps();
      changed = !eff.last || eff.last.length !== deps.length || deps.some((d, i) => d !== eff.last[i]);
      if (changed) eff.last = [...deps];
    } else if (!eff.autoDeps || eff.autoDeps.size === 0) {
      changed = true;
    } else {
      isCheckingDeps = true;
      try {
        for (const [key, oldVal] of eff.autoDeps.entries()) {
          const currentVal = key.startsWith("state:") ? resolveStatePath(el, key.slice(6)) : el[key];
          if (currentVal !== oldVal) {
            changed = true;
            break;
          }
        }
      } finally {
        isCheckingDeps = false;
      }
    }

    if (!changed) return;
    // capture and clear before invoking so a throwing callback never runs the same cleanup twice
    const cleanup = eff.cleanup;
    eff.cleanup = null;
    if (typeof cleanup === "function") cleanup();
    if (!eff.getDeps) {
      eff.autoDeps.clear();
      activeEffect = eff;
      activeComponent = el;
    }

    try {
      eff.cleanup = eff.callback();
    } finally {
      if (!eff.getDeps) {
        activeEffect = null;
        activeComponent = null;
      }
    }
  }

  function runEffects(el, st) {
    if (!st.effects?.length) return;
    for (const eff of st.effects) {
      try {
        runSingleEffect(el, eff);
      } catch (err) {
        console.error(`[component] Effect error in <${el.tagName.toLowerCase()}>:`, err);
      }
    }
  }

  function schedulePostConnectFlush(el, st, syncFormNow = false) {
    const hasRender = el.render !== dComponent.prototype.render;
    if (hasRender || st.effects?.length > 0) {
      if (syncFormNow && !st.formSynced) syncFormInternal(el, st);
      el.update(hasRender);
      return;
    }
    if (!st.formSynced) syncFormInternal(el, st);
    st.formSynced = false;
    notifyDebugbar();
  }

  function performMount(el, syncFormNow = false) {
    const st = getState(el);
    st.originalChildren = Array.from(el.childNodes).map(n => n.cloneNode(true));
    st.originalHTML = null;
    st.mounting = true;

    let mountFailed = false;
    try {
      if (typeof el.template === "function") {
        try {
          const res = el.template();
          if (typeof res === "string") {
            el.setChildren(dComponent.fragment(res));
          } else if (res instanceof Node) {
            el.setChildren(res);
          }
        } catch (err) {
          mountFailed = true;
          console.error(`[component] template error in <${el.tagName.toLowerCase()}>:`, err);
        }
      }

      if (!mountFailed && typeof el.mount === "function") {
        try {
          el.mount();
        } catch (err) {
          mountFailed = true;
          console.error(`[component] mount error in <${el.tagName.toLowerCase()}>:`, err);
        }
      }

      if (!mountFailed) applyInitialError(el, st);

      st.jsSetProps = null;
      st.coercedAttrs = null;
      st.initialized = true;
      if (!mountFailed) {
        if (typeof el.connected === "function" && el.isConnected) {
          try {
            el.connected();
          } catch (err) {
            console.error(`[component] connected error in <${el.tagName.toLowerCase()}>:`, err);
          }
        }
        schedulePostConnectFlush(el, st, syncFormNow);
      }
    } finally {
      st.mounting = false;
    }
  }

  function scheduleMount(comp) {
    pendingMounts.add(comp);
    if (mountFlushScheduled) return;
    mountFlushScheduled = true;

    const flush = () => {
      mountFlushScheduled = false;
      let maxPasses = 50;
      while (pendingMounts.size > 0 && maxPasses-- > 0) {
        const batch = Array.from(pendingMounts);
        pendingMounts.clear();

        for (const el of batch) {
          const st = elementState.get(el);
          if (!el.isConnected || st?.initialized) continue;
          performMount(el);
        }
      }
    };

    if (typeof requestAnimationFrame !== "undefined") {
      requestAnimationFrame(flush);
    } else {
      queueMicrotask(flush);
    }
  }

  function flushUpdates() {
    updateFlushScheduled = false;
    const batch = Array.from(pendingUpdates);
    pendingUpdates.clear();

    for (const el of batch) {
      if (!el.isConnected) continue;
      flushPendingAttrWrites(el, getState(el));
    }

    let flushed = false;
    for (const el of batch) {
      const st = getState(el);
      st.updatePending = false;
      if (!el.isConnected || !st.initialized || !st.needsRender) continue;
      st.needsRender = false;
      flushed = true;

      if (st.renderListeners?.size) {
        st.renderListeners.forEach(off => off());
        st.renderListeners.clear();
      }

      st.isRendering = true;
      try {
        if (typeof el.render === "function") el.render();
      } catch (err) {
        if (typeof __DF_DEBUG__ !== "undefined" && __DF_DEBUG__) {
          console.error(`[component] Render error in <${el.tagName.toLowerCase()}>:`, err);
        }
      } finally {
        st.isRendering = false;
      }
    }

    for (const el of batch) {
      const st = getState(el);
      if (!el.isConnected || !st.initialized) continue;
      flushed = true;
      runEffects(el, st);
      if (st.refsCache) st.refsCache = null;
      if (!st.formSynced) syncFormInternal(el, st);
      st.formSynced = false;
    }

    if (flushed) notifyDebugbar();
  }

  function scheduleUpdate(comp) {
    pendingUpdates.add(comp);
    if (updateFlushScheduled) return;
    updateFlushScheduled = true;
    queueMicrotask(flushUpdates);
  }

  function notifyProp(el, st, name, config, old, coerced, scheduleUpdates = true) {
    if (scheduleUpdates) {
      const hasCustomRender = el.render !== dComponent.prototype.render;
      if (!config.skipRender && hasCustomRender) {
        el.update(true);
      } else if (st.effects?.length > 0) {
        el.update(false);
      }
    }
    st.isProgrammaticUpdate = true;
    try {
      if (typeof config.onSet === "function") {
        config.onSet.call(el, coerced, old);
      } else if (typeof el.onPropChanged === "function") {
        el.onPropChanged(name, old, coerced);
      }
    } catch (err) {
      console.error(`[component] onPropChanged error in <${el.tagName.toLowerCase()}>:`, err);
    } finally {
      st.isProgrammaticUpdate = false;
    }
  }

  function setPropInternal(el, name, attr, config, v) {
    const st = getState(el);
    const coerced = normalizeProp(v, config);
    const old = st.props[name];
    if (old === coerced) {
      if (config.omitEmpty && !coerced && el.hasAttribute(attr)) {
        removeAttrSilently(el, st, attr);
      } else if (v != null && config.syncAttr && config.type !== "boolean" && coerced != null && (!config.omitEmpty || coerced) && !el.hasAttribute(attr)) {
        syncAttr(el, st, name, coerced, config);
      }
      if (!st.initialized && v != null) {
        (st.jsSetProps ??= new Set()).add(name);
      }
      return;
    }
    st.props[name] = coerced;
    let formSyncedNow = false;
    if (config.form || ((name === "disabled" || name === "name") && st.internals)) {
      syncFormInternal(el, st);
      formSyncedNow = true;
    }

    if (!st.initialized) (st.jsSetProps ??= new Set()).add(name);
    if (config.syncAttr) syncAttr(el, st, name, coerced, config);
    if (!st.initialized) return;

    const hasCustomRender = el.render !== dComponent.prototype.render;
    if (!config.skipRender && hasCustomRender) {
      el.update(true);
    } else if (st.effects?.length > 0) {
      el.update(false);
    }
    if (formSyncedNow) {
      st.formSynced = Boolean(st.updatePending);
    }

    notifyProp(el, st, name, config, old, coerced, false);
  }

  function findInheritedDescriptor(proto, name) {
    let cur = proto;
    while (cur && cur !== Object.prototype) {
      const desc = Object.getOwnPropertyDescriptor(cur, name);
      if (desc) return desc;
      cur = Object.getPrototypeOf(cur);
    }
    return null;
  }

  function buildProps(klass) {
    const rawProps = klass.props || {};
    let props = rawProps;
    if (klass.form || klass.interactive) {
      props = {
        ...props,
        disabled: { type: "boolean", default: false, syncAttr: true, skipRender: true, ...rawProps.disabled },
        haptic: { type: "string", default: "", syncAttr: true, omitEmpty: true, skipRender: true, ...rawProps.haptic }
      };
    }
    if (rawProps.name && rawProps.name.syncAttr === undefined) {
      if (props === rawProps) props = { ...rawProps };
      props.name = { syncAttr: true, omitEmpty: true, ...rawProps.name };
    }
    if (!klass.form) return props;

    const userError = rawProps.error || {};
    const userErrorOnSet = wrappedErrorHandlers.has(userError)
      ? wrappedErrorHandlers.get(userError)
      : (typeof userError.onSet === "function" ? userError.onSet : null);
    const userErrorOnClear = typeof userError.onClear === "function" ? userError.onClear : null;
    const errorConfig = {
      type: "string",
      default: "",
      syncAttr: true,
      omitEmpty: true,
      skipRender: true,
      normalize: v => (v == null ? "" : String(v).trim()),
      ...userError,
      onSet(val, old) {
        const st = getState(this);
        applyError(this, st, Boolean(val) && !st.skipHaptic);
        if (userErrorOnSet) userErrorOnSet.call(this, val, old);
      },
      onClear: userErrorOnClear
    };
    wrappedErrorHandlers.set(errorConfig, userErrorOnSet);
    return {
      ...props,
      error: errorConfig
    };
  }

  function definePropAccessor(klass, name, attr, config, nativeIdDesc = null) {
    if (name === "id" && nativeIdDesc && typeof nativeIdDesc.get === "function" && typeof nativeIdDesc.set === "function") {
      Object.defineProperty(klass.prototype, "id", {
        get() {
          const ret = nativeIdDesc.get.call(this);
          if (activeEffect && activeComponent === this && !isCheckingDeps) {
            activeEffect.autoDeps.set("id", ret);
          }
          return ret;
        },
        set(v) {
          const st = getState(this);
          const old = nativeIdDesc.get.call(this);
          const next = String(v ?? "");
          st.handlingIdProp = true;
          st.idAttrNotified = false;
          try {
            nativeIdDesc.set.call(this, next);
          } finally {
            st.handlingIdProp = false;
          }
          const notified = st.idAttrNotified;
          st.idAttrNotified = false;
          if (!notified && st.initialized && old !== next) {
            notifyProp(this, st, "id", config, old, next);
          }
        },
        configurable: true,
        enumerable: true
      });
      return;
    }

    Object.defineProperty(klass.prototype, name, {
      get() {
        const st = getState(this);
        const val = st.props[name];
        const ret = val !== undefined ? val : (config.default ?? null);
        if (activeEffect && activeComponent === this && !isCheckingDeps) {
          activeEffect.autoDeps.set(name, ret);
        }
        return ret;
      },
      set(v) {
        setPropInternal(this, name, attr, config, v);
      },
      configurable: true,
      enumerable: true
    });
  }

  function showErrorMethod(message = "", triggerHaptic = true) {
    return showErrorImpl(this, message, triggerHaptic);
  }

  function clearErrorMethod() {
    return clearErrorImpl(this);
  }

  class dComponent extends HTMLElement {
    static get observedAttributes() {
      const props = classMeta.get(this)?.props || this.props || {};
      const attrs = Object.keys(props).map(k => (props[k].attribute || k).toLowerCase());
      if (!attrs.includes("locale")) attrs.push("locale");
      return attrs;
    }

    constructor() {
      super();
      const st = createState();
      elementState.set(this, st);

      const ctor = this.constructor;
      if (ctor.form) st.internals = this.attachInternals();

      const meta = classMeta.get(ctor);
      const props = meta?.props || ctor.props || {};
      const entries = meta?.propEntries || Object.entries(props);
      for (const [name, config] of entries) {
        if (name === "id" && meta?.useNativeId) continue;

        const def = config.default;
        let initial = def === undefined ? null : (def !== null && typeof def === "object" ? cloneDefault(def) : def);
        if (Object.prototype.hasOwnProperty.call(this, name)) {
          initial = normalizeProp(this[name], config);
          delete this[name];
          (st.jsSetProps ??= new Set()).add(name);
          if (config.syncAttr) {
            if (!st.pendingAttrWrites) st.pendingAttrWrites = new Map();
            st.pendingAttrWrites.set(name, { coerced: initial, config });
          }
        }
        st.props[name] = initial;
      }
    }

    static registerTranslations(tag, translations) {
      if (!tag || !translations || typeof translations !== "object") return;
      const fullTag = tag.toLowerCase();
      for (const [loc, dict] of Object.entries(translations)) {
        if (!componentTranslations[loc]) componentTranslations[loc] = {};
        componentTranslations[loc][fullTag] = Object.assign({}, dict, componentTranslations[loc][fullTag]);
      }
    }

    static setTranslations(locale, dict) {
      if (!locale || typeof dict !== "object") return;
      if (!userTranslations[locale]) userTranslations[locale] = {};
      const merge = (target, src) => {
        for (const k of Object.keys(src)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
          if (src[k] && typeof src[k] === "object" && !Array.isArray(src[k])) {
            if (!target[k] || typeof target[k] !== "object") target[k] = {};
            merge(target[k], src[k]);
          } else {
            target[k] = src[k];
          }
        }
      };
      merge(userTranslations[locale], dict);

      if (locale === dComponent.getLocale()) {
        notifyLocaleChanged(locale);
      }
    }

    static setLocale(locale) {
      if (!locale || typeof locale !== "string") return;
      activeLocale = locale;
      if (typeof document !== "undefined" && document.documentElement) {
        document.documentElement.lang = locale;
      }
      notifyLocaleChanged(locale);
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("d-locale-change", { detail: { locale } }));
      }
    }

    static getLocale() {
      if (activeLocale) return activeLocale;
      if (typeof document !== "undefined" && document.documentElement && document.documentElement.lang) {
        return document.documentElement.lang;
      }
      if (typeof navigator !== "undefined" && navigator.language) {
        return navigator.language;
      }
      return "en-US";
    }

    static t(key, paramsOrFallback = null, fallback = null, locale = null) {
      const hasParamObj = paramsOrFallback && typeof paramsOrFallback === "object" && !Array.isArray(paramsOrFallback);
      const params = hasParamObj ? paramsOrFallback : null;
      const fallbackStr = typeof paramsOrFallback === "string" ? paramsOrFallback : (typeof fallback === "string" ? fallback : null);
      const loc = typeof fallback === "string" && !locale && hasParamObj ? null : (locale || dComponent.getLocale());
      return translate(loc || dComponent.getLocale(), "", key, params, fallbackStr);
    }

    static instances = new Set();

    static get isMac() {
      if (macCached === null) {
        if (typeof navigator === "undefined") return false;
        const plat = navigator.userAgentData?.platform || navigator.platform || "";
        macCached = /mac|iphone|ipad|ipod/i.test(plat);
      }
      return macCached;
    }

    static walkFormControls(scope, callback, extraTags = null) {
      if (!scope || typeof callback !== "function") return;
      const extraSet = extraTags instanceof Set
        ? extraTags
        : (Array.isArray(extraTags) && extraTags.length > 0 ? new Set(extraTags.map(t => String(t).toLowerCase())) : null);
      const scopeTag = scope.tagName ? scope.tagName.toLowerCase() : "";
      const children = scope.children;
      if (!children || children.length === 0) return;
      const stack = [];
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
      while (stack.length > 0) {
        const el = stack.pop();
        const tag = el.tagName ? el.tagName.toLowerCase() : "";
        if (tag === "d-form" || (tag === "form" && (scopeTag !== "d-form" || (el.parentElement !== scope && el !== scope.form)))) continue;
        const isComposite = Boolean(el.constructor?.form || el.constructor?.interactive || formTags.has(tag) || controlTags.has(tag));
        const isNative = tag === "input" || tag === "textarea" || tag === "select" || tag === "button";
        if (isComposite || isNative) {
          callback(el);
          continue;
        }
        if (extraSet && extraSet.has(tag)) callback(el);
        const elChildren = el.children;
        if (!elChildren || elChildren.length === 0) continue;
        for (let i = elChildren.length - 1; i >= 0; i--) stack.push(elChildren[i]);
      }
    }

    static isFileValue(value) {
      if (typeof File !== "undefined" && value instanceof File) return true;
      if (typeof FileList !== "undefined" && value instanceof FileList) return true;
      return Array.isArray(value) && typeof File !== "undefined" && value.some(item => item instanceof File);
    }

    static setControlDisabled(el, disabled) {
      if (!el) return;
      el.disabled = disabled;
      if (!el.constructor?.form && !el.constructor?.interactive && typeof el.reflectAttribute !== "function") return;
      if (Boolean(el.hasAttribute?.("disabled")) === disabled) return;
      if (typeof el.reflectAttribute === "function") {
        el.reflectAttribute("disabled", disabled);
      } else if (disabled) {
        el.setAttribute?.("disabled", "");
      } else {
        el.removeAttribute?.("disabled");
      }
    }

    static canDisableControl(el, includeTaggedProp = false) {
      if (!el) return false;
      const ctor = el.constructor;
      if (typeof ctor?.canDisable === "function" && !ctor.canDisable(el)) return false;
      const hasDisabledProp = Boolean(ctor?.props && "disabled" in ctor.props);
      const isControlComp = Boolean((ctor?.form || ctor?.interactive || includeTaggedProp) && hasDisabledProp);
      const isNative = el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.tagName === "BUTTON";
      return isControlComp || isNative;
    }

    static hasErrorState(el) {
      if (!el) return false;
      const st = elementState.get(el);
      return Boolean(el.error || st?.errorEl || el.hasAttribute?.("error") || el.classList?.contains("error") || el.classList?.contains("invalid") || el.classList?.contains("shaking"));
    }

    static escapeSelector(value) {
      const str = String(value ?? "");
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
        return CSS.escape(str);
      }
      return str.replace(/["\\]/g, "\\$&");
    }

    static triggerHaptic(type, target = null) {
      const fn = (typeof window !== "undefined" && typeof window.haptic === "function")
        ? window.haptic
        : (typeof haptic === "function" ? haptic : null);
      if (fn) fn(type, target);
    }

    static isSafeHref(href) {
      const clean = String(href || "").trim();
      if (!clean) return false;
      const normalized = clean.replace(/[\u0000-\u001f\u007f-\u009f\s]/g, "");
      return !/^(javascript|data|vbscript):/i.test(normalized);
    }

    static sanitizeLinks(root) {
      if (!root) return;
      if (root.hasAttribute?.("href")) {
        const h = root.getAttribute("href");
        if (h && !dComponent.isSafeHref(h)) root.removeAttribute("href");
      }
      if (typeof root.querySelectorAll === "function") {
        const links = root.querySelectorAll("a, [href]");
        for (const l of links) {
          const h = l.getAttribute("href");
          if (h && !dComponent.isSafeHref(h)) l.removeAttribute("href");
        }
      }
    }

    static fragment(html) {
      if (typeof html !== "string") return html;
      let tmpl = fragmentCache.get(html);
      if (!tmpl) {
        if (fragmentCache.size >= 200) {
          const firstKey = fragmentCache.keys().next().value;
          fragmentCache.delete(firstKey);
        }
        tmpl = document.createElement("template");
        tmpl.innerHTML = html;
        // cached templates are cloned into the live tree so unsafe hrefs are stripped once at parse time
        if (tmpl.content) dComponent.sanitizeLinks(tmpl.content);
        fragmentCache.set(html, tmpl);
      } else {
        fragmentCache.delete(html);
        fragmentCache.set(html, tmpl);
      }
      if (tmpl.content && typeof tmpl.content.cloneNode === "function") {
        return tmpl.content.cloneNode(true);
      }
      if (typeof document.createDocumentFragment === "function") {
        const frag = document.createDocumentFragment();
        const children = Array.from(tmpl.childNodes || tmpl.children || []);
        for (const child of children) {
          if (child && typeof child.cloneNode === "function") {
            frag.appendChild(child.cloneNode(true));
          }
        }
        return frag;
      }
      return typeof tmpl.cloneNode === "function" ? tmpl.cloneNode(true) : tmpl;
    }

    static appendMany(target, ...nodes) {
      if (!target) return;
      const flat = nodes.flat(Infinity).filter(Boolean);
      if (flat.length === 0) return;
      const frag = document.createDocumentFragment();
      for (const node of flat) {
        if (typeof node === "string") {
          frag.appendChild(dComponent.fragment(node));
        } else if (node instanceof Node) {
          frag.appendChild(node);
        }
      }
      target.appendChild(frag);
    }

    setChildren(content) {
      const st = getState(this);
      const preserveError = Boolean(st.errorEl && st.errorEl.parentNode === this && this.constructor.form);
      if (!preserveError && content instanceof Node && content.nodeType !== 11) {
        if (this.childNodes.length === 1 && this.childNodes[0] === content) return;
        dComponent.sanitizeLinks(content);
        replaceChildrenNodes(this, [content]);
        return;
      }
      const nodes = [];
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c) nodes.push(typeof c === "string" ? dComponent.fragment(c) : c);
        }
      } else if (content) {
        const node = typeof content === "string" ? dComponent.fragment(content) : content;
        if (node) nodes.push(node);
      }
      if (preserveError) nodes.push(st.errorEl);
      if (nodes.length === 0) {
        if (this.childNodes.length > 0) replaceChildrenNodes(this);
        return;
      }
      for (const n of nodes) dComponent.sanitizeLinks(n);
      if (this.childNodes.length === nodes.length && nodes.every((n, i) => this.childNodes[i] === n)) {
        return;
      }
      replaceChildrenNodes(this, nodes);
    }

    static mountSync(el) {
      if (!el || typeof el.mountSync !== "function") return el;
      return el.mountSync();
    }

    mountSync() {
      const st = getState(this);
      if (st.initialized) return this;
      pendingMounts.delete(this);
      flushPendingAttrWrites(this, st);
      readAttributes(this, st);
      performMount(this, true);
      return this;
    }

    connectedCallback() {
      if (this.hasAttribute("d-morph-proxy") || (this.closest && this.closest("[d-morph-proxy]"))) return;
      const st = getState(this);
      if (st.disconnectTimeout) {
        clearTimeout(st.disconnectTimeout);
        st.disconnectTimeout = null;
      }
      dComponent.instances.add(this);
      flushPendingAttrWrites(this, st);
      if (!st.initialized) {
        readAttributes(this, st);
      }

      if (!this.hasAttribute("d-no-optimize") && (typeof this.offscreen === "function" || typeof this.onscreen === "function")) {
        ensureViewportObserver();
        if (viewportObserver) viewportObserver.observe(this);
      }

      if (!st.initialized) {
        scheduleMount(this);
        return;
      }
      if (typeof this.connected === "function") {
        try {
          this.connected();
        } catch (err) {
          console.error(`[component] connected error in <${this.tagName.toLowerCase()}>:`, err);
        }
      }
      schedulePostConnectFlush(this, st);
    }

    disconnectedCallback() {
      if (this.hasAttribute("d-morph-proxy") || (this.closest && this.closest("[d-morph-proxy]"))) return;
      if (viewportObserver) viewportObserver.unobserve(this);
      const st = getState(this);
      st.disconnectTimeout = setTimeout(() => {
        pendingMounts.delete(this);
        pendingUpdates.delete(this);
        dComponent.instances.delete(this);

        notifyDebugbar();

        st.timeouts?.forEach(id => clearTimeout(id));
        st.intervals?.forEach(id => clearInterval(id));
        st.rafs?.forEach(id => cancelAnimationFrame(id));
        st.shakeSeq = (st.shakeSeq || 0) + 1;
        st.shakeRaf = null;
        st.shakeTimer = null;
        st.shakeClearedInFrame = false;
        this.classList?.remove?.("shaking");
        st.domListeners?.forEach(off => off());
        st.renderListeners?.forEach(off => off());

        st.effects?.forEach(eff => {
          if (typeof eff.cleanup === "function") {
            try { eff.cleanup(); } catch {}
            eff.cleanup = null;
          }
          eff.last = null;
          if (eff.autoDeps) eff.autoDeps.clear();
        });

        st.timeouts?.clear();
        st.intervals?.clear();
        st.rafs?.clear();
        st.domListeners?.clear();
        st.renderListeners?.clear();
        st.listeners = null;
        st.originalChildren = null;
        st.originalHTML = null;
        st.refsCache = null;

        if (typeof this.destroy === "function") this.destroy();
      }, 0);
    }

    attributeChangedCallback(name, oldV, newV) {
      if (oldV === newV) return;
      const st = getState(this);
      if (st.isSyncingAttr) return;

      if (name === "locale") {
        const old = st.locale || "";
        st.locale = newV || "";
        if (st.initialized) {
          if (typeof this.onLocaleChanged === "function") this.onLocaleChanged(newV || "");
          if (typeof this.onPropChanged === "function") this.onPropChanged("locale", old, newV || "");
          this.update();
        }
        return;
      }

      const meta = classMeta.get(this.constructor);
      if (name === "id" && meta?.useNativeId) {
        if (st.handlingIdProp) st.idAttrNotified = true;
        if (st.initialized) {
          const config = (meta.props || this.constructor.props)?.id || { type: "string", default: "" };
          notifyProp(this, st, "id", config, oldV || "", newV || "");
        }
        return;
      }

      const propName = meta?.attrMap?.[name];
      if (!propName) return;
      if (!st.initialized) {
        const config = (meta.props || this.constructor.props)?.[propName];
        if (!config) return;
        const val = normalizeProp(newV, config);
        st.props[propName] = val;
        (st.coercedAttrs ??= new Set()).add(propName);
        if (config.omitEmpty && !val && this.hasAttribute(name)) {
          removeAttrSilently(this, st, name);
        }
        st.pendingAttrWrites?.delete(propName);
        st.jsSetProps?.delete(propName);
        return;
      }
      this[propName] = newV;
    }

    get locale() {
      return getState(this).locale || this.getAttribute("locale") || "";
    }

    set locale(val) {
      const st = getState(this);
      const old = st.locale || this.getAttribute("locale") || "";
      const coerced = val ? String(val) : "";
      if (old === coerced) return;
      st.locale = coerced;
      st.isSyncingAttr = true;
      try {
        if (coerced) {
          this.setAttribute("locale", coerced);
        } else {
          this.removeAttribute("locale");
        }
      } finally {
        st.isSyncingAttr = false;
      }
      if (st.initialized) {
        st.isProgrammaticUpdate = true;
        try {
          if (typeof this.onLocaleChanged === "function") this.onLocaleChanged(coerced);
          if (typeof this.onPropChanged === "function") this.onPropChanged("locale", old, coerced);
        } finally {
          st.isProgrammaticUpdate = false;
        }
        this.update();
      }
    }

    resolveLocale() {
      if (this.locale) return this.locale;
      let cur = this.parentElement || this.parentNode;
      while (cur && typeof cur.closest === "function") {
        const match = cur.closest("[lang], [locale]");
        if (!match) break;
        const loc = match.getAttribute("lang") || match.getAttribute("locale");
        if (loc) return loc;
        cur = match.parentElement || match.parentNode;
      }
      return dComponent.getLocale();
    }

    t(key, paramsOrFallback = null, fallback = null) {
      const hasParamObj = paramsOrFallback && typeof paramsOrFallback === "object" && !Array.isArray(paramsOrFallback);
      const params = hasParamObj ? paramsOrFallback : null;
      const fallbackStr = typeof paramsOrFallback === "string" ? paramsOrFallback : (fallback || null);

      const loc = this.resolveLocale();
      const ctor = this.constructor;
      const tag = (ctor.tag || this.tagName || "").toLowerCase();

      return translate(loc, tag, key, params, fallbackStr, ctor.translations);
    }

    get originalChildren() {
      return getState(this).originalChildren || [];
    }

    get originalHTML() {
      const st = getState(this);
      if (st.originalHTML === null) {
        let html = "";
        for (const node of this.originalChildren) {
          if (typeof node.outerHTML === "string") {
            html += node.outerHTML;
          } else if (typeof node.textContent === "string") {
            html += node.textContent;
          }
        }
        st.originalHTML = html;
      }
      return st.originalHTML || "";
    }

    cloneChildren() {
      const orig = getState(this).originalChildren;
      return orig ? orig.map(n => n.cloneNode(true)) : [];
    }

    wire(event, data = {}) {
      if (window.Socket && window.Socket.emit) {
        window.Socket.emit(event, data, this.id ? `#${this.id}` : null);
      } else {
        this.dispatchEvent(new CustomEvent("wire", { bubbles: true, detail: { event, data } }));
      }
    }

    get state() {
      const st = getState(this);
      if (st.stateProxy) return st.stateProxy;
      st.stateTarget = {};
      st.proxyCache = new WeakMap();
      const wrapValue = (value, path) => {
        if (value === null || typeof value !== "object") return value;
        const proto = Object.getPrototypeOf(value);
        if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return value;
        if (!Object.isExtensible(value)) return value;
        // cache per target and path so aliased values record effect deps under the path they were accessed through
        let byPath = st.proxyCache.get(value);
        if (!byPath) {
          byPath = new Map();
          st.proxyCache.set(value, byPath);
        }
        const cached = byPath.get(path);
        if (cached) return cached;
        return makeProxy(value, path);
      };
      const makeProxy = (target, path) => {
        const proxy = new Proxy(target, {
          get: (t, prop) => {
            const value = t[prop];
            let wrapped = value;
            if (value !== null && typeof value === "object") {
              wrapped = wrapValue(value, typeof prop === "string" ? (path ? `${path}.${prop}` : prop) : path);
            }
            if (typeof prop === "string" && activeEffect && activeComponent === this && !isCheckingDeps) {
              activeEffect.autoDeps.set(path ? `state:${path}.${prop}` : `state:${prop}`, wrapped);
            }
            return wrapped;
          },
          set: (t, prop, value) => {
            if (st.isRendering) {
              if (typeof __DF_DEBUG__ !== "undefined" && __DF_DEBUG__) {
                console.error(`[component] State mutation during render is prohibited (key '${prop}'). This causes infinite loops.`);
              }
              return true;
            }
            if (t[prop] !== value) {
              t[prop] = value;
              this.update(!st.skipProxyRender);
            }
            return true;
          },
          deleteProperty: (t, prop) => {
            if (st.isRendering) return true;
            if (prop in t) {
              delete t[prop];
              this.update(!st.skipProxyRender);
            }
            return true;
          }
        });
        let byPath = st.proxyCache.get(target);
        if (!byPath) {
          byPath = new Map();
          st.proxyCache.set(target, byPath);
        }
        // bound aliases per target so computed path strings cannot grow the cache without limit, entries rebuild lazily on next access after a clear
        if (byPath.size > 64) byPath.clear();
        byPath.set(path, proxy);
        return proxy;
      };
      st.stateProxy = makeProxy(st.stateTarget, "");
      return st.stateProxy;
    }

    set state(v) {
      const st = getState(this);
      if (st.isRendering) return;
      assignStateValue(this, st, v);
    }

    refs(selector) {
      const st = getState(this);
      st.refsCache ??= {};
      if (!st.refsCache[selector]) {
        st.refsCache[selector] = Array.from(this.querySelectorAll(selector));
      }
      return st.refsCache[selector];
    }

    setTimeout(fn, ms) {
      const st = getState(this);
      const id = window.setTimeout(() => {
        st.timeouts?.delete(id);
        fn();
      }, ms);
      (st.timeouts ??= new Set()).add(id);
      return id;
    }

    clearTimeout(id) {
      window.clearTimeout(id);
      getState(this).timeouts?.delete(id);
    }

    setInterval(fn, ms) {
      const id = window.setInterval(fn, ms);
      (getState(this).intervals ??= new Set()).add(id);
      return id;
    }

    clearInterval(id) {
      window.clearInterval(id);
      getState(this).intervals?.delete(id);
    }

    requestAnimationFrame(fn) {
      const st = getState(this);
      const id = window.requestAnimationFrame((t) => {
        st.rafs?.delete(id);
        fn(t);
      });
      (st.rafs ??= new Set()).add(id);
      return id;
    }

    cancelAnimationFrame(id) {
      window.cancelAnimationFrame(id);
      getState(this).rafs?.delete(id);
    }

    listen(target, type, handler, opts = {}) {
      const st = getState(this);
      const canDelegate = DELEGATED_EVENTS.has(type) && !opts.capture && !opts.once && typeof Node !== "undefined" && target instanceof Node && target !== window && target !== document;

      let off;
      if (canDelegate) {
        setupDelegator(type);
        const typeMap = globalDelegates.get(type);
        if (!typeMap.has(target)) typeMap.set(target, new Set());
        typeMap.get(target).add(handler);

        off = () => {
          const handlers = typeMap.get(target);
          if (handlers) {
            handlers.delete(handler);
            if (handlers.size === 0) typeMap.delete(target);
          }
        };
      } else {
        target.addEventListener(type, handler, opts);
        off = () => target.removeEventListener(type, handler, opts);
      }

      const wrappedOff = () => {
        off();
        st.domListeners?.delete(wrappedOff);
        st.renderListeners?.delete(wrappedOff);
      };

      wrappedOff.target = target;
      wrappedOff.type = type;
      wrappedOff.handler = handler;

      if (st.isRendering) {
        (st.renderListeners ??= new Set()).add(wrappedOff);
      } else {
        (st.domListeners ??= new Set()).add(wrappedOff);
      }
      return wrappedOff;
    }

    listenAll(targets, type, handler, opts) {
      const offs = [];
      targets.forEach(t => offs.push(this.listen(t, type, handler, opts)));
      const unlistenAll = () => offs.forEach(fn => fn && fn());
      unlistenAll.offs = offs;
      return unlistenAll;
    }

    unlisten(target, type, handler) {
      const st = getState(this);
      const remove = (set) => {
        if (!set) return false;
        for (const off of set) {
          if (off.target === target && off.type === type && off.handler === handler) {
            off();
            set.delete(off);
            return true;
          }
        }
        return false;
      };
      if (!remove(st.renderListeners)) {
        remove(st.domListeners);
      }
    }

    unlistenAll(targets, type, handler) {
      targets.forEach(t => this.unlisten(t, type, handler));
    }

    on(event, callback) {
      const st = getState(this);
      st.listeners ??= {};
      if (!st.listeners[event]) st.listeners[event] = [];
      st.listeners[event].push(callback);
      return () => this.off(event, callback);
    }

    off(event, callback) {
      const st = getState(this);
      if (st.listeners?.[event]) {
        st.listeners[event] = st.listeners[event].filter(cb => cb !== callback);
        if (st.listeners[event].length === 0) {
          delete st.listeners[event];
        }
      }
    }

    emit(event, ...args) {
      const st = getState(this);
      if (st.listeners?.[event]) {
        st.listeners[event].forEach(cb => cb(...args));
      }
      const detail = args.length === 1 ? args[0] : (args.length > 1 ? args : undefined);
      this.dispatchEvent(new CustomEvent(event, {
        detail,
        bubbles: true,
        composed: true
      }));
    }

    effect(callback, getDeps) {
      (getState(this).effects ??= []).push({ callback, getDeps, last: null, autoDeps: new Map(), cleanup: null });
    }

    update(needsRender = true) {
      const st = getState(this);
      if (!this.isConnected || !st.initialized) return;
      if (needsRender) st.needsRender = true;
      if (st.updatePending) return;
      st.updatePending = true;
      scheduleUpdate(this);
    }

    setState(updater, needsRender = true) {
      const st = getState(this);
      st.skipProxyRender = !needsRender;
      try {
        if (typeof updater === "function") {
          updater(this.state);
        } else {
          for (const k in updater) {
            this.state[k] = updater[k];
          }
        }
      } finally {
        st.skipProxyRender = false;
      }
    }

    get form() { return getState(this).internals?.form || null; }
    get isMounted() { return Boolean(getState(this).initialized); }
    get isProgrammaticUpdate() { return Boolean(getState(this).isProgrammaticUpdate); }

    shake() {
      const st = getState(this);
      cancelShake(this, st);
      const startShake = () => {
        st.shakeClearedInFrame = false;
        this.classList.add("shaking");
        st.shakeTimer = this.setTimeout(() => {
          this.classList.remove("shaking");
          st.shakeTimer = null;
        }, 500);
      };
      if (this.classList.contains("shaking")) {
        this.classList.remove("shaking");
        st.shakeRaf = scheduleShakeFrame(this, st, () => {
          st.shakeRaf = null;
          startShake();
        });
        return;
      }
      if (st.shakeClearedInFrame) {
        void this.offsetWidth;
      }
      startShake();
    }

    reflectAttribute(name, value) {
      const meta = classMeta.get(this.constructor);
      const props = meta?.props || this.constructor.props || {};
      const config = props[name] || { attribute: name, type: typeof value };
      const targetValue = value !== undefined ? value : this[name];
      syncAttr(this, getState(this), name, targetValue, config);
    }

    setFormValue(value) {
      const st = getState(this);
      if (!st.internals) return;
      st.internals.setFormValue(value);
      if (st.updatePending || st.mounting) st.formSynced = true;
    }

    syncForm() {
      defaultSyncForm(this, getState(this));
    }

    static define(klass) {
      if (!klass) klass = this;
      if (klass.translations) {
        dComponent.registerTranslations(klass.tag, klass.translations);
      }
      if (customElements.get(klass.tag)) return;

      if (klass.form) {
        Object.defineProperty(klass, "formAssociated", { value: true, configurable: true });
        formTags.add(klass.tag.toLowerCase());
        if (!Object.getOwnPropertyDescriptor(klass.prototype, "showError")) {
          klass.prototype.showError = showErrorMethod;
        }
        if (!Object.getOwnPropertyDescriptor(klass.prototype, "clearError")) {
          klass.prototype.clearError = clearErrorMethod;
        }
      } else if (klass.interactive) {
        controlTags.add(klass.tag.toLowerCase());
      }

      const props = buildProps(klass);
      const nativeIdDesc = props.id ? findInheritedDescriptor(Object.getPrototypeOf(klass.prototype), "id") : null;
      const meta = {
        useNativeId: Boolean(nativeIdDesc),
        attrMap: {},
        props,
        propEntries: Object.entries(props),
        formProps: []
      };
      classMeta.set(klass, meta);
      Object.defineProperty(klass, "props", {
        get() { return meta.props; },
        configurable: true
      });

      for (const [name, config] of meta.propEntries) {
        if (config.form) meta.formProps.push(name);
        const attr = (config.attribute || name).toLowerCase();
        meta.attrMap[attr] = name;
        if (name === "locale" || Object.getOwnPropertyDescriptor(klass.prototype, name)) continue;
        definePropAccessor(klass, name, attr, config, name === "id" ? nativeIdDesc : null);
      }

      customElements.define(klass.tag, klass);
    }

    render() { }
  }

  if ((typeof __DF_DEBUG__ === "undefined" || __DF_DEBUG__) && typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("d-component:inspect", (e) => {
      const detail = e?.detail;
      if (!detail || typeof detail !== "object") return;
      const comp = detail.comp;
      if (!comp || !elementState.has(comp)) return;
      const st = getState(comp);
      detail.meta = {
        uid: st.uid ?? (st.uid = String(++nextUid)),
        fxCount: st.effects?.length || 0,
        lsCount: (st.domListeners?.size || 0) + (st.renderListeners?.size || 0)
      };
    });
  }

  if (typeof window !== "undefined") window.dComponent = dComponent;
  return dComponent;
})();
