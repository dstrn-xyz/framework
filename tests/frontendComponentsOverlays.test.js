/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupDomEnvironment, mountComponent } from './_dom.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dComponentCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dComponent.js'), 'utf8');
const dModalCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dModal.js'), 'utf8');
const dSheetCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dSheet.js'), 'utf8');
const dDrawerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dDrawer.js'), 'utf8');
const dDropdownCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dDropdown.js'), 'utf8');
const dContextMenuCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dContextMenu.js'), 'utf8');
const dNotificationCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dNotification.js'), 'utf8');
const dPopoverCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dPopover.js'), 'utf8');
const dKeyCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dKey.js'), 'utf8');
const dTooltipCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dTooltip.js'), 'utf8');
const dMenubarCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dMenubar.js'), 'utf8');
const dSidebarCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dSidebar.js'), 'utf8');
const dHamburgerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dHamburger.js'), 'utf8');
const utilsCode = fs.readFileSync(path.join(__dirname, '../core/js/utils.js'), 'utf8');
const dModalCss = fs.readFileSync(path.join(__dirname, '../core/css/components/dModal.css'), 'utf8');
const dNotificationCss = fs.readFileSync(path.join(__dirname, '../core/css/components/dNotification.css'), 'utf8');
const dDrawerCss = fs.readFileSync(path.join(__dirname, '../core/css/components/dDrawer.css'), 'utf8');
const dPopoverCss = fs.readFileSync(path.join(__dirname, '../core/css/components/dPopover.css'), 'utf8');
const dSheetCss = fs.readFileSync(path.join(__dirname, '../core/css/components/dSheet.css'), 'utf8');
const dMorphCss = fs.readFileSync(path.join(__dirname, '../core/css/components/dMorph.css'), 'utf8');

