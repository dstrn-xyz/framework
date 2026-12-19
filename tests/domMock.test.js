/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDomEnvironment } from './_dom.js';

function makeSelect({ multiple = false, values = ['a', 'b', 'c'], size = null, disabledValues = [] } = {}) {
  const select = document.createElement('select');
  if (multiple) select.setAttribute('multiple', '');
  if (size !== null) select.setAttribute('size', String(size));
  const options = values.map(v => {
    const option = document.createElement('option');
    option.setAttribute('value', v);
    if (disabledValues.includes(v)) option.setAttribute('disabled', '');
    option.textContent = v.toUpperCase();
    select.appendChild(option);
    return option;
  });
  return { select, options };
}

function selectedStates(options) {
  return options.map(option => option.selected);
}

describe('mock dom select semantics', () => {
  let teardown;

  beforeEach(() => {
    teardown = setupDomEnvironment();
  });

  afterEach(() => {
    teardown();
  });

  it('single select materializes the first option selection on insertion', () => {
    const { select, options } = makeSelect();
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(select.value, 'a');
    assert.equal(options[0].defaultSelected, false);
    options[0].selected = false;
    assert.equal(options[0].selected, true);
    assert.equal(select.value, 'a');
  });

  it('select value setter selects the first match and deselects the rest in single select', () => {
    const { select, options } = makeSelect();
    select.value = 'b';
    assert.deepEqual(selectedStates(options), [false, true, false]);
    assert.equal(select.value, 'b');
    select.value = 'c';
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
  });

  it('select value setter truncates a multiple select to the first match', () => {
    const { select, options } = makeSelect({ multiple: true });
    options[0].selected = true;
    options[2].selected = true;
    assert.deepEqual(selectedStates(options), [true, false, true]);
    select.value = 'b';
    assert.deepEqual(selectedStates(options), [false, true, false]);
    assert.equal(select.value, 'b');
  });

  it('multiple select has no auto selection and keeps options independent', () => {
    const { select, options } = makeSelect({ multiple: true });
    assert.deepEqual(selectedStates(options), [false, false, false]);
    assert.equal(select.value, '');
    options[1].selected = true;
    options[2].selected = true;
    assert.deepEqual(selectedStates(options), [false, true, true]);
    assert.equal(select.value, 'b');
  });

  it('option selected setter deselects siblings in single select', () => {
    const { select, options } = makeSelect();
    options[2].selected = true;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
    options[0].selected = true;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
  });

  it('defaultSelected reflects the selected attribute only', () => {
    const { options } = makeSelect();
    const option = options[1];
    assert.equal(option.defaultSelected, false);
    option.setAttribute('selected', '');
    assert.equal(option.hasAttribute('selected'), true);
    assert.equal(option.defaultSelected, true);
    option.removeAttribute('selected');
    assert.equal(option.defaultSelected, false);
    option.selected = true;
    assert.equal(option.defaultSelected, false);
    option.defaultSelected = true;
    assert.equal(option.hasAttribute('selected'), true);
    assert.equal(option.defaultSelected, true);
    option.defaultSelected = false;
    assert.equal(option.hasAttribute('selected'), false);
  });

  it('appending an option with the selected attribute selects it and clears the previous selection', () => {
    const { select, options } = makeSelect();
    select.value = 'a';
    const extra = document.createElement('option');
    extra.setAttribute('value', 'd');
    extra.setAttribute('selected', '');
    extra.textContent = 'D';
    select.appendChild(extra);
    assert.equal(options[0].selected, false);
    assert.equal(extra.selected, true);
    assert.equal(extra.defaultSelected, true);
    assert.equal(select.value, 'd');
  });

  it('removing the selected option auto selects the new first option', () => {
    const { select, options } = makeSelect();
    select.value = 'b';
    select.removeChild(options[1]);
    assert.equal(options[0].selected, true);
    assert.equal(options[2].selected, false);
    assert.equal(select.value, 'a');
  });

  it('option value falls back to text content and the select value setter matches it', () => {
    const select = document.createElement('select');
    const first = document.createElement('option');
    first.textContent = 'Apple';
    const second = document.createElement('option');
    second.textContent = 'Banana';
    select.appendChild(first);
    select.appendChild(second);
    assert.equal(select.value, 'Apple');
    select.value = 'Banana';
    assert.deepEqual(selectedStates([first, second]), [false, true]);
    assert.equal(select.value, 'Banana');
  });

  it('multiple property reflects the multiple attribute and keeps the stored selection', () => {
    const { select, options } = makeSelect();
    assert.equal(select.multiple, false);
    select.multiple = true;
    assert.equal(select.hasAttribute('multiple'), true);
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(select.value, 'a');
    options[2].selected = true;
    assert.deepEqual(selectedStates(options), [true, false, true]);
    select.multiple = false;
    assert.equal(select.hasAttribute('multiple'), false);
    assert.deepEqual(selectedStates(options), [true, false, false]);
  });

  it('value setter with no match records explicit none selected until a valid value is set', () => {
    const { select, options } = makeSelect();
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    assert.equal(select.value, '');
    assert.equal(select.selectedIndex, -1);
    select.value = 'b';
    assert.deepEqual(selectedStates(options), [false, true, false]);
    assert.equal(select.value, 'b');
    assert.equal(select.selectedIndex, 1);
  });

  it('selectedIndex setter assigns explicit none selected and valid indexes select again', () => {
    const { select, options } = makeSelect();
    select.value = 'c';
    assert.equal(select.selectedIndex, 2);
    select.selectedIndex = -1;
    assert.deepEqual(selectedStates(options), [false, false, false]);
    assert.equal(select.value, '');
    assert.equal(select.selectedIndex, -1);
    select.selectedIndex = 0;
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(select.value, 'a');
  });

  it('selectedIndex setter deselects all other options even in a multiple select', () => {
    const { select, options } = makeSelect({ multiple: true });
    options[0].selected = true;
    options[2].selected = true;
    select.selectedIndex = 2;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
    assert.equal(select.selectedIndex, 2);
  });

  it('auto selection skips a first option disabled by property', () => {
    const select = document.createElement('select');
    const options = ['a', 'b', 'c'].map(v => {
      const option = document.createElement('option');
      option.setAttribute('value', v);
      option.textContent = v.toUpperCase();
      return option;
    });
    options[0].disabled = true;
    for (const option of options) select.appendChild(option);
    assert.deepEqual(selectedStates(options), [false, true, false]);
    assert.equal(select.value, 'b');
    assert.equal(select.selectedIndex, 1);
  });

  it('disabled reflects the disabled attribute both ways', () => {
    const { options } = makeSelect();
    const option = options[0];
    option.setAttribute('disabled', '');
    assert.equal(option.disabled, true);
    option.removeAttribute('disabled');
    assert.equal(option.disabled, false);
    option.disabled = true;
    assert.equal(option.hasAttribute('disabled'), true);
    option.disabled = false;
    assert.equal(option.hasAttribute('disabled'), false);
  });

  it('auto selection skips a first option disabled by attribute', () => {
    const { select, options } = makeSelect({ disabledValues: ['a'] });
    assert.deepEqual(selectedStates(options), [false, true, false]);
    assert.equal(select.value, 'b');
  });

  it('all options disabled leaves no effective selection', () => {
    const { select, options } = makeSelect({ disabledValues: ['a', 'b', 'c'] });
    assert.deepEqual(selectedStates(options), [false, false, false]);
    assert.equal(select.value, '');
    assert.equal(select.selectedIndex, -1);
  });

  it('auto selection skips options inside a disabled optgroup', () => {
    const select = document.createElement('select');
    const group = document.createElement('optgroup');
    group.setAttribute('disabled', '');
    const grouped = ['a', 'b'].map(v => {
      const option = document.createElement('option');
      option.setAttribute('value', v);
      option.textContent = v.toUpperCase();
      group.appendChild(option);
      return option;
    });
    select.appendChild(group);
    const direct = document.createElement('option');
    direct.setAttribute('value', 'c');
    direct.textContent = 'C';
    select.appendChild(direct);
    assert.deepEqual(selectedStates([...grouped, direct]), [false, false, true]);
    assert.equal(select.value, 'c');
  });

  it('size reflects the size attribute and suppresses auto selection at size three', () => {
    const plain = makeSelect();
    assert.equal(plain.select.size, 0);
    assert.deepEqual(selectedStates(plain.options), [true, false, false]);
    const { select, options } = makeSelect({ size: '3' });
    assert.equal(select.size, 3);
    assert.deepEqual(selectedStates(options), [false, false, false]);
    assert.equal(select.value, '');
    assert.equal(select.selectedIndex, -1);
    select.size = 1;
    assert.equal(select.getAttribute('size'), '1');
    assert.deepEqual(selectedStates(options), [true, false, false]);
  });

  it('post insert selected attribute changes move selection when the option is not dirty', () => {
    const { select, options } = makeSelect();
    select.value = 'a';
    options[1].setAttribute('selected', '');
    assert.deepEqual(selectedStates(options), [false, true, false]);
    assert.equal(select.value, 'b');
    options[1].removeAttribute('selected');
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(select.value, 'a');
  });

  it('selected attribute changes do not move selection after the selected property was set', () => {
    const { select, options } = makeSelect();
    select.value = 'b';
    options[1].selected = true;
    options[1].setAttribute('selected', '');
    options[1].removeAttribute('selected');
    assert.deepEqual(selectedStates(options), [false, true, false]);
    assert.equal(select.value, 'b');
    assert.equal(options[1].defaultSelected, false);
  });

  it('defaultSelected property setter routes through the selected attribute path', () => {
    const { select, options } = makeSelect();
    select.value = 'a';
    options[2].defaultSelected = true;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
  });

  it('removing multiple keeps only the first selected option by property and by attribute', () => {
    const byProperty = makeSelect({ multiple: true });
    byProperty.options[1].selected = true;
    byProperty.options[2].selected = true;
    byProperty.select.multiple = false;
    assert.deepEqual(selectedStates(byProperty.options), [false, true, false]);
    assert.equal(byProperty.select.value, 'b');
    const byAttribute = makeSelect({ multiple: true });
    byAttribute.options[0].selected = true;
    byAttribute.options[2].selected = true;
    byAttribute.select.removeAttribute('multiple');
    assert.deepEqual(selectedStates(byAttribute.options), [true, false, false]);
    assert.equal(byAttribute.select.value, 'a');
  });

  it('batch insert into a single select keeps the last selected option', () => {
    const { select, options } = makeSelect();
    select.value = 'a';
    const group = document.createElement('optgroup');
    const grouped = ['d', 'e'].map(v => {
      const option = document.createElement('option');
      option.setAttribute('value', v);
      option.setAttribute('selected', '');
      option.textContent = v.toUpperCase();
      group.appendChild(option);
      return option;
    });
    select.appendChild(group);
    assert.equal(options[0].selected, false);
    assert.deepEqual(selectedStates(grouped), [false, true]);
    assert.equal(select.value, 'e');
  });

  it('option value setter reflects to the value attribute and honors an empty string', () => {
    const option = document.createElement('option');
    option.setAttribute('value', 'a');
    assert.equal(option.value, 'a');
    option.value = 'x';
    assert.equal(option.getAttribute('value'), 'x');
    assert.equal(option.value, 'x');
    option.value = '';
    assert.equal(option.value, '');
    assert.equal(option.getAttribute('value'), '');
  });

  it('option value falls back to whitespace normalized text content', () => {
    const select = document.createElement('select');
    const first = document.createElement('option');
    first.textContent = '  Apple  Pie ';
    const second = document.createElement('option');
    second.textContent = 'Banana';
    select.appendChild(first);
    select.appendChild(second);
    assert.equal(first.value, 'Apple Pie');
    select.value = 'Banana';
    assert.deepEqual(selectedStates([first, second]), [false, true]);
    select.value = 'Apple Pie';
    assert.deepEqual(selectedStates([first, second]), [true, false]);
  });

  it('options and selectedOptions expose descendant options and effective selections', () => {
    const { select, options } = makeSelect();
    assert.equal(select.options.length, 3);
    assert.equal(select.options[1], options[1]);
    assert.deepEqual(select.selectedOptions, [options[0]]);
    select.value = 'zzz';
    assert.deepEqual(select.selectedOptions, []);
  });
});

