/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dOtp extends dComponent {
  static form = true;
  static get tag() { return "d-otp"; }

  static get props() {
    return {
      length: { type: "number", default: 6 },
      value: { type: "string", default: "", form: true },
      name: { type: "string", default: "" },
      pattern: { type: "string", default: "digits" },
      separator: { type: "string", default: "" },
      mask: { type: "boolean", default: false },
      invalid: { type: "boolean", default: false, syncAttr: true, skipRender: true },
      autofocus: { type: "boolean", default: false },
      uppercase: { type: "boolean", default: false },
      error: {
        onSet(val) {
          if (val) {
            if (!this.invalid) {
              this.#errorSet = true;
              this.invalid = true;
            }
            return;
          }
          if (this.#errorSet) {
            this.invalid = false;
            this.#errorSet = false;
          } else if (this.invalid) {
            this.classList.add("invalid");
          }
        },
        onClear() {
          this.invalid = false;
          this.#errorSet = false;
        }
      }
    };
  }

  static #charTester(pattern) {
    const p = String(pattern || "digits").trim();
    if (p === "digits") return ch => ch >= "0" && ch <= "9";
    if (p === "alphanumeric") return ch => /^[a-zA-Z0-9]$/.test(ch);
    if (p === "alpha") return ch => /^[a-zA-Z]$/.test(ch);
    try {
      const re = new RegExp(p);
      return ch => re.test(ch);
    } catch {
      return ch => ch >= "0" && ch <= "9";
    }
  }

  static #parseGroups(length, separator) {
    const len = Math.max(1, Math.min(16, Math.floor(Number(length) || 6)));
    const raw = String(separator || "").trim();
    if (!raw) return [[0, len]];

    const splits = new Set();
    if (raw.includes(",")) {
      for (const part of raw.split(",")) {
        const idx = parseInt(part.trim(), 10);
        if (idx > 0 && idx < len) splits.add(idx);
      }
    } else {
      const step = parseInt(raw, 10);
      if (step > 0 && step < len) {
        for (let i = step; i < len; i += step) splits.add(i);
      }
    }

    const sorted = Array.from(splits).sort((a, b) => a - b);
    const groups = [];
    let start = 0;
    for (const end of sorted) {
      groups.push([start, end]);
      start = end;
    }
    if (start < len) groups.push([start, len]);
    return groups;
  }

  #errorSet = false;
  #focused = false;
  #prevValue = "";
  #slots = [];
  #chars = [];
  #wasComplete = false;
  #input = null;
  #groupsEl = null;
  #eventOffs = null;
  #pendingSlotIndex = null;

  mount() {
    this.#focused = false;
    this.#prevValue = "";
    this.#slots = [];
    this.#chars = [];
    this.#wasComplete = false;

    const container = document.createElement("div");
    container.className = "d-otp-container";

    const input = document.createElement("input");
    input.className = "d-otp-input";
    input.type = "text";
    input.setAttribute("autocomplete", "one-time-code");
    input.setAttribute("spellcheck", "false");
    input.setAttribute("autocapitalize", "off");

    const groupsEl = document.createElement("div");
    groupsEl.className = "d-otp-groups";
    groupsEl.setAttribute("dir", "ltr");

    container.appendChild(input);
    container.appendChild(groupsEl);

    this.setChildren(container);

    this.#input = input;
    this.#groupsEl = groupsEl;

    this.#buildSlots();
    this.#syncInputAttrs();

    const sanitized = this.#sanitize(this.value);
    if (sanitized !== this.value) this.value = sanitized;
    this.#prevValue = this.value || "";
    this.#wasComplete = this.#prevValue.length === this.#getLength();

    this.#renderSlots(false);

    if (this.autofocus && !this.disabled) {
      this.setTimeout(() => this.focus(), 0);
    }
  }

  #getLength() {
    return Math.max(1, Math.min(16, Math.floor(Number(this.length) || 6)));
  }

  #sanitize(raw) {
    const tester = dOtp.#charTester(this.pattern);
    const maxLen = this.#getLength();
    let str = String(raw || "");
    if (this.uppercase) str = str.toUpperCase();

    let out = "";
    for (let i = 0; i < str.length && out.length < maxLen; i++) {
      if (tester(str[i])) out += str[i];
    }
    return out;
  }

  #buildSlots() {
    const len = this.#getLength();
    const groups = dOtp.#parseGroups(len, this.separator);
    const nodes = [];
    this.#slots = [];
    this.#chars = [];

    for (let g = 0; g < groups.length; g++) {
      if (g > 0) {
        const sep = document.createElement("span");
        sep.className = "d-otp-sep";
        nodes.push(sep);
      }
      const [start, end] = groups[g];
      const groupEl = document.createElement("div");
      groupEl.className = "d-otp-group";

      for (let i = start; i < end; i++) {
        const slot = document.createElement("div");
        slot.className = "d-otp-slot";

        const charEl = document.createElement("span");
        charEl.className = "d-otp-char";

        const caretEl = document.createElement("span");
        caretEl.className = "d-otp-caret";

        slot.appendChild(charEl);
        slot.appendChild(caretEl);
        groupEl.appendChild(slot);

        this.#slots.push(slot);
        this.#chars.push(charEl);
      }
      nodes.push(groupEl);
    }

    this.#groupsEl.replaceChildren(...nodes);
  }

  #syncInputAttrs() {
    if (!this.#input) return;
    const len = this.#getLength();
    this.#input.maxLength = len;
    this.#input.disabled = Boolean(this.disabled);
    const mode = this.pattern === "digits" ? "numeric" : "text";
    this.#input.setAttribute("inputmode", mode);
    if (this.#input.value !== (this.value || "")) {
      this.#input.value = this.value || "";
    }
    this.classList.toggle("invalid", Boolean(this.invalid));
  }

  #detachEvents() {
    if (this.#eventOffs) {
      for (const off of this.#eventOffs) off();
      this.#eventOffs = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventOffs = [];
    if (!this.#input) return;

    this.#eventOffs.push(this.listen(this.#input, "focus", () => {
      if (this.disabled) return;
      this.#focused = true;
      this.classList.add("focused");
      this.#syncCaretToEnd();
      this.#renderSlots(false);
    }));

    this.#eventOffs.push(this.listen(this.#input, "blur", () => {
      this.#focused = false;
      this.classList.remove("focused");
      this.#renderSlots(false);
    }));

    this.#eventOffs.push(this.listen(this.#input, "input", (e) => {
      e?.stopPropagation?.();
      if (this.disabled) return;
      this.#handleInput(this.#input.value);
    }));

    this.#eventOffs.push(this.listen(this.#input, "keydown", (e) => {
      if (this.disabled) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        this.setTimeout(() => this.#renderSlots(false), 0);
      }
    }));

    this.#eventOffs.push(this.listen(this.#input, "keyup", () => {
      if (this.#focused) this.#renderSlots(false);
    }));

    this.#eventOffs.push(this.listen(this.#input, "pointerdown", (e) => {
      if (this.disabled || typeof e.clientX !== "number") return;
      const idx = this.#slotIndexFromX(e.clientX);
      if (idx !== -1) this.#pendingSlotIndex = idx;
    }));

    this.#eventOffs.push(this.listen(this.#input, "click", () => {
      if (this.disabled) return;
      if (typeof this.#pendingSlotIndex === "number") {
        const pos = Math.min(this.#pendingSlotIndex, (this.value || "").length);
        this.#setSelection(pos);
        this.#pendingSlotIndex = null;
      }
      this.#renderSlots(false);
    }));
  }

  #slotIndexFromX(clientX) {
    for (let i = 0; i < this.#slots.length; i++) {
      const rect = this.#slots[i].getBoundingClientRect?.();
      if (!rect) continue;
      if (clientX >= rect.left && clientX <= rect.right) return i;
    }
    return -1;
  }

  #setSelection(pos) {
    if (!this.#input || typeof this.#input.setSelectionRange !== "function") return;
    try {
      this.#input.setSelectionRange(pos, pos);
    } catch {}
  }

  #syncCaretToEnd() {
    const valLen = (this.value || "").length;
    if (typeof this.#input.selectionStart === "number" && this.#input.selectionStart <= valLen) {
      return;
    }
    this.#setSelection(valLen);
  }

  #handleInput(rawValue) {
    const next = this.#sanitize(rawValue);
    if (this.#input.value !== next) {
      this.#input.value = next;
    }

    const changed = next !== (this.value || "");
    if (!changed) {
      this.#renderSlots(false);
      return;
    }

    this.clearError();

    const prev = this.value || "";
    const wasComplete = this.#wasComplete;
    this.#prevValue = prev;
    this.value = next;

    const isComplete = next.length === this.#getLength();
    this.#wasComplete = isComplete;
    this.emit("input", next);
    this.emit("change", next);

    dComponent.triggerHaptic("selection", this);
    if (isComplete && !wasComplete) {
      this.emit("complete", next);
    }
  }

  #getActiveIndex() {
    if (!this.#focused) return -1;
    const len = this.#getLength();
    const valLen = (this.value || "").length;
    const sel = typeof this.#input?.selectionStart === "number" ? this.#input.selectionStart : valLen;
    const clamped = Math.min(sel, valLen);
    return Math.min(clamped, len - 1);
  }

  #renderSlots(animateChanges) {
    const val = this.value || "";
    const prev = this.#prevValue || "";
    const activeIdx = this.#getActiveIndex();
    const masked = Boolean(this.mask);

    for (let i = 0; i < this.#slots.length; i++) {
      const slot = this.#slots[i];
      const charEl = this.#chars[i];
      const ch = val[i] || "";
      const display = ch ? (masked ? "•" : ch) : "";
      const isFilled = Boolean(ch);
      const isActive = i === activeIdx;
      const showCaret = isActive && !isFilled;

      if (charEl.textContent !== display) {
        charEl.textContent = display;
      }

      if (animateChanges && isFilled && ch !== prev[i]) {
        charEl.classList.remove("d-otp-pop");
        this.requestAnimationFrame(() => charEl.classList.add("d-otp-pop"));
      } else if (!isFilled) {
        charEl.classList.remove("d-otp-pop");
      }

      slot.classList.toggle("filled", isFilled);
      slot.classList.toggle("active", isActive);
      slot.classList.toggle("has-caret", showCaret);
    }

    this.#prevValue = val;
  }

  connected() {
    this.#attachEvents();
    this.#syncInputAttrs();
  }

  destroy() {
    this.#detachEvents();
  }

  onPropChanged(name) {
    if (!this.#groupsEl) return;

    if (name === "invalid") {
      this.classList.toggle("invalid", Boolean(this.invalid));
      return;
    }

    if (name === "length" || name === "separator") {
      this.#buildSlots();
    }

    if (name === "value" || name === "pattern" || name === "length" || name === "uppercase") {
      const sanitized = this.#sanitize(this.value);
      if (sanitized !== this.value) {
        this.value = sanitized;
        return;
      }
      this.#wasComplete = sanitized.length === this.#getLength();
    }

    this.#syncInputAttrs();
    this.#renderSlots(name === "value");
  }

  focus() {
    if (this.disabled || !this.#input) return;
    if (typeof this.#input.focus === "function") this.#input.focus();
  }

  clear() {
    this.clearError();
    this.value = "";
    if (this.#input) this.#input.value = "";
    this.#wasComplete = false;
    this.#renderSlots(false);
  }
}

dComponent.define(dOtp);
