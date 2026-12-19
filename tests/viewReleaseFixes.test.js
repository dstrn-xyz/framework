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
import ViewEngine from '../core/views/ViewEngine.js';
import ViewCompiler, { SYM_COMPILE_VIEW_TO_CODE } from '../core/views/ViewCompiler.js';
import { buildStaticHead } from '../core/views/ViewRuntime.js';
import Config from '../core/support/Config.js';
import { cleanupTranslationWatchers } from '../core/support/Helpers.js';
import * as HelpersModule from '../core/support/Helpers.js';
import * as PackageRoot from '../core/Exports.js';
import { safeUrl } from '../core/support/Escape.js';
import Request from '../core/http/Request.js';
import RequestContext from '../core/http/RequestContext.js';

describe('view release fixes', () => {
  let tmpDir;
  let viewsDir;
  let coreErrorsDir;
  let langDir;
  let dcDir;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-viewfixes-'));
    viewsDir = path.join(tmpDir, 'views');
    coreErrorsDir = path.join(tmpDir, 'core-errors');
    langDir = path.join(tmpDir, 'lang');
    dcDir = path.join(tmpDir, 'dc');
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.mkdir(coreErrorsDir, { recursive: true });
    await fs.mkdir(path.join(langDir, 'en'), { recursive: true });
    await fs.writeFile(path.join(coreErrorsDir, '404.d'), 'CORE404', 'utf8');
    await fs.writeFile(path.join(langDir, 'en', 'messages.json'), JSON.stringify({ hello: 'hi :name', trusted: '<b>bold</b>' }), 'utf8');
    Config.register('app', { env: 'production', shield: false, locale: 'en', langPath: langDir, key: 'test-app-key-minimum-32-chars!!' });
  });

  afterEach(async () => {
    await cleanupTranslationWatchers();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function writeView(name, content) {
    const filePath = path.join(viewsDir, name.replace(/\./g, path.sep) + '.d');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
    return filePath;
  }

  function makeEngine(env = 'production', logger = null) {
    return new ViewEngine(null, { viewsPath: viewsDir, env, coreErrorsPath: coreErrorsDir, logger });
  }

  it('safeUrl neutralizes script schemes in href output', async () => {
    const engine = makeEngine();
    await writeView('safelink', '<a href="{{ safeUrl(u) }}">x</a>');
    assert.equal(await engine.render('safelink', { u: 'javascript:alert(1)' }), '<a href="#">x</a>');
    assert.equal(await engine.render('safelink', { u: '  java\tscript:alert(1)' }), '<a href="#">x</a>');
    assert.equal(await engine.render('safelink', { u: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' }), '<a href="#">x</a>');
    assert.equal(await engine.render('safelink', { u: 'https://example.com/?a=1&b=2' }), '<a href="https://example.com/?a=1&amp;b=2">x</a>');
    assert.equal(await engine.render('safelink', { u: '/local/path' }), '<a href="/local/path">x</a>');
  });

  it('safeUrl rejects C1 control prefixed script schemes like the client check', async () => {
    assert.equal(safeUrl('\u0081javascript:alert(1)'), '#');
    assert.equal(safeUrl('java\u0081script:alert(1)'), '#');
    assert.equal(safeUrl('\u009fdata:text/html;base64,x'), '#');
    assert.equal(safeUrl('\u0001javascript:alert(1)'), '#');
    assert.equal(safeUrl('https://example.com/path'), 'https://example.com/path');
    const engine = makeEngine();
    await writeView('safelinkc1', '<a href="{{ safeUrl(u) }}">x</a>');
    assert.equal(await engine.render('safelinkc1', { u: '\u0081javascript:alert(1)' }), '<a href="#">x</a>');
  });

  it('attr encodes unquoted attribute breakouts for raw output', async () => {
    const engine = makeEngine();
    await writeView('attrview', '<div id={!! attr(v) !!}>x</div>');
    const html = await engine.render('attrview', { v: 'a onmouseover=alert(2) b`c=d' });
    assert.equal(html, '<div id=a&#32;onmouseover&#61;alert(2)&#32;b&#96;c&#61;d>x</div>');
  });

  it('does not warn on escaped output in url, handler, or unquoted contexts', async () => {
    const warnings = [];
    const logger = { warn: (m) => warnings.push(m), error: () => {}, info: () => {}, debug: () => {} };
    const engine = makeEngine('production', logger);
    await writeView('warnurl', '<a href="{{ u }}">x</a>');
    await writeView('warnunq', '<div id={{ v }}>x</div>');
    await writeView('warnhandler', '<button onclick="f(\'{{ v }}\')">x</button>');
    await writeView('warnok', '<p title="{{ v }}">{{ v }}</p>');
    await writeView('warnsafe', '<a href="{{ safeUrl(u) }}">x</a><div id={{ attr(v) }}>y</div>');
    await writeView('warnspace', '<a href = "{{ u }}">x</a>');
    await writeView('warnspaceunq', '<div id = {{ v }}>x</div>');
    await engine.render('warnurl', { u: '/x' });
    await engine.render('warnunq', { v: 'x' });
    await engine.render('warnhandler', { v: 'x' });
    await engine.render('warnok', { v: 'x' });
    await engine.render('warnsafe', { u: '/x', v: 'x' });
    await engine.render('warnspace', { u: '/x' });
    await engine.render('warnspaceunq', { v: 'x' });
    assert.equal(warnings.length, 0, warnings.join('\n'));
  });

  it('@t escapes fallback and key values while dictionary values stay trusted markup', async () => {
    const engine = makeEngine();
    await writeView('transfallback', `@t('messages.missing', { name: u }, 'hi :name <img src=x>')`);
    const fallbackHtml = await engine.render('transfallback', { u: '<i>x</i>' });
    assert.equal(fallbackHtml, 'hi &lt;i&gt;x&lt;/i&gt; &lt;img src=x&gt;');
    await writeView('transtrusted', `@t('messages.trusted')`);
    assert.equal(await engine.render('transtrusted', {}), '<b>bold</b>');
    await writeView('transkey', `@t('messages.<img>')`);
    assert.equal(await engine.render('transkey', {}), 'messages.&lt;img&gt;');
  });

  it('@t compiles to the sync path and renderSync serves it, async arguments stay async', async () => {
    const engine = makeEngine();
    await writeView('transsync', `@t('messages.hello', { name: u })`);
    assert.equal(await engine.render('transsync', { u: '<b>x</b>' }), 'hi &lt;b&gt;x&lt;/b&gt;');
    const entry = engine.compiledCache.get('transsync');
    assert.ok(entry);
    assert.equal(entry.isAsync, false);
    assert.equal(engine.renderSync('transsync', { u: '<b>x</b>' }), 'hi &lt;b&gt;x&lt;/b&gt;');
  });

  it('@t with async arguments still renders through the async path', async () => {
    const engine = makeEngine();
    await writeView('transasync', `@t('messages.hello', { name: await Promise.resolve(u) })`);
    const html = await engine.render('transasync', { u: 'zed' });
    assert.equal(html, 'hi zed');
  });

  it('@t compiles plain arguments through the internal sync path and async or nested calls through t', async () => {
    const compiler = new ViewCompiler(viewsDir, { env: 'production', coreErrorsPath: coreErrorsDir });
    await writeView('transplain', `@t('messages.hello', { name: u })`);
    const plain = await compiler[SYM_COMPILE_VIEW_TO_CODE]('transplain');
    assert.equal(plain.hasAsync, false);
    assert.ok(plain.body.includes('__translateSync('), plain.body);
    assert.ok(!plain.body.includes('await t('), plain.body);

    await writeView('transawait', `@t('messages.hello', { name: await Promise.resolve(u) })`);
    const awaited = await compiler[SYM_COMPILE_VIEW_TO_CODE]('transawait');
    assert.equal(awaited.hasAsync, true);
    assert.ok(awaited.body.includes('await t('), awaited.body);
    assert.ok(!awaited.body.includes('__translateSync('), awaited.body);

    await writeView('transnested', `@t('messages.hello', { name: t('messages.hello') })`);
    const nested = await compiler[SYM_COMPILE_VIEW_TO_CODE]('transnested');
    assert.equal(nested.hasAsync, true);
    assert.ok(nested.body.includes('await t('), nested.body);
    assert.ok(!nested.body.includes('__translateSync('), nested.body);
  });

  it('no sync translation callable is exposed on helpers, globals, package root, or templates', async () => {
    assert.equal('tSync' in HelpersModule, false);
    assert.equal('tSync' in HelpersModule.default, false);
    assert.equal('translateSync' in HelpersModule.default, false);
    assert.equal('tSync' in PackageRoot, false);
    assert.equal('translateSync' in PackageRoot, false);
    assert.equal('tSync' in globalThis, false);
    assert.equal('translateSync' in globalThis, false);
    assert.equal('SYM_TRANSLATE_SYNC' in globalThis, false);
    const engine = makeEngine();
    await writeView('transscope', '{{ typeof tSync }}');
    assert.equal(await engine.render('transscope', {}), 'undefined');
  });

  it('legacy precompiled bodies calling the old sync name still render', async () => {
    await fs.mkdir(dcDir, { recursive: true });
    const crypto = await import('crypto');
    const appKey = Config.get('app.key');
    const legacyBody = 'let __out = ""; __out += tSync(null, "messages.hello", { name: "legacy" }); return __out;';
    await fs.writeFile(path.join(dcDir, 'legacy.dc'), legacyBody, 'utf8');
    await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify({ 'legacy.dc': crypto.createHmac('sha256', appKey).update(legacyBody).digest('hex') }), 'utf8');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', coreErrorsPath: coreErrorsDir, dcPath: dcDir });
    assert.equal(await engine.render('legacy', {}), 'hi legacy');
  });

  it('error view resolution never caches fallbacks and rechecks user hits', async () => {
    const compiler = new ViewCompiler(viewsDir, { env: 'production', coreErrorsPath: coreErrorsDir });
    const first = await compiler[SYM_COMPILE_VIEW_TO_CODE]('errors.404');
    assert.ok(Array.from(first.deps).some(d => d === path.join(coreErrorsDir, '404.d')));

    const userPath = await writeView('errors.404', 'USER404');
    const second = await compiler[SYM_COMPILE_VIEW_TO_CODE]('errors.404');
    assert.ok(Array.from(second.deps).some(d => d === userPath));

    await fs.rm(userPath);
    const third = await compiler[SYM_COMPILE_VIEW_TO_CODE]('errors.404');
    assert.ok(Array.from(third.deps).some(d => d === path.join(coreErrorsDir, '404.d')));
  });

  it('user error view wins after cache clear once it exists', async () => {
    const engine = makeEngine();
    assert.equal(await engine.render('errors.404', {}), 'CORE404');
    await writeView('errors.404', 'USER404');
    engine.clearCache();
    assert.equal(await engine.render('errors.404', {}), 'USER404');
  });

  it('local freshness detects preserved mtime edits through sampled size', async () => {
    const engine = makeEngine('local');
    const filePath = await writeView('freshview', '<p>v1</p>');
    assert.equal(await engine.render('freshview', {}), '<p>v1</p>');
    const stat = await fs.stat(filePath);
    await fs.writeFile(filePath, '<p>v2 longer content</p>', 'utf8');
    await fs.utimes(filePath, stat.atime, stat.mtime);
    const entry = engine.compiledCache.get('freshview');
    entry.freshCheckedAt = 0;
    assert.equal(await engine.render('freshview', {}), '<p>v2 longer content</p>');
  });

  it('compileAll fails on missing include while live rendering stays lenient', async () => {
    await writeView('page', 'before@include("nope.missing")after');
    const compiler = new ViewCompiler(viewsDir, { env: 'production', outputDir: dcDir, coreErrorsPath: coreErrorsDir });
    await assert.rejects(() => compiler.compileAll(), /missing view partial/);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', coreErrorsPath: coreErrorsDir, dcPath: dcDir });
    assert.equal(await engine.render('page', {}), 'beforeafter');
  });

  it('buildStaticHead escapes asset urls', () => {
    const head = buildStaticHead({ env: 'production', css: ['x" onload="alert(1)'], js: ['y"'], deferJs: [] });
    assert.ok(head.includes('href="x&quot; onload=&quot;alert(1)"'));
    assert.ok(head.includes('src="y&quot;"'));
    assert.ok(!head.includes('x" onload="'));
  });

  it('csrf token is escaped in meta and form field output', async () => {
    const engine = makeEngine('local');
    await writeView('tokenview', '<!doctype html><html><head><title>x</title></head><body><form method="post"></form></body></html>');
    const req = new Request({ url: '/', method: 'GET', headers: {} });
    req.csrfToken = () => 'tok"en';
    const html = await RequestContext.run(req, () => engine.render('tokenview', {}));
    assert.ok(html.includes('<meta name="csrf-token" content="tok&quot;en">'), html);
    assert.ok(html.includes('value="tok&quot;en"'), html);
  });

  it('ViewEngine logging tolerates a logger missing warn and debug', async () => {
    await fs.mkdir(dcDir, { recursive: true });
    await fs.writeFile(path.join(dcDir, 'bad.dc'), 'return __out;', 'utf8');
    await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify({}), 'utf8');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', coreErrorsPath: coreErrorsDir, dcPath: dcDir, logger: {} });
    await assert.doesNotReject(() => engine.preload());
  });

  it('preload retains loaded entries when a later compiled view fails integrity', async () => {
    await fs.mkdir(dcDir, { recursive: true });
    const goodCode = 'return "good";';
    const crypto = await import('crypto');
    const { signContent } = await import('../core/support/InternalHelpers.js');
    const appKey = Config.get('app.key');
    await fs.writeFile(path.join(dcDir, 'good.dc'), goodCode, 'utf8');
    await fs.writeFile(path.join(dcDir, 'zbad.dc'), 'return "bad";', 'utf8');
    await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify({ 'good.dc': crypto.createHmac('sha256', appKey).update(goodCode).digest('hex') }), 'utf8');
    assert.ok(signContent(goodCode, appKey));

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', coreErrorsPath: coreErrorsDir, dcPath: dcDir, logger: { warn: () => {}, debug: () => {}, error: () => {}, info: () => {} } });
    await engine.preload();
    assert.ok(engine.compiledCache.get('good'), 'good entry should stay cached despite the bad sibling');
    assert.equal(typeof engine.compiledCache.get('good').mtime, 'number', 'preload entries must carry an mtime');
    assert.equal(engine.compiledCache.get('zbad'), undefined);
  });

  it('preload continues past a bad entry and caches later chunk entries', async () => {
    await fs.mkdir(dcDir, { recursive: true });
    const crypto = await import('crypto');
    const appKey = Config.get('app.key');
    const manifest = {};
    for (let i = 1; i <= 17; i++) {
      const name = `a${String(i).padStart(2, '0')}`;
      const code = `return "${name}";`;
      await fs.writeFile(path.join(dcDir, `${name}.dc`), code, 'utf8');
      manifest[`${name}.dc`] = crypto.createHmac('sha256', appKey).update(code).digest('hex');
    }
    await fs.writeFile(path.join(dcDir, 'a00bad.dc'), 'return "bad";', 'utf8');
    await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', coreErrorsPath: coreErrorsDir, dcPath: dcDir, logger: { warn: () => {}, debug: () => {}, error: () => {}, info: () => {} } });
    await engine.preload();
    assert.ok(engine.compiledCache.get('a01'), 'first chunk good entry retained');
    assert.ok(engine.compiledCache.get('a16'), 'second chunk good entry retained');
    assert.ok(engine.compiledCache.get('a17'), 'last chunk good entry retained');
    assert.equal(engine.compiledCache.get('a00bad'), undefined);
  });
});
