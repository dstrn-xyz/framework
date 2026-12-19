/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dLoader extends dComponent {
  static get tag() { return "d-loader"; }

  static get props() {
    return {
      color: { type: "string", default: "" }
    };
  }

  static #active = new Set();
  static #rafId = null;

  static #register(instance) {
    dLoader.#active.add(instance);
    if (!dLoader.#rafId) {
      dLoader.#rafId = requestAnimationFrame(dLoader.#tick);
    }
  }

  static #unregister(instance) {
    dLoader.#active.delete(instance);
    if (dLoader.#active.size === 0 && dLoader.#rafId) {
      cancelAnimationFrame(dLoader.#rafId);
      dLoader.#rafId = null;
    }
  }

  static #tick = (now) => {
    if (dLoader.#active.size === 0) {
      dLoader.#rafId = null;
      return;
    }
    for (const instance of dLoader.#active) {
      instance.#draw(now);
    }
    dLoader.#rafId = requestAnimationFrame(dLoader.#tick);
  };

  #canvas = null;
  #ctx = null;
  #color = "#007aff";
  #cx = 0;
  #cy = 0;
  #radius = 0;
  #lineWidth = 0;
  #ro = null;
  #io = null;

  mount() {
    this.setChildren("<canvas></canvas>");
    this.#canvas = this.querySelector("canvas");
    this.#ctx = this.#canvas.getContext("2d");
    this.#color = "#007aff";
    this.#cx = 0;
    this.#cy = 0;
    this.#radius = 0;
    this.#lineWidth = 0;

    const rect = this.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.#updateDimensions(rect.width, rect.height);
    }

    this.#ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        if (cr.width > 0 && cr.height > 0) {
          this.#updateDimensions(cr.width, cr.height);
        }
      }
    });
    this.#ro.observe(this);

    this.#io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          dLoader.#register(this);
        } else {
          dLoader.#unregister(this);
        }
      }
    });
    this.#io.observe(this);
  }

  connected() {
    const rect = this.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.#updateDimensions(rect.width, rect.height);
    }
    if (typeof ResizeObserver !== 'undefined' && !this.#ro) {
      this.#ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const cr = entry.contentRect;
          if (cr.width > 0 && cr.height > 0) {
            this.#updateDimensions(cr.width, cr.height);
          }
        }
      });
      this.#ro.observe(this);
    }
    if (typeof IntersectionObserver !== 'undefined' && !this.#io) {
      this.#io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            dLoader.#register(this);
          } else {
            dLoader.#unregister(this);
          }
        }
      });
      this.#io.observe(this);
    }
  }

  onPropChanged(name) {
    if (name === "color") {
      this.#resolveColor();
    }
  }

  #resolveColor() {
    let raw = this.color;
    if (!raw) {
      const cs = window.getComputedStyle(this);
      const accent = cs.getPropertyValue("--accent")?.trim();
      raw = accent || cs.color || "#007aff";
    }
    if (typeof raw === "string" && raw.includes("var(")) {
      const match = raw.match(/var\(\s*([^,\s)]+)/);
      if (match) {
        const cs = window.getComputedStyle(this);
        const resolved = cs.getPropertyValue(match[1])?.trim();
        const fallback = raw.match(/,\s*([^)]+)\)/)?.[1]?.trim();
        raw = resolved || fallback || cs.color || "#007aff";
      }
    }
    this.#color = raw || "#007aff";
  }

  #updateDimensions(w, h) {
    const dpr = window.devicePixelRatio || 1;
    const size = Math.min(w, h);
    const px = Math.round(size * dpr);
    if (px <= 0) return;
    if (this.#canvas.width !== px || this.#canvas.height !== px) {
      this.#canvas.width = px;
      this.#canvas.height = px;
    }
    this.#cx = px / 2;
    this.#cy = px / 2;
    this.#radius = px * 0.4;
    this.#lineWidth = px * 0.1;
    this.#resolveColor();
  }

  #draw(now) {
    if (!this.#ctx || this.#radius <= 0) return;
    const rot = ((now % 2000) / 2000) * 6.283185307179586 - 1.5707963267948966;
    const p = (now % 1500) / 1500;
    let dTail;
    let dHead;
    if (p < 0.5) {
      const u = p * 2;
      const e = 0.5 * (1 - Math.cos(3.141592653589793 * u));
      dTail = 35 * e;
      dHead = 1 + 124 * e;
    } else {
      const u = (p - 0.5) * 2;
      const e = 0.5 * (1 - Math.cos(3.141592653589793 * u));
      dTail = 35 + 89 * e;
      dHead = 125;
    }
    const k = 0.05;
    const start = rot + dTail * k;
    const end = rot + dHead * k;

    this.#ctx.clearRect(0, 0, this.#canvas.width, this.#canvas.height);
    this.#ctx.beginPath();
    this.#ctx.arc(this.#cx, this.#cy, this.#radius, start, end);
    this.#ctx.strokeStyle = this.#color;
    this.#ctx.lineWidth = this.#lineWidth;
    this.#ctx.lineCap = "round";
    this.#ctx.stroke();
  }

  destroy() {
    if (this.#io) {
      this.#io.disconnect();
      this.#io = null;
    }
    if (this.#ro) {
      this.#ro.disconnect();
      this.#ro = null;
    }
    dLoader.#unregister(this);
  }
}

dComponent.define(dLoader);
