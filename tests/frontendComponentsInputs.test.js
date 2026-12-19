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
const dCheckboxCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCheckbox.js'), 'utf8');
const dToggleCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dToggle.js'), 'utf8');
const dTextInputCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dTextInput.js'), 'utf8');
const dHoldButtonCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dHoldButton.js'), 'utf8');
const dIconButtonCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dIconButton.js'), 'utf8');
const dButtonCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dButton.js'), 'utf8');
const dSliderCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dSlider.js'), 'utf8');
const dKeyCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dKey.js'), 'utf8');
const dRadioButtonCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dRadioButton.js'), 'utf8');
const dOtpCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dOtp.js'), 'utf8');
const dPopoverCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dPopover.js'), 'utf8');
const dCalendarCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCalendar.js'), 'utf8');
const dDatePickerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dDatePicker.js'), 'utf8');
const dProgressCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dProgress.js'), 'utf8');
const dQuestionnaireCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dQuestionnaire.js'), 'utf8');
const dComboboxCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCombobox.js'), 'utf8');
const dColorPickerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dColorPicker.js'), 'utf8');
const dFileInputCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dFileInput.js'), 'utf8');
const dImageInputCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dImageInput.js'), 'utf8');

describe('frontend input components', () => {
  let teardownDom;

  beforeEach(() => {
    teardownDom = setupDomEnvironment();
    new Function(dComponentCode + '\nglobalThis.dComponent = dComponent;')();
    new Function(dCheckboxCode)();
    new Function(dToggleCode)();
    new Function(dTextInputCode)();
    new Function(dHoldButtonCode)();
    new Function(dIconButtonCode)();
    new Function(dButtonCode)();
    new Function(dSliderCode)();
    new Function(dKeyCode)();
    new Function(dRadioButtonCode)();
    new Function(dOtpCode)();
    new Function(dPopoverCode)();
    new Function(dCalendarCode)();
    new Function(dDatePickerCode)();
    new Function(dProgressCode)();
    new Function(dQuestionnaireCode)();
    new Function(dComboboxCode)();
    new Function(dColorPickerCode)();
    new Function(dFileInputCode)();
    new Function(dImageInputCode)();
  });

  afterEach(() => {
    if (teardownDom) teardownDom();
  });

  it('dCheckbox updates checked state and emits change event', async () => {
    const CheckboxCtor = customElements.get('d-checkbox');
    assert.ok(CheckboxCtor);

    const checkbox = new CheckboxCtor();
    checkbox.setAttribute('text', 'Accept terms');
    checkbox.setAttribute('name', 'terms');
    await mountComponent(checkbox);

    const innerInput = checkbox.querySelector('input');
    assert.equal(checkbox.checked, false);
    assert.equal(checkbox.querySelector('.d-checkbox-label').textContent, 'Accept terms');

    innerInput.checked = true;
    innerInput.dispatchEvent(new Event('change'));

    assert.equal(checkbox.checked, true);
    assert.equal(checkbox.getAttribute('placement'), 'after');
    assert.equal(checkbox._formValue, 'on');

    checkbox.placement = 'before';
    assert.equal(checkbox.getAttribute('placement'), 'before');

    checkbox.disabled = true;
    assert.equal(innerInput.disabled, true);
    assert.equal(checkbox._formValue, null);

    let changed = false;
    checkbox.addEventListener('change', () => { changed = true; });
    innerInput.checked = false;
    innerInput.dispatchEvent(new Event('change'));
    assert.equal(changed, false);
    assert.equal(checkbox.checked, true);
  });

  it('dToggle switches active button on selection and updates value', async () => {
    const ToggleCtor = customElements.get('d-toggle');
    assert.ok(ToggleCtor);

    const toggle = new ToggleCtor();
    const opt1 = document.createElement('span');
    opt1.textContent = 'monthly';
    const opt2 = document.createElement('span');
    opt2.textContent = 'yearly';

    toggle.appendChild(opt1);
    toggle.appendChild(opt2);
    await mountComponent(toggle);

    const buttons = toggle.querySelectorAll('button');
    assert.equal(buttons.length, 2);
    assert.equal(toggle.value, 0);

    toggle.selected = 1;
    assert.equal(toggle.value, 1);
  });

  it('dToggle updates active button when value is set programmatically', async () => {
    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const opt1 = document.createElement('span');
    opt1.textContent = 'light';
    const opt2 = document.createElement('span');
    opt2.textContent = 'dark';

    toggle.appendChild(opt1);
    toggle.appendChild(opt2);
    await mountComponent(toggle);

    const buttons = toggle.querySelectorAll('button');
    assert.equal(buttons[0].classList.contains('active'), true);
    assert.equal(buttons[1].classList.contains('active'), false);

    toggle.value = 1;
    assert.ok(toggle.classList.contains('animating'));
    await new Promise(r => setTimeout(r, 400));

    assert.equal(buttons[0].classList.contains('active'), false);
    assert.equal(buttons[1].classList.contains('active'), true);
  });

  it('dToggle suppresses haptic during mount and programmatic updates and triggers on click', async () => {
    let hapticCalls = [];
    globalThis.haptic = (type, target) => {
      if (target?.closest?.('[haptic="false"]')) return;
      hapticCalls.push({ type, target });
    };

    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const opt1 = document.createElement('span');
    opt1.textContent = 'monthly';
    const opt2 = document.createElement('span');
    opt2.textContent = 'yearly';
    opt2.setAttribute('default', '');

    toggle.appendChild(opt1);
    toggle.appendChild(opt2);
    await mountComponent(toggle);

    assert.equal(toggle.value, 1);
    assert.equal(hapticCalls.length, 0);

    toggle.value = 0;
    await new Promise(r => setTimeout(r, 400));
    assert.equal(toggle.value, 0);
    assert.equal(hapticCalls.length, 0);

    const buttons = toggle.querySelectorAll('button');
    buttons[1].click();
    await new Promise(r => setTimeout(r, 400));
    assert.equal(toggle.value, 1);
    assert.equal(hapticCalls.length, 1);
    assert.equal(hapticCalls[0].type, 'selection');
    assert.equal(hapticCalls[0].target, toggle);

    toggle.haptic = "false";
    await new Promise(r => setTimeout(r, 10));
    assert.equal(toggle.getAttribute("haptic"), "false");
    buttons[0].click();
    await new Promise(r => setTimeout(r, 400));
    assert.equal(toggle.value, 0);
    assert.equal(hapticCalls.length, 1);

    delete globalThis.haptic;
  });

  it('dTextInput synchronizes value, placeholder, and handles number stepping', async () => {
    const TextInputCtor = customElements.get('d-text-input');
    assert.ok(TextInputCtor);

    const inputComp = new TextInputCtor();
    inputComp.setAttribute('type', 'number');
    inputComp.setAttribute('placeholder', 'Enter quantity');
    inputComp.setAttribute('value', '10');
    await mountComponent(inputComp);

    const innerInput = inputComp.querySelector('input');
    assert.equal(innerInput.value, '10');
    assert.equal(innerInput.placeholder, 'Enter quantity');

    inputComp.querySelector('.num-btn.up').click();
    assert.equal(inputComp.value, '11');

    inputComp.querySelector('.num-btn.down').click();
    inputComp.querySelector('.num-btn.down').click();
    assert.equal(inputComp.value, '9');

    let focused = false;
    let blurred = false;
    innerInput.focus = () => { focused = true; };
    innerInput.blur = () => { blurred = true; };
    inputComp.focus();
    assert.equal(focused, true);
    inputComp.blur();
    assert.equal(blurred, true);
  });

  it('dIconButton renders icon class and handles disabled state', async () => {
    const IconButtonCtor = customElements.get('d-icon-button');
    assert.ok(IconButtonCtor);

    const btn = new IconButtonCtor();
    btn.setAttribute('icon', 'dstrn-search-line');
    await mountComponent(btn);

    const iconEl = btn.querySelector('i');
    assert.ok(iconEl);
    assert.equal(iconEl.className, 'dstrn-search-line');
  });

  it('dButton moves host classes and children onto an inner button', async () => {
    const ButtonCtor = customElements.get('d-button');
    assert.ok(ButtonCtor);

    const button = new ButtonCtor();
    button.setAttribute('class', 'btn btn-red fs-6');
    const label = document.createElement('span');
    label.textContent = 'save';
    button.appendChild(label);
    await mountComponent(button);

    const inner = button.querySelector('button');
    assert.ok(inner);
    assert.equal(inner.classList.contains('btn'), true);
    assert.equal(inner.classList.contains('btn-red'), true);
    assert.equal(inner.classList.contains('fs-6'), false);
    assert.equal(button.classList.contains('fs-6'), true);
    assert.equal(button.classList.contains('btn'), false);
    assert.equal(inner.contains(label), true);
    assert.equal(inner.textContent, 'save');

    button.mount();
    assert.equal(button.querySelectorAll('button').length, 1);
    assert.equal(button.querySelector('button'), inner);
  });

  it('dButton retains sizing and fs classes on the host and moves only btn to the inner button', async () => {
    const ButtonCtor = customElements.get('d-button');
    assert.ok(ButtonCtor);

    const button = new ButtonCtor();
    button.setAttribute('class', 'btn w-100 h-50 flex-1 grow fs-6 min-w-0 max-h-100');
    const label = document.createElement('span');
    label.textContent = 'save';
    button.appendChild(label);
    await mountComponent(button);

    const inner = button.querySelector('button');
    assert.ok(inner);
    assert.equal(inner.classList.contains('btn'), true);
    assert.equal(inner.classList.contains('w-100'), false);
    assert.equal(inner.classList.contains('h-50'), false);
    assert.equal(inner.classList.contains('flex-1'), false);
    assert.equal(inner.classList.contains('grow'), false);
    assert.equal(inner.classList.contains('fs-6'), false);
    assert.equal(inner.classList.contains('min-w-0'), false);
    assert.equal(inner.classList.contains('max-h-100'), false);
    assert.equal(button.classList.contains('btn'), false);
    assert.equal(button.classList.contains('w-100'), true);
    assert.equal(button.classList.contains('h-50'), true);
    assert.equal(button.classList.contains('flex-1'), true);
    assert.equal(button.classList.contains('grow'), true);
    assert.equal(button.classList.contains('fs-6'), true);
    assert.equal(button.classList.contains('min-w-0'), true);
    assert.equal(button.classList.contains('max-h-100'), true);
    assert.equal(inner.contains(label), true);
  });

  it('dButton syncs type, name, value, and disabled to an existing inner button', async () => {
    const ButtonCtor = customElements.get('d-button');
    const button = new ButtonCtor();
    const inner = document.createElement('button');
    inner.textContent = 'continue';
    button.appendChild(inner);
    button.setAttribute('type', 'submit');
    button.setAttribute('name', 'intent');
    button.setAttribute('value', 'continue');
    await mountComponent(button);

    assert.equal(button.querySelectorAll('button').length, 1);
    assert.equal(button.querySelector('button'), inner);
    assert.equal(inner.type, 'submit');
    assert.equal(inner.name, 'intent');
    assert.equal(inner.value, 'continue');
    assert.equal(inner.disabled, false);

    button.disabled = true;
    assert.equal(inner.disabled, true);
    button.disabled = false;
    assert.equal(inner.disabled, false);

    button.type = 'reset';
    button.name = 'action';
    button.value = 'reset';
    assert.equal(inner.type, 'reset');
    assert.equal(inner.name, 'action');
    assert.equal(inner.value, 'reset');
  });

  it('dButton preserves existing inner button attributes and moves host classes onto it', async () => {
    const ButtonCtor = customElements.get('d-button');
    const button = new ButtonCtor();
    button.setAttribute('class', 'btn btn-accent fs-4');
    const inner = document.createElement('button');
    inner.setAttribute('type', 'submit');
    inner.setAttribute('name', 'x');
    inner.setAttribute('value', 'y');
    button.appendChild(inner);
    await mountComponent(button);

    assert.equal(button.querySelector('button'), inner);
    assert.equal(inner.type, 'submit');
    assert.equal(inner.getAttribute('name'), 'x');
    assert.equal(inner.getAttribute('value'), 'y');
    assert.equal(inner.classList.contains('btn'), true);
    assert.equal(inner.classList.contains('btn-accent'), true);
    assert.equal(button.classList.contains('btn'), false);
    assert.equal(button.classList.contains('btn-accent'), false);
    assert.equal(button.classList.contains('fs-4'), true);

    button.disabled = true;
    assert.equal(inner.disabled, true);
  });

  it('dButton fires selection haptic on click and honors the haptic attribute', async () => {
    const hapticCalls = [];
    globalThis.haptic = (type, target) => {
      hapticCalls.push({ type, target });
    };

    const ButtonCtor = customElements.get('d-button');
    const button = new ButtonCtor();
    await mountComponent(button);
    const inner = button.querySelector('button');

    inner.click();
    assert.equal(hapticCalls.length, 1);
    assert.equal(hapticCalls[0].type, 'selection');
    assert.equal(hapticCalls[0].target, button);

    button.haptic = 'impact';
    inner.click();
    assert.equal(hapticCalls.length, 2);
    assert.equal(hapticCalls[1].type, 'impact');

    button.haptic = 'true';
    inner.click();
    assert.equal(hapticCalls.length, 3);
    assert.equal(hapticCalls[2].type, 'selection');

    button.haptic = 'false';
    inner.click();
    assert.equal(hapticCalls.length, 3);

    button.disabled = true;
    button.haptic = 'selection';
    const disabledClick = new Event('click', { bubbles: true, cancelable: true });
    inner.dispatchEvent(disabledClick);
    assert.equal(hapticCalls.length, 3);
    assert.equal(disabledClick.defaultPrevented, true);

    delete globalThis.haptic;
  });

  it('dButtonGroup css fuses d-button like d-hold-button', () => {
    const css = fs.readFileSync(path.join(__dirname, '../core/css/components/dButtonGroup.css'), 'utf8');
    const selectors = [
      'd-hold-button, d-button, d-popover',
      'd-icon-button, d-hold-button, d-button, .d-btngroup-text',
      '>d-button>button',
      ':first-child:is(d-button)>button',
      ':last-child:is(d-button)>button',
      ':not(d-hold-button):not(d-button)',
      '+ d-button>button',
      'd-buttongroup> d-button>button'
    ];
    for (const selector of selectors) {
      assert.ok(css.includes(selector), `expected ${selector}`);
    }
  });

  it('dButton css makes the inner button fill the host width', () => {
    const css = fs.readFileSync(path.join(__dirname, '../core/css/components/dButton.css'), 'utf8');
    const selectors = [
      'd-button > button',
      'flex: 1 1 auto'
    ];
    for (const selector of selectors) {
      assert.ok(css.includes(selector), `expected ${selector}`);
    }
    assert.ok(css.includes('d-button > button {\n  flex: 1 1 auto;\n}'), 'expected d-button > button rule with flex: 1 1 auto');
  });

  it('dCombobox css scales chevron transition for coarse pointers', () => {
    const css = fs.readFileSync(path.join(__dirname, '../core/css/components/dCombobox.css'), 'utf8');
    const start = css.indexOf('@media (pointer: coarse)');
    assert.ok(start > -1);
    const coarse = css.slice(start);
    assert.ok(coarse.includes('d-combobox .combo i.dstrn-down-line {\n    transition-duration: 0.42s;\n  }'), 'expected coarse chevron duration');
  });

  it('dHoldButton manages hold duration and progress', async () => {
    const HoldBtnCtor = customElements.get('d-hold-button');
    assert.ok(HoldBtnCtor);

    const holdBtn = new HoldBtnCtor();
    holdBtn.setAttribute('delay', '500');
    await mountComponent(holdBtn);

    assert.equal(holdBtn.delay, 500);
    assert.ok(holdBtn.querySelector('button'));
    assert.ok(holdBtn.querySelector('.d-hold-progress'));
  });

  it('dSlider computes percentage and reflects min max limits', async () => {
    const SliderCtor = customElements.get('d-slider');
    assert.ok(SliderCtor);

    const slider = new SliderCtor();
    slider.setAttribute('min', '0');
    slider.setAttribute('max', '100');
    slider.setAttribute('value', '50');
    await mountComponent(slider);

    assert.equal(slider.value, 50);
    assert.equal(slider.min, 0);
    assert.equal(slider.max, 100);
  });

  it('dCheckbox synchronizes custom value attribute to hidden input', async () => {
    const CheckboxCtor = customElements.get('d-checkbox');
    const checkbox = new CheckboxCtor();
    checkbox.setAttribute('name', 'subscribe');
    checkbox.setAttribute('value', 'yes');
    await mountComponent(checkbox);

    assert.equal(checkbox.querySelector('input').value, 'yes');
  });

  it('dSlider updates text indicator element with special character id', async () => {
    const indicator = document.createElement('span');
    indicator.setAttribute('data-slider-vol:main.1', '');
    document.body.appendChild(indicator);

    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    slider.setAttribute('id', 'vol:main.1');
    slider.setAttribute('min', '0');
    slider.setAttribute('max', '1');
    slider.setAttribute('value', '0.75');
    await mountComponent(slider);

    assert.equal(indicator.textContent, '75%');
  });

  it('dCheckbox removes name on inner input and syncs form value', async () => {
    const CheckboxCtor = customElements.get('d-checkbox');
    const checkbox = new CheckboxCtor();
    checkbox.setAttribute('name', 'subscribe');
    checkbox.setAttribute('value', 'yes');
    await mountComponent(checkbox);

    assert.equal(checkbox.querySelector('input').hasAttribute('name'), false);

    checkbox.checked = true;
    checkbox.syncForm();
    assert.equal(checkbox._formValue, 'yes');

    checkbox.checked = false;
    checkbox.syncForm();
    assert.equal(checkbox._formValue, null);
  });

  it('dToggle sets button type to button and remounts idempotently', async () => {
    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const opt1 = document.createElement('span');
    opt1.textContent = 'first';
    const opt2 = document.createElement('span');
    opt2.textContent = 'second';
    toggle.append(opt1, opt2);
    await mountComponent(toggle);

    const buttons = toggle.querySelectorAll('button');
    assert.equal(buttons.length, 2);
    for (const b of buttons) {
      assert.equal(b.type, 'button');
    }

    toggle.mount();
    assert.equal(toggle.querySelectorAll('button').length, 2);

    const toggleWithError = new ToggleCtor();
    toggleWithError.setAttribute('error', 'choice required');
    const tOpt1 = document.createElement('span');
    tOpt1.textContent = 'a';
    toggleWithError.append(tOpt1);
    await mountComponent(toggleWithError);
    assert.equal(toggleWithError.children[0].className, 'd-toggle-track');
    assert.equal(toggleWithError.children[1].className, 'error-message');
  });

  it('dSlider calculates percentage correctly with arbitrary min and max', async () => {
    const indicator = document.createElement('span');
    indicator.setAttribute('data-slider-range-test', '');
    document.body.appendChild(indicator);

    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    slider.setAttribute('id', 'range-test');
    slider.setAttribute('name', 'volume');
    slider.setAttribute('min', '10');
    slider.setAttribute('max', '50');
    slider.setAttribute('value', '30');
    await mountComponent(slider);

    assert.equal(indicator.textContent, '50%');

    slider.mount();
    assert.equal(slider.querySelectorAll('input').length, 1);
    assert.equal(slider.querySelector('input').hasAttribute('name'), false);
  });

  it('dSlider snaps dragging values to step and avoids floating point precision leaks', async () => {
    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    slider.setAttribute('min', '0');
    slider.setAttribute('max', '100');
    slider.setAttribute('step', '1');
    slider.setAttribute('value', '50');
    await mountComponent(slider);

    slider.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 20 });
    let emittedVal;
    slider.addEventListener('input', (e) => { emittedVal = e.detail; });

    const event = new Event('pointerdown');
    event.clientX = 932.8011611030479;
    event.clientY = 10;
    event.preventDefault = () => {};
    slider.dispatchEvent(event);

    assert.equal(emittedVal, 93);
    assert.equal(slider.value, 93);
  });

  it('dHoldButton sets --hold-delay on mount and mounts idempotently', async () => {
    const HoldBtnCtor = customElements.get('d-hold-button');
    const btn = new HoldBtnCtor();
    btn.setAttribute('delay', '1200');
    await mountComponent(btn);

    assert.equal(btn.style.getPropertyValue('--hold-delay'), '1200ms');

    btn.mount();
    assert.equal(btn.querySelectorAll('button').length, 1);
  });

  it('dHoldButton starts and cancels hold on keyboard events', async () => {
    const HoldBtnCtor = customElements.get('d-hold-button');
    const btn = new HoldBtnCtor();
    btn.setAttribute('delay', '800');
    await mountComponent(btn);

    let confirmed = 0;
    btn.addEventListener('click', () => confirmed++);

    btn.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'Enter' }));
    assert.equal(btn.hasAttribute('holding'), true);

    btn.dispatchEvent(Object.assign(new Event('keyup', { bubbles: true }), { key: 'Enter' }));
    assert.equal(btn.hasAttribute('holding'), false);

    btn.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: ' ' }));
    assert.equal(btn.hasAttribute('holding'), true);

    btn.dispatchEvent(new Event('blur'));
    assert.equal(btn.hasAttribute('holding'), false);

    btn.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: ' ' }));
    assert.equal(btn.hasAttribute('holding'), true);

    const innerBtn = btn.querySelector('button');
    innerBtn.dispatchEvent(new Event('blur'));
    assert.equal(btn.hasAttribute('holding'), false);

    await new Promise(r => setTimeout(r, 900));
    assert.equal(confirmed, 0);
  });

  it('dTextInput rebinds input events after reconnection', async () => {
    const TextInputCtor = customElements.get('d-text-input');
    const inputEl = new TextInputCtor();
    await mountComponent(inputEl);

    let fired = false;
    inputEl.addEventListener('input', () => { fired = true; });

    inputEl.connected();
    const inner = inputEl.querySelector('input');
    inner.value = 'hello';
    inner.dispatchEvent(new Event('input'));
    assert.equal(fired, true);
  });

  it('dTextInput showError and clearError manage error element and survive external dom removal', async () => {
    const TextInputCtor = customElements.get('d-text-input');
    const inputEl = new TextInputCtor();
    await mountComponent(inputEl);

    inputEl.showError('invalid email');
    let msgEl = inputEl.querySelector('.error-message');
    assert.ok(msgEl);
    assert.equal(msgEl.textContent, 'invalid email');
    assert.equal(inputEl.classList.contains('error'), true);
    assert.equal(inputEl.classList.contains('invalid'), true);

    msgEl.remove();
    inputEl.classList.remove('error', 'invalid');

    inputEl.showError('invalid email');
    msgEl = inputEl.querySelector('.error-message');
    assert.ok(msgEl);
    assert.equal(msgEl.textContent, 'invalid email');
    assert.equal(inputEl.classList.contains('error'), true);
    assert.equal(inputEl.classList.contains('invalid'), true);

    inputEl.clearError();
    assert.equal(inputEl.querySelector('.error-message'), null);
    assert.equal(inputEl.classList.contains('error'), false);
    assert.equal(inputEl.classList.contains('invalid'), false);
    assert.equal(inputEl.error, '');

    inputEl.clearError();
    assert.equal(inputEl.querySelector('.error-message'), null);
    assert.equal(inputEl.classList.contains('error'), false);
    assert.equal(inputEl.error, '');

    inputEl.showError('invalid email');
    assert.equal(inputEl.classList.contains('error'), true);
    const innerInput = inputEl.querySelector('input');
    innerInput.value = 'fixed@example.com';
    innerInput.dispatchEvent(new Event('input'));
    assert.equal(inputEl.error, '');
    assert.equal(inputEl.querySelector('.error-message'), null);
    assert.equal(inputEl.classList.contains('error'), false);
    assert.equal(inputEl.classList.contains('invalid'), false);

    let hapticsFired = 0;
    globalThis.haptic = () => { hapticsFired++; };
    inputEl.showError('silent error', false);
    assert.equal(hapticsFired, 0);
    assert.equal(inputEl.error, 'silent error');
    inputEl.clearError();
    delete globalThis.haptic;
  });

  it('form components implement standardized error interface and clear error on interaction', async () => {
    const tags = [
      'd-text-input', 'd-otp', 'd-combobox', 'd-datepicker', 'd-color-picker',
      'd-file-input', 'd-image-input', 'd-checkbox', 'd-radiobutton',
      'd-slider', 'd-toggle', 'd-key', 'd-questionnaire'
    ];

    for (const tag of tags) {
      const Ctor = customElements.get(tag);
      assert.ok(Ctor, `expected ${tag} to be defined`);
      assert.equal(Ctor.form, true, `expected ${tag} to have form = true`);
      assert.ok('disabled' in Ctor.props, `expected ${tag} to define disabled prop`);
      assert.ok('error' in Ctor.props, `expected ${tag} to define error prop`);
      assert.ok('haptic' in Ctor.props, `expected ${tag} to define haptic prop`);

      const el = new Ctor();
      assert.equal(typeof el.showError, 'function', `expected ${tag} to implement showError`);
      assert.equal(typeof el.clearError, 'function', `expected ${tag} to implement clearError`);

      await mountComponent(el);
      el.showError('sample error', false);
      assert.equal(el.error, 'sample error');
      assert.equal(el.classList.contains('error'), true, `expected ${tag} host to have .error`);
      assert.equal(el.classList.contains('invalid'), true, `expected ${tag} host to have .invalid`);
      const msg = el.querySelector('.error-message');
      assert.ok(msg, `expected ${tag} to have .error-message child`);
      assert.equal(msg.textContent, 'sample error');

      if (tag === 'd-slider') {
        el.value = 0.5;
        const pdEvt = new Event('pointerdown', { bubbles: true, cancelable: true });
        msg.dispatchEvent(pdEvt);
        assert.equal(pdEvt.defaultPrevented, false);
        assert.equal(el.value, 0.5);
        assert.equal(el.error, 'sample error');
      } else if (tag === 'd-radiobutton') {
        msg.dispatchEvent(new Event('click', { bubbles: true }));
        assert.equal(el.checked, false);
        assert.equal(el.error, 'sample error');
      } else if (tag === 'd-key') {
        msg.dispatchEvent(new Event('click', { bubbles: true }));
        assert.equal(el.classList.contains('recording'), false);
        assert.equal(el.error, 'sample error');
      } else {
        const pdEvt = new Event('pointerdown', { bubbles: true, cancelable: true });
        msg.dispatchEvent(pdEvt);
        assert.equal(pdEvt.defaultPrevented, false);
      }

      el.clearError();
      assert.equal(el.error, '');
      assert.equal(el.hasAttribute('error'), false);
      assert.equal(el.querySelector('.error-message'), null);
      assert.equal(el.classList.contains('error'), false);
      assert.equal(el.classList.contains('invalid'), false);
      assert.equal(el.classList.contains('shaking'), false);
    }

    for (const nonFormTag of ['d-calendar', 'd-progress', 'd-popover', 'd-hold-button', 'd-icon-button']) {
      const Ctor = customElements.get(nonFormTag);
      const el = new Ctor();
      assert.equal(typeof el.showError, 'undefined', `expected non form ${nonFormTag} not to expose showError`);
      assert.equal(typeof el.clearError, 'undefined', `expected non form ${nonFormTag} not to expose clearError`);
    }
  });

  it('dKey parses combo text, exposes readable value, and supports editable recording', async () => {
    const KeyCtor = customElements.get('d-key');
    assert.ok(KeyCtor);

    const keyEl = new KeyCtor();
    keyEl.textContent = 'cmd+shift+k';
    await mountComponent(keyEl);

    assert.equal(keyEl.value, 'cmd+shift+k');
    assert.deepEqual(keyEl.keys, ['cmd', 'shift', 'k']);
    assert.equal(keyEl.querySelectorAll('.d-key-cap').length, 3);
    assert.equal(keyEl.querySelectorAll('.d-key-sep').length, 2);
    assert.equal(keyEl.childNodes.length, 1);
    assert.equal(keyEl.childNodes[0].className, 'd-key-caps');
    const hasRawTextNode = keyEl.childNodes.some(n => n.nodeType === 3);
    assert.equal(hasRawTextNode, false);

    keyEl.separator = '';
    assert.equal(keyEl.querySelectorAll('.d-key-sep').length, 0);

    keyEl.editable = true;
    assert.equal(keyEl.getAttribute('tabindex'), '0');

    let changedVal = null;
    keyEl.addEventListener('change', (e) => { changedVal = e.detail; });

    keyEl.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(keyEl.classList.contains('recording'), true);

    keyEl.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), {
      key: 'p',
      ctrlKey: true,
      shiftKey: true
    }));

    assert.equal(keyEl.classList.contains('recording'), false);
    assert.equal(keyEl.value, 'ctrl+shift+p');
    assert.equal(changedVal, 'ctrl+shift+p');
    assert.equal(keyEl._formValue, 'ctrl+shift+p');

    keyEl.dispatchEvent(new Event('click', { bubbles: true }));
    keyEl.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), {
      key: 'Backspace'
    }));
    assert.equal(keyEl.value, '');
    assert.equal(changedVal, '');
    assert.equal(keyEl._formValue, null);

    keyEl.value = 'cmd+s';
    keyEl.disabled = true;
    assert.equal(keyEl._formValue, null);
    assert.equal(keyEl.hasAttribute('tabindex'), false);

    keyEl.disabled = false;
    keyEl.showError('invalid shortcut');
    assert.equal(keyEl.classList.contains('error'), true);
    const keyErr = keyEl.querySelector('.error-message');
    assert.ok(keyErr);
    assert.ok(keyEl.querySelector('.d-key-caps'));

    keyErr.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    keyEl.dispatchEvent(new Event('focus', { bubbles: true }));
    keyErr.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(keyEl.classList.contains('error'), true);
    assert.equal(keyEl.classList.contains('recording'), false);

    keyEl.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    keyEl.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(keyEl.classList.contains('error'), false);
    assert.equal(keyEl.querySelector('.error-message'), null);

    const staticKey = new KeyCtor();
    staticKey.textContent = 'cmd+s';
    await mountComponent(staticKey);
    staticKey.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(staticKey.classList.contains('recording'), false);
    staticKey.editable = true;
    staticKey.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(staticKey.classList.contains('recording'), true);
    staticKey.destroy();
    assert.equal(staticKey.classList.contains('recording'), false);
  });

  it('dRadioButton coordinates sibling selection, keyboard navigation, and form values', async () => {
    const RadioCtor = customElements.get('d-radiobutton');
    assert.ok(RadioCtor);

    const r1 = new RadioCtor();
    r1.setAttribute('name', 'plan');
    r1.setAttribute('value', 'free');
    r1.setAttribute('text', 'free tier');
    r1.setAttribute('checked', '');

    const r2 = new RadioCtor();
    r2.setAttribute('name', 'plan');
    r2.setAttribute('value', 'pro');
    r2.setAttribute('description', 'unlimited projects');
    r2.textContent = 'pro tier';

    const r3 = new RadioCtor();
    r3.setAttribute('name', 'plan');
    r3.setAttribute('value', 'enterprise');
    r3.setAttribute('text', 'enterprise');
    r3.setAttribute('disabled', '');

    await mountComponent(r1);
    await mountComponent(r2);
    await mountComponent(r3);

    assert.equal(r1.checked, true);
    assert.equal(r2.checked, false);
    assert.equal(r2.text, 'pro tier');
    assert.equal(r2.querySelector('.d-radio-desc').textContent, 'unlimited projects');
    assert.equal(r1.getAttribute('placement'), 'before');

    let emitted = null;
    r2.addEventListener('change', (e) => { emitted = e.detail; });

    const r2Input = r2.querySelector('input');
    r2Input.checked = true;
    r2Input.dispatchEvent(new Event('change'));

    assert.equal(r2.checked, true);
    assert.equal(r1.checked, false);
    assert.equal(emitted, 'pro');
    assert.equal(r1._formValue, null);
    assert.equal(r2._formValue, 'pro');

    r2.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'ArrowDown' }));
    assert.equal(r1.checked, true);
    assert.equal(r2.checked, false);
    assert.equal(r3.checked, false);

    r1.placement = 'after';
    assert.equal(r1.getAttribute('placement'), 'after');

    r1.showError('choice required');
    assert.equal(r1.error, 'choice required');
    r1.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(r1.error, '');
  });

  it('dOtp sanitizes input, renders separated groups, emits complete, and handles errors', async () => {
    const OtpCtor = customElements.get('d-otp');
    assert.ok(OtpCtor);

    const otp = new OtpCtor();
    otp.setAttribute('length', '6');
    otp.setAttribute('separator', '3');
    otp.setAttribute('name', 'code');
    await mountComponent(otp);

    assert.equal(otp.querySelectorAll('.d-otp-slot').length, 6);
    assert.equal(otp.querySelectorAll('.d-otp-group').length, 2);
    assert.equal(otp.querySelectorAll('.d-otp-sep').length, 1);

    const otpInput = otp.querySelector('input');

    const eventOrder = [];
    let completedVal = null;
    otp.addEventListener('input', () => { eventOrder.push('input'); });
    otp.addEventListener('change', () => { eventOrder.push('change'); });
    otp.addEventListener('complete', (e) => {
      eventOrder.push('complete');
      completedVal = e.detail;
    });

    otpInput.value = '12a-34b56';
    otpInput.dispatchEvent(new Event('input'));

    assert.equal(otp.value, '123456');
    assert.equal(completedVal, '123456');
    assert.equal(otp._formValue, '123456');
    assert.deepEqual(eventOrder, ['input', 'change', 'complete']);
    assert.equal(otp.querySelectorAll('.d-otp-char')[0].textContent, '1');

    otp.mask = true;
    assert.equal(otp.querySelectorAll('.d-otp-char')[0].textContent, '•');

    otp.showError('invalid verification code');
    assert.equal(otp.invalid, true);
    assert.equal(otp.error, 'invalid verification code');
    assert.equal(otp.querySelector('.error-message').textContent, 'invalid verification code');

    otpInput.value = '12345';
    otpInput.dispatchEvent(new Event('input'));
    assert.equal(otp.invalid, false);
    assert.equal(otp.error, '');
    assert.equal(otp.querySelector('.error-message'), null);

    otp.error = 'code expired';
    assert.equal(otp.invalid, true);
    assert.equal(otp.error, 'code expired');
    assert.ok(otp.querySelector('.error-message'));
    assert.equal(otp.querySelector('.error-message').textContent, 'code expired');

    otp.clearError();
    assert.equal(otp.invalid, false);
    assert.equal(otp.error, '');
    assert.equal(otp.querySelector('.error-message'), null);

    otp.error = 'wrong pin';
    assert.equal(otp.invalid, true);
    assert.ok(otp.querySelector('.error-message'));
    otp.error = '';
    assert.equal(otp.invalid, false);
    assert.equal(otp.querySelector('.error-message'), null);

    let otpHapticCount = 0;
    globalThis.haptic = () => { otpHapticCount++; };
    const initialErrorOtp = new OtpCtor();
    initialErrorOtp.setAttribute('error', 'expired code');
    await mountComponent(initialErrorOtp);
    assert.equal(otpHapticCount, 0);
    assert.equal(initialErrorOtp.invalid, true);
    assert.equal(initialErrorOtp.error, 'expired code');
    assert.equal(initialErrorOtp.querySelector('.error-message').textContent, 'expired code');
    delete globalThis.haptic;

    const initialInvalidOtp = new OtpCtor();
    initialInvalidOtp.setAttribute('invalid', '');
    await mountComponent(initialInvalidOtp);
    assert.equal(initialInvalidOtp.invalid, true);
    assert.equal(initialInvalidOtp.classList.contains('invalid'), true);
    assert.equal(initialInvalidOtp.querySelector('.error-message'), null);

    const raceOtp = new OtpCtor();
    await mountComponent(raceOtp);
    raceOtp.showError('first error');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(raceOtp.classList.contains('shaking'), true);
    await new Promise(r => setTimeout(r, 200));
    raceOtp.showError('second error');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(raceOtp.classList.contains('shaking'), true);
    await new Promise(r => setTimeout(r, 350));
    assert.equal(raceOtp.classList.contains('shaking'), true);
    await new Promise(r => setTimeout(r, 200));
    assert.equal(raceOtp.classList.contains('shaking'), false);
    raceOtp.clearError();
    assert.equal(raceOtp.classList.contains('shaking'), false);

    otp.disabled = true;
    assert.equal(otp._formValue, null);
  });

  it('dOtp triggers selection haptic and allows immediate error haptic', async () => {
    let hapticCalls = [];
    globalThis.haptic = (type, target) => {
      hapticCalls.push({ type, target });
    };

    const OtpCtor = customElements.get('d-otp');
    const otp = new OtpCtor();
    await mountComponent(otp);

    otp.querySelector('input').value = '123456';
    otp.querySelector('input').dispatchEvent(new Event('input'));
    assert.equal(hapticCalls.length, 1);
    assert.equal(hapticCalls[0].type, 'selection');

    otp.showError('invalid code');
    assert.equal(hapticCalls.length, 2);
    assert.equal(hapticCalls[1].type, 'error');

    otp.showError('silent error', false);
    assert.equal(hapticCalls.length, 2);
    assert.equal(otp.error, 'silent error');

    otp.destroy();
    delete globalThis.haptic;
  });

  it('dDatePicker renders trigger, manages popover state, and synchronizes selection', async () => {
    const DatePickerCtor = customElements.get('d-datepicker');
    assert.ok(DatePickerCtor);

    const picker = new DatePickerCtor();
    picker.setAttribute('name', 'birthdate');
    picker.setAttribute('value', '2026-11-19');
    picker.setAttribute('clearable', '');
    await mountComponent(picker);

    assert.equal(picker.value, '2026-11-19');
    const trigger = picker.querySelector('.d-datepicker-trigger');
    const textSpan = picker.querySelector('.d-datepicker-text');
    const clearBtn = picker.querySelector('.d-datepicker-clear');
    assert.ok(trigger);
    assert.ok(textSpan);
    assert.equal(textSpan.textContent, '2026-11-19');
    assert.equal(clearBtn.style.display, 'inline-flex');

    picker.open();
    assert.equal(picker.isOpen, true);
    assert.ok(trigger.classList.contains('is-open'));

    picker.close();
    assert.equal(picker.isOpen, false);
    assert.ok(!trigger.classList.contains('is-open'));

    trigger.dispatchEvent(new CustomEvent('click', { bubbles: true }));
    assert.equal(picker.isOpen, true);

    picker.syncForm();
    assert.equal(picker._formValue, '2026-11-19');

    let changed = null;
    picker.addEventListener('change', (e) => { changed = e.detail; });

    clearBtn.dispatchEvent(new CustomEvent('click', { bubbles: true }));
    assert.equal(picker.value, '');
    assert.equal(picker._formValue, null);
    assert.equal(textSpan.textContent, 'pick a date');
    assert.ok(textSpan.classList.contains('is-placeholder'));
    assert.equal(clearBtn.style.display, 'none');
    assert.ok(changed);
    assert.equal(changed.value, '');

    picker.value = '2026-12-01';
    assert.equal(picker._formValue, '2026-12-01');
    picker.disabled = true;
    assert.equal(picker._formValue, null);
    picker.disabled = false;
    assert.equal(picker._formValue, '2026-12-01');

    const earlyDate = DatePickerCtor.parseIso('0045-05-12');
    assert.ok(earlyDate);
    assert.equal(earlyDate.getFullYear(), 45);
  });

  it('dDatePicker supports range mode, keyboard toggling, and calendar synchronization', async () => {
    const DatePickerCtor = customElements.get('d-datepicker');
    const picker = new DatePickerCtor();
    picker.setAttribute('mode', 'range');
    picker.setAttribute('value', '2026-11-10,2026-11-20');
    await mountComponent(picker);

    assert.equal(picker.value, '2026-11-10,2026-11-20');
    const textSpan = picker.querySelector('.d-datepicker-text');
    assert.equal(textSpan.textContent, '2026-11-10 - 2026-11-20');

    const range = picker.range;
    assert.ok(range.from);
    assert.ok(range.to);
    assert.equal(range.from.getFullYear(), 2026);
    assert.equal(range.from.getMonth(), 10);
    assert.equal(range.from.getDate(), 10);
    assert.equal(range.to.getDate(), 20);

    const trigger = picker.querySelector('.d-datepicker-trigger');
    const downEvent = new CustomEvent('keydown', { bubbles: true });
    downEvent.key = 'ArrowDown';
    trigger.dispatchEvent(downEvent);
    assert.equal(picker.isOpen, true);

    const escEvent = new CustomEvent('keydown', { bubbles: true });
    escEvent.key = 'Escape';
    trigger.dispatchEvent(escEvent);
    assert.equal(picker.isOpen, false);

    const cal = picker.querySelector('d-calendar');
    assert.ok(cal);
    cal.dispatchEvent(new CustomEvent('change', {
      detail: { value: '2026-12-01,2026-12-25', from: '2026-12-01', to: '2026-12-25' }
    }));
    assert.equal(picker.value, '2026-12-01,2026-12-25');
    assert.equal(textSpan.textContent, '2026-12-01 - 2026-12-25');

    picker.disabled = true;
    picker.open();
    assert.equal(picker.isOpen, false);
    assert.equal(trigger.disabled, true);

    const clearablePicker = new DatePickerCtor();
    clearablePicker.setAttribute('clearable', '');
    clearablePicker.setAttribute('value', '2026-11-15');
    await mountComponent(clearablePicker);
    const clrTrigger = clearablePicker.querySelector('.d-datepicker-trigger');
    const bkEvent = new CustomEvent('keydown', { bubbles: true });
    bkEvent.key = 'Backspace';
    clrTrigger.dispatchEvent(bkEvent);
    assert.equal(clearablePicker.value, '');
  });

  it('dQuestionnaire parses questions, validates required steps, manages navigation and emits submit', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();

    const questionsData = [
      {
        name: 'role',
        title: 'what is your role?',
        type: 'single',
        required: true,
        options: [
          { value: 'dev', text: 'developer' },
          { value: 'design', text: 'designer' }
        ]
      },
      {
        name: 'tools',
        title: 'which tools do you use?',
        type: 'multiple',
        options: [
          { value: 'git', text: 'git' },
          { value: 'node', text: 'node' }
        ]
      },
      {
        name: 'notes',
        title: 'extra feedback',
        type: 'text',
        placeholder: 'your feedback'
      }
    ];

    qn.setAttribute('questions', JSON.stringify(questionsData));
    await mountComponent(qn);

    assert.equal(qn.totalSteps, 3);
    assert.equal(qn.activeIndex, 0);

    let submitted = null;
    let stepEvents = [];
    qn.addEventListener('step', (e) => stepEvents.push(e.detail));
    qn.addEventListener('submit', (e) => { submitted = e.detail; });

    qn.next();
    assert.equal(qn.activeIndex, 0);

    qn.setAnswer('role', 'dev');
    assert.equal(qn.answers.role, 'dev');

    qn.next();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(qn.activeIndex, 1);
    assert.equal(stepEvents.length, 1);
    assert.equal(stepEvents[0].step, 'tools');

    qn.setAnswer('tools', ['git', 'node']);
    assert.deepEqual(qn.answers.tools, ['git', 'node']);

    qn.next();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(qn.activeIndex, 2);

    qn.setAnswer('notes', 'clean code');
    qn.next();

    assert.ok(submitted);
    assert.equal(submitted.answers.role, 'dev');
    assert.deepEqual(submitted.answers.tools, ['git', 'node']);
    assert.equal(submitted.answers.notes, 'clean code');

    const parsedJson = JSON.parse(qn.value);
    assert.equal(parsedJson.role, 'dev');
    assert.equal(parsedJson.notes, 'clean code');

    qn.reset();
    assert.equal(qn.activeIndex, 0);
    assert.deepEqual(qn.answers, {});
  });

  it('dDatePicker remounts and reconnects idempotently without duplicate triggers', async () => {
    const DatePickerCtor = customElements.get('d-datepicker');
    const picker = new DatePickerCtor();
    picker.setAttribute('value', '2026-11-19');
    await mountComponent(picker);

    const trigger = picker.querySelector('.d-datepicker-trigger');
    assert.ok(trigger);

    picker.remove();
    document.body.appendChild(picker);
    picker.connectedCallback();

    trigger.dispatchEvent(new CustomEvent('click', { bubbles: true }));
    assert.equal(picker.isOpen, true);

    trigger.dispatchEvent(new CustomEvent('click', { bubbles: true }));
    assert.equal(picker.isOpen, false);
  });

  it('dQuestionnaire reconnects idempotently and handles navigation', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      { name: 'step1', title: 'step 1', type: 'text' },
      { name: 'step2', title: 'step 2', type: 'text' }
    ]));
    await mountComponent(qn);

    assert.equal(qn.activeIndex, 0);

    qn.remove();
    document.body.appendChild(qn);
    qn.connectedCallback();

    qn.next();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(qn.activeIndex, 1);

    qn.prev();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(qn.activeIndex, 0);
  });

  it('dQuestionnaire manages auto advance timer and synchronizes answers', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      {
        name: 'plan',
        title: 'select a plan',
        type: 'single',
        autoAdvance: true,
        options: [
          { value: 'free', text: 'free' },
          { value: 'pro', text: 'pro' }
        ]
      },
      { name: 'note', title: 'notes', type: 'text' }
    ]));
    await mountComponent(qn);

    assert.equal(qn.activeIndex, 0);
    const radioPro = qn.querySelector('d-radiobutton[value="pro"]');
    assert.ok(radioPro);

    radioPro.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { checked: true } }));
    assert.equal(qn.answers.plan, 'pro');

    await new Promise(r => setTimeout(r, 260));
    assert.equal(qn.activeIndex, 1);
  });

  it('dQuestionnaire validates required steps without prototype collisions', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      { name: 'toString', title: 'prototype key', type: 'text', required: true }
    ]));
    await mountComponent(qn);

    qn.next();
    assert.equal(qn.activeIndex, 0);

    qn.setAnswer('toString', 'valid answer');
    qn.setAnswer('__proto__', { evil: true });
    assert.equal(Object.prototype.evil, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(qn.answers, '__proto__'), false);

    const keyEvent = new window.Event('keydown');
    keyEvent.key = '1';
    window.dispatchEvent(keyEvent);
    assert.equal(qn.answers.toString, 'valid answer');

    let submitted = false;
    qn.addEventListener('submit', () => { submitted = true; });
    qn.next();
    assert.equal(submitted, true);
  });

  it('dDatePicker destroys popover on component destroy', async () => {
    const DatePickerCtor = customElements.get('d-datepicker');
    const picker = new DatePickerCtor();
    await mountComponent(picker);

    const popover = picker.querySelector('d-popover');
    assert.ok(popover);

    picker.open();
    assert.equal(picker.isOpen, true);
    assert.equal(popover.isOpened, true);

    picker.destroy();
    assert.equal(picker.isOpen, false);
    assert.equal(popover.isOpened, false);
  });

  it('dCalendar and dDatePicker format user facing display in Japanese era while preserving ISO values', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('era', 'japanese');
    cal.setAttribute('year', '2026');
    cal.setAttribute('month', '5');
    await mountComponent(cal);

    const yearBtn = cal.querySelector('.d-cal-title-btn.year-btn');
    assert.ok(yearBtn);
    assert.equal(yearBtn.textContent, '令和8年');

    cal.querySelector('.d-cal-title-btn.year-btn').dispatchEvent(new CustomEvent('click', { bubbles: true }));
    const yearPickerBtns = cal.querySelectorAll('.d-cal-picker-btn');
    assert.ok(yearPickerBtns.length > 0);
    assert.ok(yearPickerBtns[0].textContent.includes('年'));

    const DatePickerCtor = customElements.get('d-datepicker');
    const picker = new DatePickerCtor();
    picker.setAttribute('era', 'japanese');
    picker.setAttribute('value', '2026-05-15');
    await mountComponent(picker);

    const textSpan = picker.querySelector('.d-datepicker-text');
    assert.ok(textSpan);
    assert.equal(textSpan.textContent, '令和8年5月15日');

    picker.syncForm();
    assert.equal(picker._formValue, '2026-05-15');
  });

  it('dQuestionnaire reacts to showProgress changes and clears advance timers on navigation', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.showProgress = false;
    qn.setAttribute('questions', JSON.stringify([
      { name: 'step1', title: 'Step 1', type: 'single', autoAdvance: true, options: [{ value: 'a', text: 'A' }] },
      { name: 'step2', title: 'Step 2', type: 'text' }
    ]));
    await mountComponent(qn);

    assert.equal(qn.querySelector('d-progress').style.display, 'none');
    qn.showProgress = true;
    assert.equal(qn.querySelector('d-progress').style.display, '');

    qn.goTo(1);
    assert.equal(qn.activeIndex, 1);
  });

  it('dColorPicker preserves initial error on mount and programmatic value updates', async () => {
    const PickerCtor = customElements.get('d-color-picker');
    const picker = new PickerCtor();
    picker.setAttribute('error', 'invalid color');
    await mountComponent(picker);

    assert.equal(picker.error, 'invalid color');
    assert.equal(picker.classList.contains('error'), true);
    assert.equal(picker.querySelector('.error-message')?.textContent, 'invalid color');

    picker.value = '#112233';
    assert.equal(picker.error, 'invalid color');

    picker.input.value = '#445566';
    picker.input.dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(picker.error, '');
    assert.equal(picker.querySelector('.error-message'), null);
  });

  it('dQuestionnaire clears error on single choice click and text input', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      { name: 'role', title: 'Role', type: 'single', options: [{ value: 'dev', text: 'Dev' }] },
      { name: 'notes', title: 'Notes', type: 'text' }
    ]));
    await mountComponent(qn);

    qn.showError('selection required', false);
    assert.equal(qn.error, 'selection required');
    const radio = qn.querySelector('d-radiobutton[value="dev"]');
    radio.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { checked: true } }));
    assert.equal(qn.error, '');
    assert.equal(qn.querySelector('.error-message'), null);

    radio.checked = true;
    qn.showError('still invalid', false);
    radio.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(qn.error, '');
    assert.equal(qn.querySelector('.error-message'), null);

    qn.goTo(1);
    await new Promise(r => setTimeout(r, 200));
    qn.showError('notes required', false);
    assert.equal(qn.error, 'notes required');
    const textInput = qn.querySelector('d-text-input');
    textInput.value = 'hello';
    textInput.dispatchEvent(new CustomEvent('input', { bubbles: true, detail: { value: 'hello' } }));
    assert.equal(qn.error, '');
    assert.equal(qn.querySelector('.error-message'), null);

    qn.showError('cannot submit', false);
    assert.equal(qn.error, 'cannot submit');
    qn.reset();
    assert.equal(qn.error, '');
    assert.equal(qn.querySelector('.error-message'), null);
  });

  it('static form components normalize removed error attribute, clean shake on disconnect, and preserve error across render', async () => {
    const TextCtor = customElements.get('d-text-input');
    const input = new TextCtor();
    await mountComponent(input);

    input.setAttribute('error', 'required');
    input.attributeChangedCallback('error', null, 'required');
    assert.equal(input.error, 'required');
    assert.equal(input.classList.contains('shaking'), true);

    input.removeAttribute('error');
    input.attributeChangedCallback('error', 'required', null);
    assert.equal(input.error, '');
    assert.equal(input.classList.contains('error'), false);
    assert.equal(input.querySelector('.error-message'), null);

    input.showError('still shaking', false);
    assert.equal(input.classList.contains('shaking'), true);
    input.remove();
    input.disconnectedCallback();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(input.classList.contains('shaking'), false);

    class ReactiveField extends dComponent {
      static form = true;
      static get tag() { return 'd-reactive-test-field'; }
      static get props() { return { label: { type: 'string', default: 'name' } }; }
      mount() { this.render(); }
      render() {
        const span = document.createElement('span');
        span.textContent = this.label;
        this.setChildren(span);
      }
    }
    dComponent.define(ReactiveField);

    const reactive = new ReactiveField();
    await mountComponent(reactive);
    reactive.showError('invalid field', false);
    reactive.label = 'updated';
    await new Promise(r => setTimeout(r, 10));
    assert.equal(reactive.querySelector('span')?.textContent, 'updated');
    assert.equal(reactive.querySelector('.error-message')?.textContent, 'invalid field');

    const FileCtor = customElements.get('d-file-input');
    const fileInput = new FileCtor();
    await mountComponent(fileInput);
    fileInput.showError('file required', false);
    fileInput.reset();
    assert.equal(fileInput.error, '');
    assert.equal(fileInput.querySelector('.error-message'), null);

    const ImageCtor = customElements.get('d-image-input');
    const imgInput = new ImageCtor();
    await mountComponent(imgInput);
    imgInput.showError('image required', false);
    imgInput.reset();
    assert.equal(imgInput.error, '');
    assert.equal(imgInput.querySelector('.error-message'), null);

    input.error = '   ';
    assert.equal(input.error, '');
    assert.equal(input.hasAttribute('error'), false);
    assert.equal(input.classList.contains('error'), false);

    const detached = new TextCtor();
    await mountComponent(detached);
    detached.remove();
    detached.showError('first', false);
    detached.showError('second', false);
    assert.equal(detached.querySelectorAll('.error-message').length, 1);
    assert.equal(detached.querySelector('.error-message').textContent, 'second');

    fileInput.value = 'https://example.com/doc.pdf';
    fileInput.showError('file too large', false);
    fileInput.querySelector('.d-file-item-delete').click();
    assert.equal(fileInput.error, '');
    assert.equal(fileInput.querySelector('.error-message'), null);

    const OtpCtor = customElements.get('d-otp');
    const otp = new OtpCtor();
    otp.setAttribute('invalid', '');
    await mountComponent(otp);
    otp.error = 'wrong code';
    otp.error = '';
    assert.equal(otp.invalid, true);
    otp.querySelector('input').value = 'abc';
    otp.querySelector('input').dispatchEvent(new Event('input'));
    assert.equal(otp.invalid, true);
    otp.showError('wrong code', false);
    otp.clear();
    assert.equal(otp.error, '');
    assert.equal(otp.invalid, false);

    const PickerCtor = customElements.get('d-color-picker');
    const picker = new PickerCtor();
    await mountComponent(picker);
    picker.showError('bad color', false);
    picker.setHex('#112233');
    assert.equal(picker.error, 'bad color');

    const KeyCtor = customElements.get('d-key');
    const keyEl = new KeyCtor();
    keyEl.setAttribute('editable', '');
    await mountComponent(keyEl);
    keyEl.showError('invalid shortcut', false);
    const keyErr = keyEl.querySelector('.error-message');
    keyErr.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await new Promise(r => setTimeout(r, 10));
    keyEl.dispatchEvent(new Event('focus', { bubbles: true }));
    assert.equal(keyEl.classList.contains('recording'), true);
    assert.equal(keyEl.error, '');

    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const tOpt = document.createElement('span');
    tOpt.textContent = 'a';
    toggle.appendChild(tOpt);
    await mountComponent(toggle);
    assert.equal(toggle.classList.contains('is-mounted'), true);

    input.showError('first shake', false);
    input.showError('second shake', false);
    input.clearError();
    await new Promise(r => setTimeout(r, 25));
    assert.equal(input.classList.contains('shaking'), false);

    const blankErrInput = new TextCtor();
    blankErrInput.setAttribute('error', '   ');
    await mountComponent(blankErrInput);
    assert.equal(blankErrInput.error, '');
    assert.equal(blankErrInput.hasAttribute('error'), false);
    assert.equal(blankErrInput.querySelector('.error-message'), null);

    let preMountHaptics = 0;
    globalThis.haptic = () => { preMountHaptics++; };

    const RadioCtor = customElements.get('d-radiobutton');
    const preMountRadio = new RadioCtor();
    preMountRadio.setAttribute('error', 'pick option');
    preMountRadio.showError('pick option', true);
    assert.equal(preMountRadio.querySelectorAll('.error-message').length, 0);
    await mountComponent(preMountRadio);
    assert.equal(preMountHaptics, 1);
    assert.equal(preMountRadio.querySelectorAll('.error-message').length, 1);
    assert.equal(preMountRadio.querySelector('.error-message').textContent, 'pick option');

    const attrOnlyInput = new TextCtor();
    attrOnlyInput.setAttribute('error', 'initial error');
    await mountComponent(attrOnlyInput);
    assert.equal(preMountHaptics, 1);
    assert.equal(attrOnlyInput.querySelector('.error-message')?.textContent, 'initial error');
    delete globalThis.haptic;

    assert.equal(picker.setHex('not-a-hex'), false);
    assert.equal(picker.setHex('#223344'), true);

    class HookPropField extends dComponent {
      static get tag() { return 'd-hook-prop-field'; }
      static get props() {
        return {
          token: {
            type: 'string',
            default: '',
            syncAttr: true,
            omitEmpty: true,
            skipRender: true,
            normalize: v => (v == null ? '' : String(v).trim().toUpperCase()),
            onSet(val) { this._hookedVal = val; }
          }
        };
      }
      render() { this._renderCount = (this._renderCount || 0) + 1; }
    }
    dComponent.define(HookPropField);
    const hookEl = new HookPropField();
    hookEl.setAttribute('token', '   ');
    await mountComponent(hookEl);
    assert.equal(hookEl.hasAttribute('token'), false);
    const baseRenders = hookEl._renderCount || 0;
    hookEl.token = '  abc  ';
    assert.equal(hookEl.token, 'ABC');
    assert.equal(hookEl.getAttribute('token'), 'ABC');
    assert.equal(hookEl._hookedVal, 'ABC');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(hookEl._renderCount || 0, baseRenders);

    reactive.showError('keep across empty', false);
    reactive.setChildren(null);
    assert.equal(reactive.querySelector('.error-message')?.textContent, 'keep across empty');
    const bodyEl = document.createElement('strong');
    bodyEl.textContent = 'body';
    reactive.setChildren(bodyEl);
    assert.equal(reactive.querySelector('strong')?.textContent, 'body');
    assert.equal(reactive.querySelector('.error-message')?.textContent, 'keep across empty');
  });

  it('syncs haptic attribute synchronously, composes error onSet hooks, and disables all form components', async () => {
    const TextCtor = customElements.get('d-text-input');
    const hEl = new TextCtor();
    await mountComponent(hEl);
    hEl.haptic = 'false';
    assert.equal(hEl.getAttribute('haptic'), 'false');
    hEl.haptic = '';
    assert.equal(hEl.hasAttribute('haptic'), false);

    class ComposedErrorField extends dComponent {
      static form = true;
      static get tag() { return 'd-composed-error-field'; }
      static get props() {
        return {
          value: { type: 'string', default: 'seed', form: true },
          error: {
            onSet(val, old) {
              this._errorCalls = (this._errorCalls || []).concat([[val, old]]);
            },
            onClear(old) {
              this._clearCalls = (this._clearCalls || []).concat([old]);
            }
          }
        };
      }
      onPropChanged(name) {
        this._changedProps = (this._changedProps || []).concat([name]);
      }
    }
    dComponent.define(ComposedErrorField);
    const composed = new ComposedErrorField();
    await mountComponent(composed);
    composed.error = 'bad';
    assert.equal(composed.querySelector('.error-message')?.textContent, 'bad');
    assert.deepEqual(composed._errorCalls, [['bad', '']]);
    composed.showError('bad', false);
    assert.deepEqual(composed._errorCalls, [['bad', ''], ['bad', 'bad']]);
    composed.clearError();
    assert.deepEqual(composed._clearCalls, ['bad']);
    assert.equal((composed._changedProps || []).includes('error'), false);

    composed.disabled = true;
    assert.equal(composed._formValue, null);
    assert.equal(composed.hasAttribute('disabled'), true);
    composed.disabled = false;
    assert.equal(composed._formValue, 'seed');
    assert.equal(composed.hasAttribute('disabled'), false);

    const ComboCtor = customElements.get('d-combobox');
    const combo = new ComboCtor();
    combo.options = [{ value: 'a', text: 'A' }];
    await mountComponent(combo);
    combo.disabled = true;
    combo.querySelector('.combo').click();
    assert.equal(combo.classList.contains('open'), false);

    const PickerCtor = customElements.get('d-color-picker');
    const picker = new PickerCtor();
    await mountComponent(picker);
    picker.disabled = true;
    picker.open();
    assert.equal(picker.isOpen, false);
    assert.equal(picker.input.disabled, true);

    const FileCtor = customElements.get('d-file-input');
    const fileInput = new FileCtor();
    await mountComponent(fileInput);
    fileInput.disabled = true;
    assert.equal(fileInput.querySelector('input').disabled, true);

    const ImgCtor = customElements.get('d-image-input');
    const imgInput = new ImgCtor();
    await mountComponent(imgInput);
    imgInput.disabled = true;
    assert.equal(imgInput.querySelector('input').disabled, true);

    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const t1 = document.createElement('span');
    t1.textContent = 'one';
    const t2 = document.createElement('span');
    t2.textContent = 'two';
    toggle.append(t1, t2);
    await mountComponent(toggle);
    toggle.disabled = true;
    toggle.querySelectorAll('button').forEach(btn => {
      assert.equal(btn.disabled, true);
    });

    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      { name: 'role', title: 'Role', type: 'single', options: [{ value: 'dev', text: 'Dev' }] },
      { name: 'note', title: 'Note', type: 'text' }
    ]));
    await mountComponent(qn);
    qn.disabled = true;
    assert.equal(qn.querySelector('.d-qn-btn-next').disabled, true);
    assert.equal(qn.querySelector('d-radiobutton').disabled, true);
    qn.goTo(1);
    assert.equal(qn.activeIndex, 0);

    const initialComposed = new ComposedErrorField();
    initialComposed.setAttribute('error', 'mount error');
    await mountComponent(initialComposed);
    assert.deepEqual(initialComposed._errorCalls, [['mount error', '']]);

    let numRenders = 0;
    const numInput = new TextCtor();
    numInput.setAttribute('type', 'number');
    numInput.render = () => { numRenders++; };
    await mountComponent(numInput);
    const baseNumRenders = numRenders;
    numInput.disabled = true;
    assert.equal(numInput.querySelector('.num-btn.up').disabled, true);
    assert.equal(numInput.querySelector('.num-btn.down').disabled, true);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(numRenders, baseNumRenders);

    const DateCtor = customElements.get('d-datepicker');
    const dp = new DateCtor();
    await mountComponent(dp);
    dp.open();
    assert.equal(dp.isOpen, true);
    dp.disabled = true;
    assert.equal(dp.isOpen, false);

    const disabledCombo = new ComboCtor();
    disabledCombo.setAttribute('disabled', '');
    await mountComponent(disabledCombo);
    assert.equal(disabledCombo.querySelector('.combo').hasAttribute('tabindex'), false);
    disabledCombo.connected();
    assert.equal(disabledCombo.querySelector('.combo').hasAttribute('tabindex'), false);

    const RadioCtor = customElements.get('d-radiobutton');
    const r1 = new RadioCtor();
    r1.setAttribute('name', 'tier');
    r1.setAttribute('value', 'free');
    const r2 = new RadioCtor();
    r2.setAttribute('name', 'tier');
    r2.setAttribute('value', 'pro');
    document.body.append(r1, r2);
    await mountComponent(r1);
    await mountComponent(r2);
    r1.classList.add('error', 'invalid');
    r2.showError('pick tier', false);
    r2.clearError();
    assert.equal(r1.classList.contains('error'), false);
    assert.equal(r1.classList.contains('invalid'), false);
    assert.equal(r2.error, '');

    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    await mountComponent(slider);
    assert.equal(slider.getAttribute('tabindex'), '0');
    slider.disabled = true;
    assert.equal(slider.hasAttribute('tabindex'), false);
    slider.disabled = false;
    assert.equal(slider.getAttribute('tabindex'), '0');

    const calEl = document.createElement('d-calendar');
    await mountComponent(calEl);
    const iconBtnEl = document.createElement('d-icon-button');
    const controlBox = document.createElement('div');
    controlBox.appendChild(iconBtnEl);
    controlBox.appendChild(calEl);
    const visitedTags = [];
    dComponent.walkFormControls(controlBox, el => visitedTags.push(el.tagName.toLowerCase()));
    assert.equal(visitedTags.includes('d-icon-button'), true);
    assert.equal(visitedTags.includes('d-calendar'), true);
    assert.equal(visitedTags.includes('button'), false);

    picker.disabled = false;
    picker.open();
    assert.equal(picker.isOpen, true);
    const reparentTarget = document.createElement('div');
    document.body.appendChild(reparentTarget);
    picker.disconnectedCallback();
    reparentTarget.appendChild(picker);
    picker.connectedCallback();
    assert.equal(picker.isOpen, true);
    picker.close();
    assert.equal(picker.isOpen, false);
    picker.dragSB = true;
    picker.disabled = true;
    picker.onDrag({ clientX: 0, clientY: 0 });
    assert.equal(picker.dragSB, false);

    fileInput.disabled = false;
    fileInput.value = 'https://example.com/a.pdf';
    assert.equal(fileInput.querySelector('.d-file-item-delete').disabled, false);
    fileInput.disabled = true;
    assert.equal(fileInput.querySelector('.d-file-item-delete').disabled, true);
    fileInput.disabled = false;
    fileInput.name = '';
    fileInput.value = [new File(['x'], 'x.txt')];
    assert.equal(fileInput._formValue, null);

    imgInput.disabled = false;
    assert.equal(imgInput.querySelector('.edit-btn').disabled, false);
    assert.equal(imgInput.querySelector('.delete-btn').disabled, false);
    imgInput.disabled = true;
    assert.equal(imgInput.querySelector('.edit-btn').disabled, true);
    assert.equal(imgInput.querySelector('.delete-btn').disabled, true);

    dp.disabled = false;
    dp.mode = 'multiple';
    dp.value = '2026-11-10,2026-11-12';
    assert.equal(dp.selectedDates.length, 2);

    const KeyCtor = customElements.get('d-key');
    const keyEl = new KeyCtor();
    keyEl.setAttribute('editable', '');
    await mountComponent(keyEl);
    keyEl.value = 'cmd+k';
    assert.equal(keyEl._formValue, 'cmd+k');
    keyEl.value = '';
    assert.equal(keyEl._formValue, null);

    dp.clearable = true;
    dp.value = '2026-11-10';
    assert.equal(dp.querySelector('.d-datepicker-clear').style.display, 'inline-flex');
    dp.disabled = true;
    assert.equal(dp.querySelector('.d-datepicker-clear').style.display, 'none');
    dp.disabled = false;
    assert.equal(dp.querySelector('.d-datepicker-clear').style.display, 'inline-flex');

    const CalendarCtor = customElements.get('d-calendar');
    const disabledCal = new CalendarCtor();
    disabledCal.setAttribute('disabled', '');
    await mountComponent(disabledCal);
    assert.equal(disabledCal.classList.contains('disabled'), true);

    const toggleAnim = new ToggleCtor();
    const ta = document.createElement('span');
    ta.textContent = 'a';
    const tb = document.createElement('span');
    tb.textContent = 'b';
    toggleAnim.append(ta, tb);
    await mountComponent(toggleAnim);
    toggleAnim.classList.add('animating');
    const ghost = document.createElement('div');
    ghost.className = 'd-toggle-ghost';
    toggleAnim.querySelector('.d-toggle-track').appendChild(ghost);
    toggleAnim.destroy();
    assert.equal(toggleAnim.classList.contains('animating'), false);
    assert.equal(toggleAnim.querySelector('.d-toggle-ghost'), null);

    combo.showError('pick one', false);
    combo.addOption('extra', 'extra');
    assert.equal(combo.error, '');

    if (!customElements.get('d-multi-omit-test')) {
      class dMultiOmitTest extends dComponent {
        static form = true;
        static get tag() { return 'd-multi-omit-test'; }
        static get props() {
          return {
            primary: { type: 'string', default: '', form: true, formOmitEmpty: true },
            secondary: { type: 'string', default: 'keep', form: true }
          };
        }
      }
      dComponent.define(dMultiOmitTest);
    }
    const MultiCtor = customElements.get('d-multi-omit-test');
    const multiEl = new MultiCtor();
    await mountComponent(multiEl);
    multiEl.syncForm();
    assert.equal(multiEl._formValue.get('primary'), null);
    assert.equal(multiEl._formValue.get('secondary'), 'keep');
  });

  it('handles form prop caching, file attribute reflection, error clear guards, radio peer errors, toggle teardown, and hold button disabled sync', async () => {
    let onClearCalls = 0;
    if (!customElements.get('d-guard-test')) {
      class dGuardTest extends dComponent {
        static form = true;
        static get tag() { return 'd-guard-test'; }
        static get props() {
          return {
            value: { type: 'any', default: null, form: true, syncAttr: true },
            error: {
              onClear() {
                onClearCalls++;
              }
            }
          };
        }
      }
      dComponent.define(dGuardTest);
    }

    const GuardCtor = customElements.get('d-guard-test');
    assert.deepEqual(Object.keys(GuardCtor.props).filter(k => GuardCtor.props[k].form), ['value']);

    const el = new GuardCtor();
    await mountComponent(el);

    el.clearError();
    assert.equal(onClearCalls, 0);

    el.showError('required', false);
    el.clearError();
    assert.equal(onClearCalls, 1);

    let offsetReads = 0;
    Object.defineProperty(el, 'offsetWidth', {
      configurable: true,
      get() {
        offsetReads++;
        return 0;
      }
    });
    el.showError('invalid', false);
    offsetReads = 0;
    el.clearError();
    el.shake();
    assert.equal(offsetReads, 1);
    assert.equal(el.classList.contains('shaking'), true);

    el.value = 'kept';
    assert.equal(el._formValue, 'kept');
    el.disabled = true;
    assert.equal(el._formValue, null);
    el.disabled = false;
    assert.equal(el._formValue, 'kept');

    if (typeof File !== 'undefined') {
      const f = new File(['hello'], 'hello.txt', { type: 'text/plain' });
      el.value = f;
      assert.equal(el.hasAttribute('value'), false);
      el.value = [f];
      assert.equal(el.hasAttribute('value'), false);
    }

    const RadioCtor = customElements.get('d-radiobutton');
    const r1 = new RadioCtor();
    r1.setAttribute('name', 'tier');
    r1.setAttribute('value', 'free');
    const r2 = new RadioCtor();
    r2.setAttribute('name', 'tier');
    r2.setAttribute('value', 'pro');
    document.body.append(r1, r2);
    await mountComponent(r1);
    await mountComponent(r2);
    r1.showError('pick tier', false);
    assert.equal(r1.error, 'pick tier');
    r2.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(r1.error, '');

    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const o1 = document.createElement('span');
    o1.textContent = 'one';
    const o2 = document.createElement('span');
    o2.textContent = 'two';
    toggle.append(o1, o2);
    await mountComponent(toggle);
    toggle.value = 1;
    const toggleBtns = toggle.querySelectorAll('button');
    toggleBtns[0].classList.add('active', 'd-toggle-entering');
    toggleBtns[1].classList.remove('active');
    toggle.destroy();
    assert.equal(toggleBtns[0].classList.contains('active'), false);
    assert.equal(toggleBtns[0].classList.contains('d-toggle-entering'), false);
    assert.equal(toggleBtns[1].classList.contains('active'), true);

    const HoldCtor = customElements.get('d-hold-button');
    const hold = new HoldCtor();
    const existingBtn = document.createElement('button');
    existingBtn.textContent = 'confirm';
    hold.appendChild(existingBtn);
    hold.setAttribute('disabled', '');
    await mountComponent(hold);
    assert.equal(existingBtn.disabled, true);
  });

  it('clears radio peer errors via error setter and attribute removal', async () => {
    const RadioCtor = customElements.get('d-radiobutton');
    const r1 = new RadioCtor();
    r1.setAttribute('name', 'plan');
    r1.setAttribute('value', 'basic');
    const r2 = new RadioCtor();
    r2.setAttribute('name', 'plan');
    r2.setAttribute('value', 'pro');
    document.body.append(r1, r2);
    await mountComponent(r1);
    await mountComponent(r2);

    r1.showError('pick plan', false);
    r2.showError('pick plan', false);
    r2.error = '';
    assert.equal(r1.error, '');
    assert.equal(r1.classList.contains('error'), false);

    r1.showError('pick plan', false);
    r2.showError('pick plan', false);
    r2.removeAttribute('error');
    r2.attributeChangedCallback('error', 'pick plan', null);
    assert.equal(r1.error, '');
    assert.equal(r1.classList.contains('error'), false);
  });

  it('dHoldButton cancels an active hold immediately when disabled mid hold', async () => {
    const HoldCtor = customElements.get('d-hold-button');
    const hold = new HoldCtor();
    hold.setAttribute('delay', '80');
    document.body.appendChild(hold);
    await mountComponent(hold);

    let confirmed = 0;
    hold.addEventListener('confirm', () => confirmed++);

    const ev = new Event('pointerdown', { bubbles: true });
    ev.button = 0;
    hold.dispatchEvent(ev);
    assert.equal(hold.hasAttribute('holding'), true);

    hold.disabled = true;
    assert.equal(hold.hasAttribute('holding'), false);
    await new Promise(r => setTimeout(r, 110));
    assert.equal(confirmed, 0);
  });

  it('dDatePicker renders internal calendar once on single prop change', async () => {
    const PickerCtor = customElements.get('d-datepicker');
    const picker = new PickerCtor();
    document.body.appendChild(picker);
    await mountComponent(picker);

    const calendar = picker.querySelector('d-calendar');
    let renderCalls = 0;
    const origSetChildren = calendar.setChildren.bind(calendar);
    calendar.setChildren = (...args) => {
      renderCalls++;
      return origSetChildren(...args);
    };

    picker.min = '2026-01-01';
    await Promise.resolve();
    assert.equal(renderCalls, 1);
  });

  it('dFileInput renders file list once per add and remove operation', async () => {
    const FileCtor = customElements.get('d-file-input');
    const input = new FileCtor();
    input.setAttribute('multiple', '');
    document.body.appendChild(input);
    await mountComponent(input);

    const list = input.querySelector('.d-file-list');
    let renderCalls = 0;
    const origReplace = list.replaceChildren.bind(list);
    list.replaceChildren = (...nodes) => {
      renderCalls++;
      return origReplace(...nodes);
    };

    const fileA = typeof File !== 'undefined'
      ? new File(['a'], 'a.txt', { type: 'text/plain' })
      : { name: 'a.txt', size: 1, type: 'text/plain' };
    const fileB = typeof File !== 'undefined'
      ? new File(['b'], 'b.txt', { type: 'text/plain' })
      : { name: 'b.txt', size: 1, type: 'text/plain' };

    input.value = [fileA, fileB];
    assert.equal(renderCalls, 1);

    input.querySelectorAll('.d-file-item-delete')[0].click();
    assert.equal(renderCalls, 2);
  });

  it('dQuestionnaire detaches step option listeners when moving to another step', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      {
        name: 'role',
        title: 'role',
        type: 'single',
        options: [
          { value: 'dev', text: 'developer' },
          { value: 'ops', text: 'operations' }
        ]
      },
      {
        name: 'note',
        title: 'note',
        type: 'text'
      }
    ]));
    document.body.appendChild(qn);
    await mountComponent(qn);

    const firstRow = qn.querySelector('.d-qn-option-row');
    assert.ok(firstRow);
    qn.goTo(1);
    await new Promise(r => setTimeout(r, 200));

    const before = qn.answers.role;
    firstRow.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(qn.answers.role, before);
  });

  it('dSlider cancels pending drag throttle timer on release and disable', async () => {
    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    slider.setAttribute('min', '0');
    slider.setAttribute('max', '100');
    slider.setAttribute('step', '1');
    slider.setAttribute('value', '10');
    slider.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 20 });
    document.body.appendChild(slider);
    await mountComponent(slider);

    const inputs = [];
    slider.addEventListener('input', e => inputs.push(e.detail));

    const downEv = new Event('pointerdown', { bubbles: true, cancelable: true });
    downEv.clientX = 25;
    downEv.clientY = 10;
    slider.dispatchEvent(downEv);

    const moveEv = new Event('pointermove', { bubbles: true });
    moveEv.clientX = 40;
    moveEv.clientY = 10;
    window.dispatchEvent(moveEv);

    const upEv = new Event('pointerup', { bubbles: true });
    upEv.clientX = 80;
    upEv.clientY = 10;
    window.dispatchEvent(upEv);

    assert.equal(slider.value, 80);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(slider.value, 80);
    assert.equal(inputs[inputs.length - 1], 80);
  });

  it('dCombobox updates selected text once when adding an item via input', async () => {
    const ComboCtor = customElements.get('d-combobox');
    const combo = new ComboCtor();
    combo.setAttribute('allow-input', '');
    combo.options = [{ value: 'a', text: 'alpha' }];
    document.body.appendChild(combo);
    await mountComponent(combo);

    const selectedSpan = combo.querySelector('.selected');
    let refreshCount = 0;
    let selectedText = selectedSpan.textContent;
    Object.defineProperty(selectedSpan, 'textContent', {
      configurable: true,
      get() { return selectedText; },
      set(v) {
        refreshCount++;
        selectedText = String(v);
      }
    });

    const addInput = combo.querySelector('.add-input');
    addInput.value = 'beta';
    combo.querySelector('.add-btn').click();
    assert.equal(combo.value, 'beta');
    assert.equal(combo.querySelector('.selected').textContent, 'beta');
    assert.equal(refreshCount, 1);

    refreshCount = 0;
    addInput.value = 'beta';
    combo.querySelector('.add-btn').click();
    assert.equal(refreshCount, 1);
  });

  it('dDatePicker enables inner calendar day selection when re enabled after disabled mount', async () => {
    const PickerCtor = customElements.get('d-datepicker');
    const picker = new PickerCtor();
    picker.setAttribute('value', '2026-11-10');
    picker.setAttribute('disabled', '');
    document.body.appendChild(picker);
    await mountComponent(picker);

    picker.disabled = false;
    picker.open();
    const targetDay = picker.querySelector('d-calendar').querySelector('.d-cal-day[day-date="2026-11-20"]');
    assert.equal(targetDay.disabled, false);
    targetDay.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(picker.value, '2026-11-20');
  });

  it('dComponent syncs pre upgrade syncAttr properties onto host on connection', async () => {
    const tag = 'd-preupgrade-sync-test';
    const preEl = document.createElement(tag);
    Object.defineProperty(preEl, 'disabled', {
      value: true,
      writable: true,
      enumerable: true,
      configurable: true
    });

    if (!customElements.get(tag)) {
      class dPreUpgradeSyncTest extends dComponent {
        static interactive = true;
        static get tag() { return tag; }
      }
      dComponent.define(dPreUpgradeSyncTest);
    }

    const Ctor = customElements.get(tag);
    const origBase = Object.getPrototypeOf(dComponent);
    class UpgradeShim extends origBase {
      constructor(...args) {
        super(...args);
        Object.setPrototypeOf(preEl, new.target.prototype);
        return preEl;
      }
    }

    Object.setPrototypeOf(dComponent, UpgradeShim);
    try {
      new Ctor();
    } finally {
      Object.setPrototypeOf(dComponent, origBase);
    }

    assert.equal(preEl.hasAttribute('disabled'), false);
    await mountComponent(preEl);
    assert.equal(preEl.disabled, true);
    assert.equal(preEl.hasAttribute('disabled'), true);
  });

  it('clears stale pending attribute writes when pre connect attributes override them', async () => {
    const tag = 'd-pending-attr-override-test';
    if (!customElements.get(tag)) {
      class dPendingAttrOverrideTest extends dComponent {
        static get tag() { return tag; }
        static get props() {
          return {
            label: { type: 'string', default: '', skipRender: true }
          };
        }
      }
      dComponent.define(dPendingAttrOverrideTest);
    }

    const Ctor = customElements.get(tag);
    const el = new Ctor();
    el.label = 'fromProp';
    el.setAttribute('label', 'fromAttr');
    el.attributeChangedCallback('label', null, 'fromAttr');
    await mountComponent(el);

    assert.equal(el.label, 'fromAttr');
    assert.equal(el.getAttribute('label'), 'fromAttr');
  });

  it('invokes custom error onSet once when subclassing a defined form component', async () => {
    const baseTag = 'd-base-form-sub-test';
    const childTag = 'd-child-form-sub-test';
    let baseCalls = 0;

    if (!customElements.get(baseTag)) {
      class dBaseFormSubTest extends dComponent {
        static form = true;
        static get tag() { return baseTag; }
        static get props() {
          return {
            error: {
              type: 'string',
              default: '',
              onSet() { baseCalls++; }
            }
          };
        }
      }
      dComponent.define(dBaseFormSubTest);

      class dChildFormSubTest extends dBaseFormSubTest {
        static get tag() { return childTag; }
        static get props() {
          return {
            ...dBaseFormSubTest.props,
            extra: { type: 'string', default: '' }
          };
        }
      }
      dComponent.define(dChildFormSubTest);
    }

    const ChildCtor = customElements.get(childTag);
    const child = new ChildCtor();
    await mountComponent(child);

    child.error = 'required field';
    assert.equal(baseCalls, 1);
    assert.equal(child.querySelector('.error-message')?.textContent, 'required field');
  });

  it('dColorPicker initializes disabled input when mounted detached', () => {
    const PickerCtor = customElements.get('d-color-picker');
    const picker = new PickerCtor();
    picker.setAttribute('disabled', '');
    dComponent.mountSync(picker);

    assert.equal(picker.input.disabled, true);
  });

  it('dQuestionnaire updates radio checked state on keyboard shortcut', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      {
        name: 'plan',
        title: 'choose plan',
        type: 'single',
        options: [
          { value: 'free', text: 'free tier' },
          { value: 'pro', text: 'pro tier' }
        ]
      }
    ]));
    await mountComponent(qn);
    const radios = Array.from(qn.querySelectorAll('d-radiobutton'));
    for (const r of radios) r.connectedCallback();
    await new Promise(r => setTimeout(r, 10));

    const origActive = document.activeElement;
    document.activeElement = qn.querySelector('.d-qn-option-row');
    try {
      const keyEvent = new window.Event('keydown');
      keyEvent.key = '2';
      window.dispatchEvent(keyEvent);
    } finally {
      document.activeElement = origActive;
    }

    assert.equal(radios.length, 2);
    assert.equal(radios[0].checked, false);
    assert.equal(radios[1].checked, true);
    assert.equal(qn.answers.plan, 'pro');
  });

  it('dToggle replaces active button cleanly when value changes mid animation', async () => {
    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const s1 = document.createElement('span');
    s1.textContent = 'one';
    const s2 = document.createElement('span');
    s2.textContent = 'two';
    const s3 = document.createElement('span');
    s3.textContent = 'three';
    toggle.append(s1, s2, s3);
    await mountComponent(toggle);

    const buttons = toggle.querySelectorAll('button');
    buttons[0].offsetWidth = 80;
    buttons[1].offsetWidth = 80;
    buttons[2].offsetWidth = 80;

    toggle.value = 1;
    assert.equal(toggle.classList.contains('animating'), true);

    toggle.value = 2;
    assert.equal(toggle.classList.contains('animating'), false);
    assert.equal(toggle.value, 2);
    assert.equal(buttons[2].classList.contains('active'), true);
    assert.equal(buttons[0].classList.contains('active'), false);
  });

  it('dToggle keeps animating slide state when clicked', async () => {
    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const s1 = document.createElement('span');
    s1.textContent = 'first';
    const s2 = document.createElement('span');
    s2.textContent = 'second';
    toggle.append(s1, s2);
    await mountComponent(toggle);

    const buttons = toggle.querySelectorAll('button');
    buttons[0].offsetWidth = 80;
    buttons[1].offsetWidth = 80;

    buttons[1].click();
    assert.equal(toggle.value, 1);
    assert.equal(toggle.classList.contains('animating'), true);
    assert.ok(toggle.querySelector('.d-toggle-ghost'));
  });

  it('dCombobox preserves function and node options across reconnect without writing options attribute', async () => {
    const ComboCtor = customElements.get('d-combobox');
    const combo = new ComboCtor();
    const nodeLabel = document.createElement('span');
    nodeLabel.textContent = 'node item';
    const fnLabel = () => 'computed item';
    combo.options = [
      { value: 'fn', label: fnLabel },
      { value: 'node', label: nodeLabel }
    ];
    await mountComponent(combo);

    assert.equal(combo.hasAttribute('options'), false);
    assert.equal(combo.options.length, 2);
    assert.equal(typeof combo.options[0].label, 'function');
    assert.equal(combo.options[1].label, nodeLabel);

    combo.remove();
    document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 15));

    assert.equal(combo.hasAttribute('options'), false);
    assert.equal(combo.options.length, 2);
    assert.equal(typeof combo.options[0].label, 'function');
    assert.equal(combo.options[1].label, nodeLabel);
  });

  it('dRadioButton populates checked and label state on detached mountSync', () => {
    const RadioCtor = customElements.get('d-radiobutton');
    const radio = new RadioCtor();
    radio.setAttribute('name', 'tier');
    radio.setAttribute('value', 'pro');
    radio.setAttribute('text', 'pro plan');
    radio.setAttribute('checked', '');
    dComponent.mountSync(radio);

    assert.equal(radio.querySelector('input').checked, true);
    assert.equal(radio.checked, true);
    assert.equal(radio.querySelector('.d-radio-label')?.textContent, 'pro plan');
  });

  it('dSlider updates scale once on pointerup', async () => {
    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    slider.setAttribute('min', '0');
    slider.setAttribute('max', '100');
    slider.setAttribute('step', '1');
    slider.setAttribute('value', '20');
    await mountComponent(slider);

    slider.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 20 });
    const downEv = new Event('pointerdown', { bubbles: true, cancelable: true });
    downEv.clientX = 20;
    downEv.clientY = 5;
    slider.dispatchEvent(downEv);

    let scaleWrites = 0;
    const origSetProp = slider.style.setProperty.bind(slider.style);
    slider.style.setProperty = (k, v) => {
      if (k === '--slider-scale-x') scaleWrites++;
      return origSetProp(k, v);
    };

    const upEv = new Event('pointerup', { bubbles: true, cancelable: true });
    upEv.clientX = 65;
    upEv.clientY = 5;
    window.dispatchEvent(upEv);
    await new Promise(r => setTimeout(r, 15));

    assert.equal(slider.value, 65);
    assert.equal(scaleWrites, 1);
  });

  it('dTextInput clears inner input id when id prop becomes empty', async () => {
    const TextCtor = customElements.get('d-text-input');
    const input = new TextCtor();
    input.setAttribute('id', 'email_field');
    await mountComponent(input);

    assert.equal(input.querySelector('input').id, 'email_field_inner');
    input.id = '';
    assert.equal(input.querySelector('input').id, '');
  });

  it('dQuestionnaire preserves non editable d-key during container disabling', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('disabled', '');
    qn.setAttribute('questions', JSON.stringify([
      { name: 'shortcut', title: 'press key', type: 'text' }
    ]));
    await mountComponent(qn);

    const staticKey = document.createElement('d-key');
    staticKey.setAttribute('keys', 'cmd+k');
    const editableKey = document.createElement('d-key');
    editableKey.setAttribute('editable', '');
    qn.querySelector('.d-qn-stage').append(staticKey, editableKey);
    dComponent.mountSync(staticKey);
    dComponent.mountSync(editableKey);

    qn.disabled = false;
    qn.disabled = true;
    assert.equal(staticKey.disabled, false);
    assert.equal(editableKey.disabled, true);
  });

  it('clears pending pre mount error haptic when a subsequent showError disables haptics', async () => {
    let hapticCount = 0;
    window.haptic = () => { hapticCount++; };

    const InputCtor = customElements.get('d-text-input');
    const field = new InputCtor();
    field.showError('required', true);
    field.showError('required', false);
    await mountComponent(field);

    assert.equal(field.error, 'required');
    assert.equal(hapticCount, 0);
  });

  it('cancels pending shake microtask on disconnect and avoids redundant attribute writes', async () => {
    const origRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = undefined;
    try {
      const InputCtor = customElements.get('d-text-input');
      const input = new InputCtor();
      await mountComponent(input);

      input.shake();
      assert.equal(input.classList.contains('shaking'), true);
      input.shake();
      assert.equal(input.classList.contains('shaking'), false);
      input.remove();
      input.disconnectedCallback();
      await new Promise(r => setTimeout(r, 15));
      assert.equal(input.classList.contains('shaking'), false);

      let setCalls = 0;
      let removeCalls = 0;
      const origSet = input.setAttribute.bind(input);
      const origRemove = input.removeAttribute.bind(input);
      input.setAttribute = (k, v) => { setCalls++; return origSet(k, v); };
      input.removeAttribute = (k) => { removeCalls++; return origRemove(k); };

      input.reflectAttribute('value', 'same');
      assert.equal(setCalls, 1);
      setCalls = 0;
      removeCalls = 0;
      input.reflectAttribute('value', 'same');
      assert.equal(setCalls, 0);
      assert.equal(removeCalls, 0);
      input.reflectAttribute('disabled', false);
      assert.equal(removeCalls, 0);
    } finally {
      window.requestAnimationFrame = origRaf;
    }
  });

  it('toggles dCalendar disabled state without rerendering while preserving min and max bounds', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('month', '6');
    cal.setAttribute('year', '2026');
    cal.setAttribute('min', '2026-06-10');
    cal.setAttribute('max', '2026-06-20');
    await mountComponent(cal);

    let renders = 0;
    const origSetChildren = cal.setChildren.bind(cal);
    cal.setChildren = (...args) => { renders++; return origSetChildren(...args); };

    cal.disabled = true;
    assert.equal(renders, 0);
    assert.equal(cal.classList.contains('disabled'), true);
    assert.equal(cal.querySelector('.d-cal-nav-btn.prev')?.disabled, true);
    assert.equal(cal.querySelector('[day-date="2026-06-15"]')?.disabled, true);

    cal.disabled = false;
    assert.equal(renders, 0);
    assert.equal(cal.classList.contains('disabled'), false);
    assert.equal(cal.querySelector('.d-cal-nav-btn.prev')?.disabled, false);
    assert.equal(cal.querySelector('[day-date="2026-06-15"]')?.disabled, false);
    assert.equal(cal.querySelector('[day-date="2026-06-05"]')?.disabled, true);
    assert.equal(cal.querySelector('[day-date="2026-06-25"]')?.disabled, true);
  });

  it('scopes dRadioButton peer error clearing per d-questionnaire container', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const RadioCtor = customElements.get('d-radiobutton');

    const q1 = new QnCtor();
    const q2 = new QnCtor();

    const r1 = new RadioCtor();
    r1.setAttribute('name', 'choice');
    r1.setAttribute('value', 'a');

    const r2 = new RadioCtor();
    r2.setAttribute('name', 'choice');
    r2.setAttribute('value', 'b');

    q1.appendChild(r1);
    q2.appendChild(r2);
    document.body.append(q1, q2);
    dComponent.mountSync(q1);
    dComponent.mountSync(q2);
    dComponent.mountSync(r1);
    dComponent.mountSync(r2);

    r1.showError('required', false);
    r2.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(r1.error, 'required');
  });

  it('dComponent coerces removed boolean attributes strictly to false', async () => {
    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    toggle.setAttribute('disabled', '');
    await mountComponent(toggle);
    assert.equal(toggle.disabled, true);

    toggle.removeAttribute('disabled');
    toggle.attributeChangedCallback('disabled', '', null);
    assert.strictEqual(toggle.disabled, false);

    let propCalls = 0;
    const origChanged = toggle.onPropChanged.bind(toggle);
    toggle.onPropChanged = (name, val, oldVal) => {
      propCalls++;
      return origChanged(name, val, oldVal);
    };
    toggle.disabled = false;
    assert.equal(propCalls, 0);
  });

  it('dCombobox applies disabled state on detached mountSync', () => {
    const ComboCtor = customElements.get('d-combobox');
    const combo = new ComboCtor();
    combo.setAttribute('allow-input', '');
    combo.setAttribute('disabled', '');
    dComponent.mountSync(combo);

    assert.equal(combo.disabled, true);
    assert.equal(combo.querySelector('.combo').hasAttribute('tabindex'), false);
    assert.equal(combo.querySelector('.add-input').disabled, true);
  });

  it('dDatePicker applies disabled class to trigger on initial mount', () => {
    const PickerCtor = customElements.get('d-datepicker');
    const picker = new PickerCtor();
    picker.setAttribute('disabled', '');
    dComponent.mountSync(picker);

    assert.equal(picker.querySelector('.d-datepicker-trigger')?.classList.contains('disabled'), true);
  });

  it('ignores pointerdown on slider error message without altering value or preventing default', async () => {
    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    slider.setAttribute('min', '0');
    slider.setAttribute('max', '100');
    slider.setAttribute('value', '25');
    slider.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 20 });
    document.body.appendChild(slider);
    await mountComponent(slider);

    slider.showError('out of range', false);
    const errEl = slider.querySelector('.error-message');

    const pd = new Event('pointerdown', { bubbles: true, cancelable: true });
    pd.clientX = 90;
    pd.clientY = 10;
    errEl.dispatchEvent(pd);

    assert.equal(pd.defaultPrevented, false);
    assert.equal(slider.value, 25);
    assert.equal(slider.error, 'out of range');
  });

  it('dCalendar normalizes unpadded min and max bounds across disabled toggles', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('month', '6');
    cal.setAttribute('year', '2026');
    cal.setAttribute('min', '2026-6-10');
    cal.setAttribute('max', '2026-6-20');
    await mountComponent(cal);

    let renders = 0;
    const origSetChildren = cal.setChildren.bind(cal);
    cal.setChildren = (...args) => { renders++; return origSetChildren(...args); };

    cal.disabled = true;
    cal.disabled = false;
    assert.equal(renders, 0);
    assert.equal(cal.querySelector('[day-date="2026-06-15"]')?.disabled, false);
    assert.equal(cal.querySelector('[day-date="2026-06-05"]')?.disabled, true);
    assert.equal(cal.querySelector('[day-date="2026-06-25"]')?.disabled, true);
  });

  it('dDatePicker closes popover on destroy, does not duplicate close events, and reconnects cleanly', async () => {
    const PickerCtor = customElements.get('d-datepicker');
    const picker = new PickerCtor();
    let closeCount = 0;
    picker.addEventListener('close', () => { closeCount++; });
    await mountComponent(picker);

    picker.open();
    assert.equal(picker.isOpen, true);
    assert.equal(picker.querySelector('d-popover').isOpened, true);

    picker.querySelector('d-popover').dispatchEvent(new Event('close', { bubbles: true }));
    assert.equal(picker.isOpen, false);
    assert.equal(closeCount, 1);

    picker.open();
    picker.destroy();
    assert.equal(picker.isOpen, false);
    assert.equal(picker.querySelector('d-popover').isOpened, false);

    picker.connectedCallback();
    await mountComponent(picker);
    picker.open();
    assert.equal(picker.isOpen, true);
  });

  it('dCalendar ignores day clicks when disabled or outside min max bounds', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.setAttribute('month', '6');
    cal.setAttribute('year', '2026');
    cal.setAttribute('min', '2026-06-10');
    cal.setAttribute('max', '2026-06-20');
    await mountComponent(cal);

    const beforeMin = cal.querySelector('.d-cal-day[day-date="2026-06-05"]');
    assert.equal(beforeMin.disabled, true);
    beforeMin.click();
    assert.equal(cal.value, '');

    const afterMax = cal.querySelector('.d-cal-day[day-date="2026-06-25"]');
    assert.equal(afterMax.disabled, true);
    afterMax.click();
    assert.equal(cal.value, '');

    cal.disabled = true;
    cal.querySelector('.d-cal-day[day-date="2026-06-15"]').click();
    assert.equal(cal.value, '');

    cal.disabled = false;
    cal.querySelector('.d-cal-day[day-date="2026-06-15"]').click();
    assert.equal(cal.value, '2026-06-15');
  });

  it('dDatePicker emits open event once without duplicating popover open event', async () => {
    const PickerCtor = customElements.get('d-datepicker');
    const picker = new PickerCtor();
    let openCount = 0;
    picker.addEventListener('open', () => { openCount++; });
    await mountComponent(picker);

    picker.open();
    assert.equal(openCount, 1);
  });

  it('dFileInput updates remote file label on locale change for single string values', async () => {
    const FileCtor = customElements.get('d-file-input');
    const fi = new FileCtor();
    fi.value = 'https://example.com/report.pdf';
    document.body.appendChild(fi);
    await mountComponent(fi);

    const beforeText = fi.querySelector('.d-file-item-size')?.textContent;
    fi.locale = 'ja';
    const afterText = fi.querySelector('.d-file-item-size')?.textContent;

    assert.equal(beforeText, 'remote file');
    assert.equal(afterText, 'リモートファイル');
  });

  it('dQuestionnaire ignores multi select row clicks when inner checkbox is disabled', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([{
      name: 'skills',
      title: 'select skills',
      type: 'multiple',
      options: [{ value: 'js', text: 'js' }]
    }]));
    await mountComponent(qn);

    const row = qn.querySelector('.d-qn-option-row');
    const cb = row.querySelector('d-checkbox');
    cb.disabled = true;
    row.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(cb.checked, false);
  });

  it('dDatePicker emits a single change event when inner calendar selects a date', async () => {
    const PickerCtor = customElements.get('d-datepicker');
    const picker = new PickerCtor();
    await mountComponent(picker);

    let changeCount = 0;
    let lastValue = null;
    picker.addEventListener('change', (e) => {
      changeCount++;
      lastValue = e.detail?.value;
    });

    picker.querySelector('d-calendar').dispatchEvent(new CustomEvent('change', {
      bubbles: true,
      detail: { value: '2026-05-10' }
    }));

    assert.equal(changeCount, 1);
    assert.equal(lastValue, '2026-05-10');
  });

  it('dQuestionnaire preserves predisabled inner controls across disabled toggle', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([{
      name: 'skills',
      title: 'select skills',
      type: 'multiple',
      options: [
        { value: 'js', text: 'js' },
        { value: 'py', text: 'py' }
      ]
    }]));
    await mountComponent(qn);

    const checkboxes = qn.querySelectorAll('d-checkbox');
    checkboxes[0].disabled = true;

    qn.disabled = true;
    assert.equal(checkboxes[0].disabled, true);
    assert.equal(checkboxes[1].disabled, true);

    qn.disabled = false;
    assert.equal(checkboxes[0].disabled, true);
    assert.equal(checkboxes[1].disabled, false);

    qn.disabled = true;
    qn.questions = JSON.stringify([{
      name: 'role',
      title: 'select role',
      type: 'multiple',
      options: [{ value: 'dev', text: 'dev' }]
    }]);
    assert.equal(qn.querySelector('d-checkbox').disabled, true);

    qn.destroy();
    assert.equal(qn.querySelector('d-checkbox').disabled, false);
    assert.equal(checkboxes[1].disabled, true);
    qn.connectedCallback();
    assert.equal(qn.querySelector('d-checkbox').disabled, true);
  });

  it('dDatePicker emits close once on close() and dToggle suppresses change during default mount', async () => {
    const PickerCtor = customElements.get('d-datepicker');
    const picker = new PickerCtor();
    let closeCount = 0;
    picker.addEventListener('close', () => { closeCount++; });
    await mountComponent(picker);
    picker.open();
    picker.close();
    assert.equal(closeCount, 1);

    const ToggleCtor = customElements.get('d-toggle');
    const toggle = new ToggleCtor();
    const s1 = document.createElement('span');
    s1.textContent = 'a';
    const s2 = document.createElement('span');
    s2.textContent = 'b';
    s2.setAttribute('default', '');
    toggle.append(s1, s2);
    let changeCount = 0;
    toggle.addEventListener('change', () => { changeCount++; });
    await mountComponent(toggle);
    assert.equal(toggle.value, 1);
    assert.equal(changeCount, 0);
    toggle.querySelectorAll('button')[0].click();
    await new Promise(r => setTimeout(r, 400));
    assert.equal(changeCount, 1);
  });

  it('dSlider updates step and sfx dynamically without stale HTML attribute overrides', async () => {
    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    slider.setAttribute('min', '0');
    slider.setAttribute('max', '10');
    slider.setAttribute('step', '2');
    slider.setAttribute('value', '2');
    slider.setAttribute('sfx', '/initial.mp3');
    await mountComponent(slider);

    assert.equal(slider.sound.src.includes('/initial.mp3'), true);

    slider.step = 0.5;
    assert.equal(slider.getAttribute('step'), '0.5');
    slider.focus();
    const keyEvt = new Event('keydown', { bubbles: true });
    keyEvt.key = 'ArrowRight';
    slider.dispatchEvent(keyEvt);
    assert.equal(slider.value, 2.5);

    slider.step = 'any';
    assert.equal(slider.getAttribute('step'), 'any');
    slider.sfx = '/updated.mp3';
    assert.equal(slider.getAttribute('sfx'), '/updated.mp3');
    assert.equal(slider.sound.src.includes('/updated.mp3'), true);

    slider.sfx = null;
    assert.equal(slider.hasAttribute('sfx'), false);
    assert.equal(slider.sound, null);
  });

  it('dColorPicker suppresses mount change events, validates value writes silently, and commits change on pointer release', async () => {
    const PickerCtor = customElements.get('d-color-picker');
    const picker = new PickerCtor();
    let inputCount = 0;
    let changeCount = 0;
    picker.addEventListener('input', () => { inputCount++; });
    picker.addEventListener('change', () => { changeCount++; });

    await mountComponent(picker);
    assert.equal(changeCount, 0);
    assert.equal(inputCount, 0);

    picker.value = '#112233';
    assert.equal(picker.hex, '#112233');
    assert.equal(changeCount, 0);

    picker.value = 'invalid-hex';
    assert.equal(picker.hex, '#112233');
    assert.equal(picker.value, '#112233');
    assert.equal(changeCount, 0);

    picker.sbCanvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
    picker.sbCanvas.setPointerCapture = () => {};
    picker.startSB({ pointerId: 1, clientX: 50, clientY: 50 });
    assert.ok(inputCount >= 1);
    assert.equal(changeCount, 0);

    picker.onDrag({ clientX: 80, clientY: 20 });
    await new Promise(r => setTimeout(r, 25));
    assert.equal(changeCount, 0);

    picker.stopDrag(true);
    assert.equal(changeCount, 1);
  });

  it('dSlider invalidates cached textIndicator when id updates or previous indicator disconnects', async () => {
    const ind1 = document.createElement('span');
    ind1.setAttribute('data-slider-s1', '');
    const ind2 = document.createElement('span');
    ind2.setAttribute('data-slider-s2', '');
    document.body.append(ind1, ind2);

    const SliderCtor = customElements.get('d-slider');
    const slider = new SliderCtor();
    slider.id = 's1';
    slider.value = 0.25;
    await mountComponent(slider);
    assert.equal(ind1.textContent, '25%');

    slider.id = 's2';
    assert.equal(slider.getAttribute('id'), 's2');
    assert.equal(ind2.textContent, '25%');
    slider.setValue(0.6);
    assert.equal(ind2.textContent, '60%');

    const replacement = document.createElement('span');
    replacement.setAttribute('data-slider-s2', '');
    ind2.remove();
    document.body.appendChild(replacement);
    slider.setValue(0.8);
    assert.equal(replacement.textContent, '80%');

    ind1.remove();
    replacement.remove();
  });

  it('dToggle omits unused color prop and --d-toggle-color css variable', async () => {
    const ToggleCtor = customElements.get('d-toggle');
    assert.equal(ToggleCtor.props.color, undefined);
    const toggle = new ToggleCtor();
    const opt = document.createElement('span');
    opt.textContent = 'only';
    toggle.appendChild(opt);
    await mountComponent(toggle);
    assert.equal(toggle.style.getPropertyValue('--d-toggle-color'), '');
  });

  it('dSlider preserves explicit step=0.01 assignments pre-mount and post-mount over integer bounds', async () => {
    const SliderCtor = customElements.get('d-slider');

    const pre = new SliderCtor();
    pre.setAttribute('min', '0');
    pre.setAttribute('max', '100');
    pre.value = 10;
    pre.step = 0.01;
    await mountComponent(pre);
    assert.equal(pre.getAttribute('step'), '0.01');
    pre.focus();
    const keyPre = new Event('keydown', { bubbles: true });
    keyPre.key = 'ArrowRight';
    pre.dispatchEvent(keyPre);
    assert.equal(pre.value, 10.01);

    const post = new SliderCtor();
    post.setAttribute('min', '0');
    post.setAttribute('max', '100');
    post.value = 10;
    await mountComponent(post);
    post.step = 0.01;
    assert.equal(post.getAttribute('step'), '0.01');
    post.focus();
    const keyPost = new Event('keydown', { bubbles: true });
    keyPost.key = 'ArrowRight';
    post.dispatchEvent(keyPost);
    assert.equal(post.value, 10.01);

    post.step = null;
    assert.equal(post.hasAttribute('step'), false);
    assert.equal(post.step, 0.01);
    post.value = 10;
    const keyReset = new Event('keydown', { bubbles: true });
    keyReset.key = 'ArrowRight';
    post.dispatchEvent(keyReset);
    assert.equal(post.value, 11);
  });

  it('dQuestionnaire updates multiple choice checkboxes when answers change programmatically', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([{
      name: 'tags',
      title: 'pick tags',
      type: 'multiple',
      options: [
        { value: 'js', text: 'javascript' },
        { value: 'php', text: 'php' }
      ]
    }]));
    await mountComponent(qn);

    qn.value = JSON.stringify({ tags: ['php'] });
    const rows = qn.querySelectorAll('.d-qn-option-row');
    assert.equal(rows[0].querySelector('d-checkbox').checked, false);
    assert.equal(rows[0].classList.contains('is-selected'), false);
    assert.equal(rows[1].querySelector('d-checkbox').checked, true);
    assert.equal(rows[1].classList.contains('is-selected'), true);
  });

  it('dTextInput toggles number stepper controls when type changes dynamically', async () => {
    const TextCtor = customElements.get('d-text-input');
    const input = new TextCtor();
    await mountComponent(input);

    assert.equal(input.querySelector('.number-controls'), null);
    input.type = 'number';
    assert.ok(input.querySelector('.number-controls'));
    assert.equal(input.querySelector('input').type, 'number');

    input.type = 'text';
    assert.equal(input.querySelector('.number-controls'), null);
    assert.equal(input.querySelector('input').type, 'text');
  });

  it('dQuestionnaire resets transition lock and stale exit panels across disconnect and reconnect', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      { name: 'a', title: 'step 1', type: 'single', options: [{ value: '1', text: 'one' }] },
      { name: 'b', title: 'step 2', type: 'single', options: [{ value: '2', text: 'two' }] }
    ]));
    await mountComponent(qn);

    let submits = 0;
    qn.addEventListener('submit', () => { submits++; });

    qn.setAnswer('a', '1');
    qn.next();
    const exitingCard = qn.querySelector('.d-qn-step-card');
    assert.equal(exitingCard.classList.contains('d-qn-slide-out-left'), true);
    assert.equal(exitingCard.inert, true);

    qn.next();
    assert.equal(submits, 0);

    qn.destroy();
    assert.equal(qn.querySelectorAll('.d-qn-slide-out-left, .d-qn-slide-out-right').length, 0);

    qn.connected();
    assert.equal(qn.querySelector('.d-qn-title')?.textContent, 'step 2');
    const row = qn.querySelector('.d-qn-option-row');
    row.dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(qn.answers.a, '1');

    qn.prev();
    assert.equal(qn.currentStep, 0);
    await new Promise(r => setTimeout(r, 250));
    assert.equal(qn.querySelector('.d-qn-title')?.textContent, 'step 1');
  });

  it('dQuestionnaire cancels transition timers on reset and questions change and reverts blocked currentStep', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      { name: 'a', title: 'step 1', type: 'single', options: [{ value: '1', text: 'one' }] },
      { name: 'b', title: 'step 2', type: 'single', options: [{ value: '2', text: 'two' }] }
    ]));
    await mountComponent(qn);

    let stepEvents = 0;
    qn.addEventListener('step', () => { stepEvents++; });

    qn.setAnswer('a', '1');
    qn.next();
    qn.reset();
    assert.equal(qn.currentStep, 0);
    assert.equal(qn.querySelectorAll('.d-qn-slide-out-left, .d-qn-slide-out-right').length, 0);

    await new Promise(r => setTimeout(r, 200));
    assert.equal(qn.currentStep, 0);
    assert.equal(stepEvents, 0);
    assert.equal(qn.querySelector('.d-qn-title')?.textContent, 'step 1');

    qn.disabled = true;
    qn.currentStep = 1;
    assert.equal(qn.currentStep, 0);
    assert.equal(qn.activeIndex, 0);

    qn.disabled = false;
    qn.next();
    assert.equal(qn.activeIndex, 1);
  });

  it('dSlider treats empty or non numeric step attributes as omitted integer step and dTextInput updates shortcut badge post-mount', async () => {
    const SliderCtor = customElements.get('d-slider');
    const s1 = new SliderCtor();
    s1.setAttribute('min', '0');
    s1.setAttribute('max', '100');
    s1.setAttribute('step', '');
    s1.value = 10;
    await mountComponent(s1);
    s1.focus();
    const k1 = new Event('keydown', { bubbles: true });
    k1.key = 'ArrowRight';
    s1.dispatchEvent(k1);
    assert.equal(s1.value, 11);

    const s2 = new SliderCtor();
    s2.setAttribute('min', '0');
    s2.setAttribute('max', '100');
    s2.setAttribute('step', 'abc');
    s2.value = 10;
    await mountComponent(s2);
    s2.focus();
    const k2 = new Event('keydown', { bubbles: true });
    k2.key = 'ArrowRight';
    s2.dispatchEvent(k2);
    assert.equal(s2.value, 11);

    const TextCtor = customElements.get('d-text-input');
    const ti = new TextCtor();
    await mountComponent(ti);
    assert.equal(ti.querySelector('.input-wrapper span'), null);
    ti.shortcut = 'cmd+k';
    assert.equal(ti.querySelector('.input-wrapper span')?.textContent, 'cmd+k');
    ti.shortcut = '';
    assert.equal(ti.querySelector('.input-wrapper span'), null);
  });

  it('dQuestionnaire renders only one step card at a time across forward and backward transitions', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      { name: 'one', title: 'first question', type: 'text' },
      { name: 'two', title: 'second question', type: 'text' }
    ]));
    await mountComponent(qn);

    assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);

    qn.next();
    assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);
    assert.equal(qn.querySelector('.d-qn-title')?.textContent, 'second question');

    qn.prev();
    assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);
    assert.equal(qn.querySelector('.d-qn-title')?.textContent, 'first question');
  });

  it('dQuestionnaire detaches outgoing step interaction during exit and skips delay under reduced motion', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      {
        name: 'one',
        title: 'first question',
        type: 'single',
        autoAdvance: true,
        options: [
          { value: 'a', text: 'option a' },
          { value: 'b', text: 'option b' }
        ]
      },
      {
        name: 'two',
        title: 'second question',
        type: 'single',
        options: [{ value: 'x', text: 'option x' }]
      },
      { name: 'three', title: 'third question', type: 'text' }
    ]));
    await mountComponent(qn);

    const wrapper = qn.querySelector('.d-qn-wrapper');
    const outgoingCard = qn.querySelector('.d-qn-step-card');
    const focusTarget = qn.querySelector('.d-qn-option-row');
    let wrapperFocused = false;
    wrapper.addEventListener('focus', () => { wrapperFocused = true; });
    const origActive = document.activeElement;
    document.activeElement = focusTarget;
    try {
      qn.setAnswer('one', 'a');
      qn.next();
      assert.equal(outgoingCard.classList.contains('d-qn-slide-out-left'), true);
      assert.equal(outgoingCard.inert, true);
      assert.equal(wrapperFocused, true);
      assert.equal(document.activeElement, wrapper);
      assert.notEqual(document.activeElement, focusTarget);

      document.activeElement = qn.querySelector('.d-qn-btn-next');
      const keyEvent = new window.Event('keydown');
      keyEvent.key = '1';
      window.dispatchEvent(keyEvent);
      assert.equal(qn.answers.two, undefined);

      const outgoingRow = qn.querySelectorAll('.d-qn-option-row')[1];
      outgoingRow.dispatchEvent(new Event('click', { bubbles: true }));
      assert.equal(qn.answers.one, 'a');
    } finally {
      document.activeElement = origActive;
    }

    await new Promise(r => setTimeout(r, 250));
    assert.equal(qn.activeIndex, 1);
    assert.equal(qn.querySelector('.d-qn-title')?.textContent, 'second question');

    let wrapFocusedOnHide = false;
    const onWrapFocusOnHide = () => { wrapFocusedOnHide = true; };
    wrapper.addEventListener('focus', onWrapFocusOnHide);
    document.activeElement = qn.querySelector('.d-qn-btn-back');
    try {
      qn.prev();
      await new Promise(r => setTimeout(r, 200));
      assert.equal(qn.activeIndex, 0);
      assert.equal(wrapFocusedOnHide, true);
    } finally {
      wrapper.removeEventListener('focus', onWrapFocusOnHide);
      document.activeElement = origActive;
    }

    qn.next();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(qn.activeIndex, 1);

    let wrapFocusedWhileDisabled = false;
    const onWrapFocusDisabled = () => { wrapFocusedWhileDisabled = true; };
    wrapper.addEventListener('focus', onWrapFocusDisabled);
    document.activeElement = qn.querySelector('.d-qn-btn-back');
    try {
      qn.prev();
      qn.disabled = true;
      await new Promise(r => setTimeout(r, 200));
      assert.equal(wrapFocusedWhileDisabled, false);
    } finally {
      wrapper.removeEventListener('focus', onWrapFocusDisabled);
      qn.disabled = false;
      document.activeElement = origActive;
    }

    const origMatchMedia = window.matchMedia;
    window.matchMedia = (q) => ({
      matches: String(q).includes('prefers-reduced-motion'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {}
    });
    try {
      qn.next();
      assert.equal(qn.querySelectorAll('.d-qn-slide-out-left, .d-qn-slide-out-right').length, 0);
      assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);
      assert.equal(qn.activeIndex, 1);
      document.activeElement = qn.querySelector('.d-qn-option-row');
      qn.next();
      assert.equal(qn.querySelectorAll('.d-qn-slide-out-left, .d-qn-slide-out-right').length, 0);
      assert.equal(qn.querySelectorAll('.d-qn-step-card').length, 1);
      assert.equal(qn.activeIndex, 2);
      assert.equal(qn.querySelector('.d-qn-title')?.textContent, 'third question');
      assert.ok(qn.querySelector('d-text-input').querySelector('input'));
    } finally {
      document.activeElement = origActive;
      window.matchMedia = origMatchMedia;
    }
  });
});
