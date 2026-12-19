/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dRadioButton extends dComponent {
  static form = true;
  static groupError = true;
  static get tag() { return "d-radiobutton"; }

  static get props() {
    return {
      checked: { type: "boolean", default: false, attribute: "checked", form: true },
      name: { type: "string", default: "" },
      value: { type: "string", default: "on", form: true },
      text: { type: "string", default: "" },
      description: { type: "string", default: "" },
      placement: { type: "string", default: "before", syncAttr: true, normalize: (v) => (v === "after" ? "after" : "before") },
      error: {
        onSet(val, old) {
          if (!val && old) this.#clearPeerErrors();
        },
        onClear() {
          this.#clearPeerErrors();
        }
      }
    };
  }

  static #instances = new Set();

  #input = null;
  #labelSpan = null;
  #descSpan = null;
  #clearingPeers = false;
  #eventOffs = null;

  mount() {
    dRadioButton.#instances.add(this);
    this.labelId = uniqueId();

    if (!this.text) {
      const initial = this.#extractInitialText();
      if (initial) this.text = initial;
    }

    const label = document.createElement("label");
    label.className = "d-radio-wrap";
    label.setAttribute("for", this.labelId);

    const input = document.createElement("input");
    input.type = "radio";
    input.id = this.labelId;
    input.setAttribute("hidden", "");

    const indicator = document.createElement("span");
    indicator.className = "d-radio-indicator";

    const body = document.createElement("span");
    body.className = "d-radio-body";

    const labelSpan = document.createElement("span");
    labelSpan.className = "d-radio-label";

    const descSpan = document.createElement("span");
    descSpan.className = "d-radio-desc";

    body.appendChild(labelSpan);
    body.appendChild(descSpan);
    label.appendChild(input);
    label.appendChild(indicator);
    label.appendChild(body);

    this.setChildren(label);

    this.#input = input;
    this.#labelSpan = labelSpan;
    this.#descSpan = descSpan;

    if (!this.hasAttribute("placement")) this.reflectAttribute("placement", this.placement);
    this.#syncUI();
    if (this.checked) this.#uncheckPeers();
    this.syncForm();
  }

  #extractInitialText() {
    const parts = [];
    for (const node of this.originalChildren) {
      const text = (node.textContent || "").trim();
      if (text) parts.push(text);
    }
    return parts.join(" ");
  }

  #getScopeRoot() {
    if (typeof this.closest === "function") {
      return this.closest("d-questionnaire") || this.closest("form") || this.closest("d-form") || document;
    }
    return document;
  }

  #getGroupPeers() {
    if (!this.name) return [this];
    const scope = this.#getScopeRoot();
    const peers = [];
    for (const inst of dRadioButton.#instances) {
      if (!inst.isConnected || inst.name !== this.name) continue;
      if (inst.#getScopeRoot() === scope) peers.push(inst);
    }
    peers.sort((a, b) => {
      if (a === b) return 0;
      if (typeof a.compareDocumentPosition === "function") {
        return a.compareDocumentPosition(b) & 4 ? -1 : 1;
      }
      return 0;
    });
    return peers;
  }

  #uncheckPeers() {
    if (!this.name) return;
    const peers = this.#getGroupPeers();
    for (const peer of peers) {
      if (peer === this || !peer.checked) continue;
      peer.checked = false;
    }
  }

  #clearPeerErrors() {
    if (this.#clearingPeers || !this.name || dRadioButton.#instances.size <= 1) return;
    this.#clearingPeers = true;
    try {
      let scope = null;
      for (const inst of dRadioButton.#instances) {
        if (inst === this || !inst.isConnected || inst.name !== this.name) continue;
        if (!dComponent.hasErrorState(inst)) continue;
        if (!scope) scope = this.#getScopeRoot();
        if (inst.#getScopeRoot() !== scope) continue;
        inst.#clearingPeers = true;
        try {
          inst.clearError();
        } finally {
          inst.#clearingPeers = false;
        }
      }
    } finally {
      this.#clearingPeers = false;
    }
  }

  #selectSelf(emitChange) {
    if (this.disabled) return;
    const hadError = dComponent.hasErrorState(this);
    this.clearError();
    if (!hadError) this.#clearPeerErrors();
    if (this.checked) return;
    this.checked = true;
    dComponent.triggerHaptic("selection", this);
    if (emitChange) this.emit("change", this.value);
  }

  #moveFocus(step) {
    const enabled = this.#getGroupPeers().filter(p => !p.disabled);
    if (enabled.length < 2) return;
    const idx = enabled.indexOf(this);
    if (idx === -1) return;
    const next = enabled[(idx + step + enabled.length) % enabled.length];
    if (!next) return;
    if (typeof next.focus === "function") next.focus();
    next.#selectSelf(true);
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

    if (this.#input) {
      this.#eventOffs.push(this.listen(this.#input, "change", (e) => {
        e?.stopPropagation?.();
        if (this.isProgrammaticUpdate || this.disabled) return;
        if (!this.#input.checked) return;
        this.#selectSelf(true);
      }));
    }

    this.#eventOffs.push(this.listen(this, "click", (e) => {
      if (this.disabled || e?.target === this.#input) return;
      this.#selectSelf(true);
    }));

    this.#eventOffs.push(this.listen(this, "keydown", (e) => {
      if (this.disabled) return;
      if (e.key === "ArrowDown" || e.key === "ArrowRight") {
        e.preventDefault();
        this.#moveFocus(1);
      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        this.#moveFocus(-1);
      } else if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        this.#selectSelf(true);
      }
    }));
  }

  connected() {
    dRadioButton.#instances.add(this);
    this.#attachEvents();
  }

  destroy() {
    dRadioButton.#instances.delete(this);
    this.#detachEvents();
  }

  syncForm() {
    if (this.closest && this.closest("d-questionnaire")) {
      this.setFormValue(null);
      return;
    }
    if (this.checked && !this.disabled) {
      this.setFormValue(this.value || "on");
    } else {
      this.setFormValue(null);
    }
  }

  onPropChanged(name) {
    if (name === "checked" && this.checked) {
      this.#uncheckPeers();
    }
    this.#syncUI();
  }

  #syncUI() {
    if (this.#input) {
      if (this.#input.checked !== this.checked) this.#input.checked = this.checked;
      if (this.value !== undefined && this.#input.value !== this.value) this.#input.value = this.value;
      if (this.#input.disabled !== this.disabled) this.#input.disabled = this.disabled;
    }

    if (this.#labelSpan) this.#labelSpan.textContent = this.text || "";
    if (this.#descSpan) this.#descSpan.textContent = this.description || "";

    if (!this.disabled) {
      this.classList.remove("disabled");
      if (this.getAttribute("tabindex") !== "0") this.setAttribute("tabindex", "0");
    } else {
      this.classList.add("disabled");
      if (this.hasAttribute("tabindex")) this.removeAttribute("tabindex");
    }
  }
}

dComponent.define(dRadioButton);
