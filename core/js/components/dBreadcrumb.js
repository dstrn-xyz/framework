/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dBreadcrumb extends dComponent {
  static get tag() { return "d-breadcrumb"; }

  static get translations() {
    return {
      en: {
        more: ":count more"
      },
      ja: {
        more: "他:count件"
      }
    };
  }

  static get props() {
    return {
      separator: { type: "string", default: "" },
      maxItems: { type: "number", default: 0, attribute: "max-items" },
      items: { type: "array", default: null }
    };
  }

  #expanded = false;
  #sourceNodes = null;
  #ellipsisOff = null;
  #menuOff = null;
  #popover = null;
  #menu = null;

  mount() {
    this.#expanded = false;
    if (!this.#sourceNodes) this.#sourceNodes = this.cloneChildren();
    this.#ellipsisOff = null;
    this.#menuOff = null;
    this.#renderList(false);
  }

  onLocaleChanged() {
    if (!this.isMounted) return;
    this.#renderList(false);
  }

  #detachEvents() {
    if (this.#ellipsisOff) {
      this.#ellipsisOff();
      this.#ellipsisOff = null;
    }
    if (this.#menuOff) {
      this.#menuOff();
      this.#menuOff = null;
    }
  }

  connected() {
    this.#bindEllipsis();
  }

  destroy() {
    this.#detachEvents();
  }

  onPropChanged(name) {
    if (name === "maxItems") this.#expanded = false;
    this.#renderList(false);
  }

  expand() {
    if (this.#expanded) return;
    this.#expanded = true;
    this.#renderList(true);
    this.emit("expand");
  }

  collapse() {
    if (!this.#expanded) return;
    this.#expanded = false;
    this.#renderList(false);
    this.emit("collapse");
  }

  #buildItemsFromProp() {
    const list = Array.isArray(this.items) ? this.items : [];
    const nodes = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const label = item.label != null ? String(item.label) : "";
      if (item.href && dComponent.isSafeHref(item.href)) {
        const a = document.createElement("a");
        a.href = String(item.href);
        if (item.link !== false) a.setAttribute("d-link", "");
        a.textContent = label;
        nodes.push(a);
      } else {
        const span = document.createElement("span");
        span.textContent = label;
        nodes.push(span);
      }
    }
    return nodes;
  }

  #getItemNodes() {
    if (Array.isArray(this.items)) {
      return this.#buildItemsFromProp();
    }
    const source = this.#sourceNodes || [];
    const elements = [];
    for (const n of source) {
      if (n.nodeType === 1) {
        const clone = n.cloneNode(true);
        dComponent.sanitizeLinks(clone);
        elements.push(clone);
      } else if (n.nodeType === 3) {
        const text = (n.textContent || "").trim();
        if (text) {
          const span = document.createElement("span");
          span.textContent = text;
          elements.push(span);
        }
      }
    }
    return elements;
  }

  #createSeparator() {
    const li = document.createElement("li");
    li.className = "d-breadcrumb-sep";
    const sep = String(this.separator || "").trim();

    if (!sep) {
      const icon = document.createElement("i");
      icon.className = "dstrn-right-small-line";
      li.appendChild(icon);
      return li;
    }

    if (/^dstrn-[a-z0-9-]+$/i.test(sep)) {
      const icon = document.createElement("i");
      icon.className = sep;
      li.appendChild(icon);
      return li;
    }

    li.textContent = sep;
    return li;
  }

  #createEllipsis(hiddenNodes) {
    const li = document.createElement("li");
    li.className = "d-breadcrumb-item";

    const popover = document.createElement("d-popover");
    popover.setAttribute("side", "bottom");
    popover.setAttribute("align", "center");
    popover.setAttribute("offset", "6");
    popover.setAttribute("unstyled", "");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "d-breadcrumb-ellipsis";
    btn.setAttribute("slot", "trigger");
    btn.title = this.t("more", { count: hiddenNodes.length }, ":count more");

    const icon = document.createElement("i");
    icon.className = "dstrn-more-line";
    btn.appendChild(icon);
    popover.appendChild(btn);

    const menu = document.createElement("div");
    menu.className = "d-breadcrumb-popover-menu";
    menu.setAttribute("slot", "content");

    for (let i = 0; i < hiddenNodes.length; i++) {
      const orig = hiddenNodes[i];
      const clone = orig.cloneNode(true);
      if (clone.classList) {
        clone.classList.add("d-breadcrumb-popover-link");
      }
      menu.appendChild(clone);
    }
    popover.appendChild(menu);
    popover.mountSync?.();

    li.appendChild(popover);
    this.#popover = popover;
    this.#menu = menu;
    return li;
  }

  #bindEllipsis() {
    this.#detachEvents();
    if (!this.#popover) return;
    const offOpen = this.listen(this.#popover, "open", () => this.emit("expand"));
    const offClose = this.listen(this.#popover, "close", () => this.emit("collapse"));
    let offMenu = null;
    if (this.#menu) {
      offMenu = this.listen(this.#menu, "click", (e) => {
        if (e.target.closest(".d-breadcrumb-popover-link")) {
          if (typeof this.#popover?.close === "function") this.#popover.close();
        }
      });
    }
    this.#ellipsisOff = () => {
      offOpen();
      offClose();
    };
    this.#menuOff = offMenu;
  }

  #renderList(animateReveal) {
    this.#detachEvents();
    this.#popover = null;
    this.#menu = null;

    const nodes = this.#getItemNodes();
    const ol = document.createElement("ol");
    ol.className = "d-breadcrumb-list";

    const max = Number(this.maxItems) || 0;
    const shouldCollapse = !this.#expanded && max >= 2 && nodes.length > max;
    const tailCount = shouldCollapse ? Math.max(1, max - 1) : 0;
    const hiddenStart = 1;
    const hiddenEnd = shouldCollapse ? nodes.length - tailCount : 1;

    const entries = [];
    for (let i = 0; i < nodes.length; i++) {
      if (shouldCollapse && i === hiddenStart) {
        entries.push(this.#createEllipsis(nodes.slice(hiddenStart, hiddenEnd)));
        i = hiddenEnd - 1;
        continue;
      }

      const li = document.createElement("li");
      const isLast = i === nodes.length - 1;
      li.className = isLast ? "d-breadcrumb-item d-breadcrumb-current" : "d-breadcrumb-item";

      if (animateReveal && max >= 2 && i >= 1 && i < nodes.length - Math.max(1, max - 1)) {
        li.classList.add("d-breadcrumb-revealed");
        li.style.setProperty("--crumb-idx", String(i - 1));
      }

      li.appendChild(nodes[i]);
      entries.push(li);
    }

    for (let i = 0; i < entries.length; i++) {
      if (i > 0) ol.appendChild(this.#createSeparator());
      ol.appendChild(entries[i]);
    }

    this.setChildren(ol);
    this.#bindEllipsis();
  }
}

dComponent.define(dBreadcrumb);
