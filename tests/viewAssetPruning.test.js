/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { minifyCss, pruneCssClassRules, responsiveVariantUsed } from '../core/views/CssText.js';
import AssetCompiler from '../core/views/AssetCompiler.js';
import CssOptimizer from '../core/views/CssOptimizer.js';
import CacheBuster, { statCache } from '../core/views/CacheBuster.js';
import ViewEngine from '../core/views/ViewEngine.js';
import Config from '../core/support/Config.js';
import { cleanupTranslationWatchers } from '../core/support/Helpers.js';
import { setupDomEnvironment, mountComponent } from './_dom.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('css minify', () => {
  it('keeps the descendant combinator before a pseudo class', () => {
    assert.equal(minifyCss('.a :hover { color: red; }'), '.a :hover{color:red}');
    assert.equal(minifyCss('.a { .b :hover { color: red; } }'), '.a{.b :hover{color:red}}');
    assert.equal(minifyCss('[data-x="y"] :focus { color: blue; }'), '[data-x="y"] :focus{color:blue}');
  });

  it('keeps compound pseudo selectors and declaration spacing tight', () => {
    assert.equal(minifyCss('a:hover { color: red; }'), 'a:hover{color:red}');
    assert.equal(minifyCss('.a { color : red ; }'), '.a{color:red}');
    assert.equal(minifyCss('.a > :is(.b) { color: red; }'), '.a >:is(.b){color:red}');
  });

  it('does not rewrite zero units inside string literals', () => {
    const out = minifyCss('.a { content: "0px .0 keep 0.50"; margin: 0px; padding: 0em; }');
    assert.ok(out.includes('content:"0px .0 keep 0.50"'), out);
    assert.ok(out.includes('margin:0'), out);
    assert.ok(out.includes('padding:0'), out);
    assert.equal(minifyCss(".a { content: ' 0rem x'; }"), ".a{content:' 0rem x'}");
  });

  it('still strips zero units and handles media queries and math', () => {
    assert.equal(minifyCss('@media (min-width: 768px) { .foo { color: red; } }'), '@media (min-width:768px){.foo{color:red}}');
    assert.equal(minifyCss('.box { width: calc(100% - calc(10px + (2 * 5px))); }'), '.box{width:calc(100% - calc(10px + (2 * 5px)))}');
    assert.equal(minifyCss('.a { color: hsl(120, 0%, 50%); }'), '.a{color:hsl(120,0%,50%)}');
  });

  it('prunes css class rules by predicate while keeping at rules and base selectors', () => {
    const css = '@font-face { font-family: x; } i[class^="dstrn-"] { display: flex; } .dstrn-add:before { content: "a"; } .dstrn-crown:before, .dstrn-add:after { content: "b"; } @media (min-width: 10px) { .dstrn-crown { color: red; } }';
    const out = pruneCssClassRules(css, (cls) => cls === 'dstrn-add');
    assert.ok(out.includes('@font-face'), out);
    assert.ok(out.includes('i[class^="dstrn-"]'), out);
    assert.ok(out.includes('.dstrn-add:before'), out);
    assert.ok(out.includes('.dstrn-add:after'), out);
    assert.ok(!out.includes('.dstrn-crown:before'), out);
  });

  it('prune does not split selectors on commas inside comments', () => {
    const css = '/* icons, glyphs */ .dstrn-crown:before { content: "b"; } .dstrn-add:before { content: "a"; }';
    const out = pruneCssClassRules(css, (cls) => cls === 'dstrn-add');
    assert.ok(!out.includes('dstrn-crown'), out);
    assert.ok(minifyCss(out).includes('.dstrn-add:before'), minifyCss(out));
  });

  it('prune does not split selectors on commas inside slash-star comments', () => {
    const css = '/*// icons, glyphs */ .dstrn-crown:before { content: "b"; } .dstrn-add:before { content: "a"; }';
    const out = pruneCssClassRules(css, (cls) => cls === 'dstrn-add');
    assert.ok(!out.includes('dstrn-crown'), out);
    assert.ok(minifyCss(out).includes('.dstrn-add:before'), minifyCss(out));
  });

  it('prune keeps selectors whose only classes are negated with :not', () => {
    const css = 'div:not(.dstrn-crown) { color: red; } div:NOT(.dstrn-crown) { color: blue; } div:-moz-not(.dstrn-crown) { color: green; } .dstrn-add:before { content: "a"; }';
    const out = pruneCssClassRules(css, (cls) => cls === 'dstrn-add');
    assert.ok(out.includes('div:not(.dstrn-crown)'), out);
    assert.ok(out.includes('div:NOT(.dstrn-crown)'), out);
    assert.ok(out.includes('div:-moz-not(.dstrn-crown)'), out);
    assert.ok(out.includes('.dstrn-add:before'), out);
  });

  it('prune still closes empty comments', () => {
    const css = '/**/ .dstrn-crown:before { content: "b"; } .dstrn-add:before { content: "a"; }';
    const out = pruneCssClassRules(css, (cls) => cls === 'dstrn-add');
    assert.ok(!out.includes('dstrn-crown'), out);
    assert.ok(out.includes('.dstrn-add:before'), out);
  });

  it('prune keeps a compound selector when any of its classes is used', () => {
    const css = '.parent .dstrn-add:before { content: "a"; } .other .dstrn-crown:before { content: "b"; }';
    const out = pruneCssClassRules(css, (cls) => cls === 'dstrn-add');
    assert.ok(out.includes('.parent .dstrn-add:before'), out);
    assert.ok(!out.includes('dstrn-crown'), out);
  });

  it('prune handles escaped backslashes before closing quotes', () => {
    const css = '.dstrn-crown { content: "\\\\"; } .dstrn-add { content: "a"; }';
    const out = pruneCssClassRules(css, (cls) => cls === 'dstrn-add');
    assert.ok(!out.includes('dstrn-crown'), out);
    assert.ok(out.includes('.dstrn-add'), out);

    const css2 = '.dstrn-add { content: "\\\\"; } .dstrn-crown { content: "b"; }';
    const out2 = pruneCssClassRules(css2, (cls) => cls === 'dstrn-add');
    assert.ok(out2.includes('.dstrn-add'), out2);
    assert.ok(!out2.includes('dstrn-crown'), out2);
  });
});

