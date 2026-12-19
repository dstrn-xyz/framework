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
const dLoaderCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dLoader.js'), 'utf8');
const dSkeletonCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dSkeleton.js'), 'utf8');
const dHamburgerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dHamburger.js'), 'utf8');
const dPopoverCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dPopover.js'), 'utf8');
const dColorPickerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dColorPicker.js'), 'utf8');
const dImageInputCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dImageInput.js'), 'utf8');
const dProgressCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dProgress.js'), 'utf8');
const dBreadcrumbCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dBreadcrumb.js'), 'utf8');
const dButtonGroupCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dButtonGroup.js'), 'utf8');
const dTooltipCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dTooltip.js'), 'utf8');
const dNavMenuCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dNavMenu.js'), 'utf8');
const dCalendarCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCalendar.js'), 'utf8');
const dDatePickerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dDatePicker.js'), 'utf8');
const dHoldButtonCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dHoldButton.js'), 'utf8');
const dKeyCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dKey.js'), 'utf8');
const dToggleCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dToggle.js'), 'utf8');
const dCodeBlockCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCodeBlock.js'), 'utf8');
const dVirtualListCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dVirtualList.js'), 'utf8');
const dIconButtonCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dIconButton.js'), 'utf8');
const dDrawerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dDrawer.js'), 'utf8');
const dMenubarCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dMenubar.js'), 'utf8');
const dSidebarCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dSidebar.js'), 'utf8');

