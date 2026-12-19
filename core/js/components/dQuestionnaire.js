/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dQuestionnaire extends dComponent {
  static form = true;
  static get tag() { return "d-questionnaire"; }

  static get translations() {
    return {
      en: {
        back: "back",
        skip: "skip",
        continue: "continue",
        complete: "complete"
      },
      ja: {
        back: "戻る",
        skip: "スキップ",
        continue: "次へ",
        complete: "完了"
      }
    };
  }

  static get props() {
    return {
      name: { type: "string", default: "" },
      value: { type: "string", default: "{}", form: true },
      currentStep: { type: "number", default: 0, attribute: "current-step" },
      autoAdvance: { type: "boolean", default: false, attribute: "auto-advance" },
      showProgress: { type: "boolean", default: true, attribute: "show-progress" },
      showShortcuts: { type: "boolean", default: true, attribute: "show-shortcuts" },
      questions: { type: "string", default: "" }
    };
  }

  static #isSafeKey(key) {
    return Boolean(key && key !== "__proto__" && key !== "constructor" && key !== "prototype");
  }

  #steps = [];
  #answers = Object.create(null);
  #animating = false;
  #originalElements = null;
  #wrapper = null;
  #header = null;
  #progress = null;
  #stage = null;
  #footer = null;
  #backBtn = null;
  #skipBtn = null;
  #nextBtn = null;
  #activeIdx = 0;
  #wasDestroyed = false;
  #disabledNodes = null;
  #exitTimer = null;
  #hadFocus = false;
  #advanceTimer = null;
  #stepEventsOff = null;
  #eventsOff = null;
  #syncingValue = false;

  mount() {
    this.#steps = [];
    this.#answers = Object.create(null);
    this.#animating = false;
    if (!this.#originalElements) {
      this.#originalElements = Array.from(this.children).map(n => n.cloneNode(true));
    }
    this.#parseInitialValue();
    this.#collectSteps();
    this.#buildElements();
    this.#renderStep(this.currentStep, "none");
    this.#syncDisabled();
  }

  connected() {
    if (this.#wrapper && !this.#wrapper.parentNode) {
      this.appendChild(this.#wrapper);
    }
    this.#attachEvents();
    if (this.#wasDestroyed) {
      this.#wasDestroyed = false;
      this.#renderStep(this.#activeIdx ?? this.currentStep, "none");
      this.#syncDisabled();
    } else if (this.disabled) {
      this.#syncDisabled();
    }
  }

  #syncDisabled() {
    const isDisabled = Boolean(this.disabled);
    if (this.#backBtn) this.#backBtn.disabled = isDisabled;
    if (this.#skipBtn) this.#skipBtn.disabled = isDisabled;
    if (this.#nextBtn) this.#nextBtn.disabled = isDisabled;
    if (!this.#stage) return;
    if (this.#disabledNodes?.size) {
      for (const el of this.#disabledNodes) {
        if (!this.#stage.contains(el)) this.#disabledNodes.delete(el);
      }
    }
    if (isDisabled) {
      this.#disabledNodes ??= new Set();
      dComponent.walkFormControls(this.#stage, el => {
        if (!dComponent.canDisableControl(el)) return;
        if (el.disabled || el.hasAttribute?.("disabled")) return;
        this.#disabledNodes.add(el);
        dComponent.setControlDisabled(el, true);
      });
    } else if (this.#disabledNodes?.size) {
      this.#disabledNodes.forEach(el => dComponent.setControlDisabled(el, false));
      this.#disabledNodes.clear();
    }
  }

  #clearTransitionTimers() {
    if (this.#exitTimer) {
      this.clearTimeout(this.#exitTimer);
      this.#exitTimer = null;
    }
    this.#hadFocus = false;
    this.#animating = false;
    if (this.#stage) {
      const stalePanels = this.#stage.querySelectorAll(".d-qn-slide-out-left, .d-qn-slide-out-right");
      for (let i = 0; i < stalePanels.length; i++) stalePanels[i].remove();
    }
  }

  destroy() {
    this.#wasDestroyed = true;
    this.#clearTransitionTimers();
    if (this.#disabledNodes?.size) {
      this.#disabledNodes.forEach(el => dComponent.setControlDisabled(el, false));
      this.#disabledNodes.clear();
    }
    this.#detachStepEvents();
    this.#detachEvents();
  }

  #clearAdvanceTimer() {
    if (this.#advanceTimer) {
      this.clearTimeout(this.#advanceTimer);
      this.#advanceTimer = null;
    }
  }

  #detachStepEvents() {
    if (this.#stepEventsOff) {
      this.#stepEventsOff.forEach(off => off && off());
      this.#stepEventsOff = null;
    }
  }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
    this.#clearAdvanceTimer();
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventsOff = [
      this.listen(this, "click", (e) => {
        if (this.disabled) return;
        if (e.target.closest(".d-qn-btn-back")) {
          e.preventDefault();
          this.prev();
        } else if (e.target.closest(".d-qn-btn-skip")) {
          e.preventDefault();
          this.skip();
        } else if (e.target.closest(".d-qn-btn-next")) {
          e.preventDefault();
          this.next();
        }
      })
    ];
    this.#attachKeyboard();
  }

  onPropChanged(name) {
    if (name === "disabled") {
      this.#syncDisabled();
    }
    if (name === "questions") {
      this.#clearAdvanceTimer();
      this.#clearTransitionTimers();
      this.#collectSteps();
      this.#activeIdx = 0;
      this.currentStep = 0;
      this.#renderStep(0, "none");
    }
    if (name === "value" && typeof this.value === "string") {
      if (this.#syncingValue) return;
      this.#parseInitialValue();
      this.#renderCurrentAnswers();
    }
    if (name === "showProgress" && this.#progress) {
      this.#progress.style.display = this.showProgress ? "" : "none";
    }
    if (name === "currentStep") {
      const idx = Math.max(0, Math.min(this.#steps.length - 1, Number(this.currentStep) || 0));
      if (idx !== this.#activeIdx) {
        if (this.disabled || this.#animating) {
          this.currentStep = this.#activeIdx || 0;
          return;
        }
        this.goTo(idx);
      }
    }
  }

  get totalSteps() {
    return this.#steps.length;
  }

  get activeIndex() {
    return this.#activeIdx || 0;
  }

  get currentStepData() {
    return this.#steps[this.#activeIdx] || null;
  }

  get answers() {
    return { ...this.#answers };
  }

  setAnswer(stepName, val) {
    if (!stepName || !dQuestionnaire.#isSafeKey(stepName)) return;
    this.clearError();
    this.#answers[stepName] = val;
    this.#syncFormValue();
    this.emit("answer", { name: stepName, value: val, answers: this.answers });
  }

  next() {
    if (this.disabled || this.#animating || !this.#steps.length) return;
    const current = this.#steps[this.#activeIdx];
    if (!this.#validateStep(current)) {
      this.shake();
      return;
    }
    if (this.#activeIdx >= this.#steps.length - 1) {
      this.#submit();
      return;
    }
    this.#stepTransition(this.#activeIdx + 1, "forward");
  }

  prev() {
    if (this.disabled || this.#animating || this.#activeIdx <= 0) return;
    this.#clearAdvanceTimer();
    this.#stepTransition(this.#activeIdx - 1, "backward");
  }

  skip() {
    if (this.disabled || this.#animating || !this.#steps.length) return;
    this.#clearAdvanceTimer();
    const current = this.#steps[this.#activeIdx];
    if (current && current.required && !this.#answers[current.name]) {
      this.shake();
      return;
    }
    if (this.#activeIdx >= this.#steps.length - 1) {
      this.#submit();
      return;
    }
    this.#stepTransition(this.#activeIdx + 1, "forward");
  }

  goTo(targetIndex) {
    if (this.disabled || this.#animating) return;
    this.#clearAdvanceTimer();
    const idx = Math.max(0, Math.min(this.#steps.length - 1, targetIndex));
    if (idx === this.#activeIdx) return;
    const dir = idx > this.#activeIdx ? "forward" : "backward";
    this.#stepTransition(idx, dir);
  }

  reset() {
    this.clearError();
    this.#clearAdvanceTimer();
    this.#clearTransitionTimers();
    this.#answers = Object.create(null);
    this.#syncFormValue();
    this.#activeIdx = 0;
    this.currentStep = 0;
    this.#renderStep(0, "none");
  }

  #parseInitialValue() {
    this.#answers = Object.create(null);
    if (!this.value) return;
    try {
      const parsed = JSON.parse(this.value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (dQuestionnaire.#isSafeKey(k)) this.#answers[k] = v;
        }
      }
    } catch {
      this.#answers = Object.create(null);
    }
  }

  #syncFormValue() {
    this.#syncingValue = true;
    try {
      this.value = JSON.stringify(this.#answers);
    } finally {
      this.#syncingValue = false;
    }
  }

  #parseQuestionOption(o) {
    return {
      value: String(o.value ?? o),
      text: String(o.text ?? o.label ?? o.value ?? o),
      description: o.description || ""
    };
  }

  #parseStepsJson(raw) {
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || !parsed.length) return [];
      return parsed.map(q => ({
        name: dQuestionnaire.#isSafeKey(q.name) ? q.name : "step",
        title: q.title || "",
        description: q.description || "",
        type: q.type || "single",
        required: Boolean(q.required),
        skippable: Boolean(q.skippable),
        autoAdvance: q.autoAdvance !== undefined ? Boolean(q.autoAdvance) : Boolean(this.autoAdvance),
        placeholder: q.placeholder || "",
        options: Array.isArray(q.options) ? q.options.map(o => this.#parseQuestionOption(o)) : []
      }));
    } catch {
      return [];
    }
  }

  #parseStepElement(el) {
    const optEls = Array.from(el.querySelectorAll("[d-option]"));
    const rawName = el.getAttribute("name") || el.getAttribute("d-step") || "step";
    return {
      name: dQuestionnaire.#isSafeKey(rawName) ? rawName : "step",
      title: el.getAttribute("title") || el.querySelector("[d-title]")?.textContent?.trim() || "",
      description: el.getAttribute("description") || el.querySelector("[d-desc]")?.textContent?.trim() || "",
      type: el.getAttribute("type") || "single",
      required: el.hasAttribute("required"),
      skippable: el.hasAttribute("skippable"),
      autoAdvance: el.hasAttribute("auto-advance") ? true : Boolean(this.autoAdvance),
      placeholder: el.getAttribute("placeholder") || "",
      options: optEls.map(o => ({
        value: o.getAttribute("value") || o.textContent.trim(),
        text: o.getAttribute("text") || o.textContent.trim(),
        description: o.getAttribute("description") || ""
      }))
    };
  }

  #collectSteps() {
    if (this.questions) {
      this.#steps = this.#parseStepsJson(this.questions);
      return;
    }

    const sourceNodes = this.#originalElements || Array.from(this.children);
    const stepEls = sourceNodes.filter(n => n.nodeType === 1 && (n.hasAttribute("d-step") || n.tagName.toLowerCase() === "d-step"));
    if (stepEls.length) {
      this.#steps = stepEls.map(el => this.#parseStepElement(el));
      return;
    }

    this.#steps = [];
  }

  #buildElements() {
    this.#wrapper = document.createElement("div");
    this.#wrapper.className = "d-qn-wrapper";
    this.#wrapper.setAttribute("tabindex", "-1");

    this.#header = document.createElement("div");
    this.#header.className = "d-qn-header";

    const ProgressCtor = customElements.get("d-progress");
    this.#progress = ProgressCtor ? new ProgressCtor() : document.createElement("d-progress");
    this.#progress.className = "d-qn-progress";
    this.#progress.setAttribute("size", "0.35em");
    this.#progress.setAttribute("value", "0");
    if (!this.showProgress) {
      this.#progress.style.display = "none";
    }

    this.#header.appendChild(this.#progress);

    this.#stage = document.createElement("div");
    this.#stage.className = "d-qn-stage";

    this.#footer = document.createElement("div");
    this.#footer.className = "d-qn-footer";

    this.#backBtn = document.createElement("button");
    this.#backBtn.type = "button";
    this.#backBtn.className = "btn btn-outline d-qn-btn-back";
    this.#backBtn.textContent = this.t("back", "back");

    this.#skipBtn = document.createElement("button");
    this.#skipBtn.type = "button";
    this.#skipBtn.className = "btn btn-outline d-qn-btn-skip";
    this.#skipBtn.textContent = this.t("skip", "skip");

    this.#nextBtn = document.createElement("button");
    this.#nextBtn.type = "button";
    this.#nextBtn.className = "btn btn-accent d-qn-btn-next";
    this.#nextBtn.textContent = this.t("continue", "continue");

    const footerLeft = document.createElement("div");
    footerLeft.className = "d-qn-footer-left";
    footerLeft.appendChild(this.#backBtn);
    footerLeft.appendChild(this.#skipBtn);

    const footerRight = document.createElement("div");
    footerRight.className = "d-qn-footer-right";
    footerRight.appendChild(this.#nextBtn);

    this.#footer.appendChild(footerLeft);
    this.#footer.appendChild(footerRight);

    this.#wrapper.appendChild(this.#header);
    this.#wrapper.appendChild(this.#stage);
    this.#wrapper.appendChild(this.#footer);

    this.setChildren(this.#wrapper);
  }

  #finishStepTransition(nextIdx, dir) {
    this.#exitTimer = null;
    const hadFocus = this.#hadFocus;
    this.#hadFocus = false;
    this.#renderStep(nextIdx, dir);
    this.#animating = false;
    if (hadFocus && !this.disabled) {
      const textInput = this.#stage.querySelector("d-text-input");
      if (textInput) {
        dComponent.mountSync(textInput);
        textInput.focus?.({ preventScroll: true });
      } else if (!this.contains(document.activeElement) || document.activeElement?.style?.display === "none") {
        this.#wrapper?.focus?.({ preventScroll: true });
      }
    }
    this.emit("step", {
      step: this.#steps[nextIdx]?.name || "",
      index: nextIdx,
      total: this.#steps.length,
      answers: this.answers
    });
  }

  #stepTransition(nextIdx, dir) {
    if (this.#animating) return;
    this.#clearAdvanceTimer();
    this.#detachStepEvents();
    this.#animating = true;
    this.#activeIdx = nextIdx;
    this.currentStep = nextIdx;

    const currentPanel = this.#stage.querySelector(".d-qn-step-card");
    const active = typeof document !== "undefined" ? document.activeElement : null;
    this.#hadFocus = Boolean(active && this.contains(active));

    const reducedMotion = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)")?.matches;
    if (!currentPanel || !this.isConnected || reducedMotion) {
      this.#finishStepTransition(nextIdx, dir);
      return;
    }

    currentPanel.inert = true;
    if (active && currentPanel.contains(active)) {
      this.#wrapper?.focus?.({ preventScroll: true });
      if (document.activeElement === active) active.blur?.();
    }
    const exitAnim = dir === "forward" ? "d-qn-slide-out-left" : "d-qn-slide-out-right";
    currentPanel.classList.add(exitAnim);
    this.#exitTimer = this.setTimeout(() => {
      this.#finishStepTransition(nextIdx, dir);
    }, 160);
  }

  #renderStep(idx, dir) {
    this.#detachStepEvents();
    this.#stepEventsOff = [];
    this.#activeIdx = idx;
    const step = this.#steps[idx];

    this.#updateProgress(idx);
    this.#updateFooterButtons(step, idx);

    if (!step) {
      this.#stage.replaceChildren();
      if (this.isMounted && this.#disabledNodes?.size) this.#syncDisabled();
      return;
    }

    this.#stage.replaceChildren();

    const card = document.createElement("div");
    card.className = "d-qn-step-card";
    if (dir === "forward") {
      card.classList.add("d-qn-slide-in-right");
    } else if (dir === "backward") {
      card.classList.add("d-qn-slide-in-left");
    }

    const info = document.createElement("div");
    info.className = "d-qn-step-info";

    const titleEl = document.createElement("h3");
    titleEl.className = "d-qn-title";
    titleEl.textContent = step.title;
    info.appendChild(titleEl);

    if (step.description) {
      const descEl = document.createElement("p");
      descEl.className = "d-qn-desc";
      descEl.textContent = step.description;
      info.appendChild(descEl);
    }

    card.appendChild(info);

    const bodyEl = document.createElement("div");
    bodyEl.className = "d-qn-step-body";

    if (step.type === "single") {
      this.#buildSingleSelect(step, bodyEl);
    } else if (step.type === "multiple") {
      this.#buildMultiSelect(step, bodyEl);
    } else if (step.type === "text") {
      this.#buildTextInput(step, bodyEl);
    }

    card.appendChild(bodyEl);
    this.#stage.appendChild(card);
    if (this.isMounted && (this.disabled || this.#disabledNodes?.size)) this.#syncDisabled();
  }

  #buildSingleSelect(step, container) {
    const group = document.createElement("div");
    group.className = "d-qn-options d-qn-options-single";
    const currentVal = this.#answers[step.name] ?? "";

    step.options.forEach((opt, idx) => {
      const row = document.createElement("div");
      row.className = "d-qn-option-row";
      if (currentVal === opt.value) {
        row.classList.add("is-selected");
      }

      const radio = document.createElement("d-radiobutton");
      radio.setAttribute("name", `qn_${step.name}`);
      radio.setAttribute("value", opt.value);
      radio.setAttribute("text", opt.text);
      if (opt.description) radio.setAttribute("description", opt.description);
      if (currentVal === opt.value) radio.setAttribute("checked", "");

      this.#stepEventsOff.push(this.listen(radio, "change", (e) => {
        if (e.detail?.checked || radio.checked) {
          this.#onOptionSelected(step, opt.value, group);
        }
      }));

      this.#stepEventsOff.push(this.listen(row, "click", (e) => {
        if (this.disabled || radio.disabled) return;
        if (e.target.closest("d-radiobutton") === radio) {
          this.clearError();
          return;
        }
        radio.checked = true;
        this.#onOptionSelected(step, opt.value, group);
      }));

      row.appendChild(radio);

      if (this.showShortcuts && idx < 9) {
        const KeyCtor = customElements.get("d-key");
        const keyEl = KeyCtor ? new KeyCtor() : document.createElement("d-key");
        keyEl.className = "d-qn-shortcut";
        keyEl.setAttribute("value", String(idx + 1));
        keyEl.textContent = String(idx + 1);
        row.appendChild(keyEl);
      }

      group.appendChild(row);
    });

    container.appendChild(group);
  }

  #onOptionSelected(step, val, groupEl) {
    if (!step?.name || !dQuestionnaire.#isSafeKey(step.name)) return;
    this.setAnswer(step.name, val);

    Array.from(groupEl.querySelectorAll(".d-qn-option-row")).forEach(r => {
      const rb = r.querySelector("d-radiobutton");
      const isMatch = rb?.value === val;
      if (rb && rb.checked !== isMatch) rb.checked = isMatch;
      r.classList.toggle("is-selected", isMatch);
    });

    if (this.#advanceTimer) {
      this.clearTimeout(this.#advanceTimer);
      this.#advanceTimer = null;
    }
    if (step.autoAdvance) {
      this.#advanceTimer = this.setTimeout(() => {
        this.#advanceTimer = null;
        this.next();
      }, 200);
    }
  }

  #buildMultiSelect(step, container) {
    const group = document.createElement("div");
    group.className = "d-qn-options d-qn-options-multi";
    let selected = Array.isArray(this.#answers[step.name]) ? [...this.#answers[step.name]] : [];

    step.options.forEach((opt, idx) => {
      const row = document.createElement("div");
      row.className = "d-qn-option-row";
      const isChecked = selected.includes(opt.value);
      if (isChecked) row.classList.add("is-selected");

      const cb = document.createElement("d-checkbox");
      cb.setAttribute("text", opt.text);
      cb.setAttribute("value", opt.value);
      cb.setAttribute("placement", "before");
      if (isChecked) cb.setAttribute("checked", "");

      this.#stepEventsOff.push(this.listen(cb, "change", (e) => {
        const checked = Boolean(e.detail?.checked ?? cb.checked);
        selected = this.#updateMultiAnswer(step.name, opt.value, checked);
        row.classList.toggle("is-selected", checked);
      }));

      this.#stepEventsOff.push(this.listen(row, "click", (e) => {
        if (this.disabled || cb.disabled) return;
        if (e.target.closest("d-checkbox") === cb) return;
        cb.checked = !cb.checked;
        selected = this.#updateMultiAnswer(step.name, opt.value, cb.checked);
        row.classList.toggle("is-selected", cb.checked);
      }));

      row.appendChild(cb);

      if (this.showShortcuts && idx < 9) {
        const KeyCtor = customElements.get("d-key");
        const keyEl = KeyCtor ? new KeyCtor() : document.createElement("d-key");
        keyEl.className = "d-qn-shortcut";
        keyEl.setAttribute("value", String(idx + 1));
        keyEl.textContent = String(idx + 1);
        row.appendChild(keyEl);
      }

      group.appendChild(row);
    });

    container.appendChild(group);
  }

  #updateMultiAnswer(stepName, val, isChecked) {
    if (!stepName || !dQuestionnaire.#isSafeKey(stepName)) return [];
    let current = Array.isArray(this.#answers[stepName]) ? [...this.#answers[stepName]] : [];
    if (isChecked) {
      if (!current.includes(val)) current.push(val);
    } else {
      current = current.filter(x => x !== val);
    }
    this.setAnswer(stepName, current);
    return current;
  }

  #buildTextInput(step, container) {
    const wrap = document.createElement("div");
    wrap.className = "d-qn-text-wrap";

    const TextInputCtor = customElements.get("d-text-input");
    const input = TextInputCtor ? new TextInputCtor() : document.createElement("d-text-input");
    input.className = "d-qn-input";
    input.setAttribute("placeholder", step.placeholder || "type your answer here");
    input.setAttribute("value", this.#answers[step.name] || "");

    this.#stepEventsOff.push(this.listen(input, "input", (e) => {
      const val = e.detail?.value ?? input.value ?? "";
      this.setAnswer(step.name, val);
    }));

    this.#stepEventsOff.push(this.listen(input, "keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.next();
      }
    }));

    wrap.appendChild(input);
    container.appendChild(wrap);
  }

  #renderCurrentAnswers() {
    if (this.#animating) return;
    const card = this.#stage.querySelector(".d-qn-step-card");
    if (!card) return;
    const step = this.#steps[this.#activeIdx];
    if (!step) return;

    if (step.type === "single") {
      const currentVal = this.#answers[step.name] ?? "";
      card.querySelectorAll(".d-qn-option-row").forEach(r => {
        const rb = r.querySelector("d-radiobutton");
        if (rb) {
          rb.checked = rb.value === currentVal;
          r.classList.toggle("is-selected", rb.value === currentVal);
        }
      });
    } else if (step.type === "multiple") {
      const selected = Array.isArray(this.#answers[step.name]) ? this.#answers[step.name] : [];
      card.querySelectorAll(".d-qn-option-row").forEach((r, idx) => {
        const cb = r.querySelector("d-checkbox");
        if (cb) {
          const optVal = step.options[idx]?.value ?? cb.value;
          const isMatch = selected.includes(optVal);
          cb.checked = isMatch;
          r.classList.toggle("is-selected", isMatch);
        }
      });
    } else if (step.type === "text") {
      const input = card.querySelector("d-text-input");
      if (input) {
        input.value = this.#answers[step.name] || "";
      }
    }
  }

  #updateProgress(idx) {
    if (!this.#progress) return;
    const total = this.#steps.length;
    if (total <= 1) {
      this.#progress.value = 100;
      return;
    }
    const ratio = Math.round(((idx + 1) / total) * 100);
    this.#progress.value = ratio;
  }

  onLocaleChanged() {
    if (!this.isMounted || !this.#steps || !this.#backBtn) return;
    const idx = this.#activeIdx ?? 0;
    const step = this.#steps?.[idx];
    this.#updateFooterButtons(step, idx);
  }

  #updateFooterButtons(step, idx) {
    const total = this.#steps.length;
    const isFirst = idx === 0;
    const isLast = idx >= total - 1;

    this.#backBtn.style.display = isFirst ? "none" : "inline-flex";
    this.#backBtn.textContent = this.t("back", "back");
    this.#skipBtn.style.display = step && (step.skippable || (!step.required && !isLast)) ? "inline-flex" : "none";
    this.#skipBtn.textContent = this.t("skip", "skip");
    this.#nextBtn.textContent = isLast ? this.t("complete", "complete") : this.t("continue", "continue");
  }

  #validateStep(step) {
    if (!step || !step.required) return true;
    if (!Object.prototype.hasOwnProperty.call(this.#answers, step.name)) return false;
    const ans = this.#answers[step.name];
    if (ans === undefined || ans === null || ans === "") return false;
    if (Array.isArray(ans) && !ans.length) return false;
    return true;
  }

  #submit() {
    this.#syncFormValue();
    this.emit("submit", {
      answers: this.answers,
      json: this.value
    });
  }

  #attachKeyboard() {
    const keyHandler = (e) => {
      if (this.disabled || this.#animating || !this.contains(document.activeElement)) return;
      if (document.activeElement && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "TEXTAREA")) {
        return;
      }
      if (this.showShortcuts && e.key >= "1" && e.key <= "9") {
        const current = this.#steps[this.#activeIdx];
        const isChoice = current && (current.type === "single" || current.type === "multiple");
        const opt = isChoice && current.options ? current.options[Number(e.key) - 1] : null;
        if (opt) {
          e.preventDefault();
          this.#triggerKeyboardOption(current, opt);
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        this.next();
        return;
      }
      if (e.key === "Backspace" || e.key === "ArrowLeft") {
        if (this.#activeIdx > 0) {
          e.preventDefault();
          this.prev();
        }
      }
    };
    const off = this.listen(window, "keydown", keyHandler);
    if (this.#eventsOff) this.#eventsOff.push(off);
  }

  #triggerKeyboardOption(step, opt) {
    const card = this.#stage.querySelector(".d-qn-step-card");
    if (!card) return;
    if (step.type === "single") {
      const group = card.querySelector(".d-qn-options");
      if (group) this.#onOptionSelected(step, opt.value, group);
    } else if (step.type === "multiple") {
      const rows = Array.from(card.querySelectorAll(".d-qn-option-row"));
      const optIdx = step.options.findIndex(o => o.value === opt.value);
      const row = rows[optIdx];
      const cb = row?.querySelector("d-checkbox");
      if (cb) {
        cb.checked = !cb.checked;
        const checked = cb.checked;
        this.#updateMultiAnswer(step.name, opt.value, checked);
        row.classList.toggle("is-selected", checked);
      }
    }
  }
}

dComponent.define(dQuestionnaire);
