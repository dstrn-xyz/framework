/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dNavMenu extends dComponent {
  static interactive = true;
  static get tag() { return "d-navmenu"; }

  static get props() {
    return {
      items: { type: "array", default: null },
      delay: { type: "number", default: 150 },
      orientation: { type: "string", default: "horizontal" },
      align: { type: "string", default: "center" }
    };
  }

  static #instances = new Set();
  static #prevTabindex = new WeakMap();

  #activeIndex = -1;
  #navItems = [];
  #hoveredLink = null;
  #cleanups = [];
  #leaveTimer = null;
  #repositionRaf = null;
  #closeTimer = null;
  #slideRaf = null;
  #originalElements = null;
  #hoverPill = null;
  #viewportWrap = null;
  #viewport = null;
  #rootNav = null;
  #list = null;

  static closeAll(except = null) {
    for (const inst of dNavMenu.#instances) {
      if (inst !== except) inst.close();
    }
  }

  get isOpened() {
    return this.#activeIndex >= 0;
  }

  get activeIndex() {
    return this.#activeIndex;
  }

  getHamburgerItems() {
    if (this.#originalElements && this.#originalElements.length > 0) {
      return this.#originalElements.map(n => n.cloneNode(true));
    }
    return Array.from(this.children).map(n => n.cloneNode(true));
  }

  #syncDisabled() {
    const disabled = Boolean(this.disabled);
    this.classList.toggle("disabled", disabled);
    for (const it of this.#navItems) {
      const el = it.triggerEl;
      if (!el) continue;
      if (it.isLink) {
        if (disabled) {
          if (!dNavMenu.#prevTabindex.has(el)) {
            dNavMenu.#prevTabindex.set(el, el.getAttribute("tabindex"));
          }
          el.setAttribute("tabindex", "-1");
        } else if (dNavMenu.#prevTabindex.has(el)) {
          const prev = dNavMenu.#prevTabindex.get(el);
          if (prev === null) el.removeAttribute("tabindex");
          else el.setAttribute("tabindex", prev);
          dNavMenu.#prevTabindex.delete(el);
        }
      } else {
        el.disabled = disabled;
        el.setAttribute("tabindex", disabled ? "-1" : "0");
      }
    }
  }

  mount() {
    dNavMenu.#instances.add(this);

    this.#activeIndex = -1;
    this.#navItems = [];
    this.#hoveredLink = null;
    this.#cleanups = [];
    this.#leaveTimer = null;
    this.#repositionRaf = null;
    this.#closeTimer = null;

    if (!this.#originalElements) {
      this.#originalElements = Array.from(this.children).map(n => n.cloneNode(true));
    }

    this.#build();
  }

  connected() {
    dNavMenu.#instances.add(this);
    if (this.#navItems && this.#navItems.length > 0) {
      this.#syncDisabled();
      return;
    }
    if ((this.#originalElements && this.#originalElements.length > 0) || (Array.isArray(this.items) && this.items.length > 0)) {
      this.#build();
    }
  }

  destroy() {
    dNavMenu.#instances.delete(this);
    this.#clearLeaveTimer();
    if (this.#closeTimer) {
      this.clearTimeout(this.#closeTimer);
      this.#closeTimer = null;
    }
    if (this.#cleanups) {
      for (const off of this.#cleanups) off();
      this.#cleanups = [];
    }
    this.classList.remove("open");
    this.#activeIndex = -1;
    this.#navItems = [];
    this.#hoveredLink = null;
    if (this.#slideRaf) {
      this.cancelAnimationFrame(this.#slideRaf);
      this.#slideRaf = null;
    }
    if (this.#repositionRaf) {
      this.cancelAnimationFrame(this.#repositionRaf);
      this.#repositionRaf = null;
    }
  }

  onPropChanged(name) {
    if (name === "disabled") {
      if (this.disabled) {
        this.#hoveredLink = null;
        this.close();
      }
      this.#syncDisabled();
      return;
    }
    if (name === "items" || name === "orientation") {
      this.#build();
      return;
    }
    if (name === "align" && this.isOpened) {
      const active = this.#navItems[this.#activeIndex];
      if (active) this.#syncViewport(active);
    }
  }

  #build() {
    this.#clearLeaveTimer();
    if (this.#cleanups) {
      for (const off of this.#cleanups) off();
    }
    this.#cleanups = [];
    this.classList.remove("open");
    this.#activeIndex = -1;
    this.#navItems = [];
    this.#hoveredLink = null;

    const rootNav = document.createElement("nav");
    rootNav.className = `d-navmenu-root orient-${this.orientation || "horizontal"}`;

    const list = document.createElement("ul");
    list.className = "d-navmenu-list";

    const hoverPill = document.createElement("div");
    hoverPill.className = "d-navmenu-pill";
    list.appendChild(hoverPill);
    this.#hoverPill = hoverPill;

    const viewportWrapper = document.createElement("div");
    viewportWrapper.className = "d-navmenu-viewport-wrap";

    const viewport = document.createElement("div");
    viewport.className = "d-navmenu-viewport";

    const viewportContentWrap = document.createElement("div");
    viewportContentWrap.className = "d-navmenu-viewport-content";
    viewport.appendChild(viewportContentWrap);
    viewportWrapper.appendChild(viewport);

    this.#viewportWrap = viewportWrapper;
    this.#viewport = viewport;

    this.#cleanups.push(this.listen(rootNav, "click", (e) => {
      if (!this.disabled) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, { capture: true }));

    const defs = this.#extractDefs();

    for (let i = 0; i < defs.length; i++) {
      const def = defs[i];
      const itemEl = document.createElement("li");
      itemEl.className = "d-navmenu-item";

      if (def.isLink) {
        const link = def.linkNode.cloneNode(true);
        link.classList.add("d-navmenu-link");
        this.#cleanups.push(
          this.listen(link, "pointerenter", () => this.#onLinkHover(link)),
          this.listen(link, "pointerleave", () => this.#onLinkLeave(link))
        );
        itemEl.appendChild(link);
        list.appendChild(itemEl);
        this.#navItems.push({
          index: i,
          isLink: true,
          triggerEl: link,
          panelEl: null,
          title: link.textContent?.trim() || ""
        });
        continue;
      }

      const triggerBtn = document.createElement("button");
      triggerBtn.type = "button";
      triggerBtn.className = "d-navmenu-trigger";
      triggerBtn.setAttribute("aria-expanded", "false");

      const labelSpan = document.createElement("span");
      labelSpan.className = "d-navmenu-trigger-label";
      if (def.triggerNodes && def.triggerNodes.length > 0) {
        for (const n of def.triggerNodes) labelSpan.appendChild(n.cloneNode(true));
      } else {
        labelSpan.textContent = def.title;
      }
      triggerBtn.appendChild(labelSpan);

      const chevron = document.createElement("i");
      chevron.className = "dstrn-down-line d-navmenu-chevron";
      triggerBtn.appendChild(chevron);

      itemEl.appendChild(triggerBtn);
      list.appendChild(itemEl);

      const panel = document.createElement("div");
      panel.className = "d-navmenu-panel";
      panel.setAttribute("data-index", String(i));
      for (const n of def.contentNodes) panel.appendChild(n.cloneNode(true));
      viewportContentWrap.appendChild(panel);

      const itemData = {
        index: i,
        isLink: false,
        triggerEl: triggerBtn,
        panelEl: panel,
        title: def.title
      };

      this.#cleanups.push(
        this.listen(triggerBtn, "pointerenter", () => this.#onTriggerEnter(i)),
        this.listen(triggerBtn, "pointerleave", () => this.#scheduleLeave()),
        this.listen(triggerBtn, "click", (e) => {
          e.preventDefault();
          this.#onTriggerClick(i);
        }),
        this.listen(triggerBtn, "keydown", (e) => this.#onTriggerKeyDown(e, i))
      );

      this.#navItems.push(itemData);
    }

    this.#cleanups.push(
      this.listen(viewportWrapper, "pointerenter", () => this.#clearLeaveTimer()),
      this.listen(viewportWrapper, "pointerleave", () => this.#scheduleLeave())
    );

    this.#cleanups.push(this.listen(document, "pointerdown", (e) => {
      if (!this.isOpened) return;
      if (this.contains(e.target) || viewportWrapper.contains(e.target)) return;
      this.close();
    }));

    this.#cleanups.push(this.listen(document, "keydown", (e) => {
      if (!this.isOpened || e.key !== "Escape") return;
      e.preventDefault();
      const current = this.#navItems[this.#activeIndex];
      this.close();
      if (current?.triggerEl && typeof current.triggerEl.focus === "function") {
        current.triggerEl.focus();
      }
    }));

    rootNav.appendChild(list);
    rootNav.appendChild(viewportWrapper);

    this.setChildren(rootNav);
    this.#rootNav = rootNav;
    this.#list = list;
    this.#syncDisabled();
  }

  #buildSubLink(sub) {
    const subLink = document.createElement("a");
    const safeSubHref = dComponent.isSafeHref(sub.href) ? sub.href : "#";
    subLink.setAttribute("href", safeSubHref);
    if (sub.link !== false) subLink.setAttribute("d-link", "");
    subLink.className = "d-navmenu-sublink";
    const subTitle = document.createElement("span");
    subTitle.className = "d-navmenu-sublink-title";
    subTitle.textContent = sub.title || sub.label || "";
    subLink.appendChild(subTitle);
    if (sub.description) {
      const subDesc = document.createElement("span");
      subDesc.className = "d-navmenu-sublink-desc";
      subDesc.textContent = sub.description;
      subLink.appendChild(subDesc);
    }
    return subLink;
  }

  #extractItemDef(it, idx) {
    if (it.href && (!it.items || it.items.length === 0)) {
      const a = document.createElement("a");
      const safeHref = dComponent.isSafeHref(it.href) ? it.href : "#";
      a.setAttribute("href", safeHref);
      if (it.link !== false) a.setAttribute("d-link", "");
      a.textContent = it.title || it.label || `item_${idx}`;
      return { isLink: true, linkNode: a };
    }

    const contentNodes = Array.isArray(it.items)
      ? it.items.map(sub => this.#buildSubLink(sub))
      : [];

    return {
      isLink: false,
      title: it.title || it.label || `menu_${idx}`,
      triggerNodes: [],
      contentNodes
    };
  }

  #extractNodeContent(node, triggerNode, contentNodesList, hasSubAttr = false) {
    if (contentNodesList.length > 0) {
      return contentNodesList.map(n => {
        const c = n.cloneNode(true);
        c.removeAttribute("slot");
        dComponent.sanitizeLinks(c);
        return c;
      });
    }

    const rawChildren = Array.from(node.childNodes).filter(n => {
      return n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim().length > 0);
    });
    const filtered = triggerNode
      ? rawChildren.filter(n => n !== triggerNode)
      : (hasSubAttr ? rawChildren : rawChildren.slice(1));
    return filtered.map(n => {
      const c = n.cloneNode(true);
      dComponent.sanitizeLinks(c);
      return c;
    });
  }

  #extractNodeDef(node, i) {
    const tag = node.tagName.toLowerCase();
    const subAttr = node.getAttribute("d-submenu") || node.getAttribute("data-submenu");

    if (tag === "a" || tag === "d-link" || (node.hasAttribute("href") && !subAttr)) {
      const linkClone = node.cloneNode(true);
      dComponent.sanitizeLinks(linkClone);
      return { isLink: true, linkNode: linkClone };
    }

    const triggerNode = node.querySelector('[slot="trigger"]');
    const contentNodesList = Array.from(node.querySelectorAll('[slot="content"]'));

    let title = subAttr || node.getAttribute("title") || `menu_${i}`;
    let triggerNodes = [];

    if (triggerNode) {
      triggerNodes = Array.from(triggerNode.childNodes).map(n => n.cloneNode(true));
      title = triggerNode.textContent.trim() || title;
    } else if (subAttr) {
      title = subAttr;
    } else if (node.childNodes.length > 0) {
      title = node.childNodes[0].textContent?.trim() || title;
    }

    const contentNodes = this.#extractNodeContent(node, triggerNode, contentNodesList, Boolean(subAttr));

    return {
      isLink: false,
      title,
      triggerNodes,
      contentNodes
    };
  }

  #extractDefs() {
    if (Array.isArray(this.items)) {
      return this.items.map((it, idx) => this.#extractItemDef(it, idx));
    }

    const sourceNodes = this.#originalElements || Array.from(this.children);
    const defs = [];

    for (let i = 0; i < sourceNodes.length; i++) {
      const node = sourceNodes[i];
      if (node.nodeType === 1) {
        defs.push(this.#extractNodeDef(node, i));
      }
    }

    return defs;
  }

  #onTriggerEnter(index) {
    if (this.disabled) return;
    this.#clearLeaveTimer();
    this.open(index);
  }

  #onTriggerClick(index) {
    if (this.disabled) return;
    if (this.#activeIndex === index) {
      this.close();
    } else {
      this.open(index);
    }
  }

  #onLinkHover(linkEl) {
    if (this.disabled) return;
    this.#clearLeaveTimer();
    this.#hoveredLink = linkEl;
    this.#positionHoverPill(linkEl);
    if (this.isOpened) {
      this.#leaveTimer = this.setTimeout(() => this.close(), 100);
    }
  }

  #onLinkLeave(linkEl) {
    if (this.#hoveredLink === linkEl) {
      this.#hoveredLink = null;
    }
    if (!this.isOpened && !this.#hoveredLink) {
      this.#hideHoverPill();
    }
  }

  #scheduleLeave() {
    this.#clearLeaveTimer();
    const delay = Number.isFinite(Number(this.delay)) ? Number(this.delay) : 150;
    this.#leaveTimer = this.setTimeout(() => {
      this.close();
    }, delay);
  }

  #clearLeaveTimer() {
    if (this.#leaveTimer) {
      this.clearTimeout(this.#leaveTimer);
      this.#leaveTimer = null;
    }
  }

  open(index) {
    if (this.disabled) return;
    const item = this.#navItems[index];
    if (!item || item.isLink) return;

    this.#hoveredLink = null;

    if (this.#closeTimer) {
      this.clearTimeout(this.#closeTimer);
      this.#closeTimer = null;
    }

    dNavMenu.closeAll(this);

    const fromIndex = this.#activeIndex;
    const isDirectionRight = fromIndex >= 0 && index > fromIndex;
    const isDirectionLeft = fromIndex >= 0 && index < fromIndex;

    const isFirstOpen = fromIndex < 0;
    this.#activeIndex = index;

    for (let i = 0; i < this.#navItems.length; i++) {
      const it = this.#navItems[i];
      if (it.isLink) continue;
      const isActive = i === index;
      it.triggerEl.classList.toggle("active", isActive);
      it.triggerEl.setAttribute("aria-expanded", isActive ? "true" : "false");

      if (!it.panelEl) continue;
      it.panelEl.classList.remove("slide-left-out", "slide-right-out", "slide-left-in", "slide-right-in");
      if (isActive) {
        it.panelEl.classList.add("active");
        if (!isFirstOpen && isDirectionRight) it.panelEl.classList.add("slide-right-in");
        if (!isFirstOpen && isDirectionLeft) it.panelEl.classList.add("slide-left-in");
      } else if (i === fromIndex) {
        it.panelEl.classList.remove("active");
        if (isDirectionRight) it.panelEl.classList.add("slide-left-out");
        if (isDirectionLeft) it.panelEl.classList.add("slide-right-out");
      } else {
        it.panelEl.classList.remove("active");
      }
    }

    this.#positionHoverPill(item.triggerEl);

    if (isFirstOpen) {
      if (this.#slideRaf) {
        this.cancelAnimationFrame(this.#slideRaf);
        this.#slideRaf = null;
      }
      if (this.#repositionRaf) {
        this.cancelAnimationFrame(this.#repositionRaf);
        this.#repositionRaf = null;
      }
      this.#viewportWrap?.classList.remove("sliding");
      this.#viewport?.classList.remove("sliding");

      this.#syncViewportImmediate(item);

      this.classList.add("open");
      this.#viewportWrap?.classList.add("open");

      this.#slideRaf = this.requestAnimationFrame(() => {
        this.#slideRaf = null;
        if (this.#activeIndex >= 0) {
          this.#viewportWrap?.classList.add("sliding");
          this.#viewport?.classList.add("sliding");
        }
      });
    } else {
      if (!this.#viewportWrap?.classList.contains("sliding")) {
        this.#viewportWrap?.classList.add("sliding");
        this.#viewport?.classList.add("sliding");
      }
      this.classList.add("open");
      this.#viewportWrap?.classList.add("open");
      this.#syncViewportImmediate(item);
    }

    this.emit("open", { index, title: item.title, item: item.triggerEl });
  }

  close() {
    if (this.#activeIndex < 0) return;
    this.#clearLeaveTimer();

    if (this.#slideRaf) {
      this.cancelAnimationFrame(this.#slideRaf);
      this.#slideRaf = null;
    }

    if (this.#repositionRaf) {
      this.cancelAnimationFrame(this.#repositionRaf);
      this.#repositionRaf = null;
    }

    if (this.#closeTimer) {
      this.clearTimeout(this.#closeTimer);
      this.#closeTimer = null;
    }

    this.#activeIndex = -1;

    this.classList.remove("open");
    this.#viewportWrap?.classList.remove("open", "sliding");
    this.#viewport?.classList.remove("sliding");

    for (const it of this.#navItems) {
      if (it.isLink) continue;
      it.triggerEl.classList.remove("active");
      it.triggerEl.setAttribute("aria-expanded", "false");
    }

    if (!this.#hoveredLink) {
      this.#hideHoverPill();
    }
    this.emit("close");

    this.#closeTimer = this.setTimeout(() => {
      this.#closeTimer = null;
      if (this.#activeIndex >= 0) return;
      for (const it of this.#navItems) {
        if (!it.isLink && it.panelEl) {
          it.panelEl.classList.remove("active", "slide-left-out", "slide-right-out", "slide-left-in", "slide-right-in");
        }
      }
    }, 280);
  }

  #computeViewportMetrics(activeItem) {
    if (!activeItem || !activeItem.panelEl || !this.#viewport || !this.#rootNav) return null;
    const panel = activeItem.panelEl;
    const rootRect = this.#rootNav.getBoundingClientRect();
    const triggerRect = activeItem.triggerEl.getBoundingClientRect();

    const rect = panel.getBoundingClientRect();
    const panelW = panel.offsetWidth || rect.width || panel.scrollWidth || 320;
    const panelH = panel.offsetHeight || rect.height || panel.scrollHeight || 120;

    const triggerCenter = triggerRect.left - rootRect.left + (triggerRect.width / 2);
    let targetX = triggerCenter - (panelW / 2);
    const align = this.align || "center";
    if (align === "start") {
      targetX = triggerRect.left - rootRect.left;
    } else if (align === "end") {
      targetX = triggerRect.right - rootRect.left - panelW;
    }

    if (typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0) {
      const minX = Math.round(8 - rootRect.left);
      const maxX = Math.round(window.innerWidth - 8 - rootRect.left - panelW);
      if (maxX >= minX) {
        targetX = Math.max(minX, Math.min(maxX, targetX));
      }
    }

    return {
      w: Math.round(panelW),
      h: Math.round(panelH),
      x: Math.round(targetX)
    };
  }

  #applyViewportMetrics(metrics) {
    if (!metrics) return;
    this.#viewportWrap.style.transform = `translateX(${metrics.x}px)`;
  }

  #syncViewportImmediate(activeItem) {
    const metrics = this.#computeViewportMetrics(activeItem);
    this.#applyViewportMetrics(metrics);
  }

  #syncViewport(activeItem) {
    if (!activeItem || !activeItem.panelEl || !this.#viewport || !this.#rootNav) return;

    if (this.#repositionRaf) {
      this.cancelAnimationFrame(this.#repositionRaf);
      this.#repositionRaf = null;
    }

    this.#repositionRaf = this.requestAnimationFrame(() => {
      this.#repositionRaf = null;
      if (this.#activeIndex !== activeItem.index) return;
      const metrics = this.#computeViewportMetrics(activeItem);
      this.#applyViewportMetrics(metrics);
    });
  }
  #positionHoverPill(targetEl) {
    if (!this.#hoverPill || !this.#list || !targetEl) return;
    const listRect = this.#list.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();

    const isVertical = this.orientation === "vertical";
    const pillX = Math.round(targetRect.left - listRect.left);
    const pillY = Math.round(targetRect.top - listRect.top);
    const pillW = Math.round(targetRect.width);
    const pillH = Math.round(targetRect.height);

    const wasVisible = this.#hoverPill.classList.contains("visible");
    this.#hoverPill.style.width = `${pillW}px`;
    if (isVertical) {
      this.#hoverPill.style.height = `${pillH}px`;
      this.#hoverPill.style.transform = `translate(${pillX}px, ${pillY}px)`;
    } else {
      this.#hoverPill.style.height = "";
      this.#hoverPill.style.transform = `translateX(${pillX}px)`;
    }

    if (!wasVisible) {
      this.#hoverPill.classList.remove("sliding");
      this.#hoverPill.classList.add("visible");
      this.requestAnimationFrame(() => {
        if (this.#hoverPill?.classList.contains("visible")) {
          this.#hoverPill.classList.add("sliding");
        }
      });
    } else if (!this.#hoverPill.classList.contains("sliding")) {
      this.#hoverPill.classList.add("sliding");
    }
  }

  #hideHoverPill() {
    if (!this.#hoverPill) return;
    this.#hoverPill.classList.remove("visible", "sliding");
  }

  #onTriggerKeyDown(e, index) {
    if (this.disabled) return;
    const triggers = this.#navItems.map(it => it.triggerEl);

    if (e.key === "ArrowRight") {
      e.preventDefault();
      const nextIdx = (index + 1) % triggers.length;
      triggers[nextIdx]?.focus();
      if (this.isOpened) this.open(nextIdx);
      return;
    }

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prevIdx = (index - 1 + triggers.length) % triggers.length;
      triggers[prevIdx]?.focus();
      if (this.isOpened) this.open(prevIdx);
      return;
    }

    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      this.open(index);
      const activePanel = this.#navItems[index]?.panelEl;
      const firstFocusable = activePanel?.querySelector('a, button, [tabindex="0"]');
      if (firstFocusable && typeof firstFocusable.focus === "function") {
        firstFocusable.focus();
      }
    }
  }
}

dComponent.define(dNavMenu);
