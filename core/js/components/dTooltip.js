/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dTooltip extends dComponent {
  static get tag() { return "d-tooltip"; }

  static get props() {
    return {
      text: { type: "string", default: "" },
      shortcut: { type: "string", default: "" },
      side: { type: "string", default: "top" },
      align: { type: "string", default: "center" },
      delay: { type: "number", default: 150 },
      offset: { type: "number", default: 6 },
      disabled: { type: "boolean", default: false, syncAttr: true, skipRender: true }
    };
  }

  static #instances = new Set();

  #popover = null;
  #triggerWrap = null;
  #bubble = null;
  #customAnchor = null;
  #customContentNodes = null;
  #popoverOffs = null;

  static closeAll(except = null) {
    for (const inst of dTooltip.#instances) {
      if (inst !== except && inst.isOpened) inst.close();
    }
  }

  get isOpened() {
    return Boolean(this.#popover?.isOpened);
  }

  get popover() {
    return this.#popover || null;
  }

  get trigger() {
    return this.#triggerWrap || null;
  }

  setAnchor(el) {
    this.#customAnchor = el || null;
    if (this.#popover && typeof this.#popover.setAnchor === "function") {
      this.#popover.setAnchor(el);
    }
  }

  getAnchor() {
    return this.#customAnchor || this.#triggerWrap || null;
  }

  mount() {
    dTooltip.#instances.add(this);
    this.#popoverOffs = null;
    this.#partitionAndMount();
  }

  #partitionAndMount() {
    const rawChildren = Array.from(this.children);
    const existingPortal = rawChildren.find(c => c.tagName?.toLowerCase() === "d-popover");
    if (existingPortal) {
      this.#popover = existingPortal;
      this.#triggerWrap = rawChildren.find(c => c.classList?.contains("d-tooltip-trigger")) || null;
      this.#bubble = existingPortal.querySelector(".d-tooltip-bubble");
      return;
    }

    const slottedTriggers = rawChildren.filter(c => c.getAttribute?.("slot") === "trigger");
    const slottedContents = rawChildren.filter(c => c.getAttribute?.("slot") === "content");

    let triggerNodes = [];
    let customContentNodes = [];

    if (slottedTriggers.length > 0 || slottedContents.length > 0) {
      triggerNodes = slottedTriggers;
      customContentNodes = slottedContents;
    } else {
      triggerNodes = rawChildren;
    }

    const triggerWrap = document.createElement("div");
    triggerWrap.className = "d-tooltip-trigger";
    for (const node of triggerNodes) {
      triggerWrap.appendChild(node);
    }

    const bubble = document.createElement("div");
    bubble.className = "d-tooltip-bubble";
    bubble.setAttribute("slot", "content");

    this.#bubble = bubble;
    this.#customContentNodes = customContentNodes;
    this.#renderBubbleContent();

    const PopoverCtor = customElements.get("d-popover");
    const popover = PopoverCtor ? new PopoverCtor() : document.createElement("d-popover");
    popover.setAttribute("trigger", (this.disabled || !this.#hasContent()) ? "manual" : "hover");
    popover.setAttribute("hover-delay", String(this.delay || 150));
    popover.setAttribute("side", this.side || "top");
    popover.setAttribute("align", this.align || "center");
    popover.setAttribute("offset", String(this.offset ?? 6));
    popover.setAttribute("unstyled", "");
    popover.exclusive = false;
    popover.appendChild(bubble);

    this.setChildren([triggerWrap, popover]);

    popover.mountSync?.();
    if (this.#customAnchor) {
      popover.setAnchor?.(this.#customAnchor);
    } else {
      popover.setAnchor?.(triggerWrap);
    }

    this.#triggerWrap = triggerWrap;
    this.#popover = popover;
  }

  #renderBubbleContent() {
    if (!this.#bubble) return;
    if (this.#customContentNodes && this.#customContentNodes.length > 0) {
      this.#bubble.replaceChildren(...this.#customContentNodes);
      return;
    }

    const items = [];
    if (this.text) {
      const textSpan = document.createElement("span");
      textSpan.className = "d-tooltip-text";
      textSpan.textContent = this.text;
      items.push(textSpan);
    }

    if (this.shortcut) {
      const keyEl = document.createElement("d-key");
      keyEl.setAttribute("value", this.shortcut);
      keyEl.textContent = this.shortcut;
      keyEl.mountSync?.();
      items.push(keyEl);
    }

    this.#bubble.replaceChildren(...items);
  }

  #bindPopoverEvents() {
    if (this.#popoverOffs) {
      for (const off of this.#popoverOffs) off();
      this.#popoverOffs = null;
    }
    if (!this.#popover) return;
    this.#popoverOffs = [
      this.listen(this.#popover, "open", (e) => {
        if (e.target === this.#popover) e.stopPropagation?.();
        if (this.disabled) {
          this.#popover.close();
          return;
        }
        this.emit("open");
      }),
      this.listen(this.#popover, "close", (e) => {
        if (e.target === this.#popover) e.stopPropagation?.();
        this.emit("close");
      })
    ];
  }

  #hasContent() {
    if (this.#customContentNodes && this.#customContentNodes.length > 0) return true;
    return Boolean(this.text || this.shortcut);
  }

  open() {
    if (this.disabled || !this.#hasContent()) return;
    this.#popover?.open?.();
  }

  close() {
    this.#popover?.close?.();
  }

  toggle() {
    if (this.isOpened) this.close();
    else this.open();
  }

  connected() {
    dTooltip.#instances.add(this);
    if (this.#popover && !this.#popover.parentNode) {
      this.appendChild(this.#popover);
    }
    this.#bindPopoverEvents();
  }

  destroy() {
    dTooltip.#instances.delete(this);
    if (this.#popoverOffs) {
      for (const off of this.#popoverOffs) off();
      this.#popoverOffs = null;
    }
    this.#popover?.destroy?.();
  }

  onPropChanged(name) {
    if (name === "disabled") {
      if (this.disabled && this.isOpened) this.close();
      if (this.#popover) {
        this.#popover.setAttribute("trigger", (this.disabled || !this.#hasContent()) ? "manual" : "hover");
      }
      return;
    }
    if (name === "text" || name === "shortcut") {
      this.#renderBubbleContent();
      if (this.#popover) {
        this.#popover.setAttribute("trigger", (this.disabled || !this.#hasContent()) ? "manual" : "hover");
        if (!this.#hasContent() && this.isOpened) this.close();
      }
      return;
    }
    if (this.#popover) {
      if (name === "side" || name === "align" || name === "offset") {
        this.#popover.setAttribute(name, String(this[name]));
      }
      if (name === "delay") {
        this.#popover.setAttribute("hover-delay", String(this.delay));
      }
    }
  }
}

dComponent.define(dTooltip);
