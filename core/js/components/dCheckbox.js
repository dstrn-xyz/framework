/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dCheckbox extends dComponent {
  static form = true;
  static get tag() { return "d-checkbox"; }

  static get props() {
    return {
      checked: { type: "boolean", default: false, attribute: "checked", form: true },
      text: { type: "string", default: "checkbox" },
      name: { type: "string", default: "" },
      value: { type: "string", default: "on", form: true },
      placement: { type: "string", default: "after", syncAttr: true, normalize: (v) => (v === "before" ? "before" : "after") }
    };
  }

  #input = null;
  #label = null;
  #labelSpan = null;
  #inputOff = null;

  mount() {
    this.labelId = uniqueId();

    this.setChildren(`
        <label>
            <input type="checkbox" hidden>
            <span class="d-checkbox-label"></span>
            <span class="d-checkbox-toggle"></span>
        </label>
    `);

    this.#input = this.querySelector("input");
    this.#label = this.querySelector("label");
    this.#labelSpan = this.querySelector(".d-checkbox-label");
    if (this.#label) this.#label.setAttribute("for", this.labelId);
    if (this.#input) this.#input.id = this.labelId;

    if (!this.hasAttribute("placement")) this.reflectAttribute("placement", this.placement);
    this.#syncProps();
    this.syncForm();
  }

  #detachEvents() {
    if (this.#inputOff) {
      this.#inputOff();
      this.#inputOff = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    if (this.#input) {
      this.#inputOff = this.listen(this.#input, "change", (e) => {
        e?.stopPropagation?.();
        if (this.isProgrammaticUpdate || this.disabled) return;
        this.clearError();
        this.checked = this.#input.checked;
        dComponent.triggerHaptic("selection", this);
        this.emit("change", this.checked);
      });
    }
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    this.#detachEvents();
  }

  syncForm() {
    if (this.checked && !this.disabled) {
      this.setFormValue(this.value || "on");
    } else {
      this.setFormValue(null);
    }
  }

  #syncProps() {
    if (this.#input) {
      if (this.checked !== this.#input.checked) this.#input.checked = this.checked;
      if (this.value !== undefined && this.#input.value !== this.value) this.#input.value = this.value;
      if (this.#input.disabled !== this.disabled) this.#input.disabled = this.disabled;
    }

    if (this.#labelSpan) this.#labelSpan.textContent = this.text;
  }

  onPropChanged() {
    this.#syncProps();
  }
}
dComponent.define(dCheckbox);