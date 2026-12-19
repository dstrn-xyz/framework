/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

const dMotion = (() => {
  const registry = new Map();
  let events = [];
  let transitioning = false;
  let pressAnim = null;
  let pressBounce = null;
  let pressEl = null;
  let previousMorphElement = null;
  const frameworkEase = 'cubic-bezier(0.22, 1, 0.36, 1)';

  function emitHook(startName, targetName, hook) {
    events.forEach(e => {
      if (e.startName === startName && e.targetName === targetName && e.hook === hook) {
        try { e.callback(); } catch (err) { if (__DF_DEBUG__) console.error(err); }
      }
    });
  }

  function startPressFeedback(trigger) {
    cancelPressFeedback(true);
    pressEl = trigger.firstElementChild;
    if (!pressEl || pressEl.nodeType !== 1) return;

    pressAnim = pressEl.animate([
      { scale: '1' }, { scale: '0.99' }
    ], { duration: 500, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'both' });
  }

  function cancelPressFeedback(instant = false) {
    if (pressAnim) {
      pressAnim.cancel();
      pressAnim = null;
    }
    if (!pressEl) return;
    const el = pressEl;
    pressEl = null;

    if (instant) {
      if (pressBounce) { pressBounce.cancel(); pressBounce = null; }
      return;
    }

    pressBounce = el.animate([
      { scale: '0.99' }, { scale: '1' }
    ], { duration: 250, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' });

    pressBounce.onfinish = () => {
      if (pressBounce) { pressBounce.cancel(); pressBounce = null; }
    };
  }

  function getAnchor(s, t) {
    const sRight = s.left + s.width;
    const tRight = t.left + t.width;
    const sBottom = s.top + s.height;
    const tBottom = t.top + t.height;
    const sMidX = s.left + s.width / 2;
    const tMidX = t.left + t.width / 2;
    const sMidY = s.top + s.height / 2;
    const tMidY = t.top + t.height / 2;

    let x = '50%';
    if (Math.abs(s.left - t.left) < 3 && Math.abs(sRight - tRight) >= 3) {
      x = '0%';
    } else if (Math.abs(sRight - tRight) < 3 && Math.abs(s.left - t.left) >= 3) {
      x = '100%';
    } else if (Math.abs(sMidX - tMidX) < 3) {
      x = '50%';
    } else {
      x = '0%';
    }

    let y = '0%';
    if (Math.abs(s.top - t.top) < 3 && Math.abs(sBottom - tBottom) >= 3) {
      y = '0%';
    } else if (Math.abs(sBottom - tBottom) < 3 && Math.abs(s.top - t.top) >= 3) {
      y = '100%';
    } else if (Math.abs(sMidY - tMidY) < 3) {
      y = '50%';
    } else {
      y = '0%';
    }

    return `${x} ${y}`;
  }

  const motionApi = {
    listen(startName, targetName, callback, hook = 'before') {
      events.push({ startName, targetName, callback, hook });
    },

    unlisten(startName, targetName, callback, hook = 'before') {
      events = events.filter(e =>
        !(e.startName === startName && e.targetName === targetName && e.callback === callback && e.hook === hook)
      );
    },

    init() {
      let longPressTimer;
      let longPressTrigger = null;
      let startX = 0, startY = 0;

      const isInteractive = (el, trigger) => {
        const hit = el.closest('button, a, canvas, input, textarea, select, summary, details, label, [d-no-morph], [contenteditable="true"], d-button, d-checkbox, d-color-picker, d-combobox, d-context-menu, d-dropdown, d-hold-button, d-icon-button, d-image-input, d-key[editable], d-otp, d-popover, d-radiobutton, d-slider, d-text-input, d-toggle');
        if (!hit) return false;
        if (hit === trigger) return false;
        if (hit === trigger.firstElementChild && hit.tagName !== 'A' && !hit.hasAttribute('d-no-morph')) return false;
        return true;
      };

      const cancelPress = () => {
        clearTimeout(longPressTimer);
        longPressTrigger = null;
        cancelPressFeedback();
      };

      document.addEventListener('click', (e) => {
        const trigger = e.target.closest('d-morph[d-action]');
        if (!trigger || !trigger.getAttribute('d-action').includes('click')) return;
        if (isInteractive(e.target, trigger)) return;
        const targetName = trigger.getAttribute('d-to');
        if (targetName) this.transition(trigger.getAttribute('name'), targetName, trigger);
      });

      document.addEventListener('click', (e) => {
        for (const [name, ref] of registry.entries()) {
          const morph = ref && typeof ref.deref === 'function' ? ref.deref() : ref;
          if (!morph || !morph.isConnected) {
            registry.delete(name);
            continue;
          }
          const action = morph.getAttribute('d-action');
          if (!action || !action.includes('click-out')) continue;
          if (morph.style.display === 'none') continue;

          if (!morph.contains(e.target)) {
            if (isInteractive(e.target, morph)) continue;

            const targetName = morph.getAttribute('d-to');
            const startName = morph.getAttribute('name');

            if (targetName && startName) {
              const targetMorph = this.get(targetName);
              if (targetMorph && targetMorph.contains(e.target)) continue;

              this.transition(startName, targetName, morph);
            }
          }
        }
      });

      document.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const trigger = e.target.closest('d-morph[d-action]');
        if (!trigger) return;
        const action = trigger.getAttribute('d-action');
        if (!action.includes('long-press') && !action.includes('click')) return;
        if (isInteractive(e.target, trigger)) return;

        startX = e.clientX;
        startY = e.clientY;
        startPressFeedback(trigger);

        if (action.includes('long-press')) {
          longPressTrigger = trigger;
          longPressTimer = setTimeout(() => {
            const targetName = longPressTrigger.getAttribute('d-to');
            if (targetName) this.transition(longPressTrigger.getAttribute('name'), targetName, longPressTrigger);
            longPressTrigger = null;
          }, 500);
        }
      });

      document.addEventListener('pointermove', (e) => {
        if (longPressTrigger || pressEl) {
          if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) {
            cancelPress();
          }
        }
      });

      document.addEventListener('pointerup', cancelPress);
      document.addEventListener('pointercancel', cancelPress);
    },

    register(name, instance) {
      registry.set(name, new WeakRef(instance));
    },

    unregister(name) {
      registry.delete(name);
    },

    get(name) {
      const ref = registry.get(name);
      if (!ref) return null;
      const el = typeof ref.deref === 'function' ? ref.deref() : ref;
      if (!el || !el.isConnected) {
        registry.delete(name);
        return null;
      }
      return el;
    },

    getPrevious() {
      return previousMorphElement;
    },

    async transition(startName, targetName, triggerNode) {
      if (transitioning) return;

      const startMorph = this.get(startName);
      const targetMorph = this.get(targetName);
      if (!startMorph || !targetMorph || startMorph === targetMorph) return;

      const startEl = startMorph.firstElementChild;
      if (!startEl) {
        startMorph.hide();
        targetMorph.show();
        return;
      }

      transitioning = true;
      let morphGroup = null;
      let flowAnim = null;
      let sharedParent = null;
      let savedParentPos = null;
      let savedStartWidth, savedStartHeight, savedStartMinWidth, savedStartMinHeight, savedStartMaxWidth, savedStartMaxHeight;
      let savedStartPaddingTop, savedStartPaddingBottom, savedStartPaddingLeft, savedStartPaddingRight, savedStartMarginTop, savedStartMarginBottom;
      let savedStartMarginLeft, savedStartMarginRight, savedStartBorderTopWidth, savedStartBorderBottomWidth, savedStartBorderLeftWidth, savedStartBorderRightWidth;
      let savedStartOverflow, savedStartBoxSizing, savedStartContain, savedStartVisibility, savedStartOpacity, savedStartTransform, savedStartScale;
      let savedTargetWidth, savedTargetHeight, savedTargetMinWidth, savedTargetMinHeight, savedTargetMaxWidth, savedTargetMaxHeight;
      let savedTargetPaddingTop, savedTargetPaddingBottom, savedTargetPaddingLeft, savedTargetPaddingRight, savedTargetMarginTop, savedTargetMarginBottom;
      let savedTargetMarginLeft, savedTargetMarginRight, savedTargetBorderTopWidth, savedTargetBorderBottomWidth, savedTargetBorderLeftWidth, savedTargetBorderRightWidth;
      let savedTargetOverflow, savedTargetBoxSizing, savedTargetContain, savedTargetVisibility, savedTargetOpacity, savedTargetTransform, savedTargetScale, prevTargetTransition;
      try {
        emitHook(startName, targetName, 'before');

        if (pressAnim || pressEl) cancelPressFeedback(true);
        if (pressBounce) { pressBounce.cancel(); pressBounce = null; }
    if (triggerNode) {
      const el = triggerNode.firstElementChild || triggerNode;
      el.style.transform = '';
      el.style.scale = '';
    }
    if (startEl) {
      startEl.style.transform = '';
      startEl.style.scale = '';
    }

    const decodeList = [];
    const imgs = targetMorph.querySelectorAll('img');
    if (imgs.length > 0) {
      imgs.forEach(img => {
        if (img.complete && img.naturalWidth > 0) return;
        if (typeof img.decode === 'function') decodeList.push(img.decode().catch(() => {}));
      });
      if (decodeList.length > 0) {
        await Promise.race([
          Promise.all(decodeList),
          new Promise(r => setTimeout(r, 120))
        ]);
      }
    }

    sharedParent = (startMorph.parentElement && startMorph.parentElement === targetMorph.parentElement && startMorph.parentElement !== document.body)
      ? startMorph.parentElement
      : null;

    let borderLeft = 0;
    let borderTop = 0;
    if (sharedParent) {
      const parentStyle = getComputedStyle(sharedParent);
      borderLeft = parseFloat(parentStyle.borderLeftWidth) || 0;
      borderTop = parseFloat(parentStyle.borderTopWidth) || 0;
    }

    const getParentOffsets = () => {
      if (!sharedParent) return { left: 0, top: 0 };
      const bcr = sharedParent.getBoundingClientRect();
      return {
        left: bcr.left + borderLeft - sharedParent.scrollLeft,
        top: bcr.top + borderTop - sharedParent.scrollTop
      };
    };

    const startComputed = getComputedStyle(startMorph);
    const startRadius = startComputed.borderRadius;

    const _sr = startMorph.getBoundingClientRect();
    const startRect = {
      left: _sr.left,
      top: _sr.top,
      width: _sr.width,
      height: _sr.height
    };

    const startViewClip = startComputed.clipPath;
    const hasStartClip = !sharedParent && startViewClip && startViewClip !== 'none';
    let startViewRect;
    if (hasStartClip) {
      const _svr = startMorph.getBoundingClientRect();
      startViewRect = {
        left: _svr.left,
        top: _svr.top,
        width: _svr.width,
        height: _svr.height
      };
    }

    const startIsAbs = startComputed.position === 'absolute' || startComputed.position === 'fixed';

    const savedStartDisplay = startMorph.style.display;
    savedStartWidth = startMorph.style.width;
    savedStartHeight = startMorph.style.height;
    savedStartMinWidth = startMorph.style.minWidth;
    savedStartMinHeight = startMorph.style.minHeight;
    savedStartMaxWidth = startMorph.style.maxWidth;
    savedStartMaxHeight = startMorph.style.maxHeight;
    savedStartPaddingTop = startMorph.style.paddingTop;
    savedStartPaddingBottom = startMorph.style.paddingBottom;
    savedStartPaddingLeft = startMorph.style.paddingLeft;
    savedStartPaddingRight = startMorph.style.paddingRight;
    savedStartMarginTop = startMorph.style.marginTop;
    savedStartMarginBottom = startMorph.style.marginBottom;
    savedStartMarginLeft = startMorph.style.marginLeft;
    savedStartMarginRight = startMorph.style.marginRight;
    savedStartBorderTopWidth = startMorph.style.borderTopWidth;
    savedStartBorderBottomWidth = startMorph.style.borderBottomWidth;
    savedStartBorderLeftWidth = startMorph.style.borderLeftWidth;
    savedStartBorderRightWidth = startMorph.style.borderRightWidth;
    savedStartOverflow = startMorph.style.overflow;
    savedStartBoxSizing = startMorph.style.boxSizing;
    savedStartContain = startMorph.style.contain;
    savedStartVisibility = startMorph.style.visibility;
    savedStartOpacity = startMorph.style.opacity;
    savedStartTransform = startMorph.style.transform;
    savedStartScale = startMorph.style.scale;

    savedTargetWidth = targetMorph.style.width;
    savedTargetHeight = targetMorph.style.height;
    savedTargetMinWidth = targetMorph.style.minWidth;
    savedTargetMinHeight = targetMorph.style.minHeight;
    savedTargetMaxWidth = targetMorph.style.maxWidth;
    savedTargetMaxHeight = targetMorph.style.maxHeight;
    savedTargetPaddingTop = targetMorph.style.paddingTop;
    savedTargetPaddingBottom = targetMorph.style.paddingBottom;
    savedTargetPaddingLeft = targetMorph.style.paddingLeft;
    savedTargetPaddingRight = targetMorph.style.paddingRight;
    savedTargetMarginTop = targetMorph.style.marginTop;
    savedTargetMarginBottom = targetMorph.style.marginBottom;
    savedTargetMarginLeft = targetMorph.style.marginLeft;
    savedTargetMarginRight = targetMorph.style.marginRight;
    savedTargetBorderTopWidth = targetMorph.style.borderTopWidth;
    savedTargetBorderBottomWidth = targetMorph.style.borderBottomWidth;
    savedTargetBorderLeftWidth = targetMorph.style.borderLeftWidth;
    savedTargetBorderRightWidth = targetMorph.style.borderRightWidth;
    savedTargetOverflow = targetMorph.style.overflow;
    savedTargetBoxSizing = targetMorph.style.boxSizing;
    savedTargetContain = targetMorph.style.contain;
    savedTargetVisibility = targetMorph.style.visibility;
    savedTargetOpacity = targetMorph.style.opacity;
    savedTargetTransform = targetMorph.style.transform;
    savedTargetScale = targetMorph.style.scale;
    prevTargetTransition = targetMorph.style.transition;

    startMorph.style.display = 'none';
    targetMorph.show();
    targetMorph.style.visibility = 'hidden';

    const _tr = targetMorph.getBoundingClientRect();
    const targetComputed = getComputedStyle(targetMorph);
    const targetIsAbs = targetComputed.position === 'absolute' || targetComputed.position === 'fixed';
    const isFlow = !startIsAbs && !targetIsAbs;

    if (sharedParent && !isFlow) {
      const parentStyle = getComputedStyle(sharedParent);
      if (parentStyle.position === 'static') {
        savedParentPos = sharedParent.style.position;
        sharedParent.style.position = 'relative';
      }
    }

    const targetRect = {
      left: _tr.left,
      top: _tr.top,
      width: _tr.width,
      height: _tr.height
    };
    const targetRadius = targetComputed.borderRadius;
    const targetShadow = targetComputed.boxShadow;

    targetMorph.hide();
    targetMorph.style.visibility = savedTargetVisibility;
    startMorph.style.display = savedStartDisplay;

    previousMorphElement = startMorph;

    const dx = targetRect.left - startRect.left;
    const dy = targetRect.top - startRect.top;
    const distance = Math.hypot(dx, dy);

    const triggerDur = triggerNode ? Number(triggerNode.getAttribute('d-duration')) : NaN;
    const durationAttr = triggerDur > 0 ? triggerDur : Number(startMorph.getAttribute('d-duration'));
    const duration = durationAttr > 0 ? durationAttr : Math.min(650, Math.max(380, distance * 0.5 + 200));
    const anchor = getAnchor(startRect, targetRect);
    const isDegenerate = startRect.width <= 0 || startRect.height <= 0 || targetRect.width <= 0 || targetRect.height <= 0;
    const startRel = { x: startRect.left - targetRect.left, y: startRect.top - targetRect.top };
    const opening = targetRect.width * targetRect.height >= startRect.width * startRect.height;
    const anchorX = anchor.split(' ')[0];
    const edgeAnchored = anchorX === '0%' || anchorX === '100%';
    const ratioW = startRect.width / targetRect.width;
    const ratioH = startRect.height / targetRect.height;
    const s0 = edgeAnchored ? (opening ? Math.min(ratioW, ratioH) : Math.min(Math.max(ratioW, ratioH), 2.5)) : (opening ? 0.4 : 2.5);
    const anchorParts = anchor.split(' ');
    const anchorStartLocal = { x: startRect.width * parseFloat(anchorParts[0]) / 100, y: startRect.height * parseFloat(anchorParts[1]) / 100 };
    const anchorTargetLocal = { x: targetRect.width * parseFloat(anchorParts[0]) / 100, y: targetRect.height * parseFloat(anchorParts[1]) / 100 };
    const tuckVec = { x: startRel.x + anchorStartLocal.x - anchorTargetLocal.x, y: startRel.y + anchorStartLocal.y - anchorTargetLocal.y };

    if (!isDegenerate) {

    flowAnim = null;
    if (isFlow) {
      startMorph.style.setProperty('opacity', '0', 'important');
      startMorph.style.boxSizing = 'border-box';
      startMorph.style.overflow = 'hidden';
      startMorph.style.contain = 'size layout';
      startMorph.style.minWidth = '0px';
      startMorph.style.minHeight = '0px';
      startMorph.style.maxWidth = 'none';
      startMorph.style.maxHeight = 'none';

      const flowKF0 = {};
      const flowKF1 = {};
      if (Math.abs(startRect.width - targetRect.width) > 0.05) {
        flowKF0.width = `${startRect.width}px`;
        flowKF1.width = `${targetRect.width}px`;
      }
      if (Math.abs(startRect.height - targetRect.height) > 0.05) {
        flowKF0.height = `${startRect.height}px`;
        flowKF1.height = `${targetRect.height}px`;
      }

      const boxProps = [
        'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight',
        'marginTop', 'marginBottom', 'marginLeft', 'marginRight',
        'borderTopWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderRightWidth'
      ];
      for (const p of boxProps) {
        const sVal = startComputed[p];
        const tVal = targetComputed[p];
        if (sVal !== tVal && sVal !== undefined && tVal !== undefined) {
          flowKF0[p] = sVal;
          flowKF1[p] = tVal;
        }
      }

      if (Object.keys(flowKF0).length > 0) {
        flowAnim = startMorph.animate([flowKF0, flowKF1], {
          duration,
          easing: frameworkEase,
          fill: 'both'
        });
      }
    } else {
      startMorph.hide();
    }

    const flightOffsets = sharedParent ? getParentOffsets() : { left: 0, top: 0 };
    const groupLeft = sharedParent && !isFlow ? targetRect.left - flightOffsets.left : targetRect.left;
    const groupTop = sharedParent && !isFlow ? targetRect.top - flightOffsets.top : targetRect.top;
    const fontProps = ['fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textTransform', 'fontFeatureSettings', 'fontVariationSettings', 'color'];
    const copyFontProps = (el, computed) => fontProps.forEach(p => { el.style[p] = computed[p]; });

    morphGroup = document.createElement('div');
    morphGroup.setAttribute('d-morph-proxy', '');
    Object.assign(morphGroup.style, {
      position: sharedParent && !isFlow ? 'absolute' : 'fixed',
      left: `${groupLeft}px`,
      top: `${groupTop}px`,
      width: `${targetRect.width}px`,
      height: `${targetRect.height}px`,
      boxSizing: 'border-box',
      margin: '0',
      zIndex: 9999,
      pointerEvents: 'none',
      isolation: 'isolate'
    });
    copyFontProps(morphGroup, targetComputed);

    const sanitizeProxy = (clone) => {
      clone.setAttribute('d-morph-proxy', '');
      if (clone.tagName === 'D-MORPH') {
        clone.removeAttribute('d-visible');
      }
      const morphs = clone.querySelectorAll('d-morph');
      if (morphs.length > 0) {
        morphs.forEach(m => {
          m.setAttribute('d-morph-proxy', '');
          m.removeAttribute('d-visible');
        });
      }
      const inputs = clone.querySelectorAll('input, select, textarea, button');
      if (inputs.length > 0) {
        inputs.forEach(el => {
          el.setAttribute('tabindex', '-1');
          el.setAttribute('disabled', '');
        });
      }
    };

    let shadowEl = null;
    if (targetShadow && targetShadow !== 'none') {
      shadowEl = document.createElement('div');
      shadowEl.setAttribute('d-morph-shadow', '');
      Object.assign(shadowEl.style, {
        position: 'absolute',
        left: '0px',
        top: '0px',
        width: `${targetRect.width}px`,
        height: `${targetRect.height}px`,
        boxShadow: targetShadow,
        borderRadius: targetRadius,
        backgroundColor: 'transparent',
        pointerEvents: 'none',
        willChange: 'transform',
        transformOrigin: `${anchorTargetLocal.x}px ${anchorTargetLocal.y}px`
      });
      morphGroup.appendChild(shadowEl);
    }

    const clipLayer = document.createElement('div');
    clipLayer.setAttribute('d-morph-clip', '');
    Object.assign(clipLayer.style, {
      position: 'absolute',
      left: '0px',
      top: '0px',
      width: `${targetRect.width}px`,
      height: `${targetRect.height}px`,
      boxSizing: 'border-box',
      margin: '0',
      backgroundColor: targetComputed.clipPath && targetComputed.clipPath !== 'none' ? 'transparent' : targetComputed.backgroundColor,
      pointerEvents: 'none',
      isolation: 'isolate',
      willChange: 'clip-path'
    });
    morphGroup.appendChild(clipLayer);

    const surfaceOld = startMorph.cloneNode(true);
    const contentNew = targetMorph.cloneNode(true);
    sanitizeProxy(surfaceOld);
    sanitizeProxy(contentNew);

    const contentWrap = document.createElement('div');
    contentWrap.setAttribute('d-morph-content', '');
    Object.assign(contentWrap.style, {
      position: 'absolute',
      left: '0px',
      top: '0px',
      width: `${targetRect.width}px`,
      height: `${targetRect.height}px`,
      pointerEvents: 'none',
      willChange: 'transform'
    });

    const copyState = (src, dest) => {
      const srcInputs = src.querySelectorAll('input, select, textarea');
      if (srcInputs.length > 0) {
        const destInputs = dest.querySelectorAll('input, select, textarea');
        srcInputs.forEach((input, i) => {
          if (!destInputs[i]) return;
          if (input.type === 'checkbox' || input.type === 'radio') {
            destInputs[i].checked = input.checked;
          } else {
            destInputs[i].value = input.value;
          }
        });
      }
      const srcCanvases = src.querySelectorAll('canvas');
      if (srcCanvases.length > 0) {
        const destCanvases = dest.querySelectorAll('canvas');
        srcCanvases.forEach((c, idx) => {
          const destC = destCanvases[idx];
          if (!destC) return;
          destC.width = c.width;
          destC.height = c.height;
          destC.style.width = `${c.offsetWidth || c.width}px`;
          destC.style.height = `${c.offsetHeight || c.height}px`;
          try {
            const ctx = destC.getContext('2d');
            if (ctx) ctx.drawImage(c, 0, 0);
          } catch (e) { }
        });
      }
    };

    copyState(startMorph, surfaceOld);
    copyState(targetMorph, contentNew);

    Object.assign(surfaceOld.style, {
      boxSizing: 'border-box',
      transition: 'none',
      display: startComputed.display === 'none' ? 'block' : startComputed.display,
      visibility: '',
      opacity: '1',
      pointerEvents: 'none',
      isolation: 'isolate',
      willChange: 'opacity, filter'
    });
    surfaceOld.style.transform = '';
    surfaceOld.style.scale = '';
    surfaceOld.style.setProperty('width', `${startRect.width}px`, 'important');
    surfaceOld.style.setProperty('height', `${startRect.height}px`, 'important');
    surfaceOld.style.setProperty('position', 'absolute', 'important');
    surfaceOld.style.setProperty('top', `${startRel.y}px`, 'important');
    surfaceOld.style.setProperty('left', `${startRel.x}px`, 'important');
    surfaceOld.style.setProperty('margin', '0px', 'important');
    surfaceOld.style.setProperty('box-sizing', 'border-box', 'important');
    copyFontProps(surfaceOld, startComputed);

    Object.assign(contentNew.style, {
      boxSizing: 'border-box',
      transition: 'none',
      display: targetComputed.display === 'none' ? 'block' : targetComputed.display,
      visibility: '',
      opacity: '1',
      pointerEvents: 'none',
      isolation: 'isolate',
      willChange: 'transform, opacity, filter',
      transformOrigin: anchor
    });
    contentNew.style.transform = '';
    contentNew.style.scale = '';
    contentNew.style.setProperty('width', `${targetRect.width}px`, 'important');
    contentNew.style.setProperty('height', `${targetRect.height}px`, 'important');
    contentNew.style.setProperty('position', 'absolute', 'important');
    contentNew.style.setProperty('top', '0px', 'important');
    contentNew.style.setProperty('left', '0px', 'important');
    contentNew.style.setProperty('margin', '0px', 'important');
    contentNew.style.setProperty('box-sizing', 'border-box', 'important');
    copyFontProps(contentNew, targetComputed);

    clipLayer.appendChild(surfaceOld);
    clipLayer.appendChild(contentWrap);
    contentWrap.appendChild(contentNew);

    if (hasStartClip && !sharedParent) {
      const clipWrapper = document.createElement('div');
      clipWrapper.className = 'd-morph-clip-wrapper';
      clipWrapper.setAttribute('d-morph-proxy', '');
      Object.assign(clipWrapper.style, {
        position: 'fixed',
        left: `${startViewRect.left}px`, top: `${startViewRect.top}px`,
        width: `${startViewRect.width}px`, height: `${startViewRect.height}px`,
        clipPath: startViewClip,
        zIndex: 9999, pointerEvents: 'none',
        transform: 'translate(0px, 0px)',
        willChange: 'transform'
      });
      morphGroup.style.position = 'absolute';
      morphGroup.style.left = `${targetRect.left - startViewRect.left}px`;
      morphGroup.style.top = `${targetRect.top - startViewRect.top}px`;
      clipWrapper.appendChild(morphGroup);
      document.body.appendChild(clipWrapper);
    } else if (isFlow) {
      morphGroup.style.position = 'fixed';
      morphGroup.style.left = `${targetRect.left}px`;
      morphGroup.style.top = `${targetRect.top}px`;
      document.body.appendChild(morphGroup);
    } else if (sharedParent) {
      sharedParent.appendChild(morphGroup);
    } else {
      document.body.appendChild(morphGroup);
    }

    const promises = [];
    const trackAnim = (anim) => { if (anim && anim.finished) promises.push(anim.finished); };

    if (shadowEl) {
      trackAnim(shadowEl.animate([
        { transform: `translate(${tuckVec.x}px, ${tuckVec.y}px) scale(${startRect.width / targetRect.width}, ${startRect.height / targetRect.height})` },
        { transform: 'translate(0px, 0px) scale(1, 1)' }
      ], { duration, easing: frameworkEase, fill: 'both' }));
    }

    const insetTop = startRel.y;
    const insetLeft = startRel.x;
    const insetRight = targetRect.width - (startRel.x + startRect.width);
    const insetBottom = targetRect.height - (startRel.y + startRect.height);
    trackAnim(clipLayer.animate([
      { clipPath: `inset(${insetTop}px ${insetRight}px ${insetBottom}px ${insetLeft}px round ${startRadius || '0px'})` },
      { clipPath: `inset(0px 0px 0px 0px round ${targetRadius || '0px'})` }
    ], { duration, easing: frameworkEase, fill: 'both' }));

    trackAnim(surfaceOld.animate([
      { opacity: '1', filter: 'blur(0px)' },
      { opacity: '0', filter: 'blur(8px)' }
    ], { duration, easing: frameworkEase, fill: 'both' }));

    if (tuckVec.x !== 0 || tuckVec.y !== 0) {
      trackAnim(contentWrap.animate([
        { transform: `translate(${tuckVec.x}px, ${tuckVec.y}px)` },
        { transform: 'translate(0px, 0px)' }
      ], { duration, easing: frameworkEase, fill: 'both' }));
    }

    trackAnim(contentNew.animate([
      { transform: `scale(${s0})` },
      { transform: 'scale(1)' }
    ], { duration, easing: frameworkEase, fill: 'both' }));

    trackAnim(contentNew.animate([
      { opacity: '0', filter: 'blur(8px)' },
      { opacity: '1', filter: 'blur(0px)' }
    ], { duration, easing: frameworkEase, fill: 'both' }));

    if (flowAnim) trackAnim(flowAnim);

    await Promise.all(promises);
    }
    } finally {
      transitioning = false;
      if (flowAnim) flowAnim.cancel();

      if (savedStartWidth !== undefined) {
        startMorph.style.width = savedStartWidth;
        startMorph.style.height = savedStartHeight;
        startMorph.style.minWidth = savedStartMinWidth;
        startMorph.style.minHeight = savedStartMinHeight;
        startMorph.style.maxWidth = savedStartMaxWidth;
        startMorph.style.maxHeight = savedStartMaxHeight;
        startMorph.style.paddingTop = savedStartPaddingTop;
        startMorph.style.paddingBottom = savedStartPaddingBottom;
        startMorph.style.paddingLeft = savedStartPaddingLeft;
        startMorph.style.paddingRight = savedStartPaddingRight;
        startMorph.style.marginTop = savedStartMarginTop;
        startMorph.style.marginBottom = savedStartMarginBottom;
        startMorph.style.marginLeft = savedStartMarginLeft;
        startMorph.style.marginRight = savedStartMarginRight;
        startMorph.style.borderTopWidth = savedStartBorderTopWidth;
        startMorph.style.borderBottomWidth = savedStartBorderBottomWidth;
        startMorph.style.borderLeftWidth = savedStartBorderLeftWidth;
        startMorph.style.borderRightWidth = savedStartBorderRightWidth;
        startMorph.style.overflow = savedStartOverflow;
        startMorph.style.boxSizing = savedStartBoxSizing;
        startMorph.style.contain = savedStartContain;
        startMorph.style.visibility = savedStartVisibility;
        startMorph.style.opacity = savedStartOpacity;
        startMorph.style.transform = savedStartTransform;
        startMorph.style.scale = savedStartScale;
        startMorph.hide();
      }

      if (savedTargetWidth !== undefined) {
        targetMorph.style.width = savedTargetWidth;
        targetMorph.style.height = savedTargetHeight;
        targetMorph.style.minWidth = savedTargetMinWidth;
        targetMorph.style.minHeight = savedTargetMinHeight;
        targetMorph.style.maxWidth = savedTargetMaxWidth;
        targetMorph.style.maxHeight = savedTargetMaxHeight;
        targetMorph.style.paddingTop = savedTargetPaddingTop;
        targetMorph.style.paddingBottom = savedTargetPaddingBottom;
        targetMorph.style.paddingLeft = savedTargetPaddingLeft;
        targetMorph.style.paddingRight = savedTargetPaddingRight;
        targetMorph.style.marginTop = savedTargetMarginTop;
        targetMorph.style.marginBottom = savedTargetMarginBottom;
        targetMorph.style.marginLeft = savedTargetMarginLeft;
        targetMorph.style.marginRight = savedTargetMarginRight;
        targetMorph.style.borderTopWidth = savedTargetBorderTopWidth;
        targetMorph.style.borderBottomWidth = savedTargetBorderBottomWidth;
        targetMorph.style.borderLeftWidth = savedTargetBorderLeftWidth;
        targetMorph.style.borderRightWidth = savedTargetBorderRightWidth;
        targetMorph.style.overflow = savedTargetOverflow;
        targetMorph.style.boxSizing = savedTargetBoxSizing;
        targetMorph.style.contain = savedTargetContain;
        targetMorph.style.visibility = savedTargetVisibility;
        targetMorph.style.opacity = savedTargetOpacity;
        targetMorph.style.transform = savedTargetTransform;
        targetMorph.style.scale = savedTargetScale;
        targetMorph.style.transition = 'none';
        targetMorph.show();
        targetMorph.style.transition = prevTargetTransition;
      }

      if (morphGroup) {
        if (morphGroup.parentElement && morphGroup.parentElement.classList && morphGroup.parentElement.classList.contains('d-morph-clip-wrapper')) {
          morphGroup.parentElement.remove();
        } else if (morphGroup.remove) {
          morphGroup.remove();
        } else if (morphGroup.parentNode) {
          morphGroup.parentNode.removeChild(morphGroup);
        }
      }

      if (sharedParent && savedParentPos !== null) {
        sharedParent.style.position = savedParentPos;
      }

      emitHook(startName, targetName, 'after');
    }
  }
  };
  return motionApi;
})();

dMotion.init();
window.dMotion = dMotion;

class DMorph extends dComponent {
  static get tag() { return 'd-morph'; }

  connectedCallback() {
    super.connectedCallback();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
  }

  mount() {
    const name = this.getAttribute('name');
    if (name) dMotion.register(name, this);
    if (!this.hasAttribute('d-visible')) this.hide();
  }

  connected() {
    const name = this.getAttribute('name');
    if (name) dMotion.register(name, this);
  }

  destroy() {
    const name = this.getAttribute('name');
    if (name) dMotion.unregister(name);
  }

  show() {
    this.setAttribute('d-visible', '');
    this.style.display = '';
    this.style.pointerEvents = '';
  }

  hide() {
    this.removeAttribute('d-visible');
    this.style.display = 'none';
    this.style.pointerEvents = 'none';
  }
}

dComponent.define(DMorph);
