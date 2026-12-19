/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dMenubar extends dComponent {
  static interactive = true;
  static get tag() { return "d-menubar"; }

  static get props() {
    return {
      items: { type: "array", default: null }
    };
  }

  static #instances = new Set();

  #isMenuMode = false;
  #activeMenuIndex = -1;
  #menus = [];
  #subPopovers = [];
  #cleanups = [];
  #originalElements = null;

  static closeAll(except = null) {
    for (const inst of dMenubar.#instances) {
      if (inst !== except) inst.closeAllMenus();
    }
  }

  mount() {
    dMenubar.#instances.add(this);
    this.#isMenuMode = false;
    this.#activeMenuIndex = -1;
    this.#menus = [];
    this.#subPopovers = [];
    this.#cleanups = [];

    if (!this.#originalElements) {
      this.#originalElements = Array.from(this.children).map(n => n.cloneNode(true));
    }

    this.#build();
  }

  #build() {
    this.#cleanupInternal();

    const menuDefs = this.#extractMenuDefs();
    const barWrap = document.createElement("div");
    barWrap.className = "d-menubar-bar";

    this.#menus = [];

    for (let i = 0; i < menuDefs.length; i++) {
      const def = menuDefs[i];
      const menuData = this.#createMenu(def, i);
      barWrap.appendChild(menuData.triggerEl);
      barWrap.appendChild(menuData.popoverEl);
      this.#menus.push(menuData);
    }

    this.setChildren(barWrap);
    this.#attachGlobalListeners();
    this.#syncDisabled();
  }

  #extractMenuDefs() {
    if (Array.isArray(this.items)) {
      return this.items.map(m => ({
        id: String(m.id || m.name || m.title || ""),
        title: String(m.title || m.label || m.name || ""),
        items: Array.isArray(m.items) ? m.items : []
      }));
    }

    const children = this.#originalElements || Array.from(this.children);
    const menuEls = children.filter(c => c.nodeType === 1 && (c.hasAttribute("d-menu") || c.tagName.toLowerCase() === "d-menu"));
    if (menuEls.length === 0) return [];

    return menuEls.map((el, idx) => {
      const id = el.getAttribute("d-menu") || `menu_${idx}`;
      const triggerChild = el.querySelector('[slot="trigger"]');
      const contentChild = el.querySelector('[slot="content"]');

      let triggerText = id;
      let triggerNodes = [];
      if (triggerChild) {
        triggerNodes = Array.from(triggerChild.childNodes).map(n => n.cloneNode(true));
      } else if (el.childNodes.length > 0) {
        triggerText = el.childNodes[0].textContent?.trim() || id;
      }

      const contentNodes = contentChild
        ? Array.from(contentChild.childNodes).map(n => n.cloneNode(true))
        : Array.from(el.childNodes).slice(1).map(n => n.cloneNode(true));

      return {
        id,
        title: triggerText,
        triggerNodes,
        contentNodes
      };
    });
  }

  #createMenu(def, index) {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "d-menubar-trigger";
    trigger.setAttribute("tabindex", "0");
    if (def.triggerNodes && def.triggerNodes.length > 0) {
      for (const n of def.triggerNodes) trigger.appendChild(n);
    } else {
      trigger.textContent = def.title;
    }

    const panel = document.createElement("div");
    panel.className = "d-menubar-panel";
    panel.setAttribute("slot", "content");

    if (def.contentNodes && def.contentNodes.length > 0) {
      this.#buildDeclarativePanel(panel, def.contentNodes, index);
    } else if (Array.isArray(def.items)) {
      this.#buildJsonPanel(panel, def.items, index);
    }

    const PopoverCtor = customElements.get("d-popover");
    const popover = PopoverCtor ? new PopoverCtor() : document.createElement("d-popover");
    popover.setAttribute("trigger", "manual");
    popover.setAttribute("side", "bottom");
    popover.setAttribute("align", "start");
    popover.setAttribute("offset", "8");
    popover.setAttribute("unstyled", "");
    popover.exclusive = true;
    popover.appendChild(panel);
    popover.mountSync?.();
    popover.setAnchor?.(trigger);

    this.listen(trigger, "click", (e) => {
      e.stopPropagation();
      this.#onTriggerClick(index);
    });

    this.listen(trigger, "pointerenter", () => {
      this.#onTriggerHover(index);
    });

    this.listen(trigger, "keydown", (e) => {
      this.#onTriggerKeyDown(e, index);
    });

    return {
      id: def.id,
      index,
      triggerEl: trigger,
      popoverEl: popover,
      panelEl: panel,
      isOpen: false
    };
  }

  #buildDeclarativePanel(panel, nodes, menuIndex) {
    for (const rawNode of nodes) {
      if (rawNode.nodeType === 3 && !rawNode.textContent.trim()) continue;

      if (rawNode.nodeType === 1) {
        const tag = rawNode.tagName.toLowerCase();
        if (tag === "hr" || rawNode.classList?.contains("d-menubar-sep")) {
          const sep = document.createElement("hr");
          sep.className = "d-menubar-sep";
          panel.appendChild(sep);
          continue;
        }

        if (rawNode.hasAttribute("d-submenu") || tag === "d-submenu") {
          panel.appendChild(this.#createSubmenuFromElement(rawNode, menuIndex));
          continue;
        }

        if (rawNode.hasAttribute("d-radio-group") || tag === "d-radio-group") {
          panel.appendChild(this.#createRadioGroupFromElement(rawNode, menuIndex));
          continue;
        }

        if (rawNode.hasAttribute("d-check") || tag === "d-check") {
          panel.appendChild(this.#createCheckItemFromElement(rawNode, menuIndex));
          continue;
        }

        if (rawNode.hasAttribute("d-item") || tag === "d-item") {
          panel.appendChild(this.#createActionItemFromElement(rawNode, menuIndex));
          continue;
        }
      }

      dComponent.sanitizeLinks(rawNode);
      panel.appendChild(rawNode);
    }
  }

  #createActionItemFromElement(el, menuIndex) {
    const item = document.createElement("div");
    item.className = "d-menubar-item";
    item.setAttribute("tabindex", "-1");
    if (el.hasAttribute("disabled")) {
      item.classList.add("disabled");
      item.setAttribute("aria-disabled", "true");
    }

    const value = el.getAttribute("value") || el.textContent.trim();
    const shortcut = el.getAttribute("shortcut");

    const label = document.createElement("span");
    label.className = "d-menubar-label";
    for (const n of Array.from(el.childNodes)) {
      const clone = n.cloneNode(true);
      dComponent.sanitizeLinks(clone);
      label.appendChild(clone);
    }
    item.appendChild(label);

    if (shortcut) {
      const keyEl = document.createElement("d-key");
      keyEl.setAttribute("value", shortcut);
      keyEl.textContent = shortcut;
      item.appendChild(keyEl);
    }

    this.listen(item, "click", (e) => {
      e.stopPropagation();
      if (item.classList.contains("disabled")) return;
      this.#invokeItem(value, item, menuIndex);
    });

    return item;
  }

  #createCheckItemFromElement(el, menuIndex) {
    const item = document.createElement("div");
    item.className = "d-menubar-item d-menubar-check-item";
    item.setAttribute("tabindex", "-1");

    let isChecked = el.hasAttribute("checked");
    item.classList.toggle("checked", isChecked);

    if (el.hasAttribute("disabled")) {
      item.classList.add("disabled");
      item.setAttribute("aria-disabled", "true");
    }

    const value = el.getAttribute("value") || el.textContent.trim();
    const shortcut = el.getAttribute("shortcut");

    const icon = document.createElement("i");
    icon.className = isChecked ? "dstrn-check-line d-menubar-indicator" : "d-menubar-indicator-placeholder";
    item.appendChild(icon);

    const label = document.createElement("span");
    label.className = "d-menubar-label";
    for (const n of Array.from(el.childNodes)) {
      const clone = n.cloneNode(true);
      dComponent.sanitizeLinks(clone);
      label.appendChild(clone);
    }
    item.appendChild(label);

    if (shortcut) {
      const keyEl = document.createElement("d-key");
      keyEl.setAttribute("value", shortcut);
      keyEl.textContent = shortcut;
      item.appendChild(keyEl);
    }

    this.listen(item, "click", (e) => {
      e.stopPropagation();
      if (item.classList.contains("disabled")) return;
      isChecked = !isChecked;
      item.classList.toggle("checked", isChecked);
      icon.className = isChecked ? "dstrn-check-line d-menubar-indicator" : "d-menubar-indicator-placeholder";
      this.emit("change", { value, checked: isChecked });
      this.#invokeItem(value, item, menuIndex, isChecked);
    });

    return item;
  }

  #createRadioGroupFromElement(groupEl, menuIndex) {
    const wrap = document.createElement("div");
    wrap.className = "d-menubar-radio-group";

    const name = groupEl.getAttribute("name") || "radio";
    let activeVal = groupEl.getAttribute("value") || "";

    const radioNodes = Array.from(groupEl.querySelectorAll("[d-radio], d-radio"));
    const items = [];

    for (const rEl of radioNodes) {
      const item = document.createElement("div");
      item.className = "d-menubar-item d-menubar-radio-item";
      item.setAttribute("tabindex", "-1");

      const val = rEl.getAttribute("value") || rEl.textContent.trim();
      const isSelected = val === activeVal;
      item.classList.toggle("checked", isSelected);

      const icon = document.createElement("i");
      icon.className = isSelected ? "dstrn-radio-line d-menubar-indicator" : "d-menubar-indicator-placeholder";
      item.appendChild(icon);

      const label = document.createElement("span");
      label.className = "d-menubar-label";
      for (const n of Array.from(rEl.childNodes)) {
        const clone = n.cloneNode(true);
        dComponent.sanitizeLinks(clone);
        label.appendChild(clone);
      }
      item.appendChild(label);

      items.push({ item, val, icon });

      this.listen(item, "click", (e) => {
        e.stopPropagation();
        activeVal = val;
        for (const peer of items) {
          const match = peer.val === activeVal;
          peer.item.classList.toggle("checked", match);
          peer.icon.className = match ? "dstrn-radio-line d-menubar-indicator" : "d-menubar-indicator-placeholder";
        }
        this.emit("change", { name, value: activeVal });
        this.#invokeItem(activeVal, item, menuIndex);
      });

      wrap.appendChild(item);
    }

    return wrap;
  }

  #createSubmenuFromElement(subEl, menuIndex) {
    const trigger = document.createElement("div");
    trigger.className = "d-menubar-item d-menubar-sub-trigger";
    trigger.setAttribute("tabindex", "-1");

    const triggerNode = subEl.querySelector('[slot="trigger"]');
    const contentNode = subEl.querySelector('[slot="content"]');

    const label = document.createElement("span");
    label.className = "d-menubar-label";
    if (triggerNode) {
      for (const n of Array.from(triggerNode.childNodes)) {
        const clone = n.cloneNode(true);
        dComponent.sanitizeLinks(clone);
        label.appendChild(clone);
      }
    } else if (subEl.childNodes.length > 0) {
      label.textContent = subEl.childNodes[0].textContent.trim();
    }
    trigger.appendChild(label);

    const chevron = document.createElement("i");
    chevron.className = "dstrn-right-line d-menubar-chevron";
    trigger.appendChild(chevron);

    const subPanel = document.createElement("div");
    subPanel.className = "d-menubar-panel d-menubar-sub-panel";
    subPanel.setAttribute("slot", "content");

    const subChildren = contentNode
      ? Array.from(contentNode.childNodes)
      : Array.from(subEl.childNodes).filter((n, idx) => {
          if (triggerNode) return n !== triggerNode;
          return idx > 0 && (n.nodeType !== 3 || n.textContent.trim().length > 0);
        });
    this.#buildDeclarativePanel(subPanel, subChildren, menuIndex);

    const PopoverCtor = customElements.get("d-popover");
    const subPopover = PopoverCtor ? new PopoverCtor() : document.createElement("d-popover");
    subPopover.setAttribute("trigger", "manual");
    subPopover.setAttribute("side", "right");
    subPopover.setAttribute("align", "start");
    subPopover.setAttribute("offset", "4");
    subPopover.setAttribute("unstyled", "");
    subPopover.exclusive = false;
    subPopover.appendChild(subPanel);
    subPopover.mountSync?.();
    subPopover.setAnchor?.(trigger);

    trigger.appendChild(subPopover);
    this.#subPopovers.push(subPopover);

    let hoverTimer = null;
    const openSub = () => {
      if (hoverTimer) this.clearTimeout(hoverTimer);
      subPopover.open();
      trigger.classList.add("active");
    };

    const closeSub = () => {
      if (hoverTimer) this.clearTimeout(hoverTimer);
      hoverTimer = this.setTimeout(() => {
        subPopover.close();
        trigger.classList.remove("active");
      }, 100);
    };

    this.listen(trigger, "pointerenter", openSub);
    this.listen(trigger, "pointerleave", closeSub);
    this.listen(subPanel, "pointerenter", () => {
      if (hoverTimer) this.clearTimeout(hoverTimer);
    });
    this.listen(subPanel, "pointerleave", closeSub);

    return trigger;
  }

  #createJsonCheckItem(itemDef, menuIndex) {
    const item = document.createElement("div");
    item.className = "d-menubar-item d-menubar-check-item";
    item.setAttribute("tabindex", "-1");
    if (itemDef.disabled) {
      item.classList.add("disabled");
      item.setAttribute("aria-disabled", "true");
    }

    let isChecked = Boolean(itemDef.checked);
    item.classList.toggle("checked", isChecked);

    const icon = document.createElement("i");
    icon.className = isChecked ? "dstrn-check-line d-menubar-indicator" : "d-menubar-indicator-placeholder";
    item.appendChild(icon);

    const label = document.createElement("span");
    label.className = "d-menubar-label";
    label.textContent = String(itemDef.label || itemDef.text || itemDef.value || "");
    item.appendChild(label);

    if (itemDef.shortcut) {
      const keyEl = document.createElement("d-key");
      keyEl.setAttribute("value", itemDef.shortcut);
      keyEl.textContent = itemDef.shortcut;
      item.appendChild(keyEl);
    }

    this.listen(item, "click", (e) => {
      e.stopPropagation();
      if (item.classList.contains("disabled")) return;
      isChecked = !isChecked;
      item.classList.toggle("checked", isChecked);
      icon.className = isChecked ? "dstrn-check-line d-menubar-indicator" : "d-menubar-indicator-placeholder";
      this.emit("change", { value: itemDef.value, checked: isChecked });
      this.#invokeItem(itemDef.value, item, menuIndex, isChecked);
    });

    return item;
  }

  #createJsonActionItem(itemDef, menuIndex) {
    const item = document.createElement("div");
    item.className = "d-menubar-item";
    item.setAttribute("tabindex", "-1");
    if (itemDef.disabled) {
      item.classList.add("disabled");
      item.setAttribute("aria-disabled", "true");
    }

    const label = document.createElement("span");
    label.className = "d-menubar-label";
    label.textContent = String(itemDef.label || itemDef.text || itemDef.value || "");
    item.appendChild(label);

    if (itemDef.shortcut) {
      const keyEl = document.createElement("d-key");
      keyEl.setAttribute("value", itemDef.shortcut);
      keyEl.textContent = itemDef.shortcut;
      item.appendChild(keyEl);
    }

    this.listen(item, "click", (e) => {
      e.stopPropagation();
      if (item.classList.contains("disabled")) return;
      this.#invokeItem(itemDef.value || itemDef.label, item, menuIndex);
    });

    return item;
  }

  #buildJsonPanel(panel, items, menuIndex) {
    for (const itemDef of items) {
      if (itemDef.separator || itemDef === "separator") {
        const sep = document.createElement("hr");
        sep.className = "d-menubar-sep";
        panel.appendChild(sep);
        continue;
      }

      if (Array.isArray(itemDef.items) && itemDef.items.length > 0) {
        panel.appendChild(this.#createJsonSubmenu(itemDef, menuIndex));
        continue;
      }

      if (itemDef.type === "checkbox") {
        panel.appendChild(this.#createJsonCheckItem(itemDef, menuIndex));
        continue;
      }

      panel.appendChild(this.#createJsonActionItem(itemDef, menuIndex));
    }
  }

  #createJsonSubmenu(def, menuIndex) {
    const trigger = document.createElement("div");
    trigger.className = "d-menubar-item d-menubar-sub-trigger";
    trigger.setAttribute("tabindex", "-1");

    const label = document.createElement("span");
    label.className = "d-menubar-label";
    label.textContent = String(def.label || def.title || def.text || "");
    trigger.appendChild(label);

    const chevron = document.createElement("i");
    chevron.className = "dstrn-right-line d-menubar-chevron";
    trigger.appendChild(chevron);

    const subPanel = document.createElement("div");
    subPanel.className = "d-menubar-panel d-menubar-sub-panel";
    subPanel.setAttribute("slot", "content");
    this.#buildJsonPanel(subPanel, def.items, menuIndex);

    const PopoverCtor = customElements.get("d-popover");
    const subPopover = PopoverCtor ? new PopoverCtor() : document.createElement("d-popover");
    subPopover.setAttribute("trigger", "manual");
    subPopover.setAttribute("side", "right");
    subPopover.setAttribute("align", "start");
    subPopover.setAttribute("offset", "4");
    subPopover.setAttribute("unstyled", "");
    subPopover.exclusive = false;
    subPopover.appendChild(subPanel);
    subPopover.mountSync?.();
    subPopover.setAnchor?.(trigger);

    trigger.appendChild(subPopover);
    this.#subPopovers.push(subPopover);

    let hoverTimer = null;
    const openSub = () => {
      if (hoverTimer) this.clearTimeout(hoverTimer);
      subPopover.open();
      trigger.classList.add("active");
    };

    const closeSub = () => {
      if (hoverTimer) this.clearTimeout(hoverTimer);
      hoverTimer = this.setTimeout(() => {
        subPopover.close();
        trigger.classList.remove("active");
      }, 100);
    };

    this.listen(trigger, "pointerenter", openSub);
    this.listen(trigger, "pointerleave", closeSub);
    this.listen(subPanel, "pointerenter", () => {
      if (hoverTimer) this.clearTimeout(hoverTimer);
    });
    this.listen(subPanel, "pointerleave", closeSub);

    return trigger;
  }

  #attachGlobalListeners() {
    this.#cleanups.push(this.listen(document, "pointerdown", (e) => {
      if (!this.#isMenuMode) return;
      if (this.contains(e.target)) return;
      for (const m of this.#menus) {
        if (m.popoverEl?.portal?.contains(e.target)) return;
      }
      for (const sub of this.#subPopovers) {
        if (sub?.portal?.contains(e.target)) return;
      }
      this.closeAllMenus();
    }));

    this.#cleanups.push(this.listen(this, "keydown", (e) => {
      this.#onKeyNav(e);
    }));
  }

  #onTriggerClick(index) {
    if (this.disabled) return;
    const target = this.#menus[index];
    if (!target) return;

    if (target.isOpen) {
      this.closeAllMenus();
      return;
    }

    this.openMenu(index);
  }

  #onTriggerHover(index) {
    if (this.disabled || !this.#isMenuMode) return;
    if (this.#activeMenuIndex === index) return;
    this.openMenu(index);
  }

  openMenu(index) {
    if (this.disabled) return;
    const menu = this.#menus[index];
    if (!menu) return;

    for (let i = 0; i < this.#menus.length; i++) {
      if (i !== index) this.#closeMenuInstance(this.#menus[i]);
    }
    for (const sub of this.#subPopovers) sub.close();

    menu.isOpen = true;
    menu.triggerEl.classList.add("active");
    menu.popoverEl.open();
    this.#isMenuMode = true;
    this.#activeMenuIndex = index;
    this.emit("open", { menu: menu.id, index });
  }

  #closeMenuInstance(menu) {
    if (!menu || !menu.isOpen) return;
    menu.isOpen = false;
    menu.triggerEl.classList.remove("active");
    menu.popoverEl.close();
    this.emit("close", { menu: menu.id, index: menu.index });
  }

  closeAllMenus() {
    for (const menu of this.#menus) {
      this.#closeMenuInstance(menu);
    }
    for (const sub of this.#subPopovers) {
      sub.close();
      const trigger = sub.closest(".d-menubar-sub-trigger") || sub.parentElement;
      trigger?.classList?.remove("active");
    }
    this.#isMenuMode = false;
    this.#activeMenuIndex = -1;
  }

  #invokeItem(value, itemEl, menuIndex, checked) {
    const detail = { value, item: itemEl, menu: this.#menus[menuIndex]?.id };
    if (checked !== undefined) detail.checked = checked;
    this.emit("select", detail);
    this.closeAllMenus();
  }

  #onTriggerKeyDown(e, index) {
    if (this.disabled || !this.#menus.length) return;

    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = (index + 1) % this.#menus.length;
      this.#menus[next].triggerEl.focus();
      if (this.#isMenuMode) this.openMenu(next);
      return;
    }

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prev = (index - 1 + this.#menus.length) % this.#menus.length;
      this.#menus[prev].triggerEl.focus();
      if (this.#isMenuMode) this.openMenu(prev);
      return;
    }

    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      this.openMenu(index);
      const firstItem = this.#getFocusableItems(this.#menus[index].panelEl)[0];
      firstItem?.focus();
    }
  }

  #onKeyNav(e) {
    if (e.key === "Escape") {
      if (this.#isMenuMode) {
        e.preventDefault();
        const activeMenu = this.#menus[this.#activeMenuIndex];
        this.closeAllMenus();
        activeMenu?.triggerEl.focus();
      }
      return;
    }

    if (!this.#isMenuMode || this.#activeMenuIndex < 0 || !this.#menus.length) return;
    const currentMenu = this.#menus[this.#activeMenuIndex];
    if (!currentMenu?.isOpen) return;

    const items = this.#getFocusableItems(currentMenu.panelEl);
    const activeEl = document.activeElement;
    const currentIndex = items.indexOf(activeEl);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIdx = currentIndex < items.length - 1 ? currentIndex + 1 : 0;
      items[nextIdx]?.focus();
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevIdx = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
      items[prevIdx]?.focus();
      return;
    }

    if (e.key === "ArrowRight") {
      if (activeEl?.classList?.contains("d-menubar-sub-trigger")) {
        const subPop = activeEl.querySelector("d-popover");
        if (subPop) {
          e.preventDefault();
          subPop.open();
          activeEl.classList.add("active");
          const subItems = this.#getFocusableItems(subPop);
          subItems[0]?.focus();
          return;
        }
      }

      e.preventDefault();
      const nextMenuIdx = (this.#activeMenuIndex + 1) % this.#menus.length;
      this.openMenu(nextMenuIdx);
      const nextItems = this.#getFocusableItems(this.#menus[nextMenuIdx].panelEl);
      nextItems[0]?.focus();
      return;
    }

    if (e.key === "ArrowLeft") {
      const parentSub = activeEl?.closest(".d-menubar-sub-panel");
      if (parentSub) {
        e.preventDefault();
        const subPop = parentSub.closest("d-popover");
        subPop?.close();
        const trigger = subPop?.closest(".d-menubar-sub-trigger") || subPop?.parentElement;
        trigger?.classList?.remove("active");
        trigger?.focus();
        return;
      }

      e.preventDefault();
      const prevMenuIdx = (this.#activeMenuIndex - 1 + this.#menus.length) % this.#menus.length;
      this.openMenu(prevMenuIdx);
      const prevItems = this.#getFocusableItems(this.#menus[prevMenuIdx].panelEl);
      prevItems[0]?.focus();
      return;
    }

    if (e.key === "Enter" || e.key === " ") {
      if (activeEl && activeEl.classList.contains("d-menubar-item")) {
        e.preventDefault();
        activeEl.click();
      }
    }
  }

  #getFocusableItems(root) {
    if (!root) return [];
    const elements = Array.from(root.querySelectorAll(".d-menubar-item:not(.disabled)"));
    return elements.filter(el => !el.closest(".d-menubar-panel[hidden]"));
  }

  #cleanupInternal() {
    for (const off of this.#cleanups) off();
    this.#cleanups = [];
    for (const m of this.#menus) m.popoverEl?.destroy?.();
    for (const sub of this.#subPopovers) sub?.destroy?.();
    this.#menus = [];
    this.#subPopovers = [];
  }

  #syncDisabled() {
    const disabled = Boolean(this.disabled);
    for (const menu of this.#menus) {
      if (!menu.triggerEl) continue;
      menu.triggerEl.disabled = disabled;
      menu.triggerEl.setAttribute("tabindex", disabled ? "-1" : "0");
    }
  }

  connected() {
    dMenubar.#instances.add(this);
    if (this.#menus && this.#menus.length > 0) {
      this.#syncDisabled();
      return;
    }
    if ((this.#originalElements && this.#originalElements.length > 0) || (Array.isArray(this.items) && this.items.length > 0)) {
      this.#build();
    }
  }

  destroy() {
    dMenubar.#instances.delete(this);
    this.#cleanupInternal();
  }

  onPropChanged(name) {
    if (name === "items") {
      this.#build();
    }
    if (name === "disabled") {
      if (this.disabled) this.closeAllMenus();
      this.#syncDisabled();
    }
  }
}

dComponent.define(dMenubar);
