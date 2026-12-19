/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dIconButton extends dComponent {
  static interactive = true;
  static get tag() { return "d-icon-button"; }

  static get props() {
    return {
      icon: { type: "string", default: "" },
      size: { type: "string", default: "4.2em" },
      color: { type: "string", default: "var(--content-l)" },
      activeColor: { attribute: "activecolor", type: "string", default: "var(--accent)" },
      id: { type: "string", default: "" }
    };
  }

  #iconEl = null;
  #clickOff = null;

  mount() {
    this.setChildren(`<div><i></i></div>`);
    this.#iconEl = this.querySelector("i");
    this.#syncProps();
  }

  #detachEvents() {
    if (this.#clickOff) {
      this.#clickOff();
      this.#clickOff = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#clickOff = this.listen(this, "click", (e) => {
      if (this.disabled) {
        e?.preventDefault?.();
        e?.stopImmediatePropagation?.();
        return;
      }
      dComponent.triggerHaptic("selection", this);
    }, { capture: true });
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    this.#detachEvents();
  }

  #syncProps() {
    if (this.#iconEl) this.#iconEl.className = this.icon;
    this.style.fontSize = this.size;
    this.style.setProperty("--d-icon-color", this.color);
    this.style.setProperty("--d-icon-active-color", this.activeColor);
  }

  onPropChanged() {
    this.#syncProps();
  }
}
dComponent.define(dIconButton);