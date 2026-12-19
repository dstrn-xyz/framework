/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dContextMenu extends dComponent {
  static get tag() { return "d-context-menu"; }

  static get props() {
    return {
      opened: { type: "boolean", default: false },
      parent: { type: "string", default: "" },
      haptic: { type: "string", default: "", syncAttr: true, omitEmpty: true, skipRender: true }
    };
  }

  static #instances = new Set();

  #popover = null;
  #eventsOff = null;
  #parentEl = null;

  static closeAll(except = null) {
    for (const el of dContextMenu.#instances) {
      if (el !== except && typeof el.close === "function") el.close();
    }
  }

  mount() {
    dContextMenu.#instances.add(this);
    this.close = this.close.bind(this);

    const children = Array.from(this.children);
    const popover = document.createElement("d-popover");
    popover.setAttribute("trigger", "manual");
    popover.setAttribute("unstyled", "");
    popover.setAttribute("side", "bottom");
    popover.setAttribute("align", "start");
    popover.setAttribute("offset", "0");

    const wrapper = document.createElement("div");
    wrapper.classList.add("context-wrapper");

    children.forEach(child => {
      const newChild = document.createElement("div");
      newChild.classList.add("context-element");
      newChild.appendChild(child);
      wrapper.appendChild(newChild);
    });

    popover.appendChild(wrapper);
    this.setChildren(popover);
    this.#popover = popover;

    popover.mountSync?.();

    if (!this.isConnected) this.#attachEvents();

    if (this.opened) this.open();
  }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
  }

  #isHapticOptedOut() {
    if (this.#parentEl && typeof this.#parentEl.closest === "function" && this.#parentEl.closest('[haptic="false"]')) return true;
    return Boolean(typeof this.closest === "function" && this.closest('[haptic="false"]'));
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventsOff = [];

    this.#parentEl = this.parent ? document.querySelector(this.parent) : this.parentElement;
    if (!this.#parentEl) this.#parentEl = document.body;

    this.#eventsOff.push(this.listen(this.#parentEl, "contextmenu", (e) => {
      e.preventDefault();
      if (!this.#isHapticOptedOut()) dComponent.triggerHaptic("selection", this);
      this.toggle(e);
    }));

    if (this.#popover) {
      this.#eventsOff.push(this.listen(this.#popover, "close", () => {
        if (this.opened) {
          this.opened = false;
          this.classList.remove("open");
          this.emit("close");
        }
      }));
    }

    const contextElements = this.querySelectorAll(".context-element");
    contextElements.forEach(contextElement => {
      this.#eventsOff.push(this.listen(contextElement, "click", () => {
        if (!this.#isHapticOptedOut()) dComponent.triggerHaptic("selection", this);
        this.close();
        this.emit("click", contextElement);
      }));
    });
  }

  connected() {
    dContextMenu.#instances.add(this);
    this.#attachEvents();
  }

  onPropChanged(name) {
    if (name === "opened") {
      if (this.opened) {
        this.open();
      } else {
        this.close();
      }
    }
    if (name === "parent") {
      this.#attachEvents();
    }
  }

  toggle(e = null) {
    if (this.opened || this.classList.contains("open")) {
      this.close();
    } else {
      this.open(e);
    }
  }

  #resolveAnchor(e) {
    if (e && typeof e.clientX === "number") {
      const x = e.clientX;
      const y = e.clientY;
      return {
        getBoundingClientRect: () => ({
          left: x,
          top: y,
          right: x,
          bottom: y,
          width: 0,
          height: 0
        })
      };
    }
    return this.#parentEl || this;
  }

  open(e = null) {
    if (!e && this.opened && this.classList.contains("open")) return;
    dContextMenu.closeAll(this);

    if (e && typeof e.clientX === "number") {
      this.style.left = `${Math.round(e.clientX)}px`;
      this.style.top = `${Math.round(e.clientY)}px`;
    }

    if (this.#popover) {
      this.#popover.setAnchor(this.#resolveAnchor(e));
      this.#popover.open();
    }

    this.classList.remove("closing");
    this.classList.add("open");
    this.opened = true;
    this.emit("open");
  }

  close(e = null) {
    if (e && e.target === this) return;
    if (!this.opened && !this.classList.contains("open")) return;

    this.classList.remove("open");
    this.opened = false;

    if (this.#popover && typeof this.#popover.close === "function") {
      this.#popover.close();
    }

    this.emit("close");
  }

  destroy() {
    dContextMenu.#instances.delete(this);
    this.#detachEvents();
    if (this.#popover) this.#popover.destroy();
  }
}

dComponent.define(dContextMenu);
