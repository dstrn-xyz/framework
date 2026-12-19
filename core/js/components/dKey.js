/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dKey extends dComponent {
  static form = true;
  static get tag() { return "d-key"; }

  static get translations() {
    return {
      en: {
        placeholder: "press key"
      },
      ja: {
        placeholder: "キーを入力"
      }
    };
  }

  static get props() {
    return {
      value: { type: "string", default: "", form: true, formOmitEmpty: true },
      name: { type: "string", default: "" },
      separator: { type: "string", default: "+" },
      editable: { type: "boolean", default: false, syncAttr: true },
      live: { type: "boolean", default: false },
      placeholder: { type: "string", default: null },
      clearable: { type: "boolean", default: true }
    };
  }

  static canDisable(el) {
    return Boolean(el.editable || el.hasAttribute?.("editable"));
  }

  static #liveInstances = new Set();
  static #activeKeys = new Set();
  static #globalBound = false;
  static #capTokens = new WeakMap();

  static #COMMON_TOKENS = {
    ctrl: "ctrl",
    shift: "⇧",
    enter: "⏎",
    esc: "esc",
    backspace: "⌫",
    delete: "⌦",
    tab: "⇥",
    space: "space",
    up: "↑",
    down: "↓",
    left: "←",
    right: "→"
  };

  static #MAC_TOKENS = { ...dKey.#COMMON_TOKENS, cmd: "⌘", mod: "⌘", alt: "⌥" };
  static #PC_TOKENS = { ...dKey.#COMMON_TOKENS, cmd: "ctrl", mod: "ctrl", alt: "alt" };

  static #normalizeToken(raw) {
    const t = String(raw || "").trim().toLowerCase();
    if (!t) return "";
    if (t === "meta" || t === "command" || t === "⌘") return "cmd";
    if (t === "control" || t === "⌃") return "ctrl";
    if (t === "option" || t === "opt" || t === "⌥") return "alt";
    if (t === "⇧") return "shift";
    if (t === "return" || t === "⏎") return "enter";
    if (t === "escape") return "esc";
    if (t === " ") return "space";
    if (t === "arrowup") return "up";
    if (t === "arrowdown") return "down";
    if (t === "arrowleft") return "left";
    if (t === "arrowright") return "right";
    if (t === "del") return "delete";
    return t;
  }

  static #formatToken(token) {
    const map = dComponent.isMac ? dKey.#MAC_TOKENS : dKey.#PC_TOKENS;
    return map[token] || token;
  }

  static #parseValue(str) {
    const raw = String(str || "").trim();
    if (!raw) return [];
    if (raw === "+" || raw === ",") return [raw];

    const parts = [];
    let buf = "";
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if ((ch === "+" || ch === ",") && buf.trim().length > 0) {
        parts.push(buf);
        buf = "";
      } else {
        buf += ch;
      }
    }
    if (buf.trim().length > 0) parts.push(buf);
    return parts.map(dKey.#normalizeToken).filter(Boolean);
  }

  static #isModifier(token) {
    return token === "cmd" || token === "mod" || token === "ctrl" || token === "alt" || token === "shift";
  }

  static #extractEventTokens(e) {
    const tokens = [];
    if (e.metaKey) tokens.push("cmd");
    if (e.ctrlKey) tokens.push("ctrl");
    if (e.altKey) tokens.push("alt");
    if (e.shiftKey) tokens.push("shift");

    const keyToken = dKey.#normalizeToken(e.key);
    if (keyToken && !dKey.#isModifier(keyToken) && !tokens.includes(keyToken)) {
      tokens.push(keyToken);
    }
    return tokens;
  }

  static #ensureGlobalLiveListeners() {
    if (dKey.#globalBound || typeof window === "undefined") return;
    dKey.#globalBound = true;

    window.addEventListener("keydown", (e) => {
      if (dKey.#liveInstances.size === 0) return;
      const token = dKey.#normalizeToken(e.key);
      if (!token) return;
      dKey.#activeKeys.add(token);
      if (token === "cmd" || token === "ctrl") dKey.#activeKeys.add("mod");
      dKey.#syncLiveInstances();
    }, { passive: true });

    window.addEventListener("keyup", (e) => {
      if (dKey.#liveInstances.size === 0) return;
      const token = dKey.#normalizeToken(e.key);
      if (!token) return;
      dKey.#activeKeys.delete(token);
      if (!dKey.#activeKeys.has("cmd") && !dKey.#activeKeys.has("ctrl")) {
        dKey.#activeKeys.delete("mod");
      }
      dKey.#syncLiveInstances();
    }, { passive: true });

    window.addEventListener("blur", () => {
      if (dKey.#activeKeys.size === 0) return;
      dKey.#activeKeys.clear();
      dKey.#syncLiveInstances();
    }, { passive: true });
  }

  static #syncLiveInstances() {
    for (const inst of dKey.#liveInstances) {
      if (!inst.isConnected) {
        dKey.#liveInstances.delete(inst);
        continue;
      }
      inst.#syncPressedCaps();
    }
  }

  #recording = false;
  #previewTokens = null;
  #caps = [];
  #capsEl = null;
  #eventOffs = null;
  #ignoreNextFocus = false;

  get keys() {
    return dKey.#parseValue(this.value);
  }

  mount() {
    this.#recording = false;
    this.#previewTokens = null;
    this.#caps = [];

    if (!this.value) {
      const initial = this.#extractInitialText();
      if (initial) {
        this.value = dKey.#parseValue(initial).join("+");
      }
    }

    this.#renderCaps(false);
    this.#syncState();
  }

  #extractInitialText() {
    const parts = [];
    const source = (this.originalChildren && this.originalChildren.length > 0)
      ? this.originalChildren
      : (this.childNodes && this.childNodes.length > 0 ? Array.from(this.childNodes) : []);
    for (const node of source) {
      const text = (node.textContent || "").trim();
      if (text) parts.push(text);
    }
    if (parts.length === 0 && typeof this.textContent === "string") {
      const text = this.textContent.trim();
      if (text) parts.push(text);
    }
    return parts.join("+");
  }

  #detachEvents() {
    if (this.#eventOffs) {
      for (const off of this.#eventOffs) off();
      this.#eventOffs = null;
    }
    dKey.#liveInstances.delete(this);
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventOffs = [];

    if (this.live) {
      dKey.#ensureGlobalLiveListeners();
      dKey.#liveInstances.add(this);
    }

    if (!this.editable) return;

    const ignoreErrorFocus = (e) => {
      if (!e.target?.closest?.(".error-message")) return;
      this.#ignoreNextFocus = true;
      queueMicrotask(() => { this.#ignoreNextFocus = false; });
    };

    this.#eventOffs.push(this.listen(this, "pointerdown", ignoreErrorFocus));
    this.#eventOffs.push(this.listen(this, "mousedown", ignoreErrorFocus));

    this.#eventOffs.push(this.listen(this, "click", () => {
      if (!this.editable || this.disabled) return;
      this.#startRecording();
    }));

    this.#eventOffs.push(this.listen(this, "focus", () => {
      if (this.#ignoreNextFocus) {
        this.#ignoreNextFocus = false;
        return;
      }
      if (!this.editable || this.disabled) return;
      this.#startRecording();
    }));

    this.#eventOffs.push(this.listen(this, "blur", () => {
      if (this.#recording) this.#stopRecording(false);
    }));

    this.#eventOffs.push(this.listen(this, "keydown", (e) => {
      if (!this.#recording || this.disabled) return;
      this.#handleRecordKeydown(e);
    }));

    this.#eventOffs.push(this.listen(this, "keyup", (e) => {
      if (!this.#recording || this.disabled) return;
      this.#handleRecordKeyup(e);
    }));
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    this.#stopRecording(false);
    this.#detachEvents();
  }

  onPropChanged(name) {
    if (name === "live" || name === "editable") {
      this.#attachEvents();
    }
    this.#syncState();
    if (name === "value" || name === "separator" || name === "placeholder" || name === "editable") {
      this.#renderCaps(name === "value");
    }
  }

  #syncState() {
    if (this.editable && !this.disabled) {
      if (this.getAttribute("tabindex") !== "0") this.setAttribute("tabindex", "0");
    } else if (this.hasAttribute("tabindex")) {
      this.removeAttribute("tabindex");
    }
    if (this.disabled && this.#recording) {
      this.#stopRecording(false);
    }
  }

  #startRecording() {
    if (this.#recording || this.disabled) return;
    this.clearError();
    this.#recording = true;
    this.#previewTokens = [];
    this.classList.add("recording");
    this.focus();
    this.#renderCaps(false);
  }

  #stopRecording(blurAfter = false) {
    if (!this.#recording) return;
    this.#recording = false;
    this.#previewTokens = null;
    this.classList.remove("recording");
    this.#renderCaps(false);
    if (blurAfter && typeof this.blur === "function") this.blur();
  }

  #handleRecordKeydown(e) {
    e.preventDefault();
    e.stopPropagation();

    const keyToken = dKey.#normalizeToken(e.key);
    if (!keyToken) return;

    const hasMod = e.metaKey || e.ctrlKey || e.altKey || e.shiftKey;
    if (keyToken === "esc" && !hasMod) {
      this.#stopRecording(true);
      return;
    }

    if ((keyToken === "backspace" || keyToken === "delete") && !hasMod && this.clearable) {
      this.clear();
      this.#stopRecording(true);
      return;
    }

    const tokens = dKey.#extractEventTokens(e);
    if (dKey.#isModifier(keyToken)) {
      this.#previewTokens = tokens;
      this.#renderCaps(true);
      return;
    }

    const nextValue = tokens.join("+");
    this.#recording = false;
    this.#previewTokens = null;
    this.classList.remove("recording");

    const changed = this.value !== nextValue;
    if (changed) {
      this.clearError();
      this.value = nextValue;
      this.emit("change", this.value);
    } else {
      this.#renderCaps(false);
    }
    if (typeof this.blur === "function") this.blur();
  }

  #handleRecordKeyup(e) {
    const tokens = dKey.#extractEventTokens(e);
    this.#previewTokens = tokens;
    this.#renderCaps(false);
  }

  clear() {
    this.clearError();
    if (!this.value) return;
    this.value = "";
    this.emit("change", "");
  }

  onLocaleChanged() {
    if (!this.isMounted) return;
    this.#renderCaps();
  }

  #ensureCapsElement() {
    if (!this.#capsEl) {
      this.#capsEl = this.querySelector(".d-key-caps") || document.createElement("span");
      this.#capsEl.className = "d-key-caps";
    }
    return this.#capsEl;
  }

  #renderCaps(animate = false) {
    const tokens = this.#recording
      ? (this.#previewTokens || [])
      : dKey.#parseValue(this.value);

    const capsEl = this.#ensureCapsElement();
    const nodes = [];
    this.#caps = [];

    if (tokens.length === 0) {
      if (this.editable || this.#recording) {
        const empty = document.createElement("span");
        empty.className = "d-key-placeholder";
        empty.textContent = this.placeholder != null ? this.placeholder : this.t("placeholder", "press key");
        nodes.push(empty);
      }
      capsEl.replaceChildren(...nodes);
      this.setChildren(capsEl);
      return;
    }

    const sep = this.separator ?? "+";
    for (let i = 0; i < tokens.length; i++) {
      if (i > 0 && sep !== "") {
        const sepEl = document.createElement("span");
        sepEl.className = "d-key-sep";
        sepEl.textContent = sep;
        nodes.push(sepEl);
      }
      const cap = document.createElement("kbd");
      cap.className = animate ? "d-key-cap d-key-pop" : "d-key-cap";
      dKey.#capTokens.set(cap, tokens[i]);
      cap.textContent = dKey.#formatToken(tokens[i]);
      if (this.#recording) cap.classList.add("pressed");
      nodes.push(cap);
      this.#caps.push(cap);
    }

    capsEl.replaceChildren(...nodes);
    this.setChildren(capsEl);
    if (this.live) this.#syncPressedCaps();
  }

  #syncPressedCaps() {
    const mac = dComponent.isMac;
    for (const cap of this.#caps) {
      const token = dKey.#capTokens.get(cap);
      const pressed = token === "mod"
        ? dKey.#activeKeys.has(mac ? "cmd" : "ctrl")
        : dKey.#activeKeys.has(token);
      cap.classList.toggle("pressed", pressed);
    }
  }
}

dComponent.define(dKey);
