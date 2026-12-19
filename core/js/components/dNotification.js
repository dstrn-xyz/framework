/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dNotification extends dComponent {
  static get tag() { return "d-notification"; }

  static get props() {
    return {
      opened: { type: "boolean", default: false },
      timer: { type: "number", default: 0 }
    };
  }

  #timerId = null;
  #progress = null;
  #destroying = false;
  #isShown = false;

  mount() {
    this.#timerId = null;
    this.#progress = null;
    this.#destroying = false;

    let wrap = Array.from(this.children).find(c => c.classList?.contains("d-notification-wrapper"));
    if (!wrap) {
      const content = Array.from(this.childNodes);
      wrap = document.createElement("div");
      wrap.className = "d-notification-wrapper";
      content.forEach(n => wrap.appendChild(n));
      this.setChildren(wrap);
    }

    if (this.timer > 0) {
      this.#progress = wrap.querySelector(".d-notification-progress");
      if (!this.#progress) {
        this.#progress = document.createElement("div");
        this.#progress.className = "d-notification-progress";
        wrap.appendChild(this.#progress);
      }
    }
    
    if (this.opened) {
      this.show();
    }
  }

  connected() {
    this.#destroying = false;
  }

  onPropChanged(name) {
    if (this.#destroying) return;
    if (name === "opened") {
      if (this.opened !== this.#isShown) {
        if (this.opened) {
          this.show();
        } else {
          this.hide();
        }
      }
    }
    if (name === "timer" && this.timer > 0) {
      if (!this.#progress) {
        const wrap = this.querySelector(".d-notification-wrapper");
        if (wrap) {
          this.#progress = document.createElement("div");
          this.#progress.className = "d-notification-progress";
          wrap.appendChild(this.#progress);
        }
      }
    }
  }

  #startTimer() {
    if (!this.timer || !this.#progress) return;

    this.#progress.style.transition = `transform ${this.timer}ms linear`;
    this.#progress.style.transform = "scaleX(0)";

    if (this.#timerId) this.clearTimeout(this.#timerId);
    this.#timerId = this.setTimeout(() => {
      this.destroy();
    }, this.timer);
  }

  #waitForTransition() {
    return new Promise(resolve => {
      let resolved = false;
      let offAnim;
      let offTrans;
      const done = (e) => {
        if (e && e.target !== this) return;
        if (resolved) return;
        resolved = true;
        if (offAnim) offAnim();
        if (offTrans) offTrans();
        resolve();
      };
      offAnim = this.listen(this, "animationend", done);
      offTrans = this.listen(this, "transitionend", done);
      this.setTimeout(done, 350);
    });
  }

  show() {
    this.#isShown = true;
    this.opened = true;
    const wrap = this.querySelector(".d-notification-wrapper");
    if (!wrap) return;

    if (this.#progress) {
      this.#progress.style.transition = "none";
      this.#progress.style.transform = "scaleX(1)";
    }

    this.classList.remove("closing");
    this.classList.add("open");
    this.emit("open");

    this.setTimeout(() => {
      if (this.timer > 0) this.#startTimer();
    }, 20);
  }

  hide() {
    this.#isShown = false;
    this.opened = false;
    if (this.#timerId) {
      this.clearTimeout(this.#timerId);
      this.#timerId = null;
    }
    this.classList.remove("open");
    this.classList.add("closing");
    this.emit("close");
  }

  open() {
    this.opened = true;
  }

  close() {
    this.opened = false;
  }

  async destroy() {
    if (this.#destroying) return;
    this.#destroying = true;
    this.hide();
    await this.#waitForTransition();
    this.remove();
  }
}
dComponent.define(dNotification);