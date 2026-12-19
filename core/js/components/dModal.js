/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dModal extends dComponent {
  static get tag() { return "d-modal"; }

  static get props() {
    return {
      opened: { type: "boolean", default: false },
      persistent: { type: "boolean", default: false }
    };
  }

  #destroying = false;
  #pointerDownTarget = null;
  #eventsOff = null;
  #resolveDestroy = null;

  mount() {
    this.#destroying = false;
    this.isOpened = false;
    this.#pointerDownTarget = null;

    let wrapper = Array.from(this.children).find(c => c.classList?.contains("d-modal-wrapper"));
    if (!wrapper) {
      const children = Array.from(this.children);
      wrapper = document.createElement("div");
      wrapper.classList.add("d-modal-wrapper");
      const content = document.createElement("div");
      content.classList.add("d-modal-content");

      children.forEach(child => content.appendChild(child));
      wrapper.appendChild(content);
      this.setChildren(wrapper);
    }
    if (!this.isConnected) this.#attachEvents();

    if (this.opened) this.open();
  }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventsOff = [
      this.listen(this, "pointerdown", (e) => {
        this.#pointerDownTarget = e.target;
      }),
      this.listen(this, "click", (e) => {
        if (this.#pointerDownTarget === this && e.target === this) {
          if (this.persistent) {
            this.close();
          } else {
            this.destroy();
          }
        }
        this.#pointerDownTarget = null;
        e.stopPropagation();
      }),
      this.listen(this, "wheel", (e) => {
        if (!e.target.closest(".d-modal-wrapper")) {
          e.preventDefault();
        }
      }, { passive: false }),
      this.listen(this, "touchmove", (e) => {
        if (!e.target.closest(".d-modal-wrapper")) {
          e.preventDefault();
        }
      }, { passive: false })
    ];
  }

  connected() {
    this.#destroying = false;
    this.#attachEvents();
  }

  onPropChanged(name) {
    if (this.#destroying) return;
    if (name === "opened") {
      if (this.opened !== this.isOpened) {
        if (this.opened) {
          this.open();
        } else {
          this.close();
        }
      }
    }
  }

  open() {
    if (this.#destroying || this.isOpened) return;
    this.isOpened = true;
    if (!this.opened) this.opened = true;

    this.classList.remove("closing");
    this.classList.add("open");

    this.emit("open");
  }

  close() {
    if (!this.isOpened) return;
    this.isOpened = false;
    if (this.opened) this.opened = false;

    this.classList.remove("open");
    this.classList.add("closing");

    let delay = 200;
    const wrapper = this.querySelector?.(".d-modal-wrapper");
    if (wrapper && typeof getComputedStyle === "function") {
      const parsed = parseFloat(getComputedStyle(wrapper)?.animationDuration);
      if (Number.isFinite(parsed) && parsed > 0) delay = Math.round(parsed * 1000);
    }

    this.setTimeout(() => {
      if (!this.isOpened) {
        this.classList.remove("closing");
        this.emit("close");
      }
    }, delay);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.#resolveDestroy) {
      this.#resolveDestroy();
      this.#resolveDestroy = null;
    }
  }

  async destroy() {
    if (this.#destroying) return;
    this.#destroying = true;
    this.#detachEvents();
    if (!this.isOpened || !this.isConnected) {
      this.remove();
      return;
    }
    this.close();
    await new Promise(resolve => {
      if (!this.isConnected) {
        resolve();
        return;
      }
      this.#resolveDestroy = resolve;
      let offClose = null;
      const onClose = (e) => {
        if (e && e.target !== this) return;
        if (offClose) offClose();
        this.#resolveDestroy = null;
        resolve();
      };
      offClose = this.listen(this, "close", onClose);
    });
    this.remove();
  }
}

dComponent.define(dModal);