describe('frontend visual and media components', () => {
  let teardownDom;

  beforeEach(() => {
    teardownDom = setupDomEnvironment();
    new Function(dComponentCode + '\nglobalThis.dComponent = dComponent;')();
    new Function(dLoaderCode)();
    new Function(dSkeletonCode)();
    new Function(dHamburgerCode)();
    new Function(dPopoverCode)();
    new Function(dTooltipCode)();
    new Function(dColorPickerCode)();
    new Function(dImageInputCode)();
    new Function(dProgressCode)();
    new Function(dBreadcrumbCode)();
    new Function(dButtonGroupCode)();
    new Function(dNavMenuCode)();
    new Function(dCalendarCode)();
    new Function(dDatePickerCode)();
    new Function(dHoldButtonCode)();
    new Function(dKeyCode)();
    new Function(dToggleCode)();
    new Function(dCodeBlockCode)();
    new Function(dVirtualListCode)();
    new Function(dIconButtonCode)();
    new Function(dDrawerCode)();
    new Function(dMenubarCode)();
    new Function(dSidebarCode)();
  });

  afterEach(() => {
    if (teardownDom) teardownDom();
  });

  it('dLoader initializes canvas and strokes it with the resolved color', async () => {
    const LoaderCtor = customElements.get('d-loader');
    assert.ok(LoaderCtor);

    const strokes = [];
    const origGetContext = HTMLElement.prototype.getContext;
    const OrigIntersectionObserver = globalThis.IntersectionObserver;

    HTMLElement.prototype.getContext = function (type) {
      const ctx = origGetContext.call(this, type);
      ctx.stroke = () => strokes.push(ctx.strokeStyle);
      return ctx;
    };
    globalThis.IntersectionObserver = class {
      constructor(cb) { this.cb = cb; }
      observe(target) { this.cb([{ isIntersecting: true, target }]); }
      unobserve() {}
      disconnect() {}
    };

    const loader = new LoaderCtor();
    loader.setAttribute('color', '#ff0055');
    try {
      await mountComponent(loader);
      await new Promise(r => setTimeout(r, 30));

      assert.ok(loader.querySelector('canvas'));
      assert.ok(strokes.length > 0);
      assert.equal(strokes[strokes.length - 1], '#ff0055');
    } finally {
      loader.destroy();
      HTMLElement.prototype.getContext = origGetContext;
      globalThis.IntersectionObserver = OrigIntersectionObserver;
    }
  });

  it('dSkeleton renders various types including circle, rect, text, and card', async () => {
    const SkeletonCtor = customElements.get('d-skeleton');
    assert.ok(SkeletonCtor);

    const textSk = new SkeletonCtor();
    textSk.setAttribute('type', 'text');
    textSk.setAttribute('lines', '3');
    await mountComponent(textSk);
    textSk.render();

    assert.ok(textSk.querySelector('.d-sk-text-wrap'));
    const textLines = textSk.querySelectorAll('.d-sk');
    assert.equal(textLines.length, 3);
    assert.equal(textLines[0].style.height, '1em');

    const circleSk = new SkeletonCtor();
    circleSk.setAttribute('type', 'circle');
    circleSk.setAttribute('size', '4em');
    await mountComponent(circleSk);
    circleSk.render();

    assert.ok(circleSk.querySelector('.d-sk-circle'));

    const rectSk = new SkeletonCtor();
    rectSk.setAttribute('type', 'rect');
    rectSk.setAttribute('height', '1em');
    await mountComponent(rectSk);
    rectSk.render();

    const rectDiv = rectSk.querySelector('.d-sk');
    assert.equal(rectDiv.style.height, '1em');

    const cardSk = new SkeletonCtor();
    cardSk.setAttribute('type', 'card');
    await mountComponent(cardSk);
    cardSk.render();

    assert.ok(cardSk.querySelector('.d-sk-card'));
  });

  it('dHamburger builds button and overlay with responsive toggle', async () => {
    const HamburgerCtor = customElements.get('d-hamburger');
    assert.ok(HamburgerCtor);

    const targetNav = document.createElement('nav');
    targetNav.id = 'main-nav';
    const link1 = document.createElement('a');
    link1.textContent = 'home';
    targetNav.appendChild(link1);
    document.body.appendChild(targetNav);

    const hb = new HamburgerCtor();
    hb.setAttribute('target', '#main-nav');
    await mountComponent(hb);

    const btn = hb.querySelector('.d-hamburger-btn');
    assert.ok(btn);
    const overlay = document.body.querySelector('.d-hamburger-overlay');
    assert.ok(overlay);
    assert.equal(overlay.style.display, 'none');

    btn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(overlay.style.display, 'flex');
    assert.equal(overlay.classList.contains('is-open'), true);
  });

  it('dHamburger assigns unique panel identifiers for nested submenus', async () => {
    const HamburgerCtor = customElements.get('d-hamburger');
    const targetNav = document.createElement('nav');
    targetNav.id = 'sub-nav';

    const sub1 = document.createElement('div');
    sub1.setAttribute('d-submenu', 'Settings');
    const a1 = document.createElement('a');
    a1.textContent = 'Account';
    sub1.appendChild(a1);

    const sub2 = document.createElement('div');
    sub2.setAttribute('d-submenu', 'Settings');
    const a2 = document.createElement('a');
    a2.textContent = 'Privacy';
    sub2.appendChild(a2);

    targetNav.appendChild(sub1);
    targetNav.appendChild(sub2);
    document.body.appendChild(targetNav);

    const hb = new HamburgerCtor();
    hb.setAttribute('target', '#sub-nav');
    await mountComponent(hb);
    hb.open();

    const overlay = document.body.querySelector('.d-hamburger-overlay');
    assert.ok(overlay);
    const categoryBtns = overlay.querySelectorAll('.d-hamburger-category-btn');
    assert.equal(categoryBtns.length, 2);
    const id1 = categoryBtns[0].getAttribute('data-target-panel');
    const id2 = categoryBtns[1].getAttribute('data-target-panel');
    assert.notEqual(id1, id2);

    const panel1 = overlay.querySelector(`.d-hamburger-panel[data-panel-id="${id1}"]`);
    const panel2 = overlay.querySelector(`.d-hamburger-panel[data-panel-id="${id2}"]`);
    assert.ok(panel1);
    assert.ok(panel2);
    assert.notStrictEqual(panel1, panel2);
  });

  it('dColorPicker sets initial hex color and renders inputs', async () => {
    const ColorPickerCtor = customElements.get('d-color-picker');
    assert.ok(ColorPickerCtor);

    const picker = new ColorPickerCtor();
    picker.setAttribute('value', '#00ff88');
    await mountComponent(picker);

    assert.equal(picker.value, '#00ff88');
    const input = picker.querySelector('input');
    assert.ok(input);
    assert.equal(input.hasAttribute('name'), false);
    const popover = picker.querySelector('d-popover');
    assert.ok(popover);

    picker.open();
    assert.equal(picker.isOpen, true);
    assert.equal(popover.isOpened, true);

    picker.close();
    assert.equal(picker.isOpen, false);
    assert.equal(popover.isOpened, false);
  });

  it('dImageInput initializes dropzone and handles placeholder', async () => {
    const ImageInputCtor = customElements.get('d-image-input');
    assert.ok(ImageInputCtor);

    const imgInput = new ImageInputCtor();
    imgInput.setAttribute('placeholder', 'Upload profile photo');
    await mountComponent(imgInput);

    assert.ok(imgInput.querySelector('input'));
    assert.equal(imgInput.querySelector('.d-image-title').textContent, 'Upload profile photo');
    assert.equal(imgInput.querySelector('.d-image-title').classList.contains('hidden'), false);
  });

  it('dProgress computes ratio, updates label and percentage, and emits complete once', async () => {
    const ProgressCtor = customElements.get('d-progress');
    assert.ok(ProgressCtor);

    const progress = new ProgressCtor();
    progress.setAttribute('value', '56');
    progress.setAttribute('label', 'upload progress');
    progress.setAttribute('show-value', '');
    await mountComponent(progress);

    assert.equal(progress.percentage, 56);
    assert.equal(progress.ratio, 0.56);
    assert.equal(progress.querySelector('.d-progress-label').textContent, 'upload progress');
    assert.equal(progress.querySelector('.d-progress-value').textContent, '56%');
    assert.equal(progress.classList.contains('complete'), false);

    let completeCount = 0;
    progress.addEventListener('complete', () => completeCount++);

    progress.value = 100;
    assert.equal(progress.classList.contains('complete'), true);
    assert.equal(completeCount, 1);

    progress.value = 120;
    assert.equal(progress.percentage, 100);
    assert.equal(completeCount, 1);

    progress.value = 40;
    assert.equal(progress.classList.contains('complete'), false);
    progress.value = 100;
    assert.equal(completeCount, 2);

    progress.indeterminate = true;
    assert.equal(progress.classList.contains('indeterminate'), true);
    assert.equal(progress.classList.contains('complete'), false);
    assert.equal(progress.querySelector('.d-progress-value').hasAttribute('hidden'), true);

    progress.size = '12px';
    assert.equal(progress.style.getPropertyValue('--d-progress-height'), '12px');
    progress.size = '';
    assert.equal(progress.style.getPropertyValue('--d-progress-height'), '');
  });

  it('dBreadcrumb wraps children, supports custom separators, collapses middle items, and sanitizes items prop', async () => {
    const BreadcrumbCtor = customElements.get('d-breadcrumb');
    assert.ok(BreadcrumbCtor);

    const bc = new BreadcrumbCtor();
    bc.setAttribute('max-items', '3');
    const labels = ['home', 'docs', 'frontend', 'components', 'breadcrumb'];
    for (let i = 0; i < labels.length; i++) {
      const node = document.createElement(i < labels.length - 1 ? 'a' : 'span');
      if (i < labels.length - 1) node.setAttribute('href', `/${labels[i]}`);
      node.textContent = labels[i];
      bc.appendChild(node);
    }

    await mountComponent(bc);

    assert.equal(bc.querySelectorAll('.d-breadcrumb-item').length, 4);
    assert.equal(bc.querySelectorAll('.d-breadcrumb-sep').length, 3);
    assert.ok(bc.querySelector('.d-breadcrumb-ellipsis'));
    assert.equal(bc.querySelector('.d-breadcrumb-current').textContent, 'breadcrumb');

    const popover = bc.querySelector('d-popover');
    assert.ok(popover);
    const popLinks = popover.querySelectorAll('.d-breadcrumb-popover-link');
    assert.equal(popLinks.length, 2);
    assert.equal(popLinks[0].textContent, 'docs');
    assert.equal(popLinks[1].textContent, 'frontend');

    let expanded = false;
    let collapsed = false;
    bc.addEventListener('expand', () => { expanded = true; });
    bc.addEventListener('collapse', () => { collapsed = true; });
    bc.querySelector('.d-breadcrumb-ellipsis').dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(expanded, true);
    popover.close?.();
    assert.equal(collapsed, true);

    bc.separator = '/';
    assert.equal(bc.querySelector('.d-breadcrumb-sep').textContent, '/');

    bc.items = [
      { label: 'safe', href: '/safe' },
      { label: 'unsafe', href: 'javascript:alert(1)' }
    ];
    const links = bc.querySelectorAll('a');
    assert.equal(links.length, 1);
    assert.equal(links[0].textContent, 'safe');
    bc.items = [];
    assert.equal(bc.querySelectorAll('.d-breadcrumb-item').length, 0);

    const bcWithSpaces = new BreadcrumbCtor();
    bcWithSpaces.setAttribute('max-items', '2');
    bcWithSpaces.appendChild(document.createTextNode('\n  '));
    const a1 = document.createElement('a');
    a1.textContent = 'home';
    bcWithSpaces.appendChild(a1);
    bcWithSpaces.appendChild(document.createTextNode('\n  '));
    const a2 = document.createElement('a');
    a2.textContent = 'docs';
    bcWithSpaces.appendChild(a2);
    bcWithSpaces.appendChild(document.createTextNode('\n  '));
    const s1 = document.createElement('span');
    s1.textContent = 'current';
    bcWithSpaces.appendChild(s1);
    bcWithSpaces.appendChild(document.createTextNode('\n'));
    await mountComponent(bcWithSpaces);
    assert.ok(bcWithSpaces.querySelector('.d-breadcrumb-ellipsis'));
  });

  it('dButtonGroup reflects orientation, detects nested groups, and preserves pre disabled buttons', async () => {
    const GroupCtor = customElements.get('d-buttongroup');
    assert.ok(GroupCtor);

    const group = new GroupCtor();
    const btn1 = document.createElement('button');
    btn1.textContent = 'copy';
    const btn2 = document.createElement('button');
    btn2.textContent = 'paste';
    btn2.disabled = true;
    btn2.setAttribute('disabled', '');

    group.appendChild(btn1);
    group.appendChild(btn2);
    await mountComponent(group);

    assert.equal(group.getAttribute('orientation'), 'horizontal');
    assert.equal(group.classList.contains('d-btngroup-nested'), false);

    group.orientation = 'vertical';
    assert.equal(group.getAttribute('orientation'), 'vertical');

    group.disabled = true;
    assert.equal(group.hasAttribute('disabled'), true);
    assert.equal(btn1.disabled, true);
    assert.equal(btn2.disabled, true);

    group.disabled = false;
    assert.equal(group.hasAttribute('disabled'), false);
    assert.equal(btn1.disabled, false);
    assert.equal(btn2.disabled, true);

    const holdBtn = document.createElement('d-hold-button');
    group.appendChild(holdBtn);
    group.disabled = true;
    assert.equal(holdBtn.disabled, true);
    group.disabled = false;
    assert.equal(holdBtn.disabled, false);

    const tooltip = document.createElement('d-tooltip');
    tooltip.setAttribute('text', 'edit');
    const tooltipBtn = document.createElement('button');
    tooltipBtn.className = 'btn';
    tooltipBtn.textContent = 'edit';
    tooltip.appendChild(tooltipBtn);
    group.appendChild(tooltip);
    tooltip.connectedCallback();
    await new Promise(r => setTimeout(r, 10));

    group.disabled = true;
    assert.equal(tooltip.disabled, true);
    assert.equal(tooltipBtn.disabled, true);

    group.disabled = false;
    assert.equal(tooltip.disabled, false);
    assert.equal(tooltipBtn.disabled, false);

    const triggerBtn = tooltip.querySelector('.d-tooltip-trigger button');
    assert.equal(triggerBtn, tooltipBtn);

    const picker = document.createElement('d-datepicker');
    const editableKey = document.createElement('d-key');
    editableKey.setAttribute('editable', '');
    const progEditableKey = document.createElement('d-key');
    progEditableKey.editable = true;
    const staticBadgeKey = document.createElement('d-key');
    const toggle = document.createElement('d-toggle');
    group.appendChild(picker);
    group.appendChild(editableKey);
    group.appendChild(progEditableKey);
    group.appendChild(staticBadgeKey);
    group.appendChild(toggle);
    group.disabled = true;
    assert.equal(picker.disabled, true);
    assert.equal(editableKey.disabled, true);
    assert.equal(progEditableKey.disabled, true);
    assert.equal(staticBadgeKey.disabled, false);
    assert.equal(toggle.disabled, true);
    group.disabled = false;
    assert.equal(picker.disabled, false);
    assert.equal(editableKey.disabled, false);
    assert.equal(progEditableKey.disabled, false);
    assert.equal(toggle.disabled, false);

    const outer = new GroupCtor();
    const childGroup = new GroupCtor();
    outer.appendChild(childGroup);
    await mountComponent(outer);
    assert.equal(outer.classList.contains('d-btngroup-nested'), true);

    const remountGroup = new GroupCtor();
    remountGroup.disabled = true;
    const remountBtn = document.createElement('button');
    remountBtn.textContent = 'save';
    remountGroup.appendChild(remountBtn);
    await mountComponent(remountGroup);
    assert.equal(remountBtn.disabled, true);
    remountGroup.destroy();
    assert.equal(remountBtn.disabled, false);
    remountGroup.connected();
    assert.equal(remountBtn.disabled, true);
  });

  it('dNavMenu builds horizontal triggers, opens on hover, and synchronizes shared viewport', async () => {
    const NavMenuCtor = customElements.get('d-navmenu');
    assert.ok(NavMenuCtor);

    const nav = new NavMenuCtor();

    const link = document.createElement('a');
    link.setAttribute('href', '/docs');
    link.textContent = 'docs';
    nav.appendChild(link);

    const sub = document.createElement('div');
    sub.setAttribute('d-submenu', 'products');
    const triggerSpan = document.createElement('span');
    triggerSpan.setAttribute('slot', 'trigger');
    triggerSpan.textContent = 'products';
    const contentDiv = document.createElement('div');
    contentDiv.setAttribute('slot', 'content');
    const subLink = document.createElement('a');
    subLink.setAttribute('href', '/framework');
    subLink.textContent = 'framework';
    contentDiv.appendChild(subLink);
    sub.appendChild(triggerSpan);
    sub.appendChild(contentDiv);
    nav.appendChild(sub);

    const sub2 = document.createElement('div');
    sub2.setAttribute('d-submenu', 'solutions');
    const triggerSpan2 = document.createElement('span');
    triggerSpan2.setAttribute('slot', 'trigger');
    triggerSpan2.textContent = 'solutions';
    const contentDiv2 = document.createElement('div');
    contentDiv2.setAttribute('slot', 'content');
    sub2.appendChild(triggerSpan2);
    sub2.appendChild(contentDiv2);
    nav.appendChild(sub2);

    await mountComponent(nav);

    assert.equal(nav.querySelectorAll('.d-navmenu-item').length, 3);
    assert.ok(nav.querySelectorAll('.d-navmenu-item')[0].querySelector('.d-navmenu-link'));
    assert.ok(nav.querySelectorAll('.d-navmenu-item')[1].querySelector('.d-navmenu-trigger'));
    assert.ok(nav.querySelectorAll('.d-navmenu-item')[2].querySelector('.d-navmenu-trigger'));
    assert.equal(nav.isOpened, false);

    let openedDetail = null;
    nav.addEventListener('open', (e) => {
      openedDetail = e.detail;
    });

    const triggers = nav.querySelectorAll('.d-navmenu-trigger');
    const panels = nav.querySelectorAll('.d-navmenu-panel');

    nav.open(1);
    assert.equal(nav.isOpened, true);
    assert.equal(nav.activeIndex, 1);
    assert.equal(openedDetail?.title, 'products');

    assert.equal(nav.querySelector('.d-navmenu-viewport-wrap').classList.contains('open'), true);
    assert.equal(triggers[0].classList.contains('active'), true);
    assert.equal(panels[0].classList.contains('active'), true);

    nav.open(2);
    assert.equal(panels[1].classList.contains('slide-right-in'), true);
    assert.equal(panels[0].classList.contains('slide-left-out'), true);

    nav.open(1);
    assert.equal(panels[0].classList.contains('slide-left-in'), true);
    assert.equal(panels[1].classList.contains('slide-right-out'), true);

    nav.close();
    assert.equal(nav.isOpened, false);
    assert.equal(nav.querySelector('.d-navmenu-viewport-wrap').classList.contains('open'), false);
    assert.equal(nav.querySelector('.d-navmenu-trigger').classList.contains('active'), false);
    nav.items = [];
    assert.equal(nav.querySelectorAll('.d-navmenu-item').length, 0);
  });

  it('dNavMenu integrates seamlessly with dHamburger drilldown overlay', async () => {
    const NavMenuCtor = customElements.get('d-navmenu');
    const HamburgerCtor = customElements.get('d-hamburger');

    const nav = new NavMenuCtor();
    nav.id = 'site-nav';

    const link1 = document.createElement('a');
    link1.setAttribute('href', '/features');
    link1.className = 'fs-08 text-content-d';
    link1.textContent = 'features';
    nav.appendChild(link1);

    const sub1 = document.createElement('div');
    sub1.setAttribute('d-submenu', 'framework');

    const wrapperRow = document.createElement('div');
    wrapperRow.className = 'flex-row g-1';
    const col1 = document.createElement('div');
    col1.className = 'flex-column g-05 w-50';
    const col2 = document.createElement('div');
    col2.className = 'flex-column g-05 w-50';

    const a1 = document.createElement('a');
    a1.setAttribute('href', '/arch');
    a1.className = 'd-navmenu-sublink';
    a1.textContent = 'architecture';

    const a2 = document.createElement('a');
    a2.setAttribute('href', '/bench');
    a2.className = 'd-navmenu-sublink';
    a2.textContent = 'benchmarks';

    col1.appendChild(a1);
    col2.appendChild(a2);
    wrapperRow.appendChild(col1);
    wrapperRow.appendChild(col2);
    sub1.appendChild(wrapperRow);
    nav.appendChild(sub1);

    document.body.appendChild(nav);
    await mountComponent(nav);

    const hb = new HamburgerCtor();
    hb.setAttribute('target', '#site-nav');
    hb.setAttribute('breakpoint', 'md');
    await mountComponent(hb);

    await hb.open();

    const panelContainer = document.body.querySelector('.d-hamburger-overlay').querySelector('.d-hamburger-panels');
    assert.ok(panelContainer);
    const rootPanel = panelContainer.querySelector('.d-hamburger-panel[data-panel-id="root"]');
    assert.ok(rootPanel);

    const clonedLink = rootPanel.querySelector('a');
    assert.ok(clonedLink);
    assert.equal(clonedLink.classList.contains('fs-08'), false);
    assert.equal(clonedLink.classList.contains('d-hamburger-link'), true);

    const categoryBtn = rootPanel.querySelector('.d-hamburger-category-btn');
    assert.ok(categoryBtn);
    assert.equal(categoryBtn.getAttribute('data-target-title'), 'framework');

    const subPanelId = categoryBtn.getAttribute('data-target-panel');
    const subPanel = panelContainer.querySelector(`.d-hamburger-panel[data-panel-id="${subPanelId}"]`);
    assert.ok(subPanel);

    const subLinks = subPanel.querySelectorAll('a');
    assert.equal(subLinks.length, 2);
    assert.equal(subPanel.children.length, 2);
    assert.equal(subLinks[0].textContent, 'architecture');
    assert.equal(subLinks[1].textContent, 'benchmarks');

    await hb.close();
  });

  it('dCalendar renders month grid and selects single date', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('year', '2026');
    cal.setAttribute('month', '11');
    cal.setAttribute('mode', 'single');

    let changedVal = null;
    cal.addEventListener('change', (e) => {
      changedVal = e.detail?.value;
    });

    await mountComponent(cal);

    const caption = cal.querySelector('.d-cal-caption');
    assert.ok(caption);
    assert.ok(caption.textContent.includes('2026'));

    const day19 = cal.querySelector('.d-cal-day[day-date="2026-11-19"]');
    assert.ok(day19);
    assert.equal(day19.classList.contains('is-selected'), false);

    day19.dispatchEvent(new Event('click', { bubbles: true }));

    assert.equal(cal.value, '2026-11-19');
    assert.equal(changedVal, '2026-11-19');
    assert.equal(day19.classList.contains('is-selected'), true);

    const earlyDate = CalendarCtor.parseIso('0045-05-12');
    assert.ok(earlyDate);
    assert.equal(earlyDate.getFullYear(), 45);
  });

  it('dCalendar supports range mode, multiple selection, and month navigation', async () => {
    const CalendarCtor = customElements.get('d-calendar');

    const rangeCal = new CalendarCtor();
    rangeCal.setAttribute('year', '2026');
    rangeCal.setAttribute('month', '11');
    rangeCal.setAttribute('mode', 'range');
    await mountComponent(rangeCal);

    const day10 = rangeCal.querySelector('.d-cal-day[day-date="2026-11-10"]');
    const day15 = rangeCal.querySelector('.d-cal-day[day-date="2026-11-15"]');
    const day12 = rangeCal.querySelector('.d-cal-day[day-date="2026-11-12"]');

    assert.ok(day10);
    assert.ok(day15);
    assert.ok(day12);

    day10.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(rangeCal.value, '2026-11-10');

    const disabledDay = rangeCal.querySelector('.d-cal-day[day-date="2026-11-11"]');
    disabledDay.disabled = true;
    disabledDay.dispatchEvent(new Event('pointerover', { bubbles: true }));
    assert.equal(disabledDay.classList.contains('is-range-middle'), false);
    assert.equal(disabledDay.classList.contains('is-range-end'), false);

    const hoverDay = rangeCal.querySelector('.d-cal-day[day-date="2026-11-13"]');
    hoverDay.dispatchEvent(new Event('pointerover', { bubbles: true }));
    assert.equal(hoverDay.classList.contains('is-range-end'), true);
    assert.equal(disabledDay.classList.contains('is-range-middle'), true);

    day15.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(rangeCal.value, '2026-11-10,2026-11-15');
    assert.equal(day10.classList.contains('is-range-start'), true);
    assert.equal(day12.classList.contains('is-range-middle'), true);
    assert.equal(day15.classList.contains('is-range-end'), true);

    let monthEvent = null;
    rangeCal.addEventListener('month-change', (e) => {
      monthEvent = e.detail;
    });

    const nextBtn = rangeCal.querySelector('.d-cal-nav-btn.next');
    nextBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(monthEvent?.month, 12);
    assert.equal(monthEvent?.year, 2026);
  });

  it('dCalendar switches to month and year views on header text click and formats two letter weekdays', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('year', '2026');
    cal.setAttribute('month', '11');
    await mountComponent(cal);

    const weekdays = Array.from(cal.querySelectorAll('.d-cal-weekday')).map(w => w.textContent.trim());
    assert.deepEqual(weekdays, ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']);

    const monthBtn = cal.querySelector('.d-cal-title-btn.month-btn');
    assert.ok(monthBtn);
    monthBtn.dispatchEvent(new Event('click', { bubbles: true }));

    assert.equal(cal.viewMode, 'months');
    const monthPickerBtns = cal.querySelectorAll('.d-cal-picker-btn');
    assert.equal(monthPickerBtns.length, 12);

    monthPickerBtns[3].dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(cal.viewMode, 'days');

    const yearBtn = cal.querySelector('.d-cal-title-btn.year-btn');
    assert.ok(yearBtn);
    yearBtn.dispatchEvent(new Event('click', { bubbles: true }));

    assert.equal(cal.viewMode, 'years');
    const yearPickerBtns = cal.querySelectorAll('.d-cal-picker-btn');
    assert.equal(yearPickerBtns.length, 12);

    const targetYearBtn = Array.from(yearPickerBtns).find(b => b.textContent.trim() === '2028');
    assert.ok(targetYearBtn);
    targetYearBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(cal.viewMode, 'months');
  });

  it('dCodeBlock renders title, language badge, line numbers, and tokenizes raw code', async () => {
    const CodeBlockCtor = customElements.get('d-codeblock');
    assert.ok(CodeBlockCtor);

    const cb = new CodeBlockCtor();
    cb.setAttribute('title', 'server.js');
    cb.setAttribute('lang', 'javascript');
    cb.code = 'const port = 3000;\nfunction start() {\n  return port;\n}';
    await mountComponent(cb);

    assert.equal(cb.querySelector('.d-cb-title')?.textContent, 'server.js');
    assert.equal(cb.querySelector('.d-cb-lang-badge')?.textContent, 'javascript');
    assert.equal(cb.querySelectorAll('.d-cb-row').length, 4);
    assert.equal(cb.querySelectorAll('.d-cb-ln').length, 4);

    const keywords = Array.from(cb.querySelectorAll('.d-cb-keyword')).map(k => k.textContent);
    assert.ok(keywords.includes('const'));
    assert.ok(keywords.includes('function'));
    assert.ok(keywords.includes('return'));

    const numbers = Array.from(cb.querySelectorAll('.d-cb-number')).map(n => n.textContent);
    assert.ok(numbers.includes('3000'));

    let copiedDetail = null;
    cb.addEventListener('copy', (e) => { copiedDetail = e.detail; });
    cb.copy();
    assert.ok(copiedDetail);
    assert.equal(copiedDetail.text, 'const port = 3000;\nfunction start() {\n  return port;\n}');

    cb.wrap = true;
    assert.equal(cb.classList.contains('wrap'), true);

    cb.codeFontSize = '13px';
    assert.equal(cb.querySelector('.d-cb-pre')?.style.fontSize, '13px');
  });

  it('dCodeBlock supports diff mode, line highlighting, and renders rows itself', async () => {
    const CodeBlockCtor = customElements.get('d-codeblock');
    const cb = new CodeBlockCtor();
    cb.setAttribute('diff', '');
    cb.setAttribute('highlight', '2,4-5');
    cb.code = ' unchanged\n+added line\n unchanged\n highlighted 4\n highlighted 5';
    await mountComponent(cb);

    const rows = cb.querySelectorAll('.d-cb-row');
    assert.equal(rows.length, 5);
    assert.ok(rows[1].classList.contains('is-diff-add'));
    assert.ok(rows[1].classList.contains('is-highlighted'));
    assert.ok(!rows[2].classList.contains('is-highlighted'));
    assert.ok(rows[3].classList.contains('is-highlighted'));
    assert.ok(rows[4].classList.contains('is-highlighted'));

    const rawCb = new CodeBlockCtor();
    rawCb.textContent = 'first line\n\nthird line';
    await mountComponent(rawCb);

    assert.equal(rawCb.querySelectorAll('.d-cb-row').length, 3);
    assert.equal(rawCb.querySelectorAll('.d-cb-line')[1].textContent, '');
    assert.equal(rawCb.codeText, 'first line\n\nthird line');

    const boundedCb = new CodeBlockCtor();
    boundedCb.setAttribute('highlight', '1-999999999');
    boundedCb.code = 'line 1\nline 2';
    await mountComponent(boundedCb);
    assert.equal(boundedCb.querySelectorAll('.d-cb-row.is-highlighted').length, 0);
  });

  it('dNavMenu preserves content container attributes, sanitizes unsafe links, and supports reconnection', async () => {
    const NavMenuCtor = customElements.get('d-navmenu');
    const nav = new NavMenuCtor();

    const sub = document.createElement('div');
    sub.setAttribute('d-submenu', 'components');
    const trigger = document.createElement('span');
    trigger.setAttribute('slot', 'trigger');
    trigger.textContent = 'components';
    const content = document.createElement('div');
    content.setAttribute('slot', 'content');
    content.className = 'flex-row g-1';
    content.style.width = '380px';

    const safeLink = document.createElement('a');
    safeLink.setAttribute('href', '/components/buttons');
    safeLink.textContent = 'buttons';

    const unsafeLink = document.createElement('a');
    unsafeLink.setAttribute('href', 'javascript:alert(1)');
    unsafeLink.textContent = 'unsafe';

    content.appendChild(safeLink);
    content.appendChild(unsafeLink);
    sub.appendChild(trigger);
    sub.appendChild(content);
    nav.appendChild(sub);

    await mountComponent(nav);

    const renderedPanel = nav.querySelector('.d-navmenu-panel');
    assert.ok(renderedPanel);
    const contentDiv = renderedPanel.querySelector('.flex-row.g-1');
    assert.ok(contentDiv);
    assert.equal(contentDiv.style.width, '380px');

    const links = contentDiv.querySelectorAll('a');
    assert.equal(links.length, 2);
    assert.equal(links[0].getAttribute('href'), '/components/buttons');
    assert.equal(links[1].getAttribute('href'), null);

    nav.remove();
    document.body.appendChild(nav);
    nav.connectedCallback();

    const reconnectedPanel = nav.querySelector('.d-navmenu-panel');
    assert.ok(reconnectedPanel);
    assert.ok(reconnectedPanel.querySelector('.flex-row.g-1'));

    const declarativeNav = new NavMenuCtor();
    const subWithoutSlots = document.createElement('div');
    subWithoutSlots.setAttribute('d-submenu', 'features');
    const directLink1 = document.createElement('a');
    directLink1.setAttribute('href', '/f1');
    directLink1.textContent = 'feature 1';
    const directLink2 = document.createElement('a');
    directLink2.setAttribute('href', '/f2');
    directLink2.textContent = 'feature 2';
    subWithoutSlots.appendChild(directLink1);
    subWithoutSlots.appendChild(directLink2);
    declarativeNav.appendChild(subWithoutSlots);
    await mountComponent(declarativeNav);

    const panelLinks = declarativeNav.querySelector('.d-navmenu-panel').querySelectorAll('a');
    assert.equal(panelLinks.length, 2);
    assert.equal(panelLinks[0].textContent, 'feature 1');
    assert.equal(panelLinks[1].textContent, 'feature 2');

    const programmaticNav = new NavMenuCtor();
    programmaticNav.items = [
      {
        label: 'menu',
        items: [
          { label: 'item 1', href: '/item1' },
          { label: 'item 2', href: '/item2', link: false }
        ]
      }
    ];
    await mountComponent(programmaticNav);
    const progLinks = programmaticNav.querySelector('.d-navmenu-panel').querySelectorAll('a');
    assert.equal(progLinks.length, 2);
    assert.equal(progLinks[0].hasAttribute('d-link'), true);
    assert.equal(progLinks[1].hasAttribute('d-link'), false);
  });

  it('dCalendar advances one month per click, clears hover state on pointerleave, and supports reconnection', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('year', '2026');
    cal.setAttribute('month', '11');
    cal.setAttribute('mode', 'range');
    await mountComponent(cal);

    let monthEvents = 0;
    cal.addEventListener('month-change', () => monthEvents++);

    const nextBtn = cal.querySelector('.d-cal-nav-btn.next');
    assert.ok(nextBtn);
    nextBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(monthEvents, 1);
    const nextBtn2 = cal.querySelector('.d-cal-nav-btn.next');
    assert.ok(nextBtn2);
    nextBtn2.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(monthEvents, 2);

    const day10 = cal.querySelector('.d-cal-day[day-date="2027-01-10"]');
    assert.ok(day10);
    day10.dispatchEvent(new Event('click', { bubbles: true }));
    const hoveredDay = cal.querySelector('.d-cal-day[day-date="2027-01-25"]');
    assert.ok(hoveredDay);
    hoveredDay.dispatchEvent(new Event('pointerover', { bubbles: true }));
    assert.equal(hoveredDay.classList.contains('is-range-end'), true);

    cal.dispatchEvent(new Event('pointerleave'));
    assert.equal(hoveredDay.classList.contains('is-range-end'), false);

    cal.remove();
    document.body.appendChild(cal);
    cal.connectedCallback();

    const day15 = cal.querySelector('.d-cal-day[day-date="2027-01-15"]');
    assert.ok(day15);
    day15.dispatchEvent(new Event('click', { bubbles: true }));
    assert.ok(cal.value.includes('2027-01-15'));
  });

  it('dCodeBlock handles DOM reconnection idempotently', async () => {
    const CodeBlockCtor = customElements.get('d-codeblock');
    const cb = new CodeBlockCtor();
    cb.code = 'const active = true;';
    await mountComponent(cb);

    let copyCount = 0;
    cb.addEventListener('copy', () => copyCount++);

    const copyBtn = cb.querySelector('.d-cb-copy-btn');
    assert.ok(copyBtn);
    copyBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(copyCount, 1);

    cb.remove();
    document.body.appendChild(cb);
    cb.connectedCallback();

    const reconnectedBtn = cb.querySelector('.d-cb-copy-btn');
    assert.ok(reconnectedBtn);
    reconnectedBtn.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(copyCount, 2);
  });

  it('dBreadcrumb sanitizes unsafe links from light DOM children', async () => {
    const BreadcrumbCtor = customElements.get('d-breadcrumb');
    const bc = new BreadcrumbCtor();

    const safeLink = document.createElement('a');
    safeLink.setAttribute('href', '/dashboard');
    safeLink.textContent = 'dashboard';

    const unsafeLink = document.createElement('a');
    unsafeLink.setAttribute('href', 'javascript:alert(1)');
    unsafeLink.textContent = 'attack';

    const evasionLink = document.createElement('a');
    evasionLink.setAttribute('href', 'java\tscript:alert(2)');
    evasionLink.textContent = 'evasion';

    bc.appendChild(safeLink);
    bc.appendChild(unsafeLink);
    bc.appendChild(evasionLink);
    await mountComponent(bc);

    const renderedLinks = bc.querySelectorAll('a');
    assert.equal(renderedLinks[0].getAttribute('href'), '/dashboard');
    assert.equal(renderedLinks[1].hasAttribute('href'), false);
    assert.equal(renderedLinks[2].hasAttribute('href'), false);
  });

  it('dBreadcrumb preserves light DOM children across disconnection and reconnection', async () => {
    const BreadcrumbCtor = customElements.get('d-breadcrumb');
    const bc = new BreadcrumbCtor();
    bc.setAttribute('max-items', '2');

    const l1 = document.createElement('a');
    l1.setAttribute('href', '/home');
    l1.textContent = 'home';

    const l2 = document.createElement('a');
    l2.setAttribute('href', '/middle');
    l2.textContent = 'middle';

    const l3 = document.createElement('span');
    l3.textContent = 'page';

    bc.appendChild(l1);
    bc.appendChild(l2);
    bc.appendChild(l3);
    await mountComponent(bc);

    assert.ok(bc.querySelector('.d-breadcrumb-ellipsis'));

    bc.remove();
    await new Promise(r => setTimeout(r, 120));
    document.body.appendChild(bc);
    await mountComponent(bc);

    const items = bc.querySelectorAll('.d-breadcrumb-item');
    assert.ok(items.length >= 2);

    const popover = bc.querySelector('d-popover');
    assert.ok(popover);
    popover.open();
    assert.equal(popover.isOpened, true);
    const popLink = popover.querySelector('.d-breadcrumb-popover-link');
    assert.ok(popLink);
    popLink.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(popover.isOpened, false);
  });

  it('dNavMenu aligns the shared viewport to the active trigger with custom alignment', async () => {
    const NavMenuCtor = customElements.get('d-navmenu');
    const nav = new NavMenuCtor();
    nav.setAttribute('align', 'start');

    const sub = document.createElement('div');
    sub.setAttribute('d-submenu', 'items');
    const trigger = document.createElement('span');
    trigger.setAttribute('slot', 'trigger');
    trigger.textContent = 'menu';
    const content = document.createElement('div');
    content.setAttribute('slot', 'content');
    content.textContent = 'panel content';
    sub.appendChild(trigger);
    sub.appendChild(content);
    nav.appendChild(sub);

    await mountComponent(nav);

    const root = nav.querySelector('.d-navmenu-root');
    const triggerBtn = nav.querySelector('.d-navmenu-trigger');
    const panel = nav.querySelector('.d-navmenu-panel');
    const viewportWrap = nav.querySelector('.d-navmenu-viewport-wrap');
    assert.ok(root);
    assert.ok(triggerBtn);
    assert.ok(panel);
    assert.ok(viewportWrap);

    root.getBoundingClientRect = () => ({ left: 100, right: 500, width: 400, height: 40 });
    triggerBtn.getBoundingClientRect = () => ({ left: 120, right: 200, width: 80, height: 36 });
    Object.defineProperty(panel, 'offsetWidth', { value: 200, configurable: true });
    Object.defineProperty(panel, 'offsetHeight', { value: 100, configurable: true });

    nav.open(0);
    assert.equal(viewportWrap.style.transform, 'translateX(20px)');

    nav.close();
    nav.align = 'end';
    nav.open(0);
    assert.equal(viewportWrap.style.transform, 'translateX(-100px)');
  });

  it('dCalendar navigates visible month on programmatic value change across months', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.year = 2026;
    cal.month = 11;
    await mountComponent(cal);

    assert.ok(cal.querySelector('.d-cal-day[day-date="2026-11-01"]'));
    assert.ok(cal.querySelector('.d-cal-caption').textContent.includes('2026'));

    cal.value = '2027-04-15';
    assert.ok(cal.querySelector('.d-cal-caption').textContent.includes('2027'));
    assert.ok(cal.querySelector('.d-cal-day[day-date="2027-04-01"]'));
    const dayBtn = cal.querySelector('.d-cal-day[day-date="2027-04-15"]');
    assert.ok(dayBtn);
    assert.ok(dayBtn.classList.contains('is-selected'));
  });

  it('dCodeBlock initializes wrap class on mount and reacts to wrap updates', async () => {
    const CodeBlockCtor = customElements.get('d-codeblock');
    const cb = new CodeBlockCtor();
    cb.wrap = true;
    cb.code = 'const foo = 1;';
    await mountComponent(cb);
    assert.ok(cb.classList.contains('wrap'));
    cb.wrap = false;
    assert.ok(!cb.classList.contains('wrap'));
  });

  it('dCalendar handles arrow navigation across month boundaries and mode updates', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.year = 2026;
    cal.month = 11;
    await mountComponent(cal);

    let monthChanged = false;
    cal.addEventListener('month-change', () => {
      monthChanged = true;
    });

    const initialFocusable = cal.querySelector('.d-cal-day[tabindex="0"]');
    assert.ok(initialFocusable);

    const dayBtn = cal.querySelector('.d-cal-day[day-date="2026-11-30"]');
    assert.ok(dayBtn);
    dayBtn.focus();
    dayBtn.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'ArrowRight' }));

    const decemberFirst = cal.querySelector('.d-cal-day[day-date="2026-12-01"]');
    assert.ok(decemberFirst);
    assert.equal(decemberFirst.classList.contains('is-outside'), false);
    assert.ok(monthChanged);

    await new Promise(resolve => setTimeout(resolve, 0));

    const nextFocusable = cal.querySelector('.d-cal-day[tabindex="0"]');
    assert.ok(nextFocusable);
    assert.equal(nextFocusable.getAttribute('day-date'), '2026-12-01');

    cal.mode = 'range';
    assert.equal(cal.mode, 'range');
    assert.ok(cal.querySelector('.d-cal-day[tabindex="0"]'));
  });

  it('dNavMenu rebuilds menu triggers on dynamic orientation change', async () => {
    const NavMenuCtor = customElements.get('d-navmenu');
    const nav = new NavMenuCtor();
    nav.orientation = 'horizontal';
    const link = document.createElement('a');
    link.href = '#home';
    link.textContent = 'Home';
    nav.appendChild(link);
    await mountComponent(nav);

    const root = nav.querySelector('.d-navmenu-root');
    assert.ok(root.classList.contains('orient-horizontal'));
    nav.orientation = 'vertical';
    const updatedRoot = nav.querySelector('.d-navmenu-root');
    assert.ok(updatedRoot.classList.contains('orient-vertical'));

    const triggerLink = updatedRoot.querySelector('.d-navmenu-link');
    const pill = nav.querySelector('.d-navmenu-pill');
    triggerLink.getBoundingClientRect = () => ({ left: 10, top: 20, width: 80, height: 35 });
    nav.querySelector('.d-navmenu-list').getBoundingClientRect = () => ({ left: 10, top: 10, width: 200, height: 400 });
    triggerLink.dispatchEvent(new Event('pointerenter', { bubbles: true }));
    assert.equal(pill.style.height, '35px');
    assert.equal(pill.style.transform, 'translate(0px, 10px)');

    nav.orientation = 'horizontal';
    nav.querySelector('.d-navmenu-list').getBoundingClientRect = () => ({ left: 10, top: 10, width: 200, height: 400 });
    const hTriggerLink = nav.querySelector('.d-navmenu-link');
    hTriggerLink.getBoundingClientRect = () => ({ left: 10, top: 20, width: 80, height: 35 });
    hTriggerLink.dispatchEvent(new Event('pointerenter', { bubbles: true }));
    const hPill = nav.querySelector('.d-navmenu-pill');
    assert.equal(hPill.style.height, '');
    assert.equal(hPill.style.transform, 'translateX(0px)');
  });

  it('dVirtualList initializes default props and creates bottom anchor', async () => {
    const VirtualListCtor = customElements.get('d-virtual-list');
    assert.ok(VirtualListCtor);

    const list = new VirtualListCtor();
    assert.equal(list.itemSize, '52px');
    assert.equal(list.buffer, '600px 0px 600px 0px');
    assert.equal(list.threshold, 500);
    assert.equal(list.cooldown, 250);
    assert.equal(list.scrollParent, '');

    await mountComponent(list);
    assert.equal(list.style.display, 'block');
    assert.ok(list.bottomAnchor);
    assert.equal(list.bottomAnchor.getAttribute('data-no-virtualize'), 'true');
    const lastChild = list.lastElementChild || (list.children && list.children[list.children.length - 1]);
    assert.equal(lastChild, list.bottomAnchor);
  });

  it('dVirtualList normalizes numeric dimensions and updates item sizes dynamically', async () => {
    const VirtualListCtor = customElements.get('d-virtual-list');
    const list = new VirtualListCtor();
    list.setAttribute('item-size', '80');

    const item1 = document.createElement('div');
    item1.textContent = 'item 1';
    list.appendChild(item1);

    await mountComponent(list);
    assert.equal(item1.style.containIntrinsicSize, 'auto 80px');

    list.itemSize = '96px';
    assert.equal(item1.style.containIntrinsicSize, 'auto 96px');
  });

  it('dVirtualList resolves scroll parent correctly', async () => {
    const VirtualListCtor = customElements.get('d-virtual-list');
    const list = new VirtualListCtor();

    const plainWrapper = document.createElement('div');
    plainWrapper.appendChild(list);
    document.body.appendChild(plainWrapper);
    await mountComponent(list);

    assert.equal(list.findScrollParent(), null);

    const scrollContainer = document.createElement('div');
    scrollContainer.classList.add('overflow-y-auto');
    scrollContainer.appendChild(list);
    document.body.appendChild(scrollContainer);

    assert.equal(list.findScrollParent(), scrollContainer);

    const customTarget = document.createElement('div');
    customTarget.id = 'custom-scroller';
    document.body.appendChild(customTarget);

    list.scrollParent = '#custom-scroller';
    assert.equal(list.findScrollParent(), customTarget);
  });

  it('dVirtualList emits reachbottom and respects cooldown', async () => {
    const VirtualListCtor = customElements.get('d-virtual-list');
    const list = new VirtualListCtor();
    list.cooldown = 100;
    list.threshold = 400;

    let reachCount = 0;
    let lastDetail = null;

    list.on('reachbottom', (detail) => {
      reachCount++;
      lastDetail = detail;
    });

    await mountComponent(list);

    list.triggerReachBottom(150);
    assert.equal(reachCount, 1);
    assert.equal(lastDetail.distance, 150);
    assert.equal(lastDetail.threshold, 400);

    list.triggerReachBottom(120);
    assert.equal(reachCount, 1);
  });

  it('dVirtualList cleans up styles and observers on destroy', async () => {
    const VirtualListCtor = customElements.get('d-virtual-list');
    const list = new VirtualListCtor();

    const item = document.createElement('div');
    item.textContent = 'test';
    list.appendChild(item);

    await mountComponent(list);
    assert.ok(item.style.containIntrinsicSize);

    list.destroy();
    assert.equal(item.style.contentVisibility, '');
    assert.equal(item.style.containIntrinsicSize, '');
    assert.equal(list.bottomAnchor, null);
  });

  it('dCalendar ignores keyboard navigation and selection when disabled', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('value', '2026-11-15');
    cal.setAttribute('disabled', '');
    document.body.appendChild(cal);
    await mountComponent(cal);

    const dayBtn = cal.querySelector('.d-cal-day');
    assert.ok(dayBtn);

    let changes = 0;
    cal.addEventListener('change', () => changes++);

    const keyEv = new Event('keydown', { bubbles: true, cancelable: true });
    keyEv.key = 'ArrowRight';
    dayBtn.dispatchEvent(keyEv);

    assert.equal(cal.value, '2026-11-15');
    assert.equal(changes, 0);
  });

  it('dCalendar restores day button interactivity and tabindex when enabled after disabled mount', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('value', '2026-11-15');
    cal.setAttribute('min', '2026-11-10');
    cal.setAttribute('disabled', '');
    document.body.appendChild(cal);
    await mountComponent(cal);

    const initialDay = cal.querySelector('.d-cal-day[day-date="2026-11-16"]');
    const initialNav = cal.querySelector('.d-cal-nav-btn.prev');
    assert.equal(initialDay.disabled, true);
    assert.equal(initialNav.disabled, true);
    assert.equal(cal.querySelector('.d-cal-day[tabindex="0"]'), null);

    cal.disabled = false;

    const enabledDay = cal.querySelector('.d-cal-day[day-date="2026-11-16"]');
    const outOfBoundsDay = cal.querySelector('.d-cal-day[day-date="2026-11-05"]');
    const enabledNav = cal.querySelector('.d-cal-nav-btn.prev');
    assert.equal(enabledDay.disabled, false);
    assert.equal(outOfBoundsDay.disabled, true);
    assert.equal(enabledNav.disabled, false);
    assert.ok(cal.querySelector('.d-cal-day[tabindex="0"]'));

    enabledDay.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(cal.value, '2026-11-16');

    cal.disabled = true;
    assert.equal(cal.querySelector('.d-cal-day[tabindex="0"]'), null);
    assert.equal(cal.querySelector('.d-cal-nav-btn.prev').disabled, true);
  });

  it('dImageInput revokes blob url on destroy and recreates preview when reconnected', async () => {
    if (typeof File === 'undefined') return;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;
    const revoked = [];
    URL.createObjectURL = () => `blob:mock-${++seq}`;
    URL.revokeObjectURL = (url) => revoked.push(url);

    try {
      const ImgCtor = customElements.get('d-image-input');
      const imgInput = new ImgCtor();
      await mountComponent(imgInput);

      imgInput.value = new File(['abc'], 'photo.png', { type: 'image/png' });
      assert.equal(imgInput.preview, 'blob:mock-1');
      assert.equal(imgInput.querySelector('.d-image-img').getAttribute('src'), 'blob:mock-1');

      imgInput.destroy();
      assert.ok(revoked.includes('blob:mock-1'));
      assert.equal(imgInput.preview, '');
      assert.equal(imgInput.querySelector('.d-image-img').hasAttribute('src'), false);

      imgInput.connected();
      assert.equal(imgInput.preview, 'blob:mock-2');
      assert.equal(imgInput.querySelector('.d-image-img').src, 'blob:mock-2');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('dImageInput syncs aspect-ratio prop to css variable and defers src clearing until fade completes', async () => {
    if (typeof File === 'undefined') return;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;
    const revoked = [];
    URL.createObjectURL = () => `blob:fade-${++seq}`;
    URL.revokeObjectURL = (url) => revoked.push(url);

    try {
      const ImgCtor = customElements.get('d-image-input');
      const imgInput = new ImgCtor();
      imgInput.setAttribute('aspect-ratio', '1 / 1');
      await mountComponent(imgInput);

      assert.equal(imgInput.style.getPropertyValue('--d-image-aspect'), '1 / 1');
      imgInput.aspectRatio = '4 / 3';
      assert.equal(imgInput.style.getPropertyValue('--d-image-aspect'), '4 / 3');
      imgInput.aspectRatio = '';
      assert.equal(imgInput.style.getPropertyValue('--d-image-aspect'), '');

      const img = imgInput.querySelector('.d-image-img');
      assert.ok(img);

      imgInput.value = new File(['abc'], 'photo.png', { type: 'image/png' });
      assert.equal(img.getAttribute('src'), 'blob:fade-1');
      assert.equal(img.classList.contains('visible'), true);

      imgInput.reset();
      assert.equal(imgInput.preview, '');
      assert.equal(img.classList.contains('visible'), false);
      assert.equal(img.getAttribute('src'), 'blob:fade-1');
      assert.equal(revoked.includes('blob:fade-1'), false);

      const ev = new Event('transitionend', { bubbles: true });
      ev.propertyName = 'opacity';
      img.dispatchEvent(ev);
      assert.equal(img.hasAttribute('src'), false);
      assert.equal(revoked.includes('blob:fade-1'), true);

      imgInput.value = new File(['xyz'], 'second.png', { type: 'image/png' });
      imgInput.reset();
      assert.equal(img.getAttribute('src'), 'blob:fade-2');
      imgInput.value = new File(['next'], 'third.png', { type: 'image/png' });
      assert.equal(revoked.includes('blob:fade-2'), true);
      assert.equal(img.getAttribute('src'), 'blob:fade-3');

      imgInput.reset();
      await new Promise(r => setTimeout(r, 460));
      assert.equal(img.hasAttribute('src'), false);
      assert.equal(revoked.includes('blob:fade-3'), true);

      const midFade = new ImgCtor();
      await mountComponent(midFade);
      const midImg = midFade.querySelector('.d-image-img');
      midFade.value = new File(['mid'], 'mid.png', { type: 'image/png' });
      midFade.reset();
      assert.equal(midImg.getAttribute('src'), 'blob:fade-4');
      midFade.destroy();
      assert.equal(midImg.hasAttribute('src'), false);
      assert.equal(revoked.includes('blob:fade-4'), true);

      const origGetComputedStyle = globalThis.getComputedStyle;
      globalThis.getComputedStyle = () => ({ transitionDuration: '0s, 0s', transitionProperty: 'opacity, transform' });
      try {
        const instant = new ImgCtor();
        await mountComponent(instant);
        const instantImg = instant.querySelector('.d-image-img');
        instant.value = new File(['fast'], 'fast.png', { type: 'image/png' });
        instant.reset();
        assert.equal(instantImg.hasAttribute('src'), false);
        assert.equal(revoked.includes('blob:fade-5'), true);

        globalThis.getComputedStyle = () => ({ transitionDuration: '0.4s', transitionProperty: 'transform' });
        const transformOnly = new ImgCtor();
        await mountComponent(transformOnly);
        const transformImg = transformOnly.querySelector('.d-image-img');
        transformOnly.value = new File(['t'], 't.png', { type: 'image/png' });
        transformOnly.reset();
        assert.equal(transformImg.hasAttribute('src'), false);
        assert.equal(revoked.includes('blob:fade-6'), true);

        globalThis.getComputedStyle = () => ({ transitionDuration: '0.04s', transitionDelay: '0.06s', transitionProperty: 'transform, opacity' });
        const delayed = new ImgCtor();
        await mountComponent(delayed);
        const delayedImg = delayed.querySelector('.d-image-img');
        delayed.value = new File(['d'], 'd.png', { type: 'image/png' });
        delayed.reset();
        await new Promise(r => setTimeout(r, 60));
        assert.equal(delayedImg.hasAttribute('src'), true);
        await new Promise(r => setTimeout(r, 90));
        assert.equal(delayedImg.hasAttribute('src'), false);
        assert.equal(revoked.includes('blob:fade-7'), true);

        const unshown = new ImgCtor();
        await mountComponent(unshown);
        const unshownImg = unshown.querySelector('.d-image-img');
        unshown.value = new File(['u'], 'u.png', { type: 'image/png' });
        unshownImg.classList.remove('visible');
        unshown.reset();
        assert.equal(unshownImg.hasAttribute('src'), false);
        assert.equal(revoked.includes('blob:fade-8'), true);
      } finally {
        globalThis.getComputedStyle = origGetComputedStyle;
      }
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('reflects syncAttr CSS props while skipping non syncAttr prop writes', async () => {
    const KeyCtor = customElements.get('d-key');
    const keyEl = new KeyCtor();
    await mountComponent(keyEl);
    keyEl.editable = true;
    keyEl.value = 'cmd+k';
    assert.equal(keyEl.hasAttribute('editable'), true);
    assert.equal(keyEl.hasAttribute('value'), false);

    const DrawerCtor = customElements.get('d-drawer');
    const drawer = new DrawerCtor();
    await mountComponent(drawer);
    drawer.direction = 'right';
    assert.equal(drawer.getAttribute('direction'), 'right');

    const PopoverCtor = customElements.get('d-popover');
    const popover = new PopoverCtor();
    await mountComponent(popover);
    popover.unstyled = true;
    popover.matchWidth = true;
    assert.equal(popover.hasAttribute('unstyled'), true);
    assert.equal(popover.hasAttribute('match-width'), true);

    const MenubarCtor = customElements.get('d-menubar');
    const menubar = new MenubarCtor();
    await mountComponent(menubar);
    menubar.disabled = true;
    assert.equal(menubar.hasAttribute('disabled'), true);

    const CodeCtor = customElements.get('d-codeblock');
    const code = new CodeCtor();
    await mountComponent(code);
    code.wrap = true;
    assert.equal(code.hasAttribute('wrap'), true);

    const SidebarCtor = customElements.get('d-sidebar');
    const sidebar = new SidebarCtor();
    await mountComponent(sidebar);
    sidebar.contained = true;
    assert.equal(sidebar.hasAttribute('contained'), true);
  });

  it('dIconButton triggers selection haptic on click and blocks disabled clicks', async () => {
    const hapticCalls = [];
    globalThis.haptic = (type, target) => hapticCalls.push({ type, target });

    try {
      const BtnCtor = customElements.get('d-icon-button');
      const btn = new BtnCtor();
      await mountComponent(btn);

      const enabledEv = new Event('click', { bubbles: true, cancelable: true });
      assert.equal(btn.dispatchEvent(enabledEv), true);
      assert.equal(hapticCalls.length, 1);
      assert.equal(hapticCalls[0].type, 'selection');
      assert.equal(hapticCalls[0].target, btn);

      btn.disabled = true;
      const disabledEv = new Event('click', { bubbles: true, cancelable: true });
      let stopped = false;
      disabledEv.stopImmediatePropagation = () => { stopped = true; };
      assert.equal(btn.dispatchEvent(disabledEv), false);
      assert.equal(stopped, true);
      assert.equal(hapticCalls.length, 1);
    } finally {
      delete globalThis.haptic;
    }
  });

  it('dHoldButton fires selection haptic on hold start and impact on complete', async () => {
    const hapticCalls = [];
    globalThis.haptic = (type, target) => hapticCalls.push({ type, target });

    try {
      const HoldCtor = customElements.get('d-hold-button');
      const hold = new HoldCtor();
      hold.setAttribute('delay', '20');
      await mountComponent(hold);

      const inner = hold.querySelector('button');
      const captures = [];
      inner.setPointerCapture = (id) => captures.push(id);

      const down = new Event('pointerdown', { bubbles: true, cancelable: true });
      down.pointerId = 7;
      hold.dispatchEvent(down);
      assert.equal(hold.hasAttribute('holding'), true);
      assert.deepEqual(captures, [7]);
      assert.equal(hapticCalls.length, 1);
      assert.equal(hapticCalls[0].type, 'selection');
      assert.equal(hapticCalls[0].target, hold);

      await new Promise(r => setTimeout(r, 90));
      assert.equal(hold.hasAttribute('holding'), false);
      assert.equal(hapticCalls.length, 2);
      assert.equal(hapticCalls[1].type, 'impact');

      const key = new Event('keydown', { bubbles: true, cancelable: true });
      key.key = 'Enter';
      hold.dispatchEvent(key);
      assert.equal(hold.hasAttribute('holding'), true);
      assert.equal(hapticCalls.length, 3);
      assert.equal(hapticCalls[2].type, 'selection');

      const progress = hold.querySelector('.d-hold-progress');
      const widthEnd = new Event('transitionend');
      widthEnd.propertyName = 'width';
      progress.dispatchEvent(widthEnd);
      assert.equal(hapticCalls.length, 3);

      const transformEnd = new Event('transitionend');
      transformEnd.propertyName = 'transform';
      progress.dispatchEvent(transformEnd);
      assert.equal(hold.hasAttribute('holding'), false);
      assert.equal(hapticCalls.length, 4);
      assert.equal(hapticCalls[3].type, 'impact');

      hold.disabled = true;
      hold.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
      assert.equal(hold.hasAttribute('holding'), false);
      assert.equal(hapticCalls.length, 4);
    } finally {
      delete globalThis.haptic;
    }
  });

  it('dHoldButton survives a throwing pointer capture and ignores duplicate pointerdown', async () => {
    const hapticCalls = [];
    globalThis.haptic = (type, target) => hapticCalls.push({ type, target });

    try {
      const HoldCtor = customElements.get('d-hold-button');
      const hold = new HoldCtor();
      hold.setAttribute('delay', '200');
      await mountComponent(hold);

      const inner = hold.querySelector('button');
      inner.setPointerCapture = () => { throw new Error('capture unavailable'); };

      const down = new Event('pointerdown', { bubbles: true, cancelable: true });
      down.pointerId = 3;
      hold.dispatchEvent(down);
      assert.equal(hold.hasAttribute('holding'), true);
      assert.equal(hapticCalls.length, 1);
      assert.equal(hapticCalls[0].type, 'selection');

      await new Promise(r => setTimeout(r, 100));
      const duplicate = new Event('pointerdown', { bubbles: true, cancelable: true });
      duplicate.pointerId = 4;
      hold.dispatchEvent(duplicate);
      assert.equal(hold.hasAttribute('holding'), true);
      assert.equal(hapticCalls.length, 1);

      await new Promise(r => setTimeout(r, 200));
      assert.equal(hold.hasAttribute('holding'), false);
      assert.equal(hapticCalls.length, 2);
      assert.equal(hapticCalls[1].type, 'impact');
    } finally {
      delete globalThis.haptic;
    }
  });

  it('dHoldButton css animates scaleX progress with a fast release reset', () => {
    const css = fs.readFileSync(path.join(__dirname, '../core/css/components/dHoldButton.css'), 'utf8');
    assert.match(css, /\.d-hold-progress\s*\{[^}]*transform:\s*scaleX\(0\)/s);
    assert.match(css, /\.d-hold-progress\s*\{[^}]*transform-origin:\s*left center/s);
    assert.match(css, /\.d-hold-progress\s*\{[^}]*transition:\s*transform 0\.15s ease-out/s);
    assert.match(css, /\[holding\]\s*\.d-hold-progress\s*\{[^}]*transform:\s*scaleX\(1\)/s);
    assert.match(css, /\[holding\]\s*\.d-hold-progress\s*\{[^}]*transition-duration:\s*var\(--hold-delay\)/s);
    assert.equal(/transition:\s*all/.test(css), false);
    assert.equal(/transition-property:\s*width/.test(css), false);
  });

  it('dButtonGroup css excludes d-icon-button from min-height and centers it', () => {
    const css = fs.readFileSync(path.join(__dirname, '../core/css/components/dButtonGroup.css'), 'utf8');
    const minHeightBlock = css.match(/d-buttongroup:not\(\[orientation="vertical"\]\)>[^}]*min-height:\s*2\.4em/s);
    assert.ok(minHeightBlock);
    assert.equal(minHeightBlock[0].includes('d-icon-button'), false);
    assert.match(css, /d-buttongroup:not\(\[orientation="vertical"\]\)>\s*d-icon-button\s*\{\s*align-self:\s*center;/);
  });

  it('dMenubar and dNavMenu expose static interactive and sync disabled state', async () => {
    const MenubarCtor = customElements.get('d-menubar');
    const NavMenuCtor = customElements.get('d-navmenu');
    assert.equal(MenubarCtor.interactive, true);
    assert.equal(NavMenuCtor.interactive, true);

    const menubar = new MenubarCtor();
    const nav = new NavMenuCtor();
    await mountComponent(menubar);
    await mountComponent(nav);

    assert.equal(dComponent.canDisableControl(menubar), true);
    assert.equal(dComponent.canDisableControl(nav), true);

    dComponent.setControlDisabled(nav, true);
    assert.equal(nav.disabled, true);
    assert.equal(nav.hasAttribute('disabled'), true);
    assert.equal(nav.classList.contains('disabled'), true);
  });

  it('dNavMenu closes open menu when disabled becomes true', async () => {
    const NavCtor = customElements.get('d-navmenu');
    const nav = new NavCtor();
    nav.setAttribute('items', JSON.stringify([{
      title: 'products',
      content: '<a href="/items">items</a>'
    }]));
    document.body.appendChild(nav);
    await mountComponent(nav);

    nav.open(0);
    assert.equal(nav.isOpened, true);

    nav.disabled = true;
    assert.equal(nav.isOpened, false);
    assert.equal(nav.classList.contains('disabled'), true);
  });

  it('syncs declared id and name props to attributes and recovers effect tracking on errors', async () => {
    const tag = 'd-attr-sync-effect-test';
    if (!customElements.get(tag)) {
      class dAttrSyncEffectTest extends dComponent {
        static get tag() { return tag; }
        static get props() {
          return {
            id: { type: 'string', default: '' },
            name: { type: 'string', default: '' },
            label: { type: 'string', default: '' }
          };
        }
        mount() {
          this.effect(() => {
            if (this.state.failRead) {
              throw new Error('dep boom');
            }
            this.dataset.lastLabel = this.label;
          });
        }
      }
      dComponent.define(dAttrSyncEffectTest);
    }

    const Cls = customElements.get(tag);
    const el = new Cls();
    await mountComponent(el);

    el.id = 'panel-1';
    el.name = 'username';
    el.label = 'alpha';
    await new Promise(r => setTimeout(r, 10));
    assert.equal(el.getAttribute('id'), 'panel-1');
    assert.equal(el.getAttribute('name'), 'username');
    assert.equal(el.hasAttribute('label'), false);
    assert.equal(el.dataset.lastLabel, 'alpha');

    Object.defineProperty(el, 'brokenDep', {
      configurable: true,
      get() { throw new Error('getter failed'); }
    });
    let trackedRuns = 0;
    el.effect(() => el.brokenDep);
    el.effect(() => {
      trackedRuns++;
      el.dataset.trackedLabel = el.label;
    });
    el.update(false);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(trackedRuns, 1);

    el.label = 'beta';
    await new Promise(r => setTimeout(r, 10));
    assert.equal(el.dataset.trackedLabel, 'beta');
    assert.equal(el.dataset.lastLabel, 'beta');
    assert.equal(trackedRuns, 2);

    el.id = 'panel-2';
    await new Promise(r => setTimeout(r, 10));
    assert.equal(trackedRuns, 2);
  });

  it('dButtonGroup toggles nested host class dynamically without :has(> d-buttongroup) css rules and keeps disabled coordination with dForm', async () => {
    const dFormCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dForm.js'), 'utf8');
    if (!customElements.get('d-form')) new Function(dFormCode)();

    const css = fs.readFileSync(path.join(__dirname, '../core/css/components/dButtonGroup.css'), 'utf8');
    assert.equal(css.includes(':has(> d-buttongroup)'), false);

    const GroupCtor = customElements.get('d-buttongroup');
    const FormCtor = customElements.get('d-form');

    const outer = new GroupCtor();
    const inner = new GroupCtor();
    document.body.appendChild(outer);
    outer.connectedCallback();
    outer.appendChild(inner);
    inner.connectedCallback();
    assert.equal(outer.classList.contains('d-btngroup-nested'), true);
    inner.remove();
    inner.disconnectedCallback();
    assert.equal(outer.classList.contains('d-btngroup-nested'), false);
    outer.remove();

    const form = new FormCtor();
    const group = new GroupCtor();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'save';
    group.appendChild(btn);
    form.appendChild(group);
    document.body.appendChild(form);
    form.mountSync();
    group.connectedCallback();
    group.mountSync();

    form.setDisabled(true);
    assert.equal(btn.disabled, true);
    group.disabled = true;
    form.setDisabled(false);
    assert.equal(btn.disabled, true);

    group.disabled = false;
    assert.equal(btn.disabled, false);
    form.remove();
  });

  it('dMenubar and dNavMenu sync trigger disabled and tabindex state and block disabled navigation', async () => {
    const MenubarCtor = customElements.get('d-menubar');
    const mb = new MenubarCtor();
    mb.items = [{ id: 'file', title: 'file', items: [{ label: 'new', value: 'new' }] }];
    mb.disabled = true;
    await mountComponent(mb);

    const mbTrigger = mb.querySelector('.d-menubar-trigger');
    assert.equal(mbTrigger.disabled, true);
    assert.equal(mbTrigger.getAttribute('tabindex'), '-1');

    mb.disabled = false;
    assert.equal(mbTrigger.disabled, false);
    assert.equal(mbTrigger.getAttribute('tabindex'), '0');

    const NavCtor = customElements.get('d-navmenu');
    const nav = new NavCtor();
    const link = document.createElement('a');
    link.href = '/docs';
    link.textContent = 'docs';
    nav.appendChild(link);

    const subItem = document.createElement('div');
    subItem.setAttribute('d-submenu', 'tools');
    const subLink = document.createElement('a');
    subLink.href = '/cli';
    subLink.textContent = 'cli';
    subItem.appendChild(subLink);
    nav.appendChild(subItem);

    await mountComponent(nav);
    const navLink = nav.querySelector('.d-navmenu-link');
    const navTrigger = nav.querySelector('.d-navmenu-trigger');
    nav.disabled = true;

    assert.equal(navTrigger.disabled, true);
    assert.equal(navTrigger.getAttribute('tabindex'), '-1');
    assert.equal(navLink.getAttribute('tabindex'), '-1');

    const ev = new Event('click', { bubbles: true, cancelable: true });
    navLink.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true);

    nav.disabled = false;
    assert.equal(navTrigger.disabled, false);
    assert.equal(navTrigger.getAttribute('tabindex'), '0');
    assert.equal(navLink.getAttribute('tabindex'), null);
  });

  it('dComponent.isSafeHref and dComponent.sanitizeLinks strip unsafe URL protocols', () => {
    assert.equal(dComponent.isSafeHref('https://example.com'), true);
    assert.equal(dComponent.isSafeHref('/dashboard'), true);
    assert.equal(dComponent.isSafeHref('javascript:alert(1)'), false);
    assert.equal(dComponent.isSafeHref(' \njava\tscript:alert(1)'), false);

    const box = document.createElement('div');
    const bad = document.createElement('a');
    bad.setAttribute('href', 'javascript:evil()');
    const ok = document.createElement('a');
    ok.setAttribute('href', '/safe');
    box.appendChild(bad);
    box.appendChild(ok);
    dComponent.sanitizeLinks(box);
    assert.equal(bad.hasAttribute('href'), false);
    assert.equal(ok.getAttribute('href'), '/safe');

    const rootCustom = document.createElement('d-link');
    rootCustom.setAttribute('href', 'javascript:evil()');
    dComponent.sanitizeLinks(rootCustom);
    assert.equal(rootCustom.hasAttribute('href'), false);
  });

  it('dNavMenu reconnects triggers and cleans up previous listeners across rebuilds', async () => {
    const NavCtor = customElements.get('d-navmenu');
    const nav = new NavCtor();
    nav.items = [{ title: 'products', items: [{ title: 'api', href: '/api' }] }];
    await mountComponent(nav);

    nav.orientation = 'vertical';
    let openCount = 0;
    nav.addEventListener('open', () => openCount++);
    nav.items = [{ title: 'docs', items: [{ title: 'guides', href: '/guides' }] }];
    assert.equal(nav.querySelectorAll('.d-navmenu-item').length, 1);
    assert.equal(nav.querySelector('.d-navmenu-trigger-label').textContent, 'docs');

    nav.destroy();
    assert.equal(nav.isOpened, false);
    assert.equal(nav.classList.contains('open'), false);
    nav.querySelector('.d-navmenu-trigger').dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(nav.isOpened, false);
    assert.equal(openCount, 0);

    nav.connected();
    assert.equal(nav.querySelectorAll('.d-navmenu-item').length, 1);
    const trigger = nav.querySelector('.d-navmenu-trigger');
    trigger.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(nav.isOpened, true);
    assert.equal(openCount, 1);
    assert.equal(nav.classList.contains('open'), true);
    nav.destroy();
    assert.equal(nav.classList.contains('open'), false);
  });

  it('dNavMenu preserves hover pill when moving from expanded trigger to link item', async () => {
    const NavCtor = customElements.get('d-navmenu');
    const nav = new NavCtor();
    nav.items = [
      { title: 'overview', href: '/overview' },
      { title: 'products', items: [{ title: 'api', href: '/api' }] }
    ];
    await mountComponent(nav);

    const link = nav.querySelector('.d-navmenu-link');
    const trigger = nav.querySelector('.d-navmenu-trigger');
    const pill = nav.querySelector('.d-navmenu-pill');

    trigger.dispatchEvent(new Event('pointerenter', { bubbles: true }));
    assert.equal(nav.isOpened, true);
    assert.equal(pill.classList.contains('visible'), true);

    trigger.dispatchEvent(new Event('pointerleave', { bubbles: true }));
    link.dispatchEvent(new Event('pointerenter', { bubbles: true }));
    assert.equal(pill.classList.contains('visible'), true);

    await new Promise(resolve => setTimeout(resolve, 130));
    assert.equal(nav.isOpened, false);
    assert.equal(pill.classList.contains('visible'), true);

    link.dispatchEvent(new Event('pointerleave', { bubbles: true }));
    assert.equal(pill.classList.contains('visible'), false);
    nav.destroy();
  });

  it('dNavMenu positions viewport consistently using layout size and 2d translateX', async () => {
    const NavCtor = customElements.get('d-navmenu');
    const nav = new NavCtor();
    nav.items = [
      { title: 'first', items: [{ title: 'one', href: '/one' }] },
      { title: 'second', items: [{ title: 'two', href: '/two' }] }
    ];
    await mountComponent(nav);

    const root = nav.querySelector('.d-navmenu-root');
    const triggers = nav.querySelectorAll('.d-navmenu-trigger');
    const panels = nav.querySelectorAll('.d-navmenu-panel');
    const viewportWrap = nav.querySelector('.d-navmenu-viewport-wrap');

    root.getBoundingClientRect = () => ({ left: 100, right: 500, width: 400, height: 40 });
    triggers[0].getBoundingClientRect = () => ({ left: 120, right: 200, width: 80, height: 36 });
    triggers[1].getBoundingClientRect = () => ({ left: 220, right: 320, width: 100, height: 36 });

    const panel0 = panels[0];
    const panel1 = panels[1];
    Object.defineProperty(panel0, 'offsetWidth', { value: 200, configurable: true });
    Object.defineProperty(panel0, 'offsetHeight', { value: 100, configurable: true });
    Object.defineProperty(panel1, 'offsetWidth', { value: 240, configurable: true });
    Object.defineProperty(panel1, 'offsetHeight', { value: 120, configurable: true });

    panel0.getBoundingClientRect = () => ({ width: 192, height: 96 });
    panel1.getBoundingClientRect = () => ({ width: 240, height: 120 });

    nav.open(0);
    const firstTransform = viewportWrap.style.transform;
    assert.equal(firstTransform, 'translateX(-40px)');

    panel0.getBoundingClientRect = () => ({ width: 200, height: 100 });
    nav.open(1);
    assert.equal(viewportWrap.style.transform, 'translateX(50px)');

    nav.open(0);
    assert.equal(viewportWrap.style.transform, firstTransform);
    nav.destroy();
  });
});
