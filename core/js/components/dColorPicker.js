/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dColorPicker extends dComponent {
  static form = true;
  static get tag() { return "d-color-picker"; }

  static get translations() {
    return {
      en: {
        label: "color picker"
      },
      ja: {
        label: "カラーピッカー"
      }
    };
  }

  static get props() {
    return {
      value: { type: "string", default: "#d3ac5f", form: true },
      name: { type: "string", default: "" },
      id: { type: "string", default: "" },
      label: { type: "string", default: null },
      opened: { type: "boolean", default: false }
    };
  }

  #popover = null;
  #heading = null;
  #initialValue = "";
  #sbW = null;
  #sbH = null;
  #hueH = null;
  #alphaH = null;
  #scale = null;
  #resizeObserver = null;
  #eventOffs = null;
  #syncingValueProp = false;
  #dragOffs = null;
  #dragRaf = null;
  #pendingDragEvent = null;
  #dragStartHex = null;
  #dragChanged = false;
  #sbRect = null;
  #hueRect = null;
  #alphaRect = null;

  mount() {
    this.h = 0;
    this.s = 1;
    this.b = 1;
    this.a = 1;
    this.isOpen = false;
    this.dragSB = false;
    this.dragHue = false;
    this.dragAlpha = false;

    this.setChildren(`
      <h3></h3>
      <div class="cp-wrapper">
        <div class="cp-input">
            <span class="color-input"></span>
            <input type="text">
            <i class="dstrn-refresh-line"></i>
        </div>
      </div>
    `);

    const panelWrap = dComponent.fragment(`
      <div slot="content" class="picker-panel">
        <div class="cp-panel-inner">
          <div class="main-quadrant">
              <canvas class="cp-sb-canvas"></canvas>
              <div class="canvas-outline"></div>
              <div class="cursor cp-sb-cursor"></div>
          </div>
          <div class="hue-slider">
              <canvas class="cp-hue-canvas"></canvas>
              <div class="canvas-outline"></div>
              <div class="hue-cursor cp-hue-cursor"></div>
          </div>
          <div class="alpha-slider">
              <canvas class="cp-alpha-canvas"></canvas>
              <div class="canvas-outline"></div>
              <div class="alpha-cursor cp-alpha-cursor"></div>
          </div>
        </div>
      </div>
    `);

    const wrapper = this.querySelector(".cp-wrapper");
    const cpInput = this.querySelector(".cp-input");
    const PopoverCtor = customElements.get("d-popover");
    const popover = PopoverCtor ? new PopoverCtor() : document.createElement("d-popover");
    popover.setAttribute("trigger", "manual");
    popover.setAttribute("unstyled", "");
    popover.setAttribute("side", "bottom");
    popover.setAttribute("align", "start");
    popover.setAttribute("offset", "8");
    popover.appendChild(panelWrap);
    if (wrapper) wrapper.appendChild(popover);

    popover.mountSync?.();
    if (cpInput) popover.setAnchor?.(cpInput);

    this.#popover = popover;
    this.#heading = this.querySelector("h3");
    this.#syncHeading();
    this.input = this.querySelector("input");
    if (this.input) {
      this.input.id = this.id ? `${this.id}_inner` : "";
      this.input.value = this.value;
    }
    this.colorSwatch = this.querySelector(".color-input");
    this.sbCanvas = this.querySelector(".cp-sb-canvas");
    this.hueCanvas = this.querySelector(".cp-hue-canvas");
    this.alphaCanvas = this.querySelector(".cp-alpha-canvas");
    this.sbCursor = this.querySelector(".cp-sb-cursor");
    this.hueCursor = this.querySelector(".cp-hue-cursor");
    this.alphaCursor = this.querySelector(".cp-alpha-cursor");

    if (!this.setHex(this.value, false)) {
      this.setHex("#d3ac5f", false);
    }
    this.#initialValue = this.hex;

    this.#syncDisabled();
    if (this.opened) {
      this.open();
      this.setTimeout(() => {
        if (!this.isOpen) return;
        const measuredW = this.sbCanvas?.offsetWidth || 0;
        if (!measuredW || measuredW === this.#sbW) return;
        this.resizeCanvas();
        this.drawHueSlider();
        this.drawAlphaSlider();
        this.drawSB();
        this.updateUI();
      }, 0);
    }
  }

  #setupResizeObserver() {
    if (typeof ResizeObserver !== 'undefined' && !this.#resizeObserver) {
      this.#resizeObserver = new ResizeObserver(() => {
        if (!this.isOpen) return;
        this.resizeCanvas();
        this.drawHueSlider();
        this.drawAlphaSlider();
        this.drawSB();
        this.updateUI();
      });
      this.#resizeObserver.observe(this);
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventOffs = [];
    if (this.colorSwatch) {
      this.#eventOffs.push(this.listen(this.colorSwatch, "click", (e) => {
        e?.stopPropagation?.();
        if (this.disabled) return;
        this.toggle();
      }));
    }
    const resetIcon = this.querySelector("i");
    if (resetIcon) {
      this.#eventOffs.push(this.listen(resetIcon, "click", () => {
        if (this.disabled) return;
        this.clearError();
        this.setHex(this.#initialValue || this.value);
      }));
    }
    if (this.input) {
      this.#eventOffs.push(this.listen(this.input, "input", () => {
        if (this.disabled) return;
        if (this.setHex(this.input.value)) {
          this.clearError();
        }
      }));
    }
    if (this.sbCanvas) {
      this.#eventOffs.push(this.listen(this.sbCanvas, "pointerdown", e => this.startSB(e)));
    }
    if (this.hueCanvas) {
      this.#eventOffs.push(this.listen(this.hueCanvas, "pointerdown", e => this.startHue(e)));
    }
    if (this.alphaCanvas) {
      this.#eventOffs.push(this.listen(this.alphaCanvas, "pointerdown", e => this.startAlpha(e)));
    }
    if (this.#popover) {
      this.#eventOffs.push(this.listen(this.#popover, "open", (e) => {
        if (e.target === this.#popover) e.stopPropagation?.();
      }));
      this.#eventOffs.push(this.listen(this.#popover, "close", (e) => {
        if (e.target === this.#popover) e.stopPropagation?.();
        if (this.isOpen) this.close();
      }));
    }
  }

  #detachEvents() {
    if (this.#eventOffs) {
      for (const off of this.#eventOffs) off();
      this.#eventOffs = [];
    }
    this.#stopWindowDrag();
  }

  connected() {
    this.#attachEvents();
    this.#setupResizeObserver();
  }

  #syncHeading() {
    if (this.#heading) {
      this.#heading.textContent = this.label != null ? this.label : this.t("label", "color picker");
    }
  }

  #syncDisabled() {
    const isDisabled = Boolean(this.disabled);
    if (this.input) this.input.disabled = isDisabled;
    if (isDisabled) {
      this.stopDrag(false);
      if (this.isOpen) this.close();
    }
  }

  destroy() {
    this.stopDrag(false);
    this.#detachEvents();
    this.close();
    if (this.#resizeObserver) {
      this.#resizeObserver.disconnect();
      this.#resizeObserver = null;
    }
    if (this.#popover && typeof this.#popover.destroy === "function") {
      this.#popover.destroy();
    }
  }

  onLocaleChanged() {
    if (!this.isMounted) return;
    this.#syncHeading();
  }

  onPropChanged(name, oldVal) {
    if (name === "disabled") {
      this.#syncDisabled();
    }
    if (name === "value" && !this.#syncingValueProp) {
      if (!this.value || !this.setHex(this.value, false)) {
        const fallback = this.hex || (typeof oldVal === "string" && this.setHex(oldVal, false) ? this.hex : "#d3ac5f");
        this.#syncValueSilently(fallback);
        if (this.input) this.input.value = fallback;
      }
    }
    if (name === "label") {
      this.#syncHeading();
    }
    if (name === "opened") {
      if (this.opened && !this.isOpen) this.open();
      else if (!this.opened && this.isOpen) this.close();
    }
    if (this.input) {
      if (name === "id") this.input.id = this.id ? `${this.id}_inner` : "";
    }
  }

  open() {
    if (this.disabled) {
      if (this.opened) this.opened = false;
      return;
    }
    if (this.isOpen) return;
    this.isOpen = true;
    this.opened = true;
    this.classList.add("open");
    this.#popover?.open?.();
    this.resizeCanvas();
    this.drawHueSlider();
    this.drawAlphaSlider();
    this.drawSB();
    this.updateUI();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.opened = false;
    this.classList.remove("open");
    if (this.#popover?.isOpened) {
      this.#popover.close();
    }
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  resizeCanvas() {
    const scale = Math.max(2, (window.devicePixelRatio || 1) * 2);
    const sbW = this.sbCanvas.offsetWidth || 128;
    const sbH = this.sbCanvas.offsetHeight || 128;
    const hueW = this.hueCanvas.offsetWidth || 19.2;
    const hueH = this.hueCanvas.offsetHeight || 128;
    const alphaW = this.alphaCanvas.offsetWidth || 19.2;
    const alphaH = this.alphaCanvas.offsetHeight || 128;

    this.sbCanvas.width = sbW * scale;
    this.sbCanvas.height = sbH * scale;
    this.hueCanvas.width = hueW * scale;
    this.hueCanvas.height = hueH * scale;
    this.alphaCanvas.width = alphaW * scale;
    this.alphaCanvas.height = alphaH * scale;
    this.#sbW = sbW;
    this.#sbH = sbH;
    this.#hueH = hueH;
    this.#alphaH = alphaH;
    this.#scale = scale;
  }

  drawHueSlider() {
    if (!this.isConnected || !this.hueCanvas) return;
    const ctx = this.hueCanvas.getContext("2d");
    const w = this.hueCanvas.width;
    const h = this.hueCanvas.height;

    const gradient = ctx.createLinearGradient(0, 0, 0, h);

    for (let i = 0; i <= 360; i += 1) {
      gradient.addColorStop(i / 360, `hsl(${i}, 100%, 50%)`);
    }

    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
  }

  drawAlphaSlider() {
    if (!this.isConnected || !this.alphaCanvas) return;
    const ctx = this.alphaCanvas.getContext("2d");
    const w = this.alphaCanvas.width;
    const h = this.alphaCanvas.height;
    const scale = this.#scale || Math.max(2, (window.devicePixelRatio || 1) * 2);

    ctx.clearRect(0, 0, w, h);

    const tileSize = 6 * scale;
    const numCols = Math.ceil(w / tileSize);
    const numRows = Math.ceil(h / tileSize);

    ctx.fillStyle = "rgba(0, 0, 0, 0.25)";
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = "rgba(255, 255, 255, 0.18)";
    for (let i = 0; i < numCols; i++) {
      for (let j = 0; j < numRows; j++) {
        if ((i + j) % 2 === 0) {
          ctx.fillRect(i * tileSize, j * tileSize, tileSize, tileSize);
        }
      }
    }

    const { r, g, b } = this.hsbToRgb(this.h, this.s, this.b);
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 1)`);
    gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
  }

  drawSB() {
    if (!this.isConnected || !this.sbCanvas) return;
    const ctx = this.sbCanvas.getContext("2d");
    const w = this.sbCanvas.width;
    const h = this.sbCanvas.height;
    const scale = this.#scale || Math.max(2, (window.devicePixelRatio || 1) * 2);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const satGradient = ctx.createLinearGradient(0, 0, w, 0);
    satGradient.addColorStop(0, "white");
    satGradient.addColorStop(1, `hsl(${this.h}, 100%, 50%)`);
    ctx.fillStyle = satGradient;
    ctx.fillRect(0, 0, w, h);

    const valGradient = ctx.createLinearGradient(0, 0, 0, h);
    valGradient.addColorStop(0, "rgba(0,0,0,0)");
    valGradient.addColorStop(1, "rgba(0,0,0,1)");
    ctx.fillStyle = valGradient;
    ctx.fillRect(0, 0, w, h);

    const cols = 8;
    const rows = 8;
    const stepX = w / (cols + 1);
    const stepY = h / (rows + 1);
    const cx = w / 2;
    const cy = h / 2;
    const maxDist = Math.hypot(cx, cy);
    const radius = 2 * scale;

    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        const x = (i + 1) * stepX;
        const y = (j + 1) * stepY;
        const dist = Math.hypot(x - cx, y - cy);
        const opacity = 0.45 * (1 - (dist / maxDist) * 0.6);

        ctx.fillStyle = `rgba(255,255,255,${opacity})`;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  #syncValueSilently(val) {
    this.#syncingValueProp = true;
    try {
      this.value = val;
    } finally {
      this.#syncingValueProp = false;
    }
  }

  setHex(hex, emitChange = true) {
    if (typeof hex !== "string") return false;
    hex = hex.trim();

    if (!/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return false;

    const { h, s, b, a } = this.hexToHsb(hex);

    this.h = h;
    this.s = s;
    this.b = b;
    this.a = a;
    this.hex = this.hsbToHex(this.h, this.s, this.b, this.a);
    this.#syncValueSilently(this.hex);

    if (this.isOpen) {
      this.drawSB();
      this.drawAlphaSlider();
    }
    this.updateUI();
    if (emitChange) this.emit("change", this.hex);
    return true;
  }

  updateUI() {
    if (this.isConnected && this.input && this.colorSwatch && this.sbCanvas && this.sbCursor && this.hueCursor && this.alphaCursor) {
      this.input.value = this.hex;
      this.colorSwatch.style.backgroundColor = this.hex;

      const scale = this.#scale || Math.max(2, (window.devicePixelRatio || 1) * 2);
      const sbW = this.#sbW || (this.sbCanvas.width / scale);
      const sbH = this.#sbH || (this.sbCanvas.height / scale);

      this.sbCursor.style.transform = `translate3d(${(this.s * sbW)}px, ${((1 - this.b) * sbH)}px, 0) translate(-50%, -50%)`;

      const hueH = this.#hueH || (this.hueCanvas.height / scale);
      this.hueCursor.style.transform = `translate3d(0, ${((this.h / 360) * hueH)}px, 0) translate(-100%, -50%)`;

      const alphaH = this.#alphaH || (this.alphaCanvas.height / scale);
      this.alphaCursor.style.transform = `translate3d(0, ${((1 - this.a) * alphaH)}px, 0) translate(-100%, -50%)`;
    }
  }

  #startWindowDrag() {
    if (this.#dragOffs?.length) return;
    this.#dragOffs = [
      this.listen(window, "pointermove", e => this.onDrag(e)),
      this.listen(window, "pointerup", () => this.stopDrag(true)),
      this.listen(window, "pointercancel", () => this.stopDrag(false))
    ];
  }

  #stopWindowDrag() {
    if (this.#dragRaf) {
      this.cancelAnimationFrame(this.#dragRaf);
      this.#dragRaf = null;
    }
    this.#pendingDragEvent = null;
    if (this.#dragOffs) {
      for (const off of this.#dragOffs) off();
      this.#dragOffs = null;
    }
  }

  #flushPendingDrag() {
    const evt = this.#pendingDragEvent;
    this.#pendingDragEvent = null;
    if (!evt || this.disabled) return;
    if (this.dragSB) this.pickSB(evt);
    if (this.dragHue) this.pickHue(evt);
    if (this.dragAlpha) this.pickAlpha(evt);
  }

  startSB(e) {
    if (this.disabled) return;
    this.clearError();
    this.#dragStartHex = this.hex;
    this.#dragChanged = false;
    this.dragSB = true;
    this.setAttribute("dragging", "");
    this.#sbRect = this.sbCanvas.getBoundingClientRect();
    this.#sbW = this.#sbRect.width;
    this.#sbH = this.#sbRect.height;
    this.sbCanvas.setPointerCapture(e.pointerId);
    this.#startWindowDrag();
    this.pickSB(e);
  }

  startHue(e) {
    if (this.disabled) return;
    this.clearError();
    this.#dragStartHex = this.hex;
    this.#dragChanged = false;
    this.dragHue = true;
    this.setAttribute("dragging", "");
    this.#hueRect = this.hueCanvas.getBoundingClientRect();
    this.#hueH = this.#hueRect.height;
    this.hueCanvas.setPointerCapture(e.pointerId);
    this.#startWindowDrag();
    this.pickHue(e);
  }

  startAlpha(e) {
    if (this.disabled) return;
    this.clearError();
    this.#dragStartHex = this.hex;
    this.#dragChanged = false;
    this.dragAlpha = true;
    this.setAttribute("dragging", "");
    this.#alphaRect = this.alphaCanvas.getBoundingClientRect();
    this.#alphaH = this.#alphaRect.height;
    this.alphaCanvas.setPointerCapture(e.pointerId);
    this.#startWindowDrag();
    this.pickAlpha(e);
  }

  onDrag(e) {
    if (this.disabled) {
      this.stopDrag(false);
      return;
    }
    this.#pendingDragEvent = { clientX: e.clientX, clientY: e.clientY };
    if (typeof requestAnimationFrame !== "function") {
      this.#flushPendingDrag();
      return;
    }
    if (!this.#dragRaf) {
      this.#dragRaf = this.requestAnimationFrame(() => {
        this.#dragRaf = null;
        this.#flushPendingDrag();
      });
    }
  }

  stopDrag(commit = true) {
    if (this.#dragRaf) {
      this.cancelAnimationFrame(this.#dragRaf);
      this.#dragRaf = null;
    }
    if (commit && !this.disabled && this.#pendingDragEvent) {
      this.#flushPendingDrag();
    }
    const shouldEmitChange = Boolean(commit && !this.disabled && (this.#dragChanged || (this.#dragStartHex && this.hex !== this.#dragStartHex)));
    this.dragSB = false;
    this.dragHue = false;
    this.dragAlpha = false;
    this.#dragChanged = false;
    this.#dragStartHex = null;
    this.removeAttribute("dragging");
    this.#sbRect = null;
    this.#hueRect = null;
    this.#alphaRect = null;
    this.#sbW = null;
    this.#sbH = null;
    this.#hueH = null;
    this.#alphaH = null;
    this.#stopWindowDrag();
    if (shouldEmitChange) {
      this.emit("change", this.hex);
    }
  }

  #commitDragColor(redrawSB = false, redrawAlpha = false) {
    this.hex = this.hsbToHex(this.h, this.s, this.b, this.a);
    if (redrawSB && this.isOpen) this.drawSB();
    if (redrawAlpha && this.isOpen) this.drawAlphaSlider();
    this.updateUI();
    this.#syncValueSilently(this.hex);
    this.#dragChanged = true;
    this.emit("input", this.hex);
  }

  pickSB(e) {
    const rect = this.#sbRect || this.sbCanvas.getBoundingClientRect();
    let x = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
    let y = Math.max(0, Math.min(e.clientY - rect.top, rect.height));

    this.s = x / rect.width;
    this.b = 1 - y / rect.height;

    this.#commitDragColor(false, true);
  }

  pickHue(e) {
    const rect = this.#hueRect || this.hueCanvas.getBoundingClientRect();
    let y = Math.max(0, Math.min(e.clientY - rect.top, rect.height));

    this.h = (y / rect.height) * 360;
    this.#commitDragColor(true, true);
  }

  pickAlpha(e) {
    const rect = this.#alphaRect || this.alphaCanvas.getBoundingClientRect();
    let y = Math.max(0, Math.min(e.clientY - rect.top, rect.height));

    this.a = 1 - (y / rect.height);
    this.#commitDragColor(false, false);
  }

  hsbToRgb(h, s, v) {
    const f = (n) => {
      const k = (n + h / 60) % 6;
      const value = v - v * s * Math.max(Math.min(k, 4 - k, 1), 0);
      return Math.round(255 * value);
    };
    return { r: f(5), g: f(3), b: f(1) };
  }

  hsbToHex(h, s, v, a = 1) {
    const { r, g, b } = this.hsbToRgb(h, s, v);
    const rHex = r.toString(16).padStart(2, "0");
    const gHex = g.toString(16).padStart(2, "0");
    const bHex = b.toString(16).padStart(2, "0");
    if (a < 1) {
      const aHex = Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, "0");
      return `#${rHex}${gHex}${bHex}${aHex}`;
    }
    return `#${rHex}${gHex}${bHex}`;
  }

  hexToHsb(hex) {
    let r = 0, g = 0, b = 0, a = 1;

    if (hex.length === 4) {
      r = parseInt(hex[1] + hex[1], 16);
      g = parseInt(hex[2] + hex[2], 16);
      b = parseInt(hex[3] + hex[3], 16);
    } else if (hex.length === 5) {
      r = parseInt(hex[1] + hex[1], 16);
      g = parseInt(hex[2] + hex[2], 16);
      b = parseInt(hex[3] + hex[3], 16);
      a = parseInt(hex[4] + hex[4], 16) / 255;
    } else if (hex.length === 7) {
      r = parseInt(hex[1] + hex[2], 16);
      g = parseInt(hex[3] + hex[4], 16);
      b = parseInt(hex[5] + hex[6], 16);
    } else if (hex.length === 9) {
      r = parseInt(hex[1] + hex[2], 16);
      g = parseInt(hex[3] + hex[4], 16);
      b = parseInt(hex[5] + hex[6], 16);
      a = parseInt(hex[7] + hex[8], 16) / 255;
    }

    r /= 255; g /= 255; b /= 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;

    let h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
    }
    h *= 60;
    if (h < 0) h += 360;

    const s = max === 0 ? 0 : d / max;
    const v = max;

    return { h, s, b: v, a };
  }
}
dComponent.define(dColorPicker);