describe('mock select selectedness setting algorithm probes', () => {
  let teardown;

  beforeEach(() => {
    teardown = setupDomEnvironment();
  });

  afterEach(() => {
    teardown();
  });

  it('insertion into a none selected state resurrects the first enabled option', () => {
    const { select, options } = makeSelect();
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    const extra = document.createElement('option');
    extra.setAttribute('value', 'd');
    select.appendChild(extra);
    assert.deepEqual(selectedStates([...options, extra]), [true, false, false, false]);
    assert.equal(select.value, 'a');
  });

  it('removal from a none selected state resurrects the first enabled option', () => {
    const { select, options } = makeSelect();
    select.value = 'zzz';
    select.removeChild(options[1]);
    assert.deepEqual(selectedStates([options[0], options[2]]), [true, false]);
    assert.equal(select.value, 'a');
  });

  it('removal auto selection skips a disabled first option', () => {
    const { select, options } = makeSelect({ disabledValues: ['a'] });
    assert.equal(select.value, 'b');
    select.removeChild(options[1]);
    assert.deepEqual(selectedStates([options[0], options[2]]), [false, true]);
    assert.equal(select.value, 'c');
  });

  it('an inserted option with the selected attribute stays selected while disabled', () => {
    const { select } = makeSelect();
    const extra = document.createElement('option');
    extra.setAttribute('value', 'd');
    extra.setAttribute('selected', '');
    extra.setAttribute('disabled', '');
    select.appendChild(extra);
    assert.equal(extra.selected, true);
    assert.equal(select.value, 'd');
  });

  it('selected=false after a value miss resurrects the first enabled option', () => {
    const { select, options } = makeSelect();
    select.value = 'zzz';
    options[1].selected = false;
    assert.deepEqual(selectedStates(options), [true, false, false]);
  });

  it('insertion through innerHTML and replaceChildren runs the algorithm', () => {
    const { select } = makeSelect();
    select.value = 'zzz';
    select.innerHTML = '<option value="x">X</option><option value="y">Y</option>';
    assert.equal(select.value, 'x');
    select.value = 'zzz';
    select.replaceChildren();
    assert.equal(select.value, '');
    const only = document.createElement('option');
    only.setAttribute('value', 'q');
    select.replaceChildren(only);
    assert.equal(select.value, 'q');
  });

  it('adding multiple keeps a materialized single selection', () => {
    const { select, options } = makeSelect();
    assert.deepEqual(selectedStates(options), [true, false, false]);
    select.setAttribute('multiple', '');
    assert.deepEqual(selectedStates(options), [true, false, false]);
    select.removeChild(options[0]);
    assert.deepEqual(selectedStates([options[1], options[2]]), [false, false]);
  });

  it('size changes with an existing selection do not move it', () => {
    const { select, options } = makeSelect();
    select.value = 'b';
    select.setAttribute('size', '3');
    assert.deepEqual(selectedStates(options), [false, true, false]);
    select.setAttribute('size', '1');
    assert.deepEqual(selectedStates(options), [false, true, false]);
  });

  it('size changes materialize only at display size one from a none state', () => {
    const { select, options } = makeSelect({ size: 3 });
    assert.deepEqual(selectedStates(options), [false, false, false]);
    select.setAttribute('size', '1');
    assert.deepEqual(selectedStates(options), [true, false, false]);
    select.value = 'zzz';
    select.setAttribute('size', '3');
    assert.deepEqual(selectedStates(options), [false, false, false]);
    select.setAttribute('size', '1');
    assert.deepEqual(selectedStates(options), [true, false, false]);
  });

  it('disabling the selected option does not move selection', () => {
    const { select, options } = makeSelect();
    options[0].disabled = true;
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(select.value, 'a');
    options[0].disabled = false;
    assert.deepEqual(selectedStates(options), [true, false, false]);
  });

  it('optgroup disabled toggles do not move an existing selection', () => {
    const select = document.createElement('select');
    const group = document.createElement('optgroup');
    const a = document.createElement('option');
    a.setAttribute('value', 'a');
    a.textContent = 'A';
    group.appendChild(a);
    const b = document.createElement('option');
    b.setAttribute('value', 'b');
    b.textContent = 'B';
    group.appendChild(b);
    select.appendChild(group);
    assert.deepEqual(selectedStates([a, b]), [true, false]);
    group.setAttribute('disabled', '');
    assert.deepEqual(selectedStates([a, b]), [true, false]);
    group.removeAttribute('disabled');
    assert.deepEqual(selectedStates([a, b]), [true, false]);
  });

  it('disabled triggers materialize only from a none selected state', () => {
    const { select, options } = makeSelect();
    select.value = 'zzz';
    options[0].setAttribute('disabled', '');
    assert.deepEqual(selectedStates(options), [false, true, false]);
    options[0].removeAttribute('disabled');
    assert.deepEqual(selectedStates(options), [false, true, false]);
  });

  it('removing multiple dedupes to the first stored selection then materializes', () => {
    const { select, options } = makeSelect({ multiple: true });
    options[1].selected = true;
    options[2].selected = true;
    select.removeAttribute('multiple');
    assert.deepEqual(selectedStates(options), [false, true, false]);
    select.value = 'zzz';
    select.setAttribute('multiple', '');
    select.removeAttribute('multiple');
    assert.deepEqual(selectedStates(options), [true, false, false]);
  });

  it('clone of a none selected select with a stale selected attribute stays none', () => {
    const { select, options } = makeSelect();
    options[0].setAttribute('selected', '');
    select.value = 'zzz';
    assert.equal(select.value, '');
    assert.equal(select.selectedIndex, -1);
    assert.equal(options[0].hasAttribute('selected'), true);
    const clone = select.cloneNode(true);
    assert.equal(clone.value, '');
    assert.equal(clone.selectedIndex, -1);
    assert.equal(clone.options[0].selected, false);
    assert.equal(clone.options[0].defaultSelected, true);
  });

  it('clone prefers stored selectedness over a stale selected attribute', () => {
    const { select, options } = makeSelect();
    options[1].setAttribute('selected', '');
    select.value = 'a';
    assert.equal(options[1].selected, false);
    assert.equal(options[1].hasAttribute('selected'), true);
    const clone = select.cloneNode(true);
    assert.equal(clone.value, 'a');
    assert.equal(clone.selectedIndex, 0);
    assert.deepEqual(clone.options.map(option => option.selected), [true, false, false]);
  });

  it('clone copies dirtiness so attribute changes do not move cloned selection', () => {
    const { select, options } = makeSelect();
    select.value = 'b';
    options[1].setAttribute('selected', '');
    const clone = select.cloneNode(true);
    assert.equal(clone.value, 'b');
    assert.equal(clone.options[1].selected, true);
    clone.options[1].removeAttribute('selected');
    assert.equal(clone.options[1].selected, true);
    assert.equal(clone.value, 'b');
  });

  it('option value is the value attribute when present and normalized text otherwise', () => {
    const option = document.createElement('option');
    option.textContent = '  Apple  Pie ';
    assert.equal(option.value, 'Apple Pie');
    option.value = 'x';
    assert.equal(option.getAttribute('value'), 'x');
    assert.equal(option.value, 'x');
    option.setAttribute('value', 'y');
    assert.equal(option.value, 'y');
    option.removeAttribute('value');
    assert.equal(option.value, 'Apple Pie');
    option.value = undefined;
    assert.equal(option.getAttribute('value'), 'undefined');
    option.value = null;
    assert.equal(option.getAttribute('value'), 'null');
  });

  it('value setter marks the matched option dirty so attribute removal keeps it', () => {
    const { select, options } = makeSelect();
    select.value = 'b';
    options[1].removeAttribute('selected');
    assert.equal(options[1].selected, true);
    assert.equal(select.value, 'b');
  });

  it('selectedIndex setter marks the matched option dirty so attribute removal keeps it', () => {
    const { select, options } = makeSelect();
    select.selectedIndex = 2;
    options[2].removeAttribute('selected');
    assert.equal(options[2].selected, true);
    assert.equal(select.value, 'c');
  });

  it('selectedIndex setter applies WebIDL long conversion', () => {
    const { select } = makeSelect();
    select.selectedIndex = 1.9;
    assert.equal(select.selectedIndex, 1);
    select.selectedIndex = '2';
    assert.equal(select.selectedIndex, 2);
    select.selectedIndex = NaN;
    assert.equal(select.selectedIndex, 0);
    select.selectedIndex = undefined;
    assert.equal(select.selectedIndex, 0);
    select.selectedIndex = -1.9;
    assert.equal(select.selectedIndex, -1);
    select.selectedIndex = 2 ** 32 + 1;
    assert.equal(select.selectedIndex, 1);
    select.selectedIndex = Infinity;
    assert.equal(select.selectedIndex, 0);
    select.selectedIndex = 2 ** 31;
    assert.equal(select.selectedIndex, -1);
  });

  it('size setter applies WebIDL unsigned long conversion and the getter parses the attribute', () => {
    const { select } = makeSelect();
    select.size = -5;
    assert.equal(select.getAttribute('size'), '0');
    select.size = 2.5;
    assert.equal(select.getAttribute('size'), '2');
    assert.equal(select.size, 2);
    select.size = 'abc';
    assert.equal(select.getAttribute('size'), '0');
    select.setAttribute('size', '2.5');
    assert.equal(select.size, 2);
    select.setAttribute('size', 'abc');
    assert.equal(select.size, 0);
    select.setAttribute('size', '-3');
    assert.equal(select.size, 0);
  });

  it('options is live through a held reference', () => {
    const { select, options } = makeSelect();
    const held = select.options;
    assert.equal(held.length, 3);
    assert.equal(held[1], options[1]);
    assert.equal(held.item(2), options[2]);
    assert.equal(held.item(1.5), options[1]);
    assert.equal(held.item(NaN), options[0]);
    assert.equal(held.item(-1), null);
    assert.equal(held.item(9), null);
    const extra = document.createElement('option');
    extra.setAttribute('value', 'd');
    select.appendChild(extra);
    assert.equal(held.length, 4);
    assert.equal(held[3], extra);
    assert.deepEqual([...held].map(option => option.value), ['a', 'b', 'c', 'd']);
    select.removeChild(options[0]);
    assert.equal(held.length, 3);
    assert.equal(held[0], options[1]);
  });

  it('selectedOptions is a live filtered list through a held reference', () => {
    const { select, options } = makeSelect();
    const held = select.selectedOptions;
    assert.equal(held.length, 1);
    assert.equal(held[0], options[0]);
    select.value = 'c';
    assert.equal(held.length, 1);
    assert.equal(held[0], options[2]);
    select.setAttribute('multiple', '');
    options[0].selected = true;
    assert.equal(held.length, 2);
    assert.deepEqual([...held], [options[0], options[2]]);
  });

  it('no-op size mutations do not run the selectedness algorithm', () => {
    const { select, options } = makeSelect({ size: 1 });
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    select.setAttribute('size', '1');
    assert.deepEqual(selectedStates(options), [false, false, false]);
    select.removeAttribute('size');
    assert.deepEqual(selectedStates(options), [true, false, false]);
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    select.removeAttribute('size');
    assert.deepEqual(selectedStates(options), [false, false, false]);
  });

  it('no-op disabled mutations on an option do not run the selectedness algorithm', () => {
    const { select, options } = makeSelect({ disabledValues: ['a'] });
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    options[0].setAttribute('disabled', '');
    assert.deepEqual(selectedStates(options), [false, false, false]);
    options[0].removeAttribute('disabled');
    assert.deepEqual(selectedStates(options), [true, false, false]);
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    options[1].removeAttribute('disabled');
    assert.deepEqual(selectedStates(options), [false, false, false]);
  });

  it('no-op disabled mutations on an optgroup do not run the selectedness algorithm', () => {
    const select = document.createElement('select');
    const group = document.createElement('optgroup');
    group.setAttribute('disabled', '');
    const grouped = ['a', 'b'].map(v => {
      const option = document.createElement('option');
      option.setAttribute('value', v);
      option.textContent = v.toUpperCase();
      group.appendChild(option);
      return option;
    });
    select.appendChild(group);
    const direct = document.createElement('option');
    direct.setAttribute('value', 'c');
    direct.textContent = 'C';
    select.appendChild(direct);
    select.value = 'zzz';
    assert.deepEqual(selectedStates([...grouped, direct]), [false, false, false]);
    group.setAttribute('disabled', '');
    assert.deepEqual(selectedStates([...grouped, direct]), [false, false, false]);
    group.removeAttribute('disabled');
    assert.deepEqual(selectedStates([grouped[0], grouped[1], direct]), [true, false, false]);
  });

  it('no-op selected mutations do not move selection or run the selectedness algorithm', () => {
    const byValue = makeSelect({ multiple: true });
    byValue.options[0].setAttribute('selected', '');
    byValue.options[1].setAttribute('selected', '');
    assert.deepEqual(selectedStates(byValue.options), [true, true, false]);
    byValue.select.removeAttribute('multiple');
    assert.deepEqual(selectedStates(byValue.options), [true, false, false]);
    byValue.options[1].setAttribute('selected', '');
    assert.deepEqual(selectedStates(byValue.options), [true, false, false]);
    assert.equal(byValue.select.value, 'a');
    const byRemoval = makeSelect();
    byRemoval.select.value = 'zzz';
    byRemoval.options[1].removeAttribute('selected');
    assert.deepEqual(selectedStates(byRemoval.options), [false, false, false]);
    byRemoval.options[1].setAttribute('selected', '');
    assert.deepEqual(selectedStates(byRemoval.options), [false, true, false]);
  });

  it('no-op multiple removal and selected value changes do not run select algorithms', () => {
    const { select, options } = makeSelect();
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    select.removeAttribute('multiple');
    assert.deepEqual(selectedStates(options), [false, false, false]);
    select.multiple = false;
    assert.deepEqual(selectedStates(options), [false, false, false]);
    options[1].setAttribute('selected', 'x');
    assert.deepEqual(selectedStates(options), [false, true, false]);
    options[0].setAttribute('selected', 'x');
    assert.deepEqual(selectedStates(options), [false, true, false]);
    options[0].setAttribute('selected', '');
    assert.deepEqual(selectedStates(options), [false, true, false]);
    assert.equal(options[0].defaultSelected, true);
    assert.equal(select.value, 'b');
  });

  it('option selected true keeps the last selected option in tree order', () => {
    const { select, options } = makeSelect();
    options[2].selected = true;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    options[0].selected = true;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
    options[1].selected = true;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
  });

  it('selected attribute sync keeps the last selected option in tree order', () => {
    const { select, options } = makeSelect();
    options[2].setAttribute('selected', '');
    assert.deepEqual(selectedStates(options), [false, false, true]);
    options[0].setAttribute('selected', '');
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(options[0].defaultSelected, true);
    assert.equal(options[0].selected, false);
    assert.equal(select.value, 'c');
    options[1].setAttribute('selected', '');
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
  });

  it('defaultSelected setter keeps the last selected option in tree order', () => {
    const { select, options } = makeSelect();
    options[2].defaultSelected = true;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    options[0].defaultSelected = true;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(options[0].hasAttribute('selected'), true);
    assert.equal(select.value, 'c');
    options[0].defaultSelected = false;
    assert.deepEqual(selectedStates(options), [false, false, true]);
    assert.equal(select.value, 'c');
  });

  it('insertion keeps the last selected option in tree order', () => {
    const { select, options } = makeSelect();
    const early = document.createElement('option');
    early.setAttribute('value', 'x');
    early.setAttribute('selected', '');
    early.textContent = 'X';
    select.insertBefore(early, options[0]);
    assert.equal(early.selected, false);
    assert.equal(early.defaultSelected, true);
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(select.value, 'a');
    const late = document.createElement('option');
    late.setAttribute('value', 'y');
    late.setAttribute('selected', '');
    late.textContent = 'Y';
    select.appendChild(late);
    assert.equal(late.selected, true);
    assert.deepEqual(selectedStates(options), [false, false, false]);
    assert.equal(select.value, 'y');
  });

  it('insertion does not re-sync selectedness from a stale selected attribute', () => {
    const { select, options } = makeSelect({ multiple: true });
    options[0].setAttribute('selected', '');
    options[1].setAttribute('selected', '');
    assert.deepEqual(selectedStates(options), [true, true, false]);
    select.removeAttribute('multiple');
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(options[1].hasAttribute('selected'), true);
    select.appendChild(options[1]);
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(options[1].selected, false);
    assert.equal(options[1].defaultSelected, true);
    assert.equal(select.value, 'a');
  });

  it('selected attribute changes on a dirty option still run the selectedness algorithm', () => {
    const { select, options } = makeSelect();
    options[2].selected = true;
    options[2].setAttribute('selected', '');
    assert.deepEqual(selectedStates(options), [false, false, true]);
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    options[2].removeAttribute('selected');
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(options[2].selected, false);
    select.value = 'zzz';
    assert.deepEqual(selectedStates(options), [false, false, false]);
    options[2].setAttribute('selected', '');
    assert.deepEqual(selectedStates(options), [true, false, false]);
    assert.equal(options[2].selected, false);
    assert.equal(options[2].defaultSelected, true);
    assert.equal(select.value, 'a');
  });

  it('size getter parses leading decimal digits only', () => {
    const { select } = makeSelect();
    const cases = [['0x10', 0], ['1e3', 1], ['2.5', 2], ['abc', 0], ['-3', 0], ['', 0], ['007', 7], [' 4x', 4], ['+5', 5]];
    for (const [raw, expected] of cases) {
      select.setAttribute('size', raw);
      assert.equal(select.size, expected);
    }
  });

  it('options and selectedOptions return a cached identity per select', () => {
    const { select } = makeSelect();
    assert.equal(select.options, select.options);
    assert.equal(select.selectedOptions, select.selectedOptions);
    assert.notEqual(select.options, select.selectedOptions);
    const other = makeSelect().select;
    assert.notEqual(select.options, other.options);
    assert.notEqual(select.selectedOptions, other.selectedOptions);
    const held = select.options;
    const extra = document.createElement('option');
    extra.setAttribute('value', 'd');
    select.appendChild(extra);
    assert.equal(select.options, held);
    assert.equal(held.length, 4);
    assert.equal(held[3], extra);
  });
});
