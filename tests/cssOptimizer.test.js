/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import CssOptimizer from '../core/views/CssOptimizer.js';
import Config from '../core/support/Config.js';
import { updateFilesWithClassMap } from './_internals.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let tmpDir;

async function setup() {
  Config.register('app', { key: 'test-key' });
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-css-'));
}

async function teardown() {
  await fs.rm(tmpDir, { recursive: true, force: true });
}

describe('CssOptimizer._updateFilesWithClassMap', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('rewrites class attributes in a single pass without cascade corruption', async () => {
    const dcPath = path.join(tmpDir, 'cascade');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(template, '<div class="flex sm:flex"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
      utilsCssPath: path.join(tmpDir, 'u.css')
    });

    await updateFilesWithClassMap(optimizer, { 'flex': 'a', 'sm:flex': 'b' });

    const result = await fs.readFile(template, 'utf8');
    assert.equal(result, '<div class="a b"></div>');
  });

  it('does not corrupt class names that are substrings of other names', async () => {
    const dcPath = path.join(tmpDir, 'substr');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(template, '<div class="text-lg text-lg-bold"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
      utilsCssPath: path.join(tmpDir, 'u.css')
    });

    await updateFilesWithClassMap(optimizer, { 'text-lg': 'x', 'text-lg-bold': 'y' });

    const result = await fs.readFile(template, 'utf8');
    assert.equal(result, '<div class="x y"></div>');
  });

  it('does nothing when classMap is empty', async () => {
    const dcPath = path.join(tmpDir, 'empty');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    const original = '<div class="flex"></div>';
    await fs.writeFile(template, original, 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
      utilsCssPath: path.join(tmpDir, 'u.css')
    });

    await updateFilesWithClassMap(optimizer, {});

    const result = await fs.readFile(template, 'utf8');
    assert.equal(result, original);
  });

  it('rewrites classList.add calls', async () => {
    const dcPath = path.join(tmpDir, 'classlist');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(template, '<script>el.classList.add("flex")</script>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
      utilsCssPath: path.join(tmpDir, 'u.css')
    });

    await updateFilesWithClassMap(optimizer, { 'flex': 'a' });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes('"a"'));
  });

  it('multiple breakpoint classes are each independently mapped', async () => {
    const dcPath = path.join(tmpDir, 'multi');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(template, '<div class="flex sm:flex md:flex"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
      utilsCssPath: path.join(tmpDir, 'u.css')
    });

    await updateFilesWithClassMap(optimizer, { 'flex': 'a', 'sm:flex': 'b', 'md:flex': 'c' });

    const result = await fs.readFile(template, 'utf8');
    assert.equal(result, '<div class="a b c"></div>');
  });

  it('rewrites element className assignments and compound operators', async () => {
    const dcPath = path.join(tmpDir, 'classname');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `chip.className = 'chip flex-column flex-center text-center g-05 fs-09 text-content';\n` +
      `chip.className += ' flex';\n` +
      `el.setAttribute('class', 'flex-column g-05');\n` +
      `</script>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex-column': 'a',
      'flex-center': 'b',
      'text-center': 'c',
      'g-05': 'd',
      'fs-09': 'e',
      'text-content': 'f',
      'flex': 'g',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes(`chip.className = 'chip a b c d e f'`));
    assert.ok(result.includes(`chip.className += ' g'`));
    assert.ok(result.includes(`el.setAttribute('class', 'a d')`));
  });

  it('rewrites global and element DOM class helpers', async () => {
    const dcPath = path.join(tmpDir, 'helpers');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `toggleClass('flex-column', item, isSelected);\n` +
      `addClass('flex-center', item);\n` +
      `removeClass('g-05', item);\n` +
      `hasClass('text-content', item);\n` +
      `el.toggleClass('flex-column');\n` +
      `el.addClass('flex-center');\n` +
      `el.removeClass('g-05');\n` +
      `el.hasClass('text-content');\n` +
      `</script>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex-column': 'a',
      'flex-center': 'b',
      'g-05': 'c',
      'text-content': 'd',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes(`toggleClass('a', item, isSelected)`));
    assert.ok(result.includes(`addClass('b', item)`));
    assert.ok(result.includes(`removeClass('c', item)`));
    assert.ok(result.includes(`hasClass('d', item)`));
    assert.ok(result.includes(`el.toggleClass('a')`));
    assert.ok(result.includes(`el.addClass('b')`));
    assert.ok(result.includes(`el.removeClass('c')`));
    assert.ok(result.includes(`el.hasClass('d')`));
  });

  it('rewrites space separated tokens in global DOM class helpers', async () => {
    const dcPath = path.join(tmpDir, 'helpers-space');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `addClass('flex-column g-05', item);\n` +
      `removeClass('flex-center text-center', item);\n` +
      `toggleClass('flex-column g-05', item, isSelected);\n` +
      `hasClass('text-content flex-center', item);\n` +
      `</script>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex-column': 'a',
      'flex-center': 'b',
      'g-05': 'c',
      'text-content': 'd',
      'text-center': 'e',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes(`addClass('a c', item)`));
    assert.ok(result.includes(`removeClass('b e', item)`));
    assert.ok(result.includes(`toggleClass('a c', item, isSelected)`));
    assert.ok(result.includes(`hasClass('d b', item)`));
  });

  it('rewrites array form classes in global and element DOM class helpers', async () => {
    const dcPath = path.join(tmpDir, 'helpers-array');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `addClass(['flex-column', 'g-05'], item);\n` +
      `toggleClass(['flex-center', 'text-content'], item, isSelected);\n` +
      `removeClass(['g-05'], item);\n` +
      `hasClass(['text-content', 'flex-center'], item);\n` +
      `el.addClass(['flex-column', 'g-05']);\n` +
      `el.toggleClass(['flex-center', 'text-content']);\n` +
      `el.removeClass(['g-05']);\n` +
      `el.hasClass(['text-content']);\n` +
      `</script>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex-column': 'a',
      'flex-center': 'b',
      'g-05': 'c',
      'text-content': 'd',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes(`addClass(['a', 'c'], item)`));
    assert.ok(result.includes(`toggleClass(['b', 'd'], item, isSelected)`));
    assert.ok(result.includes(`removeClass(['c'], item)`));
    assert.ok(result.includes(`hasClass(['d', 'b'], item)`));
    assert.ok(result.includes(`el.addClass(['a', 'c'])`));
    assert.ok(result.includes(`el.toggleClass(['b', 'd'])`));
    assert.ok(result.includes(`el.removeClass(['c'])`));
    assert.ok(result.includes(`el.hasClass(['d'])`));
  });

  it('rewrites template literals inside helper array classes like the string form', async () => {
    const dcPath = path.join(tmpDir, 'helpers-array-template');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `addClass([\`flex \${cond ? 'block' : 'hidden'}\`], item);\n` +
      `addClass(\`flex \${cond ? 'block' : 'hidden'}\`, item);\n` +
      `</script>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex': 'a',
      'block': 'b',
      'hidden': 'c',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes("addClass([`a ${cond ? 'b' : 'c'}`], item)"));
    assert.ok(result.includes("addClass(`a ${cond ? 'b' : 'c'}`, item)"));
  });

  it('rewrites classList methods while preserving variable arguments', async () => {
    const dcPath = path.join(tmpDir, 'classlist-full');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `el.classList.add('flex-column', 'g-05');\n` +
      `el.classList.remove('flex-column');\n` +
      `el.classList.toggle('flex-column', isVisible);\n` +
      `el.classList.contains('flex-column');\n` +
      `el.classList.replace('flex-column', 'flex-center');\n` +
      `</script>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex-column': 'a',
      'g-05': 'b',
      'flex-center': 'c',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes(`el.classList.add('a', 'b')`));
    assert.ok(result.includes(`el.classList.remove('a')`));
    assert.ok(result.includes(`el.classList.toggle('a', isVisible)`));
    assert.ok(result.includes(`el.classList.contains('a')`));
    assert.ok(result.includes(`el.classList.replace('a', 'c')`));
  });

  it('safely handles template literals with expressions without corrupting code', async () => {
    const dcPath = path.join(tmpDir, 'template-expr');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `chip.className = \`chip \${isActive ? 'flex-column' : 'flex-center'} g-05\`;\n` +
      `container.innerHTML = \`<div class="chip flex-column \${extraClass}"></div>\`;\n` +
      `</script>\n` +
      `<div class="chip flex-column \${isActive ? "active-val" : "idle-val"} g-05"></div>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex-column': 'a',
      'flex-center': 'b',
      'g-05': 'c',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes(`chip.className = \`chip \${isActive ? 'a' : 'b'} c\``));
    assert.ok(result.includes(`container.innerHTML = \`<div class="chip a \${extraClass}"></div>\``));
    assert.ok(result.includes(`class="chip a \${isActive ? "active-val" : "idle-val"} c"`));
  });

  it('rewrites selector queries for utility classes and ignores non utility selectors', async () => {
    const dcPath = path.join(tmpDir, 'selectors');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `const a = select('.flex-column', modal);\n` +
      `const b = selectAll('.search-result-item, .flex-column');\n` +
      `const c = el.closest('.flex-center');\n` +
      `const d = el.matches('.flex-column');\n` +
      `const e = document.querySelector('div.flex-column > span');\n` +
      `const f = select('#search-input');\n` +
      `</script>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex-column': 'a',
      'flex-center': 'b',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes(`select('.a', modal)`));
    assert.ok(result.includes(`selectAll('.search-result-item, .a')`));
    assert.ok(result.includes(`el.closest('.b')`));
    assert.ok(result.includes(`el.matches('.a')`));
    assert.ok(result.includes(`document.querySelector('div.a > span')`));
    assert.ok(result.includes(`select('#search-input')`));
  });

  it('preserves escaped colons in responsive selectors during class replacement', async () => {
    const dcPath = path.join(tmpDir, 'dc-views-resp');
    await fs.mkdir(dcPath, { recursive: true });
    const template = path.join(dcPath, 'resp.dc');
    await fs.writeFile(
      template,
      `<script>\n` +
      `const btn = document.querySelector('.md\\:btn-large');\n` +
      `const isLarge = el.matches('.md\\:btn-large');\n` +
      `</script>`,
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'md:btn-large': 'md:btn-large',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.ok(result.includes(`document.querySelector('.md\\:btn-large')`));
    assert.ok(result.includes(`el.matches('.md\\:btn-large')`));
    assert.ok(!result.includes(`document.querySelector('.md:btn-large')`));
  });
});

describe('CssOptimizer.optimize idempotency', () => {
  beforeEach(async () => {
    Config.register('app', { key: 'test-key' });
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-css-opt-'));
    const coreDir = path.join(tmpDir, 'core-css');
    await fs.mkdir(coreDir, { recursive: true });
    await fs.writeFile(
      path.join(coreDir, 'dstrn.css'),
      'body{margin:0}',
      'utf8'
    );
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.flex{display:flex}.g-1{gap:1px}',
      'utf8'
    );
    await fs.writeFile(
      path.join(coreDir, 'dstrn-icons.css'),
      '.ico{width:1em}',
      'utf8'
    );
    const compDir = path.join(coreDir, 'components');
    await fs.mkdir(compDir, { recursive: true });
    await fs.writeFile(
      path.join(compDir, 'btn.css'),
      '.btn{padding:1px}',
      'utf8'
    );
  });
  afterEach(teardown);

  it('persists css-map.json and reverse-maps already mangled .dc files on re run', async () => {
    const dcPath = path.join(tmpDir, 'dc');
    const storageFramework = path.join(tmpDir, 'storage', 'framework');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    const mapPath = path.join(storageFramework, 'css-map.json');

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(template, '<div class="flex g-1 sm:flex"></div>', 'utf8');

    const outputPath = path.join(tmpDir, 'out.css');

    const optimizer1 = new CssOptimizer({
      dcPath,
      jsPath: null,
      coreCssDir: path.join(tmpDir, 'core-css'),
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    const result1 = await optimizer1.optimize();
    assert.ok(result1.usedClassCount > 0);

    const classMap1 = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    assert.ok(classMap1['flex'], 'flex should be in the map');
    assert.ok(classMap1['g-1'], 'g-1 should be in the map');
    assert.ok(classMap1['sm:flex'], 'sm:flex should be in the map');

    const mangledTemplate1 = await fs.readFile(template, 'utf8');
    assert.ok(!mangledTemplate1.includes('class="flex'), 'original names should be gone after first pass');

    const optimizer2 = new CssOptimizer({
      dcPath,
      jsPath: null,
      coreCssDir: path.join(tmpDir, 'core-css'),
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    const result2 = await optimizer2.optimize();
    assert.equal(result2.usedClassCount, Object.keys(classMap1).length);

    const classMap2 = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    assert.deepEqual(classMap2, classMap1, 'map must be identical across runs');

    const out1 = await fs.readFile(outputPath, 'utf8');
    const mangledFlex = classMap1['flex'];
    const mangledG1 = classMap1['g-1'];
    const mangledSmFlex = classMap1['sm:flex'];
    assert.ok(out1.includes(`.${mangledFlex}{display:flex}`), 'mangled flex rule must be present');
    assert.ok(out1.includes(`.${mangledG1}{gap:1px}`), 'mangled g-1 rule must be present');
    assert.ok(out1.includes(`.${mangledSmFlex}{display:flex}`), 'mangled sm:flex rule must be present inside @media');

    await optimizer2.optimize();
    const out2 = await fs.readFile(outputPath, 'utf8');
    assert.equal(out2, out1, 'output css must be identical across runs');
  });

  it('appends new classes without disturbing existing names', async () => {
    const dcPath = path.join(tmpDir, 'dc2');
    const storageFramework = path.join(tmpDir, 'storage2', 'framework');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    const mapPath = path.join(storageFramework, 'css-map.json');

    const templateA = path.join(dcPath, 'a.dc');
    await fs.writeFile(templateA, '<div class="flex"></div>', 'utf8');

    const outputPath = path.join(tmpDir, 'out2.css');

    const optimizer1 = new CssOptimizer({
      dcPath,
      jsPath: null,
      coreCssDir: path.join(tmpDir, 'core-css'),
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });
    await optimizer1.optimize();
    const classMap1 = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    const flexMangled = classMap1['flex'];

    const templateB = path.join(dcPath, 'b.dc');
    await fs.writeFile(templateB, '<div class="g-1"></div>', 'utf8');

    const optimizer2 = new CssOptimizer({
      dcPath,
      jsPath: null,
      coreCssDir: path.join(tmpDir, 'core-css'),
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });
    await optimizer2.optimize();
    const classMap2 = JSON.parse(await fs.readFile(mapPath, 'utf8'));

    assert.equal(classMap2['flex'], flexMangled, 'existing flex mapping must be stable');
    assert.ok(classMap2['g-1'], 'g-1 must now be mapped');

    const out = await fs.readFile(outputPath, 'utf8');
    assert.ok(out.includes(`.${flexMangled}{display:flex}`), 'flex still emitted with original mangled name');
    assert.ok(out.includes(`.${classMap2['g-1']}{gap:1px}`), 'g-1 now emitted with its own mangled name');
    assert.notEqual(classMap2['g-1'], flexMangled, 'g-1 must get a distinct mangled name');
  });

  it('skips _updateFilesWithClassMap when re-run with no new classes', async () => {
    const dcPath = path.join(tmpDir, 'dc3');
    const storageFramework = path.join(tmpDir, 'storage3', 'framework');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    const mapPath = path.join(storageFramework, 'css-map.json');

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(template, '<div class="flex"></div>', 'utf8');

    const outputPath = path.join(tmpDir, 'out3.css');

    const optimizer1 = new CssOptimizer({
      dcPath,
      jsPath: null,
      coreCssDir: path.join(tmpDir, 'core-css'),
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });
    await optimizer1.optimize();

    const mangledContent1 = await fs.readFile(template, 'utf8');
    const mtime1 = (await fs.stat(template)).mtimeMs;

    await new Promise(r => setTimeout(r, 5));

    const optimizer2 = new CssOptimizer({
      dcPath,
      jsPath: null,
      coreCssDir: path.join(tmpDir, 'core-css'),
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });
    await optimizer2.optimize();

    const mangledContent2 = await fs.readFile(template, 'utf8');
    const mtime2 = (await fs.stat(template)).mtimeMs;

    assert.equal(mangledContent2, mangledContent1, 'content must be unchanged');
    assert.equal(mtime2, mtime1, 'file must not have been rewritten');
  });

  it('scans all scripts under public directory, writes mangled versions to shadow storage, and leaves source files untouched', async () => {
    const dcPath = path.join(tmpDir, 'dc-pub');
    const publicDir = path.join(tmpDir, 'public');
    const storageFramework = path.join(tmpDir, 'storage-pub', 'framework');
    const storagePublicDir = path.join(storageFramework, 'public');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(path.join(publicDir, 'js'), { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });

    const template = path.join(dcPath, 'index.dc');
    await fs.writeFile(template, '<div class="flex"></div>', 'utf8');

    const sourceContent =
      `chip.className = 'chip flex-column flex-center text-center g-05 fs-09 text-content';\n` +
      `container.innerHTML = \`<div class="search-state-initial flex-column g-075 py-05">\`;\n` +
      `toggleClass('is-selected', item, isSelected);\n` +
      `classList.toggle('flex', isVisible);\n` +
      `const el = select('.flex-column', modal);\n` +
      `const items = selectAll('.search-result-item', container);`;

    const searchJs = path.join(publicDir, 'js', 'search.js');
    await fs.writeFile(searchJs, sourceContent, 'utf8');

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-pub.css');

    const coreDir = path.join(tmpDir, 'core-css-pub');
    await fs.mkdir(coreDir, { recursive: true });
    await fs.writeFile(path.join(coreDir, 'dstrn.css'), 'body{margin:0}', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.flex{display:flex}.flex-column{flex-direction:column}.flex-center{align-items:center}.text-center{text-align:center}.g-05{gap:0.5rem}.g-075{gap:0.75rem}.fs-09{font-size:0.9rem}.py-05{padding:0.5rem 0}.text-content{color:#fff}',
      'utf8'
    );
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '.ico{width:1em}', 'utf8');
    const compDir = path.join(coreDir, 'components');
    await fs.mkdir(compDir, { recursive: true });
    await fs.writeFile(path.join(compDir, 'btn.css'), '.btn{padding:1px}', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir,
      storagePublicDir,
      coreCssDir: coreDir,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    const result = await optimizer.optimize();
    assert.ok(result.usedClassCount > 0);

    const classMap = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    assert.ok(classMap['flex-column'], 'flex-column from search.js must be in class map');
    assert.ok(classMap['g-05'], 'g-05 from search.js must be in class map');
    assert.ok(classMap['py-05'], 'py-05 from search.js must be in class map');

    // 1. source file in public/ must be 100% untouched
    const currentSource = await fs.readFile(searchJs, 'utf8');
    assert.equal(currentSource, sourceContent, 'source file in public/ must remain completely untouched');

    // 2. shadow file in storage/framework/public/ must have mangled classes
    const shadowSearchJs = path.join(storagePublicDir, 'js', 'search.js');
    const mangledJs = await fs.readFile(shadowSearchJs, 'utf8');
    assert.ok(!mangledJs.includes('flex-column'), 'flex-column should be replaced in shadow search.js');
    assert.ok(mangledJs.includes(classMap['flex-column']), 'mangled flex-column name must be present in shadow search.js');
    assert.ok(mangledJs.includes('search-state-initial'), 'non utility class should be untouched');
    assert.ok(mangledJs.includes('search-result-item'), 'non utility selector class should be untouched');
    assert.ok(mangledJs.includes('is-selected'), 'non utility toggleClass class should be untouched');
    assert.ok(mangledJs.includes('isVisible'), 'variable in classList.toggle should be untouched');
    assert.ok(mangledJs.includes(`select('.${classMap['flex-column']}'`), 'selector query should be mangled');
  });

  it('handles pseudo-classes, pseudo-elements, and preserves CSS bundle layer ordering', async () => {
    const dcPath = path.join(tmpDir, 'dc-pseudo');
    const storageFramework = path.join(tmpDir, 'storage-pseudo', 'framework');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });

    const template = path.join(dcPath, 'index.dc');
    await fs.writeFile(template, '<div class="hover:bg-white click-haptic hide-scrollbar sm:hover:bg-white"></div>', 'utf8');

    const coreDir = path.join(tmpDir, 'core-css-pseudo');
    await fs.mkdir(coreDir, { recursive: true });
    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '/* base */body{margin:0}', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.hover\\:bg-white:hover { background: #fff !important; }\n' +
      '.click-haptic:active { transform: scale(0.97); }\n' +
      '.hide-scrollbar::-webkit-scrollbar { display: none; }',
      'utf8'
    );
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '/* icons */.ico{width:1em}', 'utf8');
    const compDir = path.join(coreDir, 'components');
    await fs.mkdir(compDir, { recursive: true });
    await fs.writeFile(path.join(compDir, 'card.css'), '/* components */.card{margin:10px}', 'utf8');

    const userComponentsDir = path.join(tmpDir, 'user-components');
    await fs.mkdir(userComponentsDir, { recursive: true });
    await fs.writeFile(path.join(userComponentsDir, 'custom.css'), '/* user-component */.custom{padding:5px}', 'utf8');

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-pseudo.css');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    const result = await optimizer.optimize();
    assert.ok(result.usedClassCount > 0);

    const classMap = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    assert.ok(classMap['hover:bg-white'], 'hover:bg-white should be in map');
    assert.ok(classMap['click-haptic'], 'click-haptic should be in map');
    assert.ok(classMap['hide-scrollbar'], 'hide-scrollbar should be in map');
    assert.ok(classMap['sm:hover:bg-white'], 'sm:hover:bg-white should be in map');

    const outCss = await fs.readFile(outputPath, 'utf8');
    const mangledHover = classMap['hover:bg-white'];
    const mangledClick = classMap['click-haptic'];
    const mangledScroll = classMap['hide-scrollbar'];
    const mangledSmHover = classMap['sm:hover:bg-white'];

    assert.ok(outCss.includes(`.${mangledHover}:hover{`), 'hover pseudo class must be preserved');
    assert.ok(outCss.includes(`.${mangledClick}:active{`), 'active pseudo class must be preserved');
    assert.ok(outCss.includes(`.${mangledScroll}::-webkit-scrollbar{`), 'pseudo element must be preserved');
    assert.ok(outCss.includes(`@media (min-width:480px){.${mangledSmHover}:hover{`), 'responsive pseudo class must be preserved');

    const baseIdx = outCss.indexOf('body{margin:0}');
    const iconIdx = outCss.indexOf('.ico{width:1em}');
    const compIdx = outCss.indexOf('.card{margin:10px}');
    const userCompIdx = outCss.indexOf('.custom{padding:5px}');
    const utilIdx = outCss.indexOf(`.${mangledHover}:hover`);

    assert.ok(baseIdx < iconIdx, 'base comes before icons');
    assert.ok(iconIdx < compIdx, 'icons come before components');
    assert.ok(compIdx < userCompIdx, 'components come before user components');
    assert.ok(userCompIdx < utilIdx, 'user components come before utility classes');
  });

  it('skips adblock triggering class names like ad', async () => {
    const dcPath = path.join(tmpDir, 'dc-ad');
    const storageFramework = path.join(tmpDir, 'storage-ad');
    const coreDir = path.join(tmpDir, 'core-ad');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    let utilsCss = '';
    const classes = [];
    for (let i = 0; i < 40; i++) {
      const cls = `u-rule-${i}`;
      classes.push(cls);
      utilsCss += `.${cls}{display:block;}\n`;
    }

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), 'body{margin:0;}', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '.ico{width:1em;}', 'utf8');
    const compDir = path.join(coreDir, 'components');
    await fs.mkdir(compDir, { recursive: true });
    await fs.writeFile(path.join(compDir, 'btn.css'), '.btn{padding:1px;}', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-utils.css'), utilsCss, 'utf8');
    await fs.writeFile(path.join(dcPath, 'test.dc'), `<div class="${classes.join(' ')}"></div>`, 'utf8');

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-ad.css');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();
    const classMap = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    const mappedValues = Object.values(classMap);

    assert.equal(mappedValues.includes('ad'), false, 'must not include class name "ad"');
    assert.equal(mappedValues.includes('ads'), false, 'must not include class name "ads"');
    assert.equal(mappedValues.includes('banner'), false, 'must not include class name "banner"');
    assert.equal(mappedValues.includes('sponsor'), false, 'must not include class name "sponsor"');
  });

  it('preserves percentage units in hsl and keyframes during minification', async () => {
    const dcPath = path.join(tmpDir, 'dc-hsl');
    const storageFramework = path.join(tmpDir, 'storage-hsl');
    const coreDir = path.join(tmpDir, 'core-hsl');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), 'div{margin:0px;color:hsl(120, 0%, 0%)}@keyframes fade{0%{opacity:0}}', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-utils.css'), '', 'utf8');
    await fs.writeFile(path.join(dcPath, 'test.dc'), '<div></div>', 'utf8');

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-hsl.css');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();
    const outCss = await fs.readFile(outputPath, 'utf8');

    assert.ok(outCss.includes('hsl(120, 0%, 0%)') || outCss.includes('hsl(120,0%,0%)'));
    assert.ok(outCss.includes('0%'));
    assert.ok(outCss.includes('margin:0'));
  });

  it('obfuscates freshly recompiled view files on subsequent builds when css-map.json already exists', async () => {
    const dcPath = path.join(tmpDir, 'views-recompile');
    const storageFramework = path.join(tmpDir, 'storage-recompile');
    const coreDir = path.join(tmpDir, 'core-recompile');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-utils.css'), '.flex-row { display: flex; flex-direction: row; } .justify-center { justify-content: center; }', 'utf8');
    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div class="flex-row justify-center">first</div>', 'utf8');

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-recompile.css');

    const optimizer1 = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer1.optimize();

    const viewContent1 = await fs.readFile(path.join(dcPath, 'index.dc'), 'utf8');
    assert.ok(!viewContent1.includes('flex-row'));
    assert.ok(!viewContent1.includes('justify-center'));

    // simulate recompile of view (raw classes back in index.dc)
    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div class="flex-row justify-center">updated</div>', 'utf8');

    const optimizer2 = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer2.optimize();

    const viewContent2 = await fs.readFile(path.join(dcPath, 'index.dc'), 'utf8');
    assert.ok(!viewContent2.includes('flex-row'));
    assert.ok(!viewContent2.includes('justify-center'));
    assert.equal(viewContent2, viewContent1.replace('first', 'updated'));
  });

  it('preserves non class utility rules like [d-paused] during production optimization', async () => {
    const dcPath = path.join(tmpDir, 'views-paused');
    const coreDir = path.join(tmpDir, 'core-paused');
    const outputPath = path.join(tmpDir, 'out-paused.css');
    const mapPath = path.join(tmpDir, 'map-paused.json');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), ':root{--accent:#fff}', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-utils.css'), '.flex{display:flex}\n[d-paused],[d-paused] *,[d-paused] *::before,[d-paused] *::after{animation-play-state:paused !important}', 'utf8');

    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div class="flex">content</div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const cssContent = await fs.readFile(outputPath, 'utf8');
    assert.ok(cssContent.includes('[d-paused]'));
    assert.ok(cssContent.includes('animation-play-state:paused !important'));
  });

  it('preserves dynamic classes matching template literal prefixes', async () => {
    const dcPath = path.join(tmpDir, 'dc-dynamic');
    const storageFramework = path.join(tmpDir, 'storage-dynamic');
    const coreDir = path.join(tmpDir, 'core-dynamic');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-dynamic.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.btn-large{font-size:1.5rem}.btn-small{font-size:0.75rem}.unused-rule{display:none}',
      'utf8'
    );

    await fs.writeFile(path.join(dcPath, 'index.dc'), '<button class="btn-${size}">click</button>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const cssContent = await fs.readFile(outputPath, 'utf8');
    assert.ok(cssContent.includes('.btn-large{font-size:1.5rem}'));
    assert.ok(cssContent.includes('.btn-small{font-size:0.75rem}'));
    assert.ok(!cssContent.includes('.unused-rule'));
  });

  it('preserves dynamic classes overriding stale obfuscated names in existing css map', async () => {
    const dcPath = path.join(tmpDir, 'dc-stale');
    const storageFramework = path.join(tmpDir, 'storage-stale');
    const coreDir = path.join(tmpDir, 'core-stale');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-stale.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.btn-large{font-size:1.5rem}.btn-small{font-size:0.75rem}',
      'utf8'
    );

    await fs.writeFile(mapPath, JSON.stringify({ 'btn-large': 'c14', 'btn-small': 'c15' }), 'utf8');
    await fs.writeFile(path.join(dcPath, 'index.dc'), '<button class="btn-${size}">click</button>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const cssContent = await fs.readFile(outputPath, 'utf8');
    assert.ok(cssContent.includes('.btn-large{font-size:1.5rem}'), 'must preserve un-obfuscated .btn-large');
    assert.ok(cssContent.includes('.btn-small{font-size:0.75rem}'), 'must preserve un-obfuscated .btn-small');
    assert.ok(!cssContent.includes('.c14'), 'must override stale obfuscated selector .c14');
  });

  it('preserves responsive dynamic classes without polluting other breakpoints', async () => {
    const dcPath = path.join(tmpDir, 'dc-responsive');
    const storageFramework = path.join(tmpDir, 'storage-responsive');
    const coreDir = path.join(tmpDir, 'core-responsive');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-responsive.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.btn-large{font-size:1.5rem}.btn-small{font-size:0.75rem}',
      'utf8'
    );

    await fs.writeFile(path.join(dcPath, 'index.dc'), '<button class="md:btn-${size}">click</button>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const cssContent = await fs.readFile(outputPath, 'utf8');
    assert.ok(cssContent.includes('.md\\:btn-large{font-size:1.5rem}'), 'must retain md:btn-large');
    assert.ok(cssContent.includes('.md\\:btn-small{font-size:0.75rem}'), 'must retain md:btn-small');
    assert.ok(!cssContent.includes('.sm\\:btn-large'), 'must not emit sm:btn-large');
    assert.ok(!cssContent.includes('.lg\\:btn-large'), 'must not emit lg:btn-large');
  });

  it('skips preserved classes when calculating obfIndex from existing map', async () => {
    const dcPath = path.join(tmpDir, 'dc-obf');
    const storageFramework = path.join(tmpDir, 'storage-obf');
    const coreDir = path.join(tmpDir, 'core-obf');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-obf.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.relative{position:relative}.m-2{margin:0.5rem}',
      'utf8'
    );

    await fs.writeFile(mapPath, JSON.stringify({ relative: 'relative' }), 'utf8');
    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div class="m-2"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const map = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    assert.equal(map['m-2'], 'a');
  });

  it('preserves exact safelisted class without treating it as a prefix', async () => {
    const dcPath = path.join(tmpDir, 'dc-exact-safelist');
    const storageFramework = path.join(tmpDir, 'storage-exact-safelist');
    const coreDir = path.join(tmpDir, 'core-exact-safelist');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-exact-safelist.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.card{border-radius:8px}.card-header{font-weight:bold}.card-body{padding:16px}',
      'utf8'
    );

    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div>hello</div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      safelist: ['card'],
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const cssContent = await fs.readFile(outputPath, 'utf8');
    assert.ok(cssContent.includes('.card{border-radius:8px}'), 'must preserve exact safelisted .card');
    assert.ok(!cssContent.includes('.card-header'), 'must not preserve .card-header when only card is safelisted');
    assert.ok(!cssContent.includes('.card-body'), 'must not preserve .card-body when only card is safelisted');
  });

  it('preserves wildcard safelisted classes with prefix and preserves responsive variants', async () => {
    const dcPath = path.join(tmpDir, 'dc-wildcard-safelist');
    const storageFramework = path.join(tmpDir, 'storage-wildcard-safelist');
    const coreDir = path.join(tmpDir, 'core-wildcard-safelist');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-wildcard-safelist.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.btn-large{font-size:1.5rem}.btn-small{font-size:0.75rem}.other-rule{display:none}',
      'utf8'
    );

    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div>hello</div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      safelist: ['btn-*'],
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const cssContent = await fs.readFile(outputPath, 'utf8');
    assert.ok(cssContent.includes('.btn-large{font-size:1.5rem}'), 'must preserve .btn-large via wildcard');
    assert.ok(cssContent.includes('.btn-small{font-size:0.75rem}'), 'must preserve .btn-small via wildcard');
    assert.ok(cssContent.includes('.md\\:btn-large{font-size:1.5rem}'), 'must preserve responsive md:btn-large via wildcard');
    assert.ok(!cssContent.includes('.other-rule'), 'must strip non safelisted rules');
  });

  it('rewrites string literals inside template directives and handles quote boundaries', async () => {
    const dcPath = path.join(tmpDir, 'directives');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.d');
    await fs.writeFile(template, '<div class="flex {{ active ? \'btn-primary\' : \'btn-secondary\' }} {{ format(\'}}\') }}"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex': 'a',
      'btn-primary': 'ab',
      'btn-secondary': 'ac',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.equal(result, '<div class="a {{ active ? \'ab\' : \'ac\' }} {{ format(\'}}\') }}"></div>');
  });

  it('rewrites classes inside raw view template directives without mangling expressions', async () => {
    const dcPath = path.join(tmpDir, 'raw-directives');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'test.d');
    await fs.writeFile(template, '<div class="flex {!! active ? \'btn-primary\' : \'btn-secondary\' !!}"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
    });

    await updateFilesWithClassMap(optimizer, {
      'flex': 'a',
      'btn-primary': 'ab',
      'btn-secondary': 'ac',
    });

    const result = await fs.readFile(template, 'utf8');
    assert.equal(result, '<div class="a {!! active ? \'ab\' : \'ac\' !!}"></div>');
  });

  it('does not generate obfuscated names that collide with existing utility classes', async () => {
    const dcPath = path.join(tmpDir, 'dc-collision');
    const storageFramework = path.join(tmpDir, 'storage-collision');
    const coreDir = path.join(tmpDir, 'core-collision');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-collision.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.a{color:red}.custom-target{color:blue}',
      'utf8'
    );

    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div class="custom-target"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const classMap = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    assert.notEqual(classMap['custom-target'], 'a');
  });

  it('does not generate obfuscated names colliding with component classes using pseudo selectors', async () => {
    const dcPath = path.join(tmpDir, 'dc-pseudo');
    const storageFramework = path.join(tmpDir, 'storage-pseudo');
    const coreDir = path.join(tmpDir, 'core-pseudo');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-pseudo.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    const compDir = path.join(coreDir, 'components');
    await fs.mkdir(compDir, { recursive: true });
    await fs.writeFile(path.join(compDir, 'hover.css'), '.a:hover{opacity:0.8}', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.custom-btn{color:blue}',
      'utf8'
    );

    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div class="custom-btn"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      publicDir: null,
      coreCssDir: coreDir,
      userComponentsDir: null,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const classMap = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    assert.notEqual(classMap['custom-btn'], 'a');
  });

  it('generates responsive utility variants when optimize is false', async () => {
    const dcPath = path.join(tmpDir, 'dc-no-opt');
    const storageFramework = path.join(tmpDir, 'storage-no-opt');
    const coreDir = path.join(tmpDir, 'core-no-opt');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const outputPath = path.join(tmpDir, 'out-no-opt.css');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.flex{display:flex}.hidden{display:none}',
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      coreCssDir: coreDir,
      outputPath,
      optimize: false,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const outputCss = await fs.readFile(outputPath, 'utf8');
    assert.ok(outputCss.includes('.md\\:flex{display:flex}'));
    assert.ok(outputCss.includes('.lg\\:hidden{display:none}'));
    assert.ok(outputCss.includes('@media (min-width:768px)'));
  });

  it('preserves keyframes blocks in utility css when optimizing', async () => {
    const dcPath = path.join(tmpDir, 'dc-keyframes');
    const storageFramework = path.join(tmpDir, 'storage-keyframes');
    const coreDir = path.join(tmpDir, 'core-keyframes');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(storageFramework, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } } .animate-spin { animation: spin 1s linear infinite; }',
      'utf8'
    );
    await fs.writeFile(path.join(dcPath, 'index.dc'), '<div class="animate-spin"></div>', 'utf8');

    const mapPath = path.join(storageFramework, 'css-map.json');
    const outputPath = path.join(tmpDir, 'out-keyframes.css');

    const optimizer = new CssOptimizer({
      dcPath,
      coreCssDir: coreDir,
      outputPath,
      mapPath,
      optimize: true,
      appKey: 'test-key',
    });

    await optimizer.optimize();

    const outputCss = await fs.readFile(outputPath, 'utf8');
    assert.ok(outputCss.includes('@keyframes spin'));
    assert.ok(outputCss.includes('rotate(0deg)'));
    assert.ok(outputCss.includes('rotate(360deg)'));
  });

  it('preserves escaped quotes inside class expressions during replacement', async () => {
    const dcPath = path.join(tmpDir, 'escaped-quotes');
    await fs.mkdir(dcPath, { recursive: true });

    const template = path.join(dcPath, 'escaped.dc');
    await fs.writeFile(
      template,
      '<div class="btn {{ isActive ? \'it\\\'s-ok active\' : \'inactive\' }}"></div>',
      'utf8'
    );

    const optimizer = new CssOptimizer({
      dcPath,
      jsPath: null,
      outputPath: path.join(tmpDir, 'out.css'),
      utilsCssPath: path.join(tmpDir, 'u.css')
    });

    await updateFilesWithClassMap(optimizer, {
      btn: 'a',
      active: 'b',
      inactive: 'c'
    });

    const rewritten = await fs.readFile(template, 'utf8');
    assert.ok(rewritten.includes('it\\\'s-ok'));
    assert.ok(rewritten.includes(' b'));
    assert.ok(rewritten.includes('c'));
  });

  it('preserves spaces in strings and units in calc expressions during css minification', async () => {
    const dcPath = path.join(tmpDir, 'calc-dc');
    const coreDir = path.join(tmpDir, 'core-min');
    await fs.mkdir(dcPath, { recursive: true });
    await fs.mkdir(coreDir, { recursive: true });

    const template = path.join(dcPath, 'test.dc');
    await fs.writeFile(template, '<div class="banner"></div>', 'utf8');

    await fs.writeFile(path.join(coreDir, 'dstrn.css'), '', 'utf8');
    await fs.writeFile(path.join(coreDir, 'dstrn-icons.css'), '', 'utf8');
    await fs.writeFile(
      path.join(coreDir, 'dstrn-utils.css'),
      '.banner { content: "hello : world"; width: calc(100% - 0px); }',
      'utf8'
    );

    const outputPath = path.join(tmpDir, 'minified.css');
    const optimizer = new CssOptimizer({
      dcPath,
      coreCssDir: coreDir,
      outputPath,
      optimize: false,
      appKey: 'test-key'
    });

    await optimizer.optimize();

    const outputCss = await fs.readFile(outputPath, 'utf8');
    assert.ok(outputCss.includes('"hello : world"'));
    assert.ok(outputCss.includes('calc(100% - 0px)'));
    assert.ok(outputCss.includes('.banner{content:"hello : world";width:calc(100% - 0px)}'), 'rule must be minified');
  });

  it('rewrites getElementsByClassName literals during optimize', async () => {
    const viewsDir = path.join(tmpDir, 'views-gbcn');
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'a.dc'), `<div class="m-05"></div><script>document.getElementsByClassName('m-05');</script>`, 'utf8');
    const optimizer = new CssOptimizer({
      dcPath: viewsDir,
      coreCssDir: path.join(__dirname, '..', 'core', 'css'),
      outputPath: path.join(tmpDir, 'out.css'),
      storagePublicDir: null,
      jsPath: null,
      publicDir: null,
      mapPath: path.join(tmpDir, 'css-map.json'),
      optimize: true,
      appKey: 'test-key'
    });
    await optimizer.optimize();
    const classMap = JSON.parse(await fs.readFile(path.join(tmpDir, 'css-map.json'), 'utf8'));
    assert.ok(classMap['m-05'], 'm-05 must be in the class map');
    const dcText = await fs.readFile(path.join(viewsDir, 'a.dc'), 'utf8');
    assert.ok(dcText.includes(`getElementsByClassName('${classMap['m-05']}')`), dcText);
  });
});