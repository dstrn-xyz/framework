/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dVirtualList extends dComponent {
  static get tag() {
    return 'd-virtual-list';
  }

  static get props() {
    return {
      itemSize: { type: 'string', default: '52px', attribute: 'item-size' },
      buffer: { type: 'string', default: '600px 0px 600px 0px' },
      threshold: { type: 'number', default: 500 },
      cooldown: { type: 'number', default: 250 },
      scrollParent: { type: 'string', default: '', attribute: 'scroll-parent' }
    };
  }

  #scrollParent = null;
  #isOffscreen = false;
  #cleanupScroll = null;
  #mutatingAnchor = false;
  #setupDone = false;

  #normalizeLength(val, fallback) {
    if (val == null || val === '') return fallback;
    if (typeof val === 'number') return `${val}px`;
    const trimmed = String(val).trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) return `${trimmed}px`;
    return trimmed;
  }

  #normalizeBuffer(buf) {
    if (buf == null || buf === '') return '600px 0px 600px 0px';
    if (typeof buf === 'number') return `${buf}px`;
    const trimmed = String(buf).trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) return `${trimmed}px`;
    return trimmed;
  }

  #isScrollable(el) {
    if (!el || !el.classList) return false;
    if (el.classList.contains('overflow-y-auto') || el.classList.contains('overflow-auto') || el.classList.contains('overflow-y-scroll')) {
      return true;
    }
    const getStyle = (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function')
      ? window.getComputedStyle
      : (typeof getComputedStyle === 'function' ? getComputedStyle : null);
    if (!getStyle) return false;
    const style = getStyle(el) || {};
    const overflowY = style.overflowY || style.overflow;
    return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
  }

  findScrollParent() {
    if (this.scrollParent) {
      const custom = document.querySelector(this.scrollParent);
      if (custom) return custom;
    }
    if (this.#isScrollable(this)) return this;
    let parent = this.parentElement || this.parentNode;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      if (this.#isScrollable(parent)) return parent;
      parent = parent.parentElement || parent.parentNode;
    }
    return null;
  }

  getScrollParent() {
    if (!this.#scrollParent || (this.#scrollParent !== window && !this.#scrollParent.isConnected)) {
      this.#scrollParent = this.findScrollParent();
    }
    return this.#scrollParent;
  }

  observeItem(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || el === this.bottomAnchor || el.hasAttribute('data-no-virtualize') || el.tagName === 'TEMPLATE') {
      return;
    }
    if (!el.style.containIntrinsicSize) {
      const size = this.#normalizeLength(this.itemSize, '52px');
      el.style.containIntrinsicSize = `auto ${size}`;
    }
    if (this.observer) {
      this.observer.observe(el);
    }
  }

  unobserveItem(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || el === this.bottomAnchor) return;
    if (this.observer) {
      this.observer.unobserve(el);
    }
    el.style.contentVisibility = '';
    el.style.containIntrinsicSize = '';
  }

  handleMutationNode(node, isAdded) {
    if (!node || node === this.bottomAnchor || node.nodeType !== Node.ELEMENT_NODE) return false;
    if (isAdded) {
      this.observeItem(node);
      return true;
    }
    this.unobserveItem(node);
    return false;
  }

  isVisible() {
    if (!this.isConnected || this.#isOffscreen) return false;
    if (typeof this.checkVisibility === 'function') {
      return this.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
    }
    if (typeof this.getClientRects === 'function') {
      return this.getClientRects().length > 0;
    }
    if (this.offsetParent !== undefined) {
      return Boolean(this.offsetParent);
    }
    return true;
  }

  triggerReachBottom(distance = 0) {
    if (!this.isVisible()) return;
    const now = Date.now();
    const cooldown = Math.max(0, this.cooldown ?? 250);

    if (this.lastReachBottom && (now - this.lastReachBottom) < cooldown) {
      if (!this.trailingTimer) {
        const remaining = cooldown - (now - this.lastReachBottom);
        this.trailingTimer = this.setTimeout(() => {
          this.trailingTimer = null;
          this.checkBottom();
        }, remaining + 20);
      }
      return;
    }

    this.lastReachBottom = now;
    if (this.trailingTimer) {
      this.clearTimeout(this.trailingTimer);
      this.trailingTimer = null;
    }

    this.emit('reachbottom', { distance, threshold: this.threshold });
  }

  checkBottom() {
    if (!this.isVisible()) return;

    const root = this.getScrollParent();
    const threshold = Math.max(0, this.threshold ?? 500);
    let isNearBottom = false;
    let distance = 0;

    if (root && root !== document.body && root !== document.documentElement) {
      if (root.clientHeight === 0) return;
      distance = root.scrollHeight - root.scrollTop - root.clientHeight;
      isNearBottom = distance <= threshold;
    } else {
      const clientHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
      const scrollHeight = document.documentElement?.scrollHeight || document.body?.scrollHeight || 0;
      if (clientHeight === 0) return;
      const scrollTop = window.scrollY || document.documentElement?.scrollTop || document.body?.scrollTop || 0;
      distance = scrollHeight - scrollTop - clientHeight;
      isNearBottom = distance <= threshold;
    }

    if (!isNearBottom && this.bottomAnchor) {
      const anchorRect = this.bottomAnchor.getBoundingClientRect();
      const viewportBottom = (root && root !== document.body && root !== document.documentElement)
        ? root.getBoundingClientRect().bottom
        : (window.innerHeight || document.documentElement?.clientHeight || 0);
      if (anchorRect.top <= viewportBottom + threshold) {
        isNearBottom = true;
      }
    }

    if (isNearBottom) {
      this.triggerReachBottom(distance);
    }
  }

  setupScrollListener() {
    if (this.#cleanupScroll) {
      this.#cleanupScroll();
      this.#cleanupScroll = null;
    }

    const root = this.getScrollParent();
    const target = root || window;

    const onScroll = () => {
      if (!this.isConnected) return;
      if (this.scrollRaf) return;
      this.scrollRaf = this.requestAnimationFrame(() => {
        this.scrollRaf = null;
        this.checkBottom();
      });
    };

    const unlistenScroll = this.listen(target, 'scroll', onScroll, { passive: true });
    const unlistenResize = this.listen(window, 'resize', onScroll, { passive: true });

    this.#cleanupScroll = () => {
      unlistenScroll();
      unlistenResize();
    };
  }

  setupObserver() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }

    const root = this.getScrollParent();
    const buffer = this.#normalizeBuffer(this.buffer);

    if (typeof IntersectionObserver !== 'undefined') {
      this.observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.target === this || entry.target === this.bottomAnchor) continue;
          const next = entry.isIntersecting ? 'visible' : 'hidden';
          if (entry.target.style.contentVisibility !== next) {
            entry.target.style.contentVisibility = next;
          }
        }
      }, {
        root: (root && root !== document.body && root !== document.documentElement) ? root : null,
        rootMargin: buffer,
        threshold: 0
      });
    }

    for (const child of this.children) {
      this.observeItem(child);
    }
  }

  ensureBottomAnchor() {
    if (!this.bottomAnchor) {
      this.bottomAnchor = document.createElement('div');
      this.bottomAnchor.setAttribute('data-no-virtualize', 'true');
      this.bottomAnchor.style.cssText = 'min-height:1px;height:1px;width:100%;flex-shrink:0;pointer-events:none;opacity:0;';
    }

    const parent = this.bottomAnchor.parentElement || this.bottomAnchor.parentNode;
    const lastChild = this.lastElementChild || (this.children && this.children[this.children.length - 1]);
    if (parent !== this || lastChild !== this.bottomAnchor) {
      this.#mutatingAnchor = true;
      try {
        this.appendChild(this.bottomAnchor);
      } finally {
        this.#mutatingAnchor = false;
      }
      if (this.bottomObserver) {
        this.bottomObserver.unobserve(this.bottomAnchor);
        this.bottomObserver.observe(this.bottomAnchor);
      }
    }
  }

  setupBottomObserver() {
    if (this.bottomObserver) {
      this.bottomObserver.disconnect();
      this.bottomObserver = null;
    }

    this.ensureBottomAnchor();
    if (typeof IntersectionObserver === 'undefined') return;

    const root = this.getScrollParent();
    const threshold = Math.max(0, this.threshold ?? 500);

    this.bottomObserver = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.isIntersecting && this.isVisible()) {
        this.triggerReachBottom();
      }
    }, {
      root: (root && root !== document.body && root !== document.documentElement) ? root : null,
      rootMargin: `0px 0px ${threshold}px 0px`,
      threshold: 0
    });

    if (this.bottomAnchor) {
      this.bottomObserver.observe(this.bottomAnchor);
    }
  }

  setupMutationObserver() {
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }

    if (typeof MutationObserver === 'undefined') return;

    this.mutationObserver = new MutationObserver((mutations) => {
      if (this.#mutatingAnchor) return;
      let hasNewItems = false;
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (this.handleMutationNode(node, true)) hasNewItems = true;
        }
        for (const node of mutation.removedNodes) {
          this.handleMutationNode(node, false);
        }
      }

      this.ensureBottomAnchor();

      if (hasNewItems && this.isVisible()) {
        this.setTimeout(() => this.checkBottom(), 60);
      }
    });

    this.mutationObserver.observe(this, { childList: true });
  }

  onPropChanged(name) {
    if (name === 'itemSize') {
      const size = this.#normalizeLength(this.itemSize, '52px');
      for (const child of this.children) {
        if (child !== this.bottomAnchor && child.nodeType === Node.ELEMENT_NODE) {
          child.style.containIntrinsicSize = `auto ${size}`;
        }
      }
    } else if (name === 'buffer') {
      this.setupObserver();
    } else if (name === 'threshold') {
      this.setupBottomObserver();
    } else if (name === 'scrollParent') {
      this.#scrollParent = null;
      this.setupObserver();
      this.setupBottomObserver();
      this.setupScrollListener();
    }
  }

  offscreen() {
    this.#isOffscreen = true;
  }

  onscreen() {
    this.#isOffscreen = false;
    this.checkBottom();
  }

  setup() {
    if (this.#setupDone) return;
    this.#scrollParent = null;
    this.setupObserver();
    this.setupBottomObserver();
    this.setupScrollListener();
    this.setupMutationObserver();
    this.checkBottom();
    this.#setupDone = true;
  }

  mount() {
    if (!this.style.display) {
      this.style.display = 'block';
    }
    this.setup();
  }

  connected() {
    this.setup();
  }

  destroy() {
    this.#setupDone = false;
    if (this.scrollRaf) {
      this.cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = null;
    }
    if (this.trailingTimer) {
      this.clearTimeout(this.trailingTimer);
      this.trailingTimer = null;
    }
    if (this.#cleanupScroll) {
      this.#cleanupScroll();
      this.#cleanupScroll = null;
    }
    this.#scrollParent = null;

    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.bottomObserver) {
      this.bottomObserver.disconnect();
      this.bottomObserver = null;
    }
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
    for (const child of this.children) {
      if (child !== this.bottomAnchor && child.nodeType === Node.ELEMENT_NODE) {
        child.style.contentVisibility = '';
        child.style.containIntrinsicSize = '';
      }
    }
    if (this.bottomAnchor && (this.bottomAnchor.parentElement === this || this.bottomAnchor.parentNode === this)) {
      this.bottomAnchor.remove();
      this.bottomAnchor = null;
    }
  }
}

dComponent.define(dVirtualList);
