/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dDropdown extends dComponent {
  static get tag() { return "d-dropdown"; }

  static get props() {
    return {
      header: { type: "string", default: "dropdown" },
      opened: { type: "boolean", default: false },
      haptic: { type: "string", default: "", syncAttr: true, omitEmpty: true, skipRender: true }
    };
  }

  #topOff = null;

  mount() {
    this.isOpened = false;

    const children = Array.from(this.children);
    const wrapper = document.createElement("div");
    wrapper.classList.add("d-dropdown-content");

    const inner = document.createElement("div");
    inner.classList.add("d-dropdown-inner");
    children.forEach(child => inner.appendChild(child));
    wrapper.appendChild(inner);

    this.setChildren(`
      <div class="d-dropdown-top">
          <div class="d-dropdown-header"></div>
          <i class="dstrn-add-line"></i>
      </div>`);
    const headerNode = this.querySelector(".d-dropdown-header");
    if (headerNode) headerNode.textContent = this.header;
      
    this.appendChild(wrapper);

    if (!this.isConnected) this.#attachEvents();

    if (this.opened) {
      this.open();
    }
  }

  #detachEvents() {
    if (this.#topOff) {
      this.#topOff();
      this.#topOff = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    const topNode = this.querySelector(".d-dropdown-top");
    if (topNode) {
      this.#topOff = this.listen(topNode, "click", () => this.toggle());
    }
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    this.#detachEvents();
  }

  onPropChanged(name) {
    if (name === "header") {
      const hNode = this.querySelector(".d-dropdown-header");
      if (hNode) hNode.textContent = this.header;
    }
    if (name === "opened") {
      if (this.opened) {
        this.open();
      } else {
        this.close();
      }
    }
  }

  open() {
    if (this.isOpened) return;
    this.isOpened = true;
    this.opened = true;
    this.classList.add("open");
    this.emit("open");
  }

  close() {
    if (!this.isOpened) return;
    this.isOpened = false;
    this.opened = false;
    this.classList.remove("open");
    this.emit("close");
  }

  toggle() {
    dComponent.triggerHaptic("selection", this);
    if (this.isOpened) {
      this.close();
    } else {
      this.open();
    }
  }
}
dComponent.define(dDropdown);