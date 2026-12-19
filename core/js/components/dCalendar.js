/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dCalendar extends dComponent {
  static interactive = true;
  static get tag() { return "d-calendar"; }

  static get translations() {
    return {
      en: {
        prev: "previous",
        next: "next"
      },
      ja: {
        prev: "前月",
        next: "次月"
      }
    };
  }

  static get props() {
    return {
      mode: { type: "string", default: "single" },
      value: { type: "string", default: "" },
      month: { type: "number", default: null },
      year: { type: "number", default: null },
      min: { type: "string", default: "" },
      max: { type: "string", default: "" },
      locale: { type: "string", default: "" },
      era: { type: "string", default: "" },
      weekStartsOn: { type: "number", default: 0, attribute: "week-starts-on" },
      showOutsideDays: { type: "boolean", default: true, attribute: "show-outside-days" }
    };
  }

  static #jpYearFmt = null;

  static #pad(n) {
    return String(n).padStart(2, "0");
  }

  static formatIso(year, month, day) {
    return `${year}-${dCalendar.#pad(month + 1)}-${dCalendar.#pad(day)}`;
  }

  static parseIso(str) {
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

  static isSameDay(d1, d2) {
    if (!d1 || !d2) return false;
    return d1.getFullYear() === d2.getFullYear() &&
      d1.getMonth() === d2.getMonth() &&
      d1.getDate() === d2.getDate();
  }

  get selectedDate() {
    if (this.mode !== "single" || !this.value) return null;
    return dCalendar.parseIso(this.value);
  }

  get range() {
    if (this.mode !== "range" || !this.value) return { from: null, to: null };
    const parts = this.value.split(",");
    const from = parts[0] ? dCalendar.parseIso(parts[0]) : null;
    const to = parts[1] ? dCalendar.parseIso(parts[1]) : null;
    return { from, to };
  }

  get selectedDates() {
    if (this.mode !== "multiple" || !this.value) return [];
    return this.value.split(",")
      .map(s => dCalendar.parseIso(s))
      .filter(Boolean);
  }

  #hoverDate = null;
  #viewMode = "days";
  #viewYear = 0;
  #viewMonth = 0;
  #yearPage = 0;
  #eventsOff = null;

  get viewMode() {
    return this.#viewMode;
  }

  mount() {
    this.#hoverDate = null;
    this.#viewMode = "days";

    const initial = this.#resolveInitialMonthYear();
    this.#viewYear = initial.year;
    this.#viewMonth = initial.month;
    this.#yearPage = Math.floor(this.#viewYear / 10) * 10;

    this.classList.toggle("disabled", Boolean(this.disabled));
    this.#render();
  }

  connected() {
    this.#attachEvents();
  }

  destroy() {
    this.#detachEvents();
  }

  onPropChanged(name) {
    if (name === "disabled") {
      this.#syncDisabled();
      return;
    }
    if (name === "value") {
      if (this.value) {
        const firstIso = this.value.split(",")[0];
        const parsed = dCalendar.parseIso(firstIso);
        if (parsed && (parsed.getFullYear() !== this.#viewYear || parsed.getMonth() !== this.#viewMonth)) {
          this.#viewYear = parsed.getFullYear();
          this.#viewMonth = parsed.getMonth();
          this.#yearPage = Math.floor(this.#viewYear / 10) * 10;
          this.#render();
          return;
        }
      }
      this.#syncSelectionHighlight();
      return;
    }
    if (name === "month" && typeof this.month === "number") {
      this.#viewMonth = Math.max(0, Math.min(11, this.month - 1));
      this.#render();
      return;
    }
    if (name === "year" && typeof this.year === "number") {
      this.#viewYear = this.year;
      this.#yearPage = Math.floor(this.#viewYear / 10) * 10;
      this.#render();
      return;
    }
    if (name === "weekStartsOn" || name === "showOutsideDays" || name === "mode" || name === "min" || name === "max" || name === "era") {
      this.#render();
    }
  }

  #resolveInitialMonthYear() {
    const today = new Date();
    if (typeof this.year === "number" && typeof this.month === "number") {
      return { year: this.year, month: Math.max(0, Math.min(11, this.month - 1)) };
    }
    if (this.value) {
      const parsed = dCalendar.parseIso(this.value.split(",")[0]);
      if (parsed) return { year: parsed.getFullYear(), month: parsed.getMonth() };
    }
    return { year: today.getFullYear(), month: today.getMonth() };
  }

  onLocaleChanged() {
    if (!this.isMounted) return;
    this.#render();
  }

  prevMonth() {
    let m = this.#viewMonth - 1;
    let y = this.#viewYear;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
    this.#navigateToMonth(y, m, "prev");
  }

  nextMonth() {
    let m = this.#viewMonth + 1;
    let y = this.#viewYear;
    if (m > 11) {
      m = 0;
      y += 1;
    }
    this.#navigateToMonth(y, m, "next");
  }

  static #toNormalizedIso(str) {
    const dt = str ? dCalendar.parseIso(str) : null;
    return dt ? dCalendar.formatIso(dt.getFullYear(), dt.getMonth(), dt.getDate()) : null;
  }

  #emitMonthChange() {
    this.emit("month-change", {
      year: this.#viewYear,
      month: this.#viewMonth + 1,
      monthString: dCalendar.#pad(this.#viewMonth + 1),
      value: `${this.#viewYear}-${dCalendar.#pad(this.#viewMonth + 1)}`
    });
  }

  #navigateToMonth(year, month, direction) {
    this.#viewYear = year;
    this.#viewMonth = month;
    this.#yearPage = Math.floor(this.#viewYear / 10) * 10;
    this.#render(direction);
    this.#emitMonthChange();
  }

  #onPickerBtnClick(pickerBtn) {
    const m = pickerBtn.getAttribute("data-month");
    const y = pickerBtn.getAttribute("data-year");
    if (m !== null) {
      this.#viewMonth = Number(m);
      this.#viewMode = "days";
      this.#render("zoom-in");
    } else if (y !== null) {
      this.#viewYear = Number(y);
      this.#viewMode = "months";
      this.#render("zoom-in");
    }
    this.#emitMonthChange();
  }

  #onPrevClick() {
    if (this.disabled) return;
    if (this.#viewMode === "days") {
      this.prevMonth();
      return;
    }
    if (this.#viewMode === "months") {
      this.#viewYear -= 1;
      this.#yearPage = Math.floor(this.#viewYear / 10) * 10;
      this.#render("prev");
      this.#emitMonthChange();
      return;
    }
    if (this.#viewMode === "years") {
      this.#yearPage -= 12;
      this.#render("prev");
    }
  }

  #onNextClick() {
    if (this.disabled) return;
    if (this.#viewMode === "days") {
      this.nextMonth();
      return;
    }
    if (this.#viewMode === "months") {
      this.#viewYear += 1;
      this.#yearPage = Math.floor(this.#viewYear / 10) * 10;
      this.#render("next");
      this.#emitMonthChange();
      return;
    }
    if (this.#viewMode === "years") {
      this.#yearPage += 12;
      this.#render("next");
    }
  }

  #detachEvents() {
    if (this.#eventsOff) {
      this.#eventsOff.forEach(off => off && off());
      this.#eventsOff = null;
    }
  }

  #attachEvents() {
    this.#detachEvents();
    this.#eventsOff = [];

    this.#eventsOff.push(this.listen(this, "click", (e) => {
      if (this.disabled) return;

      const prevBtn = e.target.closest(".d-cal-nav-btn.prev");
      if (prevBtn) {
        e.preventDefault();
        this.#onPrevClick();
        return;
      }

      const nextBtn = e.target.closest(".d-cal-nav-btn.next");
      if (nextBtn) {
        e.preventDefault();
        this.#onNextClick();
        return;
      }

      const monthBtn = e.target.closest(".d-cal-title-btn.month-btn");
      if (monthBtn) {
        e.preventDefault();
        this.#viewMode = "months";
        this.#render("zoom-out");
        return;
      }

      const yearBtn = e.target.closest(".d-cal-title-btn.year-btn");
      if (yearBtn) {
        e.preventDefault();
        this.#yearPage = Math.floor(this.#viewYear / 10) * 10;
        this.#viewMode = "years";
        this.#render("zoom-out");
        return;
      }

      const pickerBtn = e.target.closest(".d-cal-picker-btn");
      if (pickerBtn) {
        e.preventDefault();
        this.#onPickerBtnClick(pickerBtn);
        return;
      }

      const dayBtn = e.target.closest(".d-cal-day");
      if (dayBtn && !dayBtn.disabled) {
        e.preventDefault();
        const iso = dayBtn.getAttribute("day-date");
        if (iso) this.#onDayClick(iso);
      }
    }));

    this.#eventsOff.push(this.listen(this, "pointerover", (e) => {
      if (this.disabled || this.mode !== "range" || !this.#hasActiveRangeSelection()) return;
      const dayBtn = e.target.closest(".d-cal-day");
      if (!dayBtn || dayBtn.disabled) return;
      const iso = dayBtn.getAttribute("day-date");
      if (iso) {
        const cellDate = dCalendar.parseIso(iso);
        if (cellDate && (!this.#hoverDate || !dCalendar.isSameDay(this.#hoverDate, cellDate))) {
          this.#hoverDate = cellDate;
          this.#syncSelectionHighlight();
        }
      }
    }));

    this.#eventsOff.push(this.listen(this, "pointerleave", () => {
      if (this.#hoverDate) {
        this.#hoverDate = null;
        this.#syncSelectionHighlight();
      }
    }));

    this.#eventsOff.push(this.listen(this, "keydown", (e) => {
      const dayBtn = e.target.closest(".d-cal-day");
      if (dayBtn) {
        const iso = dayBtn.getAttribute("day-date");
        if (iso) this.#onDayKeyDown(e, iso);
      }
    }));
  }

  #render(animationType = null) {
    const root = document.createElement("div");
    root.className = `d-cal-root view-${this.#viewMode}`;

    const header = this.#buildHeader();
    const body = document.createElement("div");
    body.className = "d-cal-body";

    let viewEl;
    if (this.#viewMode === "months") {
      viewEl = this.#buildMonthsView();
    } else if (this.#viewMode === "years") {
      viewEl = this.#buildYearsView();
    } else {
      viewEl = this.#buildDaysView();
    }

    if (animationType === "next") {
      viewEl.classList.add("anim-slide-in-right");
    } else if (animationType === "prev") {
      viewEl.classList.add("anim-slide-in-left");
    } else if (animationType === "zoom-in") {
      viewEl.classList.add("anim-zoom-in");
    } else if (animationType === "zoom-out") {
      viewEl.classList.add("anim-zoom-out");
    }

    body.appendChild(viewEl);
    root.appendChild(header);
    root.appendChild(body);

    this.setChildren(root);
    if (this.#viewMode === "days") {
      this.#syncTabindex();
    }
  }

  #formatYear(year, month = 0, day = 1) {
    if (this.era === "japanese") {
      try {
        dCalendar.#jpYearFmt ??= new Intl.DateTimeFormat("ja-JP-u-ca-japanese", { era: "short", year: "numeric" });
        return dCalendar.#jpYearFmt.format(new Date(year, month, day));
      } catch {
        return String(year);
      }
    }
    return String(year);
  }

  #buildHeader() {
    const header = document.createElement("div");
    header.className = "d-cal-header";

    const isDisabled = Boolean(this.disabled);
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "d-cal-nav-btn prev";
    prevBtn.disabled = isDisabled;
    prevBtn.setAttribute("aria-label", this.t("prev", "previous"));
    const prevIcon = document.createElement("i");
    prevIcon.className = "dstrn-left-line";
    prevBtn.appendChild(prevIcon);

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "d-cal-nav-btn next";
    nextBtn.disabled = isDisabled;
    nextBtn.setAttribute("aria-label", this.t("next", "next"));
    const nextIcon = document.createElement("i");
    nextIcon.className = "dstrn-right-line";
    nextBtn.appendChild(nextIcon);

    const caption = document.createElement("div");
    caption.className = "d-cal-caption";

    const loc = this.resolveLocale();
    const dt = new Date(this.#viewYear, this.#viewMonth, 1);
    const monthName = dt.toLocaleDateString(loc, { month: "long" });

    if (this.#viewMode === "days") {
      const monthBtn = document.createElement("button");
      monthBtn.type = "button";
      monthBtn.className = "d-cal-title-btn month-btn";
      monthBtn.disabled = isDisabled;
      monthBtn.textContent = monthName;

      const yearBtn = document.createElement("button");
      yearBtn.type = "button";
      yearBtn.className = "d-cal-title-btn year-btn";
      yearBtn.disabled = isDisabled;
      yearBtn.textContent = this.#formatYear(this.#viewYear, this.#viewMonth);

      caption.appendChild(monthBtn);
      caption.appendChild(yearBtn);
    } else if (this.#viewMode === "months") {
      const yearBtn = document.createElement("button");
      yearBtn.type = "button";
      yearBtn.className = "d-cal-title-btn year-btn active";
      yearBtn.disabled = isDisabled;
      yearBtn.textContent = this.#formatYear(this.#viewYear, this.#viewMonth);
      caption.appendChild(yearBtn);
    } else {
      const rangeText = document.createElement("span");
      rangeText.className = "d-cal-title-text";
      const startText = this.#formatYear(this.#yearPage);
      const endText = this.#formatYear(this.#yearPage + 11);
      rangeText.textContent = `${startText} - ${endText}`;
      caption.appendChild(rangeText);
    }

    header.appendChild(prevBtn);
    header.appendChild(caption);
    header.appendChild(nextBtn);
    return header;
  }

  #buildMonthsView() {
    const grid = document.createElement("div");
    grid.className = "d-cal-picker-grid months-grid";

    const loc = this.resolveLocale();
    const isDisabled = Boolean(this.disabled);

    for (let m = 0; m < 12; m++) {
      const dt = new Date(2026, m, 1);
      const label = dt.toLocaleDateString(loc, { month: "short" });

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "d-cal-picker-btn";
      btn.disabled = isDisabled;
      btn.setAttribute("data-month", String(m));
      btn.textContent = label;

      if (m === this.#viewMonth) {
        btn.classList.add("is-selected");
      }

      grid.appendChild(btn);
    }

    return grid;
  }

  #buildYearsView() {
    const grid = document.createElement("div");
    grid.className = "d-cal-picker-grid years-grid";

    const startY = this.#yearPage;
    const endY = startY + 11;
    const isDisabled = Boolean(this.disabled);

    for (let y = startY; y <= endY; y++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "d-cal-picker-btn";
      btn.disabled = isDisabled;
      btn.setAttribute("data-year", String(y));
      btn.textContent = this.#formatYear(y);

      if (y === this.#viewYear) {
        btn.classList.add("is-selected");
      }

      grid.appendChild(btn);
    }

    return grid;
  }

  #buildDaysView() {
    const grid = document.createElement("div");
    grid.className = "d-cal-grid";

    const weekdaysRow = document.createElement("div");
    weekdaysRow.className = "d-cal-weekdays";

    const loc = this.resolveLocale();
    const weekStartsOn = Number(this.weekStartsOn) || 0;

    for (let i = 0; i < 7; i++) {
      const dayIndex = (i + weekStartsOn) % 7;
      const refDate = new Date(2026, 0, 4 + dayIndex);
      let dayName;
      try {
        const raw = refDate.toLocaleDateString(loc, { weekday: "short" });
        dayName = raw.length > 2 ? raw.slice(0, 2) : raw;
      } catch {
        const defaultDayNames = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
        dayName = defaultDayNames[dayIndex];
      }
      const weekdayEl = document.createElement("div");
      weekdayEl.className = "d-cal-weekday";
      weekdayEl.textContent = dayName;
      weekdaysRow.appendChild(weekdayEl);
    }
    grid.appendChild(weekdaysRow);

    const daysWrap = document.createElement("div");
    daysWrap.className = "d-cal-days";

    const year = this.#viewYear;
    const month = this.#viewMonth;

    const firstDayOfWeek = (new Date(year, month, 1).getDay() - weekStartsOn + 7) % 7;
    const daysInCurrentMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrevMonth = new Date(year, month, 0).getDate();

    const today = new Date();
    const todayIso = dCalendar.formatIso(today.getFullYear(), today.getMonth(), today.getDate());

    const minIso = dCalendar.#toNormalizedIso(this.min);
    const maxIso = dCalendar.#toNormalizedIso(this.max);

    for (let i = firstDayOfWeek - 1; i >= 0; i--) {
      const dNum = daysInPrevMonth - i;
      let prevM = month - 1;
      let prevY = year;
      if (prevM < 0) {
        prevM = 11;
        prevY -= 1;
      }
      const iso = dCalendar.formatIso(prevY, prevM, dNum);
      const cell = this.#createDayButton(dNum, iso, true, minIso, maxIso, todayIso);
      daysWrap.appendChild(cell);
    }

    for (let d = 1; d <= daysInCurrentMonth; d++) {
      const iso = dCalendar.formatIso(year, month, d);
      const cell = this.#createDayButton(d, iso, false, minIso, maxIso, todayIso);
      daysWrap.appendChild(cell);
    }

    const totalRendered = firstDayOfWeek + daysInCurrentMonth;
    const remaining = (7 - (totalRendered % 7)) % 7;
    const totalWithRemaining = totalRendered + remaining;
    const targetCount = totalWithRemaining <= 35 ? 35 : 42;
    const fillNext = targetCount - totalRendered;

    for (let n = 1; n <= fillNext; n++) {
      let nextM = month + 1;
      let nextY = year;
      if (nextM > 11) {
        nextM = 0;
        nextY += 1;
      }
      const iso = dCalendar.formatIso(nextY, nextM, n);
      const cell = this.#createDayButton(n, iso, true, minIso, maxIso, todayIso);
      daysWrap.appendChild(cell);
    }

    grid.appendChild(daysWrap);
    return grid;
  }

  #createDayButton(dayNum, iso, isOutside, minIso, maxIso, todayIso) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "d-cal-day";
    btn.setAttribute("day-date", iso);
    btn.setAttribute("tabindex", "-1");

    if (isOutside) {
      btn.classList.add("is-outside");
      if (!this.showOutsideDays) {
        btn.classList.add("is-hidden");
      }
    }

    if (iso === todayIso) {
      btn.classList.add("is-today");
    }

    const isDisabled = Boolean(this.disabled || (minIso && iso < minIso) || (maxIso && iso > maxIso));

    if (isDisabled) {
      btn.classList.add("is-disabled");
      btn.disabled = true;
    }

    const inner = document.createElement("span");
    inner.className = "d-cal-day-inner";

    const numSpan = document.createElement("span");
    numSpan.className = "d-cal-day-num";
    numSpan.textContent = String(dayNum);
    inner.appendChild(numSpan);
    btn.appendChild(inner);

    this.#applySelectionClassesToButton(btn, iso);

    return btn;
  }

  #hasActiveRangeSelection() {
    if (!this.value) return false;
    const parts = this.value.split(",");
    return parts.length === 1 || !parts[1];
  }

  #applySelectionClassesToButton(btn, iso) {
    btn.classList.remove("is-selected", "is-range-start", "is-range-middle", "is-range-end");

    if (this.mode === "single") {
      const isCurrent = this.value === iso;
      if (isCurrent) btn.classList.add("is-selected");
      return;
    }

    if (this.mode === "multiple") {
      const selected = this.value ? this.value.split(",") : [];
      if (selected.includes(iso)) {
        btn.classList.add("is-selected");
      }
      return;
    }

    if (this.mode === "range") {
      if (!this.value) return;
      const parts = this.value.split(",");
      const startIso = parts[0];
      const endIso = parts[1] || (this.#hoverDate ? dCalendar.formatIso(this.#hoverDate.getFullYear(), this.#hoverDate.getMonth(), this.#hoverDate.getDate()) : null);

      if (!startIso) return;

      if (!endIso || startIso === endIso) {
        if (iso === startIso) {
          btn.classList.add("is-selected", "is-range-start", "is-range-end");
        }
        return;
      }

      let fromIso = startIso;
      let toIso = endIso;
      if (fromIso > toIso) {
        fromIso = endIso;
        toIso = startIso;
      }

      if (iso === fromIso) {
        btn.classList.add("is-range-start");
      } else if (iso === toIso) {
        btn.classList.add("is-range-end");
      } else if (iso > fromIso && iso < toIso) {
        btn.classList.add("is-range-middle");
      }
    }
  }

  #syncSelectionHighlight() {
    const root = this.querySelector(".d-cal-days");
    if (!root) return;
    const buttons = root.querySelectorAll(".d-cal-day");
    for (const btn of buttons) {
      const iso = btn.getAttribute("day-date");
      if (iso) this.#applySelectionClassesToButton(btn, iso);
    }
    this.#syncTabindex();
  }

  #syncTabindex(dayButtons = null) {
    let buttons = dayButtons;
    if (!buttons) {
      const daysWrap = this.querySelector(".d-cal-days");
      if (!daysWrap) return;
      buttons = Array.from(daysWrap.querySelectorAll(".d-cal-day"));
    }
    for (const b of buttons) b.setAttribute("tabindex", "-1");

    const enabledButtons = buttons.filter(b => !b.disabled && !b.classList.contains("is-disabled"));
    if (enabledButtons.length === 0) return;

    let targetIso = null;
    if (this.value) {
      targetIso = this.value.split(",")[0]?.trim();
    }
    if (!targetIso) {
      const today = new Date();
      targetIso = dCalendar.formatIso(today.getFullYear(), today.getMonth(), today.getDate());
    }

    const match = enabledButtons.find(b => b.getAttribute("day-date") === targetIso && !b.classList.contains("is-outside"))
      || enabledButtons.find(b => b.getAttribute("day-date") === targetIso)
      || enabledButtons.find(b => !b.classList.contains("is-outside"))
      || enabledButtons[0];

    if (match) match.setAttribute("tabindex", "0");
  }

  #syncDisabled() {
    const isDisabled = Boolean(this.disabled);
    this.classList.toggle("disabled", isDisabled);

    this.querySelectorAll(".d-cal-nav-btn, .d-cal-title-btn, .d-cal-picker-btn").forEach(btn => {
      btn.disabled = isDisabled;
    });

    const minIso = dCalendar.#toNormalizedIso(this.min);
    const maxIso = dCalendar.#toNormalizedIso(this.max);
    const dayButtons = Array.from(this.querySelectorAll(".d-cal-day"));
    for (const btn of dayButtons) {
      const iso = btn.getAttribute("day-date");
      const outOfBounds = Boolean(iso && ((minIso && iso < minIso) || (maxIso && iso > maxIso)));
      const dayDisabled = isDisabled || outOfBounds;
      btn.disabled = dayDisabled;
      btn.classList.toggle("is-disabled", dayDisabled);
    }

    if (this.#viewMode === "days") {
      this.#syncTabindex(dayButtons);
    }
  }

  #onDayClick(iso) {
    if (this.disabled) return;
    const minIso = dCalendar.#toNormalizedIso(this.min);
    const maxIso = dCalendar.#toNormalizedIso(this.max);
    const normIso = dCalendar.#toNormalizedIso(iso);
    if (normIso && ((minIso && normIso < minIso) || (maxIso && normIso > maxIso))) return;
    const clickedDate = dCalendar.parseIso(iso);
    if (!clickedDate) return;
    dComponent.triggerHaptic("selection", this);

    if (this.mode === "single") {
      this.value = iso;
      this.emit("select", { value: iso, date: clickedDate });
      this.emit("change", { value: iso, date: clickedDate });
      return;
    }

    if (this.mode === "multiple") {
      const selected = this.value ? this.value.split(",").filter(Boolean) : [];
      const idx = selected.indexOf(iso);
      if (idx >= 0) {
        selected.splice(idx, 1);
      } else {
        selected.push(iso);
        selected.sort();
      }
      const newVal = selected.join(",");
      this.value = newVal;
      this.emit("select", { value: iso, date: clickedDate });
      this.emit("change", { value: newVal, dates: selected.map(s => dCalendar.parseIso(s)) });
      return;
    }

    if (this.mode === "range") {
      if (!this.value || (this.value.includes(",") && this.value.split(",")[1])) {
        this.value = iso;
        this.#hoverDate = null;
        this.emit("select", { value: iso, date: clickedDate });
        return;
      }

      const startIso = this.value.split(",")[0];
      let fromIso = startIso;
      let toIso = iso;
      if (fromIso > toIso) {
        fromIso = iso;
        toIso = startIso;
      }
      const rangeVal = `${fromIso},${toIso}`;
      this.value = rangeVal;
      this.#hoverDate = null;
      this.emit("select", { value: rangeVal, date: clickedDate });
      this.emit("change", {
        value: rangeVal,
        from: fromIso,
        to: toIso,
        fromDate: dCalendar.parseIso(fromIso),
        toDate: dCalendar.parseIso(toIso)
      });
    }
  }

  #onDayKeyDown(e, iso) {
    if (this.disabled) return;
    const current = dCalendar.parseIso(iso);
    if (!current) return;

    let targetDate = null;

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      targetDate = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      targetDate = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      targetDate = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 7);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      targetDate = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 7);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      this.prevMonth();
      return;
    } else if (e.key === "PageDown") {
      e.preventDefault();
      this.nextMonth();
      return;
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      this.#onDayClick(iso);
      return;
    }

    if (targetDate) {
      const targetIso = dCalendar.formatIso(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
      if (targetDate.getMonth() !== this.#viewMonth || targetDate.getFullYear() !== this.#viewYear) {
        const dir = targetDate > current ? "next" : "prev";
        this.#viewYear = targetDate.getFullYear();
        this.#viewMonth = targetDate.getMonth();
        this.#yearPage = Math.floor(this.#viewYear / 10) * 10;
        this.#render(dir);
        this.#emitMonthChange();
      }
      this.requestAnimationFrame(() => {
        const targetBtn = this.querySelector(`.d-cal-day[day-date="${targetIso}"]`);
        if (targetBtn && !targetBtn.disabled && typeof targetBtn.focus === "function") {
          const currentTab = this.querySelector('.d-cal-day[tabindex="0"]');
          if (currentTab && currentTab !== targetBtn) currentTab.setAttribute("tabindex", "-1");
          targetBtn.setAttribute("tabindex", "0");
          targetBtn.focus();
        }
      });
    }
  }
}

dComponent.define(dCalendar);
