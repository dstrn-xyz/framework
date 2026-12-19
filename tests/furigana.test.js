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

import { ruby, t } from '../core/support/Helpers.js';
import RequestContext from '../core/http/RequestContext.js';
import ViewEngine from '../core/views/ViewEngine.js';

function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dstrn-furigana-'));
}

describe('japanese furigana helper', () => {
  it('formats explicit kanji and reading arguments', () => {
    const res = ruby('漢字', 'かんじ');
    assert.equal(res, '<ruby>漢字<rt>かんじ</rt></ruby>');
  });

  it('escapes html entities in explicit kanji and reading arguments', () => {
    const res = ruby('<漢字>', '<かんじ>');
    assert.equal(res, '<ruby>&lt;漢字&gt;<rt>&lt;かんじ&gt;</rt></ruby>');
  });

  it('parses inline kanji[reading] bracket notation in text', () => {
    const res = ruby('日本[にほん]語[ご]へようこそ');
    assert.equal(res, '<ruby>日本<rt>にほん</rt></ruby><ruby>語<rt>ご</rt></ruby>へようこそ');
  });

  it('returns plain text unmodified when no brackets exist', () => {
    const res = ruby('hello world');
    assert.equal(res, 'hello world');
  });

  it('handles null or undefined inputs gracefully', () => {
    assert.equal(ruby(null), '');
    assert.equal(ruby(undefined), '');
  });

  it('escapes html entities in unannotated plain text and inline furigana', () => {
    const plain = ruby('<script>alert(1)</script>');
    assert.equal(plain, '&lt;script&gt;alert(1)&lt;/script&gt;');
    const inline = ruby('<script>alert(1)</script> 日本[にほん]');
    assert.equal(inline, '&lt;script&gt;alert(1)&lt;/script&gt; <ruby>日本<rt>にほん</rt></ruby>');
  });
});

describe('t() translation interpolation and inline furigana', () => {
  let workdir;
  let origCwd;

  beforeEach(async () => {
    origCwd = process.cwd();
    workdir = await tmpDir();
    const langJa = path.join(workdir, 'lang', 'ja');
    await fs.mkdir(langJa, { recursive: true });

    const messages = {
      greeting: 'こんにちは、:nameさん！',
      item_count: ':name様は:count個のアイテムを持っています。',
      ruby_welcome: '大阪[おおさか]へようこそ、:nameさん！',
    };
    await fs.writeFile(path.join(langJa, 'messages.json'), JSON.stringify(messages), 'utf8');

    process.chdir(workdir);
  });

  afterEach(async () => {
    process.chdir(origCwd);
    await fs.rm(workdir, { recursive: true, force: true });
  });

  it('substitutes :name parameter placeholders in translation strings', async () => {
    const req = { locale: 'ja' };
    const res = await t(req, 'messages.greeting', { name: '太郎' });
    assert.equal(res, 'こんにちは、太郎さん！');
  });

  it('substitutes multiple parameter placeholders in translation strings', async () => {
    const req = { locale: 'ja' };
    const res = await t(req, 'messages.item_count', { name: '山田', count: 5 });
    assert.equal(res, '山田様は5個のアイテムを持っています。');
  });

  it('parses inline furigana annotations alongside parameter substitution', async () => {
    const req = { locale: 'ja' };
    const res = await t(req, 'messages.ruby_welcome', { name: '花子' });
    assert.equal(res, '<ruby>大阪<rt>おおさか</rt></ruby>へようこそ、花子さん！');
  });

  it('escapes parameter values without double escaping in strings with furigana', async () => {
    const req = { locale: 'ja' };
    const res = await t(req, 'messages.ruby_welcome', { name: '花子 & 太郎' });
    assert.equal(res, '<ruby>大阪<rt>おおさか</rt></ruby>へようこそ、花子 &amp; 太郎さん！');
  });

  it('falls back to base language when regional locale file is missing', async () => {
    const req = { locale: 'ja-JP' };
    const res = await t(req, 'messages.greeting', { name: '次郎' });
    assert.equal(res, 'こんにちは、次郎さん！');
  });

  it('falls back to interpolated key/fallback when translation file is missing', async () => {
    const req = { locale: 'en' };
    const res = await t(req, 'missing.key', { name: 'Satou' }, 'Hello :name');
    assert.equal(res, 'Hello Satou');
  });

  it('resolves locale from active request context without explicit req argument', async () => {
    const res = await RequestContext.run({ locale: 'ja' }, () => t('messages.ruby_welcome', { name: '花子' }));
    assert.equal(res, '<ruby>大阪<rt>おおさか</rt></ruby>へようこそ、花子さん！');

    const fallbackRes = await RequestContext.run({ locale: 'en' }, () => t('missing.key', { name: 'Satou' }, 'Hello :name'));
    assert.equal(fallbackRes, 'Hello Satou');
  });
});

describe('ViewEngine @ruby directive', () => {
  let workdir;
  let engine;

  beforeEach(async () => {
    workdir = await tmpDir();
    engine = new ViewEngine(null, { viewsPath: workdir, env: 'development' });
  });

  afterEach(async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  });

  it('renders @ruby("漢字", "かんじ") directive in template', async () => {
    const viewPath = path.join(workdir, 'ruby_test.d');
    await fs.writeFile(viewPath, '<h1>@ruby("漢字", "かんじ")</h1>', 'utf8');

    const html = await engine.render('ruby_test', {});
    assert.equal(html.trim(), '<h1><ruby>漢字<rt>かんじ</rt></ruby></h1>');
  });

  it('renders @ruby("日本[にほん]語") inline annotation directive', async () => {
    const viewPath = path.join(workdir, 'ruby_inline.d');
    await fs.writeFile(viewPath, '<p>@ruby("日本[にhon]語")</p>', 'utf8');

    const html = await engine.render('ruby_inline', {});
    assert.equal(html.trim(), '<p><ruby>日本<rt>にhon</rt></ruby>語</p>');
  });
});