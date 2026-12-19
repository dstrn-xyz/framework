/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dSlider extends dComponent {
  static form = true;
  static get tag() { return "d-slider"; }
  static #defaultSfx = `data:audio/mp3;base64,SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYxLjQuMTAwAAAAAAAAAAAAAAD/+1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABYaW5nAAAADwAAAA4AAAwcAFZWVlZWVlZra2tra2trgYGBgYGBgZCQkJCQkJCqqqqqqqqqubm5ubm5ucHBwcHBwcHKysrKysrKytXV1dXV1dXd3d3d3d3d5ubm5ubm5u7u7u7u7u739/f39/f3/////////wAAAABMYXZjNjEuOS4AAAAAAAAAAAAAAAAkA3gAAAAAAAAMHDfawugAAAAAAAAAAAAAAAAAAAAA//vQZAAAAasA3n0AAAAgYAoSoAAAF71ZgfmckECmACszAAAAAAAKhkZ9QM1EPnykHDhcPxOH4IVh9QIVOlHT/D//UAwfB98uD5+UOfggCYPg+H/4Ph/WD4PnBAH//8uD7xGD7xA44UdKHP5cPg+D4Pghr////4OAgGP5WwzhTtBEgIhUMxMPRqaG/Mi5uo9VTNAfgwAguKOCtT9YkBhwkSQIt45COBIEYFbPi40XpS8/a7Wd1WlID0aLcbezmWaxqbmDtRNmjSZZLsXIjMOV6WOSCMwRDUUt35ZD0Oxq5nqkfqS8tX6/ZjOzfl3dfvK7EYhH6SI2orXqORXmcpblW67TIoDsxucsb+9KpE/v0NrVzPDtf7e6SVP7V/Glyy+r9bCr3Df71n38uRCzuxYt4f3eNa9MyNVg9ytSqqqTo9EAAAERLMqGCR6AbYEECEKWNHS14rULaQVbZ98l//////QqtXJGczMSA2TcIBKLxaMhyKwVCCEBXfUGJJOSSiAoeHAw/GlVnZWZqPNdKyyozo8RKJlUpUJUqsjuaVszp20fctGQzMcRVFEudtfldmL6J9c1Hyji3YylKOq0l6AJIpJFEkCQO57nnw+97hQRlTmNOzdO/jkPpq/X++5f+r1v9Wvc2UOJg0JBzDosheIBWYXMIhpXK4pylR4IQjZFJgqGiBrBoNKArDYiDoFAQiS7rDQFcPZ8qt3BoqCpGd8NXbf2NdAxVRr2gQVvVvdZAxSHljUBUQgigjedIku+OEpH5W7MeRC4qtp8psqejvf+/9OKXfx1aABmZGVnAbGwKgCCzueQYmRySTCKT5EDILBwRDGgzIlQ0s788AioQklC0k3jYti9f7PP2gEdn6qAeWvIXlMGFLFBOFECqAlrpQ3K8oPoe9AHR2t2Dl+9b7ylZPG/uLgGTZ0OYi0X0gQCKNIvhAAXjC5DYvMkTb7Eb9ICreCM2CYOHD6iD0nRQWZNFm+PON/ybS5A8m3T//90v/rDAAjDjfSAif+Sp1whMc2YXL3Hh0Jzdk/XxhhL7BayrOOUtdJCxdFbUCYYXFWIUmn13dH/R9AAAD94ie0AAP1bMYGHKvTOKIcWDMo6Wr1pEaQJIP/7YGTwgALbTdv/MKACJKAajeAAAAjELW3kvMhgsgApsAAAADVf+sAAAbeCa6AAVeVpwgBIs+qTEDOgMrMDU1t1M//2uh2hydhgH1bX1bQOAADmOMPE//+YUVvMapQolwYlQVDX/h0C0gjDQ4Civ1KUvmN///0M5g8FVQ4M3itAy6nACgAAAAAP/97jn/bMaWAJe7zNpVFF7wS8EeE2ijDmc2OGKRsPm6DDJhlhxwjQNazxuggwgKKEDAYvhOKJkT541/OJpcni4eCn1q/xJyxD/9hH/+0BgcTC8SiUagIAAAAAD6vIIBlqNAAgOLyoXwFaJ47pppFIU/6bsG/icCUIv8vDmP/7YGTngAGfCdX4oDCQMwAKKQAAAAaMR0mABSNA1omo8AEwOGgpQh4gMT4bwH6jQ/f5wg93/V/wv//+tgTDPCKpkNdhgB+2EpRAD6J2ThCFez1rhiWmWOBhwoNcyP+Z5lgQ1r1ymZxpFZWNjXiClCWT7/+UEyT7IdCJpyFCQjApUAP+Yf1IMOUPFkdFeGkxlL+0luIYX1ARJBQ0HeZPUIUBUSoeIZn/9UotoksRYEiz1fS5jC7GDukGCEd3VBFvAAAyeXUA6PRqJ5hF+UC7OIUV/+Tipvy9MimizVNsKdJKDVJ5mMN0AAARCbkSYInhSiJGFLxZEqxhjk85bsYlwsY32XbepP/7QGTvgZECE9XoBRrIJ4RKjQEiZAMIUVW0EQAgTJBptoBQActlb5MnBltqRuAhCZlxQlH+6lkZixbojmkKKagAAf+6DfA0wBJTFvoBAmpzB6ue4IA75lUlJQnf7iyqAAAAVQQoAAGoYYxvdDlQWBDn/yygAAANmKMAAA3UCC4X9W8IqEg2b/9RMCxgijBlErwiJATmv/uKgK0EUcoxD+UUDxJwM//0rTUAAADdCjgAAZQUWW1k//twRP6AAtglU25iIABHJJqNyEQAB4yDWfzxgAD+Dqp/sjAAxZ7Q/5mEAgAAAIoQRMQAAa5gZj+ZWMYtXf///2qDChEyCIN0+AR2/mBjncCOH//cJRONtRhRj1CNQNhIF1PFzjf/JLUCQWiIgiAAAWiyEafza/3cSCUS//nXgAAYXgEQAABpdxCAY443rcOjnjf/7wBgALgQH5CyiAAzfXONGkA1ggokoYQQ5RUIGAog8P/94bVMQU1FMy4xMAAAdEwANCAnL72ERjIf//SPAAAAcKAYICW/+L0D2VQK4YGMBhM/6zlQY7MPCA4G7E+xChLAzEFCTEFNRQAAAIyIAAAAa4Icv0KjCwYvtB56wAAAG4KAAABxAy/vWWFA7tkQLEKAHkFXf5E5D3CyOBMDA2AQMW/0JKx2CP/7QET6CRFBC9T4LDEyK0Q6bQEjDAK0U1GgBEpoeooqNAMJEZVMQU1FVVUAAMzAADhP6HSGIKjiwAAAHCIAAABucW/0MwUBACocBTLh6QG+A+5En/geIMwAgJkKINEFO312KzBD3//IqkxBTUUzLjEwMKqqqqqqAAAAkpgAAXAoo7tk5VOuaDgAAAOoUAAADjDr5f8uAsGCp8wt4w7cJBAOniADcEAHa+Z4zSi2TEFNRTMuMTAw//sQZP8JkKQSU2gCG6AWAmqNAGZ2AdQvUaAAQYBBCSn0AAgwqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqgAA0MAAJUAn/1aVjCkgAAsAH/g1yoinQapMQU1FMy4xMDD/+xBk/AmQqAvU6AUTgBcEGl0AImBCZE9HoAxMgEWF6jQAnYCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv/7IET1gZCxENLoARDgFeI6fQAlVQHwR0+AgEboSAaptAAMMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqr/+xBk+YmQiBHRSAAQYA3BaksAAgxBiEVLgBRuCDKJaKQBDdCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv/7EGT9iZCiFNFoAkOgEUJ6TQBDdEGkUUmgCG6IMwopMAEN0Kqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq//sQZPyJkGoTUcgAEGIUInotAEN0QZwxSyABIZg7iam0AQ3Qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqr/+xBE+IuQhRPR4AAYYBIhmk0ASXBBJDFFAAhuACiJ6TQAidiqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv/7EGTqD/BrE1DIAxOACyAaCAAAAAAAAf4AAAAgAAA/wAAABKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq`;

  static get props() {
    return {
      value: { type: "number", default: 0.5, form: true },
      min: { type: "number", default: 0 },
      max: { type: "number", default: 1 },
      step: {
        type: "number",
        default: 0.01,
        syncAttr: true,
        normalize: v => {
          if (v == null || v === "") return undefined;
          if (typeof v === "string" && v.trim() === "any") return "any";
          const n = Number(v);
          return Number.isFinite(n) ? n : undefined;
        }
      },
      name: { type: "string", default: "" },
      id: { type: "string", default: "" },
      sfx: { type: "string", default: "", syncAttr: true },
      thumbColor: { type: "string", default: "var(--accent)", attribute: "thumbcolor" },
      fillColor: { type: "string", default: "var(--accent-d)", attribute: "fillcolor" },
      trackColor: { type: "string", default: "var(--border-muted)", attribute: "trackcolor" }
    };
  }

  #lastPlayed = 0;
  #isDragging = false;
  #lastPct = -1;
  #explicitStep = false;
  #useSfx = false;
  #eventsOff = null;
  #stateTimeout = null;
  #lastStateTime = 0;
  #skipPropVisualSync = false;

  mount() {
    this.#lastPlayed = 0;
    this.#isDragging = false;
    this.#lastPct = -1;
    this.#explicitStep = this.#hasValidStepAttr() || this.step !== 0.01;
    this.#initSfx();

    this.style.setProperty("--d-slider-thumb", this.thumbColor);
    this.style.setProperty("--d-slider-fill", this.fillColor);
    this.style.setProperty("--d-slider-track", this.trackColor);

    let input = this.querySelector("input");
    if (!input) {
      this.setChildren(`
        <input type="hidden">
        <div class="sl-bg">
          <div class="sl-fill"></div>
          <div class="sl-thumb"></div>
        </div>
      `);
      input = this.querySelector("input");
    }
    this.input = input;
    if (this.input) {
      if (this.id) this.input.id = `${this.id}_inner`;
      this.input.value = this.value;
      this.input.disabled = Boolean(this.disabled);
    }

    this.#updateVisuals();
    this.#updateIndicator();
    this.#syncTabIndex();
  }

  #syncTabIndex() {
    if (this.disabled) {
      if (this.hasAttribute("tabindex")) this.removeAttribute("tabindex");
    } else if (this.getAttribute("tabindex") !== "0") {
      this.setAttribute("tabindex", "0");
    }
  }

  #initSfx() {
    this.#useSfx = this.hasAttribute("sfx") || Boolean(this.sfx);
    if (!this.#useSfx) {
      if (this.sound) {
        try { this.sound.pause(); } catch {}
        this.sound = null;
      }
      return;
    }
    if (!this.sound) {
      this.sound = new Audio();
      this.sound.preload = "auto";
    }
    this.sound.src = this.sfx || dSlider.#defaultSfx;
  }

  #getBounds() {
    const rawMin = Number(this.min);
    const min = Number.isFinite(rawMin) ? rawMin : 0;
    const rawMax = Number(this.max);
    const max = Number.isFinite(rawMax) ? rawMax : 1;
    return { min, max, range: max - min };
  }

  #calcPct(val) {
    const { min, range } = this.#getBounds();
    if (range <= 0) return 0;
    const num = Number(val);
    const pct = ((num - min) / range) * 100;
    return Math.round(Math.max(0, Math.min(100, pct)));
  }

  #getPrecision(num) {
    if (!Number.isFinite(num)) return 0;
    const str = String(num);
    if (str.includes("e-")) {
      const parts = str.split("e-");
      return parseInt(parts[1], 10);
    }
    const dec = str.split(".")[1];
    return dec ? dec.length : 0;
  }

  #hasValidStepAttr() {
    const raw = this.getAttribute("step");
    if (raw === null) return false;
    const trimmed = raw.trim();
    return trimmed === "any" || (trimmed !== "" && Number.isFinite(Number(trimmed)) && Number(trimmed) > 0);
  }

  #getStep() {
    const s = parseFloat(this.step);
    if ((this.#explicitStep || this.#hasValidStepAttr()) && !isNaN(s) && s > 0) return s;
    if (!isNaN(s) && s > 0 && s !== 0.01) return s;
    const { min, max } = this.#getBounds();
    const range = Math.abs(max - min);
    if (range > 2 && Number.isInteger(min) && Number.isInteger(max)) {
      return 1;
    }
    return 0.01;
  }

  #snapValue(val) {
    const { min, max } = this.#getBounds();
    if (this.step === "any" || this.getAttribute("step") === "any") {
      const clamped = Math.max(min, Math.min(max, val));
      return parseFloat(clamped.toFixed(4));
    }
    const step = this.#getStep();
    const clamped = Math.max(min, Math.min(max, val));
    const steps = Math.round((clamped - min) / step);
    const snapped = min + steps * step;
    const precision = Math.max(this.#getPrecision(step), this.#getPrecision(min));
    return parseFloat(Math.max(min, Math.min(max, snapped)).toFixed(precision));
  }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventsOff = [
      this.listen(this, "keydown", (e) => this.#onKeyDown(e)),
      this.listen(this, "pointerdown", (e) => this.#onPointerDown(e))
    ];
  }

  #onKeyDown(e) {
    if (this.disabled) return;
    const stepVal = this.#getStep();
    const val = parseFloat(this.value);

    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      this.value = this.#snapValue(val - stepVal);
      this.#emitEvents();
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      this.value = this.#snapValue(val + stepVal);
      this.#emitEvents();
    }
  }

  #commitVal(val) {
    this.value = val;
    const roundedPct = this.#calcPct(val);
    if (this.#lastPct !== roundedPct) {
      this.#updateIndicator(roundedPct);
      this.#lastPct = roundedPct;
      dComponent.triggerHaptic("selection", this);
    }
    this.emit("input", val);
  }

  #clearStateTimeout() {
    if (this.#stateTimeout) {
      this.clearTimeout(this.#stateTimeout);
      this.#stateTimeout = null;
    }
  }

  #onPointerDown(e) {
    if (this.disabled || this.#isDragging || e.target?.closest?.(".error-message")) return;
    this.clearError();
    e.preventDefault();
    this.#isDragging = true;
    this.focus();

    const rect = this.getBoundingClientRect();
    const cachedLeft = rect.left;
    const cachedWidth = rect.width || 1;

    const startX = e.clientX;
    const startY = e.clientY;
    let hasDragged = false;

    let offMove, offUp, offCancel;
    const stopListeners = () => {
      if (offMove) offMove();
      if (offUp) offUp();
      if (offCancel) offCancel();
      this.#clearStateTimeout();
      this.classList.remove("is-dragging");
      this.#isDragging = false;
    };

    const resolvePointerValue = (clientX) => {
      const percent = (clientX - cachedLeft) / cachedWidth;
      const scale = Math.max(0, Math.min(1, percent));
      const { min, range } = this.#getBounds();
      const val = this.#snapValue(min + scale * range);
      const visualScale = range > 0 ? Math.max(0, Math.min(1, (val - min) / range)) : scale;
      return { val, visualScale };
    };

    const handleMove = (evt) => {
      if (this.disabled) {
        stopListeners();
        return;
      }
      if (evt.type === "pointermove" && !hasDragged) {
        const dist = Math.hypot(evt.clientX - startX, evt.clientY - startY);
        if (dist > 4) {
          hasDragged = true;
          this.classList.add("is-dragging");
        }
      }

      const { val, visualScale } = resolvePointerValue(evt.clientX);

      this.style.setProperty("--slider-scale-x", visualScale);
      this.#playSfx();

      const now = Date.now();
      if (!this.#lastStateTime || now - this.#lastStateTime >= 100) {
        this.#clearStateTimeout();
        this.#commitVal(val);
        this.#lastStateTime = now;
        return;
      }
      this.#clearStateTimeout();
      this.#stateTimeout = this.setTimeout(() => {
        this.#stateTimeout = null;
        if (this.disabled || !this.#isDragging) return;
        this.#commitVal(val);
        this.#lastStateTime = Date.now();
      }, 100);
    };

    const handleUp = (evt) => {
      const wasDisabled = this.disabled;
      stopListeners();
      if (wasDisabled) return;

      const { val, visualScale } = resolvePointerValue(evt.clientX);

      this.style.setProperty("--slider-scale-x", visualScale);
      this.#skipPropVisualSync = true;
      try {
        this.#commitVal(val);
      } finally {
        this.#skipPropVisualSync = false;
      }
      this.emit("change", this.value);
    };

    offMove = this.listen(window, "pointermove", handleMove);
    offUp = this.listen(window, "pointerup", handleUp);
    offCancel = this.listen(window, "pointercancel", handleUp);

    handleMove(e);
  }

  onPropChanged(name, oldVal, newVal) {
    if (name === "step") {
      this.#explicitStep = newVal !== undefined;
    }
    if (name === "sfx") {
      this.#initSfx();
    }

    if (name === "thumbColor") this.style.setProperty("--d-slider-thumb", this.thumbColor);
    else if (name === "fillColor") this.style.setProperty("--d-slider-fill", this.fillColor);
    else if (name === "trackColor") this.style.setProperty("--d-slider-track", this.trackColor);

    if (name === "disabled") {
      this.#syncTabIndex();
    }

    if (this.input) {
      if (name === "value") this.input.value = this.value;
      if (name === "id") this.input.id = this.id ? `${this.id}_inner` : "";
      if (name === "disabled") this.input.disabled = this.disabled;
    }

    if (name === "id") {
      this.textIndicator = null;
      if (this.isMounted) this.#updateIndicator();
    } else if (["value", "min", "max", "step"].includes(name) && !this.#isDragging && !this.#skipPropVisualSync) {
      this.#updateVisuals();
      this.#updateIndicator();
    }
  }

  getValue() { return this.value; }
  setValue(v) { this.value = v; }

  #updateVisuals() {
    const { min, range } = this.#getBounds();
    const scale = range > 0 ? Math.max(0, Math.min(1, (Number(this.value) - min) / range)) : 0;
    this.style.setProperty("--slider-scale-x", scale);
  }

  #getTextIndicator() {
    if (this.textIndicator && this.textIndicator.isConnected === false) {
      this.textIndicator = null;
    }
    if (!this.textIndicator && this.id) {
      const attr = dComponent.escapeSelector(`data-slider-${this.id}`);
      this.textIndicator = document.querySelector(`[${attr}]`);
    }
    return this.textIndicator;
  }

  #updateIndicator(pct = null) {
    const indicator = this.#getTextIndicator();
    if (!indicator) return;
    const value = pct !== null ? pct : this.#calcPct(this.value);
    indicator.textContent = `${value}%`;
  }

  #playSfx() {
    if (!this.#useSfx) return;
    const now = Date.now();
    if (now - this.#lastPlayed > 100) {
      this.sound.currentTime = 0;
      const playPromise = this.sound.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {});
      }
      this.#lastPlayed = now;
    }
  }

  #emitEvents() {
    this.clearError();
    this.emit("input", this.value);
    this.emit("change", this.value);
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    this.#isDragging = false;
    this.#clearStateTimeout();
    this.#detachEvents();
    if (this.sound) {
      try { this.sound.pause(); } catch {}
    }
  }
}
dComponent.define(dSlider);