describe('responsive gating', () => {
  it('matches truncated scan tokens for slash utilities and full bare names for colon utilities', () => {
    const used = new Set(['sm:w-1', 'sm:hover:bg-white']);
    assert.equal(responsiveVariantUsed('w-1/2', 'w-1', 'sm', used, new Set(), []), true);
    assert.equal(responsiveVariantUsed('hover:w-1/2', 'hover', 'sm', new Set(['sm:hover:w-1']), new Set(), []), true);
    assert.equal(responsiveVariantUsed('hover:w-[10px]', 'hover', 'sm', new Set(['sm:hover:w-']), new Set(), []), true);
    assert.equal(responsiveVariantUsed('hover:bg-white', 'hover', 'sm', used, new Set(), []), true);
    assert.equal(responsiveVariantUsed('flex', 'flex', 'lg', used, new Set(), []), false);
    assert.equal(responsiveVariantUsed('flex', 'flex', 'sm', used, new Set(), ['flex']), true);
    assert.equal(responsiveVariantUsed(null, 'divide-y', 'sm', new Set(['sm:divide-y']), new Set(), []), true);
  });
});

describe('url warning', () => {
  let tmpDir;
  let viewsDir;
  let coreErrorsDir;
  let langDir;
  const originalAppConfig = Config.get('app');

  beforeEach(async () => {
    tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'dfw-fixviews-'));
    viewsDir = path.join(tmpDir, 'views');
    coreErrorsDir = path.join(tmpDir, 'core-errors');
    langDir = path.join(tmpDir, 'lang');
    await fsPromises.mkdir(viewsDir, { recursive: true });
    await fsPromises.mkdir(coreErrorsDir, { recursive: true });
    await fsPromises.mkdir(path.join(langDir, 'en'), { recursive: true });
    await fsPromises.writeFile(path.join(coreErrorsDir, '404.d'), 'CORE404', 'utf8');
    await fsPromises.writeFile(path.join(langDir, 'en', 'messages.json'), JSON.stringify({ hello: 'hi' }), 'utf8');
    Config.register('app', { env: 'production', shield: false, locale: 'en', langPath: langDir, key: 'test-app-key-minimum-32-chars!!' });
  });

  afterEach(async () => {
    await cleanupTranslationWatchers();
    if (originalAppConfig) Config.register('app', originalAppConfig);
    await fsPromises.rm(tmpDir, { recursive: true, force: true });
  });

  async function writeView(name, content) {
    await fsPromises.writeFile(path.join(viewsDir, name + '.d'), content, 'utf8');
  }

  it('does not warn for escaped output or translations in quoted url attributes', async () => {
    const warnings = [];
    const logger = { warn: (m) => warnings.push(m), error: () => {}, info: () => {}, debug: () => {} };
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', coreErrorsPath: coreErrorsDir, logger });
    await writeView('urlplain', '<a href="{{ u }}">x</a><img src="{{ u }}">');
    await writeView('urltrans', `<a href="@t('messages.hello')">x</a>`);
    await writeView('quotedtitle', '<p title="{{ v }}">{{ v }}</p>');
    assert.equal(await engine.render('urlplain', { u: '/x.png' }), '<a href="/x.png">x</a><img src="/x.png">');
    await engine.render('urltrans', {});
    await engine.render('quotedtitle', { v: 'x' });
    assert.equal(warnings.filter(w => w.includes('urlplain') || w.includes('urltrans') || w.includes('quotedtitle')).length, 0, warnings.join('\n'));
    assert.ok(!warnings.some(w => w.includes('url attribute')), warnings.join('\n'));
  });

  it('does not warn for handler and unquoted contexts', async () => {
    const warnings = [];
    const logger = { warn: (m) => warnings.push(m), error: () => {}, info: () => {}, debug: () => {} };
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', coreErrorsPath: coreErrorsDir, logger });
    await writeView('handlercase', '<button onclick="f(\'{{ v }}\')">x</button>');
    await writeView('unquotedcase', '<div id={{ v }}>x</div>');
    await engine.render('handlercase', { v: 'x' });
    await engine.render('unquotedcase', { v: 'x' });
    assert.equal(warnings.length, 0, warnings.join('\n'));
  });
});

