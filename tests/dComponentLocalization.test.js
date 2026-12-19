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
const dFileInputCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dFileInput.js'), 'utf8');
const dCodeBlockCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCodeBlock.js'), 'utf8');
const dComboboxCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCombobox.js'), 'utf8');
const dQuestionnaireCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dQuestionnaire.js'), 'utf8');
const dBreadcrumbCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dBreadcrumb.js'), 'utf8');
const dCalendarCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCalendar.js'), 'utf8');
const dDatePickerCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dDatePicker.js'), 'utf8');
const dPopoverCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dPopover.js'), 'utf8');
const dKeyCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dKey.js'), 'utf8');

describe('dComponent localization and translation registry', () => {
  let teardownDom;

  beforeEach(() => {
    teardownDom = setupDomEnvironment();
    new Function(dComponentCode + '\nglobalThis.dComponent = dComponent;')();
    new Function(dFileInputCode)();
    new Function(dCodeBlockCode)();
    new Function(dComboboxCode)();
    new Function(dQuestionnaireCode)();
    new Function(dBreadcrumbCode)();
    new Function(dCalendarCode)();
    new Function(dPopoverCode)();
    new Function(dDatePickerCode)();
    new Function(dKeyCode)();
  });

  afterEach(() => {
    if (typeof teardownDom === 'function') teardownDom();
  });

  it('translates scoped component keys and falls back gracefully', () => {
    const FileInputCtor = customElements.get('d-file-input');
    const el = new FileInputCtor();

    assert.equal(el.t('placeholder'), 'drag & drop file');
    assert.equal(el.t('subtitle'), 'or click to browse');
    assert.equal(el.t('missing_key', 'fallback text'), 'fallback text');
    assert.equal(el.t('missing_key'), 'missing_key');
  });

  it('interpolates named parameters in translated strings', () => {
    const BreadcrumbCtor = customElements.get('d-breadcrumb');
    const el = new BreadcrumbCtor();

    assert.equal(el.t('more', { count: 4 }), '4 more');

    dComponent.setLocale('ja');
    assert.equal(el.t('more', { count: 3 }), '他3件');
  });

  it('resolves array values for multi item keys', () => {
    class CustomList extends dComponent {
      static get tag() { return 'd-custom-list'; }
      static get translations() {
        return {
          en: { items: ['one', 'two', 'three'] },
          ja: { items: ['一', '二', '三'] }
        };
      }
    }
    dComponent.define(CustomList);
    const el = new CustomList();

    const enItems = el.t('items');
    assert.ok(Array.isArray(enItems));
    assert.equal(enItems.length, 3);
    assert.equal(enItems[0], 'one');

    dComponent.setLocale('ja');
    const jaItems = el.t('items');
    assert.ok(Array.isArray(jaItems));
    assert.equal(jaItems.length, 3);
    assert.equal(jaItems[0], '一');
  });

  it('formats calendar weekdays using native browser locale', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    cal.locale = 'fr';
    await mountComponent(cal);

    const weekdays = Array.from(cal.querySelectorAll('.d-cal-weekday')).map(node => node.textContent);
    assert.equal(weekdays.length, 7);
    assert.equal(weekdays[0], 'di');
  });

  it('supports hierarchical locale detection from attributes and ancestors', async () => {
    const FileInputCtor = customElements.get('d-file-input');

    const directEl = new FileInputCtor();
    directEl.setAttribute('locale', 'ja');
    await mountComponent(directEl);
    assert.equal(directEl.t('placeholder'), 'ファイルをドロップ');

    const wrapper = document.createElement('div');
    wrapper.setAttribute('lang', 'ja');
    const nestedEl = new FileInputCtor();
    wrapper.appendChild(nestedEl);
    document.body.appendChild(wrapper);
    nestedEl.connectedCallback();
    await new Promise(r => setTimeout(r, 10));

    assert.equal(nestedEl.t('placeholder'), 'ファイルをドロップ');
  });

  it('allows registering custom translations and merging dictionaries', () => {
    dComponent.setTranslations('fr', {
      'd-file-input': {
        placeholder: 'déposez le fichier ici'
      }
    });

    dComponent.setLocale('fr');
    const FileInputCtor = customElements.get('d-file-input');
    const el = new FileInputCtor();

    assert.equal(el.t('placeholder'), 'déposez le fichier ici');
    assert.equal(el.t('subtitle'), 'or click to browse');
  });

  it('reactively updates mounted components when locale changes', async () => {
    const FileInputCtor = customElements.get('d-file-input');
    const fileEl = new FileInputCtor();
    await mountComponent(fileEl);

    const titleEl = fileEl.querySelector('.d-file-title');
    assert.ok(titleEl);
    assert.equal(titleEl.textContent, 'drag & drop file');

    dComponent.setLocale('ja');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(titleEl.textContent, 'ファイルをドロップ');

    dComponent.setLocale('en');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(titleEl.textContent, 'drag & drop file');
  });

  it('localizes code block copy actions and aria labels', async () => {
    const CodeBlockCtor = customElements.get('d-codeblock');
    const cb = new CodeBlockCtor();
    cb.setAttribute('title', 'main.js');
    cb.setAttribute('code', 'const x = 1;');
    await mountComponent(cb);

    const copyBtn = cb.querySelector('.d-cb-copy-btn');
    assert.ok(copyBtn);
    const label = copyBtn.querySelector('.d-cb-copy-label');
    assert.ok(label);
    assert.equal(label.textContent, 'copy');

    dComponent.setLocale('ja');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(label.textContent, 'コピー');
    assert.equal(copyBtn.getAttribute('aria-label'), 'コードをコピー');
  });

  it('localizes combobox search placeholder and empty text', async () => {
    const ComboboxCtor = customElements.get('d-combobox');
    const combo = new ComboboxCtor();
    combo.setAttribute('allow-search', '');
    await mountComponent(combo);

    const searchInput = combo.querySelector('.controls.search input');
    assert.ok(searchInput);
    assert.equal(searchInput.placeholder, 'search');

    dComponent.setLocale('ja');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(searchInput.placeholder, '検索');
  });

  it('localizes questionnaire navigation buttons', async () => {
    const QuestionnaireCtor = customElements.get('d-questionnaire');
    const qn = new QuestionnaireCtor();
    qn.questions = JSON.stringify([
      { name: 'step1', title: 'step 1', type: 'text' },
      { name: 'step2', title: 'step 2', type: 'text' }
    ]);
    await mountComponent(qn);

    const nextBtn = qn.querySelector('.d-qn-btn-next');
    assert.ok(nextBtn);
    assert.equal(nextBtn.textContent, 'continue');

    dComponent.setLocale('ja');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(nextBtn.textContent, '次へ');
  });

  it('localizes key input placeholder', async () => {
    const KeyCtor = customElements.get('d-key');
    const keyEl = new KeyCtor();
    keyEl.setAttribute('editable', '');
    await mountComponent(keyEl);

    let ph = keyEl.querySelector('.d-key-placeholder');
    assert.ok(ph);
    assert.equal(ph.textContent, 'press key');

    dComponent.setLocale('ja');
    await new Promise(r => setTimeout(r, 10));
    ph = keyEl.querySelector('.d-key-placeholder');
    assert.ok(ph);
    assert.equal(ph.textContent, 'キーを入力');
  });

  it('allows custom component subclasses to declare self contained translations', () => {
    class CustomBadge extends dComponent {
      static get tag() { return 'd-custom-badge'; }
      static get translations() {
        return {
          en: { label: 'active badge' },
          ja: { label: '有効なバッジ' }
        };
      }
    }
    dComponent.define(CustomBadge);

    const badge = new CustomBadge();
    assert.equal(badge.t('label'), 'active badge');

    dComponent.setLocale('ja');
    assert.equal(badge.t('label'), '有効なバッジ');
  });

  it('safely handles locale attribute changes before element mounting', async () => {
    const QuestionnaireCtor = customElements.get('d-questionnaire');
    const qn = new QuestionnaireCtor();
    assert.doesNotThrow(() => {
      qn.attributeChangedCallback('locale', null, 'ja');
    });

    const KeyCtor = customElements.get('d-key');
    const key = new KeyCtor();
    key.appendChild(document.createTextNode('ctrl+k'));
    key.setAttribute('editable', '');
    key.attributeChangedCallback('locale', null, 'ja');
    await mountComponent(key);
    assert.equal(key.value, 'ctrl+k');

    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    assert.doesNotThrow(() => {
      cal.attributeChangedCallback('locale', null, 'ja');
    });
  });

  it('synchronizes calendar and datepicker on programmatic locale assignment', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    await mountComponent(cal);
    cal.locale = 'fr';
    const weekdays = Array.from(cal.querySelectorAll('.d-cal-weekday')).map(node => node.textContent);
    assert.equal(weekdays[0], 'di');

    const DatePickerCtor = customElements.get('d-datepicker');
    const dp = new DatePickerCtor();
    await mountComponent(dp);
    dp.locale = 'ja';
    assert.equal(dp.querySelector('.d-datepicker-text').textContent, '日付を選択');
    assert.equal(dp.querySelector('d-calendar').locale, 'ja');
  });

  it('prevents unqualified user translations from overriding component translations', () => {
    dComponent.setTranslations('en', {
      placeholder: 'global search query'
    });

    const FileInputCtor = customElements.get('d-file-input');
    const file = new FileInputCtor();
    assert.equal(file.t('placeholder'), 'drag & drop file');

    const KeyCtor = customElements.get('d-key');
    const key = new KeyCtor();
    assert.equal(key.t('placeholder'), 'press key');

    assert.equal(dComponent.t('placeholder'), 'global search query');
  });

  it('preserves regional tags in detected locale', () => {
    const orig = Object.getOwnPropertyDescriptor(globalThis.navigator, 'language');
    try {
      Object.defineProperty(globalThis.navigator, 'language', { value: 'en-GB', configurable: true });
      assert.equal(dComponent.getLocale(), 'en-GB');
    } finally {
      if (orig) {
        Object.defineProperty(globalThis.navigator, 'language', orig);
      }
    }
  });

  it('blocks prototype pollution during translation merge', () => {
    dComponent.setTranslations('en', JSON.parse('{"__proto__": {"polluted": true}}'));
    assert.equal(({}).polluted, undefined);
  });

  it('reactively updates mounted components when registering translations for active locale', async () => {
    dComponent.setLocale('en');
    const FileInputCtor = customElements.get('d-file-input');
    const file = new FileInputCtor();
    await mountComponent(file);

    const fileTitle = file.querySelector('.d-file-title');
    assert.ok(fileTitle);
    assert.equal(fileTitle.textContent, 'drag & drop file');

    dComponent.setTranslations('en', {
      'd-file-input': {
        placeholder: 'drop files now'
      }
    });

    await new Promise(r => setTimeout(r, 10));
    assert.equal(fileTitle.textContent, 'drop files now');
  });

  it('resolves nearest locale attribute over root document language', async () => {
    document.documentElement.setAttribute('lang', 'en');
    const container = document.createElement('div');
    container.setAttribute('locale', 'ja');

    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    container.appendChild(cal);
    document.body.appendChild(container);

    cal.connectedCallback();
    await new Promise(r => setTimeout(r, 10));

    assert.equal(cal.resolveLocale('en-US'), 'ja');
  });

  it('respects explicitly assigned empty string for text properties', async () => {
    const FileInputCtor = customElements.get('d-file-input');
    const file = new FileInputCtor();
    file.subtitle = '';
    await mountComponent(file);

    assert.equal(file.querySelector('.d-file-subtitle').textContent, '');

    const ComboboxCtor = customElements.get('d-combobox');
    const combo = new ComboboxCtor();
    combo.emptyText = '';
    await mountComponent(combo);

    const noResults = combo.querySelector('.no-results');
    assert.ok(noResults);
    assert.equal(noResults.textContent, '');
  });

  it('triggers locale change lifecycle once on programmatic property assignment', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    await mountComponent(cal);

    let localeCalls = 0;
    let propCalls = 0;
    const origOnLocaleChanged = cal.onLocaleChanged;
    const origOnPropChanged = cal.onPropChanged;

    cal.onLocaleChanged = function(...args) {
      localeCalls++;
      return origOnLocaleChanged.apply(this, args);
    };
    cal.onPropChanged = function(...args) {
      propCalls++;
      return origOnPropChanged.apply(this, args);
    };

    cal.locale = 'fr';

    assert.equal(localeCalls, 1);
    assert.equal(propCalls, 1);
  });

  it('supports component scoped lookups for nested translation keys', () => {
    class NestedDialog extends dComponent {
      static get tag() { return 'd-nested-dialog'; }
      static get translations() {
        return {
          en: {
            dialog: {
              confirm: 'are you sure'
            }
          }
        };
      }
    }
    dComponent.define(NestedDialog);

    const dialog = new NestedDialog();
    assert.equal(dialog.t('dialog.confirm'), 'are you sure');

    dComponent.setTranslations('en', {
      'd-nested-dialog': {
        dialog: {
          confirm: 'proceed with action'
        }
      }
    });

    assert.equal(dialog.t('dialog.confirm'), 'proceed with action');
  });

  it('normalizes static t arguments with fallback text', () => {
    assert.equal(dComponent.t('nonexistent.key', 'fallback text'), 'fallback text');
    assert.equal(dComponent.t('greeting.named', { name: 'alice' }, 'hello :name'), 'hello alice');
  });

  it('updates breadcrumb ellipsis title when locale changes', async () => {
    const BreadcrumbCtor = customElements.get('d-breadcrumb');
    const bc = new BreadcrumbCtor();
    bc.setAttribute('max-items', '2');
    bc.items = [
      { label: 'home', href: '/' },
      { label: 'catalog', href: '/catalog' },
      { label: 'electronics', href: '/catalog/electronics' },
      { label: 'phones', href: '/catalog/electronics/phones' }
    ];
    await mountComponent(bc);

    const ellipsisBtn = bc.querySelector('.d-breadcrumb-ellipsis');
    assert.ok(ellipsisBtn);
    assert.equal(ellipsisBtn.title, '2 more');

    dComponent.setLocale('ja');
    await new Promise(r => setTimeout(r, 10));
    const updatedBtn = bc.querySelector('.d-breadcrumb-ellipsis');
    assert.ok(updatedBtn);
    assert.equal(updatedBtn.title, '他2件');
  });

  it('renders calendar and datepicker on locale property changes', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const cal = new CalendarCtor();
    await mountComponent(cal);

    cal.locale = 'ja';
    const weekdays = Array.from(cal.querySelectorAll('.d-cal-weekday')).map(node => node.textContent);
    assert.equal(weekdays.length, 7);
    assert.equal(weekdays[0], '日');

    const PickerCtor = customElements.get('d-datepicker');
    const picker = new PickerCtor();
    await mountComponent(picker);

    picker.locale = 'ja';
    assert.equal(picker.querySelector('.d-datepicker-text').textContent, '日付を選択');
    assert.equal(picker.querySelector('d-calendar').locale, 'ja');
  });

  it('localizes dFileInput remote file label and dCombobox add input placeholder', async () => {
    const FileCtor = customElements.get('d-file-input');
    const fileInput = new FileCtor();
    fileInput.value = ['https://example.com/report.pdf'];
    await mountComponent(fileInput);

    assert.equal(fileInput.querySelector('.d-file-item-size')?.textContent, 'remote file');

    const ComboCtor = customElements.get('d-combobox');
    const combo = new ComboCtor();
    combo.setAttribute('addable', '');
    await mountComponent(combo);

    assert.equal(combo.querySelector('.add-input')?.placeholder, 'add item');

    dComponent.setLocale('ja');
    await new Promise(r => setTimeout(r, 10));

    assert.equal(fileInput.querySelector('.d-file-item-size')?.textContent, 'リモートファイル');
    assert.equal(combo.querySelector('.add-input')?.placeholder, '項目を追加');
  });

  it('preserves dQuestionnaire active step index when locale changes', async () => {
    const QnCtor = customElements.get('d-questionnaire');
    const qn = new QnCtor();
    qn.setAttribute('questions', JSON.stringify([
      { name: 'first', title: 'step 1', type: 'text' },
      { name: 'second', title: 'step 2', type: 'text' }
    ]));
    await mountComponent(qn);

    qn.querySelector('.d-qn-btn-next').dispatchEvent(new Event('click', { bubbles: true }));
    await new Promise(r => setTimeout(r, 200));
    assert.equal(qn.querySelector('.d-qn-btn-next').textContent, 'complete');

    dComponent.setLocale('ja');
    await new Promise(r => setTimeout(r, 10));

    assert.equal(qn.querySelector('.d-qn-btn-next').textContent, '完了');
  });

  it('resolves component locale from instance, ancestor, and global fallback', async () => {
    const CalendarCtor = customElements.get('d-calendar');
    const wrapper = document.createElement('div');
    wrapper.setAttribute('lang', 'fr');
    const cal = new CalendarCtor();
    wrapper.appendChild(cal);
    document.body.appendChild(wrapper);
    dComponent.mountSync(cal);

    assert.equal(cal.resolveLocale(), 'fr');
    cal.locale = 'ja';
    assert.equal(cal.resolveLocale(), 'ja');
    cal.locale = '';
    wrapper.removeAttribute('lang');
    dComponent.setLocale('es');
    assert.equal(cal.resolveLocale(), 'es');
  });
});
