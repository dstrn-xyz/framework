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
import { fileURLToPath } from 'url';
import AssetCompiler from '../core/views/AssetCompiler.js';
import CssOptimizer from '../core/views/CssOptimizer.js';
import UtilityGenerator from '../core/views/UtilityGenerator.js';
import Config from '../core/support/Config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('UtilityGenerator', () => {
  it('generates spacing classes with extended scale and auto margins', () => {
    const css = UtilityGenerator.generate();
    assert.match(css, /\.m-01\s*\{\s*margin:\s*\.1em\s*!important;\s*\}/);
    assert.match(css, /\.m-125\s*\{\s*margin:\s*1\.25em\s*!important;\s*\}/);
    assert.match(css, /\.m-auto\s*\{\s*margin:\s*auto\s*!important;\s*\}/);
    assert.match(css, /\.mx-auto\s*\{\s*margin-left:\s*auto\s*!important;\s*margin-right:\s*auto\s*!important;\s*\}/);
    assert.match(css, /\.p-0\s*\{\s*padding:\s*0\s*!important;\s*\}/);
    assert.match(css, /\.px-0\s*\{\s*padding-left:\s*0\s*!important;\s*padding-right:\s*0\s*!important;\s*\}/);
    assert.match(css, /\.px-05\s*\{\s*padding-left:\s*\.5em\s*!important;\s*padding-right:\s*\.5em\s*!important;\s*\}/);
    assert.match(css, /\.g-075\s*\{\s*gap:\s*\.75em;\s*\}/);
    assert.match(css, /\.gx-1\s*\{\s*column-gap:\s*1em;\s*\}/);
    assert.match(css, /\.gy-2\s*\{\s*row-gap:\s*2em;\s*\}/);
  });

  it('generates sizing classes across percent, viewport, em, and keyword units', () => {
    const css = UtilityGenerator.generate();
    assert.match(css, /\.w-05\s*\{\s*width:\s*5%;\s*\}/);
    assert.match(css, /\.w-50\s*\{\s*width:\s*50%;\s*\}/);
    assert.match(css, /\.w-100vw\s*\{\s*width:\s*100vw;\s*\}/);
    assert.match(css, /\.h-100svh\s*\{\s*height:\s*100svh;\s*\}/);
    assert.match(css, /\.w-1em\s*\{\s*width:\s*1em;\s*\}/);
    assert.match(css, /\.h-2em\s*\{\s*height:\s*2em;\s*\}/);
    assert.match(css, /\.w-fit\s*\{\s*width:\s*fit-content;\s*\}/);
    assert.match(css, /\.min-h-auto\s*\{\s*min-height:\s*auto;\s*\}/);
    assert.match(css, /\.max-w-max\s*\{\s*max-width:\s*max-content;\s*\}/);
  });

  it('generates positioning and inset classes with percentages and ems', () => {
    const css = UtilityGenerator.generate();
    assert.match(css, /\.inset-0\s*\{\s*top:\s*0;\s*right:\s*0;\s*bottom:\s*0;\s*left:\s*0;\s*\}/);
    assert.match(css, /\.top-50\s*\{\s*top:\s*50%\s*!important;\s*\}/);
    assert.match(css, /\.bottom-100\s*\{\s*bottom:\s*100%;\s*\}/);
    assert.match(css, /\.left-1em\s*\{\s*left:\s*1em;\s*\}/);
    assert.match(css, /\.right-1em\s*\{\s*right:\s*1em;\s*\}/);
  });

  it('generates opacity classes using percent steps', () => {
    const css = UtilityGenerator.generate();
    assert.match(css, /\.opacity-05\s*\{\s*opacity:\s*0\.05;\s*\}/);
    assert.match(css, /\.opacity-10\s*\{\s*opacity:\s*0\.1;\s*\}/);
    assert.match(css, /\.opacity-50\s*\{\s*opacity:\s*0\.5;\s*\}/);
    assert.match(css, /\.opacity-100\s*\{\s*opacity:\s*1;\s*\}/);
  });

  it('generates border radius and font size steps', () => {
    const css = UtilityGenerator.generate();
    assert.match(css, /\.bdr\s*\{\s*border-radius:\s*var\(--base-radius\)\s*!important;\s*\}/);
    assert.match(css, /\.bdr-circle\s*\{\s*border-radius:\s*50%\s*!important;\s*\}/);
    assert.match(css, /\.bdr-05\s*\{\s*border-radius:\s*\.5em\s*!important;\s*\}/);
    assert.match(css, /\.fs-08\s*\{\s*font-size:\s*\.8em\s*!important;\s*\}/);
    assert.match(css, /\.fs-12\s*\{\s*font-size:\s*1\.2em;\s*\}/);
  });
});

