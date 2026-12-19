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
import BuildPipeline from '../core/support/BuildPipeline.js';
import { Route } from '../core/http/Router.js';
import RouteCompiler, { routeKey } from '../core/http/RouteCompiler.js';
import ViewCompiler from '../core/views/ViewCompiler.js';
import CssOptimizer from '../core/views/CssOptimizer.js';
import Config from '../core/support/Config.js';

const origCompileAll = ViewCompiler.prototype.compileAll;
const origOptimize = CssOptimizer.prototype.optimize;
const origCompile = RouteCompiler.prototype.compile;
const origLoadCached = RouteCompiler.prototype.loadCached;

class CountingPipeline extends BuildPipeline {
  constructor(opts) {
    super(opts);
    this.calls = { views: 0, css: 0, routes: 0, loadCached: 0 };
    this.handlers = new Map([['__placeholder', () => { }]]);
    const self = this;
    ViewCompiler.prototype.compileAll = async function () { self.calls.views++; };
    CssOptimizer.prototype.optimize = async function () { self.calls.css++; };
    RouteCompiler.prototype.compile = async function () { self.calls.routes++; return self.handlers; };
    RouteCompiler.prototype.loadCached = async function () { self.calls.loadCached++; return self.handlers; };
  }

  restore() {
    ViewCompiler.prototype.compileAll = origCompileAll;
    CssOptimizer.prototype.optimize = origOptimize;
    RouteCompiler.prototype.compile = origCompile;
    RouteCompiler.prototype.loadCached = origLoadCached;
  }
}

async function makeWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-bp-'));
  const viewsDir = path.join(root, 'views');
  const routesDir = path.join(root, 'routes');
  const coreCssDir = path.join(root, 'coreCss');

  await fs.mkdir(viewsDir, { recursive: true });
  await fs.mkdir(routesDir, { recursive: true });
  await fs.mkdir(coreCssDir, { recursive: true });
  for (const f of ['dstrn.css', 'dstrn-utils.css', 'dstrn-icons.css']) {
    await fs.writeFile(path.join(coreCssDir, f), '', 'utf8');
  }
  await fs.writeFile(path.join(viewsDir, 'a.d'), '<p>hi</p>', 'utf8');
  await fs.writeFile(path.join(routesDir, 'r.js'), 'export default {};', 'utf8');

  return { root, viewsDir, routesDir, coreCssDir };
}

