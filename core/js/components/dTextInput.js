/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dTextInput extends dComponent {
  static form = true;
  static get tag() { return "d-text-input"; }

  static get props() {
    return {
      placeholder: { type: "string", default: "" },
      icon: { type: "string", default: "" },
      type: { type: "string", default: "text" },
      autocomplete: { type: "boolean", default: false },
      value: { type: "string", default: "", form: true },
      name: { type: "string", default: "" },
      id: { type: "string", default: "" },
      shortcut: { type: "string", default: "" },
      readonly: { type: "boolean", default: false },
      min: { type: "string", default: "" },
      max: { type: "string", default: "" },
      step: { type: "string", default: "1" }
    };
  }

  static #shortcutInputs = new Set();
  static #pressedKeys = new Set();
  static #globalListenersBound = false;

  static #ensureGlobalListeners() {
    if (dTextInput.#globalListenersBound) return;
    dTextInput.#globalListenersBound = true;
    document.addEventListener("keydown", (e) => {
      const k = e.key.toLowerCase();
      if (k === "meta") dTextInput.#pressedKeys.add("meta");
      else if (k === "control") dTextInput.#pressedKeys.add("control");
      else if (k === "alt") dTextInput.#pressedKeys.add("alt");
      else if (k === "shift") dTextInput.#pressedKeys.add("shift");
      else dTextInput.#pressedKeys.add(k);

      for (const instance of dTextInput.#shortcutInputs) {
        if (instance.isConnected && !instance.disabled && instance.#matchShortcut(dTextInput.#pressedKeys)) {
          e.preventDefault();
          if (instance.#input) instance.#input.focus();
          dTextInput.#pressedKeys.clear();
          break;
        }
      }
    });

    document.addEventListener("keyup", (e) => {
      const k = e.key.toLowerCase();
      if (k === "meta") dTextInput.#pressedKeys.delete("meta");
      else if (k === "control") dTextInput.#pressedKeys.delete("control");
      else if (k === "alt") dTextInput.#pressedKeys.delete("alt");
      else if (k === "shift") dTextInput.#pressedKeys.delete("shift");
      else dTextInput.#pressedKeys.delete(k);
    });

    window.addEventListener("blur", () => {
      dTextInput.#pressedKeys.clear();
    });
  }

  #wrapper = null;
  #input = null;
  #iconEl = null;
  #upBtn = null;
  #downBtn = null;
  #eventsOff = null;

  mount() {
    this.renderDOM();

    if (this.shortcut) {
      dTextInput.#shortcutInputs.add(this);
      dTextInput.#ensureGlobalListeners();
    }
  }

  connected() {
    if (this.shortcut) {
      dTextInput.#shortcutInputs.add(this);
      dTextInput.#ensureGlobalListeners();
    }
    this.#bindEvents();
  }

  destroy() {
    dTextInput.#shortcutInputs.delete(this);
    this.#detachEvents();
  }

  onPropChanged(name) {
    if (name === "shortcut") {
      if (this.shortcut) {
        dTextInput.#shortcutInputs.add(this);
        dTextInput.#ensureGlobalListeners();
      } else {
        dTextInput.#shortcutInputs.delete(this);
      }
    }
    if (this.#input) this.#applyProp(name);
  }

  renderDOM() {
    const numberControlsHTML = this.type === "number" ? `
        <div class="number-controls">
          <button type="button" class="num-btn up"><i class="dstrn-up-line"></i></button>
          <button type="button" class="num-btn down"><i class="dstrn-down-line"></i></button>
        </div>` : "";

    this.setChildren(`
      <div class="input-wrapper">
        <i></i>
        <input/>
        ${numberControlsHTML}
      </div>
    `);

    this.#wrapper = this.querySelector(".input-wrapper");
    this.#input = this.querySelector(".input-wrapper input");
    this.#iconEl = this.querySelector("i");
    this.#upBtn = this.querySelector(".num-btn.up");
    this.#downBtn = this.querySelector(".num-btn.down");

    this.#applyProps();
  }

  #applyProp(name) {
    switch (name) {
      case "placeholder": this.#input.placeholder = this.placeholder; return;
      case "type": {
        if ((this.type === "number") !== Boolean(this.#upBtn)) {
          this.renderDOM();
          if (this.isConnected) this.#bindEvents();
          return;
        }
        this.#input.type = this.type;
        return;
      }
      case "value": {
        const valStr = this.value ?? "";
        if (this.#input.value !== valStr) this.#input.value = valStr;
        return;
      }
      case "autocomplete": this.#input.autocomplete = this.autocomplete ? "" : "off"; return;
      case "disabled": {
        const isDisabled = Boolean(this.disabled);
        this.#input.disabled = isDisabled;
        if (this.#upBtn) this.#upBtn.disabled = isDisabled;
        if (this.#downBtn) this.#downBtn.disabled = isDisabled;
        return;
      }
      case "readonly": this.#input.readOnly = this.readonly; return;
      case "min": this.#input.min = this.min; return;
      case "max": this.#input.max = this.max; return;
      case "step": this.#input.step = this.step; return;
      case "icon": this.#iconEl.className = this.icon; return;
      case "id": this.#input.id = this.id ? `${this.id}_inner` : ""; return;
      case "shortcut": {
        let span = this.#wrapper?.querySelector("span") || null;
        if (this.shortcut) {
          if (!span && this.#wrapper) {
            span = document.createElement("span");
            this.#wrapper.appendChild(span);
          }
          if (span) span.textContent = this.shortcut;
        } else if (span) {
          span.remove();
        }
        return;
      }
    }
  }

  #applyProps() {
    this.#applyProp("placeholder");
    this.#applyProp("type");
    this.#applyProp("value");
    this.#applyProp("autocomplete");
    this.#applyProp("disabled");
    this.#applyProp("readonly");
    this.#applyProp("min");
    this.#applyProp("max");
    this.#applyProp("step");
    this.#applyProp("icon");
    this.#applyProp("id");
    this.#applyProp("shortcut");
  }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
  }

  #bindEvents() {
    this.#detachEvents();
    if (!this.#input) return;
    this.#eventsOff = [
      this.listen(this.#input, "input", e => {
        e?.stopPropagation?.();
        if (this.isProgrammaticUpdate) return;
        this.value = e.target.value;
        this.clearError();
        this.emit("input", this.value);
      }),
      this.listen(this.#input, "change", e => {
        e?.stopPropagation?.();
        if (this.isProgrammaticUpdate) return;
        this.value = e.target.value;
        this.emit("change", this.value);
      })
    ];

    if (this.type === "number") {
      if (this.#upBtn) this.#eventsOff.push(this.listen(this.#upBtn, "click", () => this.#step(1)));
      if (this.#downBtn) this.#eventsOff.push(this.listen(this.#downBtn, "click", () => this.#step(-1)));
    }
  }

  #parseShortcut(str) {
    return str.toLowerCase().split("+").map(k => k.trim());
  }

  #normalizeKey(key) {
    if (key === "cmd") return dComponent.isMac ? "meta" : "control";
    if (key === "ctrl") return "control";
    if (key === "control") return "control";
    if (key === "option") return "alt";
    if (key === "alt") return "alt";
    if (key === "shift") return "shift";
    return key;
  }

  #matchShortcut(pressedKeys) {
    if (!this.shortcut) return false;
    const keys = pressedKeys || dTextInput.#pressedKeys;
    const needed = this.#parseShortcut(this.shortcut).map(k => this.#normalizeKey(k));
    if (needed.length === 1) return keys.has(needed[0]);
    return needed.every(k => keys.has(k)) && keys.size === needed.length;
  }

  #step(delta) {
    if (this.disabled || this.readonly) return;
    const min = this.min !== "" ? parseFloat(this.min) : -Infinity;
    const max = this.max !== "" ? parseFloat(this.max) : Infinity;
    const step = this.step !== "" ? parseFloat(this.step) : 1;
    let val = parseFloat(this.#input.value) || 0;
    val += delta * step;
    if (val < min) val = min;
    if (val > max) val = max;
    this.#input.value = val;
    this.value = String(val);
    this.clearError();
    this.emit("input", this.value);
    this.emit("change", this.value);
  }

  focus(options) {
    if (this.#input) {
      this.#input.focus(options);
    } else {
      super.focus(options);
    }
  }

  blur() {
    if (this.#input) {
      this.#input.blur();
    } else {
      super.blur();
    }
  }
}
dComponent.define(dTextInput);