describe('component css directory and compilation', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-comp-css-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('compiles css with components loaded from core components directory', () => {
    const res = AssetCompiler.compileCss(tmpDir);
    assert.strictEqual(res.success, true);
    assert.ok(fs.existsSync(res.outputPath));

    const content = fs.readFileSync(res.outputPath, 'utf8');
    assert.match(content, /d-checkbox/);
    assert.match(content, /d-modal/);
    assert.match(content, /d-toggle/);
    assert.match(content, /d-link/);
  });

  it('optimizes and obfuscates css with UtilityGenerator classes', async () => {
    const coreCssDir = path.join(__dirname, '..', 'core', 'css');
    const viewsDir = path.join(tmpDir, 'views');
    fs.mkdirSync(viewsDir, { recursive: true });
    fs.writeFileSync(path.join(viewsDir, 'test.dc'), '<div class="m-05 opacity-50 w-100 h-100svh top-50"></div>', 'utf8');

    const optimizer = new CssOptimizer({
      dcPath: viewsDir,
      coreCssDir,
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
    assert.ok(fs.existsSync(res.outputPath));

    const map = JSON.parse(fs.readFileSync(path.join(tmpDir, 'css-map.json'), 'utf8'));
    assert.ok(map['m-05'], 'expected m-05 in class map');
    assert.ok(map['opacity-50'], 'expected opacity-50 in class map');
    assert.ok(map['w-100'], 'expected w-100 in class map');
    assert.ok(map['h-100svh'], 'expected h-100svh in class map');
    assert.ok(map['top-50'], 'expected top-50 in class map');
  });
});

describe('component js error isolation', () => {
  let tmpDir;
  const originalAppConfig = Config.get('app');

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-js-iso-'));
  });

  afterEach(() => {
    if (originalAppConfig) {
      Config.register('app', originalAppConfig);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('isolates component runtime errors so bundle completes execution', async () => {
    Config.register('app', { env: 'local', debug: true });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(path.join(userCompDir, 'dBroken.js'), 'throw new Error("crashed on startup");', 'utf8');

    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true);
    assert.ok(fs.existsSync(res.outputPath));

    const bundle = fs.readFileSync(res.outputPath, 'utf8');
    assert.match(bundle, /failed to initialize component "dBroken"/);
    assert.match(bundle, /window\.dComponent/);
  });

  it('compiles components with kebab case filenames cleanly', async () => {
    Config.register('app', { env: 'production', debug: false });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(
      path.join(userCompDir, 'user-badge.js'),
      'class UserBadge extends dComponent { static get tag() { return "user-badge"; } }\ndComponent.define(UserBadge);\n',
      'utf8'
    );

    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true);
    assert.ok(fs.existsSync(res.outputPath));
  });

  it('fails loudly when component has syntax error and debug is false', async () => {
    Config.register('app', { env: 'local', debug: false });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(path.join(userCompDir, 'dBadSyntax.js'), 'class dBadSyntax { illegal syntax !!!', 'utf8');

    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, false);
    assert.ok(res.error instanceof Error);
    assert.match(res.error.message, /syntax error/);
  });

  it('handles component syntax error in development by emitting warning stub', async () => {
    Config.register('app', { env: 'local', debug: true });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(path.join(userCompDir, 'dBadSyntax.js'), 'class dBadSyntax { illegal syntax !!!', 'utf8');

    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true);
    assert.ok(fs.existsSync(res.outputPath));

    const bundle = fs.readFileSync(res.outputPath, 'utf8');
    assert.match(bundle, /failed to parse component [\\"]*dBadSyntax/);
  });

  it('fails loudly when component has syntax error in production', async () => {
    Config.register('app', { env: 'production', debug: false });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(path.join(userCompDir, 'dBadSyntax.js'), 'class dBadSyntax { illegal syntax !!!', 'utf8');

    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, false);
    assert.ok(res.error instanceof Error);
    assert.match(res.error.message, /syntax error/);
  });

  it('fails loudly when component contains export in production', async () => {
    Config.register('app', { env: 'production', debug: false });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(
      path.join(userCompDir, 'UserCard.js'),
      'export default class UserCard extends dComponent { static get tag() { return "user-card"; } }\n',
      'utf8'
    );

    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, false);
    assert.ok(res.error instanceof Error);
    assert.match(res.error.message, /syntax error/);
  });

  it('fails loudly in production even if debug is set to true', async () => {
    Config.register('app', { env: 'production', debug: true });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(path.join(userCompDir, 'dBadSyntax.js'), 'class dBadSyntax { illegal syntax !!!', 'utf8');

    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, false);
    assert.ok(res.error instanceof Error);
    assert.match(res.error.message, /syntax error/);
  });

  it('hoists top level component classes across try blocks and orders base classes before subclasses', async () => {
    Config.register('app', { env: 'local', debug: true });

    const userCompDir = path.join(tmpDir, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(
      path.join(userCompDir, 'dTrackCompact.js'),
      'class dTrackCompact extends zBaseTrack {\n  static get tag() { return "d-track-compact"; }\n  label() { return `${super.label()} compact`; }\n}\ndComponent.define(dTrackCompact);\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(userCompDir, 'zBaseTrack.js'),
      'const PRIVATE_TAG = "track";\nclass zBaseTrack extends dComponent {\n  label() { return PRIVATE_TAG; }\n  snippet() { return `class FakeClass {}`; }\n}\n',
      'utf8'
    );

    const res = await AssetCompiler.compileJs(tmpDir);
    assert.strictEqual(res.success, true);

    const bundle = fs.readFileSync(res.outputPath, 'utf8');
    const baseIdx = bundle.search(/zBaseTrack\s*=\s*class\b/);
    const subIdx = bundle.search(/dTrackCompact\s*=\s*class\b/);
    assert.ok(baseIdx !== -1, 'zBaseTrack class assignment should exist');
    assert.ok(subIdx !== -1, 'dTrackCompact class assignment should exist');
    assert.ok(baseIdx < subIdx, 'base component should appear before subclass');
    assert.match(bundle, /extends\s+zBaseTrack\b/);
    assert.match(bundle, /class FakeClass \{\}/);
  });
});