describe('asset pruning', () => {
  const originalAppConfig = Config.get('app');
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-fixassets-'));
  });

  afterEach(() => {
    if (originalAppConfig) Config.register('app', originalAppConfig);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('optimizer prunes unused icon rules but keeps used icons and font faces', async () => {
    const viewsDir = path.join(tmpDir, 'views');
    fs.mkdirSync(viewsDir, { recursive: true });
    fs.writeFileSync(path.join(viewsDir, 'a.dc'), '<i class="dstrn-add"></i><div class="m-05"></div>', 'utf8');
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
    const res = await optimizer.optimize();
    assert.ok(res.usedClassCount > 0);
    const css = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(css.includes('@font-face'), 'font face rules must survive icon pruning');
    assert.ok(css.includes('dstrn-add'), 'used icon must be kept');
    assert.ok(!css.includes('dstrn-crown'), 'unused icon must be pruned');
  });

  it('optimizer keeps icons referenced only from public css', async () => {
    const viewsDir = path.join(tmpDir, 'views');
    const publicDir = path.join(tmpDir, 'public');
    fs.mkdirSync(viewsDir, { recursive: true });
    fs.mkdirSync(path.join(publicDir, 'css'), { recursive: true });
    fs.writeFileSync(path.join(viewsDir, 'a.dc'), '<div class="m-05"></div>', 'utf8');
    fs.writeFileSync(path.join(publicDir, 'css', 'custom.css'), '.dstrn-crown { color: red; }', 'utf8');
    const optimizer = new CssOptimizer({
      dcPath: viewsDir,
      coreCssDir: path.join(__dirname, '..', 'core', 'css'),
      outputPath: path.join(tmpDir, 'out.css'),
      storagePublicDir: null,
      jsPath: null,
      publicDir,
      mapPath: path.join(tmpDir, 'css-map.json'),
      optimize: true,
      appKey: 'test-key'
    });
    await optimizer.optimize();
    const css = fs.readFileSync(path.join(tmpDir, 'out.css'), 'utf8');
    assert.ok(css.includes('dstrn-crown'), 'icon referenced from public css must be kept by the optimizer');
    assert.equal(fs.readFileSync(path.join(publicDir, 'css', 'custom.css'), 'utf8'), '.dstrn-crown { color: red; }', 'public css must not be rewritten');
  });

  it('compileCss prunes unused icons despite the bare dstrn- token in scanned core sources and still prunes responsive variants', () => {
    Config.register('app', { env: 'production', debug: false });
    fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'views', 'a.d'), '<i class="dstrn-add"></i><div class="md:flex"></div>', 'utf8');
    const res = AssetCompiler.compileCss(tmpDir);
    assert.strictEqual(res.success, true);
    const css = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(css.includes('dstrn-add'), 'used icon must be kept');
    assert.ok(!css.includes('dstrn-crown'), 'internal validator regex bare token must not keep all icons');
    assert.ok(css.includes('md\\:flex'), 'used responsive variant must be kept');
    assert.ok(!css.includes('sm\\:flex'), 'unused responsive variant must be pruned');
  });

  it('compileCss keeps used responsive variants of escaped colon classes in production', () => {
    Config.register('app', { env: 'production', debug: false });
    fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'views', 'a.d'), '<div class="sm:hover:bg-white"></div>', 'utf8');
    const res = AssetCompiler.compileCss(tmpDir);
    assert.strictEqual(res.success, true);
    const css = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(css.includes('sm\\:hover\\:bg-white:hover'), 'used sm:hover:bg-white variant must be kept');
    assert.ok(!css.includes('md\\:hover\\:bg-white'), 'unused responsive variant must be pruned');
    assert.ok(!/@media \(min-width:\d+px\)\{\}/.test(css), 'empty responsive blocks must be omitted');
  });

  it('compileCss keeps the full stylesheet in local mode', () => {
    Config.register('app', { env: 'local', debug: false });
    const res = AssetCompiler.compileCss(tmpDir);
    assert.strictEqual(res.success, true);
    const css = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(css.includes('dstrn-crown'), 'local mode must ship all icons');
    assert.ok(css.includes('sm\\:flex'), 'local mode must ship all responsive variants');
  });

  it('compileJs prunes unused core components in production when views exist', async () => {
    Config.register('app', { env: 'production', debug: false });
    fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'views', 'a.d'), '<d-checkbox></d-checkbox>', 'utf8');
    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true, res.error ? res.error.message : '');
    const bundled = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(bundled.includes('d-checkbox'), 'used component must be bundled');
    assert.ok(!bundled.includes('d-calendar'), 'unused component must be pruned');
    assert.ok(!bundled.includes('d-virtual-list'), 'unused component must be pruned');
  });

  it('compileCss scans public css for responsive usage in production', () => {
    Config.register('app', { env: 'production', debug: false });
    fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'public', 'css'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'views', 'a.d'), '<div class="md:flex"></div>', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'public', 'css', 'custom.css'), '.x { content: "lg:d-grid"; }', 'utf8');
    const res = AssetCompiler.compileCss(tmpDir);
    assert.strictEqual(res.success, true);
    const css = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(css.includes('lg\\:d-grid'), 'responsive variant referenced only from public css must be kept');
    assert.ok(!css.includes('sm\\:d-grid'), 'unused responsive variant must be pruned');
  });

  it('optimizer keeps all icons when a scanned script contains the bare dstrn- prefix', async () => {
    const viewsDir = path.join(tmpDir, 'views');
    const publicDir = path.join(tmpDir, 'public');
    fs.mkdirSync(viewsDir, { recursive: true });
    fs.mkdirSync(path.join(publicDir, 'js'), { recursive: true });
    fs.writeFileSync(path.join(viewsDir, 'a.dc'), '<div class="m-05"></div>', 'utf8');
    fs.writeFileSync(path.join(publicDir, 'js', 'dyn.js'), "icon.className = 'dstrn-' + name;", 'utf8');
    const optimizer = new CssOptimizer({
      dcPath: viewsDir,
      coreCssDir: path.join(__dirname, '..', 'core', 'css'),
      outputPath: path.join(tmpDir, 'out.css'),
      storagePublicDir: null,
      jsPath: null,
      publicDir,
      mapPath: path.join(tmpDir, 'css-map.json'),
      optimize: true,
      appKey: 'test-key'
    });
    await optimizer.optimize();
    const css = fs.readFileSync(path.join(tmpDir, 'out.css'), 'utf8');
    assert.ok(css.includes('dstrn-crown'), 'bare dstrn- prefix must keep all icons');
    assert.ok(css.includes('dstrn-add'), 'bare dstrn- prefix must keep all icons');
  });

  it('compileJs keeps all components when a template literal builds tag names dynamically', async () => {
    Config.register('app', { env: 'production', debug: false });
    fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'public', 'js'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'views', 'a.d'), '<d-checkbox></d-checkbox>', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'public', 'js', 'dyn.js'), 'document.createElement(`d-${kind}`);', 'utf8');
    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true, res.error ? res.error.message : '');
    const bundled = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(bundled.includes('d-calendar'), 'dynamic tag construction must fall back to keeping all components');
  });

  it('compileJs keeps all core components in local mode', async () => {
    Config.register('app', { env: 'local', debug: false });
    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true, res.error ? res.error.message : '');
    const bundled = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(bundled.includes('d-calendar'), 'local mode must bundle all components');
    assert.ok(bundled.includes('d-virtual-list'), 'local mode must bundle all components');
  });

  it('production bundle keeps components referenced only from server js', async () => {
    Config.register('app', { env: 'production', debug: false });
    fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'controllers'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'views', 'a.d'), '<d-checkbox></d-checkbox>', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'controllers', 'HomeController.js'), "const markup = '<d-calendar></d-calendar>';", 'utf8');
    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true, res.error ? res.error.message : '');
    const bundled = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(bundled.includes('d-calendar'), 'server referenced component must be bundled');
    assert.ok(bundled.includes('d-checkbox'), 'view referenced component must be bundled');
  });

  it('pruneComponents config disables production component pruning', async () => {
    Config.register('app', { env: 'production', debug: false, pruneComponents: false });
    fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'views', 'a.d'), '<d-checkbox></d-checkbox>', 'utf8');
    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true, res.error ? res.error.message : '');
    const bundled = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(bundled.includes('d-calendar'), 'pruning disabled must bundle every component');
  });

  it('icon pruning works through the real bundle path with the validator regex present', async () => {
    const viewsDir = path.join(tmpDir, 'views');
    fs.mkdirSync(viewsDir, { recursive: true });
    fs.writeFileSync(path.join(viewsDir, 'a.dc'), '<i class="dstrn-add"></i><div class="m-05"></div>', 'utf8');
    const bundlePath = path.join(tmpDir, 'dstrn.js');
    fs.writeFileSync(bundlePath, "if (/^dstrn-[a-z0-9-]+$/i.test(sep)) { icon.className = sep; }", 'utf8');
    const optimizer = new CssOptimizer({
      dcPath: viewsDir,
      coreCssDir: path.join(__dirname, '..', 'core', 'css'),
      outputPath: path.join(tmpDir, 'out.css'),
      storagePublicDir: null,
      jsPath: bundlePath,
      publicDir: null,
      mapPath: path.join(tmpDir, 'css-map.json'),
      optimize: true,
      appKey: 'test-key'
    });
    const res = await optimizer.optimize();
    const css = fs.readFileSync(res.outputPath, 'utf8');
    assert.ok(css.includes('dstrn-add'), 'used icon must be kept');
    assert.ok(!css.includes('dstrn-crown'), 'validator regex token must not keep every icon');
    assert.ok(css.includes('@font-face'), 'font face rules must survive icon pruning');
  });
});

