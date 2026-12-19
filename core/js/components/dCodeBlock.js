/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dCodeBlock extends dComponent {
  static get tag() { return "d-codeblock"; }

  static get translations() {
    return {
      en: {
        copy: "copy",
        copied: "copied",
        aria_copy: "copy code"
      },
      ja: {
        copy: "コピー",
        copied: "コピー完了",
        aria_copy: "コードをコピー"
      }
    };
  }

  static get props() {
    return {
      title: { type: "string", default: "" },
      lang: { type: "string", default: "" },
      code: { type: "string", default: "" },
      lineNumbers: { type: "boolean", default: true, attribute: "line-numbers" },
      highlight: { type: "string", default: "" },
      diff: { type: "boolean", default: false },
      copyable: { type: "boolean", default: true },
      wrap: { type: "boolean", default: false, syncAttr: true },
      maxHeight: { type: "string", default: "", attribute: "max-height" },
      codeFontSize: { type: "string", default: "", attribute: "code-font-size" }
    };
  }

  #isCopied = false;
  #copyTimer = null;
  #capturedRaw = "";
  #bodyEl = null;
  #preEl = null;
  #copyBtn = null;
  #eventsOff = null;

  mount() {
    this.#isCopied = false;
    this.#copyTimer = null;
    this.#capturedRaw = this.#extractInitialContent();
    this.classList.toggle("wrap", Boolean(this.wrap));
    this.#attachEvents();
    this.#render();
  }

  connected() {
    this.#isCopied = false;
    this.#attachEvents();
  }

  onPropChanged(name) {
    if (name === "code") {
      this.#capturedRaw = this.code;
      this.#render();
      return;
    }
    if (name === "wrap") {
      this.classList.toggle("wrap", Boolean(this.wrap));
      return;
    }
    if (name === "maxHeight") {
      if (this.#bodyEl) {
        this.#bodyEl.style.maxHeight = this.maxHeight || "";
      }
      return;
    }
    if (name === "codeFontSize") {
      if (this.#preEl) {
        this.#preEl.style.fontSize = this.codeFontSize || "";
      }
      return;
    }
    if (name === "title" || name === "lang" || name === "copyable" || name === "lineNumbers" || name === "highlight" || name === "diff") {
      this.#render();
    }
  }

  destroy() {
    this.#detachEvents();
    if (this.#copyTimer) {
      this.clearTimeout(this.#copyTimer);
      this.#copyTimer = null;
    }
    this.#isCopied = false;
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
      this.listen(this, "click", (e) => {
        const btn = e.target.closest(".d-cb-copy-btn");
        if (btn) {
          e.preventDefault();
          this.copy();
        }
      })
    ];
  }

  get codeText() {
    if (this.code) return this.code;
    if (this.#bodyEl) {
      const lines = this.#bodyEl.querySelectorAll(".d-cb-line");
      if (lines.length > 0) {
        return Array.from(lines).map(l => l.textContent).join("\n");
      }
      return this.#bodyEl.textContent || "";
    }
    return this.#capturedRaw || "";
  }

  copy() {
    if (this.#isCopied) return;
    const text = this.codeText;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    } else if (typeof document !== "undefined" && typeof document.execCommand === "function") {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        area.style.pointerEvents = "none";
        document.body.appendChild(area);
        if (typeof area.select === "function") area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
      } catch {}
    }
    this.#markCopied();
    this.emit("copy", { text });
  }

  #markCopied() {
    this.#isCopied = true;
    if (this.#copyBtn) {
      this.#copyBtn.classList.add("is-copied");
      const icon = this.#copyBtn.querySelector("i");
      if (icon) icon.className = "dstrn-check-line";
      const label = this.#copyBtn.querySelector(".d-cb-copy-label");
      if (label) label.textContent = this.t("copied", "copied");
    }
    if (this.#copyTimer) this.clearTimeout(this.#copyTimer);
    this.#copyTimer = this.setTimeout(() => {
      this.#isCopied = false;
      if (this.#copyBtn) {
        this.#copyBtn.classList.remove("is-copied");
        const icon = this.#copyBtn.querySelector("i");
        if (icon) icon.className = "dstrn-copy-line";
        const label = this.#copyBtn.querySelector(".d-cb-copy-label");
        if (label) label.textContent = this.t("copy", "copy");
      }
    }, 2000);
  }

  #extractInitialContent() {
    if (this.code) return this.code;
    const pre = this.querySelector("pre");
    if (pre) {
      const codeEl = pre.querySelector("code");
      return (codeEl || pre).textContent || "";
    }
    return this.textContent || "";
  }

  #parseHighlightSet() {
    const set = new Set();
    if (!this.highlight) return set;
    this.highlight.split(",").map(s => s.trim()).filter(Boolean).forEach(part => {
      if (part.includes("-")) {
        const bounds = part.split("-").map(Number);
        const start = bounds[0];
        const end = bounds[1];
        if (!isNaN(start) && !isNaN(end) && Math.abs(end - start) <= 10000) {
          for (let i = Math.min(start, end); i <= Math.max(start, end); i++) set.add(i);
        }
      } else {
        const n = Number(part);
        if (!isNaN(n)) set.add(n);
      }
    });
    return set;
  }

  #render() {
    const root = document.createDocumentFragment();
    const showHeader = Boolean(this.title || this.lang);
    let copyBtn = null;

    if (showHeader) {
      const header = document.createElement("div");
      header.className = "d-cb-header";

      const info = document.createElement("div");
      info.className = "d-cb-info";
      const icon = document.createElement("i");
      icon.className = "dstrn-file-code-line d-cb-icon";
      info.appendChild(icon);

      if (this.title) {
        const titleSpan = document.createElement("span");
        titleSpan.className = "d-cb-title";
        titleSpan.textContent = this.title;
        info.appendChild(titleSpan);
      }

      if (this.lang) {
        const langBadge = document.createElement("span");
        langBadge.className = "d-cb-lang-badge";
        langBadge.textContent = this.lang;
        info.appendChild(langBadge);
      }

      header.appendChild(info);

      if (this.copyable !== false) {
        const actions = document.createElement("div");
        actions.className = "d-cb-actions";
        copyBtn = this.#createCopyButton(false);
        actions.appendChild(copyBtn);
        header.appendChild(actions);
      }

      root.appendChild(header);
    } else if (this.copyable !== false) {
      copyBtn = this.#createCopyButton(true);
      root.appendChild(copyBtn);
    }

    const body = document.createElement("div");
    body.className = "d-cb-body";
    if (this.maxHeight) body.style.maxHeight = this.maxHeight;

    const pre = document.createElement("pre");
    pre.className = "d-cb-pre";
    if (this.codeFontSize) {
      pre.style.fontSize = this.codeFontSize;
    }
    this.#preEl = pre;

    const highlightSet = this.#parseHighlightSet();
    const rawText = (this.code || this.#capturedRaw || "").replace(/\r\n/g, "\n");
    const lines = rawText.split("\n");
    if (lines.length === 1 && lines[0] === "") lines.pop();

    const state = { inBlockComment: false };
    lines.forEach((lineText, idx) => {
      const row = this.#buildRow(lineText, idx + 1, highlightSet, state);
      pre.appendChild(row);
    });

    body.appendChild(pre);
    root.appendChild(body);

    this.setChildren(root);
    this.#bodyEl = body;
    this.#copyBtn = copyBtn;
  }

  onLocaleChanged() {
    if (!this.isMounted || !this.#copyBtn) return;
    this.#copyBtn.setAttribute("aria-label", this.t("aria_copy", "copy code"));
    const label = this.#copyBtn.querySelector(".d-cb-copy-label");
    if (label) label.textContent = this.#isCopied ? this.t("copied", "copied") : this.t("copy", "copy");
  }

  #createCopyButton(isFloating) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = isFloating ? "d-cb-copy-btn d-cb-floating-copy" : "d-cb-copy-btn";
    btn.setAttribute("aria-label", this.t("aria_copy", "copy code"));

    const icon = document.createElement("i");
    icon.className = this.#isCopied ? "dstrn-check-line" : "dstrn-copy-line";
    btn.appendChild(icon);

    if (!isFloating) {
      const label = document.createElement("span");
      label.className = "d-cb-copy-label";
      label.textContent = this.#isCopied ? this.t("copied", "copied") : this.t("copy", "copy");
      btn.appendChild(label);
    }

    return btn;
  }

  #buildRow(lineText, lineNum, highlightSet, state) {
    const row = document.createElement("div");
    row.className = "d-cb-row";

    if (highlightSet.has(lineNum)) {
      row.classList.add("is-highlighted");
    }

    if (this.diff) {
      if (lineText.startsWith("+")) row.classList.add("is-diff-add");
      else if (lineText.startsWith("-")) row.classList.add("is-diff-remove");
    }

    if (this.lineNumbers !== false) {
      const ln = document.createElement("span");
      ln.className = "d-cb-ln";
      ln.textContent = String(lineNum);
      row.appendChild(ln);
    }

    const lineContainer = this.#tokenizeLine(lineText, state);
    row.appendChild(lineContainer);
    return row;
  }

  #tokenizeLine(line, state) {
    const container = document.createElement("span");
    container.className = "d-cb-line";

    if (!line) {
      container.textContent = "";
      return container;
    }

    let remaining = line;

    if (state && state.inBlockComment) {
      const closeIdx = remaining.indexOf("*/");
      if (closeIdx === -1) {
        const span = document.createElement("span");
        span.className = "d-cb-comment";
        span.textContent = remaining;
        container.appendChild(span);
        return container;
      }
      const commentText = remaining.slice(0, closeIdx + 2);
      const span = document.createElement("span");
      span.className = "d-cb-comment";
      span.textContent = commentText;
      container.appendChild(span);
      remaining = remaining.slice(closeIdx + 2);
      state.inBlockComment = false;
      if (!remaining) return container;
    }

    const htmlClose = ["-", "-", ">"].join("");
    if (state && state.inHtmlComment) {
      const closeIdx = remaining.indexOf(htmlClose);
      if (closeIdx === -1) {
        const span = document.createElement("span");
        span.className = "d-cb-comment";
        span.textContent = remaining;
        container.appendChild(span);
        return container;
      }
      const commentText = remaining.slice(0, closeIdx + 3);
      const span = document.createElement("span");
      span.className = "d-cb-comment";
      span.textContent = commentText;
      container.appendChild(span);
      remaining = remaining.slice(closeIdx + 3);
      state.inHtmlComment = false;
      if (!remaining) return container;
    }

    const isMarkup = /^(html|d|htm|xml|blade|template)$/i.test(this.lang || "") ||
      /^\s*<|@[a-zA-Z_]|\{\{/.test(line);

    const markupPattern = "(\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*'|`(?:\\\\.|[^`\\\\])*`)|(<!--[\\s\\S]*?--" + ">|<!--[\\s\\S]*|\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|\\/\\*[\\s\\S]*)|(@[a-zA-Z_][\\w]*)|(\\{\\{|\\}\\}|\\{!!|!!\\})|(<\/?[a-zA-Z][\\w:-]*|\\/?>)|(\\b[dD]-[a-zA-Z0-9_-]+|[a-zA-Z_:-][\\w:-]*(?=\\s*=))|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b(?:const|let|var|function|return|class|import|export|from|if|else|for|while|try|catch|throw|new|async|await|static|typeof|instanceof|extends|switch|case|default|break|continue|true|false|null|undefined|of|in|as)\\b)|([a-zA-Z_$][\\w$]*(?=\\s*\\())|([a-zA-Z_$][\\w$]*)|(\\S)|(\\s+)";
    const scriptPattern = "(\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*'|`(?:\\\\.|[^`\\\\])*`)|(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|\\/\\*[\\s\\S]*|#[^\\n]*)|(@[a-zA-Z_][\\w]*)|(\\{\\{|\\}\\}|\\{!!|!!\\})|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b(?:const|let|var|function|return|class|import|export|from|if|else|for|while|try|catch|throw|new|async|await|static|typeof|instanceof|extends|switch|case|default|break|continue|true|false|null|undefined|fn|def|echo|print|select|where|insert|update|delete|of|in|as)\\b)|([a-zA-Z_$][\\w$]*(?=\\s*\\())|([a-zA-Z_$][\\w$]*)|(\\S)|(\\s+)";

    const tokenRegex = new RegExp(isMarkup ? markupPattern : scriptPattern, "g");

    let match;
    while ((match = tokenRegex.exec(remaining)) !== null) {
      const span = document.createElement("span");
      if (isMarkup) {
        const [full, str, comment, directive, delimiter, tag, attr, num, kw, fn] = match;
        if (str) {
          span.className = "d-cb-string";
          span.textContent = str;
        } else if (comment) {
          span.className = "d-cb-comment";
          span.textContent = comment;
          if (comment.startsWith("<!--") && !comment.endsWith(htmlClose) && state) {
            state.inHtmlComment = true;
          } else if (comment.startsWith("/*") && !comment.endsWith("*/") && state) {
            state.inBlockComment = true;
          }
        } else if (directive) {
          span.className = "d-cb-directive";
          span.textContent = directive;
        } else if (delimiter) {
          span.className = "d-cb-delimiter";
          span.textContent = delimiter;
        } else if (tag) {
          span.className = "d-cb-tag";
          span.textContent = tag;
        } else if (attr) {
          span.className = "d-cb-attribute";
          span.textContent = attr;
        } else if (num) {
          span.className = "d-cb-number";
          span.textContent = num;
        } else if (kw) {
          span.className = "d-cb-keyword";
          span.textContent = kw;
        } else if (fn) {
          span.className = "d-cb-function";
          span.textContent = fn;
        } else {
          span.textContent = full;
        }
      } else {
        const [full, str, comment, directive, delimiter, num, kw, fn] = match;
        if (str) {
          span.className = "d-cb-string";
          span.textContent = str;
        } else if (comment) {
          span.className = "d-cb-comment";
          span.textContent = comment;
          if (comment.startsWith("/*") && !comment.endsWith("*/") && state) {
            state.inBlockComment = true;
          }
        } else if (directive) {
          span.className = "d-cb-directive";
          span.textContent = directive;
        } else if (delimiter) {
          span.className = "d-cb-delimiter";
          span.textContent = delimiter;
        } else if (num) {
          span.className = "d-cb-number";
          span.textContent = num;
        } else if (kw) {
          span.className = "d-cb-keyword";
          span.textContent = kw;
        } else if (fn) {
          span.className = "d-cb-function";
          span.textContent = fn;
        } else {
          span.textContent = full;
        }
      }
      container.appendChild(span);
    }

    return container;
  }
}

dComponent.define(dCodeBlock);
