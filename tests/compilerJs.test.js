/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AssetCompiler from '../core/views/AssetCompiler.js';
import { parseRules, stripBanner } from '../core/views/CssText.js';
import Config from '../core/support/Config.js';

describe('AssetCompiler._stripBanner', () => {
  it('strips standard framework copyright banner', () => {
    const banner = `/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

`;
    const code = 'class dButton extends dComponent {}\n';
    assert.strictEqual(stripBanner(banner + code), code);
  });

  it('strips user copyright header comments', () => {
    const banner = `/*
 * copyright 2026 custom user
 * licensed under mit
 */
`;
    const code = 'export default {};';
    assert.strictEqual(stripBanner(banner + code), code);
  });

  it('preserves regular block comments inside code', () => {
    const code = 'function check() {\n  /* check user permission */\n  return true;\n}';
    assert.strictEqual(stripBanner(code), code);
  });

  it('preserves jsdoc comments', () => {
    const code = '/**\n * @param {string} msg\n */\nfunction log(msg) {}';
    assert.strictEqual(stripBanner(code), code);
  });

  it('handles non string inputs gracefully', () => {
    assert.strictEqual(stripBanner(null), null);
    assert.strictEqual(stripBanner(undefined), undefined);
  });
});

describe('AssetCompiler._parseRules', () => {
  it('correctly extracts selectors preceded by block comments', () => {
    const css = '/* positions */\n.relative { position: relative !important; }\n/* display */\n.block { display: block; }';
    const rules = parseRules(css);
    assert.strictEqual(rules.length, 2);
    assert.strictEqual(rules[0].selector, '.relative');
    assert.strictEqual(rules[0].body, 'position: relative !important;');
    assert.strictEqual(rules[1].selector, '.block');
    assert.strictEqual(rules[1].body, 'display: block;');
  });

  it('correctly extracts rules whose declaration body contains braces inside strings', () => {
    const css = '.icon:after { content: "}"; color: red; }\n.other { display: block; }';
    const rules = parseRules(css);
    assert.strictEqual(rules.length, 2);
    assert.strictEqual(rules[0].selector, '.icon:after');
    assert.strictEqual(rules[0].body, 'content: "}"; color: red;');
    assert.strictEqual(rules[1].selector, '.other');
    assert.strictEqual(rules[1].body, 'display: block;');
  });

  it('handles escaped backslashes before closing quotes without swallowing rules', () => {
    const css = '.badge:after { content: "foo\\\\"; }\n.next { color: blue; }';
    const rules = parseRules(css);
    assert.strictEqual(rules.length, 2);
    assert.strictEqual(rules[0].selector, '.badge:after');
    assert.strictEqual(rules[1].selector, '.next');
  });
});

