/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dSheet extends dComponent {
  static get tag() { return "d-sheet"; }

  static get props() {
    return {
      opened: { type: "boolean", default: false },
      persistent: { type: "boolean", default: false }
    };
  }

  static current = null;

  static #ensure() {
    const existing = dSheet.current;
    if (existing && existing.isConnected) {
      return existing.reuse();
    }
    const sheet = document.createElement("d-sheet");
    document.body.appendChild(sheet);
    dComponent.mountSync(sheet);
    dSheet.current = sheet;
    return sheet.reuse();
  }

  static panel(title, panelNode, header = null) {
    const sheet = dSheet.#ensure();
    sheet.fillPanel(title, panelNode, header);
    sheet.open();
    return sheet;
  }

  static actions(options) {
    const sheet = dSheet.#ensure();
    sheet.fillActions(options);
    sheet.open();
    return sheet;
  }

  static close() {
    if (!dSheet.current) return;
    if (dSheet.current.persistent) {
      dSheet.current.close();
    } else {
      dSheet.current.destroy();
    }
  }

  #destroying = false;
  #ephemeral = false;
  #pointerDownTarget = null;
  #eventsOff = null;
  #resolveDestroy = null;
  #backdropEl = null;
  #sheetPanelEl = null;
  #handleWrapEl = null;
  #contentEl = null;
  #movedNode = null;
  #placeholder = null;
  #dragging = false;
  #dragStartY = 0;
  #dragLastY = 0;
  #dragPointerId = null;
  #dragPanelH = 0;
  #dragSamples = [];
  #dragRaf = null;
  #closeTimer = null;
  #actionOffs = [];

  mount() {
    this.#destroying = false;
    this.isOpened = false;
    this.#pointerDownTarget = null;
    this.#movedNode = null;
    this.#placeholder = null;

    const direct = Array.from(this.children);
    let backdrop = direct.find(c => c.classList?.contains("d-sheet-backdrop")) || null;
    let panel = direct.find(c => c.classList?.contains("d-sheet-panel")) || null;

    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.classList.add("d-sheet-backdrop");
    }
    if (!panel) {
      panel = document.createElement("div");
      panel.classList.add("d-sheet-panel");
    }

    let handleWrap = Array.from(panel.children).find(c => c.classList?.contains("d-sheet-handle-wrap")) || panel.querySelector?.(".d-sheet-handle-wrap") || null;
    if (!handleWrap) {
      handleWrap = document.createElement("div");
      handleWrap.classList.add("d-sheet-handle-wrap");
      const handle = document.createElement("div");
      handle.classList.add("d-sheet-handle");
      handleWrap.appendChild(handle);
      panel.prepend(handleWrap);
    } else if (!handleWrap.querySelector?.(".d-sheet-handle")) {
      const handle = document.createElement("div");
      handle.classList.add("d-sheet-handle");
      handleWrap.appendChild(handle);
    }

    let content = Array.from(panel.children).find(c => c.classList?.contains("d-sheet-content")) || null;
    if (!content) {
      content = document.createElement("div");
      content.classList.add("d-sheet-content");
      Array.from(panel.childNodes).filter(n => n !== handleWrap).forEach(n => content.appendChild(n));
      panel.appendChild(content);
    } else {
      Array.from(panel.childNodes).filter(n => n.nodeType === 1 && n !== handleWrap && n !== content && n !== backdrop).forEach(n => content.appendChild(n));
    }

    Array.from(this.childNodes).filter(n => n !== backdrop && n !== panel).forEach(n => content.appendChild(n));

    if (!(this.childNodes.length === 2 && this.childNodes[0] === backdrop && this.childNodes[1] === panel)) {
      this.appendChild(backdrop);
      this.appendChild(panel);
    }

    this.#backdropEl = backdrop;
    this.#sheetPanelEl = panel;
    this.#handleWrapEl = handleWrap;
    this.#contentEl = content;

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
    const offs = [
      this.listen(this, "pointerdown", (e) => {
        this.#pointerDownTarget = e.target;
      }),
      this.listen(this, "click", (e) => {
        const downTarget = this.#pointerDownTarget;
        this.#pointerDownTarget = null;
        const backdrop = this.#backdropNode();
        if (downTarget && downTarget === backdrop && e.target === backdrop) {
          e.stopPropagation();
          if (this.persistent) {
            this.close();
          } else {
            this.destroy();
          }
        }
      }),
      this.listen(this, "wheel", (e) => {
        if (!e.target.closest?.(".d-sheet-content")) {
          e.preventDefault();
        }
      }, { passive: false }),
      this.listen(this, "touchmove", (e) => {
        if (!e.target.closest?.(".d-sheet-content")) {
          e.preventDefault();
        }
      }, { passive: false })
    ];

    const handleWrap = this.#handleWrapNode();
    if (handleWrap) {
      offs.push(
        this.listen(handleWrap, "pointerdown", (e) => this.#onDragStart(e)),
        this.listen(handleWrap, "pointermove", (e) => this.#onDragMove(e)),
        this.listen(handleWrap, "pointerup", (e) => this.#endDrag(e, false)),
        this.listen(handleWrap, "pointercancel", (e) => this.#endDrag(e, true))
      );
    }
    this.#eventsOff = offs;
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

  #backdropNode() {
    return this.#backdropEl || this.querySelector(".d-sheet-backdrop");
  }

  #sheetPanelNode() {
    return this.#sheetPanelEl || this.querySelector(".d-sheet-panel");
  }

  #handleWrapNode() {
    return this.#handleWrapEl || this.querySelector(".d-sheet-handle-wrap");
  }

  #contentNode() {
    return this.#contentEl || this.querySelector(".d-sheet-content");
  }

  #clearContent() {
    if (this.#actionOffs.length) {
      this.#actionOffs.forEach(off => off && off());
      this.#actionOffs = [];
    }
    const content = this.#contentNode();
    if (content) content.replaceChildren();
  }

  #restorePanel() {
    if (!this.#movedNode) return;
    const node = this.#movedNode;
    node.classList?.add("d-none");
    if (node.style) node.style.display = "none";
    this.#placeholder?.appendChild(node);
    this.#movedNode = null;
    this.#placeholder = null;
  }

  #fillHeader(options = {}) {
    const { title, subtitle, coverUrl } = options || {};
    if (!title && !subtitle && !coverUrl) return;
    const content = this.#contentNode();
    if (!content) return;

    const header = document.createElement("div");
    header.className = "flex-row align-center g-075 p-075 bdr bg-container-d";

    if (coverUrl) {
      const coverWrap = document.createElement("div");
      coverWrap.className = "relative square bdr-06 overflow-hidden flex-none bg-container";
      coverWrap.style.cssText = "width: 3.5em; height: 3.5em;";
      const img = document.createElement("img");
      img.src = coverUrl;
      img.className = "h-100 w-100 object-cover";
      coverWrap.appendChild(img);
      header.appendChild(coverWrap);
    }

    const meta = document.createElement("div");
    meta.className = "flex-column flex-1 min-w-0 g-025";
    if (title) {
      const titleEl = document.createElement("span");
      titleEl.className = "fs-095 bold text-content-l truncate";
      titleEl.textContent = title;
      meta.appendChild(titleEl);
    }
    if (subtitle) {
      const subEl = document.createElement("span");
      subEl.className = "fs-08 text-content truncate";
      subEl.textContent = subtitle;
      meta.appendChild(subEl);
    }
    header.appendChild(meta);
    content.appendChild(header);
  }

  reuse() {
    this.#restorePanel();
    this.#clearContent();
    this.#ephemeral = true;
    return this;
  }

  fillActions(options = {}) {
    const { coverUrl, title, subtitle, actions } = options || {};
    this.#restorePanel();
    this.#clearContent();
    this.#fillHeader({ title, subtitle, coverUrl });
    const content = this.#contentNode();
    if (!content) return;

    for (const action of actions || []) {
      const btn = document.createElement("d-button");
      btn.type = "button";
      btn.className = action.danger ? "btn btn-outline btn-red w-100" : "btn btn-gray w-100";
      if (action.icon) {
        const icon = document.createElement("i");
        icon.className = action.icon;
        btn.appendChild(icon);
      }
      const label = document.createElement("span");
      label.textContent = action.label ?? "";
      btn.appendChild(label);
      this.#actionOffs.push(this.listen(btn, "click", () => {
        this.close();
        action.onClick?.();
      }));
      content.appendChild(btn);
    }
  }

  fillPanel(title, panel, header = null) {
    this.#restorePanel();
    this.#clearContent();
    if (header) this.#fillHeader(header);
    const content = this.#contentNode();
    if (!content) return;

    if (title) {
      const heading = document.createElement("span");
      heading.className = "fs-09 bold text-content-l uppercase";
      heading.textContent = title;
      content.appendChild(heading);
    }

    if (!panel) return;
    this.#placeholder = panel.parentNode || null;
    this.#movedNode = panel;
    panel.classList?.remove("d-none");
    if (panel.style) panel.style.display = "";
    content.appendChild(panel);
  }

  open() {
    if (this.#destroying || this.isOpened) return;
    if (this.#closeTimer !== null) {
      this.clearTimeout(this.#closeTimer);
      this.#closeTimer = null;
    }
    this.isOpened = true;
    if (!this.opened) this.opened = true;

    void this.offsetHeight;
    this.classList.remove("closing");
    this.classList.add("open");

    dComponent.triggerHaptic("selection", this);
    this.emit("open");
  }

  close() {
    if (!this.isOpened) return;
    this.isOpened = false;
    if (this.opened) this.opened = false;

    if (this.#dragging) this.#endDrag(null, true);
    this.#clearDragStyles();
    this.#restorePanel();

    void this.offsetHeight;
    this.classList.remove("open");
    this.classList.add("closing");

    let delay = 300;
    const panel = this.#sheetPanelNode();
    if (panel && typeof getComputedStyle === "function") {
      const parsed = parseFloat(getComputedStyle(panel)?.transitionDuration);
      if (Number.isFinite(parsed) && parsed > 0) delay = Math.round(parsed * 1000);
    }

    this.#closeTimer = this.setTimeout(() => {
      this.#closeTimer = null;
      if (!this.isOpened) {
        this.classList.remove("closing");
        this.emit("close");
        if (this.#ephemeral && !this.persistent) {
          if (dSheet.current === this) dSheet.current = null;
          this.remove();
        }
      }
    }, delay);
  }

  toggle() {
    return this.isOpened ? this.close() : this.open();
  }

  #dragTime(e) {
    return e && typeof e.timeStamp === "number" ? e.timeStamp : Date.now();
  }

  #onDragStart(e) {
    if (!this.isOpened || this.#destroying || this.#dragging) return;
    if (e.isPrimary === false) return;
    if (typeof e.clientY !== "number") return;

    this.#dragging = true;
    this.#dragStartY = e.clientY;
    this.#dragLastY = e.clientY;
    this.#dragPointerId = e.pointerId ?? null;
    const panel = this.#sheetPanelNode();
    this.#dragPanelH = panel ? (panel.offsetHeight || panel.getBoundingClientRect?.().height || 0) : 0;
    this.#dragSamples = [{ y: e.clientY, t: this.#dragTime(e) }];
    this.classList.add("dragging");

    const wrap = this.#handleWrapNode();
    if (wrap && typeof wrap.setPointerCapture === "function" && e.pointerId !== undefined) {
      try {
        wrap.setPointerCapture(e.pointerId);
      } catch {
        // capture is best effort and tracking continues on the wrap
      }
    }
  }

  #onDragMove(e) {
    if (!this.#dragging) return;
    if (e.isPrimary === false) return;
    if (e.pointerId !== undefined && this.#dragPointerId !== null && e.pointerId !== this.#dragPointerId) return;
    if (typeof e.clientY !== "number") return;

    this.#dragLastY = e.clientY;
    this.#dragSamples.push({ y: e.clientY, t: this.#dragTime(e) });
    if (this.#dragSamples.length > 20) this.#dragSamples.shift();

    if (this.#dragRaf !== null) return;
    this.#dragRaf = this.requestAnimationFrame(() => {
      this.#dragRaf = null;
      this.#applyDrag();
    });
  }

  #applyDrag() {
    if (!this.#dragging) return;
    const panel = this.#sheetPanelNode();
    if (!panel) return;

    const panelH = this.#dragPanelH;
    const dy = this.#dragLastY - this.#dragStartY;
    let applied = dy;
    if (dy < 0) {
      applied = dy * 0.3;
    } else if (panelH > 0 && dy > panelH) {
      applied = panelH + (dy - panelH) * 0.35;
    }

    panel.style.transform = `translateY(${applied}px)`;

    const backdrop = this.#backdropNode();
    if (backdrop && panelH > 0) {
      const progress = Math.min(1, Math.max(0, applied / panelH));
      backdrop.style.opacity = String(1 - progress);
    }
  }

  #dragVelocity() {
    const samples = this.#dragSamples;
    if (samples.length < 2) return 0;
    const last = samples[samples.length - 1];
    let first = samples[0];
    for (const sample of samples) {
      if (last.t - sample.t <= 100) {
        first = sample;
        break;
      }
    }
    const dt = last.t - first.t;
    if (dt <= 0) return 0;
    return (last.y - first.y) / dt;
  }

  #clearDragStyles() {
    const panel = this.#sheetPanelNode();
    if (panel) panel.style.transform = "";
    const backdrop = this.#backdropNode();
    if (backdrop) backdrop.style.opacity = "";
  }

  #endDrag(e, cancelled) {
    if (!this.#dragging) return;
    if (e && e.isPrimary === false) return;
    if (e && e.pointerId !== undefined && this.#dragPointerId !== null && e.pointerId !== this.#dragPointerId) return;

    const endY = e && typeof e.clientY === "number" ? e.clientY : this.#dragLastY;
    this.#dragSamples.push({ y: endY, t: this.#dragTime(e) });
    if (this.#dragSamples.length > 20) this.#dragSamples.shift();

    const dy = endY - this.#dragStartY;
    const velocity = this.#dragVelocity();
    const pointerId = this.#dragPointerId;

    this.#dragging = false;
    this.#dragPointerId = null;
    this.#dragPanelH = 0;
    this.#dragSamples = [];
    this.#dragLastY = endY;

    if (this.#dragRaf !== null) {
      this.cancelAnimationFrame(this.#dragRaf);
      this.#dragRaf = null;
    }
    this.classList.remove("dragging");

    const wrap = this.#handleWrapNode();
    if (wrap && typeof wrap.releasePointerCapture === "function" && pointerId !== null && pointerId !== undefined) {
      try {
        wrap.releasePointerCapture(pointerId);
      } catch {
        // capture may already be gone after pointerup
      }
    }

    this.#clearDragStyles();

    if (!cancelled && (dy > 90 || velocity > 0.5)) {
      if (this.persistent) {
        this.close();
      } else {
        this.destroy();
      }
    }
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
    if (this.#closeTimer !== null) {
      this.clearTimeout(this.#closeTimer);
      this.#closeTimer = null;
    }
    this.#detachEvents();
    if (this.#dragging) this.#endDrag(null, true);
    this.#restorePanel();
    if (dSheet.current === this) dSheet.current = null;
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

dComponent.define(dSheet);
