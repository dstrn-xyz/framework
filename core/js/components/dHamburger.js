/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dHamburger extends dComponent {
  static get tag() { return "d-hamburger"; }

  static get translations() {
    return {
      en: {
        more: "more"
      },
      ja: {
        more: "その他"
      }
    };
  }

  static get props() {
    return {
      opened: { type: "boolean", default: false },
      breakpoint: { type: "string", default: "md" },
      target: { type: "string", default: "" },
      animation: { type: "string", default: "slide-down" },
      direction: { type: "string", default: "top" },
      size: { type: "string", default: "1.5em" },
      color: { type: "string", default: "currentColor" },
      activeColor: { attribute: "activecolor", type: "string", default: "var(--accent)" },
      autoHideTarget: { attribute: "autohidetarget", type: "boolean", default: true },
      title: { type: "string", default: "" }
    };
  }

  static #instances = new Set();

  #mediaQuery = null;
  #mqHandler = null;
  #prevTargetDisplay = null;
  #navStack = [];
  #panelSeq = 0;
  #overlay = null;
  #customContentNodes = null;
  #slotHeader = null;
  #slotFooter = null;
  #btn = null;
  #panelContainer = null;
  #headerTitleWrapper = null;
  #backBtn = null;
  #closeBtn = null;
  #eventsOff = null;

  static closeAll(except = null) {
    for (const inst of dHamburger.#instances) {
      if (inst !== except && inst.isOpened) {
        inst.close();
      }
    }
  }

  mount() {
    this.isOpened = false;
    this.#mediaQuery = null;
    this.#mqHandler = null;
    this.#prevTargetDisplay = null;
    this.#navStack = [];
    this.#panelSeq = 0;

    dHamburger.#instances.add(this);

    if (this.#overlay && this.#overlay.parentNode) {
      this.#overlay.parentNode.removeChild(this.#overlay);
      this.#overlay = null;
    }

    this.#extractSlots();
    this.#buildButton();
    this.#buildOverlay();
    this.#setupMediaWatcher();
    this.#bindListeners();

    if (this.opened) this.open();
  }

  onPropChanged(name) {
    if (name === "opened") {
      if (this.opened !== this.isOpened) {
        if (this.opened) {
          this.open();
        } else {
          this.close();
        }
      }
      return;
    }

    if (name === "size" || name === "color" || name === "activeColor") {
      this.#applyStyleProps();
      return;
    }

    if (name === "breakpoint") {
      this.#setupMediaWatcher();
    }
  }

  #applyStyleProps() {
    this.style.setProperty("--d-hamburger-size", this.size || "1.5em");
    this.style.setProperty("--d-hamburger-color", this.color || "currentColor");
    this.style.setProperty("--d-hamburger-active-color", this.activeColor || "var(--accent)");
  }

  #extractSlots() {
    if (this.#customContentNodes) return;
    this.#slotHeader = this.querySelector('[slot="header"], [d-slot="header"]');
    this.#slotFooter = this.querySelector('[slot="footer"], [d-slot="footer"]');

    const customNodes = [];
    Array.from(this.childNodes).forEach(node => {
      if (node === this.#slotHeader || node === this.#slotFooter) return;
      if (node.nodeType === 3 && !node.textContent.trim()) return;
      customNodes.push(node.cloneNode(true));
    });
    this.#customContentNodes = customNodes;
  }

  #buildButton() {
    this.setChildren(null);
    this.#applyStyleProps();

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "d-hamburger-btn";

    const topBar = document.createElement("span");
    topBar.className = "d-hamburger-bar top";

    const middleBar = document.createElement("span");
    middleBar.className = "d-hamburger-bar middle";

    const bottomBar = document.createElement("span");
    bottomBar.className = "d-hamburger-bar bottom";

    btn.append(topBar, middleBar, bottomBar);
    this.appendChild(btn);
    this.#btn = btn;
  }

  #buildOverlay() {
    const overlay = document.createElement("div");
    overlay.className = `d-hamburger-overlay anim-${this.animation || "slide-down"}`;
    overlay.style.display = "none";
    overlay.setAttribute("d-hamburger-portal", "");

    const header = document.createElement("div");
    header.className = "d-hamburger-header";

    const headerLeading = document.createElement("div");
    headerLeading.className = "d-hamburger-header-leading flex-row align-center g-05";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "d-hamburger-back-btn d-none";
    backBtn.replaceChildren(dComponent.fragment(`<i class="dstrn-left-line"></i>`));

    const headerTitleWrapper = document.createElement("div");
    headerTitleWrapper.className = "d-hamburger-header-title flex-row align-center";

    if (this.#slotHeader) {
      headerTitleWrapper.appendChild(this.#slotHeader.cloneNode(true));
    } else if (this.title) {
      const titleEl = document.createElement("span");
      titleEl.className = "d-hamburger-title";
      titleEl.textContent = this.title;
      headerTitleWrapper.appendChild(titleEl);
    }

    headerLeading.append(backBtn, headerTitleWrapper);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "d-hamburger-close-btn";
    closeBtn.replaceChildren(dComponent.fragment(`<span class="d-hamburger-bar top"></span><span class="d-hamburger-bar bottom"></span>`));

    header.append(headerLeading, closeBtn);

    const body = document.createElement("div");
    body.className = "d-hamburger-body";

    const panelContainer = document.createElement("div");
    panelContainer.className = "d-hamburger-panels";
    body.appendChild(panelContainer);

    const footer = document.createElement("div");
    footer.className = "d-hamburger-footer";
    if (this.#slotFooter) {
      footer.appendChild(this.#slotFooter.cloneNode(true));
    }

    overlay.append(header, body);
    if (this.#slotFooter) overlay.appendChild(footer);

    this.#overlay = overlay;
    this.#panelContainer = panelContainer;
    this.#headerTitleWrapper = headerTitleWrapper;
    this.#backBtn = backBtn;
    this.#closeBtn = closeBtn;

    document.body.appendChild(overlay);
  }

  #setupMediaWatcher() {
    if (this.#mediaQuery && this.#mqHandler) {
      this.#mediaQuery.removeEventListener("change", this.#mqHandler);
    }

    const query = this.#resolveBreakpointQuery(this.breakpoint);
    if (!query) return;

    this.#mediaQuery = window.matchMedia(query);
    this.#mqHandler = (e) => this.#onViewportChange(e.matches);

    this.#mediaQuery.addEventListener("change", this.#mqHandler);
    this.#onViewportChange(this.#mediaQuery.matches);
  }

  #resolveBreakpointQuery(bp) {
    const tokenMap = {
      sm: "(max-width: 29.99em)",
      md: "(max-width: 47.99em)",
      lg: "(max-width: 63.99em)",
      xl: "(max-width: 79.99em)",
      xxl: "(max-width: 95.99em)",
      ultra: "(max-width: 119.99em)"
    };

    if (tokenMap[bp]) return tokenMap[bp];
    if (typeof bp === "string" && bp.includes(":")) return bp;
    if (typeof bp === "string" && bp.length > 0) return `(max-width: ${bp})`;
    return tokenMap.md;
  }

  #onViewportChange(isMobile) {
    if (isMobile) {
      this.style.display = "";
      this.#applyTargetVisibility(false);
      return;
    }

    this.style.display = "none";
    this.#applyTargetVisibility(true);
    if (this.isOpened) this.close();
  }

  #applyTargetVisibility(showDesktop) {
    if (!this.autoHideTarget || !this.target) return;

    const el = document.querySelector(this.target);
    if (!el) return;

    if (showDesktop) {
      if (this.#prevTargetDisplay !== null) {
        el.style.display = this.#prevTargetDisplay;
        this.#prevTargetDisplay = null;
      }
      el.removeAttribute("d-hamburger-hidden");
      return;
    }

    if (!el.hasAttribute("d-hamburger-hidden")) {
      this.#prevTargetDisplay = el.style.display;
      el.style.display = "none";
      el.setAttribute("d-hamburger-hidden", "");
    }
  }

  #populateOverlayLinks() {
    this.#panelContainer.replaceChildren();
    this.#navStack = [];
    this.#panelSeq = 0;

    const rootPanel = this.#createPanel("root");
    const sourceElements = [];

    if (this.target) {
      const source = document.querySelector(this.target);
      if (source) {
        if (typeof source.getHamburgerItems === "function") {
          source.getHamburgerItems().forEach(child => sourceElements.push(child));
        } else {
          Array.from(source.children).forEach(child => sourceElements.push(child));
        }
      }
    }

    if (this.#customContentNodes && this.#customContentNodes.length > 0) {
      this.#customContentNodes.forEach(node => sourceElements.push(node));
    }

    this.#parseItemsIntoPanel(sourceElements, rootPanel);

    this.#panelContainer.appendChild(rootPanel);
    rootPanel.classList.add("panel-active");
    this.#navStack.push({ title: this.title || "", panel: rootPanel });
    this.#updateHeaderState();
  }

  #createPanel(id) {
    const panel = document.createElement("div");
    panel.className = "d-hamburger-panel";
    panel.setAttribute("data-panel-id", id);
    return panel;
  }

  #parseItemsIntoPanel(elements, targetPanel) {
    elements.forEach(el => {
      if (el.nodeType !== 1) return;

      const subAttr = el.getAttribute("d-submenu") || el.getAttribute("data-submenu") || el.getAttribute("data-subcategory");

      if (subAttr && subAttr.startsWith("#")) {
        this.#handleLinkedSubmenu(el, subAttr, targetPanel);
        return;
      }

      if (subAttr) {
        this.#handleNestedSubmenu(el, subAttr, targetPanel);
        return;
      }

      const nestedSub = el.querySelector("[d-submenu], [data-submenu], [data-subcategory]");
      if (nestedSub) {
        const nestedAttr = nestedSub.getAttribute("d-submenu") || nestedSub.getAttribute("data-submenu") || nestedSub.getAttribute("data-subcategory");
        if (nestedAttr && nestedAttr.startsWith("#")) {
          this.#handleLinkedSubmenu(nestedSub, nestedAttr, targetPanel);
          return;
        }
        if (nestedAttr) {
          const labelEl = el.querySelector(".nav-section-label, .title, [slot='title']");
          const title = (labelEl && labelEl.textContent.trim()) || nestedAttr;
          this.#handleNestedSubmenu(nestedSub, title, targetPanel);
          return;
        }
      }

      if (el.tagName === "UL" || el.tagName === "OL") {
        this.#parseItemsIntoPanel(Array.from(el.children), targetPanel);
        return;
      }

      if (el.tagName === "LI") {
        const directInteractive = el.querySelector("a, d-link, button");
        if (directInteractive && el.children.length === 1) {
          this.#cleanAndMountItem(directInteractive, targetPanel);
          return;
        }
      }

      if ((el.tagName === "DIV" || el.tagName === "SECTION" || el.tagName === "NAV") &&
        !el.hasAttribute("d-submenu") &&
        el.querySelector("a, d-link, button, [d-submenu]")) {
        this.#parseItemsIntoPanel(Array.from(el.children), targetPanel);
        return;
      }

      this.#cleanAndMountItem(el, targetPanel);
    });
  }

  #cleanAndMountItem(node, targetPanel) {
    const clone = node.cloneNode(true);
    clone.style.display = "";
    if (typeof clone.className === "string") {
      const kept = clone.className.split(/\s+/).filter(cls => {
        return cls && !(/^fs-\d+/.test(cls) || cls === "w-50" || cls === "w-100" || cls === "w-full" || cls === "flex-column" || cls === "flex-row");
      });
      clone.className = kept.join(" ");
    }
    clone.style.width = "";
    clone.style.maxWidth = "";
    clone.style.fontSize = "";

    const isSublink = clone.classList?.contains?.("d-navmenu-sublink") || Boolean(clone.querySelector?.(".d-navmenu-sublink-title"));
    if (!isSublink && (clone.tagName === "A" || clone.tagName === "D-LINK" || clone.tagName === "BUTTON")) {
      clone.classList?.add?.("d-hamburger-link");
    }

    targetPanel.appendChild(clone);
  }

  #handleNestedSubmenu(el, title, targetPanel) {
    const panelId = `panel-${++this.#panelSeq}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "d-hamburger-category-btn";
    btn.setAttribute("data-target-panel", panelId);

    const triggerEl = el.querySelector('[slot="trigger"]');
    const displayTitle = (triggerEl && triggerEl.textContent.trim()) || title;
    btn.setAttribute("data-target-title", displayTitle);
    btn.replaceChildren(dComponent.fragment(`<span></span><i class="dstrn-right-line"></i>`));
    const titleSpan = btn.querySelector("span");
    if (titleSpan) titleSpan.textContent = displayTitle;
    targetPanel.appendChild(btn);

    const subPanel = this.#createPanel(panelId);
    const contentEl = el.querySelector('[slot="content"]');
    const childNodes = contentEl
      ? Array.from(contentEl.children)
      : Array.from(el.children).filter(c => c !== triggerEl);
    this.#parseItemsIntoPanel(childNodes, subPanel);
    this.#panelContainer.appendChild(subPanel);
  }

  #handleLinkedSubmenu(el, selector, targetPanel) {
    const title = el.textContent?.trim() || el.getAttribute("title") || this.t("more", "more");
    const panelId = `panel-${++this.#panelSeq}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "d-hamburger-category-btn";
    btn.setAttribute("data-target-panel", panelId);
    btn.setAttribute("data-target-title", title);
    btn.replaceChildren(dComponent.fragment(`<span></span><i class="dstrn-right-line"></i>`));
    const titleSpan = btn.querySelector("span");
    if (titleSpan) titleSpan.textContent = title;
    targetPanel.appendChild(btn);

    const sourceEl = document.querySelector(selector);
    const subPanel = this.#createPanel(panelId);
    if (sourceEl) {
      this.#parseItemsIntoPanel(Array.from(sourceEl.children), subPanel);
    }
    this.#panelContainer.appendChild(subPanel);
  }

  navigateTo(subPanel, title) {
    if (this.#navStack.length === 0) return;

    const current = this.#navStack[this.#navStack.length - 1];
    if (current.panel === subPanel) return;

    current.panel.classList.remove("panel-active", "slide-in-left", "slide-out-right");
    current.panel.classList.add("slide-out-left");

    subPanel.classList.remove("slide-out-left", "slide-out-right");
    subPanel.classList.add("panel-active", "slide-in-right");

    this.#navStack.push({ title, panel: subPanel });
    this.#updateHeaderState();
  }

  navigateBack() {
    if (this.#navStack.length <= 1) return;

    const current = this.#navStack.pop();
    const previous = this.#navStack[this.#navStack.length - 1];

    current.panel.classList.remove("panel-active", "slide-in-right", "slide-in-left");
    current.panel.classList.add("slide-out-right");

    previous.panel.classList.remove("slide-out-left", "slide-out-right");
    previous.panel.classList.add("panel-active", "slide-in-left");

    this.#updateHeaderState();
  }

  #updateHeaderState() {
    const isSub = this.#navStack.length > 1;

    if (isSub) {
      this.#backBtn.classList.remove("d-none");
      const current = this.#navStack[this.#navStack.length - 1];
      const titleSpan = document.createElement("span");
      titleSpan.className = "d-hamburger-title";
      titleSpan.textContent = current.title;
      this.#headerTitleWrapper.replaceChildren(titleSpan);
      return;
    }

    this.#backBtn.classList.add("d-none");
    this.#headerTitleWrapper.replaceChildren();

    if (this.#slotHeader) {
      this.#headerTitleWrapper.appendChild(this.#slotHeader.cloneNode(true));
    } else if (this.title) {
      const titleEl = document.createElement("span");
      titleEl.className = "d-hamburger-title";
      titleEl.textContent = this.title;
      this.#headerTitleWrapper.appendChild(titleEl);
    }
  }

  #resetNavStack() {
    if (this.#navStack.length <= 1) return;

    this.#navStack.forEach((entry, idx) => {
      entry.panel.classList.remove("slide-out-left", "slide-out-right", "slide-in-left", "slide-in-right");
      if (idx === 0) {
        entry.panel.classList.add("panel-active");
      } else {
        entry.panel.classList.remove("panel-active");
      }
    });

    this.#navStack = this.#navStack.slice(0, 1);
    this.#updateHeaderState();
  }

  #unbindListeners() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
  }

  #bindListeners() {
    this.#unbindListeners();
    this.#eventsOff = [];

    if (this.#btn) {
      this.#eventsOff.push(this.listen(this.#btn, "click", (e) => {
        e?.stopPropagation?.();
        this.toggle();
      }));
    }

    if (this.#closeBtn) {
      this.#eventsOff.push(this.listen(this.#closeBtn, "click", (e) => {
        e?.stopPropagation?.();
        this.close();
      }));
    }

    if (this.#backBtn) {
      this.#eventsOff.push(this.listen(this.#backBtn, "click", (e) => {
        e?.stopPropagation?.();
        this.navigateBack();
      }));
    }

    if (this.#panelContainer) {
      this.#eventsOff.push(this.listen(this.#panelContainer, "click", (e) => {
        const categoryBtn = e.target.closest(".d-hamburger-category-btn");
        if (categoryBtn && this.#panelContainer.contains(categoryBtn)) {
          e?.stopPropagation?.();
          const panelId = categoryBtn.getAttribute("data-target-panel");
          const title = categoryBtn.getAttribute("data-target-title") || "";
          const targetPanel = this.#panelContainer.querySelector(`.d-hamburger-panel[data-panel-id="${panelId}"]`);
          if (targetPanel) {
            this.navigateTo(targetPanel, title);
          }
          return;
        }

        const interactive = e.target.closest("a, button, d-link, [d-link], [d-spa-link]");
        if (interactive && this.#panelContainer.contains(interactive)) {
          this.close();
        }
      }));
    }

    if (this.#overlay) {
      this.#eventsOff.push(this.listen(this.#overlay, "click", (e) => {
        if (e.target === this.#overlay) this.close();
      }));

      this.#eventsOff.push(this.listen(this.#overlay, "wheel", (e) => {
        if (!e.target.closest(".d-hamburger-body")) {
          e.preventDefault();
        }
      }, { passive: false }));

      this.#eventsOff.push(this.listen(this.#overlay, "touchmove", (e) => {
        if (!e.target.closest(".d-hamburger-body")) {
          e.preventDefault();
        }
      }, { passive: false }));
    }

    this.#eventsOff.push(this.listen(window, "keydown", (e) => {
      if (e.key === "Escape" && this.isOpened) {
        if (this.#navStack.length > 1) {
          this.navigateBack();
        } else {
          this.close();
        }
      }
    }));

    this.#eventsOff.push(this.listen(window, "popstate", () => {
      if (this.isOpened) this.close();
    }));

    this.#eventsOff.push(this.listen(window, "dspa:navigated", () => {
      if (this.isOpened) this.close();
    }));
  }

  open() {
    if (this.isOpened) return Promise.resolve();
    dHamburger.closeAll(this);

    this.isOpened = true;
    this.opened = true;

    this.#populateOverlayLinks();

    if (this.#btn) this.#btn.classList.add("is-active");

    this.#overlay.style.display = "flex";
    this.#overlay.classList.remove("is-closing");
    this.#overlay.classList.add("is-open");

    this.emit("open");
    return Promise.resolve();
  }

  close() {
    if (!this.isOpened) return Promise.resolve();
    this.isOpened = false;
    this.opened = false;

    if (this.#btn) this.#btn.classList.remove("is-active");

    this.#overlay.classList.remove("is-open");
    this.#overlay.classList.add("is-closing");

    return new Promise(resolve => {
      this.setTimeout(() => {
        if (!this.isOpened) {
          this.#overlay.classList.remove("is-closing");
          this.#overlay.style.display = "none";
          this.#resetNavStack();
        }
        this.emit("close");
        resolve();
      }, 250);
    });
  }

  toggle() {
    return this.isOpened ? this.close() : this.open();
  }

  connected() {
    dHamburger.#instances.add(this);
    if (this.#overlay && !document.body.contains(this.#overlay)) {
      document.body.appendChild(this.#overlay);
    }
    this.#setupMediaWatcher();
    this.#bindListeners();
  }

  destroy() {
    dHamburger.#instances.delete(this);
    this.#unbindListeners();
    if (this.#mediaQuery && this.#mqHandler) {
      this.#mediaQuery.removeEventListener("change", this.#mqHandler);
      this.#mediaQuery = null;
      this.#mqHandler = null;
    }
    if (this.#overlay && this.#overlay.parentNode) {
      this.#overlay.parentNode.removeChild(this.#overlay);
    }
  }
}

dComponent.define(dHamburger);