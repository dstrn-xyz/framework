/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dPopover extends dComponent {
  static get tag() { return "d-popover"; }

  static get props() {
    return {
      opened: { type: "boolean", default: false },
      trigger: { type: "string", default: "click" },
      side: { type: "string", default: "bottom" },
      align: { type: "string", default: "start" },
      offset: { type: "number", default: 8 },
      matchWidth: { type: "boolean", default: false, attribute: "match-width", syncAttr: true },
      hoverDelay: { type: "number", default: 120, attribute: "hover-delay" },
      target: { type: "string", default: "" },
      closeOnClickOutside: { type: "boolean", default: true, attribute: "close-on-click-outside" },
      closeOnEscape: { type: "boolean", default: true, attribute: "close-on-escape" },
      exclusive: { type: "boolean", default: true },
      unstyled: { type: "boolean", default: false, syncAttr: true }
    };
  }

  static #instances = new Set();
  static #handledEscapes = new WeakSet();

  #portal = null;
  #surface = null;
  #triggerWrap = null;
  #isOpen = false;
  #closingTimer = null;
  #hoverTimer = null;
  #repositionRaf = null;
  #customAnchor = null;
  #activeOffs = [];
  #triggerOffs = null;
  #resizeObserver = null;
  #resolvedSide = null;
  #lastObservedSurfaceH = 0;

  static closeAll(except = null) {
    for (const inst of dPopover.#instances) {
      if (inst === except || !inst.#isOpen) continue;
      if (except && inst.#containsDescendant(except)) continue;
      inst.close();
    }
  }

  get portal() { return this.#portal || null; }
  get surface() { return this.#surface || null; }
  get isOpened() { return Boolean(this.#isOpen); }

  mount() {
    dPopover.#instances.add(this);
    this.#isOpen = false;
    this.#closingTimer = null;
    this.#hoverTimer = null;
    this.#repositionRaf = null;
    this.#customAnchor = null;
    this.#activeOffs = [];
    this.#resizeObserver = null;
    this.#resolvedSide = null;
    this.#lastObservedSurfaceH = 0;

    const existingPortal = Array.from(this.children).find(
      c => c.classList?.contains("d-popover-portal")
    );
    if (existingPortal) {
      this.#portal = existingPortal;
      this.#surface = existingPortal.querySelector(".d-popover-surface");
      this.#triggerWrap = Array.from(this.children).find(
        c => c.classList?.contains("d-popover-trigger")
      ) || null;
      this.#attachTriggerEvents();
      if (this.opened) this.open();
      return;
    }

    const { triggerNodes, contentNodes } = this.#partitionChildren();

    const triggerWrap = document.createElement("div");
    triggerWrap.className = "d-popover-trigger";
    for (const n of triggerNodes) triggerWrap.appendChild(n);

    const portal = document.createElement("div");
    portal.className = "d-popover-portal";
    portal.setAttribute("popover", "manual");

    const surface = document.createElement("div");
    surface.className = "d-popover-surface";
    for (const n of contentNodes) surface.appendChild(n);
    portal.appendChild(surface);

    const nodes = [];
    if (triggerNodes.length > 0) {
      nodes.push(triggerWrap);
      this.#triggerWrap = triggerWrap;
    } else {
      this.#triggerWrap = null;
    }
    nodes.push(portal);

    this.setChildren(nodes);
    this.#portal = portal;
    this.#surface = surface;

    this.#attachTriggerEvents();
    if (this.opened) this.open();
  }

  #partitionChildren() {
    const children = Array.from(this.children);
    const slottedTriggers = children.filter(c => c.getAttribute?.("slot") === "trigger");
    const slottedContents = children.filter(c => c.getAttribute?.("slot") === "content");

    if (slottedTriggers.length > 0 || slottedContents.length > 0) {
      const contentNodes = slottedContents.length > 0
        ? slottedContents
        : children.filter(c => c.getAttribute?.("slot") !== "trigger");
      return { triggerNodes: slottedTriggers, contentNodes };
    }

    if (this.target || this.trigger === "manual" || this.getAttribute?.("trigger") === "manual") {
      return { triggerNodes: [], contentNodes: children };
    }

    if (children.length === 0) {
      return { triggerNodes: [], contentNodes: [] };
    }

    return {
      triggerNodes: [children[0]],
      contentNodes: children.slice(1)
    };
  }

  #containsDescendant(other) {
    if (!other) return false;
    if (this.contains(other) || this.#portal?.contains(other)) return true;
    const otherAnchor = typeof other.getAnchor === "function" ? other.getAnchor() : null;
    return Boolean(otherAnchor && this.#portal?.contains(otherAnchor));
  }

  setAnchor(el) {
    this.#customAnchor = el || null;
    this.#attachTriggerEvents();
    if (this.#isOpen) this.#scheduleReposition();
  }

  getAnchor() {
    if (this.#customAnchor) return this.#customAnchor;
    if (this.target) {
      try {
        const found = document.querySelector(this.target);
        if (found) return found;
      } catch {}
    }
    if (this.#triggerWrap) {
      return this.#triggerWrap.firstElementChild || this.#triggerWrap.children?.[0] || this.#triggerWrap;
    }
    return this;
  }

  #detachTriggerEvents() {
    if (this.#triggerOffs) {
      for (const off of this.#triggerOffs) off();
      this.#triggerOffs = null;
    }
  }

  #attachTriggerEvents() {
    this.#detachTriggerEvents();
    this.#triggerOffs = [];

    const mode = this.trigger || "click";
    if (mode === "manual") return;

    const anchor = this.getAnchor();
    if (!anchor || typeof anchor.addEventListener !== "function") return;

    if (mode === "click") {
      this.#triggerOffs.push(this.listen(anchor, "click", (e) => {
        e.stopPropagation();
        this.toggle();
      }));
      return;
    }

    if (mode === "hover") {
      const scheduleOpen = () => {
        this.#clearHoverTimer();
        if (this.#isOpen) return;
        const delay = Math.max(0, Number(this.hoverDelay) || 0);
        this.#hoverTimer = this.setTimeout(() => this.open(), delay);
      };

      const scheduleClose = () => {
        this.#clearHoverTimer();
        const delay = Math.max(0, Number(this.hoverDelay) || 0);
        this.#hoverTimer = this.setTimeout(() => this.close(), delay);
      };

      this.#triggerOffs.push(this.listen(anchor, "pointerenter", scheduleOpen));
      this.#triggerOffs.push(this.listen(anchor, "pointerleave", scheduleClose));
      this.#triggerOffs.push(this.listen(anchor, "focusin", scheduleOpen));
      this.#triggerOffs.push(this.listen(anchor, "focusout", scheduleClose));

      if (this.#portal) {
        this.#triggerOffs.push(this.listen(this.#portal, "pointerenter", () => this.#clearHoverTimer()));
        this.#triggerOffs.push(this.listen(this.#portal, "pointerleave", scheduleClose));
      }
    }
  }

  #clearHoverTimer() {
    if (this.#hoverTimer) {
      this.clearTimeout(this.#hoverTimer);
      this.#hoverTimer = null;
    }
  }

  #attachOpenListeners() {
    this.#detachOpenListeners();
    this.#activeOffs = [];

    const onScrollOrResize = (e) => {
      if (e?.target && this.#portal?.contains(e.target)) return;
      this.#scheduleReposition();
    };
    this.#activeOffs.push(this.listen(window, "scroll", onScrollOrResize, { capture: true, passive: true }));
    this.#activeOffs.push(this.listen(window, "resize", onScrollOrResize, { passive: true }));

    if (this.closeOnClickOutside) {
      this.#activeOffs.push(this.listen(document, "pointerdown", (e) => {
        if (!this.#isOpen) return;
        const target = e.target;
        if (this.#isInsideOwnTree(target)) return;
        this.close();
      }, { capture: true }));
    }

    if (this.closeOnEscape) {
      this.#activeOffs.push(this.listen(document, "keydown", (e) => {
        if (!this.#isOpen || e.key !== "Escape" || dPopover.#handledEscapes.has(e)) return;
        if (this.#hasOpenDescendant()) return;
        dPopover.#handledEscapes.add(e);
        const focusedInside = this.#portal?.contains(document.activeElement);
        this.close();
        if (focusedInside) {
          const anchor = this.getAnchor();
          if (anchor && typeof anchor.focus === "function") anchor.focus();
        }
      }));
    }

    if (typeof ResizeObserver !== "undefined") {
      this.#lastObservedSurfaceH = Math.round(this.#surface?.offsetHeight || 0);
      this.#resizeObserver = new ResizeObserver((entries) => {
        let shouldReposition = false;
        for (const entry of entries) {
          if (this.#onResizeEntry(entry)) shouldReposition = true;
        }
        if (shouldReposition) this.#scheduleReposition();
      });
      const anchor = this.getAnchor();
      if (anchor && ((typeof Element !== "undefined" && anchor instanceof Element) || anchor.nodeType === 1)) {
        this.#resizeObserver.observe(anchor);
      }
      if (this.#surface) this.#resizeObserver.observe(this.#surface);
    }
  }

  #onResizeEntry(entry) {
    if (entry.target !== this.#surface) return true;
    const newH = Math.round(entry.contentRect?.height || 0);
    if (newH !== this.#lastObservedSurfaceH) {
      this.#lastObservedSurfaceH = newH;
      return true;
    }
    return false;
  }

  #hasOpenDescendant() {
    for (const inst of dPopover.#instances) {
      if (inst === this || !inst.#isOpen) continue;
      if (this.#containsDescendant(inst)) return true;
    }
    return false;
  }

  #isInsideOwnTree(target) {
    if (!target) return false;
    const anchor = this.getAnchor();
    if (this.contains(target) || this.#portal?.contains(target)) return true;
    if (anchor && (anchor === target || anchor.contains?.(target))) return true;

    for (const inst of dPopover.#instances) {
      if (inst === this || !inst.#isOpen) continue;
      if (!this.#containsDescendant(inst)) continue;
      if (inst.#portal?.contains(target)) return true;
    }
    return false;
  }

  #detachOpenListeners() {
    if (this.#activeOffs) {
      for (const off of this.#activeOffs) off();
      this.#activeOffs = [];
    }
    if (this.#resizeObserver) {
      this.#resizeObserver.disconnect();
      this.#resizeObserver = null;
    }
    if (this.#repositionRaf) {
      this.cancelAnimationFrame(this.#repositionRaf);
      this.#repositionRaf = null;
    }
  }

  connected() {
    dPopover.#instances.add(this);
    this.#attachTriggerEvents();
    if (this.#isOpen) {
      this.#showTopLayer();
      this.#attachOpenListeners();
      this.#scheduleReposition();
    }
  }

  destroy() {
    dPopover.#instances.delete(this);
    this.#clearHoverTimer();
    if (this.#closingTimer) {
      this.clearTimeout(this.#closingTimer);
      this.#closingTimer = null;
    }
    this.#detachTriggerEvents();
    this.#detachOpenListeners();
    this.#hideTopLayer();
  }

  onPropChanged(name) {
    if (name === "opened") {
      if (this.opened && !this.#isOpen) this.open();
      else if (!this.opened && this.#isOpen) this.close();
      return;
    }
    if (name === "trigger" || name === "target") {
      this.#attachTriggerEvents();
    }
    if (this.#isOpen && (name === "side" || name === "align" || name === "offset" || name === "matchWidth")) {
      this.#scheduleReposition();
    }
  }

  #showTopLayer() {
    if (!this.#portal) return;
    if (typeof this.#portal.showPopover === "function") {
      try {
        if (!this.#portal.matches?.(":popover-open")) {
          this.#portal.showPopover();
        }
      } catch {}
    }
  }

  #hideTopLayer() {
    if (!this.#portal) return;
    if (typeof this.#portal.hidePopover === "function") {
      try {
        if (this.#portal.matches?.(":popover-open")) {
          this.#portal.hidePopover();
        }
      } catch {}
    }
  }

  open() {
    if (this.#isOpen || !this.#portal) return;
    this.#clearHoverTimer();
    if (this.#closingTimer) {
      this.clearTimeout(this.#closingTimer);
      this.#closingTimer = null;
    }

    if (this.exclusive) dPopover.closeAll(this);

    this.#isOpen = true;
    this.opened = true;
    this.classList.add("open");
    this.#portal.classList.remove("closing");
    this.#showTopLayer();
    this.reposition();
    this.#portal.classList.add("open");

    this.#attachOpenListeners();
    this.emit("open");
  }

  close() {
    if (!this.#isOpen || !this.#portal) return;
    this.#clearHoverTimer();

    for (const inst of dPopover.#instances) {
      if (inst !== this && inst.#isOpen && this.#containsDescendant(inst)) {
        inst.close();
      }
    }

    this.#isOpen = false;
    this.opened = false;
    this.#resolvedSide = null;
    this.classList.remove("open");
    this.#detachOpenListeners();

    this.#portal.classList.remove("open");
    this.#portal.classList.add("closing");
    this.emit("close");

    let delay = 150;
    if (this.#surface && typeof getComputedStyle === "function") {
      const parsed = parseFloat(getComputedStyle(this.#surface)?.animationDuration);
      if (Number.isFinite(parsed) && parsed > 0) delay = Math.round(parsed * 1000);
    }

    if (this.#closingTimer) this.clearTimeout(this.#closingTimer);
    this.#closingTimer = this.setTimeout(() => {
      this.#closingTimer = null;
      if (this.#isOpen || !this.#portal) return;
      this.#portal.classList.remove("closing");
      this.#hideTopLayer();
    }, delay);
  }

  toggle() {
    if (this.#isOpen) this.close();
    else this.open();
  }

  #scheduleReposition() {
    if (!this.#isOpen || this.#repositionRaf) return;
    this.#repositionRaf = this.requestAnimationFrame(() => {
      this.#repositionRaf = null;
      if (this.#isOpen) this.reposition();
    });
  }

  #resolveLogicalSide(rawSide) {
    const s = String(rawSide || "bottom").toLowerCase();
    if (s !== "inline-start" && s !== "inline-end") return s;
    const isRtl = typeof getComputedStyle === "function" && getComputedStyle(this)?.direction === "rtl";
    if (s === "inline-start") return isRtl ? "right" : "left";
    return isRtl ? "left" : "right";
  }

  reposition() {
    if (!this.#portal || !this.#surface) return;
    const anchor = this.getAnchor();
    if (!anchor || typeof anchor.getBoundingClientRect !== "function") return;

    const anchorRect = anchor.getBoundingClientRect();
    const surfaceW = this.#surface.offsetWidth || this.#surface.getBoundingClientRect?.().width || 0;
    const surfaceH = this.#surface.offsetHeight || this.#surface.getBoundingClientRect?.().height || 0;
    const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
    const pad = 8;
    const gap = Number.isFinite(Number(this.offset)) ? Number(this.offset) : 8;

    const panelW = this.matchWidth ? anchorRect.width : surfaceW;
    const panelH = surfaceH;

    const preferred = this.#resolveLogicalSide(this.side);
    const side = this.#pickSide(preferred, anchorRect, panelW, panelH, vw, vh, gap, pad);
    const align = String(this.align || "start").toLowerCase();

    const coords = this.#computeCoords(side, align, anchorRect, panelW, panelH, vw, vh, gap, pad);
    const origin = this.#computeOrigin(side, align);

    if (this.matchWidth) {
      const targetW = `${Math.round(anchorRect.width)}px`;
      if (this.#portal.style.width !== targetW) this.#portal.style.width = targetW;
    } else if (this.#portal.style.width) {
      this.#portal.style.width = "";
    }

    this.#portal.style.transform = `translate3d(${Math.round(coords.x)}px, ${Math.round(coords.y)}px, 0)`;
    this.#surface.style.transformOrigin = origin;
    this.#resolvedSide = side;
    if (this.#portal.getAttribute("side") !== side) {
      this.#portal.setAttribute("side", side);
    }
  }

  #pickSide(preferred, a, panelW, panelH, vw, vh, gap, pad) {
    const current = this.#resolvedSide || preferred;
    const hyst = 32;

    if ((preferred === "bottom" || preferred === "top") && vh) {
      const spaceBelow = vh - a.bottom - pad;
      const spaceAbove = a.top - pad;

      if (current === "bottom") {
        if (panelH + gap > spaceBelow && spaceAbove > spaceBelow + hyst) {
          return "top";
        }
        return "bottom";
      }

      if (current === "top") {
        if (panelH + gap > spaceAbove && spaceBelow > spaceAbove + hyst) {
          return "bottom";
        }
        return "top";
      }
    }

    if ((preferred === "right" || preferred === "left") && vw) {
      const spaceRight = vw - a.right - pad;
      const spaceLeft = a.left - pad;

      if (current === "right") {
        if (panelW + gap > spaceRight && spaceLeft > spaceRight + hyst) {
          return "left";
        }
        return "right";
      }

      if (current === "left") {
        if (panelW + gap > spaceLeft && spaceRight > spaceLeft + hyst) {
          return "right";
        }
        return "left";
      }
    }

    return preferred;
  }

  #computeCoords(side, align, a, panelW, panelH, vw, vh, gap, pad) {
    let x = 0;
    let y = 0;

    if (side === "top" || side === "bottom") {
      y = side === "bottom" ? a.bottom + gap : a.top - panelH - gap;
      if (side === "top") {
        y = Math.max(pad, y);
      } else if (vh && y + panelH > vh - pad) {
        y = Math.max(pad, vh - panelH - pad);
      }
      if (align === "center") x = a.left + (a.width - panelW) / 2;
      else if (align === "end") x = a.right - panelW;
      else x = a.left;

      if (vw) {
        x = Math.max(pad, Math.min(x, vw - panelW - pad));
      }
      return { x, y };
    }

    x = side === "right" ? a.right + gap : a.left - panelW - gap;
    if (side === "left") {
      x = Math.max(pad, x);
    } else if (vw && x + panelW > vw - pad) {
      x = Math.max(pad, vw - panelW - pad);
    }
    if (align === "center") y = a.top + (a.height - panelH) / 2;
    else if (align === "end") y = a.bottom - panelH;
    else y = a.top;

    const anchorOnScreenY = !vh || (a.bottom > 0 && a.top < vh);
    if (vh && anchorOnScreenY) {
      y = Math.max(pad, Math.min(y, vh - panelH - pad));
    }
    return { x, y };
  }

  #computeOrigin(side, align) {
    const hMap = { start: "left", center: "center", end: "right" };
    const vMap = { start: "top", center: "center", end: "bottom" };
    const hAlign = this.matchWidth ? "center" : (hMap[align] || "center");
    if (side === "bottom") return `top ${hAlign}`;
    if (side === "top") return `bottom ${hAlign}`;
    if (side === "right") return `${vMap[align] || "top"} left`;
    if (side === "left") return `${vMap[align] || "top"} right`;
    return "top center";
  }
}

dComponent.define(dPopover);
