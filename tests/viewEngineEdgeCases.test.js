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
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import Config from '../core/support/Config.js';
import { cleanupTranslationWatchers } from '../core/support/Helpers.js';
import { applySectionsToContent, extractSections } from '../core/views/ViewTemplateHelpers.js';
import { viewCompilerBridge } from './_internals.js';

describe('view engine edge cases', () => {
  let viewsDir, engine;

  beforeEach(async () => {
    Config.register('app', { env: 'local', shield: false });
    viewsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-edge-'));
    engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
  });

  afterEach(async () => {
    await fs.rm(viewsDir, { recursive: true, force: true });
    await cleanupTranslationWatchers();
  });

  async function writeView(name, content) {
    const filePath = path.join(viewsDir, name.replace(/\./g, path.sep) + '.d');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
  }

  it('parses {{ }} whose expression contains a string literal with }}', async () => {
    await writeView('p', `<p>{{ bio.replace('}}', '') }}</p>`);
    const html = await engine.render('p', { bio: 'a}}b' });
    assert.equal(html, '<p>ab</p>');
  });

  it('parses {{ }} whose expression contains a regex literal with quotes', async () => {
    await writeView('p', `<p>{{ text.replace(/'/g, "") }}</p>`);
    const html = await engine.render('p', { text: "it's working" });
    assert.equal(html, '<p>its working</p>');
  });

  it('parses {!! !!} whose expression contains a string literal with !!}', async () => {
    await writeView('p', `<p>{!! raw.replace('!!}', '') !!}</p>`);
    const html = await engine.render('p', { raw: 'a!!}b' });
    assert.equal(html, '<p>ab</p>');
  });

  it('parses {{ }} whose expression uses a template literal with ${...}', async () => {
    await writeView('p', `<p>{{ \`x\${data.value}\` }}</p>`);
    const html = await engine.render('p', { value: '42' });
    assert.equal(html, '<p>x42</p>');
  });

  it('parses @if whose condition contains a backtick template literal with {{ inside', async () => {
    await writeView('p', `@if(\`tmpl \${data.literal}\`.includes('tmpl'))
  <p>match</p>
@endif`);
    const html = await engine.render('p', { literal: 'x' });
    assert.equal(html, '  <p>match</p>\n');
  });

  it('rejects @foreach whose iter name shadows escapeHtml', async () => {
    await writeView('p', `@foreach(items as escapeHtml)
  <p>{{ escapeHtml }}</p>
@endforeach`);
    await assert.rejects(
      () => engine.render('p', { items: [] }),
      /loop variable "escapeHtml" is reserved/
    );
  });

  it('rejects @foreach whose iter name starts with __arr_ prefix', async () => {
    await writeView('p', `@foreach(items as __arr_5)
  <p>{{ __arr_5 }}</p>
@endforeach`);
    await assert.rejects(
      () => engine.render('p', { items: [1] }),
      /loop variable "__arr_5" starts with reserved prefix "__arr_"/
    );
  });

  it('accepts @foreach with regular iter name', async () => {
    await writeView('p', `@foreach(items as item)
  <p>{{ item }}</p>
@endforeach`);
    const html = await engine.render('p', { items: ['a', 'b'] });
    assert.ok(html.includes('<p>a</p>'));
    assert.ok(html.includes('<p>b</p>'));
  });

  it('accepts @foreach with common counter names i, j, k, and iter', async () => {
    for (const varName of ['i', 'j', 'k', 'iter']) {
      await writeView(`loop_${varName}`, `@foreach(items as ${varName})<span>{{ ${varName} }}</span>@endforeach`);
      const html = await engine.render(`loop_${varName}`, { items: ['x', 'y'] });
      assert.ok(html.includes('<span>x</span>'));
      assert.ok(html.includes('<span>y</span>'));
    }
  });

  it('rejects @forelse whose iter name shadows __buf', async () => {
    await writeView('p', `@forelse(items as __buf)
  <p>{{ __buf }}</p>
@empty
  none
@endforelse`);
    await assert.rejects(
      () => engine.render('p', { items: [1] }),
      /loop variable "__buf" is reserved/
    );
  });

  it('rejects @include of a view that uses @extends', async () => {
    await writeView('layout', `<!DOCTYPE html><body>@yield('c')</body>`);
    await writeView('widget', `@extends('alt')\n@section('body')<p>w</p>@endsection`);
    await writeView('p', `@extends('layout')\n@section('c')\n@include('widget')\n@endsection`);
    await assert.rejects(
      () => engine.render('p', {}),
      /@include\('widget'\) of a view that uses @extends is not supported/
    );
  });

  it('renders nested @include of a plain partial inside @foreach/@if/@section', async () => {
    await writeView('layout', `<!DOCTYPE html><body>@yield('c')</body>`);
    await writeView('widget', `<div>{{ widget.title }}: {{ widget.body }}</div>`);
    await writeView('p', `@extends('layout')\n@section('c')\n@foreach(items as item)\n  @if(item.active)\n    @include('widget')\n  @endif\n@endforeach\n@endsection`);
    const html = await engine.render('p', {
      items: [{ active: true }, { active: false }],
      widget: { title: 't', body: 'b' }
    });
    assert.ok(html.includes('<div>t: b</div>'), `html missing widget render, got: ${html}`);
  });

  it('emits a __SL marker per expression token so expression errors map to source line', async () => {
    await writeView('p', `<h1>{{ user.name }}</h1>\n<p>{{ user.email }}</p>\n<p>{{ undefined.field.throws }}</p>`);
    const { lineMap } = await viewCompilerBridge.compileViewToCode(engine.compiler, 'p');
    const keys = Object.keys(lineMap).map(Number).sort((a, b) => a - b);
    assert.ok(keys.length > 0, 'lineMap should have entries');
    const entries = Object.entries(lineMap);
    const line3entries = entries.filter(([, v]) => v.line === 3);
    assert.ok(line3entries.length > 0, 'should have a mapping to source line 3');
    assert.equal(line3entries[0][1].file, 'p');
  });

  it('wraps new AsyncFunction SyntaxError with view name context', async () => {
    await writeView('broken', `<p>line 1</p>\n@js(var x = ;)\n<p>line 3</p>`);
    let caught = null;
    try {
      await engine.render('broken', {});
    } catch (e) {
      caught = e;
    }
    assert.ok(caught, 'should throw');
    assert.ok(caught.message.includes('failed to compile view "broken"'), `message should include view name, got: ${caught.message}`);
    assert.ok(caught.message.includes('Unexpected token'), `message should include SyntaxError text, got: ${caught.message}`);
  });

  it('provides actionable diagnostic for unclosed @if directive', async () => {
    await writeView('unclosed_if', `<p>start</p>\n@if (isActive)\n<p>active</p>`);
    let caught = null;
    try {
      await engine.render('unclosed_if', {});
    } catch (e) {
      caught = e;
    }
    assert.ok(caught, 'should throw on unclosed @if');
    assert.ok(caught.isDiagnostic, 'error should be a DiagnosticError');
    assert.ok(caught.message.includes('unclosed @if directive at line 2'), `message should state unclosed @if and line, got: ${caught.message}`);
    assert.equal(caught.expected, '@endif');
  });

  it('provides actionable diagnostic for unexpected @endif directive', async () => {
    await writeView('unexpected_endif', `<p>start</p>\n@endif\n<p>end</p>`);
    let caught = null;
    try {
      await engine.render('unexpected_endif', {});
    } catch (e) {
      caught = e;
    }
    assert.ok(caught, 'should throw on unexpected @endif');
    assert.ok(caught.isDiagnostic, 'error should be a DiagnosticError');
    assert.ok(caught.message.includes('unexpected @endif directive at line 2'), `message should state unexpected @endif and line, got: ${caught.message}`);
  });

  it('processes multi level recursive includes without regex state corruption', async () => {
    await writeView('leaf_a', `<span>leaf a</span>`);
    await writeView('leaf_b', `<span>leaf b</span>`);
    await writeView('branch_a', `<div>@include('leaf_a') and @include('leaf_b')</div>`);
    await writeView('branch_b', `<div>@include('leaf_b') only</div>`);
    await writeView('root', `@include('branch_a')\n@include('branch_b')\n@include('leaf_a')`);

    const html = await engine.render('root', {});
    assert.ok(html.includes('<span>leaf a</span>'));
    assert.ok(html.includes('<span>leaf b</span>'));
  });

  it('respects max yield depth and throws on circular yield', () => {
    const circularSections = {
      a: '@yield("b")',
      b: '@yield("a")'
    };

    assert.throws(
      () => applySectionsToContent('@yield("a")', circularSections),
      (err) => err instanceof DiagnosticError && err.message.includes('section yield recursion exceeded maximum allowed depth')
    );
  });

  it('escapes html entities in {{ }} expressions and preserves raw html in {!! !!}', async () => {
    await writeView('xss_test', `<div>{{ escaped }}</div><span>{!! raw !!}</span>`);
    const html = await engine.render('xss_test', {
      escaped: '<script>alert("xss")</script> & "quotes"',
      raw: '<strong>unescaped</strong>'
    });
    assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &quot;quotes&quot;'));
    assert.ok(html.includes('<span><strong>unescaped</strong></span>'));
  });

  it('stack parser correctly extracts nested sections', () => {
    const template = "@section('outer')outer-start @section('inner')inner-content@endsection outer-end@endsection";
    const result = extractSections(template);

    assert.ok(result.sections.outer.includes('inner-content'));
    assert.equal(result.sections.inner, 'inner-content');
    assert.equal(result.sections.outer, 'outer-start inner-content outer-end');
    assert.equal(result.content.trim(), '');
  });

  it('detects circular includes and throws diagnostic error', async () => {
    await writeView('viewA', "@include('viewB')");
    await writeView('viewB', "@include('viewA')");

    await assert.rejects(
      async () => {
        await viewCompilerBridge.compileViewToCode(engine.compiler, 'viewA');
      },
      (err) => {
        assert.ok(err instanceof DiagnosticError);
        assert.ok(err.message.includes('circular @include detected'));
        return true;
      }
    );
  });

  it('provides actionable diagnostic for unclosed directive parentheses', async () => {
    await writeView('unclosed_paren', '<p>start</p>\n@if (isActive\n<p>active</p>');
    await assert.rejects(
      async () => {
        await engine.render('unclosed_paren', { isActive: true });
      },
      (err) => {
        assert.ok(err instanceof DiagnosticError);
        assert.ok(err.message.includes('unclosed parentheses in @if directive'));
        return true;
      }
    );
  });

  it('provides actionable diagnostic for unclosed expression', async () => {
    await writeView('unclosed_expr', '<p>{{ user.name</p>');
    await assert.rejects(
      async () => {
        await engine.render('unclosed_expr', { user: { name: 'alice' } });
      },
      (err) => {
        assert.ok(err instanceof DiagnosticError);
        assert.ok(err.message.includes('unclosed expression "{{"'));
        return true;
      }
    );
  });

  it('correctly compiles expressions containing nested template literals and brace objects', async () => {
    await writeView('nested_tpl', '<p>{{ `${user.name} - ${(() => ({ id: 42 }))().id}` }}</p>');
    const html = await engine.render('nested_tpl', { user: { name: 'alice' } });
    assert.ok(html.includes('<p>alice - 42</p>'));
  });

  it('renders expressions with javascript keywords without destructuring collisions', async () => {
    await writeView('keywords_view', '<div>{{ void 0 }}</div><span>{{ (function() { return "ok"; })() }}</span>');
    const html = await engine.render('keywords_view', {});
    assert.ok(html.includes('<span>ok</span>'));
  });

  it('correctly parses loop headers with of in string expressions', async () => {
    await writeView('loop_of_view', '@foreach (item of list.filter(x => x.name === "king of games"))<span>{{ item.name }}</span>@endforeach');
    const html = await engine.render('loop_of_view', {
      list: [{ name: 'king of games' }, { name: 'other' }]
    });
    assert.ok(html.includes('<span>king of games</span>'));
    assert.ok(!html.includes('<span>other</span>'));
  });

  it('parses directive condition containing regex literals with closing parenthesis', async () => {
    await writeView('regex_dir', '@if (/[)]/.test(val))<span>matched</span>@endif');
    const html = await engine.render('regex_dir', { val: 'test)' });
    assert.ok(html.includes('<span>matched</span>'));
  });

  it('parses directive condition containing template literal with interpolation', async () => {
    await writeView('tmpl_dir', '@if (`${name} (${id})` === "alice (1)")<span>found</span>@endif');
    const html = await engine.render('tmpl_dir', { name: 'alice', id: 1 });
    assert.ok(html.includes('<span>found</span>'));
  });

  it('renders for loops declaring loop counter without duplicate declaration syntax error', async () => {
    await writeView('for_counter', '@for (var i = 0; i < 3; i++)<span>{{ i }}</span>@endfor');
    const html = await engine.render('for_counter', {});
    assert.ok(html.includes('<span>0</span><span>1</span><span>2</span>'));
  });

  it('renders for loops with destructuring in header without corrupting identifier scopes', async () => {
    await writeView('for_destruct', '@for (const { a, b } of items)<span>{{ a }}:{{ b }}</span>@endfor');
    const html = await engine.render('for_destruct', { items: [{ a: 'k', b: 'v' }] });
    assert.ok(html.includes('<span>k:v</span>'));
  });

  it('does not treat property access named for as a loop header', async () => {
    await writeView('prop_for', '@if (item.for === "test")<span>{{ item.for }}</span>@endif');
    const html = await engine.render('prop_for', { item: { for: 'test' } });
    assert.ok(html.includes('<span>test</span>'));
  });

  it('correctly parses loop headers without whitespace following of or as', async () => {
    await writeView('loop_header_no_ws', '@foreach(item of(items))<span>{{ item }}</span>@endforeach');
    const html = await engine.render('loop_header_no_ws', { items: ['alpha', 'beta'] });
    assert.ok(html.includes('<span>alpha</span><span>beta</span>'));
  });

  it('allows standard Node globals in view expressions without destructuring as undefined', async () => {
    await writeView('globals_view', '<span>{{ Buffer.from("hello").toString() }}</span><span>{{ typeof fetch }}</span>');
    const html = await engine.render('globals_view', {});
    assert.ok(html.includes('<span>hello</span>'));
    assert.ok(html.includes('<span>function</span>'));
  });
});