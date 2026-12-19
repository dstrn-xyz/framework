/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dImageInput extends dComponent {
  static form = true;
  static get tag() { return "d-image-input"; }

  static get translations() {
    return {
      en: {
        placeholder: "drag & drop image",
        subtitle: "or click to browse",
        replace: "replace",
        delete: "delete"
      },
      ja: {
        placeholder: "画像をドロップ",
        subtitle: "またはクリックして選択",
        replace: "変更",
        delete: "削除"
      }
    };
  }

  static get props() {
    return {
      accept: { type: "string", default: "image/png, image/jpeg, image/gif" },
      icon: { type: "string", default: "dstrn-pic-line" },
      name: { type: "string", default: "" },
      id: { type: "string", default: "" },
      placeholder: { type: "string", default: null },
      subtitle: { type: "string", default: null },
      replaceText: { type: "string", default: null, attribute: "replace-text" },
      deleteText: { type: "string", default: null, attribute: "delete-text" },
      noReplace: { type: "boolean", default: false, attribute: "no-replace" },
      noDelete: { type: "boolean", default: false, attribute: "no-delete" },
      fit: { type: "string", default: "contain" },
      aspectRatio: { type: "string", default: "", attribute: "aspect-ratio" },
      value: { type: "object", default: null, form: true }
    };
  }

  #previewSrc = "";
  #pendingRevokeSrc = "";
  #clearTimer = null;
  #clearTransitionOff = null;
  #input = null;
  #img = null;
  #placeholder = null;
  #overlay = null;
  #dropzone = null;
  #titleEl = null;
  #subTitleEl = null;
  #editSpan = null;
  #delSpan = null;
  #editBtn = null;
  #delBtn = null;
  #eventsOff = null;

  mount() {
    this.#cancelPendingClear(true);
    this.#previewSrc = this.#previewSrc || "";

    const showReplace = !this.noReplace;
    const showDelete = !this.noDelete;

    this.setChildren(`
      <div class="d-image-wrapper">
        <div class="d-image-dropzone">
          <img class="d-image-img" draggable="false">
          <div class="d-image-placeholder">
            <div class="d-image-icon-wrap">
              <i></i>
            </div>
            <div class="d-image-title"></div>
            <div class="d-image-subtitle"></div>
          </div>
          <div class="d-image-overlay">
            ${showReplace ? `<button type="button" class="d-image-action-btn edit-btn"><i class="dstrn-edit-line"></i><span></span></button>` : ""}
            ${showDelete ? `<button type="button" class="d-image-action-btn delete-btn"><i class="dstrn-delete-2-line"></i><span></span></button>` : ""}
          </div>
        </div>
        <input type="file">
      </div>
    `);

    this.#input = this.querySelector("input");
    this.#img = this.querySelector(".d-image-img");
    this.#placeholder = this.querySelector(".d-image-placeholder");
    this.#overlay = this.querySelector(".d-image-overlay");
    this.#dropzone = this.querySelector(".d-image-dropzone");
    this.#titleEl = this.querySelector(".d-image-title");
    this.#subTitleEl = this.querySelector(".d-image-subtitle");
    this.#editSpan = this.querySelector(".edit-btn span");
    this.#delSpan = this.querySelector(".delete-btn span");
    this.#editBtn = this.querySelector(".edit-btn");
    this.#delBtn = this.querySelector(".delete-btn");

    const iconEl = this.querySelector(".d-image-icon-wrap i");
    if (iconEl) iconEl.className = this.icon;

    const initialPreview = this.#previewSrc;
    this.#syncProps();
    if (initialPreview && typeof this.value !== "string" && !(typeof File !== "undefined" && this.value instanceof File)) {
      this.#setPreview(initialPreview);
    }
  }

  #syncTexts() {
    if (this.#titleEl) {
      this.#titleEl.textContent = this.placeholder != null ? this.placeholder : this.t("placeholder", "drag & drop image");
    }
    if (this.#subTitleEl) {
      this.#subTitleEl.textContent = this.subtitle != null ? this.subtitle : this.t("subtitle", "or click to browse");
    }
    if (this.#editSpan) {
      this.#editSpan.textContent = this.replaceText != null ? this.replaceText : this.t("replace", "replace");
    }
    if (this.#delSpan) {
      this.#delSpan.textContent = this.deleteText != null ? this.deleteText : this.t("delete", "delete");
    }
  }

  onLocaleChanged() {
    if (!this.isMounted) return;
    this.#syncTexts();
  }

  #syncProps(name = null) {
    if (name === "placeholder" || name === "subtitle" || name === "replaceText" || name === "deleteText" || !name) {
      this.#syncTexts();
    }
    if (this.#input) {
      if (name === "accept" || !name) this.#input.accept = this.accept;
      if (name === "id" || !name) this.#input.id = this.id ? `${this.id}_inner` : "";
      if (name === "disabled" || !name) this.#input.disabled = Boolean(this.disabled);
    }
    if (name === "disabled" || !name) {
      const isDisabled = Boolean(this.disabled);
      if (this.#editBtn) this.#editBtn.disabled = isDisabled;
      if (this.#delBtn) this.#delBtn.disabled = isDisabled;
    }
    if (this.#img && (name === "fit" || !name)) {
      this.#img.style.objectFit = this.fit;
    }
    if (name === "aspectRatio" || !name) {
      const ratio = typeof this.aspectRatio === "string" ? this.aspectRatio.trim() : "";
      if (ratio) {
        this.style?.setProperty?.("--d-image-aspect", ratio);
      } else {
        this.style?.removeProperty?.("--d-image-aspect");
      }
    }
    if (name === "value" || !name) {
      if (typeof this.value === "string") {
        this.#setPreview(this.value);
      } else if (typeof File !== "undefined" && this.value instanceof File) {
        const src = URL.createObjectURL(this.value);
        this.#setPreview(src);
      } else if (name === "value") {
        this.#setPreview("");
      }
    }
  }

  onPropChanged(name) {
    this.#syncProps(name);
  }

  get preview() { return this.#previewSrc; }
  set preview(src) { this.#setPreview(src); }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventsOff = [];

    this.#eventsOff.push(this.listen(this.#dropzone, "click", (e) => {
      if (this.disabled || e.target.closest(".d-image-action-btn")) return;
      this.#input.click();
    }));

    if (this.#editBtn) {
      this.#eventsOff.push(this.listen(this.#editBtn, "click", (e) => {
        e?.stopPropagation?.();
        if (this.disabled) return;
        this.#input.click();
      }));
    }

    if (this.#delBtn) {
      this.#eventsOff.push(this.listen(this.#delBtn, "click", (e) => {
        e?.stopPropagation?.();
        if (this.disabled) return;
        this.reset();
        this.emit("change", null);
      }));
    }

    this.#eventsOff.push(this.listen(this.#input, "change", (e) => {
      e?.stopPropagation?.();
      if (this.disabled) return;
      this.#updateImage(this.#input.files[0]);
    }));

    this.#eventsOff.push(this.listen(this, "dragover", (e) => {
      e.preventDefault();
      if (this.disabled) return;
      this.classList.add("dragover");
    }));

    this.#eventsOff.push(this.listen(this, "dragenter", (e) => {
      e.preventDefault();
      if (this.disabled) return;
      this.classList.add("dragover");
    }));

    this.#eventsOff.push(this.listen(this, "dragleave", (e) => {
      if (e.relatedTarget && this.contains(e.relatedTarget)) return;
      this.classList.remove("dragover");
    }));

    this.#eventsOff.push(this.listen(this, "drop", (e) => {
      e.preventDefault();
      this.classList.remove("dragover");
      if (this.disabled) return;
      const file = e.dataTransfer.files[0];
      this.#updateImage(file);
    }));
  }

  #updateImage(file) {
    if (!file) return;

    this.clearError();

    const wasSame = this.value === file;
    this.value = file;
    if (wasSame) this.#setPreview(URL.createObjectURL(file));
    this.emit("change", file);
    try {
      if (typeof DataTransfer !== 'undefined' && file instanceof File && this.#input) {
        const dt = new DataTransfer();
        dt.items.add(file);
        this.#input.files = dt.files;
      }
    } catch {}
  }

  #revokeBlob(url) {
    if (url && url.startsWith("blob:") && url !== this.#previewSrc) {
      URL.revokeObjectURL(url);
    }
  }

  #cancelPendingClear(clearImg = false) {
    if (this.#clearTimer) {
      this.clearTimeout(this.#clearTimer);
      this.#clearTimer = null;
    }
    if (this.#clearTransitionOff) {
      this.#clearTransitionOff();
      this.#clearTransitionOff = null;
    }
    const pending = this.#pendingRevokeSrc;
    this.#pendingRevokeSrc = "";
    if (clearImg && !this.#previewSrc && this.#img) {
      this.#img.removeAttribute("src");
    }
    this.#revokeBlob(pending);
  }

  #parseCssTimeMs(rawList, idx) {
    if (!rawList || !rawList.length) return 0;
    const token = rawList[idx % rawList.length]?.trim() || "";
    const val = parseFloat(token);
    if (!Number.isFinite(val)) return 0;
    return token.toLowerCase().endsWith("ms") ? val : val * 1000;
  }

  #findOpacityTransitionIndex(rawProps) {
    if (!rawProps) return 0;
    const props = String(rawProps).split(",");
    let idx = -1;
    for (let i = 0; i < props.length; i++) {
      const prop = props[i].trim();
      if (prop === "opacity" || prop === "all") idx = i;
    }
    return idx;
  }

  #resolveFadeDelayMs() {
    if (typeof getComputedStyle !== "function") return 420;
    const cs = getComputedStyle(this.#img);
    if (!cs) return 420;
    if (cs.transitionProperty === "none") return 0;
    if (!cs.transitionDuration) return 420;
    const idx = this.#findOpacityTransitionIndex(cs.transitionProperty);
    if (idx < 0) return 0;
    const durations = String(cs.transitionDuration).split(",");
    const durationMs = this.#parseCssTimeMs(durations, idx);
    if (durationMs <= 0) return 0;
    const delays = cs.transitionDelay ? String(cs.transitionDelay).split(",") : [];
    const totalMs = durationMs + this.#parseCssTimeMs(delays, idx);
    return totalMs > 0 ? Math.ceil(totalMs) + 20 : 0;
  }

  #schedulePreviewClear(prevSrc, fadeDelayMs) {
    if (fadeDelayMs <= 0) {
      this.#img.removeAttribute("src");
      this.#revokeBlob(prevSrc);
      return;
    }
    this.#pendingRevokeSrc = prevSrc && prevSrc.startsWith("blob:") ? prevSrc : "";
    this.#clearTransitionOff = this.listen(this.#img, "transitionend", (e) => {
      if (e.target === this.#img && e.propertyName === "opacity") {
        this.#cancelPendingClear(true);
      }
    });
    this.#clearTimer = this.setTimeout(() => {
      this.#cancelPendingClear(true);
    }, fadeDelayMs);
  }

  #setPreview(src = "") {
    const prevSrc = this.#previewSrc;
    const nextSrc = src || "";
    this.#previewSrc = nextSrc;

    if (nextSrc) {
      this.#cancelPendingClear();
      if (prevSrc !== nextSrc) this.#revokeBlob(prevSrc);
      if (!this.#img) return;
      this.#img.src = nextSrc;
      this.#img.classList.add("visible");
      if (this.#placeholder) this.#placeholder.classList.add("hidden");
      if (this.#overlay) this.#overlay.classList.add("visible");
      return;
    }

    if (!this.#img) {
      this.#cancelPendingClear();
      this.#revokeBlob(prevSrc);
      return;
    }
    if (this.#clearTimer) return;
    const isVisible = this.#img.classList.contains("visible");
    const hasSrc = this.#img.hasAttribute("src") || Boolean(this.#img.src);
    const fadeDelayMs = this.isConnected && hasSrc && isVisible ? this.#resolveFadeDelayMs() : 0;
    this.#img.classList.remove("visible");
    if (this.#placeholder) this.#placeholder.classList.remove("hidden");
    if (this.#overlay) this.#overlay.classList.remove("visible");
    this.#schedulePreviewClear(prevSrc, fadeDelayMs);
  }

  reset() {
    this.clearError();
    const wasNull = this.value == null;
    this.value = null;
    if (wasNull) this.#setPreview("");
    if (this.#input) this.#input.value = "";
  }

  connected() {
    if (!this.#previewSrc && typeof File !== "undefined" && this.value instanceof File) {
      this.#setPreview(URL.createObjectURL(this.value));
    }
    this.#attachEvents();
  }

  destroy() {
    const src = this.#previewSrc;
    if (src && src.startsWith("blob:")) {
      this.#previewSrc = "";
      this.#revokeBlob(src);
    }
    this.#cancelPendingClear(true);
    this.#detachEvents();
  }
}

dComponent.define(dImageInput);