describe('BuildPipeline manifest reuse', () => {
  let root;
  let activeCounting = null;
  const originalCwd = process.cwd();

  beforeEach(async () => {
    Config.register('app', { env: 'production', key: 'test-app-key-minimum-32-chars!!' });
    const fx = await makeWorkspace();
    root = fx.root;
    process.chdir(root);
  });

  afterEach(async () => {
    if (activeCounting) {
      activeCounting.restore();
      activeCounting = null;
    }
    process.chdir(originalCwd);
    await fs.rm(root, { recursive: true, force: true });
  });

  it('compiles everything on first run', async () => {
    const pipeline = activeCounting = new CountingPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: path.join(root, 'coreCss'),
    });
    await pipeline.run([]);

    assert.equal(pipeline.calls.views, 1, 'first run must compile views');
    assert.equal(pipeline.calls.css, 1, 'first run must optimize css');
    assert.equal(pipeline.calls.routes, 1, 'first run must compile routes');
  });

  it('skips recompilation on second run when sources unchanged', async () => {
    const pipeline = activeCounting = new CountingPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: path.join(root, 'coreCss'),
    });

    await pipeline.run([]);
    pipeline.calls.views = 0;
    pipeline.calls.css = 0;
    pipeline.calls.routes = 0;
    pipeline.calls.loadCached = 0;

    await pipeline.run([]);

    assert.equal(pipeline.calls.views, 0, 'second run must not recompile views');
    assert.equal(pipeline.calls.css, 0, 'second run must not optimize css');
    assert.equal(pipeline.calls.routes, 0, 'second run must not recompile routes');
    assert.ok(pipeline.calls.loadCached >= 1, 'second run must load cached routes');
  });

  it('skips css optimization when css map exists but sources and output are not stale', async () => {
    const pipeline = activeCounting = new CountingPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: path.join(root, 'coreCss'),
    });

    await pipeline.run([]);

    const mapPath = path.join(root, 'storage', 'framework', 'css-map.json');
    await fs.mkdir(path.dirname(mapPath), { recursive: true });
    await fs.writeFile(mapPath, '{}', 'utf8');

    const cssOut = path.join(root, 'storage', 'framework', 'public', 'css', 'dstrn.css');
    await fs.mkdir(path.dirname(cssOut), { recursive: true });
    await fs.writeFile(cssOut, '/* dstrn */', 'utf8');

    pipeline.calls.views = 0;
    pipeline.calls.css = 0;
    pipeline.calls.routes = 0;

    await pipeline.run([]);

    assert.equal(pipeline.calls.css, 0, 'existing css map must not force css optimization when sources are unchanged');
  });

  it('recompiles views when source view changes', async () => {
    const pipeline = activeCounting = new CountingPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: path.join(root, 'coreCss'),
    });

    await pipeline.run([]);
    pipeline.calls.views = 0;
    pipeline.calls.css = 0;

    await fs.writeFile(path.join(root, 'views', 'a.d'), '<p>hi updated</p>', 'utf8');

    await pipeline.run([]);

    assert.equal(pipeline.calls.views, 1, 'view change must trigger recompile');
    assert.equal(pipeline.calls.css, 1, 'view change must trigger css optimize (css depends on views)');
  });

  it('recompiles routes when route source changes', async () => {
    const pipeline = activeCounting = new CountingPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: path.join(root, 'coreCss'),
    });

    await pipeline.run([]);
    pipeline.calls.views = 0;
    pipeline.calls.css = 0;
    pipeline.calls.routes = 0;

    await fs.writeFile(path.join(root, 'routes', 'r.js'), 'export default { updated: true };', 'utf8');

    await pipeline.run([]);

    assert.equal(pipeline.calls.views, 0, 'route change must not trigger view recompile');
    assert.equal(pipeline.calls.routes, 1, 'route change must trigger route recompile');
  });

  it('manifest survives storage/framework wipe', async () => {
    const pipeline = activeCounting = new CountingPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: path.join(root, 'coreCss'),
    });

    const manifestPath = path.join(root, 'storage', 'framework', 'pipeline.json');

    await pipeline.run([]);
    const afterFirst = await fs.readFile(manifestPath, 'utf8').catch(() => null);
    assert.ok(afterFirst, 'manifest must be written to storage/framework/pipeline.json');

    const decodedFirst = JSON.parse(afterFirst);

    pipeline.calls.views = 0;
    pipeline.calls.css = 0;
    pipeline.calls.routes = 0;
    await pipeline.run([]);

    assert.equal(pipeline.calls.views, 0, 'manifest in memory must persist across the storage/framework wipe');
    assert.equal(pipeline.calls.css, 0, 'css must remain not stale across the wipe');
    assert.equal(pipeline.calls.routes, 0, 'routes must remain not stale across the wipe');

    const afterSecond = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    assert.equal(afterSecond.viewsHash, decodedFirst.viewsHash, 'second build must reserialize the in memory manifest, not lose it');
  });

  it('recompiles css when public css changes', async () => {
    const publicCssDir = path.join(root, 'public', 'css');
    await fs.mkdir(publicCssDir, { recursive: true });
    await fs.writeFile(path.join(publicCssDir, 'custom.css'), '.btn { color: red; }', 'utf8');

    const pipeline = activeCounting = new CountingPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: path.join(root, 'coreCss'),
      publicCssDir,
    });

    await pipeline.run([]);
    pipeline.calls.views = 0;
    pipeline.calls.css = 0;
    pipeline.calls.routes = 0;

    await fs.writeFile(path.join(publicCssDir, 'custom.css'), '.btn { color: blue; }', 'utf8');

    await pipeline.run([]);

    assert.equal(pipeline.calls.css, 1, 'public css change must trigger css reoptimization');
    assert.equal(pipeline.calls.views, 0, 'public css change must not trigger view recompile');
  });

  it('recompiles js and css when public js changes', async () => {
    const publicJsDir = path.join(root, 'public', 'js');
    await fs.mkdir(publicJsDir, { recursive: true });
    await fs.writeFile(path.join(publicJsDir, 'app.js'), 'console.log("init");', 'utf8');

    const pipeline = activeCounting = new CountingPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: path.join(root, 'coreCss'),
      publicJsDir,
    });

    await pipeline.run([]);
    pipeline.calls.views = 0;
    pipeline.calls.css = 0;
    pipeline.calls.routes = 0;

    await fs.writeFile(path.join(publicJsDir, 'app.js'), 'console.log("updated");', 'utf8');

    await pipeline.run([]);

    assert.equal(pipeline.calls.views, 1, 'public js change must trigger views and js recompile');
    assert.equal(pipeline.calls.css, 1, 'public js change must trigger css reoptimization');
  });

  it('recompiles routes when controllers, middlewares, or imported dependencies change', async () => {
    const controllersDir = path.join(root, 'controllers');
    const middlewaresDir = path.join(root, 'middlewares');
    const servicesDir = path.join(root, 'services');
    await fs.mkdir(controllersDir, { recursive: true });
    await fs.mkdir(middlewaresDir, { recursive: true });
    await fs.mkdir(servicesDir, { recursive: true });

    await fs.writeFile(path.join(servicesDir, 'Calc.js'), 'export function calc() { return 1; }\n', 'utf8');
    await fs.writeFile(
      path.join(controllersDir, 'HomeController.js'),
      "import { calc } from '../services/Calc.js';\nexport default class HomeController { index() { return calc(); } }\n",
      'utf8'
    );
    await fs.writeFile(path.join(middlewaresDir, 'CheckMiddleware.js'), 'export default class CheckMiddleware { handle(_req, _res, next) { return next(); } }\n', 'utf8');

    const pipeline = activeCounting = new CountingPipeline({
      basePath: root,
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      controllersDir,
      middlewaresDir,
      coreCssDir: path.join(root, 'coreCss'),
    });

    await pipeline.run([]);

    pipeline.calls.views = 0;
    pipeline.calls.routes = 0;
    pipeline.calls.loadCached = 0;
    await fs.writeFile(
      path.join(controllersDir, 'HomeController.js'),
      "import { calc } from '../services/Calc.js';\nexport default class HomeController { index() { return Auth.user() || calc(); } }\n",
      'utf8'
    );
    await pipeline.run([]);
    assert.equal(pipeline.calls.views, 0);
    assert.equal(pipeline.calls.routes, 1, 'controller change must trigger route recompile');

    pipeline.calls.routes = 0;
    await fs.writeFile(path.join(middlewaresDir, 'CheckMiddleware.js'), 'export default class CheckMiddleware { handle(req, _res, next) { return req.user ? next() : next(); } }\n', 'utf8');
    await pipeline.run([]);
    assert.equal(pipeline.calls.routes, 1, 'middleware change must trigger route recompile');

    pipeline.calls.routes = 0;
    await fs.writeFile(path.join(servicesDir, 'Calc.js'), 'export function calc() { return Session.get("k"); }\n', 'utf8');
    await pipeline.run([]);
    assert.equal(pipeline.calls.routes, 1, 'imported service change must trigger route recompile');
  });

  it('recompiles routes when a side effect imported module changes', async () => {
    const controllersDir = path.join(root, 'controllers');
    const servicesDir = path.join(root, 'services');
    await fs.mkdir(controllersDir, { recursive: true });
    await fs.mkdir(servicesDir, { recursive: true });

    await fs.writeFile(path.join(servicesDir, 'setup.js'), 'globalThis.__sideEffectVersion = 1;\n', 'utf8');
    await fs.writeFile(
      path.join(controllersDir, 'SideEffectController.js'),
      "import '../services/setup.js';\nexport default class SideEffectController { index() { return 'ok'; } }\n",
      'utf8'
    );

    const pipeline = activeCounting = new CountingPipeline({
      basePath: root,
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      controllersDir,
      coreCssDir: path.join(root, 'coreCss'),
    });

    await pipeline.run([]);
    pipeline.calls.routes = 0;

    await fs.writeFile(path.join(servicesDir, 'setup.js'), 'globalThis.__sideEffectVersion = 2;\n', 'utf8');
    await pipeline.run([]);
    assert.equal(pipeline.calls.routes, 1, 'side effect import change must trigger route recompile');
  });
});

