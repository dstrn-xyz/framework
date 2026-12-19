/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dHoldButton extends dComponent {
  static interactive = true;
  static get tag() { return "d-hold-button"; }

  static get props() {
    return {
      type: { type: "string", default: "button" },
      delay: { type: "number", default: 800 }
    };
  }

  #completed = false;
  #progress = null;
  #btn = null;
  #eventsOff = null;
  #holdTimer = null;

  mount() {
    this.#completed = false;
    this.style.setProperty("--hold-delay", `${this.delay || 800}ms`);

    let btn = this.querySelector("button");
    if (!btn) {
      const children = Array.from(this.childNodes);
      let classes = this.getAttribute("class") || 'btn btn-red';
      classes = classes.split(" ").filter(cls => !cls.startsWith("fs-")).join(" ");

      this.setChildren(`
        <button class="relative">
          <span class="d-hold-progress"></span>
        </button>
      `);

      btn = this.querySelector("button");
      this.#progress = this.querySelector(".d-hold-progress");

      if (btn) {
        btn.type = this.type;
        if (classes) {
          classes.split(" ").filter(Boolean).forEach(c => btn.classList.add(c));
        }
        btn.disabled = Boolean(this.disabled);
        children.forEach(child => btn.appendChild(child));
      }
    } else {
      this.#progress = this.querySelector(".d-hold-progress");
      btn.disabled = Boolean(this.disabled);
    }
    this.#btn = btn;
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
      this.listen(this, "pointerdown", (e) => this.#onPointerDown(e)),
      this.listen(this, "pointerup", (e) => this.#onPointerUp(e)),
      this.listen(this, "pointercancel", (e) => this.#onPointerUp(e)),
      this.listen(this, "pointerleave", (e) => this.#onPointerUp(e)),
      this.listen(this, "keydown", (e) => this.#onKeyDown(e)),
      this.listen(this, "keyup", (e) => this.#onKeyUp(e)),
      this.listen(this, "blur", (e) => this.#onPointerUp(e)),
      this.listen(this, "focusout", (e) => this.#onPointerUp(e)),
      this.#btn ? this.listen(this.#btn, "blur", (e) => this.#onPointerUp(e)) : null,
      this.#progress ? this.listen(this.#progress, "transitionend", (e) => this.#onTransitionEnd(e)) : null,
      this.#btn ? this.listen(this.#btn, "click", (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
      }, { capture: true }) : null,
      this.listen(this, "click", (e) => {
        if (!this.disabled) return;
        e?.preventDefault?.();
        e?.stopImmediatePropagation?.();
      }, { capture: true })
    ].filter(Boolean);
  }

  connected() {
    this.#attachEvents();
  }

  #cancelHold() {
    if (this.#holdTimer) {
      this.clearTimeout(this.#holdTimer);
      this.#holdTimer = null;
    }
    this.removeAttribute("holding");
  }

  destroy() {
    this.#detachEvents();
    this.#cancelHold();
  }

  onPropChanged(name) {
    if (name === "delay") {
      this.style.setProperty("--hold-delay", `${this.delay}ms`);
    } else if (name === "disabled") {
      const isDisabled = Boolean(this.disabled);
      if (this.#btn) this.#btn.disabled = isDisabled;
      if (isDisabled) this.#cancelHold();
    } else if (name === "type" && this.#btn) {
      this.#btn.type = this.type;
    }
  }

  #onKeyDown(e) {
    if (this.disabled) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.repeat) return;
    if (this.hasAttribute("holding")) return;
    e.preventDefault();
    e.stopImmediatePropagation();

    this.#completed = false;
    this.setAttribute("holding", "");
    dComponent.triggerHaptic("selection", this);
    if (this.#holdTimer) this.clearTimeout(this.#holdTimer);
    this.#holdTimer = this.setTimeout(() => this.#completeHold(), (this.delay || 800) + 50);
  }

  #onKeyUp(e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    this.#cancelHold();
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  #onPointerDown(e) {
    if (this.disabled) return;
    if (this.hasAttribute("holding")) return;
    e.preventDefault();
    e.stopImmediatePropagation();

    // capture keeps the hold alive when a finger drifts off the button
    if (this.#btn && typeof this.#btn.setPointerCapture === "function" && e.pointerId !== undefined) {
      try {
        this.#btn.setPointerCapture(e.pointerId);
      } catch {
        // capture is best effort, the hold still works without it
      }
    }

    this.#completed = false;
    this.setAttribute("holding", "");
    dComponent.triggerHaptic("selection", this);
    if (this.#holdTimer) this.clearTimeout(this.#holdTimer);
    this.#holdTimer = this.setTimeout(() => this.#completeHold(), (this.delay || 800) + 50);
  }

  #onPointerUp(e) {
    this.#cancelHold();
    if (e?.cancelable) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }

  #completeHold() {
    if (this.disabled || !this.hasAttribute("holding") || this.#completed) return;
    this.#completed = true;
    this.#cancelHold();
    dComponent.triggerHaptic("impact", this);
    this.dispatchEvent(new Event("click", { bubbles: true }));

    if (this.type === "submit") {
      this.closest("form")?.requestSubmit();
    }
  }

  #onTransitionEnd(e) {
    if (e.propertyName !== "transform") return;
    if (!this.hasAttribute("holding") || this.#completed) return;

    const progress = this.#progress.getBoundingClientRect().width;
    const total = this.#btn.getBoundingClientRect().width;

    if (progress >= total * 0.9) {
      this.#completeHold();
    }
  }
}
dComponent.define(dHoldButton);
