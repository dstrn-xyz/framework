/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dToggle extends dComponent {
  static form = true;
  static get tag() { return "d-toggle"; }

  static get props() {
    return {
      activeColor: { attribute: "activecolor", type: "string", default: "var(--accent)" },
      textColor: { attribute: "textcolor", type: "string", default: "" },
      textActiveColor: { attribute: "textactivecolor", type: "string", default: "" },
      bgColor: { attribute: "bgcolor", type: "string", default: "var(--container-l)" },
      hoverColor: { attribute: "hovercolor", type: "string", default: "" },
      id: { type: "string", default: "" },
      name: { type: "string", default: "" },
      value: { type: "number", default: 0, form: true }
    };
  }

  #activating = false;
  #track = null;
  #hoverGhost = null;
  #eventsOff = null;
  #userInteraction = false;
  #animEnterTimer = null;
  #animDoneTimer = null;

  mount() {
    this.#updateCSSVars();
    this.renderButtons();
    this.#syncDisabled();
  }

  onPropChanged(name) {
    if (["activeColor", "textColor", "textActiveColor", "bgColor", "hoverColor"].includes(name)) {
      this.#updateCSSVars();
    } else if (name === "disabled") {
      this.#syncDisabled();
    } else if (name === "value") {
      if (this.#activating) return;
      const activeBtn = this.querySelector("button.active");
      if (!activeBtn || Number(activeBtn.getAttribute("toggle-id")) !== this.value) {
        this.selected = this.value;
      }
    }
  }

  #updateCSSVars() {
    this.style.setProperty("--d-toggle-active", this.activeColor);
    this.style.setProperty("--d-toggle-text", this.textColor);
    this.style.setProperty("--d-toggle-text-active", this.textActiveColor);
    this.style.setProperty("--d-toggle-bg", this.bgColor);
    this.style.setProperty("--d-toggle-hover", this.hoverColor);
  }

  get selected() {
    return this.querySelector(".active");
  }

  set selected(val) {
    if (typeof val === "number" || typeof val === "string") {
      const btn = this.querySelector(`button[toggle-id="${val}"]`);
      if (btn) this.#activate(btn);
    } else if (val instanceof HTMLElement) {
      this.#activate(val);
    }
  }

  #ensureTrack() {
    let track = this.querySelector(".d-toggle-track");
    if (track) return track;
    track = document.createElement("div");
    track.className = "d-toggle-track";
    let errorEl = null;
    for (const node of Array.from(this.childNodes)) {
      if (node.classList?.contains("error-message")) {
        errorEl = node;
        continue;
      }
      track.appendChild(node);
    }
    if (errorEl) this.insertBefore(track, errorEl);
    else this.appendChild(track);
    return track;
  }

  #ensureHoverGhost(track) {
    let ghost = track.querySelector(".d-toggle-hover-ghost");
    if (ghost) return ghost;
    ghost = document.createElement("div");
    ghost.className = "d-toggle-hover-ghost";
    track.appendChild(ghost);
    return ghost;
  }

  #syncDisabled() {
    const scope = this.#track || this;
    const isDisabled = Boolean(this.disabled);
    scope.querySelectorAll("button").forEach(btn => {
      btn.disabled = isDisabled;
    });
  }

  renderButtons() {
    let defaultIndex = this.value != null ? this.value : 0;
    const track = this.#ensureTrack();
    this.#track = track;
    this.classList.add("is-mounted");

    const existingBtns = Array.from(track.querySelectorAll("button"));
    if (existingBtns.length > 0) {
      this.#hoverGhost = this.#ensureHoverGhost(track);
      this.selected = defaultIndex;
      return;
    }

    const children = Array.from(track.children).filter(c => c.tagName.toLowerCase() !== "button" && !c.classList?.contains("d-toggle-hover-ghost"));

    children.forEach((child, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("toggle-id", index);
      if (child.hasAttribute("default")) defaultIndex = index;

      Array.from(child.getAttributeNames()).forEach(attr => {
        if (attr.startsWith("toggle-")) {
          btn.setAttribute(attr.replace("toggle-", ""), child.getAttribute(attr));
        }
      });

      btn.classList.add("w-100", "h-100");
      btn.appendChild(child);
      track.appendChild(btn);
    });

    this.#hoverGhost = this.#ensureHoverGhost(track);
    this.selected = defaultIndex;
  }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventsOff = [];
    const btns = Array.from(this.querySelectorAll("button"));
    btns.forEach(btn => {
      this.#eventsOff.push(this.listen(btn, "mouseenter", () => {
        if (this.disabled || btn.classList.contains("active") || this.classList.contains("animating")) {
          if (this.#hoverGhost) this.#hoverGhost.style.opacity = "0";
          return;
        }
        if (this.#hoverGhost) {
          const width = btn.offsetWidth;
          const left = btn.offsetLeft;
          this.#hoverGhost.style.width = `${width}px`;
          this.#hoverGhost.style.transform = `translateX(${left}px)`;
          this.#hoverGhost.style.opacity = "1";
        }
      }));
    });

    this.#eventsOff.push(this.listen(this.#track || this, "mouseleave", () => {
      if (this.#hoverGhost) this.#hoverGhost.style.opacity = "0";
    }));

    this.#eventsOff.push(this.listenAll(btns, "click", (e) => {
      if (this.disabled) return;
      const btn = e.target.closest("button");
      if (!btn) return;
      this.clearError();
      this.#userInteraction = true;
      try {
        this.selected = btn;
      } finally {
        this.#userInteraction = false;
      }
    }));
  }

  #clearAnimation() {
    if (this.#animEnterTimer) {
      this.clearTimeout(this.#animEnterTimer);
      this.#animEnterTimer = null;
    }
    if (this.#animDoneTimer) {
      this.clearTimeout(this.#animDoneTimer);
      this.#animDoneTimer = null;
    }
    this.classList.remove("animating");
    const scope = this.#track || this;
    scope.querySelectorAll(".d-toggle-ghost").forEach(el => el.remove());
    scope.querySelectorAll("button").forEach(btn => btn.classList.remove("d-toggle-entering"));
  }

  #startSlideAnimation(activeBtn, button) {
    const srcLeft = activeBtn.offsetLeft;
    const srcTop = activeBtn.offsetTop;
    const srcWidth = activeBtn.offsetWidth;
    const srcHeight = activeBtn.offsetHeight;

    const tgtLeft = button.offsetLeft;
    const tgtWidth = button.offsetWidth;

    const ghost = document.createElement("div");
    ghost.className = "d-toggle-ghost";
    ghost.style.left = `${srcLeft}px`;
    ghost.style.width = `${srcWidth}px`;
    ghost.style.height = `${srcHeight}px`;
    ghost.style.top = `${srcTop}px`;

    ghost.style.setProperty("--delta-x", `${tgtLeft - srcLeft}px`);
    ghost.style.setProperty("--scale-x", tgtWidth / srcWidth);
    ghost.style.setProperty("--skew-angle", `${tgtLeft > srcLeft ? 10 : -10}deg`);

    (this.#track || this).appendChild(ghost);
    if (this.#hoverGhost) this.#hoverGhost.style.opacity = "0";
    this.classList.add("animating");

    this.#animEnterTimer = this.setTimeout(() => {
      this.#animEnterTimer = null;
      button.classList.add("d-toggle-entering");
    }, 175);

    this.#animDoneTimer = this.setTimeout(() => {
      this.#animDoneTimer = null;
      button.classList.remove("d-toggle-entering");
      this.querySelectorAll("button").forEach(btn => btn.classList.toggle("active", btn === button));
      this.classList.remove("animating");
      ghost.remove();
    }, 350);
  }

  #activate(button) {
    if (this.classList.contains("animating")) {
      this.#clearAnimation();
      this.querySelectorAll("button").forEach(btn => btn.classList.toggle("active", btn === button));
    } else {
      const activeBtn = this.querySelector("button.active");
      if (activeBtn && activeBtn !== button) {
        this.#startSlideAnimation(activeBtn, button);
      } else {
        this.querySelectorAll("button").forEach(btn => btn.classList.toggle("active", btn === button));
      }
    }

    const newVal = Number(button.getAttribute("toggle-id"));
    if (this.value !== newVal) {
      this.#activating = true;
      try {
        this.value = newVal;
      } finally {
        this.#activating = false;
      }
      if (this.#userInteraction) dComponent.triggerHaptic("selection", this);
      if (this.isMounted) this.emit("change", this.value);
    }
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    const wasAnimating = this.classList.contains("animating");
    this.#detachEvents();
    this.#clearAnimation();
    if (wasAnimating) {
      const scope = this.#track || this;
      scope.querySelectorAll("button").forEach(btn => {
        btn.classList.toggle("active", Number(btn.getAttribute("toggle-id")) === this.value);
      });
    }
  }
}
dComponent.define(dToggle);