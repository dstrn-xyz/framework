/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dCombobox extends dComponent {
  static form = true;
  static get tag() { return "d-combobox"; }

  static get translations() {
    return {
      en: {
        empty: "no results",
        search: "search",
        add_placeholder: "add item"
      },
      ja: {
        empty: "結果が見つかりません",
        search: "検索",
        add_placeholder: "項目を追加"
      }
    };
  }

  static get props() {
    return {
      placeholder: { type: "string", default: "" },
      value: { type: "string", default: null, form: true },
      allowSearch: { type: "boolean", default: false, attribute: "allow-search" },
      allowInput: { type: "boolean", default: false, attribute: "allow-input" },
      isHorizontal: { type: "boolean", default: false, attribute: "horizontal" },
      name: { type: "string", default: "" },
      id: { type: "string", default: "" },
      emptyText: { type: "string", default: null, attribute: "empty-text" },
      options: { type: "array", default: [] }
    };
  }

  static #instances = new Set();
  static #optionIndexes = new WeakMap();

  #normalizedOptions = null;
  #optionEls = [];
  #open = false;
  #highlightIndex = -1;
  #searchQuery = "";
  #popover = null;
  #wasDestroyed = false;
  #main = null;
  #searchInput = null;
  #addInput = null;
  #searchWrap = null;
  #addWrap = null;
  #optionsContainer = null;
  #addingOption = false;
  #selectedSpan = null;
  #dropdown = null;
  #addBtn = null;
  #eventOffs = null;

  static closeAll(except = null) {
    for (const el of dCombobox.#instances) {
      if (el !== except && el.#open) {
        el.#close();
      }
    }
  }

  #getOptions() {
    let opts = this.#normalizedOptions || this.options;
    if (typeof opts === "function") opts = opts();
    if (!Array.isArray(opts)) return [];
    return opts;
  }

  mount() {
    dCombobox.#instances.add(this);
    this.#optionEls = [];
    this.#open = false;
    this.#highlightIndex = -1;
    this.#searchQuery = "";

    this.#parseChildOptions();

    const opts = this.#getOptions();
    if (!this.value && !this.placeholder && opts.length > 0) {
      this.value = opts[0].value;
    }

    this.#renderShell();
    this.#syncDisabled();
    this.#syncSearchVisibility();
    this.#syncAddVisibility();
    this.#syncHorizontalClass();
    this.onPropChanged("options");
  }

  connected() {
    dCombobox.#instances.add(this);
    if (this.#popover && !this.#popover.parentNode) {
      this.appendChild(this.#popover);
    }
    this.#attachEvents();
    if (this.#wasDestroyed) {
      this.#wasDestroyed = false;
      this.#syncDisabled();
    }
  }

  #syncDisabled() {
    const isDisabled = Boolean(this.disabled);
    if (this.#main) {
      if (isDisabled) this.#main.removeAttribute("tabindex");
      else if (this.#main.getAttribute("tabindex") !== "0") this.#main.setAttribute("tabindex", "0");
    }
    if (this.#searchInput) this.#searchInput.disabled = isDisabled;
    if (this.#addInput) this.#addInput.disabled = isDisabled;
    if (isDisabled && this.#open) this.#close();
  }

  #syncSearchVisibility() {
    if (!this.#searchWrap) return;
    if (this.allowSearch) this.#searchWrap.removeAttribute("hidden");
    else this.#searchWrap.setAttribute("hidden", "");
  }

  #syncAddVisibility() {
    if (!this.#addWrap) return;
    if (this.allowInput) this.#addWrap.removeAttribute("hidden");
    else this.#addWrap.setAttribute("hidden", "");
  }

  #syncHorizontalClass() {
    if (!this.#optionsContainer) return;
    this.#optionsContainer.classList.toggle("options-horizontal", this.isHorizontal);
    this.#optionsContainer.classList.toggle("options-vertical", !this.isHorizontal);
  }

  onPropChanged(name) {
    if (name === "disabled") {
      this.#syncDisabled();
      return;
    }
    if (name === "value") {
      this.#refreshSelectedText();
      this.#syncOptionState();
      return;
    }
    if (name === "placeholder") {
      this.#refreshSelectedText();
      return;
    }
    if (name === "allowSearch") {
      this.#syncSearchVisibility();
      return;
    }
    if (name === "allowInput") {
      this.#syncAddVisibility();
      return;
    }
    if (name === "isHorizontal") {
      this.#syncHorizontalClass();
      return;
    }
    if (name === "emptyText") {
      const noResults = this.#optionsContainer?.querySelector(".no-results");
      if (noResults) noResults.textContent = this.emptyText != null ? this.emptyText : this.t("empty", "no results");
      return;
    }
    if (name === "options") {
      let raw = this.options;
      if (typeof raw === "function") raw = raw();
      if (!Array.isArray(raw)) raw = [];
      this.#normalizedOptions = raw.map(o => this.#normalizeOption(o));
      this.#renderOptions();
      if (!this.#addingOption) this.#refreshSelectedText();
    }
  }

  #normalizeOption(o) {
    if (typeof o === "string") {
      return { value: o, text: o, content: null, nodes: null, html: false };
    }
    return {
      value: String(o.value ?? o.text ?? ""),
      text: String(o.text ?? o.value ?? ""),
      content: o.content || null,
      nodes: Array.isArray(o.nodes) ? o.nodes : null,
      html: o.html === true
    };
  }

  addOption(value, text = value) {
    this.clearError();
    const item = typeof value === "object" && value !== null
      ? this.#normalizeOption(value)
      : { value: String(value), text: String(text), content: null, nodes: null, html: false };
    const currOptions = [...this.#getOptions()];
    currOptions.push(item);
    this.options = currOptions;
    this.emit?.("add", item);
  }

  removeOption(value) {
    const str = String(value);
    const currOptions = [...this.#getOptions()];
    this.options = currOptions.filter(o => o.value !== str);
    if (this.value === str) this.value = null;
  }

  clearOptions() {
    this.options = [];
    this.value = null;
  }

  #renderShell() {
    const combo = document.createElement("div");
    combo.className = "combo";

    const selected = document.createElement("span");
    selected.className = "selected placeholder";

    const chevron = document.createElement("i");
    chevron.className = "dstrn-down-line";

    combo.appendChild(selected);
    combo.appendChild(chevron);

    const dropdown = document.createElement("div");
    dropdown.className = "dropdown d-combobox-dropdown";
    dropdown.setAttribute("slot", "content");

    const searchWrap = document.createElement("div");
    searchWrap.className = "controls search";
    searchWrap.setAttribute("hidden", "");
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.placeholder = this.t("search", "search");
    searchWrap.appendChild(searchInput);

    const addWrap = document.createElement("div");
    addWrap.className = "controls add";
    addWrap.setAttribute("hidden", "");
    const addInput = document.createElement("input");
    addInput.className = "add-input";
    addInput.type = "text";
    addInput.placeholder = this.t("add_placeholder", "add item");
    const addBtn = document.createElement("div");
    addBtn.className = "btn add-btn";
    const addIcon = document.createElement("i");
    addIcon.className = "dstrn-add-line";
    addBtn.appendChild(addIcon);
    addWrap.appendChild(addInput);
    addWrap.appendChild(addBtn);

    const options = document.createElement("div");
    options.className = "options options-vertical";

    dropdown.appendChild(searchWrap);
    dropdown.appendChild(addWrap);
    dropdown.appendChild(options);

    const PopoverCtor = customElements.get("d-popover");
    const popover = PopoverCtor ? new PopoverCtor() : document.createElement("d-popover");
    popover.setAttribute("trigger", "manual");
    popover.setAttribute("match-width", "");
    popover.setAttribute("unstyled", "");
    popover.setAttribute("side", "bottom");
    popover.setAttribute("align", "center");
    popover.setAttribute("offset", "8");
    popover.appendChild(dropdown);

    this.setChildren([combo, popover]);

    popover.mountSync?.();
    popover.setAnchor?.(combo);

    this.#main = combo;
    this.#selectedSpan = selected;
    this.#popover = popover;
    this.#dropdown = dropdown;
    this.#searchWrap = searchWrap;
    this.#addWrap = addWrap;
    this.#optionsContainer = options;
    this.#searchInput = searchInput;
    this.#addInput = addInput;
    this.#addBtn = addBtn;
  }

  #parseChildOptions() {
    const childOptions = Array.from(this.querySelectorAll("option"));
    if (childOptions.length === 0) return;

    let selectedValue = null;
    this.options = childOptions.map(opt => {
      const val = opt.hasAttribute("value") ? String(opt.getAttribute("value")) : String(opt.textContent || "");
      if (opt.hasAttribute("selected") && selectedValue === null) {
        selectedValue = val;
      }
      const hasMarkup = Boolean(opt.children && opt.children.length > 0);
      const rawNodes = opt.childNodes && opt.childNodes.length > 0 ? opt.childNodes : opt.children;
      const clonedNodes = hasMarkup && rawNodes
        ? Array.from(rawNodes).map(n => (typeof n.cloneNode === "function" ? n.cloneNode(true) : n))
        : null;
      return {
        value: val,
        text: String(opt.textContent || opt.getAttribute("value") || ""),
        content: null,
        nodes: clonedNodes,
        html: false
      };
    });

    if (selectedValue !== null && !this.value) {
      this.value = selectedValue;
    }

    childOptions.forEach(opt => opt.remove());
  }

  #renderOptionContent(target, item) {
    if (Array.isArray(item.nodes) && item.nodes.length > 0) {
      const clones = item.nodes.map(n => (typeof n.cloneNode === "function" ? n.cloneNode(true) : n));
      target.replaceChildren(...clones);
      return;
    }
    if (item.html === true && item.content && typeof item.content === "string") {
      target.replaceChildren(dComponent.fragment(item.content));
      return;
    }
    target.textContent = item.text || item.value || "";
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventOffs = [];
    if (this.#main) {
      this.#eventOffs.push(this.listen(this.#main, "click", (e) => this.#onToggle(e)));
      if (!this.disabled && this.#main.getAttribute("tabindex") !== "0") {
        this.#main.setAttribute("tabindex", "0");
      }
      this.#eventOffs.push(this.listen(this.#main, "keydown", (e) => this.#onKeyDown(e)));
    }
    if (this.#optionsContainer) {
      this.#eventOffs.push(this.listen(this.#optionsContainer, "click", (e) => this.#onOptionClick(e)));
    }
    if (this.#searchInput) {
      this.#eventOffs.push(this.listen(this.#searchInput, "input", (e) => this.#onSearchInput(e)));
      this.#eventOffs.push(this.listen(this.#searchInput, "keydown", (e) => this.#onKeyDown(e)));
    }
    if (this.#addBtn) {
      this.#eventOffs.push(this.listen(this.#addBtn, "click", (e) => this.#onAdd(e)));
    }
    if (this.#addInput) {
      this.#eventOffs.push(this.listen(this.#addInput, "keydown", (e) => this.#onAddInputKeyDown(e)));
    }
    if (this.#popover) {
      this.#eventOffs.push(this.listen(this.#popover, "open", (e) => {
        if (e.target === this.#popover) e.stopPropagation?.();
      }));
      this.#eventOffs.push(this.listen(this.#popover, "close", (e) => {
        if (e.target === this.#popover) e.stopPropagation?.();
        if (this.#open) this.#close();
      }));
    }
  }

  #detachEvents() {
    if (this.#eventOffs) {
      for (const off of this.#eventOffs) off();
      this.#eventOffs = [];
    }
  }

  #onAddInputKeyDown(e) {
    this.#addInput?.classList.remove("error");
    if (e.key === "Enter") this.#onAdd();
  }

  #renderOptions() {
    const nodes = [];
    this.#optionEls = [];

    const opts = this.#getOptions();
    for (let i = 0; i < opts.length; i++) {
      const o = opts[i];
      const el = document.createElement("div");
      el.className = "option";
      dCombobox.#optionIndexes.set(el, i);
      this.#renderOptionContent(el, o);
      nodes.push(el);
      this.#optionEls.push(el);
    }

    if (this.#optionsContainer) {
      this.#optionsContainer.replaceChildren(...nodes);
      this.#syncOptionState();
      this.#filterOptions(this.#searchQuery);
    }
  }

  #syncOptionState() {
    if (!this.#optionEls) return;
    const opts = this.#getOptions();
    for (let i = 0; i < this.#optionEls.length; i++) {
      const el = this.#optionEls[i];
      const isSelected = opts[i]?.value === this.value || (this.value != null && String(opts[i]?.value) === String(this.value));
      el.classList.toggle("selected-option", isSelected);
    }
  }

  #refreshSelectedText() {
    if (!this.#selectedSpan) return;
    const opts = this.#getOptions();
    const selected = opts.find(o => o.value === this.value || (this.value != null && String(o.value) === String(this.value)));

    if (selected) {
      this.#renderOptionContent(this.#selectedSpan, selected);
      this.#selectedSpan.classList.remove("placeholder");
      return;
    }

    if (this.value != null && this.value !== "") {
      this.#selectedSpan.textContent = String(this.value);
      this.#selectedSpan.classList.remove("placeholder");
      return;
    }

    if (this.placeholder) {
      this.#selectedSpan.textContent = this.placeholder;
      this.#selectedSpan.classList.add("placeholder");
      return;
    }

    if (opts[0]) {
      this.#renderOptionContent(this.#selectedSpan, opts[0]);
    } else {
      this.#selectedSpan.textContent = "";
    }
    this.#selectedSpan.classList.add("placeholder");
  }

  #toggleOpen() {
    if (this.#open) this.#close();
    else this.#openPanel();
  }

  #openPanel() {
    if (this.disabled || this.#open) return;
    dCombobox.closeAll(this);

    this.#open = true;
    this.classList.add("open");
    if (this.allowInput && this.#addInput) this.#addInput.classList.remove("error");
    if (this.allowSearch && this.#searchWrap) {
      this.#searchWrap.removeAttribute("hidden");
    }

    const opts = this.#getOptions();
    this.#highlightIndex = opts.findIndex(o => o.value === this.value || (this.value != null && String(o.value) === String(this.value)));

    if (this.#dropdown) {
      const parentFontSize = typeof window.getComputedStyle === "function" ? window.getComputedStyle(this).fontSize : "";
      if (parentFontSize && this.#dropdown.style.fontSize !== parentFontSize) {
        this.#dropdown.style.fontSize = parentFontSize;
      }
    }

    this.#popover?.open?.();

    this.setTimeout(() => {
      if (!this.#open) return;
      if (this.allowSearch && this.#searchInput) {
        this.#searchInput.focus();
        this.#searchInput.value = "";
      } else if (this.#main) {
        this.#main.focus();
      }
      this.#updateHighlight();
    }, 30);

    this.emit("open");
  }

  #close() {
    if (!this.#open) return;
    this.#open = false;
    this.classList.remove("open");

    if (this.#popover?.isOpened) {
      this.#popover.close();
    }

    this.#highlightIndex = -1;
    this.#searchQuery = "";
    if (this.#searchInput) this.#searchInput.value = "";
    this.#filterOptions("");
    this.emit("close");
  }

  destroy() {
    this.#wasDestroyed = true;
    dCombobox.#instances.delete(this);
    this.#close();
    this.#detachEvents();
    this.#popover?.destroy?.();
  }

  #onToggle(e) {
    e?.stopPropagation?.();
    if (this.disabled) return;
    dComponent.triggerHaptic("selection", this);
    this.#toggleOpen();
  }

  #onOptionClick(e) {
    e?.stopPropagation?.();
    if (this.disabled) return;
    const opt = e.target.closest(".option");
    if (!opt) return;
    const idx = dCombobox.#optionIndexes.get(opt);
    if (idx !== undefined) this.#selectIndex(idx);
  }

  #onSearchInput(e) {
    this.#searchQuery = (e.target.value || "").toLowerCase().trim();
    this.#filterOptions(this.#searchQuery);
  }

  #onAdd(e) {
    e?.stopPropagation?.();
    if (this.disabled) return;
    if (!this.allowInput || !this.#addInput?.value.trim()) {
      this.#addInput?.classList.add("error");
      return;
    }
    const val = this.#addInput.value.trim();
    dComponent.triggerHaptic("selection", this);
    this.#addingOption = true;
    try {
      this.addOption(val, val);
    } finally {
      this.#addingOption = false;
    }
    if (this.value === val) this.#refreshSelectedText();
    else this.value = val;
    this.#addInput.value = "";
    this.emit("change", this.value);
    this.#close();
  }

  #onKeyDown(e) {
    if (this.disabled) return;
    if (!this.#open && ["ArrowDown", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      this.#openPanel();
      dComponent.triggerHaptic("selection", this);
      return;
    }
    if (!this.#open) return;

    const visibleEls = this.#optionEls.filter(el => el.style.display !== "none" && !el.hasAttribute("hidden"));
    if (!visibleEls.length) {
      if (e.key === "Escape") {
        e.preventDefault();
        this.#close();
      }
      return;
    }

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        this.#highlightIndex = Math.min(this.#highlightIndex + 1, visibleEls.length - 1);
        this.#updateHighlight();
        break;
      case "ArrowUp":
        e.preventDefault();
        this.#highlightIndex = Math.max(this.#highlightIndex - 1, 0);
        this.#updateHighlight();
        break;
      case "Home":
        e.preventDefault();
        this.#highlightIndex = 0;
        this.#updateHighlight();
        break;
      case "End":
        e.preventDefault();
        this.#highlightIndex = visibleEls.length - 1;
        this.#updateHighlight();
        break;
      case "Enter":
        e.preventDefault();
        if (this.#highlightIndex >= 0 && visibleEls[this.#highlightIndex]) {
          const idx = this.#optionEls.indexOf(visibleEls[this.#highlightIndex]);
          if (idx >= 0) this.#selectIndex(idx);
        }
        break;
      case "Escape":
        e.preventDefault();
        this.#close();
        break;
    }
  }

  #selectIndex(idx) {
    if (this.disabled) return;
    const opts = this.#getOptions();
    const item = opts[idx];
    if (!item) return;
    this.clearError();
    dComponent.triggerHaptic("selection", this);
    this.value = item.value;
    this.emit("change", this.value);
    this.#close();
  }

  #updateHighlight() {
    const visibleEls = this.#optionEls.filter(el => el.style.display !== "none" && !el.hasAttribute("hidden"));
    if (!visibleEls.length) return;
    this.#highlightIndex = Math.max(0, Math.min(this.#highlightIndex, visibleEls.length - 1));

    this.#optionEls.forEach(el => el.classList.remove("highlight"));
    if (visibleEls[this.#highlightIndex]) {
      visibleEls[this.#highlightIndex].classList.add("highlight");
      visibleEls[this.#highlightIndex].scrollIntoView?.({ block: "nearest" });
    }
  }

  #filterOptions(q) {
    let visible = 0;
    for (const el of this.#optionEls) {
      const text = (el.textContent || "").toLowerCase();
      const show = !q || text.includes(q);
      if (show) {
        el.removeAttribute("hidden");
        el.style.display = "";
        visible++;
      } else {
        el.setAttribute("hidden", "");
        el.style.display = "none";
      }
    }
    this.#toggleNoResults(visible === 0);
    if (this.#open) {
      this.#popover?.reposition?.();
    }
  }

  onLocaleChanged() {
    if (!this.isMounted) return;
    if (this.#searchInput) {
      this.#searchInput.placeholder = this.t("search", "search");
    }
    if (this.#addInput) {
      this.#addInput.placeholder = this.t("add_placeholder", "add item");
    }
    const noResults = this.#optionsContainer?.querySelector(".no-results");
    if (noResults) {
      noResults.textContent = this.emptyText != null ? this.emptyText : this.t("empty", "no results");
    }
  }

  #toggleNoResults(show) {
    let noResults = this.#optionsContainer?.querySelector(".no-results");
    if (show && this.#optionsContainer) {
      if (!noResults) {
        noResults = document.createElement("div");
        noResults.className = "no-results";
        this.#optionsContainer.appendChild(noResults);
      }
      noResults.textContent = this.emptyText != null ? this.emptyText : this.t("empty", "no results");
    } else if (!show && noResults) {
      noResults.remove();
    }
  }
}
dComponent.define(dCombobox);