describe('frontend overlay components', () => {
  let teardownDom;

  beforeEach(() => {
    teardownDom = setupDomEnvironment();
    new Function(dComponentCode + '\nglobalThis.dComponent = dComponent;')();
    new Function(dModalCode)();
    new Function(dSheetCode)();
    new Function(dDrawerCode)();
    new Function(dDropdownCode)();
    new Function(dContextMenuCode)();
    new Function(dNotificationCode)();
    new Function(dPopoverCode)();
    new Function(dKeyCode)();
    new Function(dTooltipCode)();
    new Function(dMenubarCode)();
    new Function(dSidebarCode)();
    new Function(dHamburgerCode)();
    new Function(utilsCode)();
  });

  afterEach(() => {
    if (teardownDom) teardownDom();
  });

  const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const dragEvent = (type, clientY, timeStamp) => Object.assign(new Event(type, { bubbles: true }), { clientY, timeStamp, isPrimary: true, pointerId: 1 });
  const createSheet = async ({ persistent = false, children = [] } = {}) => {
    const SheetCtor = customElements.get('d-sheet');
    assert.ok(SheetCtor);
    const sheet = new SheetCtor();
    if (persistent) sheet.setAttribute('persistent', '');
    for (const child of children) sheet.appendChild(child);
    await mountComponent(sheet);
    return sheet;
  };

  it('dModal opens, closes, and wraps contents', async () => {
    const ModalCtor = customElements.get('d-modal');
    assert.ok(ModalCtor);

    const modal = new ModalCtor();
    const content = document.createElement('div');
    content.textContent = 'modal body';
    modal.appendChild(content);

    await mountComponent(modal);

    assert.equal(modal.isOpened, false);
    assert.ok(modal.querySelector('.d-modal-wrapper'));

    modal.open();
    assert.equal(modal.isOpened, true);
    assert.ok(modal.classList.contains('open'));

    let closeEmitted = false;
    modal.addEventListener('close', () => { closeEmitted = true; });
    modal.close();
    assert.equal(modal.isOpened, false);
    modal.open();
    assert.equal(modal.isOpened, true);
    await new Promise(r => setTimeout(r, 200));
    assert.equal(closeEmitted, false);
  });

  it('overlay css scales durations for coarse pointers and hides unshown morphs', () => {
    const modalStart = dModalCss.indexOf('@media (pointer: coarse)');
    assert.ok(modalStart > -1);
    const modalCoarse = dModalCss.slice(modalStart);
    assert.match(modalCoarse, /d-modal\s*\{[^}]*transition-duration:\s*0\.34s;/);
    assert.match(modalCoarse, /d-modal\.open \.d-modal-wrapper\s*\{[^}]*animation-duration:\s*0\.42s;/);
    assert.match(modalCoarse, /d-modal\.closing \.d-modal-wrapper\s*\{[^}]*animation-duration:\s*0\.28s;/);

    const popoverStart = dPopoverCss.indexOf('@media (pointer: coarse)');
    assert.ok(popoverStart > -1);
    const popoverCoarse = dPopoverCss.slice(popoverStart);
    assert.match(popoverCoarse, /d-popover \.d-popover-portal\s*\{[^}]*transition-duration:\s*0\.31s;/);
    assert.match(popoverCoarse, /d-popover \.d-popover-surface\s*\{[^}]*transition-duration:\s*0\.34s;/);
    assert.match(popoverCoarse, /d-popover \.d-popover-portal\.open \.d-popover-surface,\s*d-popover \.d-popover-portal:popover-open \.d-popover-surface\s*\{[^}]*animation-duration:\s*0\.34s;/);
    assert.match(popoverCoarse, /d-popover \.d-popover-portal\.closing \.d-popover-surface\s*\{[^}]*animation-duration:\s*0\.21s;/);

    const sheetStart = dSheetCss.indexOf('@media (pointer: coarse)');
    assert.ok(sheetStart > -1);
    const sheetCoarse = dSheetCss.slice(sheetStart);
    assert.match(sheetCoarse, /d-sheet \.d-sheet-panel\s*\{[^}]*transition-duration:\s*0\.42s;/);
    assert.match(sheetCoarse, /d-sheet \.d-sheet-backdrop\s*\{[^}]*transition-duration:\s*0\.42s;/);

    assert.ok(dMorphCss.includes('d-morph:not([d-visible]):not([d-morph-proxy]) {\n  display: none;\n}'), 'expected d-morph hidden rule');
  });

  it('dSheet css panel overflows visibly with drag extension below panel', () => {
    const panelStart = dSheetCss.indexOf('d-sheet .d-sheet-panel {');
    assert.ok(panelStart > -1);
    const panelEnd = dSheetCss.indexOf('}', panelStart);
    assert.ok(panelEnd > panelStart);
    const panelBlock = dSheetCss.slice(panelStart, panelEnd);
    assert.match(panelBlock, /overflow:\s*visible;/);
    assert.equal(panelBlock.includes('overflow: hidden'), false);

    const afterStart = dSheetCss.indexOf('.d-sheet-panel::after');
    assert.ok(afterStart > -1);
    const afterEnd = dSheetCss.indexOf('}', afterStart);
    assert.ok(afterEnd > afterStart);
    const afterBlock = dSheetCss.slice(afterStart, afterEnd);
    assert.match(afterBlock, /top:\s*100%;/);
    assert.match(afterBlock, /height:\s*30dvh;/);
    assert.match(afterBlock, /background:\s*var\(--surface\);/);
  });

  it('dDropdown toggles open state and renders header', async () => {
    const DropdownCtor = customElements.get('d-dropdown');
    assert.ok(DropdownCtor);

    const dropdown = new DropdownCtor();
    dropdown.setAttribute('header', 'Options');
    await mountComponent(dropdown);

    assert.equal(dropdown.querySelector('.d-dropdown-header').textContent, 'Options');
    assert.equal(dropdown.isOpened, false);

    let openCount = 0;
    let closeCount = 0;
    dropdown.addEventListener('open', () => openCount++);
    dropdown.addEventListener('close', () => closeCount++);

    dropdown.toggle();
    assert.equal(dropdown.isOpened, true);
    assert.ok(dropdown.classList.contains('open'));
    assert.equal(openCount, 1);

    dropdown.toggle();
    assert.equal(dropdown.isOpened, false);
    assert.equal(closeCount, 1);
  });

  it('dDrawer opens and creates wave animations', async () => {
    const DrawerCtor = customElements.get('d-drawer');
    assert.ok(DrawerCtor);

    const drawer = new DrawerCtor();
    drawer.setAttribute('direction', 'right');
    await mountComponent(drawer);

    assert.equal(drawer.direction, 'right');
    assert.ok(drawer.querySelector('.drawer-wrapper'));

    drawer.open();
    assert.equal(drawer.isAnimating, true);
    assert.equal(drawer.isOpened, true);
  });

  it('dDrawer toggles and handles interruptible animation reversals', async () => {
    const DrawerCtor = customElements.get('d-drawer');
    const drawer = new DrawerCtor();
    await mountComponent(drawer);

    assert.equal(drawer.isOpened, false);
    drawer.toggle();
    assert.equal(drawer.isOpened, true);
    assert.equal(drawer.isAnimating, true);

    drawer.toggle();
    assert.equal(drawer.isOpened, false);
    assert.equal(drawer.isAnimating, true);

    const closePromise1 = drawer.close();
    const closePromise2 = drawer.close();
    assert.equal(closePromise1, closePromise2);

    let spuriousEvents = 0;
    drawer.addEventListener('open', () => spuriousEvents++);
    drawer.addEventListener('close', () => spuriousEvents++);
    drawer.destroy();
    assert.equal(drawer.isAnimating, false);
    await new Promise(r => setTimeout(r, 800));
    assert.equal(spuriousEvents, 0);
  });

  it('dContextMenu opens on target contextmenu and closes all others', async () => {
    const ContextMenuCtor = customElements.get('d-context-menu');
    assert.ok(ContextMenuCtor);

    const menu1 = new ContextMenuCtor();
    await mountComponent(menu1);

    const menu2 = new ContextMenuCtor();
    await mountComponent(menu2);

    menu1.open();
    assert.equal(menu1.opened, true);

    menu2.open();
    assert.equal(menu2.opened, true);
    assert.equal(menu1.opened, false);
  });

  it('dContextMenu does not mutate parent position style', async () => {
    const parent = document.createElement('div');
    parent.id = 'menu-parent';
    document.body.appendChild(parent);

    const ContextMenuCtor = customElements.get('d-context-menu');
    const menu = new ContextMenuCtor();
    menu.setAttribute('parent', '#menu-parent');
    await mountComponent(menu);

    assert.equal(parent.style.position, undefined);
    menu.open({ clientX: 40, clientY: 60 });
    assert.equal(menu.style.left, '40px');
    assert.equal(menu.style.top, '60px');
    menu.destroy();
    assert.equal(parent.style.position, undefined);
  });

  it('dContextMenu suppresses haptic when parent trigger or menu opts out', async () => {
    let hapticCalls = [];
    globalThis.haptic = (type, target) => {
      hapticCalls.push({ type, target });
    };

    const parent = document.createElement('div');
    parent.id = 'haptic-parent';
    parent.setAttribute('haptic', 'false');
    document.body.appendChild(parent);

    const ContextMenuCtor = customElements.get('d-context-menu');
    const menu = new ContextMenuCtor();
    menu.setAttribute('parent', '#haptic-parent');

    const item = document.createElement('div');
    item.className = 'context-element';
    item.textContent = 'copy';
    menu.appendChild(item);

    await mountComponent(menu);

    parent.dispatchEvent(new Event('contextmenu'));
    assert.equal(menu.opened, true);
    assert.equal(hapticCalls.length, 0);

    const contextEl = menu.querySelector('.context-element');
    assert.ok(contextEl);
    contextEl.click();
    assert.equal(menu.opened, false);
    assert.equal(hapticCalls.length, 0);

    menu.destroy();
    parent.remove();

    const parent2 = document.createElement('div');
    parent2.id = 'haptic-parent-2';
    document.body.appendChild(parent2);

    const menu2 = new ContextMenuCtor();
    menu2.setAttribute('parent', '#haptic-parent-2');
    menu2.setAttribute('haptic', 'false');

    const item2 = document.createElement('div');
    item2.className = 'context-element';
    item2.textContent = 'paste';
    menu2.appendChild(item2);

    await mountComponent(menu2);

    parent2.dispatchEvent(new Event('contextmenu'));
    assert.equal(menu2.opened, true);
    assert.equal(hapticCalls.length, 0);

    menu2.destroy();
    parent2.remove();
    delete globalThis.haptic;
  });

  it('dNotification displays toast and manages auto dismiss timer', async () => {
    const NotificationCtor = customElements.get('d-notification');
    assert.ok(NotificationCtor);

    const notif = new NotificationCtor();
    notif.setAttribute('timer', '3000');
    notif.textContent = 'operation successful';
    await mountComponent(notif);

    assert.ok(notif.querySelector('.d-notification-progress'));

    notif.show();
    assert.equal(notif.opened, true);
    assert.ok(notif.classList.contains('open'));

    notif.hide();
    assert.equal(notif.opened, false);

    await notif.destroy();
    assert.equal(notif.isConnected, false);
  });

  it('dModal remounts idempotently without duplicate wrapper and resets destroying flag', async () => {
    const ModalCtor = customElements.get('d-modal');
    const modal = new ModalCtor();
    const child = document.createElement('p');
    child.textContent = 'hello';
    modal.appendChild(child);
    await mountComponent(modal);

    assert.equal(modal.querySelectorAll('.d-modal-wrapper').length, 1);
    await modal.destroy();
    assert.equal(modal.isConnected, false);

    modal.connected();
    modal.opened = true;
    assert.equal(modal.isOpened, true);
    assert.ok(modal.classList.contains('open'));

    modal.mount();
    assert.equal(modal.querySelectorAll('.d-modal-wrapper').length, 1);
  });

  it('dDrawer remounts idempotently without duplicate waves and resets destroying flag', async () => {
    const DrawerCtor = customElements.get('d-drawer');
    const drawer = new DrawerCtor();
    const child = document.createElement('div');
    child.textContent = 'drawer content';
    drawer.appendChild(child);
    await mountComponent(drawer);

    assert.equal(drawer.querySelectorAll('.drawer-wrapper').length, 1);
    assert.equal(drawer.querySelectorAll('.wave-container').length, 3);

    drawer.destroy();
    drawer.connected();
    drawer.opened = true;
    assert.equal(drawer.isOpened, true);
    assert.equal(drawer.isAnimating, true);

    drawer.mount();
    assert.equal(drawer.querySelectorAll('.drawer-wrapper').length, 1);
    assert.equal(drawer.querySelectorAll('.wave-container').length, 3);
  });

  it('dNotification remounts idempotently without duplicate wrapper and resets destroying flag', async () => {
    const NotificationCtor = customElements.get('d-notification');
    const notif = new NotificationCtor();
    notif.setAttribute('timer', '40');
    notif.textContent = 'toast message';
    await mountComponent(notif);

    assert.equal(notif.querySelectorAll('.d-notification-wrapper').length, 1);
    assert.equal(notif.querySelectorAll('.d-notification-progress').length, 1);

    await notif.destroy();
    assert.equal(notif.isConnected, false);

    notif.connected();
    notif.open();
    assert.equal(notif.opened, true);
    assert.ok(notif.classList.contains('open'));

    notif.mount();
    assert.equal(notif.querySelectorAll('.d-notification-wrapper').length, 1);
    assert.equal(notif.querySelectorAll('.d-notification-progress').length, 1);
  });

  it('dModal ignores close events bubbling from descendant elements', async () => {
    const ModalCtor = customElements.get('d-modal');
    const modal = new ModalCtor();
    const child = document.createElement('div');
    modal.appendChild(child);
    await mountComponent(modal);

    modal.open();
    assert.equal(modal.isOpened, true);

    const childCloseEvent = new CustomEvent('close', { bubbles: true, composed: true });
    child.dispatchEvent(childCloseEvent);

    assert.equal(modal.isOpened, true);
    assert.ok(modal.classList.contains('open'));
  });

  it('modal helper does not destroy when child element dispatches close event', async () => {
    let destroyed = false;
    const modalEl = window.dUtils.modal('<div class="dropdown-child">child</div>');
    modalEl.destroy = () => { destroyed = true; };

    const child = modalEl.querySelector('.dropdown-child');
    assert.ok(child);

    child.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    assert.equal(destroyed, false);

    modalEl.dispatchEvent(new CustomEvent('close', { bubbles: false }));
    assert.equal(destroyed, true);
  });

  it('dPopover opens on click, positions via translate3d, closes on escape, and preserves nested popovers', async () => {
    const PopoverCtor = customElements.get('d-popover');
    assert.ok(PopoverCtor);

    const pop = new PopoverCtor();
    const triggerBtn = document.createElement('button');
    triggerBtn.setAttribute('slot', 'trigger');
    triggerBtn.textContent = 'open';
    const contentDiv = document.createElement('div');
    contentDiv.setAttribute('slot', 'content');
    contentDiv.textContent = 'popover body';

    pop.appendChild(triggerBtn);
    pop.appendChild(contentDiv);
    await mountComponent(pop);

    assert.equal(pop.isOpened, false);
    assert.equal(pop.portal.getAttribute('popover'), 'manual');

    let openCount = 0;
    let closeCount = 0;
    pop.addEventListener('open', (e) => { if (e.target === pop) openCount++; });
    pop.addEventListener('close', (e) => { if (e.target === pop) closeCount++; });

    triggerBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(pop.isOpened, true);
    assert.equal(openCount, 1);
    assert.ok(pop.portal.classList.contains('open'));
    assert.ok(pop.portal.style.transform.startsWith('translate3d('));

    const nested = new PopoverCtor();
    const nestedTrigger = document.createElement('button');
    nestedTrigger.textContent = 'nested';
    const nestedBody = document.createElement('div');
    nestedBody.textContent = 'inner';
    nested.appendChild(nestedTrigger);
    nested.appendChild(nestedBody);
    contentDiv.appendChild(nested);
    nested.connectedCallback();
    await new Promise(r => setTimeout(r, 15));

    nested.open();
    assert.equal(nested.isOpened, true);
    assert.equal(pop.isOpened, true);

    document.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'Escape' }));
    assert.equal(nested.isOpened, false);
    assert.equal(pop.isOpened, true);

    document.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'Escape' }));
    assert.equal(pop.isOpened, false);
    assert.equal(closeCount, 1);
  });

  it('dPopover supports hover trigger with grace delay and match-width', async () => {
    const PopoverCtor = customElements.get('d-popover');
    const pop = new PopoverCtor();
    pop.setAttribute('trigger', 'hover');
    pop.setAttribute('hover-delay', '15');
    pop.setAttribute('match-width', '');

    const triggerBtn = document.createElement('button');
    triggerBtn.textContent = 'hover me';
    triggerBtn.getBoundingClientRect = () => ({ left: 20, top: 20, right: 180, bottom: 52, width: 160, height: 32 });
    const body = document.createElement('div');
    body.textContent = 'hover content';

    pop.appendChild(triggerBtn);
    pop.appendChild(body);
    await mountComponent(pop);

    triggerBtn.dispatchEvent(new Event('pointerenter'));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(pop.isOpened, true);
    assert.equal(pop.portal.style.width, '160px');
    assert.equal(pop.surface.style.transformOrigin, 'top center');

    let repositions = 0;
    const origRepos = pop.reposition.bind(pop);
    pop.reposition = () => {
      repositions++;
      origRepos();
    };

    const innerChild = document.createElement('div');
    pop.portal.appendChild(innerChild);
    innerChild.dispatchEvent(new Event('scroll', { bubbles: false }));
    assert.equal(repositions, 0);

    triggerBtn.dispatchEvent(new Event('pointerleave'));
    pop.portal.dispatchEvent(new Event('pointerenter'));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(pop.isOpened, true);

    pop.portal.dispatchEvent(new Event('pointerleave'));
    await new Promise(r => setTimeout(r, 35));
    assert.equal(pop.isOpened, false);
  });

  it('dTooltip wraps trigger and renders tooltip with keyboard shortcut', async () => {
    const TooltipCtor = customElements.get('d-tooltip');
    const tip = new TooltipCtor();
    tip.setAttribute('text', 'save document');
    tip.setAttribute('shortcut', 'cmd+s');
    tip.setAttribute('delay', '15');

    const btn = document.createElement('button');
    btn.textContent = 'save';
    btn.getBoundingClientRect = () => ({ left: 20, top: 40, right: 100, bottom: 70, width: 80, height: 30 });
    tip.appendChild(btn);

    await mountComponent(tip);
    assert.equal(tip.isOpened, false);

    tip.open();
    assert.equal(tip.isOpened, true);

    const bubble = tip.querySelector('.d-tooltip-bubble') || tip.popover?.querySelector('.d-tooltip-bubble');
    assert.ok(bubble);
    assert.equal(bubble.querySelector('.d-tooltip-text')?.textContent, 'save document');
    const key = bubble.querySelector('d-key');
    assert.ok(key);
    assert.equal(key.querySelectorAll('.d-key-cap').length, 2);
    assert.equal(key.value, 'cmd+s');

    tip.close();
    assert.equal(tip.isOpened, false);
  });

  it('dTooltip respects disabled state and supports toggle', async () => {
    const TooltipCtor = customElements.get('d-tooltip');
    const tip = new TooltipCtor();
    tip.setAttribute('text', 'disabled tip');
    tip.setAttribute('disabled', '');

    const btn = document.createElement('button');
    btn.textContent = 'disabled';
    tip.appendChild(btn);
    await mountComponent(tip);

    tip.open();
    assert.equal(tip.isOpened, false);

    tip.disabled = false;
    tip.open();
    assert.equal(tip.isOpened, true);

    tip.toggle();
    assert.equal(tip.isOpened, false);

    const emptyTip = new TooltipCtor();
    const span = document.createElement('span');
    span.textContent = 'hover';
    emptyTip.appendChild(span);
    await mountComponent(emptyTip);
    emptyTip.open();
    assert.equal(emptyTip.isOpened, false);
  });

  it('dMenubar parses declarative menus, opens on click, and switches on hover in menu mode', async () => {
    const MenubarCtor = customElements.get('d-menubar');
    const bar = new MenubarCtor();

    const menuFile = document.createElement('div');
    menuFile.setAttribute('d-menu', 'file');
    const triggerFile = document.createElement('span');
    triggerFile.setAttribute('slot', 'trigger');
    triggerFile.textContent = 'file';
    const contentFile = document.createElement('div');
    contentFile.setAttribute('slot', 'content');
    const itemNew = document.createElement('div');
    itemNew.setAttribute('d-item', '');
    itemNew.setAttribute('value', 'new-tab');
    itemNew.setAttribute('shortcut', 'cmd+t');
    itemNew.textContent = 'new tab';
    const unsafeLink = document.createElement('a');
    unsafeLink.setAttribute('href', 'javascript:alert(1)');
    unsafeLink.textContent = 'unsafe';
    contentFile.appendChild(itemNew);
    contentFile.appendChild(unsafeLink);
    menuFile.appendChild(triggerFile);
    menuFile.appendChild(contentFile);

    const menuEdit = document.createElement('div');
    menuEdit.setAttribute('d-menu', 'edit');
    const triggerEdit = document.createElement('span');
    triggerEdit.setAttribute('slot', 'trigger');
    triggerEdit.textContent = 'edit';
    const contentEdit = document.createElement('div');
    contentEdit.setAttribute('slot', 'content');
    const itemUndo = document.createElement('div');
    itemUndo.setAttribute('d-item', '');
    itemUndo.setAttribute('value', 'undo');
    itemUndo.textContent = 'undo';
    contentEdit.appendChild(itemUndo);
    menuEdit.appendChild(triggerEdit);
    menuEdit.appendChild(contentEdit);

    bar.appendChild(menuFile);
    bar.appendChild(menuEdit);
    await mountComponent(bar);

    const triggers = bar.querySelectorAll('.d-menubar-trigger');
    assert.equal(triggers.length, 2);

    let selectedValue = null;
    bar.addEventListener('select', (e) => {
      selectedValue = e.detail?.value;
    });

    triggers[0].dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(triggers[0].classList.contains('active'), true);
    const panels = bar.querySelectorAll('.d-menubar-panel');
    assert.equal(panels.length, 2);
    const sanitizedLink = panels[0].querySelector('a');
    assert.ok(sanitizedLink);
    assert.equal(sanitizedLink.getAttribute('href'), null);

    triggers[1].dispatchEvent(new Event('pointerenter'));
    assert.equal(triggers[0].classList.contains('active'), false);
    assert.equal(triggers[1].classList.contains('active'), true);

    const undoItem = panels[1].querySelector('.d-menubar-item');
    assert.ok(undoItem);
    undoItem.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(selectedValue, 'undo');
    assert.equal(triggers[1].classList.contains('active'), false);

    triggers[0].dispatchEvent(new Event('pointerenter'));
    assert.equal(triggers[0].classList.contains('active'), false);

    bar.items = [];
    assert.equal(bar.querySelectorAll('.d-menubar-trigger').length, 0);

    const emptyBar = new MenubarCtor();
    await mountComponent(emptyBar);
    emptyBar.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'ArrowRight' }));
    assert.equal(emptyBar.querySelectorAll('.d-menubar-trigger').length, 0);
    assert.equal(emptyBar.querySelectorAll('.d-menubar-panel').length, 0);
  });

  it('dMenubar supports checkbox toggle, radio groups, and submenus', async () => {
    const MenubarCtor = customElements.get('d-menubar');
    const bar = new MenubarCtor();

    const menuView = document.createElement('div');
    menuView.setAttribute('d-menu', 'view');
    const triggerView = document.createElement('span');
    triggerView.setAttribute('slot', 'trigger');
    triggerView.textContent = 'view';
    const contentView = document.createElement('div');
    contentView.setAttribute('slot', 'content');

    const checkItem = document.createElement('div');
    checkItem.setAttribute('d-check', '');
    checkItem.setAttribute('value', 'bookmarks');
    checkItem.setAttribute('checked', '');
    checkItem.textContent = 'show bookmarks';
    contentView.appendChild(checkItem);

    const radioGroup = document.createElement('div');
    radioGroup.setAttribute('d-radio-group', '');
    radioGroup.setAttribute('name', 'theme');
    radioGroup.setAttribute('value', 'dark');
    const r1 = document.createElement('div');
    r1.setAttribute('d-radio', '');
    r1.setAttribute('value', 'light');
    r1.textContent = 'light';
    const r2 = document.createElement('div');
    r2.setAttribute('d-radio', '');
    r2.setAttribute('value', 'dark');
    r2.textContent = 'dark';
    radioGroup.appendChild(r1);
    radioGroup.appendChild(r2);
    contentView.appendChild(radioGroup);

    const sub = document.createElement('div');
    sub.setAttribute('d-submenu', 'share');
    const subTrigger = document.createElement('span');
    subTrigger.setAttribute('slot', 'trigger');
    subTrigger.textContent = 'share';
    const subContent = document.createElement('div');
    subContent.setAttribute('slot', 'content');
    const subItem = document.createElement('div');
    subItem.setAttribute('d-item', '');
    subItem.setAttribute('value', 'copy-link');
    subItem.textContent = 'copy link';
    subContent.appendChild(subItem);
    sub.appendChild(subTrigger);
    sub.appendChild(subContent);
    contentView.appendChild(sub);

    menuView.appendChild(triggerView);
    menuView.appendChild(contentView);
    bar.appendChild(menuView);
    await mountComponent(bar);

    const triggers = bar.querySelectorAll('.d-menubar-trigger');
    triggers[0].dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(triggers[0].classList.contains('active'), true);

    const checkEl = bar.querySelector('.d-menubar-check-item');
    assert.ok(checkEl);
    assert.equal(checkEl.classList.contains('checked'), true);

    let changedEvent = null;
    bar.addEventListener('change', (e) => {
      changedEvent = e.detail;
    });

    checkEl.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(checkEl.classList.contains('checked'), false);
    assert.equal(changedEvent?.value, 'bookmarks');
    assert.equal(changedEvent?.checked, false);

    triggers[0].dispatchEvent(new Event('click', { bubbles: true }));
    const radioItems = bar.querySelectorAll('.d-menubar-radio-item');
    assert.equal(radioItems.length, 2);
    radioItems[0].dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(changedEvent?.name, 'theme');
    assert.equal(changedEvent?.value, 'light');

    const subTriggerEl = bar.querySelector('.d-menubar-sub-trigger');
    assert.ok(subTriggerEl);
    subTriggerEl.dispatchEvent(new Event('pointerenter'));
    assert.equal(subTriggerEl.classList.contains('active'), true);
    const subPortal = subTriggerEl.querySelector('.d-popover-portal');
    assert.ok(subPortal);
    assert.equal(subPortal.classList.contains('open'), true);

    MenubarCtor.closeAll();
    assert.equal(triggers[0].classList.contains('active'), false);
    assert.equal(subTriggerEl.classList.contains('active'), false);
  });

  it('dSidebar creates layout spacer, manages open state, handles submenus, rail, and external triggers', async () => {
    window.matchMedia = () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {}
    });

    const SidebarCtor = customElements.get('d-sidebar');
    const sidebar = new SidebarCtor();
    sidebar.id = 'main-sidebar';
    sidebar.setAttribute('collapsible', 'icon');

    const header = document.createElement('div');
    header.setAttribute('slot', 'header');
    header.textContent = 'app header';

    const group = document.createElement('div');
    group.setAttribute('d-sidebar-group', '');

    const item1 = document.createElement('a');
    item1.setAttribute('d-sidebar-item', '');
    item1.className = 'd-sidebar-item';
    const label1 = document.createElement('span');
    label1.className = 'd-sidebar-label';
    label1.textContent = 'dashboard';
    item1.appendChild(label1);

    const collapsibleItem = document.createElement('div');
    collapsibleItem.setAttribute('d-sidebar-item', '');
    collapsibleItem.setAttribute('d-collapsible', '');
    const trigger = document.createElement('div');
    trigger.setAttribute('d-sidebar-item-trigger', '');
    trigger.textContent = 'projects';
    const sub = document.createElement('div');
    sub.setAttribute('d-sidebar-sub', '');
    const subItem = document.createElement('a');
    subItem.setAttribute('d-sidebar-sub-item', '');
    subItem.textContent = 'active';
    sub.appendChild(subItem);
    collapsibleItem.appendChild(trigger);
    collapsibleItem.appendChild(sub);

    group.appendChild(item1);
    group.appendChild(collapsibleItem);

    const rail = document.createElement('div');
    rail.setAttribute('d-sidebar-rail', '');

    sidebar.appendChild(header);
    sidebar.appendChild(group);
    sidebar.appendChild(rail);

    const extTrigger = document.createElement('button');
    extTrigger.setAttribute('d-sidebar-trigger', '#main-sidebar');
    document.body.appendChild(extTrigger);

    const bareTrigger = document.createElement('button');
    bareTrigger.setAttribute('d-sidebar-trigger', '');
    document.body.appendChild(bareTrigger);

    await mountComponent(sidebar);

    assert.equal(sidebar.isOpen, true);
    assert.equal(sidebar.getAttribute('data-state'), 'expanded');
    assert.equal(sidebar.classList.contains('is-open'), true);
    assert.ok(sidebar.querySelector('.d-sidebar-spacer'));
    assert.ok(sidebar.querySelector('.d-sidebar-wrapper'));
    assert.ok(sidebar.querySelector('.d-sidebar-backdrop'));

    trigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(collapsibleItem.classList.contains('is-open'), true);
    trigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(collapsibleItem.classList.contains('is-open'), false);

    sidebar.close();
    assert.equal(sidebar.isOpen, false);
    assert.equal(sidebar.getAttribute('data-state'), 'collapsed');
    assert.equal(sidebar.classList.contains('is-closed'), true);

    const railEl = sidebar.querySelector('.d-sidebar-rail');
    assert.ok(railEl);
    railEl.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(sidebar.isOpen, true);

    extTrigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(sidebar.isOpen, false);

    extTrigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(sidebar.isOpen, true);

    bareTrigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(sidebar.isOpen, false);
    bareTrigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(sidebar.isOpen, true);

    const toggleBtn = sidebar.querySelector('.d-sidebar-toggle');
    assert.ok(toggleBtn);
    const toggleIcon = toggleBtn.querySelector('i');
    assert.ok(toggleIcon);
    assert.equal(toggleIcon.className, 'dstrn-left-line');

    toggleBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(sidebar.isOpen, false);
    assert.equal(toggleIcon.className, 'dstrn-right-line');

    toggleBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(sidebar.isOpen, true);
    assert.equal(toggleIcon.className, 'dstrn-left-line');

    sidebar.toggle();
    assert.equal(sidebar.isOpen, false);

    sidebar.open();
    assert.equal(sidebar.isOpen, true);
  });

  it('dPopover supports virtual anchor and opens without element type errors', async () => {
    const PopoverCtor = customElements.get('d-popover');
    const pop = new PopoverCtor();
    const content = document.createElement('div');
    content.textContent = 'virtual anchor content';
    pop.appendChild(content);
    await mountComponent(pop);

    const virtualAnchor = {
      getBoundingClientRect: () => ({ left: 50, top: 80, right: 150, bottom: 120, width: 100, height: 40 })
    };

    pop.setAnchor(virtualAnchor);
    assert.doesNotThrow(() => {
      pop.open();
    });
    assert.equal(pop.isOpened, true);
    assert.ok(pop.classList.contains('open'));

    pop.close();
    assert.equal(pop.isOpened, false);
  });

  it('dSidebar manages collapsed tooltips and handles reconnection', async () => {
    window.matchMedia = () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {}
    });

    const SidebarCtor = customElements.get('d-sidebar');
    const sidebar = new SidebarCtor();
    sidebar.setAttribute('collapsible', 'icon');

    const group = document.createElement('div');
    group.setAttribute('d-sidebar-group', '');

    const item = document.createElement('a');
    item.setAttribute('d-sidebar-item', '');
    const label = document.createElement('span');
    label.className = 'd-sidebar-label';
    label.textContent = 'analytics';
    item.appendChild(label);
    group.appendChild(item);
    sidebar.appendChild(group);

    await mountComponent(sidebar);
    assert.equal(sidebar.isOpen, true);
    assert.equal(item.querySelector('d-tooltip'), null);

    sidebar.close();
    assert.equal(sidebar.isOpen, false);
    const tt = item.querySelector('d-tooltip');
    assert.ok(tt);
    assert.equal(tt.getAttribute('text'), 'analytics');

    sidebar.open();
    assert.equal(sidebar.isOpen, true);
    assert.equal(item.querySelector('d-tooltip'), null);

    sidebar.remove();
    document.body.appendChild(sidebar);
    sidebar.connectedCallback();

    sidebar.close();
    assert.equal(sidebar.isOpen, false);
    assert.ok(item.querySelector('d-tooltip'));
  });

  it('dMenubar handles DOM disconnection and reconnection idempotently', async () => {
    const MenubarCtor = customElements.get('d-menubar');
    const bar = new MenubarCtor();

    const menuFile = document.createElement('div');
    menuFile.setAttribute('d-menu', 'file');
    const trigFile = document.createElement('span');
    trigFile.setAttribute('slot', 'trigger');
    trigFile.textContent = 'file';
    const contFile = document.createElement('div');
    contFile.setAttribute('slot', 'content');
    const itemNew = document.createElement('div');
    itemNew.setAttribute('value', 'new');
    itemNew.textContent = 'new file';
    contFile.appendChild(itemNew);
    menuFile.appendChild(trigFile);
    menuFile.appendChild(contFile);
    bar.appendChild(menuFile);

    await mountComponent(bar);

    const trigger = bar.querySelector('.d-menubar-trigger');
    assert.ok(trigger);

    trigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(trigger.classList.contains('active'), true);

    bar.closeAllMenus();
    assert.equal(trigger.classList.contains('active'), false);

    bar.remove();
    document.body.appendChild(bar);
    bar.connectedCallback();

    const reconnectedTrigger = bar.querySelector('.d-menubar-trigger');
    assert.ok(reconnectedTrigger);
    reconnectedTrigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(reconnectedTrigger.classList.contains('active'), true);

    bar.closeAllMenus();
    assert.equal(reconnectedTrigger.classList.contains('active'), false);
  });

  it('dPopover handles invalid target selector gracefully without throwing', async () => {
    const PopoverCtor = customElements.get('d-popover');
    const pop = new PopoverCtor();
    pop.target = '::invalid[selector==';

    const content = document.createElement('div');
    content.textContent = 'content';
    pop.appendChild(content);

    await mountComponent(pop);
    const anchor = pop.getAnchor();
    assert.ok(anchor);
  });

  it('dContextMenu rebinds target when parent property updates dynamically', async () => {
    const p1 = document.createElement('div');
    p1.id = 'ctx_p1';
    const p2 = document.createElement('div');
    p2.id = 'ctx_p2';
    document.body.appendChild(p1);
    document.body.appendChild(p2);

    const ContextMenuCtor = customElements.get('d-context-menu');
    const menu = new ContextMenuCtor();
    menu.parent = '#ctx_p1';
    const item = document.createElement('div');
    item.textContent = 'action';
    menu.appendChild(item);

    await mountComponent(menu);

    p1.dispatchEvent(new Event('contextmenu', { bubbles: true }));
    assert.equal(menu.opened, true);
    menu.close();

    menu.parent = '#ctx_p2';
    p2.dispatchEvent(new Event('contextmenu', { bubbles: true }));
    assert.equal(menu.opened, true);
    menu.close();

    p1.remove();
    p2.remove();
  });

  it('dPopover automatically closes nested popover instances on close', async () => {
    const PopoverCtor = customElements.get('d-popover');
    const parent = new PopoverCtor();
    const triggerBtn = document.createElement('button');
    triggerBtn.setAttribute('slot', 'trigger');
    const contentDiv = document.createElement('div');
    contentDiv.setAttribute('slot', 'content');
    parent.appendChild(triggerBtn);
    parent.appendChild(contentDiv);

    const child = new PopoverCtor();
    const childTrigger = document.createElement('button');
    childTrigger.setAttribute('slot', 'trigger');
    const childContent = document.createElement('div');
    childContent.setAttribute('slot', 'content');
    child.appendChild(childTrigger);
    child.appendChild(childContent);
    contentDiv.appendChild(child);

    await mountComponent(parent);
    child.connectedCallback();
    await new Promise(r => setTimeout(r, 15));

    parent.open();
    assert.equal(parent.isOpened, true);

    child.open();
    assert.equal(child.isOpened, true);

    parent.close();
    assert.equal(parent.isOpened, false);
    assert.equal(child.isOpened, false);
  });

  it('dSidebar synchronizes breakpoint, shortcut, and persist changes dynamically', async () => {
    window.matchMedia = () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {}
    });

    const SidebarCtor = customElements.get('d-sidebar');
    const sb = new SidebarCtor();
    await mountComponent(sb);

    sb.breakpoint = 'lg';
    assert.equal(sb.breakpoint, 'lg');

    sb.shortcut = 'cmd++';
    assert.equal(sb.shortcut, 'cmd++');
    assert.equal(sb.opened, true);
    const keyEvt1 = new window.Event('keydown');
    keyEvt1.key = '+';
    keyEvt1.metaKey = true;
    window.dispatchEvent(keyEvt1);
    assert.equal(sb.opened, false);
    const keyEvt2 = new window.Event('keydown');
    keyEvt2.key = '+';
    keyEvt2.metaKey = true;
    window.dispatchEvent(keyEvt2);
    assert.equal(sb.opened, true);

    const extraModEvt = new window.Event('keydown');
    extraModEvt.key = '+';
    extraModEvt.metaKey = true;
    extraModEvt.shiftKey = true;
    window.dispatchEvent(extraModEvt);
    assert.equal(sb.opened, true);

    sb.persist = 'sidebar_state';
    assert.equal(sb.persist, 'sidebar_state');
  });

  it('dSidebar supports edge toggle button and integrates with dHamburger', async () => {
    window.matchMedia = () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {}
    });

    const SidebarCtor = customElements.get('d-sidebar');
    const sidebar = new SidebarCtor();
    sidebar.id = 'integration-sidebar';
    sidebar.setAttribute('collapsible', 'offcanvas');
    sidebar.setAttribute('side', 'right');

    const group = document.createElement('div');
    group.setAttribute('d-sidebar-group', '');
    const link = document.createElement('a');
    link.setAttribute('d-sidebar-item', '');
    link.href = '/overview';
    link.textContent = 'overview';
    group.appendChild(link);
    sidebar.appendChild(group);

    await mountComponent(sidebar);

    const toggleBtn = sidebar.querySelector('.d-sidebar-toggle');
    assert.ok(toggleBtn);
    const toggleIcon = toggleBtn.querySelector('i');
    assert.equal(toggleIcon.className, 'dstrn-right-line');

    toggleBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(sidebar.isOpen, false);
    assert.equal(toggleIcon.className, 'dstrn-left-line');

    const items = sidebar.getHamburgerItems();
    assert.equal(items.length, 1);
    assert.equal(items[0], group);

    const HamburgerCtor = customElements.get('d-hamburger');
    const hamburger = new HamburgerCtor();
    hamburger.setAttribute('target', '#integration-sidebar');
    await mountComponent(hamburger);
    await hamburger.open();

    const overlay = document.querySelector('.d-hamburger-overlay');
    assert.ok(overlay);
    assert.equal(overlay.querySelector('.d-sidebar-toggle'), null);

    await hamburger.close();
    sidebar.toggleButton = false;
    assert.equal(toggleBtn.style.display, 'none');
  });

  it('dContextMenu and dDropdown sync haptic attribute when set programmatically', async () => {
    const CtxCtor = customElements.get('d-context-menu');
    const ctx = new CtxCtor();
    ctx.haptic = false;
    assert.equal(ctx.getAttribute('haptic'), 'false');

    const DropCtor = customElements.get('d-dropdown');
    const dd = new DropCtor();
    dd.haptic = false;
    assert.equal(dd.getAttribute('haptic'), 'false');
  });

  it('dSheet generates structure and moves authored children into content', async () => {
    const body = document.createElement('div');
    body.textContent = 'sheet body';
    const sheet = await createSheet({ children: [body] });

    assert.equal(sheet.querySelectorAll('.d-sheet-backdrop').length, 1);
    assert.equal(sheet.querySelectorAll('.d-sheet-panel').length, 1);
    assert.equal(sheet.querySelectorAll('.d-sheet-handle-wrap').length, 1);
    assert.equal(sheet.querySelectorAll('.d-sheet-handle').length, 1);
    assert.equal(sheet.querySelectorAll('.d-sheet-content').length, 1);
    assert.equal(body.parentNode, sheet.querySelector('.d-sheet-content'));
    assert.equal(sheet.isOpened, false);
    assert.equal(sheet.opened, false);
  });

  it('dSheet syncs opened emits open and close and cleans up closing class', async () => {
    const sheet = await createSheet();

    let openCount = 0;
    let closeCount = 0;
    sheet.addEventListener('open', () => openCount++);
    sheet.addEventListener('close', () => closeCount++);

    sheet.open();
    assert.equal(sheet.isOpened, true);
    assert.equal(sheet.opened, true);
    assert.ok(sheet.classList.contains('open'));
    assert.equal(openCount, 1);

    sheet.close();
    assert.equal(sheet.isOpened, false);
    assert.equal(sheet.opened, false);
    assert.ok(sheet.classList.contains('closing'));
    assert.equal(sheet.classList.contains('open'), false);
    assert.equal(closeCount, 0);

    await waitMs(350);
    assert.equal(closeCount, 1);
    assert.equal(sheet.classList.contains('closing'), false);

    sheet.opened = true;
    assert.equal(sheet.isOpened, true);
    assert.ok(sheet.classList.contains('open'));

    sheet.opened = false;
    assert.equal(sheet.isOpened, false);

    await waitMs(350);
    assert.equal(closeCount, 2);
  });

  it('dSheet destroys and removes element on backdrop click when not persistent', async () => {
    const sheet = await createSheet();
    sheet.open();

    const backdrop = sheet.querySelector('.d-sheet-backdrop');
    backdrop.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    backdrop.dispatchEvent(new Event('click', { bubbles: true }));

    assert.equal(sheet.isOpened, false);

    await waitMs(350);
    assert.equal(sheet.isConnected, false);
  });

  it('dSheet closes but stays in dom on backdrop click when persistent', async () => {
    const sheet = await createSheet({ persistent: true });
    assert.equal(sheet.persistent, true);
    sheet.open();

    const backdrop = sheet.querySelector('.d-sheet-backdrop');
    backdrop.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    backdrop.dispatchEvent(new Event('click', { bubbles: true }));

    assert.equal(sheet.isOpened, false);

    await waitMs(350);
    assert.equal(sheet.isConnected, true);
    assert.equal(sheet.opened, false);
    assert.equal(sheet.classList.contains('closing'), false);

    sheet.open();
    assert.equal(sheet.isOpened, true);
  });

  it('dSheet drag tracks backdrop opacity and destroys beyond dismiss threshold', async () => {
    const sheet = await createSheet();
    sheet.open();

    const handleWrap = sheet.querySelector('.d-sheet-handle-wrap');
    const panel = sheet.querySelector('.d-sheet-panel');
    const backdrop = sheet.querySelector('.d-sheet-backdrop');

    handleWrap.dispatchEvent(dragEvent('pointerdown', 100, 1000));
    assert.ok(sheet.classList.contains('dragging'));

    handleWrap.dispatchEvent(dragEvent('pointermove', 120, 1050));
    await waitMs(20);
    assert.equal(panel.style.transform, 'translateY(20px)');
    assert.equal(backdrop.style.opacity, '0.5');

    handleWrap.dispatchEvent(dragEvent('pointermove', 220, 1100));
    await waitMs(20);
    handleWrap.dispatchEvent(dragEvent('pointerup', 220, 1150));
    assert.equal(sheet.classList.contains('dragging'), false);
    assert.equal(sheet.isOpened, false);

    await waitMs(350);
    assert.equal(sheet.isConnected, false);
  });

  it('dSheet drag dismiss closes but stays in dom when persistent', async () => {
    const sheet = await createSheet({ persistent: true });
    sheet.open();

    const handleWrap = sheet.querySelector('.d-sheet-handle-wrap');
    const panel = sheet.querySelector('.d-sheet-panel');
    const backdrop = sheet.querySelector('.d-sheet-backdrop');

    handleWrap.dispatchEvent(dragEvent('pointerdown', 100, 1000));
    handleWrap.dispatchEvent(dragEvent('pointermove', 220, 1050));
    await waitMs(20);
    handleWrap.dispatchEvent(dragEvent('pointerup', 220, 1400));

    assert.equal(sheet.isOpened, false);
    assert.equal(panel.style.transform, '');
    assert.equal(backdrop.style.opacity, '');

    await waitMs(350);
    assert.equal(sheet.isConnected, true);
    assert.equal(sheet.opened, false);
  });

  it('dSheet small drag snaps back without closing', async () => {
    const sheet = await createSheet();
    sheet.open();

    let closeCount = 0;
    sheet.addEventListener('close', () => closeCount++);

    const handleWrap = sheet.querySelector('.d-sheet-handle-wrap');
    const panel = sheet.querySelector('.d-sheet-panel');
    const backdrop = sheet.querySelector('.d-sheet-backdrop');

    handleWrap.dispatchEvent(dragEvent('pointerdown', 100, 1000));
    handleWrap.dispatchEvent(dragEvent('pointermove', 120, 2000));
    await waitMs(20);
    assert.equal(panel.style.transform, 'translateY(20px)');

    handleWrap.dispatchEvent(dragEvent('pointerup', 120, 2100));
    assert.equal(sheet.isOpened, true);
    assert.equal(sheet.opened, true);
    assert.equal(sheet.classList.contains('dragging'), false);
    assert.equal(panel.style.transform, '');
    assert.equal(backdrop.style.opacity, '');

    await waitMs(350);
    assert.equal(closeCount, 0);
    assert.equal(sheet.isOpened, true);
    assert.equal(sheet.isConnected, true);
  });

  it('dSheet upward drag resistance keeps transform below displacement', async () => {
    const sheet = await createSheet();
    sheet.open();

    const handleWrap = sheet.querySelector('.d-sheet-handle-wrap');
    const panel = sheet.querySelector('.d-sheet-panel');

    handleWrap.dispatchEvent(dragEvent('pointerdown', 200, 1000));
    handleWrap.dispatchEvent(dragEvent('pointermove', 100, 1100));
    await waitMs(20);

    const match = /translateY\((-?[\d.]+)px\)/.exec(panel.style.transform);
    assert.ok(match);
    assert.equal(Number(match[1]), -30);
    assert.ok(Math.abs(Number(match[1])) < 100);

    handleWrap.dispatchEvent(dragEvent('pointercancel', 100, 1200));
    assert.equal(panel.style.transform, '');
    assert.equal(sheet.isOpened, true);
  });

  it('dSheet pointercancel snaps back without dismissing', async () => {
    const sheet = await createSheet();
    sheet.open();

    let closeCount = 0;
    sheet.addEventListener('close', () => closeCount++);

    const handleWrap = sheet.querySelector('.d-sheet-handle-wrap');
    const panel = sheet.querySelector('.d-sheet-panel');
    const backdrop = sheet.querySelector('.d-sheet-backdrop');

    handleWrap.dispatchEvent(dragEvent('pointerdown', 100, 1000));
    handleWrap.dispatchEvent(dragEvent('pointermove', 250, 1100));
    await waitMs(20);
    assert.equal(panel.style.transform, 'translateY(78.5px)');

    handleWrap.dispatchEvent(dragEvent('pointercancel', 250, 1200));
    assert.equal(sheet.isOpened, true);
    assert.equal(panel.style.transform, '');
    assert.equal(backdrop.style.opacity, '');
    assert.equal(sheet.classList.contains('dragging'), false);

    await waitMs(350);
    assert.equal(closeCount, 0);
    assert.equal(sheet.isOpened, true);
  });

  it('dSheet fast downward release dismisses below distance threshold', async () => {
    const sheet = await createSheet();
    sheet.open();

    const handleWrap = sheet.querySelector('.d-sheet-handle-wrap');

    handleWrap.dispatchEvent(dragEvent('pointerdown', 100, 1000));
    handleWrap.dispatchEvent(dragEvent('pointermove', 130, 1030));
    handleWrap.dispatchEvent(dragEvent('pointerup', 140, 1040));

    assert.equal(sheet.isOpened, false);

    await waitMs(350);
    assert.equal(sheet.isConnected, false);
  });

  it('dSheet panel static moves node into content and restores it on close', async () => {
    const SheetCtor = customElements.get('d-sheet');
    assert.ok(SheetCtor);

    const placeholder = document.createElement('div');
    document.body.appendChild(placeholder);
    const node = document.createElement('div');
    node.textContent = 'live panel';
    node.classList.add('d-none');
    node.style.display = 'none';
    placeholder.appendChild(node);

    const sheet = SheetCtor.panel('details', node);
    const content = sheet.querySelector('.d-sheet-content');

    assert.ok(content);
    assert.equal(node.parentNode, content);
    assert.equal(node.classList.contains('d-none'), false);
    assert.equal(node.style.display, '');
    assert.ok(content.textContent.includes('details'));
    assert.equal(sheet.isOpened, true);

    sheet.close();
    assert.equal(node.parentNode, placeholder);
    assert.equal(node.classList.contains('d-none'), true);
    assert.equal(node.style.display, 'none');

    await waitMs(350);
    assert.equal(sheet.isConnected, false);
  });

  it('dSheet actions static builds buttons and click closes and fires onClick', async () => {
    const SheetCtor = customElements.get('d-sheet');
    assert.ok(SheetCtor);

    let clicked = 0;
    const sheet = SheetCtor.actions({
      title: 'track actions',
      actions: [
        { label: 'delete track', danger: true, onClick: () => { clicked++; } },
        { label: 'share track', onClick: () => {} },
      ],
    });

    const content = sheet.querySelector('.d-sheet-content');
    assert.ok(content.textContent.includes('track actions'));
    const buttons = sheet.querySelectorAll('d-button');
    assert.equal(buttons.length, 2);
    assert.ok(buttons[0].classList.contains('btn-red'));
    assert.equal(buttons[1].classList.contains('btn-red'), false);
    assert.ok(buttons[0].textContent.includes('delete track'));
    assert.equal(sheet.isOpened, true);

    buttons[0].dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(clicked, 1);
    assert.equal(sheet.isOpened, false);

    await waitMs(350);
    assert.equal(sheet.isConnected, false);
  });

  it('dSheet static panel reuses singleton sheet element', async () => {
    const SheetCtor = customElements.get('d-sheet');
    assert.ok(SheetCtor);

    const holder = document.createElement('div');
    document.body.appendChild(holder);
    const firstNode = document.createElement('div');
    firstNode.textContent = 'first panel';
    holder.appendChild(firstNode);
    const secondNode = document.createElement('div');
    secondNode.textContent = 'second panel';
    holder.appendChild(secondNode);

    const first = SheetCtor.panel('first', firstNode);
    const second = SheetCtor.panel('second', secondNode);

    assert.equal(second, first);
    assert.equal(document.querySelectorAll('d-sheet').length, 1);
    assert.equal(firstNode.parentNode, holder);
    assert.equal(secondNode.parentNode, first.querySelector('.d-sheet-content'));

    second.close();

    await waitMs(350);
    assert.equal(first.isConnected, false);
  });

  it('dSheet reuse restores moved panel node to its placeholder', async () => {
    const SheetCtor = customElements.get('d-sheet');
    assert.ok(SheetCtor);

    const holder = document.createElement('div');
    document.body.appendChild(holder);
    const panelNode = document.createElement('div');
    panelNode.textContent = 'reused panel';
    holder.appendChild(panelNode);

    const sheet = SheetCtor.panel('reused', panelNode);
    assert.equal(typeof sheet.reuse, 'function');
    assert.equal(panelNode.parentNode, sheet.querySelector('.d-sheet-content'));

    const reused = sheet.reuse();
    assert.equal(reused, sheet);
    assert.equal(panelNode.parentNode, holder);
    assert.equal(sheet.querySelector('.d-sheet-content').contains(panelNode), false);

    sheet.close();

    await waitMs(350);
    assert.equal(sheet.isConnected, false);
  });

  it('dSheet ephemeral persistent sheet stays in dom after close', async () => {
    const SheetCtor = customElements.get('d-sheet');
    assert.ok(SheetCtor);

    const sheet = SheetCtor.actions({ title: 'kept sheet', actions: [] });
    sheet.persistent = true;
    sheet.close();

    await waitMs(350);
    assert.equal(sheet.isOpened, false);
    assert.equal(sheet.isConnected, true);
  });

  it('dUtils sheet opens string content and destroys element on close', async () => {
    const sheetEl = window.dUtils.sheet('<div class="sheet-child">sheet body</div>');
    assert.ok(sheetEl);

    await mountComponent(sheetEl);
    await waitMs(30);

    assert.equal(sheetEl.isOpened, true);
    assert.equal(sheetEl.opened, true);
    const content = sheetEl.querySelector('.d-sheet-content');
    const child = sheetEl.querySelector('.sheet-child');
    assert.ok(child);
    assert.equal(child.parentNode, content);

    sheetEl.close();
    assert.equal(sheetEl.isOpened, false);

    await waitMs(350);
    assert.equal(sheetEl.isConnected, false);
  });

  it('dUtils sheet accepts node content and destroys on close even when persistent', async () => {
    const node = document.createElement('div');
    node.className = 'sheet-node';
    node.textContent = 'node body';

    let setupEl = null;
    const sheetEl = window.dUtils.sheet(node, (el) => { setupEl = el; });
    assert.equal(setupEl, sheetEl);

    await mountComponent(sheetEl);
    await waitMs(30);

    sheetEl.persistent = true;
    assert.equal(sheetEl.persistent, true);
    assert.equal(sheetEl.isOpened, true);
    assert.equal(node.parentNode, sheetEl.querySelector('.d-sheet-content'));

    sheetEl.close();

    await waitMs(350);
    assert.equal(sheetEl.isConnected, false);
  });

  it('sheet helper does not destroy when child element dispatches close event', async () => {
    let destroyed = false;
    const sheetEl = window.dUtils.sheet('<div class="sheet-child">child</div>');
    sheetEl.destroy = () => { destroyed = true; };

    const child = sheetEl.querySelector('.sheet-child');
    assert.ok(child);

    child.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    assert.equal(destroyed, false);

    await waitMs(30);

    sheetEl.dispatchEvent(new CustomEvent('close', { bubbles: false }));
    assert.equal(destroyed, true);
  });

  it('dModalOpen keyframes contain no overshoot stop', () => {
    const start = dModalCss.indexOf('@keyframes dModalOpen');
    assert.ok(start > -1);
    const rest = dModalCss.slice(start);
    const next = rest.indexOf('@keyframes', 1);
    const block = next === -1 ? rest : rest.slice(0, next);

    assert.match(block, /0%\s*\{/);
    assert.match(block, /100%\s*\{/);
    assert.equal(block.includes('70%'), false);
    assert.equal(block.includes('translateY(-1px)'), false);
  });
});
