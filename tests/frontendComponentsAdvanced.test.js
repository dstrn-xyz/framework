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
const dComboboxCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCombobox.js'), 'utf8');
const dFileInputCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dFileInput.js'), 'utf8');
const dMotionCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dMotion.js'), 'utf8');

describe('frontend advanced components and reactivity', () => {
  let teardownDom;

  beforeEach(() => {
    teardownDom = setupDomEnvironment();
    new Function(dComponentCode + '\nglobalThis.dComponent = dComponent;')();
    new Function(dComboboxCode)();
    new Function(dFileInputCode)();
    new Function(dMotionCode + '\nglobalThis.dMotion = dMotion;')();
  });

  afterEach(() => {
    if (teardownDom) teardownDom();
  });

  it('dCombobox populates options and selects item', async () => {
    const ComboboxCtor = customElements.get('d-combobox');
    assert.ok(ComboboxCtor);

    const combo = new ComboboxCtor();
    combo.setAttribute('placeholder', 'Select country');
    combo.options = [
      { label: 'France', value: 'FR' },
      { label: 'Germany', value: 'DE' },
      { label: 'Japan', value: 'JP' }
    ];
    await mountComponent(combo);

    assert.equal(combo.placeholder, 'Select country');
    assert.ok(combo.querySelector('.combo'));
    assert.ok(combo.querySelector('.dropdown'));

    combo.value = 'DE';
    assert.equal(combo.value, 'DE');
  });

  it('dCombobox supports configurable emptyText message', async () => {
    const ComboboxCtor = customElements.get('d-combobox');
    assert.ok(ComboboxCtor);

    const combo = new ComboboxCtor();
    combo.setAttribute('empty-text', 'nothing found');
    combo.setAttribute('search', 'true');
    combo.options = [];
    await mountComponent(combo);

    combo.querySelector('.combo').dispatchEvent(new Event('click', { bubbles: true }));
    const search = combo.querySelector('.controls.search input');
    search.value = 'zzz';
    search.dispatchEvent(new Event('input', { bubbles: true }));

    const noResults = combo.querySelector('.no-results');
    assert.ok(noResults);
    assert.equal(noResults.textContent, 'nothing found');
  });

  it('dCombobox routes keyboard navigation from search input to option selection', async () => {
    const ComboboxCtor = customElements.get('d-combobox');
    const combo = new ComboboxCtor();
    combo.setAttribute('search', 'true');
    combo.options = [
      { label: 'Apple', value: 'apple' },
      { label: 'Banana', value: 'banana' }
    ];
    await mountComponent(combo);

    combo.querySelector('.combo').dispatchEvent(new Event('click', { bubbles: true }));
    assert.equal(combo.classList.contains('open'), true);

    const search = combo.querySelector('.controls.search input');
    const press = (key) => {
      const event = new Event('keydown', { bubbles: true });
      event.key = key;
      event.preventDefault = () => {};
      search.dispatchEvent(event);
    };

    press('ArrowDown');
    press('ArrowDown');
    press('Enter');

    assert.equal(combo.value, 'banana');
    assert.equal(combo.classList.contains('open'), false);
  });

  it('dFileInput renders dropzone and initializes file attributes', async () => {
    const FileInputCtor = customElements.get('d-file-input');
    assert.ok(FileInputCtor);

    const fileInput = new FileInputCtor();
    fileInput.setAttribute('accept', 'image/png, image/jpeg');
    fileInput.setAttribute('placeholder', 'Drop files here');
    await mountComponent(fileInput);

    assert.equal(fileInput.querySelector('input[type="file"]').accept, 'image/png, image/jpeg');
    assert.ok(fileInput.querySelector('.d-file-dropzone'));
  });

  it('dMotion registers and emits transition lifecycle hooks', () => {
    const motion = globalThis.dMotion;
    assert.ok(motion);

    const start = document.createElement('d-morph');
    start.setAttribute('name', 'viewA');
    start.firstElementChild = document.createElement('div');
    const target = document.createElement('d-morph');
    target.setAttribute('name', 'viewB');
    target.firstElementChild = document.createElement('div');
    document.body.appendChild(start);
    document.body.appendChild(target);
    motion.register('viewA', start);
    motion.register('viewB', target);

    let beforeCalled = 0;
    const hook = () => { beforeCalled++; };
    let otherCalled = 0;
    const other = () => { otherCalled++; };

    motion.listen('viewA', 'viewB', hook, 'before');
    motion.transition('viewA', 'viewB').catch(() => {});
    assert.equal(beforeCalled, 1);

    motion.unlisten('viewA', 'viewB', hook, 'before');
    motion.listen('viewA', 'viewB', other, 'before');
    motion.transition('viewA', 'viewB').catch(() => {});
    assert.equal(beforeCalled, 1);
    assert.equal(otherCalled, 1);
  });

  it('dComponent handles reactive proxy state and runs automatic effects', async () => {
    class TestCounter extends dComponent {
      static get tag() { return 'd-test-counter'; }

      mount() {
        this.state.count = 0;
        this.runCount = 0;

        this.effect(() => {
          this.runCount++;
          const current = this.state.count;
          this.lastObserved = current;
        });
      }
    }

    dComponent.define(TestCounter);
    const CounterCtor = customElements.get('d-test-counter');
    const comp = new CounterCtor();
    await mountComponent(comp);

    assert.equal(comp.state.count, 0);
    assert.equal(comp.lastObserved, 0);

    comp.state.count = 5;
    await new Promise(r => setTimeout(r, 10));

    assert.equal(comp.state.count, 5);
    assert.equal(comp.lastObserved, 5);
  });

  it('dComponent supports synchronous mounting with mountSync', () => {
    class TestSyncComp extends dComponent {
      static get tag() { return 'd-test-sync'; }
      static get props() {
        return {
          title: { type: 'string', default: 'default' }
        };
      }

      mount() {
        this.mountCount = (this.mountCount || 0) + 1;
        this.mountedSync = true;
        this.initialTitle = this.title;
      }
    }

    dComponent.define(TestSyncComp);
    const SyncCtor = customElements.get('d-test-sync');
    const el = new SyncCtor();
    el.setAttribute('title', 'custom');

    assert.equal(el.mountedSync, undefined);
    el.mountSync();

    assert.equal(el.mountedSync, true);
    assert.equal(el.initialTitle, 'custom');
    assert.equal(el.mountCount, 1);

    el.mountSync();
    assert.equal(el.mountedSync, true);
    assert.equal(el.mountCount, 1);
  });

  it('dComponent static mountSync initializes element and handles non components safely', () => {
    class TestStaticSyncComp extends dComponent {
      static get tag() { return 'd-test-static-sync'; }
      mount() {
        this.ready = true;
      }
    }

    dComponent.define(TestStaticSyncComp);
    const StaticCtor = customElements.get('d-test-static-sync');
    const el = new StaticCtor();

    const returned = dComponent.mountSync(el);
    assert.equal(returned, el);
    assert.equal(el.ready, true);

    const plainDiv = document.createElement('div');
    assert.equal(dComponent.mountSync(plainDiv), plainDiv);
    assert.equal(dComponent.mountSync(null), null);
  });

  it('dComponent supports reflectAttribute, syncForm, and tracks programmatic updates', async () => {
    class TestReflectComp extends dComponent {
      static get tag() { return 'd-test-reflect-comp'; }
      static get props() {
        return {
          active: { type: 'boolean', default: false },
          count: { type: 'number', default: 0, form: true }
        };
      }

      onPropChanged() {
        this.lastWasProgrammatic = this.isProgrammaticUpdate;
      }
    }

    dComponent.define(TestReflectComp);
    const ReflectCtor = customElements.get('d-test-reflect-comp');
    const comp = new ReflectCtor();
    await mountComponent(comp);

    assert.equal(comp.isProgrammaticUpdate, false);
    comp.count = 5;
    assert.equal(comp.lastWasProgrammatic, true);
    assert.equal(comp.isProgrammaticUpdate, false);

    comp.reflectAttribute('active', true);
    assert.equal(comp.hasAttribute('active'), true);
    comp.reflectAttribute('active', false);
    assert.equal(comp.hasAttribute('active'), false);
    comp.reflectAttribute('count', 42);
    assert.equal(comp.getAttribute('count'), '42');

    let synced = false;
    comp.syncForm = () => { synced = true; };
    comp.count = 7;
    assert.equal(synced, true);
  });

  it('dComponent deep state mutations and array pushes trigger renders and effects', async () => {
    class TestDeepComp extends dComponent {
      static get tag() { return 'd-test-deep'; }

      mount() {
        this.renderCount = 0;
        this.state.user = { name: 'a' };
        this.state.items = [1];
        this.effect(() => {
          this.observedName = this.state.user.name;
        });
      }

      render() { this.renderCount++; }
    }

    dComponent.define(TestDeepComp);
    const DeepCtor = customElements.get('d-test-deep');
    const comp = new DeepCtor();
    await mountComponent(comp);
    const rendersAfterMount = comp.renderCount;

    comp.state.user.name = 'b';
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.state.user.name, 'b');
    assert.ok(comp.renderCount > rendersAfterMount);
    assert.equal(comp.observedName, 'b');

    const rendersBeforePush = comp.renderCount;
    comp.state.items.push(2);
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual([...comp.state.items], [1, 2]);
    assert.ok(comp.renderCount > rendersBeforePush);
  });

  it('dComponent effect cleanup runs once when the effect callback throws', async () => {
    class TestThrowComp extends dComponent {
      static get tag() { return 'd-test-throw-effect'; }

      mount() {
        this.state.n = 0;
        this.cleanups = 0;
        this.effect(() => {
          const n = this.state.n;
          if (n === 1) throw new Error('boom');
          return () => { this.cleanups++; };
        });
      }
    }

    dComponent.define(TestThrowComp);
    const ThrowCtor = customElements.get('d-test-throw-effect');
    const comp = new ThrowCtor();
    await mountComponent(comp);

    comp.state.n = 1;
    await new Promise(r => setTimeout(r, 20));
    comp.state.n = 2;
    await new Promise(r => setTimeout(r, 20));

    assert.equal(comp.cleanups, 1);
  });

  it('dComponent state assignment merges into the reactive proxy', async () => {
    class TestAssignComp extends dComponent {
      static get tag() { return 'd-test-assign-state'; }

      mount() {
        this.renderCount = 0;
        this.state = { count: 0, nested: { label: 'x' } };
      }

      render() { this.renderCount++; }
    }

    dComponent.define(TestAssignComp);
    const AssignCtor = customElements.get('d-test-assign-state');
    const comp = new AssignCtor();
    await mountComponent(comp);
    const rendersAfterMount = comp.renderCount;

    comp.state.count = 5;
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.state.count, 5);
    assert.ok(comp.renderCount > rendersAfterMount);

    const rendersBeforeNested = comp.renderCount;
    comp.state.nested.label = 'y';
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.state.nested.label, 'y');
    assert.ok(comp.renderCount > rendersBeforeNested);

    comp.state = { count: 9 };
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.state.count, 9);
    assert.equal(comp.state.nested, undefined);
  });

  it('dComponent tracks aliased nested state under each access path', async () => {
    class TestAliasComp extends dComponent {
      static get tag() { return 'd-test-alias-state'; }

      mount() {
        const shared = { name: 'x' };
        this.state.a = shared;
        this.state.b = shared;
        this.effect(() => {
          this.observed = `${this.state.a.name}/${this.state.b.name}`;
        });
      }
    }

    dComponent.define(TestAliasComp);
    const AliasCtor = customElements.get('d-test-alias-state');
    const comp = new AliasCtor();
    await mountComponent(comp);
    assert.equal(comp.observed, 'x/x');

    comp.state.b = { name: 'n' };
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.observed, 'x/n');

    comp.state.b.name = 'm';
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.observed, 'x/m');
  });

  it('dComponent recovers the reactive merge path after a primitive state assignment', async () => {
    class TestPrimitiveComp extends dComponent {
      static get tag() { return 'd-test-primitive-state'; }

      mount() {
        this.renderCount = 0;
        this.state = 42;
      }

      render() { this.renderCount++; }
    }

    dComponent.define(TestPrimitiveComp);
    const PrimitiveCtor = customElements.get('d-test-primitive-state');
    const comp = new PrimitiveCtor();
    await mountComponent(comp);
    assert.equal(comp.state, 42);
    assert.equal(Object.keys(comp).includes('state'), false);

    comp.state = { count: 1 };
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.state.count, 1);

    const rendersBefore = comp.renderCount;
    comp.state.count = 2;
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.state.count, 2);
    assert.ok(comp.renderCount > rendersBefore);
  });

  it('dComponent keeps array state identity in the shadow slot then recovers merge', async () => {
    class TestArrayStateComp extends dComponent {
      static get tag() { return 'd-test-array-state'; }

      mount() {
        this.renderCount = 0;
        this.arrRef = [1, 2];
        this.state = this.arrRef;
      }

      render() { this.renderCount++; }
    }

    dComponent.define(TestArrayStateComp);
    const ArrayStateCtor = customElements.get('d-test-array-state');
    const comp = new ArrayStateCtor();
    await mountComponent(comp);
    assert.strictEqual(comp.state, comp.arrRef);
    assert.equal(comp.state.length, 2);

    comp.state = { count: 3 };
    await new Promise(r => setTimeout(r, 20));
    assert.equal(comp.state.count, 3);

    const rendersBefore = comp.renderCount;
    comp.state.count = 4;
    await new Promise(r => setTimeout(r, 20));
    assert.ok(comp.renderCount > rendersBefore);
  });

  it('dComponent fragment strips unsafe hrefs', () => {
    const frag = dComponent.fragment('<a href="javascript:alert(1)">bad</a><a href="/safe">ok</a>');
    const box = document.createElement('div');
    box.appendChild(frag);
    const links = box.querySelectorAll('a');
    assert.equal(links[0].hasAttribute('href'), false);
    assert.equal(links[1].getAttribute('href'), '/safe');
  });
});
