/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import App from '../core/App.js';
import ViewEngine from '../core/views/ViewEngine.js';
import Config from '../core/support/Config.js';
import RouteCompiler from '../core/http/RouteCompiler.js';
import { hydrateSessionProfile } from '../core/http/RouteRuntime.js';
import { t, cleanupTranslationWatchers } from '../core/support/Helpers.js';
import { LocaleManager } from '../core/support/Locale.js';
import Request from '../core/http/Request.js';
import Router from '../core/http/Router.js';
import RequestContext from '../core/http/RequestContext.js';
import { clearTranslationCache, reqBridge, routerBridge, clearActiveApp, viewCompilerBridge } from './_internals.js';

describe('locale view integration and @t directive', () => {
  let viewsDir, engine, langRoot;

  beforeEach(async () => {
    viewsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-views-locale-'));
    langRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-lang-locale-'));
    Config.register('app', { env: 'local', shield: false, locale: 'en', langPath: langRoot, key: 'test-app-key-minimum-32-chars!!' });
    engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
  });

  afterEach(async () => {
    await fs.rm(viewsDir, { recursive: true, force: true });
    await fs.rm(langRoot, { recursive: true, force: true });
    await cleanupTranslationWatchers();
  });

  async function writeView(name, content) {
    const filePath = path.join(viewsDir, name.replace(/\./g, path.sep) + '.d');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
  }

  it('renders @section with multiple @t directives on same line in parens', async () => {
    const langDir = path.join(langRoot, 'en');
    await fs.mkdir(langDir, { recursive: true });
    await fs.writeFile(
      path.join(langDir, 'ui.json'),
      JSON.stringify({ brand_name: 'dframework', tagline: 'fast and clean' }),
      'utf8'
    );

    await writeView('layouts.main', '<!DOCTYPE html><html lang="{{ req.locale }}"><head><title>@yield(\'title\')</title></head><body>@yield(\'content\')</body></html>');
    await writeView('index', '@extends(\'layouts.main\')\n\n@section(\'title\')\n@t(\'ui.brand_name\') (@t(\'ui.tagline\'))\n@endsection\n\n@section(\'content\')\n<p>welcome</p>\n@endsection');

    const mockReq = new Request({ url: '/', method: 'GET', headers: {} });
    mockReq.locale = 'en';
    const html = await RequestContext.run(mockReq, () => engine.render('index'));

    assert.ok(html.includes('<title>\ndframework (fast and clean)\n</title>'));
    assert.ok(html.includes('<html lang="en">'));
  });

  it('provides req and locale in context without throwing when _req is undefined', async () => {
    await writeView('loc_safe', '<p>{{ locale }}</p><p>{{ req ? req.locale : "none" }}</p>');
    const html = await engine.render('loc_safe', {});
    assert.ok(html.includes('<p>en</p>'));
    assert.ok(html.includes('<p>none</p>'));
  });

  it('supports t() helper with single argument and dual argument signatures', async () => {
    const langDir = path.join(langRoot, 'en');
    await fs.mkdir(langDir, { recursive: true });
    await fs.writeFile(
      path.join(langDir, 'messages.json'),
      JSON.stringify({ hello: 'hello :name', simple: 'simple message' }),
      'utf8'
    );

    const res1 = await t('messages.simple');
    assert.equal(res1, 'simple message');

    const res2 = await t('messages.hello', { name: 'world' });
    assert.equal(res2, 'hello world');

    const res4 = await t('user.profile.supporting_since', ':username is supporting since :date', { username: 'satou', date: '2026-01-01' });
    assert.equal(res4, 'satou is supporting since 2026-01-01');

    const mockReq = { locale: 'en' };
    const res5 = await t(mockReq, 'user.profile.supporting_since', ':username is supporting since :date', { username: 'tarou', date: '2026-02-02' });
    assert.equal(res5, 'tarou is supporting since 2026-02-02');
  });

  it('interpolates parameters when @t has fallback and params object in view template', async () => {
    await writeView('param_view', '<p>@t(\'user.profile.supporting_since\', \':username is supporting since :date\', { username: user.name, date: user.date })</p>');
    const html = await engine.render('param_view', { user: { name: 'satou', date: '2026-03-03' } });
    assert.ok(html.includes('<p>satou is supporting since 2026-03-03</p>'));
  });

  it('detects locale needs in RouteCompiler when view uses @t', async () => {
    const dcDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-dc-'));
    try {
      await writeView('home', '<p>@t(\'ui.title\')</p>');
      const { body } = await viewCompilerBridge.compileViewToCode(engine.compiler, 'home');
      await fs.writeFile(path.join(dcDir, 'home.dc'), body, 'utf8');

      const compiler = new RouteCompiler({ dcPath: dcDir, rcPath: path.join(dcDir, 'routes') });
      const router = new Router();
      router.get('/', () => {}).views(['home']);

      const compiled = await compiler.compile(routerBridge.getRoutes(router));
      const code = compiled.get('GET:/').toString();
      assert.ok(code.includes('detectLocaleFromCookies') || code.includes('resolveRequestLocale'));
    } finally {
      await fs.rm(dcDir, { recursive: true, force: true });
    }
  });

  it('safely handles hydrateSessionProfile when req.cookies is undefined', async () => {
    const app = new App({ enableWatcher: false, enableQueue: false });
    try {
      const mockReq = new Request({ url: '/', method: 'GET', headers: {} }, app);
      reqBridge.setCookies(mockReq, undefined);
      reqBridge.ensureCold(mockReq).sessionHelper = {
        get: async () => ({ locale: 'ja', _previous: '/prev' })
      };

      const prev = await hydrateSessionProfile(mockReq, app, { needsSession: true }, true);
      assert.equal(mockReq.locale, 'ja');
      assert.equal(prev.previousUrl, null);
    } finally {
      await app.close();
      clearActiveApp();
    }
  });

  it('allows Locale.get() and Locale in template reserved scope', async () => {
    await writeView('locale_facade', '<p>{{ Locale.get() }}</p>');
    const html = await engine.render('locale_facade', {});
    assert.ok(html.includes('<p>en</p>'));
  });

  it('renders @t directive inside nested @include with unquoted key and fallback', async () => {
    const langDir = path.join(langRoot, 'ja');
    await fs.mkdir(langDir, { recursive: true });
    await fs.writeFile(
      path.join(langDir, 'auth.json'),
      JSON.stringify({ or_with_pairing_code: 'または連携コードで' }),
      'utf8'
    );

    await writeView('auth.components.qr_box', '<div><span>@t(auth.or_with_pairing_code, \'or with pairing code\')</span></div>');
    await writeView('layouts.app', '<main>@yield(\'content\')</main>');
    await writeView('auth.index', '@extends(\'layouts.app\')\n@section(\'content\')\n@include(\'auth.components.qr_box\')\n@endsection');

    const mockReqWithCookie = new Request({ url: '/', method: 'GET', headers: { cookie: 'locale=ja' } });
    reqBridge.setCookies(mockReqWithCookie, { locale: 'ja' });
    const html = await RequestContext.run(mockReqWithCookie, () => engine.render('auth.index'));

    assert.ok(html.includes('<span>または連携コードで</span>'));
  });

  it('renders localized string in direct partial render when req.locale is undefined but cookie exists', async () => {
    const langDir = path.join(langRoot, 'ja');
    await fs.mkdir(langDir, { recursive: true });
    await fs.writeFile(
      path.join(langDir, 'auth.json'),
      JSON.stringify({ or_with_pairing_code: 'または連携コードで' }),
      'utf8'
    );

    await writeView('auth.components.qr_box', '<div><span>@t(auth.or_with_pairing_code, \'or with pairing code\')</span></div>');

    const mockReq = new Request({ url: '/', method: 'GET', headers: { cookie: 'locale=ja' } });
    reqBridge.setCookies(mockReq, { locale: 'ja' });
    const html = await RequestContext.run(mockReq, () => engine.render('auth.components.qr_box'));

    assert.ok(html.includes('<span>または連携コードで</span>'));
  });

  it('dynamically queries default locale when app config changes', () => {
    Config.register('app', { locale: 'fr' });
    assert.equal(LocaleManager.getDefault(), 'fr');
    Config.register('app', { locale: 'ja' });
    assert.equal(LocaleManager.getDefault(), 'ja');
  });

  it('normalizes underscores to hyphens when detecting locale', () => {
    assert.equal(LocaleManager.detect({}, { locale: 'en_US' }), 'en-US');
    assert.equal(LocaleManager.detect({ 'accept-language': 'ja_JP, ja;q=0.9' }), 'ja-JP');
  });

  it('accepts BCP 47 locales including numbers and multiple subtags and sets cookie maxAge', async () => {
    const RequestContext = (await import('../core/http/RequestContext.js')).default;
    const { set } = await import('../core/support/Locale.js');
    const cookiesSet = [];
    const sessionData = {};
    const mockReq = new Request({ url: '/', method: 'GET', headers: {} });
    mockReq.res = {
      cookie: (name, val, opts) => cookiesSet.push({ name, val, opts })
    };
    reqBridge.ensureCold(mockReq).sessionHelper = {
      set: async (k, v) => { sessionData[k] = v; }
    };

    await RequestContext.run(mockReq, async () => {
      await set('es-419');
      assert.equal(mockReq.locale, 'es-419');
      assert.equal(sessionData.locale, 'es-419');
      assert.equal(cookiesSet[0].opts.maxAge, 365 * 24 * 60 * 60);

      await set('zh-Hans-CN');
      assert.equal(mockReq.locale, 'zh-Hans-CN');

      await set('zh-Hant-TW');
      assert.equal(mockReq.locale, 'zh-Hant-TW');

      await set('en_US');
      assert.equal(mockReq.locale, 'en-US');

      await set('sl_rozaj_biske');
      assert.equal(mockReq.locale, 'sl-rozaj-biske');
    });
  });

  it('detects BCP 47 locales with subtags from cookies and headers', async () => {
    const { detectLocaleFromCookies } = await import('../core/http/RouteRuntime.js');
    assert.equal(LocaleManager.detect({}, { locale: 'zh-Hans-CN' }), 'zh-Hans-CN');
    assert.equal(LocaleManager.detect({}, { locale: 'sl_rozaj_biske' }), 'sl-rozaj-biske');
    assert.equal(LocaleManager.detect({ 'accept-language': 'zh-Hans-CN, zh;q=0.9' }), 'zh-Hans-CN');

    const req = new Request({ url: '/', method: 'GET', headers: {} }, null);
    reqBridge.setCookies(req, { locale: 'zh-Hans-CN' });
    assert.equal(detectLocaleFromCookies(req), 'zh-Hans-CN');
  });

  it('detects locale safely when headers or cookies are null or undefined', () => {
    assert.equal(LocaleManager.detect(null, null), 'en');
    assert.equal(LocaleManager.detect(undefined, undefined), 'en');
    assert.equal(LocaleManager.detect(null, { locale: 'fr' }), 'fr');
    assert.equal(LocaleManager.detect({ 'accept-language': 'es' }, null), 'es');
  });

  it('rejects path traversal attempts in translation keys', async () => {
    const secretPath = path.join(path.dirname(langRoot), 'secret.json');
    await fs.writeFile(secretPath, JSON.stringify({ secret: 'compromised' }), 'utf8');

    try {
      const res1 = await t('../secret.secret', 'fallback_value');
      assert.equal(res1, 'fallback_value');

      const res2 = await t('../../secret.secret');
      assert.equal(res2, '../../secret.secret');
    } finally {
      await fs.rm(secretPath, { force: true });
    }
  });

  it('detects locale from uppercase Accept-Language header', () => {
    assert.equal(LocaleManager.detect({ 'Accept-Language': 'de-DE, de;q=0.9' }), 'de-DE');
  });

  it('flushes cached translations via _clearTranslationCache', async () => {
    Config.register('app', { env: 'production', shield: false, locale: 'en', langPath: langRoot });
    const langDir = path.join(langRoot, 'en');
    await fs.mkdir(langDir, { recursive: true });
    const dictPath = path.join(langDir, 'test-msg.json');
    await fs.writeFile(dictPath, JSON.stringify({ hello: 'hello world' }), 'utf8');

    const first = await t('test-msg.hello');
    assert.equal(first, 'hello world');

    await fs.writeFile(dictPath, JSON.stringify({ hello: 'hello universe' }), 'utf8');
    const cached = await t('test-msg.hello');
    assert.equal(cached, 'hello world');

    clearTranslationCache();
    const refreshed = await t('test-msg.hello');
    assert.equal(refreshed, 'hello universe');
  });

  it('keeps serving translations across many rotating locales', async () => {
    const langDir = path.join(langRoot, 'en');
    await fs.mkdir(langDir, { recursive: true });
    await fs.writeFile(path.join(langDir, 'messages.json'), JSON.stringify({ hello: 'hi' }), 'utf8');
    Config.register('app', { env: 'production', locale: 'en', langPath: langRoot, key: 'test-app-key-minimum-32-chars!!' });
    for (let i = 0; i < 600; i++) {
      const value = await t({ locale: `x-${i}`, headers: {}, cookies: {} }, 'messages.hello');
      assert.equal(value, 'hi');
    }
    assert.equal(await t({ locale: 'en', headers: {}, cookies: {} }, 'messages.hello'), 'hi');
    assert.equal(await t({ locale: 'en', headers: {}, cookies: {} }, 'messages.hello'), 'hi');
  });
});