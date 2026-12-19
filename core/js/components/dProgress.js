/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dProgress extends dComponent {
  static get tag() { return "d-progress"; }

  static get props() {
    return {
      value: { type: "number", default: 0 },
      min: { type: "number", default: 0 },
      max: { type: "number", default: 100 },
      indeterminate: { type: "boolean", default: false },
      label: { type: "string", default: "" },
      showValue: { type: "boolean", default: false, attribute: "show-value" },
      color: { type: "string", default: "" },
      size: { type: "string", default: "" }
    };
  }

  get ratio() {
    if (this.indeterminate) return 0;
    const min = Number.isFinite(this.min) ? this.min : 0;
    const max = Number.isFinite(this.max) ? this.max : 100;
    const span = max - min;
    if (span <= 0) return 0;
    const val = Number.isFinite(this.value) ? this.value : min;
    return Math.min(1, Math.max(0, (val - min) / span));
  }

  get percentage() {
    return Math.round(this.ratio * 100);
  }

  #wasComplete = false;
  #header = null;
  #labelEl = null;
  #valueEl = null;
  #indicator = null;

  mount() {
    this.#wasComplete = false;

    const header = document.createElement("div");
    header.className = "d-progress-header";

    const labelEl = document.createElement("span");
    labelEl.className = "d-progress-label";

    const valueEl = document.createElement("span");
    valueEl.className = "d-progress-value";

    header.appendChild(labelEl);
    header.appendChild(valueEl);

    const track = document.createElement("div");
    track.className = "d-progress-track";

    const indicator = document.createElement("div");
    indicator.className = "d-progress-indicator";
    track.appendChild(indicator);

    this.setChildren([header, track]);

    this.#header = header;
    this.#labelEl = labelEl;
    this.#valueEl = valueEl;
    this.#indicator = indicator;

    if (!this.isConnected) this.#syncUI(false);
  }

  connected() {
    this.#syncUI(false);
  }

  onPropChanged(name) {
    const allowEmit = name === "value" || name === "max" || name === "min" || name === "indeterminate";
    this.#syncUI(allowEmit);
  }

  offscreen() {
    this.setAttribute("d-paused", "");
  }

  onscreen() {
    this.removeAttribute("d-paused");
  }

  #syncUI(emitComplete) {
    if (!this.#indicator) return;

    const hasLabel = Boolean(this.label);
    const showVal = Boolean(this.showValue) && !this.indeterminate;

    if (this.#labelEl) this.#labelEl.textContent = this.label || "";
    if (this.#valueEl) {
      this.#valueEl.textContent = showVal ? `${this.percentage}%` : "";
      if (showVal) this.#valueEl.removeAttribute("hidden");
      else this.#valueEl.setAttribute("hidden", "");
    }
    if (this.#header) {
      if (hasLabel || showVal) this.#header.removeAttribute("hidden");
      else this.#header.setAttribute("hidden", "");
    }

    if (this.color) {
      this.style.setProperty("--d-progress-color", this.color);
    } else {
      this.style.removeProperty("--d-progress-color");
    }

    if (this.size) {
      this.style.setProperty("--d-progress-height", this.size);
    } else {
      this.style.removeProperty("--d-progress-height");
    }

    this.classList.toggle("indeterminate", Boolean(this.indeterminate));

    const r = this.ratio;
    this.#indicator.style.setProperty("--progress-ratio", String(r));

    const isComplete = !this.indeterminate && r >= 1;
    this.classList.toggle("complete", isComplete);

    if (emitComplete && isComplete && !this.#wasComplete) {
      this.#wasComplete = true;
      this.emit("complete", this.value);
    } else if (!isComplete) {
      this.#wasComplete = false;
    }
  }
}

dComponent.define(dProgress);