describe('cachebuster caps', () => {
  it('lru caps the stat and hot maps', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-fixcache-'));
    const savedStats = new Map(statCache);
    const savedHot = new Map(CacheBuster.hotMap);
    const savedHotModule = CacheBuster.hotMap;
    try {
      const total = 1005;
      for (let k = 0; k < total; k++) {
        fs.writeFileSync(path.join(tmpDir, `dep${k}.js`), `export const v${k} = ${k};\n`, 'utf8');
        fs.writeFileSync(path.join(tmpDir, `main${k}.js`), `import { v${k} } from './dep${k}.js';\nexport const mine = v${k};\n`, 'utf8');
      }
      await CacheBuster.importWithMtimes(path.join(tmpDir, 'main0.js'), { projectRoot: tmpDir });
      for (let k = 1; k < 1000; k++) {
        await CacheBuster.importWithMtimes(path.join(tmpDir, `main${k}.js`), { projectRoot: tmpDir });
      }
      await CacheBuster.importWithMtimes(path.join(tmpDir, 'main0.js'), { projectRoot: tmpDir, reload: true });
      for (let k = 1000; k < total; k++) {
        await CacheBuster.importWithMtimes(path.join(tmpDir, `main${k}.js`), { projectRoot: tmpDir });
      }
      assert.ok(statCache.size <= 1000, `stat cache size ${statCache.size}`);
      assert.ok(CacheBuster.hotMap.size <= 1000, `hot map size ${CacheBuster.hotMap.size}`);
      assert.ok(statCache.has(path.join(tmpDir, 'dep0.js')), 'recently used stat entry must survive eviction');
      assert.ok(!statCache.has(path.join(tmpDir, 'dep1.js')), 'least recent stat entry must be evicted first');
      assert.strictEqual(CacheBuster.hotMap, savedHotModule);
    } finally {
      statCache.clear();
      for (const [k, v] of savedStats) statCache.set(k, v);
      CacheBuster.hotMap.clear();
      for (const [k, v] of savedHot) CacheBuster.hotMap.set(k, v);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('frontend runtime', () => {
  let teardownDom;

  beforeEach(() => {
    teardownDom = setupDomEnvironment();
  });

  afterEach(() => {
    if (teardownDom) teardownDom();
  });

  it('dVirtualList setup runs once per mount cycle', async () => {
    const dComponentCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dComponent.js'), 'utf8');
    const dVirtualListCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dVirtualList.js'), 'utf8');
    new Function(dComponentCode + '\nglobalThis.dComponent = dComponent;')();
    new Function(dVirtualListCode)();
    const Ctor = customElements.get('d-virtual-list');
    assert.ok(Ctor);
    const list = new Ctor();
    let observerSetups = 0;
    const originalSetupObserver = list.setupObserver.bind(list);
    list.setupObserver = () => {
      observerSetups++;
      return originalSetupObserver();
    };
    const item = document.createElement('div');
    item.textContent = 'item';
    list.appendChild(item);
    await mountComponent(list);
    const afterMount = observerSetups;
    assert.ok(afterMount >= 1, 'mount must set up the observer');
    list.setup();
    list.setup();
    assert.equal(observerSetups, afterMount, 'repeat setup within one mount cycle must be a no-op');
    list.destroy();
    list.setup();
    assert.ok(observerSetups > afterMount, 'setup must run again after destroy');
    list.destroy();
  });

  it('socket offline queue coalesces by event and target and stays capped', () => {
    globalThis.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    if (globalThis.window && !globalThis.window.location) {
      globalThis.window.location = { href: 'http://localhost/', protocol: 'http:', host: 'localhost' };
    }
    const sent = [];
    let socketInstance = null;
    globalThis.WebSocket = class {
      constructor() {
        this.readyState = 0;
        socketInstance = this;
      }
      send(payload) {
        sent.push(payload);
      }
      close() {}
    };
    if (globalThis.window) globalThis.window.WebSocket = globalThis.WebSocket;
    const dstrnCode = fs.readFileSync(path.join(__dirname, '../core/js/dstrn.js'), 'utf8');
    new Function(dstrnCode)();
    const Socket = globalThis.window.Socket;
    assert.ok(Socket && typeof Socket.emit === 'function', 'socket must be initialized');
    Socket.emit('coalesce-me', { n: 1 });
    Socket.emit('coalesce-me', { n: 2 });
    Socket.emit('coalesce-me', { n: 3 }, '#target-a');
    Socket.emit('coalesce-me', { n: 4 }, '#target-a');
    assert.ok(socketInstance, 'first offline emit must start a connection');
    socketInstance.readyState = 1;
    socketInstance.onopen();
    const flushed = sent.map(p => JSON.parse(p));
    const plain = flushed.filter(p => p.event === 'coalesce-me' && !p.target);
    const targeted = flushed.filter(p => p.event === 'coalesce-me' && p.target === '#target-a');
    assert.equal(plain.length, 1, 'same event and target must coalesce to one queued message');
    assert.equal(plain[0].data.n, 2, 'coalesced message must carry the latest data');
    assert.equal(targeted.length, 1);
    assert.equal(targeted[0].data.n, 4);

    sent.length = 0;
    socketInstance.readyState = 0;
    for (let k = 0; k < 130; k++) Socket.emit('burst-' + k, { k });
    socketInstance.readyState = 1;
    socketInstance.onopen();
    const burst = sent.map(p => JSON.parse(p)).filter(p => p.event.startsWith('burst-'));
    assert.ok(burst.length <= 100, `offline queue must stay capped, flushed ${burst.length}`);
    assert.ok(!burst.some(p => p.event === 'burst-0'), 'oldest messages must be dropped first');
    assert.ok(burst.some(p => p.event === 'burst-129'), 'newest messages must be kept');
  });
});
