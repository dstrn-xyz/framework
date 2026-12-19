/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dLink extends HTMLElement {
  static get tag() { return "d-link"; }

  #onClick = null;

  #getAttr(name) {
    return this.getAttribute(name) || "";
  }

  #setAttr(name, value) {
    if (value === null || value === undefined || value === "") {
      this.removeAttribute(name);
      return;
    }
    this.setAttribute(name, String(value));
  }

  #setBoolAttr(name, value) {
    if (value) this.setAttribute(name, "");
    else this.removeAttribute(name);
  }

  get href() { return this.#getAttr("href"); }
  set href(v) {
    if (v !== null && v !== undefined && v !== "") {
      const str = String(v);
      const safe = typeof dComponent !== "undefined" && dComponent && typeof dComponent.isSafeHref === "function"
        ? dComponent.isSafeHref(str)
        : !/^(javascript|data|vbscript):/i.test(str.trim().replace(/[\u0000-\u001f\u007f-\u009f\s]/g, ""));
      if (!safe) {
        this.removeAttribute("href");
        return;
      }
    }
    this.#setAttr("href", v);
  }

  get target() { return this.#getAttr("target"); }
  set target(v) { this.#setAttr("target", v); }

  get src() { return this.#getAttr("src"); }
  set src(v) { this.#setAttr("src", v); }

  get mode() { return this.#getAttr("mode"); }
  set mode(v) { this.#setAttr("mode", v); }

  get preserveScroll() { return this.hasAttribute("preserve-scroll"); }
  set preserveScroll(v) { this.#setBoolAttr("preserve-scroll", v); }

  get fullReload() { return this.hasAttribute("d-full-reload"); }
  set fullReload(v) { this.#setBoolAttr("d-full-reload", v); }

  connectedCallback() {
    if (this.#onClick) return;
    this.#onClick = (e) => {
      const nearest = e?.target?.closest?.("a, d-link");
      if (nearest && nearest !== this) return;
      this.navigate(e);
    };
    this.addEventListener("click", this.#onClick);
  }

  navigate(e = null) {
    if (window.dSPA && typeof window.dSPA.follow === "function") {
      window.dSPA.follow(this, e);
    }
  }
}

customElements.define(dLink.tag, dLink);
