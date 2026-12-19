/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dSidebar extends dComponent {
  static get tag() { return "d-sidebar"; }

  static get props() {
    return {
      side: { type: "string", default: "left" },
      collapsible: { type: "string", default: "offcanvas" },
      variant: { type: "string", default: "sidebar" },
      opened: { type: "boolean", default: true },
      breakpoint: { type: "string", default: "md" },
      shortcut: { type: "string", default: "cmd+b" },
      persist: { type: "string", default: "" },
      contained: { type: "boolean", default: false, syncAttr: true },
      toggleButton: { attribute: "toggle-button", type: "boolean", default: true }
    };
  }

  static #itemTooltips = new WeakMap();

  #isMobile = false;
  #mobileOpen = false;
  #spacer = null;
  #backdrop = null;
  #wrapper = null;
  #inner = null;
  #toggleBtn = null;
  #toggleBtnIcon = null;
  #eventsOff = null;
  #keyOff = null;
  #keyHandler = null;
  #mql = null;
  #mqlHandler = null;

  static #parseShortcut(str) {
    const raw = String(str || "").trim();
    if (!raw) return [];
    if (raw === "+" || raw === ",") return [raw];
    const parts = [];
    let buf = "";
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if ((ch === "+" || ch === ",") && buf.trim().length > 0) {
        parts.push(buf.trim().toLowerCase());
        buf = "";
      } else {
        buf += ch;
      }
    }
    if (buf.trim().length > 0) parts.push(buf.trim().toLowerCase());
    return parts;
  }

  mount() {
    this.#isMobile = false;
    this.#mobileOpen = false;
    this.#restorePersistedState();
    this.#buildStructure();
    this.#initCollapsibleSubmenus();
    this.#attachRail();
    this.#attachEvents();
    this.#syncState();
  }

  connected() {
    if (this.#wrapper && !this.#wrapper.parentNode) {
      this.setChildren([this.#spacer, this.#backdrop, this.#wrapper]);
    }
    this.#attachEvents();
    this.#syncState();
  }

  destroy() {
    this.#detachEvents();
  }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
    if (this.#keyOff) {
      this.#keyOff();
      this.#keyOff = null;
    }
    this.#keyHandler = null;
    if (this.#mql && this.#mqlHandler) {
      if (this.#mql.removeEventListener) {
        this.#mql.removeEventListener("change", this.#mqlHandler);
      } else if (this.#mql.removeListener) {
        this.#mql.removeListener(this.#mqlHandler);
      }
      this.#mqlHandler = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventsOff = [
      this.listen(this, "click", (e) => {
        const toggleBtn = e.target.closest(".d-sidebar-toggle");
        if (toggleBtn && this.contains(toggleBtn)) {
          e.preventDefault();
          this.toggle();
          return;
        }

        const trigger = e.target.closest("[d-sidebar-item-trigger], .d-sidebar-item-trigger");
        if (trigger && this.contains(trigger)) {
          const item = trigger.closest("[d-sidebar-item]");
          if (item) {
            e.preventDefault();
            item.classList.toggle("is-open");
          }
          return;
        }

        const rail = e.target.closest("[d-sidebar-rail], .d-sidebar-rail");
        if (rail && this.contains(rail)) {
          e.preventDefault();
          this.toggle();
          return;
        }

        if (this.#backdrop && (e.target === this.#backdrop || this.#backdrop.contains(e.target))) {
          if (this.#isMobile && this.#mobileOpen) {
            this.close();
          }
        }
      })
    ];

    this.#attachExternalTriggers();
    this.#setupResponsiveWatcher();
    this.#attachKeyboardShortcut();
  }

  onPropChanged(name) {
    if (name === "opened" || name === "collapsible" || name === "variant" || name === "side" || name === "contained" || name === "toggleButton") {
      if (name === "opened" && this.#isMobile) {
        this.#mobileOpen = Boolean(this.opened);
      }
      this.#syncState();
      this.#persistState();
      return;
    }
    if (name === "breakpoint") {
      this.#setupResponsiveWatcher();
      this.#syncState();
      return;
    }
    if (name === "shortcut") {
      this.#attachKeyboardShortcut();
      return;
    }
    if (name === "persist") {
      this.#persistState();
    }
  }

  get isMobile() {
    return this.#isMobile;
  }

  get isOpen() {
    return this.#isMobile ? this.#mobileOpen : this.opened;
  }

  getHamburgerItems() {
    if (!this.#inner) return [];
    return Array.from(this.#inner.children);
  }

  open() {
    if (this.#isMobile) {
      if (this.#mobileOpen) return;
      this.#mobileOpen = true;
      this.#syncState();
      this.emit("open", { mobile: true });
      return;
    }
    if (this.opened) return;
    this.opened = true;
    this.#syncState();
    this.#persistState();
    this.emit("open", { mobile: false });
  }

  close() {
    if (this.#isMobile) {
      if (!this.#mobileOpen) return;
      this.#mobileOpen = false;
      this.#syncState();
      this.emit("close", { mobile: true });
      return;
    }
    if (!this.opened) return;
    this.opened = false;
    this.#syncState();
    this.#persistState();
    this.emit("close", { mobile: false });
  }

  toggle() {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  #restorePersistedState() {
    if (!this.persist) return;
    try {
      const saved = localStorage.getItem(this.persist);
      if (saved !== null) {
        this.opened = saved === "true";
      }
    } catch {
    }
  }

  #persistState() {
    if (!this.persist || this.#isMobile) return;
    try {
      localStorage.setItem(this.persist, String(this.opened));
    } catch {
    }
  }

  #buildStructure() {
    const rawNodes = Array.from(this.childNodes);

    this.#spacer = document.createElement("div");
    this.#spacer.className = "d-sidebar-spacer";

    this.#backdrop = document.createElement("div");
    this.#backdrop.className = "d-sidebar-backdrop";

    this.#wrapper = document.createElement("div");
    this.#wrapper.className = "d-sidebar-wrapper";

    this.#inner = document.createElement("div");
    this.#inner.className = "d-sidebar-inner";

    rawNodes.forEach(n => {
      this.#inner.appendChild(n);
    });

    this.#toggleBtn = document.createElement("button");
    this.#toggleBtn.type = "button";
    this.#toggleBtn.className = "d-sidebar-toggle";
    this.#toggleBtnIcon = document.createElement("i");
    this.#toggleBtn.appendChild(this.#toggleBtnIcon);

    this.#wrapper.appendChild(this.#inner);
    this.#wrapper.appendChild(this.#toggleBtn);

    this.setChildren([this.#spacer, this.#backdrop, this.#wrapper]);
  }

  #initCollapsibleSubmenus() {
    const items = Array.from(this.querySelectorAll("[d-collapsible], .d-sidebar-collapsible, [d-sidebar-item]:has([d-sidebar-sub])"));
    items.forEach(item => {
      const sub = item.querySelector("[d-sidebar-sub], .d-sidebar-sub");
      if (sub && !sub.querySelector(".d-sidebar-sub-inner")) {
        const inner = document.createElement("div");
        inner.className = "d-sidebar-sub-inner";
        const children = Array.from(sub.childNodes);
        children.forEach(c => inner.appendChild(c));
        sub.replaceChildren(inner);
      }
    });
  }

  #attachRail() {
    let rail = this.querySelector("[d-sidebar-rail], .d-sidebar-rail");
    if (rail) {
      rail.classList.add("d-sidebar-rail");
      if (rail.parentNode !== this.#wrapper) {
        this.#wrapper.appendChild(rail);
      }
    } else if (this.collapsible !== "none") {
      rail = document.createElement("div");
      rail.className = "d-sidebar-rail";
      this.#wrapper.appendChild(rail);
    }
  }

  #attachExternalTriggers() {
    const allSidebars = Array.from(document.querySelectorAll("d-sidebar"));
    const isOnlySidebar = allSidebars.length === 1 && allSidebars[0] === this;
    const triggers = Array.from(document.querySelectorAll("[d-sidebar-trigger]"));
    triggers.forEach(trig => {
      const target = trig.getAttribute("d-sidebar-trigger");
      const matchesTarget = target === `#${this.id}` || target === "default" || (!target && (!this.id || isOnlySidebar));
      if (matchesTarget) {
        const off = this.listen(trig, "click", (e) => {
          e.preventDefault();
          this.toggle();
        });
        if (this.#eventsOff) this.#eventsOff.push(off);
      }
    });
  }

  #setupResponsiveWatcher() {
    if (this.#mql && this.#mqlHandler) {
      if (this.#mql.removeEventListener) {
        this.#mql.removeEventListener("change", this.#mqlHandler);
      } else if (this.#mql.removeListener) {
        this.#mql.removeListener(this.#mqlHandler);
      }
      this.#mqlHandler = null;
    }
    if (this.breakpoint === "none") return;
    let query = "(max-width: 768px)";
    const bp = this.breakpoint;
    if (bp === "sm") query = "(max-width: 640px)";
    else if (bp === "md") query = "(max-width: 768px)";
    else if (bp === "lg") query = "(max-width: 1024px)";
    else if (bp === "xl") query = "(max-width: 1280px)";
    else if (bp && bp.includes("(")) query = bp;

    if (typeof window.matchMedia === "function") {
      this.#mql = window.matchMedia(query);
      this.#isMobile = this.#mql.matches;
      this.#mqlHandler = (e) => {
        this.#isMobile = e.matches;
        if (!this.#isMobile) {
          this.#mobileOpen = false;
        }
        this.#syncState();
      };
      if (this.#mql.addEventListener) {
        this.#mql.addEventListener("change", this.#mqlHandler);
      } else if (this.#mql.addListener) {
        this.#mql.addListener(this.#mqlHandler);
      }
    }
  }

  #attachKeyboardShortcut() {
    if (this.#keyOff) {
      this.#keyOff();
      this.#keyOff = null;
    }
    if (this.#keyHandler) {
      window.removeEventListener("keydown", this.#keyHandler);
      this.#keyHandler = null;
    }
    if (!this.shortcut) return;
    const parts = dSidebar.#parseShortcut(this.shortcut);
    const hasCmd = parts.includes("cmd") || parts.includes("meta") || parts.includes("ctrl");
    const hasShift = parts.includes("shift");
    const hasAlt = parts.includes("alt") || parts.includes("opt");
    const targetKey = parts.filter(p => !["cmd", "meta", "ctrl", "shift", "alt", "opt"].includes(p))[0];

    this.#keyHandler = (e) => {
      if (e.target?.closest?.("input, textarea, select, [contenteditable]")) return;
      const metaPressed = Boolean(e.metaKey || e.ctrlKey);
      if (hasCmd !== metaPressed) return;
      if (hasShift !== Boolean(e.shiftKey)) return;
      if (hasAlt !== Boolean(e.altKey)) return;
      if (e.key?.toLowerCase() === targetKey) {
        e.preventDefault();
        this.toggle();
      }
    };

    this.#keyOff = this.listen(window, "keydown", this.#keyHandler);
  }

  #syncState() {
    const isMobile = this.#isMobile;
    const isOpen = isMobile ? this.#mobileOpen : this.opened;

    this.classList.toggle("is-mobile", isMobile);
    this.classList.toggle("is-open", isOpen);
    this.classList.toggle("is-closed", !isOpen);
    this.classList.toggle("is-contained", Boolean(this.contained));

    this.setAttribute("data-side", this.side || "left");
    this.setAttribute("data-variant", this.variant || "sidebar");
    this.setAttribute("data-collapsible", this.collapsible || "offcanvas");
    this.setAttribute("data-state", isOpen ? "expanded" : "collapsed");

    if (this.#backdrop) {
      this.#backdrop.classList.toggle("is-active", isMobile && this.#mobileOpen);
    }

    if (this.collapsible === "icon" && !isMobile) {
      this.#syncIconTooltips(!isOpen);
    }

    if (this.#toggleBtn && this.#toggleBtnIcon) {
      const showToggle = this.collapsible !== "none" && Boolean(this.toggleButton);
      this.#toggleBtn.style.display = showToggle ? "" : "none";
      if (showToggle) {
        const isRight = this.side === "right";
        const iconClass = isRight
          ? (isOpen ? "dstrn-right-line" : "dstrn-left-line")
          : (isOpen ? "dstrn-left-line" : "dstrn-right-line");
        this.#toggleBtnIcon.className = iconClass;
      }
    }
  }

  #syncIconTooltips(showTooltips) {
    const items = Array.from(this.querySelectorAll("[d-sidebar-item], .d-sidebar-item"));
    items.forEach(item => {
      const label = item.querySelector(".d-sidebar-label")?.textContent?.trim() || item.getAttribute("title");
      if (!label) return;
      if (showTooltips) {
        if (!dSidebar.#itemTooltips.has(item)) {
          const TooltipCtor = customElements.get("d-tooltip");
          const tt = TooltipCtor ? new TooltipCtor() : document.createElement("d-tooltip");
          tt.setAttribute("text", label);
          tt.setAttribute("side", this.side === "right" ? "left" : "right");
          tt.setAttribute("align", "center");
          item.appendChild(tt);
          if (typeof tt.setAnchor === "function") tt.setAnchor(item);
          dSidebar.#itemTooltips.set(item, tt);
        }
      } else {
        const existing = dSidebar.#itemTooltips.get(item);
        if (existing) {
          existing.remove?.();
          dSidebar.#itemTooltips.delete(item);
        }
      }
    });
  }
}

dComponent.define(dSidebar);
