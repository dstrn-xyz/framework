/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dDatePicker extends dComponent {
  static form = true;
  static get tag() { return "d-datepicker"; }

  static get translations() {
    return {
      en: {
        clear: "clear",
        pick_date: "pick a date",
        pick_range: "pick date range"
      },
      ja: {
        clear: "クリア",
        pick_date: "日付を選択",
        pick_range: "期間を選択"
      }
    };
  }

  static get props() {
    return {
      name: { type: "string", default: "" },
      value: { type: "string", default: "", form: true, formOmitEmpty: true },
      mode: { type: "string", default: "single" },
      placeholder: { type: "string", default: "" },
      format: { type: "string", default: "" },
      era: { type: "string", default: "" },
      min: { type: "string", default: "" },
      max: { type: "string", default: "" },
      locale: { type: "string", default: "" },
      clearable: { type: "boolean", default: false },
      weekStartsOn: { type: "number", default: 0, attribute: "week-starts-on" },
      showOutsideDays: { type: "boolean", default: true, attribute: "show-outside-days" },
      closeOnSelect: { type: "boolean", default: true, attribute: "close-on-select" },
      side: { type: "string", default: "bottom" },
      align: { type: "string", default: "center" }
    };
  }

  static #jpDateFmt = null;

  #isOpen = false;
  #trigger = null;
  #textSpan = null;
  #clearBtn = null;
  #calendar = null;
  #popover = null;
  #closeTimer = null;
  #eventsOff = null;

  mount() {
    this.#isOpen = false;
    this.#buildElements();
    this.#syncDisplay();
  }

  connected() {
    if (this.#popover && !this.#popover.parentNode) {
      this.appendChild(this.#popover);
    }
    this.#attachEvents();
  }

  onPropChanged(name) {
    if (name === "disabled") {
      if (this.#trigger) {
        this.#trigger.disabled = Boolean(this.disabled);
        this.#trigger.classList.toggle("disabled", Boolean(this.disabled));
      }
      if (this.#calendar) {
        this.#calendar.disabled = Boolean(this.disabled);
      }
      if (this.disabled && this.#isOpen) {
        this.close();
      }
      this.#syncClearBtn();
      return;
    }
    if (name === "side" || name === "align") {
      if (this.#popover) {
        this.#popover.setAttribute(name, String(this[name]));
      }
      return;
    }
    if (name === "clearable") {
      this.#syncClearBtn();
      return;
    }
    if (name === "mode" || name === "min" || name === "max" || name === "weekStartsOn" || name === "showOutsideDays") {
      this.#syncCalendarProps();
      this.#syncDisplay();
      return;
    }
    if (name === "value" || name === "format" || name === "era" || name === "placeholder") {
      this.#syncDisplay();
      if (this.#calendar) {
        const nextVal = this.value || "";
        const nextEra = this.era || "";
        if (this.#calendar.value !== nextVal) this.#calendar.value = nextVal;
        if (this.#calendar.era !== nextEra) this.#calendar.era = nextEra;
      }
    }
  }

  get isOpen() {
    return this.#isOpen;
  }

  get selectedDate() {
    if (!this.value || this.mode !== "single") return null;
    return dDatePicker.parseIso(this.value);
  }

  get range() {
    if (!this.value || this.mode !== "range") return { from: null, to: null };
    const parts = this.value.split(",");
    return {
      from: parts[0] ? dDatePicker.parseIso(parts[0]) : null,
      to: parts[1] ? dDatePicker.parseIso(parts[1]) : null
    };
  }

  get selectedDates() {
    if (!this.value || this.mode !== "multiple") return [];
    return this.value.split(",").map(s => dDatePicker.parseIso(s)).filter(Boolean);
  }

  open() {
    if (this.disabled || this.#isOpen) return;
    this.#isOpen = true;
    this.#trigger?.classList.add("is-open");
    this.#popover?.open();
    this.emit("open");
  }

  close() {
    if (this.#closeTimer) {
      this.clearTimeout(this.#closeTimer);
      this.#closeTimer = null;
    }
    if (!this.#isOpen) return;
    this.#isOpen = false;
    this.#trigger?.classList.remove("is-open");
    this.#popover?.close();
    this.emit("close");
  }

  toggle() {
    if (this.#isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  clear() {
    if (this.disabled) return;
    this.clearError();
    const changed = this.value !== "";
    this.value = "";
    if (!changed) {
      if (this.#calendar && this.#calendar.value !== "") {
        this.#calendar.value = "";
      }
      this.#syncDisplay();
    }
    this.emit("change", { value: "", from: null, to: null, date: null, dates: [] });
    this.emit("input", { value: "" });
  }

  static parseIso(str) {
    const calendar = typeof dCalendar !== "undefined" ? dCalendar : (typeof customElements !== "undefined" ? customElements.get("d-calendar") : null);
    if (typeof calendar?.parseIso === "function") {
      return calendar.parseIso(str);
    }
    if (typeof str !== "string") return null;
    const parts = str.trim().split("-");
    if (parts.length < 3) return null;
    const y = Number(parts[0]);
    const m = Number(parts[1]) - 1;
    const d = Number(parts[2]);
    if (isNaN(y) || isNaN(m) || isNaN(d)) return null;
    const dt = new Date(y, m, d);
    if (y >= 0 && y < 100) dt.setFullYear(y);
    return dt;
  }

  #buildElements() {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "d-datepicker-trigger";
    trigger.disabled = Boolean(this.disabled);
    trigger.classList.toggle("disabled", Boolean(this.disabled));

    const icon = document.createElement("i");
    icon.className = "dstrn-calendar-line d-datepicker-icon";

    const textSpan = document.createElement("span");
    textSpan.className = "d-datepicker-text";

    const actions = document.createElement("span");
    actions.className = "d-datepicker-actions";

    const clearBtn = document.createElement("span");
    clearBtn.className = "d-datepicker-clear";
    clearBtn.setAttribute("role", "button");
    clearBtn.setAttribute("aria-label", this.t("clear", "clear"));
    clearBtn.title = this.t("clear", "clear");
    const clearIcon = document.createElement("i");
    clearIcon.className = "dstrn-close-line";
    clearBtn.appendChild(clearIcon);

    actions.appendChild(clearBtn);
    trigger.appendChild(icon);
    trigger.appendChild(textSpan);
    trigger.appendChild(actions);

    const CalendarCtor = customElements.get("d-calendar");
    const calendar = CalendarCtor ? new CalendarCtor() : document.createElement("d-calendar");
    calendar.className = "d-datepicker-calendar";
    calendar.setAttribute("mode", this.mode || "single");
    if (this.value) calendar.setAttribute("value", this.value);
    if (this.min) calendar.setAttribute("min", this.min);
    if (this.max) calendar.setAttribute("max", this.max);
    if (this.locale) calendar.setAttribute("locale", this.locale);
    calendar.setAttribute("week-starts-on", String(this.weekStartsOn ?? 0));
    calendar.setAttribute("show-outside-days", String(this.showOutsideDays !== false));
    if (this.disabled) calendar.setAttribute("disabled", "");
    if (this.era) calendar.setAttribute("era", this.era);

    const dropdown = document.createElement("div");
    dropdown.className = "d-datepicker-dropdown";
    dropdown.setAttribute("slot", "content");
    dropdown.appendChild(calendar);

    const PopoverCtor = customElements.get("d-popover");
    const popover = PopoverCtor ? new PopoverCtor() : document.createElement("d-popover");
    popover.setAttribute("trigger", "manual");
    popover.setAttribute("unstyled", "");
    popover.setAttribute("side", this.side || "bottom");
    popover.setAttribute("align", this.align || "center");
    popover.setAttribute("offset", "6");
    popover.appendChild(dropdown);

    this.setChildren([trigger, popover]);

    calendar.mountSync?.();
    popover.mountSync?.();
    popover.setAnchor?.(trigger);

    this.#trigger = trigger;
    this.#textSpan = textSpan;
    this.#clearBtn = clearBtn;
    this.#calendar = calendar;
    this.#popover = popover;
  }

  #syncCalendarProps() {
    if (!this.#calendar) return;
    const cal = this.#calendar;
    const next = {
      mode: this.mode || "single",
      min: this.min || "",
      max: this.max || "",
      locale: this.locale || "",
      weekStartsOn: this.weekStartsOn ?? 0,
      showOutsideDays: this.showOutsideDays !== false,
      disabled: Boolean(this.disabled),
      era: this.era || "",
      value: this.value || ""
    };
    for (const [key, val] of Object.entries(next)) {
      if (cal[key] !== val) cal[key] = val;
    }
  }

  onLocaleChanged() {
    if (!this.isMounted) return;
    this.#syncDisplay();
    if (this.#clearBtn) {
      this.#clearBtn.setAttribute("aria-label", this.t("clear", "clear"));
      this.#clearBtn.title = this.t("clear", "clear");
    }
    this.#syncCalendarProps();
  }

  #syncDisplay() {
    if (!this.#textSpan) return;
    const defaultPlaceholder = this.mode === "range" ? this.t("pick_range", "pick date range") : this.t("pick_date", "pick a date");
    const placeholder = this.placeholder || defaultPlaceholder;

    if (!this.value) {
      this.#textSpan.textContent = placeholder;
      this.#textSpan.classList.add("is-placeholder");
      this.#syncClearBtn();
      return;
    }

    this.#textSpan.classList.remove("is-placeholder");
    const loc = this.resolveLocale();

    if (this.mode === "range") {
      const parts = this.value.split(",");
      const fromFmt = this.#formatIso(parts[0] || "", loc);
      const toFmt = this.#formatIso(parts[1] || "", loc);
      this.#textSpan.textContent = toFmt ? `${fromFmt} - ${toFmt}` : fromFmt;
    } else if (this.mode === "multiple") {
      const parts = this.value.split(",").filter(Boolean);
      this.#textSpan.textContent = parts.map(p => this.#formatIso(p, loc)).join(", ");
    } else {
      this.#textSpan.textContent = this.#formatIso(this.value, loc);
    }

    this.#syncClearBtn();
  }

  #formatIso(iso, loc) {
    if (!iso) return iso;
    if (this.era === "japanese") {
      const dt = dDatePicker.parseIso(iso);
      if (!dt) return iso;
      try {
        dDatePicker.#jpDateFmt ??= new Intl.DateTimeFormat("ja-JP-u-ca-japanese", { era: "short", year: "numeric", month: "long", day: "numeric" });
        return dDatePicker.#jpDateFmt.format(dt);
      } catch {
        return dt.toLocaleDateString(loc, { year: "numeric", month: "short", day: "numeric" });
      }
    }
    if (this.format !== "localized") return iso;
    const dt = dDatePicker.parseIso(iso);
    return dt ? dt.toLocaleDateString(loc, { year: "numeric", month: "short", day: "numeric" }) : iso;
  }

  #syncClearBtn() {
    if (!this.#clearBtn) return;
    const show = Boolean(this.clearable && this.value && !this.disabled);
    this.#clearBtn.style.display = show ? "inline-flex" : "none";
  }

  destroy() {
    this.close();
    this.#detachEvents();
    if (this.#closeTimer) {
      this.clearTimeout(this.#closeTimer);
      this.#closeTimer = null;
    }
    if (this.#popover) this.#popover.destroy();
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
      this.listen(this.#trigger, "click", (e) => {
        e.preventDefault();
        this.toggle();
      }),
      this.listen(this.#trigger, "keydown", (e) => {
        if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
          e.preventDefault();
          this.open();
        } else if (e.key === "Escape") {
          e.preventDefault();
          this.close();
        } else if ((e.key === "Backspace" || e.key === "Delete") && this.clearable && this.value && !this.disabled) {
          e.preventDefault();
          this.clear();
        }
      }),
      this.listen(this.#clearBtn, "click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.clear();
      }),
      this.listen(this.#calendar, "change", (e) => {
        e.stopPropagation();
        this.clearError();
        const val = e.detail?.value || "";
        const changed = this.value !== val;
        this.value = val;
        if (!changed) this.#syncDisplay();

        this.emit("change", {
          value: val,
          from: e.detail?.from,
          to: e.detail?.to,
          date: e.detail?.date,
          dates: e.detail?.dates
        });
        this.emit("input", { value: val });

        if (this.closeOnSelect !== false) {
          if (this.#closeTimer) {
            this.clearTimeout(this.#closeTimer);
            this.#closeTimer = null;
          }
          if (this.mode === "single" && val) {
            this.#closeTimer = this.setTimeout(() => {
              this.#closeTimer = null;
              this.close();
            }, 160);
          } else if (this.mode === "range" && e.detail?.from && e.detail?.to) {
            this.#closeTimer = this.setTimeout(() => {
              this.#closeTimer = null;
              this.close();
            }, 200);
          }
        }
      }),
      this.listen(this.#popover, "open", (e) => {
        if (e.target === this.#popover) e.stopPropagation();
      }),
      this.listen(this.#popover, "close", (e) => {
        if (e.target === this.#popover) e.stopPropagation();
        if (!this.#isOpen) return;
        this.#isOpen = false;
        this.#trigger?.classList.remove("is-open");
        this.emit("close");
      })
    ];
  }
}

dComponent.define(dDatePicker);
