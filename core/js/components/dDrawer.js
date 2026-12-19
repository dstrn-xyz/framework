/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dDrawer extends dComponent {
  static get tag() { return "d-drawer"; }

  static get props() {
    return {
      opened: { type: "boolean", default: false },
      direction: { type: "string", default: "left", syncAttr: true }
    };
  }

  #targetOpened = false;
  #animPromise = null;
  #animTimer = null;
  #pendingAnimResolve = null;
  #destroying = false;

  mount() {
    this.isOpened = false;
    this.isAnimating = false;
    this.#targetOpened = false;
    this.#animPromise = null;
    this.#animTimer = null;
    this.#pendingAnimResolve = null;

    this.waveAnimations = {
      open: {
        1: { transition: "transform .5s ease-in-out" },
        2: { transition: "transform .6s ease-in-out" },
        3: { transition: "transform .7s ease-in-out" },
        4: { transition: "transform .75s ease-in-out" },
      },
      close: {
        1: { transition: "transform .75s ease-in-out" },
        2: { transition: "transform .65s ease-in-out" },
        3: { transition: "transform .55s ease-in-out" },
        4: { transition: "transform .45s ease-in-out" },
      }
    };

    this.animationMap = {
      left: {
        open: { translate: "translate3d(0, 0, 0)", rotate: "rotate3d(0, 0, 1, 0deg)" },
        close: { translate: "translate3d(-100%, 0, 0)", rotate: "rotate3d(0, 0, 1, 0deg)" }
      },
      right: {
        open: { translate: "translate3d(0, 0, 0)", rotate: "rotate3d(0, 0, 1, 0deg)" },
        close: { translate: "translate3d(100%, 0, 0)", rotate: "rotate3d(0, 0, 1, 0deg)" }
      },
      top: {
        open: { translate: "translate3d(0, 0, 0)", rotate: "rotate3d(0, 0, 1, 0deg)" },
        close: { translate: "translate3d(0, -100%, 0)", rotate: "rotate3d(0, 0, 1, 0deg)" }
      },
      bottom: {
        open: { translate: "translate3d(0, 0, 0)", rotate: "rotate3d(0, 0, 1, 0deg)" },
        close: { translate: "translate3d(0, 100%, 0)", rotate: "rotate3d(0, 0, 1, 0deg)" }
      }
    };

    this.#destroying = false;
    const existingWrapper = Array.from(this.children).find(c => c.classList?.contains("drawer-wrapper"));
    if (existingWrapper) {
      this.wrapper = existingWrapper;
      const existingWaves = Array.from(this.children).filter(c => c.classList?.contains("wave-container"));
      this.animation1 = existingWaves[0];
      this.animation2 = existingWaves[1];
      this.animation3 = existingWaves[2];
      this.waves = existingWaves;
    } else {
      const baseOffset = Math.floor(Math.random() * 7);
      this.animation1 = this.#createWave("var(--accent-d)", baseOffset);
      this.animation2 = this.#createWave("var(--accent)", baseOffset + 5);
      this.animation3 = this.#createWave("var(--accent-l)", baseOffset + 20);
      this.wrapper = document.createElement("div");
      this.wrapper.className = "drawer-wrapper";

      this.wrapper.append(...this.childNodes);
      this.append(this.animation1, this.animation2, this.animation3, this.wrapper);
      this.waves = [this.animation1, this.animation2, this.animation3];
    }

    if (this.opened) {
      this.open();
    }
  }

  connected() {
    this.#destroying = false;
  }

  onPropChanged(name) {
    if (this.#destroying) return;
    if (name === "opened") {
      if (this.opened !== this.isOpened) {
        if (this.opened) {
          this.open();
        } else {
          this.close();
        }
      }
    }
  }

  #createWave(color, offset = 0) {
    const container = document.createElement("div");
    container.style.setProperty("--wave-color", color || "var(--accent)");
    container.style.setProperty("--position", `-${Number(offset.toFixed(2))}%`);
    container.className = "wave-container";
    container.replaceChildren(dComponent.fragment(`<div class="wave-wrap"><div class="wave"></div><div class="wave-fill"></div></div>`));
    return container;
  }

  close() {
    if (this.#destroying) return Promise.resolve();
    if (!this.isOpened && !this.isAnimating) return Promise.resolve();
    if (this.isAnimating && this.#targetOpened === false) return this.#animPromise || Promise.resolve();

    if (this.#animTimer) {
      this.clearTimeout(this.#animTimer);
      this.#animTimer = null;
    }
    if (this.#pendingAnimResolve) {
      this.#pendingAnimResolve();
      this.#pendingAnimResolve = null;
    }

    this.#targetOpened = false;
    this.isOpened = false;
    if (this.opened) this.opened = false;
    this.isAnimating = true;

    this.#animPromise = new Promise(async (resolve) => {
      this.#pendingAnimResolve = resolve;
      await this.#promoteWaves();
      if (this.#destroying || this.#targetOpened !== false) {
        resolve();
        return;
      }
      const dirMap = this.animationMap[this.direction] || this.animationMap.left;
      this.waves.forEach((anim, i) => {
        const { transition } = this.waveAnimations.close[i + 1];
        anim.style.transition = transition;
        anim.style.transform = `${dirMap.close.translate} ${dirMap.close.rotate}`;
      });
      this.wrapper.style.transition = this.waveAnimations.close[4].transition;
      this.wrapper.style.transform = dirMap.close.translate;

      this.#animTimer = this.setTimeout(() => {
        this.#animTimer = null;
        this.#pendingAnimResolve = null;
        this.isAnimating = false;
        this.#animPromise = null;
        this.#resetAnimations();
        this.#demoteWaves();
        this.emit("close");
        resolve();
      }, 750);
    });
    return this.#animPromise;
  }

  open() {
    if (this.#destroying) return Promise.resolve();
    if (this.isOpened && !this.isAnimating) return Promise.resolve();
    if (this.isAnimating && this.#targetOpened === true) return this.#animPromise || Promise.resolve();

    if (this.#animTimer) {
      this.clearTimeout(this.#animTimer);
      this.#animTimer = null;
    }
    if (this.#pendingAnimResolve) {
      this.#pendingAnimResolve();
      this.#pendingAnimResolve = null;
    }

    this.#targetOpened = true;
    this.isOpened = true;
    if (!this.opened) this.opened = true;
    this.isAnimating = true;

    this.#animPromise = new Promise(async (resolve) => {
      this.#pendingAnimResolve = resolve;
      await this.#promoteWaves();
      if (this.#destroying || this.#targetOpened !== true) {
        resolve();
        return;
      }
      const dirMap = this.animationMap[this.direction] || this.animationMap.left;
      this.waves.forEach((anim, i) => {
        const { transition } = this.waveAnimations.open[i + 1];
        anim.style.transition = transition;
        anim.style.transform = `${dirMap.open.translate} ${dirMap.open.rotate}`;
      });
      this.wrapper.style.transition = this.waveAnimations.open[4].transition;
      this.wrapper.style.transform = dirMap.open.translate;

      this.#animTimer = this.setTimeout(() => {
        this.#animTimer = null;
        this.#pendingAnimResolve = null;
        this.isAnimating = false;
        this.#animPromise = null;
        this.#demoteWaves();
        this.emit("open");
        resolve();
      }, 750);
    });
    return this.#animPromise;
  }

  toggle() {
    return this.isOpened ? this.close() : this.open();
  }

  #demoteWaves() {
    this.waves.forEach((anim) => {
      anim.style.display = "none";
    });
  }

  async #promoteWaves() {
    this.waves.forEach((anim) => {
      anim.style.display = "flex";
    });
    return nextFrame();
  }

  #resetAnimations() {
    const dirMap = this.animationMap[this.direction] || this.animationMap.left;
    this.waves.forEach((anim) => {
      anim.style.transition = "none";
      anim.style.transform = `${dirMap.close.translate} ${dirMap.close.rotate}`;
    });
    this.wrapper.style.transition = "none";
    this.wrapper.style.transform = dirMap.close.translate;
  }

  destroy() {
    this.#destroying = true;
    if (this.#animTimer) {
      this.clearTimeout(this.#animTimer);
      this.#animTimer = null;
    }
    if (this.#pendingAnimResolve) {
      const res = this.#pendingAnimResolve;
      this.#pendingAnimResolve = null;
      this.isAnimating = false;
      this.#animPromise = null;
      res();
    }
  }
}
dComponent.define(dDrawer);