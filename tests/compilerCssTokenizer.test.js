/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import AssetCompiler from '../core/views/AssetCompiler.js';
import { minifyCss } from '../core/views/CssText.js';

describe('AssetCompiler._minifyCss', () => {
  it('strips block comments and collapses whitespace inside rules', () => {
    const input = `
      /* top comment */
      .a  {  color : red  ;  }
      .b  {  color : blue  ;  }
    `;
    const out = minifyCss(input);
    assert.ok(!out.includes('/*'), 'comments must be stripped');
    assert.ok(!out.includes(' :'), 'no leading space before colon');
    assert.ok(!out.includes(' ;'), 'no leading space before semicolon');
    assert.match(out, /\.a\{color:red\}/);
    assert.match(out, /\.b\{color:blue\}/);
  });

  it('collapses whitespace between adjacent selectors and preserves string contents', () => {
    const input = `
      [data-foo="  spaced  "], .a { color: red; }
    `;
    const out = minifyCss(input);
    assert.match(out, /\[data-foo="  spaced  "\]/);
    assert.match(out, /\.a\{color:red\}/);
  });

  it('drops the trailing semicolon before a closing brace', () => {
    const out = minifyCss(`.a { color: red; }`);
    assert.equal(out, '.a{color:red}');
  });

  it('shortens zero units to bare zero only after colon or leading space', () => {
    const out = minifyCss(`.a { margin: 0px; padding:0em; }`);
    assert.match(out, /margin:0/);
    assert.match(out, /padding:0/);
    assert.ok(!out.includes('0px') && !out.includes('0em'));
  });

  it('preserves percent units in color functions and keyframe selectors', () => {
    const out = minifyCss('.a { color: hsl(120, 0%, 50%); } @keyframes fade { 0% { opacity: 0; } }');
    assert.ok(out.includes('hsl(120,0%,50%)'));
    assert.ok(out.includes('0%{opacity:0}'));
  });

  it('handles media query blocks', () => {
    const input = `
      @media (min-width: 768px) {
        .foo { color: red; }
      }
    `;
    const out = minifyCss(input);
    assert.match(out, /@media \(min-width:768px\)\{\.foo\{color:red\}\}/);
  });

  it('correctly preserves deeply nested math expressions without corruption', () => {
    const input = `.box { width: calc(100% - calc(10px + (2 * 5px))); }`;
    const out = minifyCss(input);
    assert.equal(out, '.box{width:calc(100% - calc(10px + (2 * 5px)))}');
  });

  it('preserves multiple complex nested math expressions across different functions', () => {
    const input = `
      .card {
        padding: clamp(10px, calc(5vw + calc(2 * 10px)), 100px);
        margin: min(50px, max(10px, calc(100% - 20px)));
      }
    `;
    const out = minifyCss(input);
    assert.equal(out, '.card{padding:clamp(10px,calc(5vw + calc(2 * 10px)),100px);margin:min(50px,max(10px,calc(100% - 20px)))}');
  });
});

describe('AssetCompiler.compileCss responsive generation', () => {
  it('does not duplicate non class utility rules into responsive media blocks', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-css-'));
    try {
      const res = AssetCompiler.compileCss(tmpDir);
      assert.strictEqual(res.success, true);
      const css = fs.readFileSync(res.outputPath, 'utf8');
      assert.ok(css.includes('[d-paused]'));
      assert.ok(!/@media[^{]*\{[^}]*\[d-paused\]/.test(css));
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
    }
  });
});