describe('AssetCompiler.compileJs banner deduplication', () => {
  let tmpDir;
  let prevCwd;

  beforeEach(() => {
    prevCwd = process.cwd();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-compiler-test-'));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('bundles js in dev mode with only one top banner', async () => {
    Config.register('app', { env: 'local', debug: true });

    const result = await AssetCompiler.compileJs();
    assert.strictEqual(result.success, true);
    assert.ok(fs.existsSync(result.outputPath));

    const bundled = fs.readFileSync(result.outputPath, 'utf8');
    const matches = bundled.match(/copyright 2019-2026 dstrn/gi);
    assert.strictEqual(matches?.length, 1, 'banner should appear exactly once in dev mode bundle');
    assert.ok(bundled.startsWith('/*'), 'bundle should start with single banner');

    const dComponentMatches = bundled.match(/\bclass\s+dComponent\b/g);
    assert.strictEqual(dComponentMatches?.length, 1, 'dComponent class should be declared exactly once');
  });

  it('bundles js in production mode with single banner', async () => {
    Config.register('app', { env: 'production', debug: false });

    const result = await AssetCompiler.compileJs();
    assert.strictEqual(result.success, true);
    assert.ok(fs.existsSync(result.outputPath));

    const bundled = fs.readFileSync(result.outputPath, 'utf8');
    const matches = bundled.match(/copyright 2019-2026 dstrn/gi);
    assert.strictEqual(matches?.length, 1, 'banner should appear exactly once in production bundle');
    assert.ok(bundled.startsWith('/*'), 'bundle should start with single banner');
  });

  it('preserves single dComponent when custom user components exist', async () => {
    Config.register('app', { env: 'local', debug: true });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(
      path.join(userCompDir, 'UserBadge.js'),
      'class UserBadge extends dComponent { static get tag() { return "user-badge"; } }\ndComponent.define(UserBadge);\n'
    );

    const result = await AssetCompiler.compileJs();
    assert.strictEqual(result.success, true);

    const bundled = fs.readFileSync(result.outputPath, 'utf8');
    const dComponentMatches = bundled.match(/\bclass\s+dComponent\b/g);
    assert.strictEqual(dComponentMatches?.length, 1, 'dComponent should not be duplicated when user component exists');
    assert.match(bundled, /(?:UserBadge\s*=\s*class(?:\s+UserBadge)?|class\s+UserBadge)\s+extends\s+dComponent/);
  });

  it('overrides core component without duplicating declarations', async () => {
    Config.register('app', { env: 'local', debug: true });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(
      path.join(userCompDir, 'dCheckbox.js'),
      'class dCheckbox extends dComponent { static customOverride = true; }\ndComponent.define(dCheckbox);\n'
    );

    const result = await AssetCompiler.compileJs();
    assert.strictEqual(result.success, true);

    const bundled = fs.readFileSync(result.outputPath, 'utf8');
    const dComponentMatches = bundled.match(/\bclass\s+dComponent\b/g);
    assert.strictEqual(dComponentMatches?.length, 1);
    const dCheckboxMatches = bundled.match(/(?:dCheckbox\s*=\s*class(?:\s+dCheckbox)?|\bclass\s+dCheckbox)\b/g);
    assert.strictEqual(dCheckboxMatches?.length, 1);
    assert.ok(bundled.includes('customOverride'));
  });

  it('filters out colliding dComponent file in user components', async () => {
    Config.register('app', { env: 'local', debug: true });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(
      path.join(userCompDir, 'dComponent.js'),
      'class dComponent extends dComponent { static tag = "d-component"; }\n'
    );

    const result = await AssetCompiler.compileJs();
    assert.strictEqual(result.success, true);

    const bundled = fs.readFileSync(result.outputPath, 'utf8');
    const dComponentMatches = bundled.match(/\bclass\s+dComponent\b/g);
    assert.strictEqual(dComponentMatches?.length, 1);
  });

  it('compiles valid javascript without syntax errors or identifier collisions', async () => {
    Config.register('app', { env: 'local', debug: true });

    const result = await AssetCompiler.compileJs();
    assert.strictEqual(result.success, true);

    const bundled = fs.readFileSync(result.outputPath, 'utf8');
    assert.ok(!bundled.includes('__DF_DEBUG__'), '__DF_DEBUG__ should be replaced by terser in dev mode');
    const vm = await import('node:vm');
    assert.doesNotThrow(() => {
      new vm.Script(bundled);
    });
  });

  it('replaces __DF_DEBUG__ in production build', async () => {
    Config.register('app', { env: 'production', debug: false });

    const result = await AssetCompiler.compileJs();
    assert.strictEqual(result.success, true);

    const bundled = fs.readFileSync(result.outputPath, 'utf8');
    assert.ok(!bundled.includes('__DF_DEBUG__'), '__DF_DEBUG__ should be replaced by terser in production mode');
  });

  it('outputs to storage/framework/public without creating files in public/', async () => {
    Config.register('app', { env: 'local', debug: false });

    const jsResult = await AssetCompiler.compileJs(tmpDir);
    const cssResult = AssetCompiler.compileCss(tmpDir);

    assert.strictEqual(jsResult.success, true);
    assert.strictEqual(cssResult.success, true);

    const expectedJs = path.join(tmpDir, 'storage', 'framework', 'public', 'js', 'dstrn.js');
    const expectedCss = path.join(tmpDir, 'storage', 'framework', 'public', 'css', 'dstrn.css');

    assert.strictEqual(path.resolve(jsResult.outputPath), path.resolve(expectedJs));
    assert.strictEqual(path.resolve(cssResult.outputPath), path.resolve(expectedCss));
    assert.ok(fs.existsSync(expectedJs));
    assert.ok(fs.existsSync(expectedCss));

    assert.ok(!fs.existsSync(path.join(tmpDir, 'public', 'js', 'dstrn.js')), 'must not create dstrn.js in public/');
    assert.ok(!fs.existsSync(path.join(tmpDir, 'public', 'css', 'dstrn.css')), 'must not create dstrn.css in public/');
  });
});