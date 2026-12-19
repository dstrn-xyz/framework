/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dButton extends dComponent {
  static interactive = true;
  static get tag() { return "d-button"; }

  static get props() {
    return {
      type: { type: "string", default: "button" },
      name: { type: "string", default: "" },
      value: { type: "string", default: "" }
    };
  }

  #btn = null;
  #clickOff = null;

  mount() {
    let btn = this.querySelector("button");
    const generated = !btn;

    if (!btn) {
      const children = Array.from(this.childNodes);
      this.setChildren("<button></button>");
      btn = this.querySelector("button");
      if (btn) children.forEach(child => btn.appendChild(child));
    }

    this.#btn = btn;
    this.#moveClasses();
    if (!btn) return;

    if (generated) {
      btn.type = this.type || "button";
      btn.disabled = Boolean(this.disabled);
      if (this.name) btn.name = this.name;
      if (this.value) btn.value = this.value;
      return;
    }

    if (this.hasAttribute("type") || this.type !== "button") btn.type = this.type || "button";
    if (this.hasAttribute("name") || this.name) btn.name = this.name;
    if (this.hasAttribute("value") || this.value) btn.value = this.value;
    if (this.disabled) btn.disabled = true;
  }

  #moveClasses() {
    if (!this.#btn) return;
    const sizing = /^(w|h|min-w|max-w|min-h|max-h)-/;
    const sizingFlex = new Set(["flex-1", "flex-auto", "flex-none", "grow", "grow-0", "shrink", "shrink-0"]);
    const classes = (this.getAttribute("class") || "").split(" ").filter(cls => cls && !cls.startsWith("fs-") && !sizing.test(cls) && !sizingFlex.has(cls));
    classes.forEach(c => this.#btn.classList.add(c));
    classes.forEach(c => this.classList.remove(c));
  }

  #detachEvents() {
    if (this.#clickOff) {
      this.#clickOff();
      this.#clickOff = null;
    }
  }

  #hapticType() {
    const attr = (this.haptic || "").trim();
    if (attr === "false") return null;
    if (!attr || attr === "true") return "selection";
    return attr;
  }

  #attachEvents() {
    this.#detachEvents();
    this.#clickOff = this.listen(this, "click", (e) => {
      if (this.disabled) {
        e?.preventDefault?.();
        e?.stopImmediatePropagation?.();
        return;
      }
      const type = this.#hapticType();
      if (type) dComponent.triggerHaptic(type, this);
    }, { capture: true });
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    this.#detachEvents();
  }

  onPropChanged(name) {
    if (!this.#btn) return;
    if (name === "disabled") {
      this.#btn.disabled = Boolean(this.disabled);
    } else if (name === "type") {
      this.#btn.type = this.type || "button";
    } else if (name === "name") {
      if (this.name) this.#btn.name = this.name;
      else this.#btn.removeAttribute("name");
    } else if (name === "value") {
      if (this.value) this.#btn.value = this.value;
      else this.#btn.removeAttribute("value");
    }
  }
}
dComponent.define(dButton);
