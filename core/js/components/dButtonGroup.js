/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dButtonGroup extends dComponent {
  static get tag() { return "d-buttongroup"; }
  static #disableExtraTags = new Set(["d-tooltip"]);

  static get props() {
    return {
      orientation: { type: "string", default: "horizontal" },
      disabled: { type: "boolean", default: false, syncAttr: true },
      dividers: { type: "boolean", default: false }
    };
  }

  #nestedParentGroup = null;
  #groupDisabledNodes = null;

  connectedCallback() {
    super.connectedCallback();
    this.#syncNestedClass();
    const parent = this.parentElement || this.parentNode;
    if (parent instanceof dButtonGroup) {
      this.#nestedParentGroup = parent;
      parent.#syncNestedClass();
    }
  }

  disconnectedCallback() {
    const parent = this.#nestedParentGroup;
    this.#nestedParentGroup = null;
    super.disconnectedCallback();
    if (parent instanceof dButtonGroup && parent.isConnected) {
      parent.#syncNestedClass();
    }
  }

  mount() {
    this.#groupDisabledNodes = new Set();
  }

  connected() {
    this.#syncState();
  }

  onPropChanged() {
    this.#syncState();
  }

  adoptDisabledControl(el) {
    if (this.disabled && el) {
      (this.#groupDisabledNodes ??= new Set()).add(el);
    }
  }

  #syncNestedClass() {
    let hasNestedGroup = false;
    const children = this.children;
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      if (c.tagName && c.tagName.toLowerCase() === "d-buttongroup") {
        hasNestedGroup = true;
        break;
      }
    }
    this.classList.toggle("d-btngroup-nested", hasNestedGroup);
  }

  destroy() {
    if (this.#groupDisabledNodes) {
      for (const el of this.#groupDisabledNodes) {
        dComponent.setControlDisabled(el, false);
      }
      this.#groupDisabledNodes.clear();
    }
  }

  #syncState() {
    const orientation = this.orientation === "vertical" ? "vertical" : "horizontal";
    if (this.getAttribute("orientation") !== orientation) {
      this.reflectAttribute("orientation", orientation);
    }

    this.#syncNestedClass();
    this.classList.toggle("d-btngroup-dividers", Boolean(this.dividers));
    if (this.disabled || this.#groupDisabledNodes.size > 0) {
      this.#syncDisabled();
    }
  }

  #syncDisabled() {
    if (this.disabled) {
      dComponent.walkFormControls(this, el => {
        if (!dComponent.canDisableControl(el, true) || el.disabled || el.hasAttribute("disabled")) return;
        dComponent.setControlDisabled(el, true);
        this.#groupDisabledNodes.add(el);
      }, dButtonGroup.#disableExtraTags);
      return;
    }

    for (const el of this.#groupDisabledNodes) {
      dComponent.setControlDisabled(el, false);
    }
    this.#groupDisabledNodes.clear();
  }
}

dComponent.define(dButtonGroup);
