/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dForm extends dComponent {
  static get tag() { return "d-form"; }

  static get props() {
    return {
      action: { type: "string", default: "", syncAttr: true, omitEmpty: true, skipRender: true },
      method: { type: "string", default: "POST", syncAttr: true, skipRender: true },
      rules: {
        type: "string",
        default: "",
        syncAttr: true,
        omitEmpty: true,
        skipRender: true,
        normalize: v => (v && typeof v === "object" ? JSON.stringify(v) : (v == null ? "" : String(v)))
      },
      target: { type: "string", default: "", syncAttr: true, omitEmpty: true, skipRender: true },
      navigate: { type: "boolean", default: false, syncAttr: true, omitEmpty: true, skipRender: true },
      forceReload: {
        type: "string",
        default: null,
        attribute: "force-reload",
        syncAttr: true,
        skipRender: true,
        normalize: v => (v === false || v == null ? null : String(v))
      },
      callback: { type: "string", default: "", syncAttr: true, omitEmpty: true, skipRender: true },
      haptic: { type: "string", default: "", syncAttr: true, omitEmpty: true, skipRender: true }
    };
  }

  #formEl = null;
  #errorsClean = false;
  #submitCaptureBound = false;
  #submitToken = 0;
  #abortController = null;
  #submitting = false;
  #errorComps = null;
  #errorWrappers = null;
  #errorMsgs = null;
  #formDisabledNodes = null;
  #earlyIntentHandler = null;

  constructor() {
    super();
    this.submitHandler = this.submitHandler.bind(this);
    this.#earlyIntentHandler = this.#onEarlySubmitIntent.bind(this);
    this.#errorsClean = false;
  }

  get form() {
    return this.#formEl || this.#findOwnedForm() || null;
  }

  set form(val) {
    this.#formEl = val;
  }

  #debugError(err) {
    if (typeof __DF_DEBUG__ !== "undefined" && __DF_DEBUG__) console.error(err);
  }

  #clearErrorClasses(el) {
    if (typeof el.clearError === "function") el.clearError();
    else el.classList?.remove?.("error", "invalid", "shaking");
  }

  #ownsEarlyTarget(target) {
    const owner = target?.closest?.("d-form");
    if (owner) return owner === this;
    return typeof this.contains === "function" && this.contains(target);
  }

  #onEarlySubmitIntent(e) {
    if (this.#formEl || this.isMounted) return;
    const target = e?.target;
    if (!target) return;
    if (e.type === "keydown") {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (!this.#ownsEarlyTarget(target)) return;
      if (target.disabled || target.hasAttribute?.("disabled")) return;
      if (target.tagName === "INPUT") {
        const type = (target.getAttribute?.("type") || target.type || "").toLowerCase();
        const isButtonInput = type === "submit" || type === "button" || type === "reset" || type === "image";
        if (e.key === " " && !isButtonInput) return;
        this.mountSync();
        return;
      }
      if (target.tagName === "BUTTON") {
        this.mountSync();
      }
      return;
    }
    const btn = target.closest?.("button, input");
    if (!btn || !this.#ownsEarlyTarget(btn)) return;
    const type = (btn.getAttribute?.("type") || btn.type || "").toLowerCase();
    const isSubmit = btn.tagName === "INPUT" ? (type === "submit" || type === "image") : (!type || type === "submit");
    if (isSubmit) this.mountSync();
  }

  #bindSubmitCapture() {
    if (this.#submitCaptureBound) return;
    this.#submitCaptureBound = true;
    this.addEventListener("submit", this.submitHandler, true);
    this.addEventListener("pointerdown", this.#earlyIntentHandler, true);
    this.addEventListener("click", this.#earlyIntentHandler, true);
    this.addEventListener("keydown", this.#earlyIntentHandler, true);
  }

  #unbindSubmitCapture() {
    if (!this.#submitCaptureBound) return;
    this.removeEventListener("submit", this.submitHandler, true);
    this.removeEventListener("pointerdown", this.#earlyIntentHandler, true);
    this.removeEventListener("click", this.#earlyIntentHandler, true);
    this.removeEventListener("keydown", this.#earlyIntentHandler, true);
    this.#submitCaptureBound = false;
  }

  #findOwnedForm() {
    for (const child of this.children || []) {
      if ((child.tagName || "").toUpperCase() === "FORM") return child;
    }
    const queue = Array.from(this.children || []);
    while (queue.length > 0) {
      const node = queue.shift();
      const tag = (node.tagName || "").toUpperCase();
      if (tag === "D-FORM") continue;
      if (tag === "FORM") return node;
      if (node.children?.length) queue.push(...node.children);
    }
    return null;
  }

  #isSameOrigin(url) {
    const origin = window.location?.origin;
    if (!origin) return true;
    try {
      return new URL(url, window.location.href || origin).origin === origin;
    } catch {
      return false;
    }
  }

  #ensureForm() {
    let form = this.#findOwnedForm();
    if (!form) {
      form = document.createElement("form");
      form.setAttribute("method", this.getAttribute("method") || this.method || "POST");
      form.setAttribute("action", this.getAttribute("action") || this.action || "");
      form.setAttribute("data-dform-wrap", "");
      this.appendChild(form);
      const useMoveBefore = this.isConnected && typeof form.moveBefore === "function";
      while (this.firstChild && this.firstChild !== form) {
        const node = this.firstChild;
        if (useMoveBefore && node.nodeType === 1) form.moveBefore(node, null);
        else form.appendChild(node);
      }
    } else {
      if (!form.hasAttribute("method")) {
        form.setAttribute("method", this.getAttribute("method") || this.method || "POST");
      }
      if (!form.hasAttribute("action")) {
        const action = this.getAttribute("action") || this.action;
        if (action) form.setAttribute("action", action);
      }
    }
    this.#formEl = form;
    return form;
  }

  mount() {
    this.#ensureForm();
  }

  connectedCallback() {
    super.connectedCallback();
    if (this.hasAttribute("d-morph-proxy") || this.closest?.("[d-morph-proxy]")) return;
    this.#bindSubmitCapture();
  }

  connected() {
    if (!this.#formEl) this.#ensureForm();
  }

  destroy() {
    this.#unbindSubmitCapture();
    this.#submitToken = (this.#submitToken || 0) + 1;
    this.#abortController?.abort?.();
    this.#abortController = null;
    this.#submitting = false;
    this.#errorsClean = false;
    this.setDisabled(false);
    this.#errorComps?.clear();
    this.#errorWrappers?.clear();
    this.#errorMsgs?.clear();
    this.#formDisabledNodes?.clear();
  }

  onPropChanged(name) {
    if (!this.form) return;
    if (name === "action") {
      if (this.action) this.form.setAttribute("action", this.action);
      else this.form.removeAttribute("action");
    } else if (name === "method") {
      this.form.setAttribute("method", this.method || "POST");
    }
  }

  #shouldReload(isSuccess) {
    const fr = this.hasAttribute("force-reload") ? this.getAttribute("force-reload") : this.forceReload;
    if (fr === null || fr === undefined || fr === "false") return false;
    if (fr === "all" || fr === "true" || fr === "") return true;
    if (fr === "success" && isSuccess) return true;
    if (fr === "error" && !isSuccess) return true;
    return false;
  }

  #finishResponse(responseData, isError = false) {
    if (!isError) {
      const callbackName = this.callback || this.getAttribute("callback");
      if (callbackName && typeof window[callbackName] === "function") {
        window[callbackName](responseData, this);
      }
    }
    this.emit(isError ? "d-error" : "d-success", responseData);
    this.emit("d-response", responseData);
  }

  async #handleJsonResponse(res, responseData) {
    if (responseData.redirect) {
      if (responseData.force || res.headers.get("X-Redirect-Force")) {
        window.location.href = responseData.redirect;
      } else {
        await window.dSPA.navigate(responseData.redirect, { addToHistory: true });
      }
      return;
    }

    if (responseData.errors || (!res.ok && (responseData.error || responseData.message))) {
      if (this.#shouldReload(false)) {
        window.location.reload();
        return;
      }
      let errMap = responseData.errors;
      if (!errMap || typeof errMap !== "object") {
        const singleErr = responseData.error || responseData.message;
        errMap = singleErr ? { _global: singleErr } : {};
      }
      this.showErrors(errMap);
      this.#finishResponse(responseData, true);
      return;
    }

    if (!res.ok) {
      if (this.#shouldReload(false)) {
        window.location.reload();
        return;
      }
      this.#finishResponse(responseData, true);
      return;
    }

    if (this.#shouldReload(true)) {
      window.location.reload();
      return;
    }

    this.#finishResponse(responseData, false);
  }

  async #handleHtmlResponse(res, action, isSuccess, isStale = null) {
    if (res.status >= 500) {
      try {
        const html = await res.text();
        if (isStale?.()) return;
        if (typeof window.dSPA?.onServerError === "function" && window.dSPA.onServerError(html, action, {})) {
          return;
        }
        // last resort server error page replacement tears down the document without SPA cleanup so scopes and listeners are orphaned by design
        window.document.open();
        window.document.write(html);
        window.document.close();
        return;
      } catch (e) {
        if (isStale?.() || e?.name === "AbortError") return;
        this.#debugError(e);
        this.emit("d-error", { status: res.status, error: "server error" });
        return;
      }
    }

    const responseData = await res.text();
    if (isStale?.()) return;

    if (this.#shouldReload(isSuccess)) {
      window.location.reload();
      return;
    }

    const defaultTargets = window.dSPA?.getDefaultTargets?.() || ["#spa-container", "main", "body"];
    const fallbackTargets = defaultTargets.length > 0 ? defaultTargets : ["body"];
    if (res.redirected) {
      if (typeof window.dSPA?.swap === "function") {
        const doc = new DOMParser().parseFromString(responseData, "text/html");
        await window.dSPA.swap(doc, res.url, { targets: fallbackTargets, srcTargets: fallbackTargets, resolveTargets: true, skipWaitTransition: true });
        try { window.dSPA.pushHistory?.(res.url); } catch (e) { window.location.href = res.url; }
        this.#finishResponse(responseData, !isSuccess);
        return;
      }
      await window.dSPA.navigate(res.url, { addToHistory: true });
      return;
    }

    const targetAttr = (this.target || this.getAttribute("target") || "").trim();
    const swapTargets = targetAttr || fallbackTargets;
    const doc = new DOMParser().parseFromString(responseData, "text/html");

    const rawNavigate = this.getAttribute("navigate");
    const hasNavigateAttr = rawNavigate !== null && rawNavigate.trim().toLowerCase() !== "false" && rawNavigate.trim() !== "0";
    if (this.navigate || hasNavigateAttr) {
      if (typeof window.dSPA?.swap === "function") {
        await window.dSPA.swap(doc, action, { targets: swapTargets, srcTargets: swapTargets, resolveTargets: !targetAttr, skipWaitTransition: true });
        try { window.dSPA.pushHistory?.(action); } catch (e) {}
      }
    } else if (typeof window.dSPA?.swap === "function") {
      await window.dSPA.swap(doc, action, { targets: swapTargets, srcTargets: swapTargets, resolveTargets: !targetAttr, raw: true });
    }
    this.#finishResponse(responseData, !isSuccess);
  }

  #collectFormEntries(formData) {
    const data = {};
    for (const [k, v] of formData.entries()) {
      if (Object.prototype.hasOwnProperty.call(data, k)) {
        if (Array.isArray(data[k])) data[k].push(v);
        else data[k] = [data[k], v];
      } else if (k === "__proto__") {
        Object.defineProperty(data, k, { value: v, enumerable: true, writable: true, configurable: true });
      } else {
        data[k] = v;
      }
    }
    return data;
  }

  #mountPendingControls(scope = this.form || this) {
    dComponent.walkFormControls(scope, el => {
      if (!el.isMounted && typeof el.mountSync === "function") {
        el.mountSync();
      }
    });
  }

  async submitHandler(e) {
    if (e?.target && typeof e.target.closest === "function") {
      if (e.target.closest("d-form") !== this) return;
      const ownedForm = this.#formEl || this.#findOwnedForm();
      const targetForm = e.target.tagName === "FORM" ? e.target : e.target.closest("form");
      if (targetForm && targetForm !== ownedForm && targetForm.parentElement !== this) return;
    }
    e.preventDefault();
    if (this.#submitting) return;
    const submitEvent = new Event("d-submit", { bubbles: true, cancelable: true });
    if (!this.dispatchEvent(submitEvent)) return;

    this.#submitting = true;
    const wasConnected = this.isConnected;
    const submitToken = (this.#submitToken = (this.#submitToken || 0) + 1);
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    this.#abortController = controller;
    const isStale = () => this.#submitToken !== submitToken || (wasConnected && !this.isConnected);

    this.clearErrors();

    let hasFile, formData, data, body, rulesAttr;
    try {
      this.#ensureForm();
      this.#mountPendingControls(this.form);
      formData = new FormData(this.form);
      data = this.#collectFormEntries(formData);
      const hasFileValue = Object.values(data).some(v => dComponent.isFileValue(v));
      hasFile = Boolean(this.form.querySelector('input[type="file"][name]')) || hasFileValue;
      body = hasFile ? formData : new URLSearchParams(formData);
      rulesAttr = this.rules || this.getAttribute("rules");
    } catch (err) {
      this.#debugError(err);
      this.#finishResponse({ error: err?.message || "submission failed" }, true);
      this.#submitting = false;
      return;
    }

    if (rulesAttr) {
      let validation;
      try {
        const rules = JSON.parse(rulesAttr);
        validation = this.validateFrontend(data, rules);
      } catch (err) {
        this.#debugError(err);
        this.#finishResponse({ error: err?.message || "invalid validation rules" }, true);
        this.#submitting = false;
        return;
      }
      if (validation.fails()) {
        this.showErrors(validation.errors(), false);
        this.#submitting = false;
        return;
      }
    }

    this.setDisabled(true);

    try {
      let action = this.form.getAttribute("action") || this.action || window.location.href;
      const method = (this.form.getAttribute("method") || this.method || "POST").toUpperCase();

      const headers = { "X-Requested-With": "dSPAHttpRequest" };
      const noBody = method === "GET" || method === "HEAD";
      if (!hasFile && !noBody) headers["Content-Type"] = "application/x-www-form-urlencoded";
      if (!noBody && this.#isSameOrigin(action)) {
        const csrfMeta = document.querySelector('meta[name="csrf-token"]');
        if (csrfMeta) headers["X-CSRF-TOKEN"] = csrfMeta.content;
      }

      if (method === "GET") {
        const url = new URL(action, window.location.href || window.location.origin);
        const paramKeys = new Set();
        for (const [key] of formData.entries()) paramKeys.add(key);
        for (const key of paramKeys) url.searchParams.delete(key);
        for (const [key, val] of formData.entries()) {
          if (!dComponent.isFileValue(val)) url.searchParams.append(key, String(val));
        }
        action = url.toString();
      }

      const res = await window.fetch(action, {
        method,
        headers,
        credentials: "same-origin",
        body: noBody ? null : body,
        ...(controller ? { signal: controller.signal } : {})
      });
      if (isStale()) return;

      if (res.ok) window.dSPA?.markSubmitSuccess?.();

      const contentType = res.headers.get("Content-Type") || res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const responseData = await res.json();
        if (isStale()) return;
        await this.#handleJsonResponse(res, responseData);
      } else {
        await this.#handleHtmlResponse(res, action, res.ok, isStale);
      }
    } catch (err) {
      if (err?.name === "AbortError" || isStale()) return;
      this.#debugError(err);
      this.#finishResponse({ error: err?.message || "network error" }, true);
    } finally {
      if (this.#abortController === controller) this.#abortController = null;
      if (this.#submitToken === submitToken) {
        this.setDisabled(false);
        this.#submitting = false;
      }
    }
  }

  validateFrontend(data, rules) {
    if (!rules || typeof rules !== "object" || Array.isArray(rules)) {
      throw new TypeError("invalid validation rules");
    }
    const errors = {};
    const isEmpty = (v) => v === undefined || v === null || (typeof v === "string" && v.length === 0) || (Array.isArray(v) && v.length === 0) || (typeof File !== "undefined" && v instanceof File && v.size === 0) || (typeof FileList !== "undefined" && v instanceof FileList && v.length === 0) || (v !== null && typeof v === "object" && v.constructor === Object && Object.keys(v).length === 0);
    const isIntStr = (v) => typeof v === "string" && /^-?\d+$/.test(v.trim()) && Number.isSafeInteger(Number(v.trim()));
    const isNumStr = (v) => typeof v === "string" && v.trim().length > 0 && Number.isFinite(Number(v.trim()));
    const checkBound = (v, p, isNumeric, isMin) => {
      const num = parseFloat(p);
      if (typeof v === "number" && !isNaN(v)) return isMin ? v >= num : v <= num;
      if (isNumeric) return isNumStr(v) && (isMin ? Number(v.trim()) >= num : Number(v.trim()) <= num);
      if (typeof v === "string" || Array.isArray(v)) {
        const bound = parseInt(p, 10);
        return isMin ? v.length >= bound : v.length <= bound;
      }
      return false;
    };

    const validators = {
      required: (v) => !isEmpty(v),
      string: (v) => typeof v === "string",
      number: (v) => (typeof v === "number" && !isNaN(v)) || isNumStr(v),
      integer: (v) => (typeof v === "number" && Number.isInteger(v)) || isIntStr(v),
      boolean: (v) => typeof v === "boolean" || v === "true" || v === "false" || v === "1" || v === "0" || v === "on" || v === "off",
      array: (v) => Array.isArray(v),
      email: (v) => typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
      min: (v, p, isNumeric) => checkBound(v, p, isNumeric, true),
      max: (v, p, isNumeric) => checkBound(v, p, isNumeric, false),
      in: (v, p) => p.split(",").map(s => s.trim()).includes(String(v)),
      not_in: (v, p) => !p.split(",").map(s => s.trim()).includes(String(v)),
      nullable: () => true
    };

    for (const [field, ruleStr] of Object.entries(rules)) {
      if (typeof ruleStr !== "string") {
        throw new TypeError(`invalid validation rule for ${field}`);
      }
      const value = data[field];
      const ruleList = ruleStr.split("|");
      if (ruleList.includes("nullable") && isEmpty(value)) continue;
      const isNumeric = ruleList.includes("integer") || ruleList.includes("number");
      for (const rule of ruleList) {
        const [ruleName, ruleParam] = rule.split(":");
        if (ruleName === "nullable") continue;
        const validator = validators[ruleName];
        if (!validator || validator(value, ruleParam, isNumeric)) continue;
        (errors[field] ??= []).push(`${field} failed ${ruleName}`);
      }
    }
    return { fails: () => Object.keys(errors).length > 0, errors: () => errors };
  }

  #resolveErrorComponent(input) {
    if (typeof input.showError === "function") return input;
    let cur = input.parentElement;
    while (cur && cur !== this && cur !== this.form) {
      if (typeof cur.showError === "function") return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  #applyRadioGroupError(matches, msgStr) {
    if (matches.length <= 1) return false;
    const radios = Array.from(matches).filter(m => m.constructor?.groupError);
    if (radios.length <= 1) return false;
    this.#errorComps ??= new Set();
    for (let i = 0; i < radios.length - 1; i++) {
      radios[i].classList.add("error", "invalid");
      if (typeof radios[i].shake === "function") radios[i].shake();
      this.#errorComps.add(radios[i]);
    }
    const lastRadio = radios[radios.length - 1];
    this.#errorComps.add(lastRadio);
    if (typeof lastRadio.showError === "function") lastRadio.showError(msgStr, false);
    return true;
  }

  #applyFieldError(matches, msgStr) {
    const input = matches[0] || null;
    if (!input) {
      const targetForm = this.form || this;
      const banner = document.createElement("div");
      banner.className = "error-message error-banner";
      banner.textContent = msgStr;
      (this.#errorMsgs ??= new Set()).add(banner);
      if (targetForm.firstChild) targetForm.insertBefore(banner, targetForm.firstChild);
      else targetForm.appendChild(banner);
      return;
    }
    if (this.#applyRadioGroupError(matches, msgStr)) return;
    const targetComp = this.#resolveErrorComponent(input);
    if (targetComp) {
      (this.#errorComps ??= new Set()).add(targetComp);
      targetComp.showError(msgStr, false);
      return;
    }
    const wrapper = input.querySelector(".input-wrapper") || input.closest(".input-wrapper") || input;
    if (wrapper) {
      wrapper.classList.add("error");
      (this.#errorWrappers ??= new Set()).add(wrapper);
      const errorEl = document.createElement("div");
      errorEl.className = "error-message";
      errorEl.textContent = msgStr;
      (this.#errorMsgs ??= new Set()).add(errorEl);
      wrapper.insertAdjacentElement("afterend", errorEl);
    }
  }

  #clearTrackedErrors() {
    if (this.#errorComps?.size) {
      this.#errorComps.forEach(el => {
        this.#clearErrorClasses(el);
        if (typeof el.clearError !== "function" || !(el instanceof dComponent)) this.#clearDirectErrorMessages(el);
      });
      this.#errorComps.clear();
    }
    if (this.#errorWrappers?.size) {
      this.#errorWrappers.forEach(el => el.classList?.remove?.("error", "invalid", "shaking"));
      this.#errorWrappers.clear();
    }
    if (this.#errorMsgs?.size) {
      this.#errorMsgs.forEach(el => el.remove?.());
      this.#errorMsgs.clear();
    }
  }

  #clearDirectErrorMessages(parent) {
    const children = parent?.children;
    if (!children) return;
    for (let i = children.length - 1; i >= 0; i--) {
      if (children[i].classList?.contains?.("error-message")) children[i].remove?.();
    }
  }

  #isForeignForm(el) {
    if (!el) return false;
    return el.tagName === "D-FORM" || (el.tagName === "FORM" && el !== this.#formEl && el.parentElement !== this);
  }

  #isNestedField(el, scope = this) {
    let cur = el?.parentElement;
    while (cur && cur !== scope && cur !== this) {
      if (this.#isForeignForm(cur)) return true;
      if (cur.constructor?.form || cur.constructor?.interactive) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  #buildNameIndex() {
    const nameIndex = new Map();
    const rootChildren = this.children;
    if (!rootChildren || rootChildren.length === 0) return nameIndex;
    const stack = [];
    for (let i = rootChildren.length - 1; i >= 0; i--) stack.push(rootChildren[i]);
    while (stack.length > 0) {
      const el = stack.pop();
      if (this.#isForeignForm(el)) continue;
      const n = el.getAttribute?.("name");
      if (n) {
        let list = nameIndex.get(n);
        if (!list) {
          list = [];
          nameIndex.set(n, list);
        }
        list.push(el);
      }
      if (el.constructor?.form || el.constructor?.interactive) continue;
      const elChildren = el.children;
      if (!elChildren || elChildren.length === 0) continue;
      for (let i = elChildren.length - 1; i >= 0; i--) stack.push(elChildren[i]);
    }
    return nameIndex;
  }

  #findNamedFields(field, nameIndex) {
    if (nameIndex) return nameIndex.get(field) || [];
    try {
      const escaped = dComponent.escapeSelector(field);
      return Array.from(this.querySelectorAll(`[name="${escaped}"]`)).filter(el => !this.#isNestedField(el));
    } catch {
      return [];
    }
  }

  showErrors(errors, clearExisting = true) {
    if (!errors) return;
    if (typeof errors === "string") {
      if (!errors.trim()) return;
      errors = { _global: errors };
    } else if (Array.isArray(errors)) {
      if (errors.length === 0) return;
      errors = { _global: errors.join(", ") };
    }
    const validEntries = [];
    for (const [field, msgs] of Object.entries(errors)) {
      const msgStr = (Array.isArray(msgs) ? msgs.join(", ") : (msgs == null ? "" : String(msgs))).trim();
      if (msgStr) validEntries.push([field, msgStr]);
    }
    if (validEntries.length === 0) return;

    if (clearExisting) this.clearErrors();
    this.#errorsClean = false;

    const formOptedOut = Boolean(this.closest && this.closest('[haptic="false"]'));
    let targetForHaptic = null;
    const nameIndex = validEntries.length > 1 ? this.#buildNameIndex() : null;

    validEntries.forEach(([field, msgStr]) => {
      const matches = this.#findNamedFields(field, nameIndex);
      const candidate = matches[0] || this;
      if (!formOptedOut && !targetForHaptic && (!candidate.closest || !candidate.closest('[haptic="false"]'))) {
        targetForHaptic = candidate;
      }

      this.#applyFieldError(matches, msgStr);
    });

    if (targetForHaptic) {
      dComponent.triggerHaptic("error", targetForHaptic);
    }
  }

  submit() {
    if (!this.isMounted) this.mountSync();
    this.#ensureForm();
    if (typeof this.form.requestSubmit === "function") this.form.requestSubmit();
    else this.form.submit();
  }

  serialize() {
    if (!this.isMounted) this.mountSync();
    this.#ensureForm();
    this.#mountPendingControls(this.form);
    return new FormData(this.form);
  }

  invalidateErrorState() {
    this.#errorsClean = false;
  }

  #clearCandidateError(el, cleared) {
    if (cleared.has(el) || !dComponent.hasErrorState(el)) return;
    cleared.add(el);
    const next = el.nextElementSibling || el.nextSibling;
    if (next?.classList?.contains?.("error-message")) next.remove?.();
    this.#clearErrorClasses(el);
  }

  clearErrors() {
    const hasTracked = Boolean(this.#errorComps?.size || this.#errorWrappers?.size || this.#errorMsgs?.size);
    this.#clearTrackedErrors();
    if (!hasTracked && this.#errorsClean) return;
    const scope = this.form || this;
    const cleared = new Set();
    dComponent.walkFormControls(scope, el => this.#clearCandidateError(el, cleared));
    scope.querySelectorAll(".input-wrapper.error, [name][error]").forEach(el => {
      if (!this.#isNestedField(el, scope)) this.#clearCandidateError(el, cleared);
    });
    this.#clearDirectErrorMessages(this);
    if (scope !== this) this.#clearDirectErrorMessages(scope);
    this.#errorsClean = true;
  }

  setDisabled(disabled) {
    if (!disabled) {
      if (!this.#formDisabledNodes?.size) return;
      this.#formDisabledNodes.forEach(el => {
        const disabledGroup = el.closest?.("d-buttongroup[disabled]");
        if (disabledGroup) {
          disabledGroup.adoptDisabledControl?.(el);
          return;
        }
        dComponent.setControlDisabled(el, false);
      });
      this.#formDisabledNodes.clear();
      return;
    }
    const scope = this.form || this;
    this.#formDisabledNodes ??= new Set();
    dComponent.walkFormControls(scope, el => {
      if (!dComponent.canDisableControl(el) || el.disabled || el.hasAttribute?.("disabled")) return;
      dComponent.setControlDisabled(el, true);
      this.#formDisabledNodes.add(el);
    });
  }
}

dComponent.define(dForm);
