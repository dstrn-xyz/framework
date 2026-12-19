/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dFileInput extends dComponent {
  static form = true;
  static get tag() { return "d-file-input"; }

  static get translations() {
    return {
      en: {
        placeholder: "drag & drop file",
        subtitle: "or click to browse",
        remote_file: "remote file"
      },
      ja: {
        placeholder: "ファイルをドロップ",
        subtitle: "またはクリックして選択",
        remote_file: "リモートファイル"
      }
    };
  }

  static get props() {
    return {
      accept: { type: "string", default: "*/*" },
      icon: { type: "string", default: "dstrn-folder-line" },
      name: { type: "string", default: "" },
      id: { type: "string", default: "" },
      placeholder: { type: "string", default: null },
      subtitle: { type: "string", default: null },
      compact: { type: "boolean", default: true },
      multiple: { type: "boolean", default: false },
      value: { type: "object", default: null, form: true }
    };
  }

  #input = null;
  #placeholder = null;
  #list = null;
  #dropzone = null;
  #titleEl = null;
  #subTitleEl = null;
  #eventsOff = null;

  mount() {
    this.setChildren(`
      <div class="d-file-wrapper">
        <div class="d-file-dropzone">
          <div class="d-file-placeholder">
            <div class="d-file-icon-wrap">
              <i></i>
            </div>
            <div class="d-file-text">
              <div class="d-file-title"></div>
              <div class="d-file-subtitle"></div>
            </div>
          </div>
        </div>
        <div class="d-file-list"></div>
        <input type="file">
      </div>
    `);

    this.#input = this.querySelector("input");
    this.#placeholder = this.querySelector(".d-file-placeholder");
    this.#list = this.querySelector(".d-file-list");
    this.#dropzone = this.querySelector(".d-file-dropzone");
    this.#titleEl = this.querySelector(".d-file-title");
    this.#subTitleEl = this.querySelector(".d-file-subtitle");

    const iconEl = this.querySelector(".d-file-icon-wrap i");
    if (iconEl) iconEl.className = this.icon;
    this.#syncProps();
  }

  #syncTexts() {
    if (this.#titleEl) {
      this.#titleEl.textContent = this.placeholder != null ? this.placeholder : this.t("placeholder", "drag & drop file");
    }
    if (this.#subTitleEl) {
      this.#subTitleEl.textContent = this.subtitle != null ? this.subtitle : this.t("subtitle", "or click to browse");
    }
  }

  onLocaleChanged() {
    if (!this.isMounted) return;
    this.#syncTexts();
    const files = this.value;
    if (typeof files === "string" || (Array.isArray(files) && files.some((item) => typeof item === "string"))) {
      this.#renderList();
    }
  }

  #syncProps(name = null) {
    if (name === "placeholder" || name === "subtitle" || !name) {
      this.#syncTexts();
    }
    if (this.#input) {
      if (name === "accept" || !name) this.#input.accept = this.accept;
      if (name === "id" || !name) this.#input.id = this.id ? `${this.id}_inner` : "";
      if (name === "multiple" || !name) this.#input.multiple = this.multiple;
      if (name === "disabled" || !name) this.#input.disabled = Boolean(this.disabled);
    }
    if ((name === "disabled" || !name) && this.#list) {
      this.#list.querySelectorAll(".d-file-item-delete").forEach(btn => {
        btn.disabled = Boolean(this.disabled);
      });
    }
    if (name === "compact" || !name) {
      if (this.compact) {
        this.classList.add("is-compact");
      } else {
        this.classList.remove("is-compact");
      }
    }
    if (name === "value" || !name) {
      this.#renderList();
    }
  }

  onPropChanged(name) {
    this.#syncProps(name);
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
      this.listen(this.#dropzone, "click", () => {
        if (this.disabled) return;
        this.#input.click();
      }),
      this.listen(this.#list, "click", (e) => {
        if (this.disabled) return;
        const deleteBtn = e.target.closest(".d-file-item-delete");
        if (!deleteBtn) return;
        const index = parseInt(deleteBtn.getAttribute("data-index"), 10);
        this.#removeFile(index);
      }),
      this.listen(this.#input, "change", (e) => {
        e?.stopPropagation?.();
        if (this.disabled) return;
        const files = Array.from(this.#input.files);
        if (files.length === 0) return;
        this.#updateFiles(files);
      }),
      this.listen(this, "dragover", (e) => {
        e.preventDefault();
        if (this.disabled) return;
        this.classList.add("dragover");
      }),
      this.listen(this, "dragenter", (e) => {
        e.preventDefault();
        if (this.disabled) return;
        this.classList.add("dragover");
      }),
      this.listen(this, "dragleave", (e) => {
        if (e.relatedTarget && this.contains(e.relatedTarget)) return;
        this.classList.remove("dragover");
      }),
      this.listen(this, "drop", (e) => {
        e.preventDefault();
        this.classList.remove("dragover");
        if (this.disabled) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length === 0) return;
        this.#updateFiles(files);
      })
    ];
  }

  #updateFiles(files) {
    this.clearError();
    const prev = this.value;

    if (this.multiple) {
      let current = Array.isArray(this.value) ? [...this.value] : [];
      files.forEach(file => {
        if (!current.some(f => (typeof f === "string" ? f : f.name) === file.name)) {
          current.push(file);
        }
      });
      this.value = current;
    } else {
      this.value = files[0];
    }
    if (this.value === prev) this.#renderList();
    this.emit("change", this.value);
    this.#syncInputFiles();
  }

  #syncInputFiles() {
    if (!this.#input) return;
    try {
      if (typeof DataTransfer !== 'undefined') {
        const dt = new DataTransfer();
        const files = Array.isArray(this.value) ? this.value : (this.value ? [this.value] : []);
        for (let i = 0; i < files.length; i++) {
          if (files[i] instanceof File) dt.items.add(files[i]);
        }
        this.#input.files = dt.files;
      }
    } catch {}
  }

  #removeFile(index) {
    this.clearError();
    const prev = this.value;
    if (this.multiple && Array.isArray(this.value)) {
      const current = [...this.value];
      current.splice(index, 1);
      this.value = current.length > 0 ? current : null;
    } else {
      this.value = null;
    }
    if (!this.value && this.#input) this.#input.value = "";
    else this.#syncInputFiles();
    if (this.value === prev) this.#renderList();
    this.emit("change", this.value);
  }

  #renderList() {
    if (!this.#list) return;
    this.#list.replaceChildren();
    const files = Array.isArray(this.value) ? this.value : (this.value ? [this.value] : []);

    if (files.length === 0) {
      this.#list.classList.remove("visible");
      return;
    }

    this.#list.classList.add("visible");

    files.forEach((file, index) => {
      const isString = typeof file === "string";
      const name = isString ? file.substring(file.lastIndexOf("/") + 1) : file.name;
      const size = isString ? this.t("remote_file", "remote file") : this.#formatBytes(file.size);

      const item = document.createElement("div");
      item.className = "d-file-item";
      const itemFrag = dComponent.fragment(`
        <div class="d-file-item-left">
          <div class="d-file-item-icon">
            <i class="dstrn-file"></i>
          </div>
          <div class="d-file-item-meta">
            <div class="d-file-item-name"></div>
            <div class="d-file-item-size"></div>
          </div>
        </div>
        <button type="button" class="d-file-item-delete">
          <i class="dstrn-delete-2-line"></i>
        </button>
      `);
      item.replaceChildren(itemFrag);

      const nameEl = item.querySelector(".d-file-item-name");
      if (nameEl) nameEl.textContent = name;
      const sizeEl = item.querySelector(".d-file-item-size");
      if (sizeEl) sizeEl.textContent = size;
      const delBtn = item.querySelector(".d-file-item-delete");
      if (delBtn) {
        delBtn.setAttribute("data-index", index);
        delBtn.disabled = Boolean(this.disabled);
      }

      this.#list.appendChild(item);
    });
  }

  #formatBytes(bytes, decimals = 1) {
    if (bytes === 0) return "0 Bytes";
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ["Bytes", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + " " + sizes[i];
  }

  reset() {
    this.clearError();
    const wasNull = this.value == null;
    this.value = null;
    if (wasNull) this.#renderList();
    if (this.#input) this.#input.value = "";
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    this.#detachEvents();
  }
}
dComponent.define(dFileInput);