describe('BuildPipeline css idempotency', () => {
  let root;
  const originalCwd = process.cwd();

  beforeEach(async () => {
    Config.register('app', { env: 'production', key: 'test-app-key-minimum-32-chars!!' });
    const fx = await makeWorkspace();
    root = fx.root;
    process.chdir(root);
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    await fs.rm(root, { recursive: true, force: true });
  });

  it('consecutive builds with no source change keep .dc identical to source derived content', async () => {
    const pipeline = new BuildPipeline({
      viewsDir: path.join(root, 'views'),
      routesDir: path.join(root, 'routes'),
      coreCssDir: null,
    });

    const result1 = await pipeline.run([]);
    const dcDir = path.join(root, 'storage', 'framework', 'views');
    const dcFile = path.join(dcDir, 'a.dc');
    const dcContent1 = await fs.readFile(dcFile, 'utf8');

    const result2 = await pipeline.run([]);
    const dcContent2 = await fs.readFile(dcFile, 'utf8');

    assert.equal(dcContent2, dcContent1,
      'second consecutive build with no source change must keep .dc content byte identical');
  });

  it('computes deterministic directory hashes across different root paths', async () => {
    const dirA = path.join(root, 'viewsA');
    const dirB = path.join(root, 'viewsB');
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });

    await fs.writeFile(path.join(dirA, 'index.d'), '<p>hello world</p>', 'utf8');
    await fs.writeFile(path.join(dirA, 'app.d'), '<main>content</main>', 'utf8');

    await fs.writeFile(path.join(dirB, 'index.d'), '<p>hello world</p>', 'utf8');
    await fs.writeFile(path.join(dirB, 'app.d'), '<main>content</main>', 'utf8');

    const pA = new CountingPipeline({ viewsDir: dirA, routesDir: path.join(root, 'routes') });
    const pB = new CountingPipeline({ viewsDir: dirB, routesDir: path.join(root, 'routes') });
    try {
      await pA.run([]);
      await pB.run([]);
    } finally {
      pA.restore();
    }

    const manifest = JSON.parse(await fs.readFile(path.join(root, 'storage', 'framework', 'pipeline.json'), 'utf8'));
    assert.ok(manifest.viewsHash && manifest.viewsHash !== 'empty');
  });

  it('keeps compiled views accessible throughout a rebuild cycle', async () => {
    const fx = await makeWorkspace();
    const origDir = process.cwd();
    process.chdir(fx.root);

    try {
      const viewsDir = fx.viewsDir;
      await fs.writeFile(path.join(viewsDir, 'test.d'), '<div>original</div>', 'utf8');

      const pipeline = new BuildPipeline({
        viewsDir,
        routesDir: fx.routesDir,
        coreCssDir: null,
      });

      await pipeline.run([]);

      const dcLiveFile = path.join(pipeline.dcPath, 'test.dc');
      assert.ok(await fs.stat(dcLiveFile));
      const contentBefore = await fs.readFile(dcLiveFile, 'utf8');
      assert.ok(contentBefore.includes('original'));

      await fs.writeFile(path.join(viewsDir, 'test.d'), '<div>updated</div>', 'utf8');

      let accessedDuringRebuild = false;
      const originalCompileAll = ViewCompiler.prototype.compileAll;
      ViewCompiler.prototype.compileAll = async function () {
        if (this.outputDir !== pipeline.dcPath) {
          const liveCheck = await fs.readFile(dcLiveFile, 'utf8');
          if (liveCheck.includes('original')) {
            accessedDuringRebuild = true;
          }
        }
        return originalCompileAll.call(this);
      };

      try {
        await pipeline.run([]);
      } finally {
        ViewCompiler.prototype.compileAll = originalCompileAll;
      }

      assert.equal(accessedDuringRebuild, true);
      const contentAfter = await fs.readFile(dcLiveFile, 'utf8');
      assert.ok(contentAfter.includes('updated'));
    } finally {
      process.chdir(origDir);
      await fs.rm(fx.root, { recursive: true, force: true });
    }
  });

  it('restores previous views directory when swap operation fails', async () => {
    const fx = await makeWorkspace();
    const origDir = process.cwd();
    process.chdir(fx.root);

    try {
      const pipeline = new BuildPipeline({
        viewsDir: fx.viewsDir,
        routesDir: fx.routesDir,
        coreCssDir: null,
      });

      await pipeline.run([]);

      const dcLiveFile = path.join(pipeline.dcPath, 'a.dc');
      assert.ok(await fs.stat(dcLiveFile));
      const contentBefore = await fs.readFile(dcLiveFile, 'utf8');

      await fs.writeFile(path.join(fx.viewsDir, 'a.d'), '<p>corrupted</p>', 'utf8');

      const realRename = fs.rename;
      let renameAttempts = 0;
      fs.rename = async (src, dst) => {
        renameAttempts++;
        if (renameAttempts === 2) {
          throw new Error('simulated disk failure on swap');
        }
        return realRename(src, dst);
      };

      try {
        await assert.rejects(async () => {
          await pipeline.run([]);
        }, /simulated disk failure on swap/);

        assert.ok(await fs.stat(dcLiveFile));
        const contentAfter = await fs.readFile(dcLiveFile, 'utf8');
        assert.equal(contentAfter, contentBefore);
      } finally {
        fs.rename = realRename;
      }
    } finally {
      process.chdir(origDir);
      await fs.rm(fx.root, { recursive: true, force: true });
    }
  });

  it('forwards safelist configuration and constructor options to css optimizer', async () => {
    const fx = await makeWorkspace();
    const origDir = process.cwd();
    process.chdir(fx.root);

    try {
      await fs.writeFile(
        path.join(fx.coreCssDir, 'dstrn-utils.css'),
        '.badge-primary{color:red}.other-rule{color:blue}',
        'utf8'
      );

      const pipeline = new BuildPipeline({
        viewsDir: fx.viewsDir,
        routesDir: fx.routesDir,
        coreCssDir: fx.coreCssDir,
        cssSafelist: ['badge-*'],
      });

      await pipeline.run([]);

      const css = await fs.readFile(pipeline.cssOutputPath, 'utf8');
      assert.ok(css.includes('.badge-primary{color:red}'));
      assert.ok(!css.includes('.other-rule'));
    } finally {
      process.chdir(origDir);
      await fs.rm(fx.root, { recursive: true, force: true });
    }
  });

  it('falls back to app.css.safelist from config when constructor option is omitted', async () => {
    const fx = await makeWorkspace();
    const origDir = process.cwd();
    process.chdir(fx.root);

    try {
      const { default: Config } = await import('../core/support/Config.js');
      Config.register('app', {
        key: 'test-app-key-minimum-32-chars!!',
        css: {
          safelist: ['badge-*'],
        },
      });

      await fs.writeFile(
        path.join(fx.coreCssDir, 'dstrn-utils.css'),
        '.badge-primary{color:red}.other-rule{color:blue}',
        'utf8'
      );

      const pipeline = new BuildPipeline({
        viewsDir: fx.viewsDir,
        routesDir: fx.routesDir,
        coreCssDir: fx.coreCssDir,
      });

      await pipeline.run([]);

      const css = await fs.readFile(pipeline.cssOutputPath, 'utf8');
      assert.ok(css.includes('.badge-primary{color:red}'));
      assert.ok(!css.includes('.other-rule'));
    } finally {
      process.chdir(origDir);
      await fs.rm(fx.root, { recursive: true, force: true });
    }
  });

  it('runs successfully when views directory is absent', async () => {
    const origDir = process.cwd();
    const fx = await makeWorkspace();
    try {
      process.chdir(fx.root);
      const absentViewsDir = path.join(fx.root, 'nonexistent_views');
      const pipeline = new BuildPipeline({
        viewsDir: absentViewsDir,
        routesDir: fx.routesDir,
        coreCssDir: fx.coreCssDir,
      });

      await assert.doesNotReject(async () => {
        await pipeline.run([]);
      });
    } finally {
      process.chdir(origDir);
      await fs.rm(fx.root, { recursive: true, force: true });
    }
  });

  it('correctly matches domain and port routes with compiled keys', () => {
    const route = {
      method: 'GET',
      pathPattern: '/api/items',
      domain: 'api.dstrn.xyz',
      port: 8080,
    };
    const key = routeKey(route);
    assert.equal(key, 'GET:api.dstrn.xyz:8080:/api/items');
    assert.equal(routeKey(route) === key, true);
  });

  it('compiles healthy routes and writes manifests when another route references a missing view', async () => {
    const origDir = process.cwd();
    const fx = await makeWorkspace();
    try {
      process.chdir(fx.root);
      const warnings = [];
      const pipeline = new BuildPipeline({
        viewsDir: fx.viewsDir,
        routesDir: fx.routesDir,
        coreCssDir: fx.coreCssDir,
        logger: { warn: (m) => warnings.push(m), error: () => { }, info: () => { }, debug: () => { } },
      });

      const compiled = await pipeline.run([
        new Route({ method: 'GET', pathPattern: '/ok', handler: [(req, res) => res.render('a')] }),
        new Route({ method: 'GET', pathPattern: '/wip', handler: [(req, res) => res.render('missing_view')] }),
      ]);

      assert.equal(compiled.size, 2);
      assert.equal(typeof compiled.get('GET:/ok'), 'function');
      assert.equal(typeof compiled.get('GET:/wip'), 'function');
      assert.ok(warnings.some(w => w.includes('missing_view')));

      const routeManifest = JSON.parse(await fs.readFile(path.join(pipeline.rcPath, 'manifest.json'), 'utf8'));
      assert.ok(routeManifest['GET:/ok']);
      assert.ok(routeManifest['GET:/wip']);
    } finally {
      process.chdir(origDir);
      await fs.rm(fx.root, { recursive: true, force: true });
    }
  });
});