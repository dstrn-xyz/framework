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

import AssetInjector from '../console/commands/Native/AssetInjector.js';
import NativeConfig from '../console/commands/Native/NativeConfig.js';
import Terminal from '../console/Terminal.js';

function makeWorkspace() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-offline-'));
  const projectRoot = path.join(tmp, 'project');
  const runtimesRoot = path.join(tmp, 'runtimes');
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(runtimesRoot, { recursive: true });
  return { tmp, projectRoot, runtimesRoot };
}

function writeStatic(projectRoot, files) {
  const staticDir = path.join(projectRoot, 'native', 'static');
  fs.mkdirSync(staticDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(staticDir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return staticDir;
}

const unsignedPbxproj = [
  'CODE_SIGNING_ALLOWED = NO;',
  'CODE_SIGN_IDENTITY = "-";',
  'CODE_SIGN_STYLE = Manual;',
  'PRODUCT_BUNDLE_IDENTIFIER = com.dframework.app;',
  'CODE_SIGNING_ALLOWED = NO;',
  'CODE_SIGN_IDENTITY = "-";',
  'CODE_SIGN_STYLE = Manual;',
  'PRODUCT_BUNDLE_IDENTIFIER = com.dframework.app;',
  '',
].join('\n');

function writeIosIdentityFixture(work, pbxproj) {
  const iosRuntime = path.join(work.runtimesRoot, 'ios');
  fs.mkdirSync(path.join(iosRuntime, 'dframework.xcodeproj'), { recursive: true });
  fs.writeFileSync(path.join(iosRuntime, 'Info.plist'), '<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n</dict>\n</plist>\n');
  const pbxPath = path.join(iosRuntime, 'dframework.xcodeproj', 'project.pbxproj');
  fs.writeFileSync(pbxPath, pbxproj);
  return { iosRuntime, pbxPath };
}

describe('offline page asset injection', () => {
  let work;

  beforeEach(() => {
    work = makeWorkspace();
  });

  afterEach(() => {
    fs.rmSync(work.tmp, { recursive: true, force: true });
  });

  it('returns the correct target directory per platform', () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    assert.strictEqual(
      injector.staticSiteTargetDir('ios'),
      path.join(work.runtimesRoot, 'dframework', 'static')
    );
    assert.strictEqual(
      injector.staticSiteTargetDir('android'),
      path.join(work.runtimesRoot, 'app', 'src', 'main', 'assets', 'static')
    );
    assert.strictEqual(
      injector.staticSiteTargetDir('desktop'),
      path.join(work.runtimesRoot, 'dist')
    );
    assert.strictEqual(injector.staticSiteTargetDir('unknown'), null);
  });

  it('is a no-op when the project has no native/static directory', async () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('ios');
    assert.ok(!fs.existsSync(injector.staticSiteTargetDir('ios')));
  });

  it('ships framework assets for default runtime offline page when native/static is absent', async () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    const target = injector.staticSiteTargetDir('desktop');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(
      path.join(target, 'index.html'),
      '<link rel="stylesheet" href="./css/dstrn.css"><script src="./js/dstrn.js"></script>'
    );

    await injector.injectStaticSite('desktop');
    assert.ok(fs.existsSync(path.join(target, 'css', 'dstrn.css')));
    assert.ok(fs.existsSync(path.join(target, 'js', 'dstrn.js')));
  });

  it('copies the user static dir and rewrites rootRelative asset paths to relative', async () => {
    writeStatic(work.projectRoot, {
      'index.html': [
        '<!DOCTYPE html>',
        '<html>',
        '<head>',
        '  <link rel="stylesheet" href="/css/dstrn.css">',
        '  <script src="/js/dstrn.js"></script>',
        '</head>',
        '<body>offline</body>',
        '</html>',
      ].join('\n'),
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('ios');

    const target = injector.staticSiteTargetDir('ios');
    assert.ok(fs.existsSync(path.join(target, 'index.html')), 'index.html copied');

    const html = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
    assert.ok(html.includes('href="./css/dstrn.css"'), 'css path rewritten to relative');
    assert.ok(html.includes('src="./js/dstrn.js"'), 'js path rewritten to relative');
    assert.ok(!html.includes('href="/css/'), 'no rootRelative css path stays');
    assert.ok(!html.includes('src="/js/'), 'no rootRelative js path stays');
  });

  it('ships the framework dstrn.css and dstrn.js alongside the offline page', async () => {
    writeStatic(work.projectRoot, {
      'index.html': '<link rel="stylesheet" href="/css/dstrn.css"><script src="/js/dstrn.js">',
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('android');

    const target = injector.staticSiteTargetDir('android');
    assert.ok(fs.existsSync(path.join(target, 'css', 'dstrn.css')), 'framework css shipped');
    assert.ok(fs.existsSync(path.join(target, 'js', 'dstrn.js')), 'framework js shipped');
    const css = fs.readFileSync(path.join(target, 'css', 'dstrn.css'), 'utf8');
    assert.ok(css.length > 0, 'css content non empty');
    const js = fs.readFileSync(path.join(target, 'js', 'dstrn.js'), 'utf8');
    assert.ok(js.length > 0, 'js content non empty');
  });

  it('ships framework fonts with the offline page and rewrites css font urls', async () => {
    writeStatic(work.projectRoot, {
      'index.html': '<link rel="stylesheet" href="/css/dstrn.css">',
    });

    const shadowFontDir = path.join(work.projectRoot, 'storage', 'framework', 'public', 'font');
    for (const platform of ['android', 'ios']) {
      const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
      await injector.injectStaticSite(platform);

      const target = injector.staticSiteTargetDir(platform);
      const shadowFonts = fs.readdirSync(shadowFontDir).filter((f) => f.endsWith('.woff2'));
      assert.ok(shadowFonts.length > 0, 'framework fonts compiled into the shadow');
      for (const font of shadowFonts) {
        assert.ok(fs.existsSync(path.join(target, 'font', font)), `${font} shipped to the ${platform} target`);
      }

      const css = fs.readFileSync(path.join(target, 'css', 'dstrn.css'), 'utf8');
      assert.ok(css.includes('url(../font/'), 'font urls rewritten relative to the css dir');
      assert.ok(!css.includes('url(/font/'), 'no root relative font urls stay');
      assert.ok(!css.includes('url("/font/'), 'no quoted root relative font urls stay');
      assert.ok(!css.includes("url('/font/"), 'no single quoted root relative font urls stay');
    }
  });

  it('rewrites quoted and unquoted font urls without touching other urls', () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    const cssPath = path.join(work.projectRoot, 'dstrn.css');
    fs.writeFileSync(cssPath, [
      'a{src:url(/font/a.woff2)}',
      'b{src:url("/font/b.woff2")}',
      'c{src:url(\'/font/c.woff2\')}',
      'd{background:url(/img/x.png)}',
    ].join('\n'));

    injector.rewriteFontUrls(cssPath);

    const css = fs.readFileSync(cssPath, 'utf8');
    assert.ok(css.includes('url(../font/a.woff2)'), 'unquoted font url rewritten');
    assert.ok(css.includes('url("../font/b.woff2")'), 'double quoted font url rewritten');
    assert.ok(css.includes("url('../font/c.woff2')"), 'single quoted font url rewritten');
    assert.ok(css.includes('url(/img/x.png)'), 'non font urls untouched');
  });

  it('keeps user supplied fonts instead of overwriting them with framework fonts', async () => {
    writeStatic(work.projectRoot, {
      'index.html': '<link rel="stylesheet" href="/css/dstrn.css">',
      'font/dstrn-icons.woff2': 'user font',
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('android');

    const target = injector.staticSiteTargetDir('android');
    assert.strictEqual(fs.readFileSync(path.join(target, 'font', 'dstrn-icons.woff2'), 'utf8'), 'user font');

    const shadowFontDir = path.join(work.projectRoot, 'storage', 'framework', 'public', 'font');
    const frameworkFonts = fs.readdirSync(shadowFontDir).filter((f) => f.endsWith('.woff2') && f !== 'dstrn-icons.woff2');
    assert.ok(frameworkFonts.length > 0, 'other framework fonts exist');
    for (const font of frameworkFonts) {
      assert.ok(fs.existsSync(path.join(target, 'font', font)), `${font} still shipped`);
    }
  });

  it('warns when the shadow font dir is missing', () => {
    const warnings = [];
    const origWarn = Terminal.warn;
    Terminal.warn = (msg) => warnings.push(msg);
    try {
      const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
      const target = path.join(work.projectRoot, 'target');
      fs.mkdirSync(target, { recursive: true });
      injector.copyFrameworkFonts(target);
      assert.strictEqual(warnings.length, 1);
      assert.ok(warnings[0].includes('compiled asset not found: font'));
      assert.ok(!fs.existsSync(path.join(target, 'font')));
    } finally {
      Terminal.warn = origWarn;
    }
  });

  it('does not overwrite a user provided dstrn.css or dstrn.js', async () => {
    writeStatic(work.projectRoot, {
      'index.html': '<link rel="stylesheet" href="/css/dstrn.css"><script src="/js/dstrn.js">',
      'css/dstrn.css': '/* user css */',
      'js/dstrn.js': '/* user js */',
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('ios');

    const target = injector.staticSiteTargetDir('ios');
    const css = fs.readFileSync(path.join(target, 'css', 'dstrn.css'), 'utf8');
    const js = fs.readFileSync(path.join(target, 'js', 'dstrn.js'), 'utf8');
    assert.strictEqual(css, '/* user css */', 'user css preserved');
    assert.strictEqual(js, '/* user js */', 'user js preserved');
  });

  it('does not ship framework assets when the offline page does not reference them', async () => {
    writeStatic(work.projectRoot, {
      'index.html': '<!DOCTYPE html><html><body>no deps</body></html>',
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('ios');

    const target = injector.staticSiteTargetDir('ios');
    assert.ok(!fs.existsSync(path.join(target, 'css', 'dstrn.css')), 'no css shipped when not referenced');
    assert.ok(!fs.existsSync(path.join(target, 'js', 'dstrn.js')), 'no js shipped when not referenced');
    assert.ok(!fs.existsSync(path.join(target, 'font')), 'no fonts shipped when css is not referenced');
  });

  it('desktop target dir resolves to dist not static', async () => {
    writeStatic(work.projectRoot, {
      'index.html': '<link rel="stylesheet" href="/css/dstrn.css"><script src="/js/dstrn.js">',
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('desktop');

    const target = injector.staticSiteTargetDir('desktop');
    assert.ok(target.endsWith(path.join('runtimes', 'dist')), 'desktop target is dist');
    assert.ok(fs.existsSync(path.join(target, 'index.html')));
    assert.ok(fs.existsSync(path.join(target, 'css', 'dstrn.css')));
    assert.ok(fs.existsSync(path.join(target, 'js', 'dstrn.js')));
  });

  it('handles multiple absolute asset references (css, js, both)', async () => {
    writeStatic(work.projectRoot, {
      'index.html': [
        '<link rel="stylesheet" href="/css/dstrn.css">',
        '<link rel="stylesheet" href="/css/dstrn-utils.css">',
        '<script src="/js/dstrn.js"></script>',
        '<script src="/js/components/dComponent.js"></script>',
      ].join('\n'),
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('ios');

    const target = injector.staticSiteTargetDir('ios');
    const html = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
    assert.ok(html.includes('href="./css/dstrn.css"'), 'dstrn.css rewritten');
    assert.ok(html.includes('href="./css/dstrn-utils.css"'), 'dstrn-utils.css rewritten');
    assert.ok(html.includes('src="./js/dstrn.js"'), 'dstrn.js rewritten');
    assert.ok(html.includes('src="./js/components/dComponent.js"'), 'component js rewritten');
  });

  it('preserves already-relative references untouched', async () => {
    writeStatic(work.projectRoot, {
      'index.html': [
        '<link rel="stylesheet" href="./css/dstrn.css">',
        '<script src="./js/dstrn.js"></script>',
      ].join('\n'),
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('ios');

    const target = injector.staticSiteTargetDir('ios');
    const html = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
    assert.ok(html.includes('href="./css/dstrn.css"'), 'relative css preserved');
    assert.ok(html.includes('src="./js/dstrn.js"'), 'relative js preserved');
    assert.ok(fs.existsSync(path.join(target, 'css', 'dstrn.css')), 'css still shipped');
    assert.ok(fs.existsSync(path.join(target, 'js', 'dstrn.js')), 'js still shipped');
  });

  it('instantiates asset injector without throwing type error and resolves tool availability', () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    assert.strictEqual(typeof injector.hasMacOsImageTools(), 'boolean');
    if (process.platform === 'darwin') {
      assert.strictEqual(injector.hasMacOsImageTools(), true);
    } else {
      assert.strictEqual(injector.hasMacOsImageTools(), false);
    }
  });

  it('bundles user components from public/js/components into the shipped js bundle', async () => {
    writeStatic(work.projectRoot, {
      'index.html': '<script src="/js/dstrn.js"></script>',
    });
    const userCompDir = path.join(work.projectRoot, 'public', 'js', 'components');
    fs.mkdirSync(userCompDir, { recursive: true });
    fs.writeFileSync(path.join(userCompDir, 'dMyCustomWidget.js'), 'class dMyCustomWidget extends dComponent { static tag = "d-my-custom-widget"; } dComponent.define(dMyCustomWidget);');

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('ios');

    const target = injector.staticSiteTargetDir('ios');
    const js = fs.readFileSync(path.join(target, 'js', 'dstrn.js'), 'utf8');
    assert.ok(js.includes('dMyCustomWidget'), 'user custom component included in shipped bundle');
  });

  it('always overwrites stale runtime static assets with fresh compiled bundles', async () => {
    writeStatic(work.projectRoot, {
      'index.html': '<script src="/js/dstrn.js"></script>',
    });

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.injectStaticSite('ios');

    const target = injector.staticSiteTargetDir('ios');
    const jsPath = path.join(target, 'js', 'dstrn.js');
    fs.writeFileSync(jsPath, '/* stale bundle */');

    await injector.injectStaticSite('ios');
    const reloaded = fs.readFileSync(jsPath, 'utf8');
    assert.notStrictEqual(reloaded, '/* stale bundle */');
    assert.ok(reloaded.includes('class dComponent'));
  });

  it('warns when compiled shadow asset is missing and avoids fallback', () => {
    const warnings = [];
    const origWarn = Terminal.warn;
    Terminal.warn = (msg) => warnings.push(msg);
    try {
      const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
      const target = injector.staticSiteTargetDir('ios');
      injector.copyFrameworkAsset(target, 'js', 'missing.js');
      assert.strictEqual(warnings.length, 1);
      assert.ok(warnings[0].includes('compiled asset not found: js/missing.js'));
      assert.ok(!fs.existsSync(path.join(target, 'js', 'missing.js')));
    } finally {
      Terminal.warn = origWarn;
    }
  });

  it('injects android colors and themes into res values directory', async () => {
    const androidRuntime = path.join(work.runtimesRoot, 'android');
    const valuesDir = path.join(androidRuntime, 'app', 'src', 'main', 'res', 'values');
    fs.mkdirSync(valuesDir, { recursive: true });
    fs.writeFileSync(path.join(valuesDir, 'themes.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <style name="Theme.App" parent="Theme.AppCompat.NoActionBar">\n    </style>\n</resources>\n');

    const injector = new AssetInjector(work.projectRoot, androidRuntime);
    await injector.init();
    injector.injectAndroidTheme();

    const colorsPath = path.join(valuesDir, 'colors.xml');
    assert.ok(fs.existsSync(colorsPath), 'colors.xml was generated');
    const colors = fs.readFileSync(colorsPath, 'utf8');
    assert.ok(colors.includes('name="colorPrimary"'));
    assert.ok(colors.includes('name="colorBackground"'));

    const themes = fs.readFileSync(path.join(valuesDir, 'themes.xml'), 'utf8');
    assert.ok(themes.includes('android:windowBackground'));
    assert.ok(themes.includes('@color/colorBackground'));
  });

  it('writes ios launch background colorset plist entry and webview background from theme background', async () => {
    const iosRuntime = path.join(work.runtimesRoot, 'ios');
    const dfwDir = path.join(iosRuntime, 'dframework');
    fs.mkdirSync(dfwDir, { recursive: true });
    const vcContent = `class ViewController: UIViewController, WKNavigationDelegate {
        override func viewDidLoad() {
            super.viewDidLoad()
            webView.navigationDelegate = self
        }
    }`;
    fs.writeFileSync(path.join(dfwDir, 'ViewController.swift'), vcContent);
    fs.writeFileSync(
      path.join(iosRuntime, 'Info.plist'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>UILaunchScreen</key>\n\t<dict/>\n</dict>\n</plist>\n'
    );

    const injector = new AssetInjector(work.projectRoot, iosRuntime);
    await injector.init();

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'theme.background') return '#112233';
      if (key === 'splash.background') return '#445566';
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      injector.injectIosTheme();

      const colorset = JSON.parse(fs.readFileSync(
        path.join(dfwDir, 'Assets.xcassets', 'LaunchBackground.colorset', 'Contents.json'),
        'utf8'
      ));
      const components = colorset.colors[0].color.components;
      assert.strictEqual(components.red, '0x11');
      assert.strictEqual(components.green, '0x22');
      assert.strictEqual(components.blue, '0x33');
      assert.strictEqual(components.alpha, '1.000');

      const plist = fs.readFileSync(path.join(iosRuntime, 'Info.plist'), 'utf8');
      assert.ok(plist.includes('<key>UILaunchScreen</key>'));
      assert.ok(plist.includes('<key>UIColorName</key>'));
      assert.ok(plist.includes('<string>LaunchBackground</string>'));

      const swift = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
      assert.ok(swift.includes('webView.backgroundColor = UIColor(red: 0.067, green: 0.133, blue: 0.200, alpha: 1.0)'));
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('allows code signing in the pbxproj without a team id and leaves identity and style untouched', async () => {
    const { iosRuntime, pbxPath } = writeIosIdentityFixture(work, unsignedPbxproj);
    const injector = new AssetInjector(work.projectRoot, iosRuntime);
    await injector.init();

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'ios.teamId') return null;
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      injector.injectIosIdentity();

      const pbxproj = fs.readFileSync(pbxPath, 'utf8');
      assert.strictEqual((pbxproj.match(/CODE_SIGNING_ALLOWED = YES;/g) || []).length, 2);
      assert.strictEqual((pbxproj.match(/CODE_SIGN_IDENTITY = "-";/g) || []).length, 2);
      assert.strictEqual((pbxproj.match(/CODE_SIGN_STYLE = Manual;/g) || []).length, 2);
      assert.ok(!pbxproj.includes('DEVELOPMENT_TEAM'));
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('sets automatic signing and the apple development identity for a valid team id', async () => {
    const { iosRuntime, pbxPath } = writeIosIdentityFixture(work, unsignedPbxproj);
    const injector = new AssetInjector(work.projectRoot, iosRuntime);
    await injector.init();

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'ios.teamId') return 'ABCDE12345';
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      injector.injectIosIdentity();
      const first = fs.readFileSync(pbxPath, 'utf8');
      assert.strictEqual((first.match(/CODE_SIGNING_ALLOWED = YES;/g) || []).length, 2);
      assert.strictEqual((first.match(/CODE_SIGN_STYLE = Automatic;/g) || []).length, 2);
      assert.strictEqual((first.match(/CODE_SIGN_IDENTITY = "Apple Development";/g) || []).length, 2);
      assert.strictEqual((first.match(/DEVELOPMENT_TEAM = ABCDE12345;/g) || []).length, 2);

      injector.injectIosIdentity();
      assert.strictEqual(fs.readFileSync(pbxPath, 'utf8'), first);
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('allows code signing for an invalid team id and leaves identity and style untouched', async () => {
    const { iosRuntime, pbxPath } = writeIosIdentityFixture(work, unsignedPbxproj);
    const injector = new AssetInjector(work.projectRoot, iosRuntime);
    await injector.init();

    const warnings = [];
    const origWarn = Terminal.warn;
    Terminal.warn = (msg) => warnings.push(msg);
    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'ios.teamId') return 'bad-id!';
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      injector.injectIosIdentity();

      const pbxproj = fs.readFileSync(pbxPath, 'utf8');
      assert.strictEqual((pbxproj.match(/CODE_SIGNING_ALLOWED = YES;/g) || []).length, 2);
      assert.strictEqual((pbxproj.match(/CODE_SIGN_IDENTITY = "-";/g) || []).length, 2);
      assert.strictEqual((pbxproj.match(/CODE_SIGN_STYLE = Manual;/g) || []).length, 2);
      assert.ok(!pbxproj.includes('DEVELOPMENT_TEAM'));
      assert.ok(warnings.some((w) => w.includes('ignoring ios.teamId')));
    } finally {
      NativeConfig.get = origGet;
      Terminal.warn = origWarn;
    }
  });

  it('writes android launch background into generated colors and themes and main activity template', async () => {
    const androidRuntime = path.join(work.runtimesRoot, 'android');
    const valuesDir = path.join(androidRuntime, 'app', 'src', 'main', 'res', 'values');
    fs.mkdirSync(valuesDir, { recursive: true });
    fs.writeFileSync(path.join(valuesDir, 'themes.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <style name="Theme.App" parent="Theme.AppCompat.NoActionBar">\n    </style>\n</resources>\n');

    const injector = new AssetInjector(work.projectRoot, androidRuntime);
    await injector.init();

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'theme.background') return '#112233';
      if (key === 'splash.background') return '#445566';
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      injector.injectAndroidTheme();

      const colors = fs.readFileSync(path.join(valuesDir, 'colors.xml'), 'utf8');
      assert.ok(colors.includes('<color name="colorBackground">#FF112233</color>'));

      const themes = fs.readFileSync(path.join(valuesDir, 'themes.xml'), 'utf8');
      assert.ok(themes.includes('<item name="android:windowBackground">@color/colorBackground</item>'));

      const mainActivity = fs.readFileSync(
        path.join(import.meta.dirname, '..', 'runtimes', 'android', 'app', 'src', 'main', 'java', 'com', 'dframework', 'MainActivity.kt'),
        'utf8'
      );
      assert.ok(mainActivity.includes('import androidx.core.content.ContextCompat'));
      assert.ok(mainActivity.includes('webView.setBackgroundColor(ContextCompat.getColor(this, R.color.colorBackground))'));
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('writes android theme colors from defaults when primary is empty and navigation bar is null', async () => {
    const androidRuntime = path.join(work.runtimesRoot, 'android');
    const valuesDir = path.join(androidRuntime, 'app', 'src', 'main', 'res', 'values');
    fs.mkdirSync(valuesDir, { recursive: true });
    fs.writeFileSync(path.join(valuesDir, 'themes.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <style name="Theme.App" parent="Theme.AppCompat.NoActionBar">\n    </style>\n</resources>\n');

    const injector = new AssetInjector(work.projectRoot, androidRuntime);
    await injector.init();

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'theme.primary') return '';
      if (key === 'theme.navigationBar') return null;
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      assert.doesNotThrow(() => injector.injectAndroidTheme());

      const colors = fs.readFileSync(path.join(valuesDir, 'colors.xml'), 'utf8');
      assert.ok(!colors.includes('NaN'));
      assert.ok(colors.includes('<color name="colorPrimary">#FFD3AC5F</color>'));
      assert.ok(colors.includes('<color name="colorAccent">#FFD3AC5F</color>'));
      assert.ok(colors.includes('<color name="colorPrimaryDark">'));
      assert.ok(colors.includes('<color name="colorNavigationBar">#FF0A0A0A</color>'));
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('injects ios document start launch background idempotently and falls back to splash hex', async () => {
    const iosRuntime = path.join(work.runtimesRoot, 'ios');
    const dfwDir = path.join(iosRuntime, 'dframework');
    fs.mkdirSync(dfwDir, { recursive: true });
    const vcContent = `class ViewController: UIViewController, WKNavigationDelegate {
        override func viewDidLoad() {
            super.viewDidLoad()
            self.view.backgroundColor = UIColor(red: NaN, green: NaN, blue: NaN, alpha: 1.0)
            config.userContentController.addUserScript(consoleScript)
            webView.backgroundColor = UIColor(red: NaN, green: NaN, blue: NaN, alpha: 1.0)
            webView.navigationDelegate = self
        }
    }`;
    fs.writeFileSync(path.join(dfwDir, 'ViewController.swift'), vcContent);

    const injector = new AssetInjector(work.projectRoot, iosRuntime);
    await injector.init();

    const origGet = NativeConfig.get;
    const countOf = (text, needle) => text.split(needle).length - 1;

    try {
      NativeConfig.get = (key, fallback) => {
        if (key === 'theme.background') return '#112233';
        if (key === 'splash.background') return '#445566';
        return origGet.call(NativeConfig, key, fallback);
      };
      injector.injectIosTheme();
      injector.injectIosTheme();

      let swift = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
      assert.strictEqual(countOf(swift, 'webView.isOpaque = false'), 1);
      assert.strictEqual(countOf(swift, 'let launchBackgroundCss = "html{background-color:#112233!important}body{background-color:#112233!important}"'), 1);
      assert.strictEqual(countOf(swift, '#112233'), 2);
      assert.strictEqual(countOf(swift, 'let launchBackgroundCss = '), 1);
      assert.strictEqual(countOf(swift, 'let launchBackgroundScript = '), 1);
      assert.ok(swift.includes("let launchBackgroundScript = WKUserScript(source: \"(function(){var s=document.createElement('style');s.textContent='\\(launchBackgroundCss)';(document.head||document.documentElement).appendChild(s);})();\", injectionTime: .atDocumentStart, forMainFrameOnly: true)"));
      assert.strictEqual(countOf(swift, 'config.userContentController.addUserScript(launchBackgroundScript)'), 1);
      assert.ok(!swift.includes('NaN'));
      assert.ok(swift.includes('self.view.backgroundColor = UIColor(red: 0.067, green: 0.133, blue: 0.200, alpha: 1.0)'));
      assert.ok(swift.includes('webView.backgroundColor = UIColor(red: 0.067, green: 0.133, blue: 0.200, alpha: 1.0)'));

      NativeConfig.get = (key, fallback) => {
        if (key === 'theme.background') return '';
        if (key === 'splash.background') return '#445566';
        return origGet.call(NativeConfig, key, fallback);
      };
      injector.injectIosTheme();

      swift = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
      assert.strictEqual(countOf(swift, 'let launchBackgroundCss = "html{background-color:#445566!important}body{background-color:#445566!important}"'), 1);
      assert.strictEqual(countOf(swift, '#445566'), 2);
      assert.ok(!swift.includes('#112233'));
      assert.strictEqual(countOf(swift, 'webView.isOpaque = false'), 1);
      assert.strictEqual(countOf(swift, 'let launchBackgroundCss = '), 1);
      assert.strictEqual(countOf(swift, 'let launchBackgroundScript = '), 1);
      assert.strictEqual(countOf(swift, 'config.userContentController.addUserScript(launchBackgroundScript)'), 1);
      assert.ok(!swift.includes('NaN'));
      assert.ok(swift.includes('self.view.backgroundColor = UIColor(red: 0.267, green: 0.333, blue: 0.400, alpha: 1.0)'));

      NativeConfig.get = (key, fallback) => {
        if (key === 'theme.background') return null;
        if (key === 'splash.background') return '#445566';
        return origGet.call(NativeConfig, key, fallback);
      };
      assert.doesNotThrow(() => injector.injectIosTheme());

      swift = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
      assert.ok(!swift.includes('NaN'));
      assert.ok(swift.includes('self.view.backgroundColor = UIColor(red: 0.267, green: 0.333, blue: 0.400, alpha: 1.0)'));
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('splices android launch background into copied main activity template idempotently', async () => {
    const androidRuntime = path.join(work.runtimesRoot, 'android');
    const valuesDir = path.join(androidRuntime, 'app', 'src', 'main', 'res', 'values');
    fs.mkdirSync(valuesDir, { recursive: true });
    fs.writeFileSync(path.join(valuesDir, 'themes.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <style name="Theme.App" parent="Theme.AppCompat.NoActionBar">\n    </style>\n</resources>\n');

    const mainDest = path.join(androidRuntime, 'app', 'src', 'main', 'java', 'com', 'dframework', 'MainActivity.kt');
    fs.mkdirSync(path.dirname(mainDest), { recursive: true });
    fs.copyFileSync(
      path.join(import.meta.dirname, '..', 'runtimes', 'android', 'app', 'src', 'main', 'java', 'com', 'dframework', 'MainActivity.kt'),
      mainDest
    );

    const injector = new AssetInjector(work.projectRoot, androidRuntime);
    await injector.init();

    const origGet = NativeConfig.get;
    const countOf = (text, needle) => text.split(needle).length - 1;

    try {
      NativeConfig.get = (key, fallback) => {
        if (key === 'theme.background') return '#112233';
        if (key === 'splash.background') return '#445566';
        return origGet.call(NativeConfig, key, fallback);
      };
      injector.injectAndroidTheme();
      injector.injectAndroidTheme();

      const kt = fs.readFileSync(mainDest, 'utf8');
      assert.strictEqual(countOf(kt, 'val launchBackgroundCss = "(function(){var s=document.createElement(\'style\');s.textContent=\'html{background-color:#112233!important}body{background-color:#112233!important}\';(document.head||document.documentElement).appendChild(s);})();"'), 1);
      assert.strictEqual(countOf(kt, '#112233'), 2);
      assert.strictEqual(countOf(kt, 'view?.evaluateJavascript(launchBackgroundCss, null)'), 1);
      assert.ok(kt.indexOf('override fun onPageStarted') >= 0);
      assert.ok(kt.indexOf('override fun onPageStarted') < kt.indexOf('view?.evaluateJavascript(launchBackgroundCss, null)'));
      assert.ok(kt.indexOf('view?.evaluateJavascript(launchBackgroundCss, null)') < kt.indexOf('override fun onPageCommitVisible'));
      assert.ok(!kt.includes('#445566'));
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('writes desktop launch background into tauri window backgroundColor', async () => {
    const tauriDir = path.join(work.runtimesRoot, 'src-tauri');
    fs.mkdirSync(tauriDir, { recursive: true });
    fs.writeFileSync(path.join(tauriDir, 'tauri.conf.json'), JSON.stringify({ build: {}, app: { windows: [{}] } }));

    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.init();

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'theme.background') return '#112233';
      if (key === 'splash.background') return '#445566';
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      injector.injectDesktopIdentity(tauriDir);

      const conf = JSON.parse(fs.readFileSync(path.join(tauriDir, 'tauri.conf.json'), 'utf8'));
      assert.strictEqual(conf.app.windows[0].backgroundColor, '#112233');
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('prefers theme background over splash background for the launch color and falls back when theme is empty', async () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    await injector.init();

    const origGet = NativeConfig.get;
    try {
      NativeConfig.get = (key, fallback) => {
        if (key === 'theme.background') return '#112233';
        if (key === 'splash.background') return '#445566';
        return origGet.call(NativeConfig, key, fallback);
      };
      assert.strictEqual(injector.launchColor(), '#112233');

      NativeConfig.get = (key, fallback) => {
        if (key === 'theme.background') return '';
        if (key === 'splash.background') return '#445566';
        return origGet.call(NativeConfig, key, fallback);
      };
      assert.strictEqual(injector.launchColor(), '#445566');
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('updates ios splash overlay properties in ViewController.swift', async () => {
    const iosRuntime = path.join(work.runtimesRoot, 'ios');
    const dfwDir = path.join(iosRuntime, 'dframework');
    fs.mkdirSync(dfwDir, { recursive: true });
    const vcContent = `class ViewController: UIViewController {
        let splashOverlay = UIView(frame: self.view.bounds)
        splashOverlay.backgroundColor = UIColor(red: NaN, green: NaN, blue: NaN, alpha: 1.0)
        let iconSize: CGFloat = min(self.view.bounds.width, self.view.bounds.height) * 0.3
        self.view.addSubview(splashOverlay)
        if let splash = self.view.viewWithTag(999) {
            UIView.animate(withDuration: 0.3, animations: {
                splash.alpha = 0
            })
        }
    }`;
    fs.writeFileSync(path.join(dfwDir, 'ViewController.swift'), vcContent);

    const injector = new AssetInjector(work.projectRoot, iosRuntime);
    await injector.init();

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'splash.background') return '';
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      injector.injectIosSplash();
    } finally {
      NativeConfig.get = origGet;
    }

    const updated = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
    assert.ok(!updated.includes('NaN'));
    assert.ok(updated.includes('splashOverlay.backgroundColor = UIColor(red: 0.039, green: 0.039, blue: 0.039, alpha: 1.0)'));
    assert.ok(updated.includes('let iconSize: CGFloat = min'));
    assert.ok(updated.includes('UIView.animate(withDuration:'));
  });

  it('handles delimiter markers in ViewController.swift and toggles splash reentrantly', async () => {
    const iosRuntime = path.join(work.runtimesRoot, 'ios');
    const dfwDir = path.join(iosRuntime, 'dframework');
    fs.mkdirSync(dfwDir, { recursive: true });
    const vcContent = `class ViewController: UIViewController {
        // @@DSTRN_SPLASH_START@@
        let splashOverlay = UIView(frame: self.view.bounds)
        self.view.addSubview(splashOverlay)
        // @@DSTRN_SPLASH_END@@
        // @@DSTRN_SPLASH_ANIMATE_START@@
        if let splash = self.view.viewWithTag(999) {
            UIView.animate(withDuration: 0.3, animations: { splash.alpha = 0 })
        }
        // @@DSTRN_SPLASH_ANIMATE_END@@
    }`;
    fs.writeFileSync(path.join(dfwDir, 'ViewController.swift'), vcContent);

    const injector = new AssetInjector(work.projectRoot, iosRuntime);
    await injector.init();

    injector.injectIosSplash();
    let content = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
    assert.ok(content.includes('@@DSTRN_SPLASH_START@@'));
    assert.ok(content.includes('splashOverlay.backgroundColor = UIColor'));

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'splash.enabled') return false;
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      injector.injectIosSplash();
      content = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
      assert.ok(content.includes('@@DSTRN_SPLASH_START@@'));
      assert.ok(content.includes('@@DSTRN_SPLASH_END@@'));
      assert.ok(!content.includes('splashOverlay.backgroundColor'));
      assert.ok(!content.includes('UIView.animate'));

      NativeConfig.get = (key, fallback) => {
        if (key === 'splash.enabled') return true;
        return origGet.call(NativeConfig, key, fallback);
      };

      injector.injectIosSplash();
      content = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
      assert.ok(content.includes('splashOverlay.backgroundColor = UIColor'));
      assert.ok(content.includes('UIView.animate(withDuration:'));
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('disables ios splash without delimiters without leaving orphaned braces', async () => {
    const iosRuntime = path.join(work.runtimesRoot, 'ios');
    const dfwDir = path.join(iosRuntime, 'dframework');
    fs.mkdirSync(dfwDir, { recursive: true });
    const vcContent = `class ViewController: UIViewController {
        let splashOverlay = UIView(frame: self.view.bounds)
        self.view.addSubview(splashOverlay)
        if let splash = self.view.viewWithTag(999) {
            UIView.animate(withDuration: 0.3, animations: {
                splash.alpha = 0
            }, completion: { _ in
                splash.removeFromSuperview()
            })
        }
        NSLog("[dstrn] webview ready")
    }`;
    fs.writeFileSync(path.join(dfwDir, 'ViewController.swift'), vcContent);

    const origGet = NativeConfig.get;
    NativeConfig.get = (key, fallback) => {
      if (key === 'splash.enabled') return false;
      return origGet.call(NativeConfig, key, fallback);
    };

    try {
      const injector = new AssetInjector(work.projectRoot, iosRuntime);
      await injector.init();
      injector.injectIosSplash();

      const updated = fs.readFileSync(path.join(dfwDir, 'ViewController.swift'), 'utf8');
      assert.ok(!updated.includes('splashOverlay'));
      assert.ok(!updated.includes('UIView.animate'));
      const opens = (updated.match(/\{/g) || []).length;
      const closes = (updated.match(/\}/g) || []).length;
      assert.strictEqual(opens, closes);
    } finally {
      NativeConfig.get = origGet;
    }
  });

  it('resizes png icons using pngjs fallback when macos tools are unavailable', async () => {
    const { PNG } = await import('pngjs');
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot, { macosImageToolsAvailable: false });

    const srcPng = new PNG({ width: 10, height: 10 });
    for (let i = 0; i < srcPng.data.length; i += 4) {
      srcPng.data[i] = 255;
      srcPng.data[i + 1] = 0;
      srcPng.data[i + 2] = 0;
      srcPng.data[i + 3] = 255;
    }
    const srcPath = path.join(work.projectRoot, 'test_icon.png');
    const outPath = path.join(work.projectRoot, 'test_resized.png');
    fs.writeFileSync(srcPath, PNG.sync.write(srcPng));

    await injector.resizeIconToFile(srcPath, outPath, 24);
    assert.ok(fs.existsSync(outPath));

    const outPng = PNG.sync.read(fs.readFileSync(outPath));
    assert.strictEqual(outPng.width, 24);
    assert.strictEqual(outPng.height, 24);
  });

  it('escapes backslashes and double quotes in allowed origins across platforms', async () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    injector.allowedOriginsList = () => ['https://example.com\\test"origin'];

    const iosDir = path.join(work.runtimesRoot, 'dframework');
    fs.mkdirSync(iosDir, { recursive: true });
    const vcPath = path.join(iosDir, 'ViewController.swift');
    fs.writeFileSync(vcPath, 'targetUrl = ""\nvar allowedOrigins: Set<String> = []\n');

    injector.injectTargetUrl('ios');
    const swift = fs.readFileSync(vcPath, 'utf8');
    assert.ok(swift.includes('"https://example.com\\\\test\\"origin"'));

    const androidDir = path.join(work.runtimesRoot, 'app', 'src', 'main', 'java', 'com', 'dframework');
    fs.mkdirSync(androidDir, { recursive: true });
    const mainKtPath = path.join(androidDir, 'MainActivity.kt');
    fs.writeFileSync(mainKtPath, 'b.allowedOrigins = emptySet()\n');

    injector.injectTargetUrl('android');
    const kt = fs.readFileSync(mainKtPath, 'utf8');
    assert.ok(kt.includes('setOf("https://example.com\\\\test\\"origin")'));

    const desktopDir = path.join(work.runtimesRoot, 'src-tauri', 'src');
    fs.mkdirSync(desktopDir, { recursive: true });
    const mainRsPath = path.join(desktopDir, 'main.rs');
    fs.writeFileSync(mainRsPath, '/* @dstrn-allowed-origins */ /* @end-dstrn-allowed-origins */\n');

    injector.injectTargetUrl('desktop');
    const rs = fs.readFileSync(mainRsPath, 'utf8');
    assert.ok(rs.includes('"https://example.com\\\\test\\"origin"'));
  });

  it('threads the platform through target url and allowed origin resolution', () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot);
    const urlPlatforms = [];
    const originPlatforms = [];
    const origResolveUrl = NativeConfig.resolveUrl;
    const origResolveAllowedOrigins = NativeConfig.resolveAllowedOrigins;
    NativeConfig.resolveUrl = (platform) => {
      urlPlatforms.push(platform);
      return 'http://localhost:8250/m';
    };
    NativeConfig.resolveAllowedOrigins = (platform) => {
      originPlatforms.push(platform);
      return ['http://localhost:8250'];
    };

    try {
      const iosDir = path.join(work.runtimesRoot, 'dframework');
      fs.mkdirSync(iosDir, { recursive: true });
      fs.writeFileSync(path.join(iosDir, 'ViewController.swift'), 'targetUrl = ""\nvar allowedOrigins: Set<String> = []\n');
      injector.injectTargetUrl('ios');

      const valuesDir = path.join(work.runtimesRoot, 'app', 'src', 'main', 'res', 'values');
      fs.mkdirSync(valuesDir, { recursive: true });
      fs.writeFileSync(path.join(valuesDir, 'strings.xml'), '<resources>\n</resources>\n');
      const androidDir = path.join(work.runtimesRoot, 'app', 'src', 'main', 'java', 'com', 'dframework');
      fs.mkdirSync(androidDir, { recursive: true });
      fs.writeFileSync(path.join(androidDir, 'MainActivity.kt'), 'b.allowedOrigins = emptySet()\n');
      injector.injectTargetUrl('android');

      const tauriDir = path.join(work.runtimesRoot, 'src-tauri');
      fs.mkdirSync(path.join(tauriDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tauriDir, 'tauri.conf.json'), '{"build":{}}');
      fs.writeFileSync(path.join(tauriDir, 'src', 'main.rs'), '/* @dstrn-allowed-origins */ /* @end-dstrn-allowed-origins */\n');
      injector.injectTargetUrl('desktop');

      injector.injectTargetUrl('desktop', 'http://127.0.0.1:9000/override');

      assert.deepStrictEqual(urlPlatforms, ['ios', 'android', 'desktop'], 'override url skips url resolution');
      assert.deepStrictEqual(originPlatforms, ['ios', 'android', 'desktop', 'desktop'], 'origins resolve per platform');
    } finally {
      NativeConfig.resolveUrl = origResolveUrl;
      NativeConfig.resolveAllowedOrigins = origResolveAllowedOrigins;
    }

    const swift = fs.readFileSync(path.join(work.runtimesRoot, 'dframework', 'ViewController.swift'), 'utf8');
    assert.ok(swift.includes('targetUrl = "http://localhost:8250/m"'));
    const strings = fs.readFileSync(path.join(work.runtimesRoot, 'app', 'src', 'main', 'res', 'values', 'strings.xml'), 'utf8');
    assert.ok(strings.includes('http://localhost:8250/m'));
    const conf = JSON.parse(fs.readFileSync(path.join(work.runtimesRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    assert.strictEqual(conf.build.devUrl, 'http://127.0.0.1:9000/override');
  });

  it('reuses pre generated sizes and deduplicates matching icon mappings in generateIcns', async () => {
    const injector = new AssetInjector(work.projectRoot, work.runtimesRoot, { macosImageToolsAvailable: true });

    const iconsDir = path.join(work.projectRoot, 'test_desktop_icons');
    fs.mkdirSync(iconsDir, { recursive: true });
    const sourcePng = path.join(iconsDir, '_src_rgba.png');
    fs.writeFileSync(sourcePng, Buffer.from('fake'));

    fs.writeFileSync(path.join(iconsDir, '32x32.png'), Buffer.from('32'));
    fs.writeFileSync(path.join(iconsDir, '128x128.png'), Buffer.from('128'));
    fs.writeFileSync(path.join(iconsDir, '256x256.png'), Buffer.from('256'));
    fs.writeFileSync(path.join(iconsDir, '512x512.png'), Buffer.from('512'));

    const resizedSizes = [];
    injector.resizeIconToFile = async (src, dest, size) => {
      resizedSizes.push(size);
      fs.writeFileSync(dest, Buffer.from(`resized-${size}`));
    };

    const outIcns = path.join(iconsDir, 'icon.icns');
    await injector.generateIcns(iconsDir, outIcns);

    assert.deepStrictEqual(resizedSizes, [16, 64, 1024]);
  });
});

describe('asset injector orchestrators', () => {
  let work;

  beforeEach(() => {
    work = makeWorkspace();
  });

  afterEach(() => {
    fs.rmSync(work.tmp, { recursive: true, force: true });
  });

  function copyRuntime(platform) {
    const source = path.join(import.meta.dirname, '..', 'runtimes', platform);
    const dest = path.join(work.tmp, `runtime-${platform}`);
    fs.cpSync(source, dest, { recursive: true });
    return dest;
  }

  it('injectIos runs icons identity theme splash static and polyfill injection', async () => {
    const iosRuntime = copyRuntime('ios');
    const injector = new AssetInjector(work.projectRoot, iosRuntime, { macosImageToolsAvailable: false });
    await injector.injectIos();

    assert.ok(fs.existsSync(path.join(iosRuntime, 'icon.png')), 'root icon must be copied from the project icon');
    const iconSetDir = path.join(iosRuntime, 'dframework', 'Assets.xcassets', 'AppIcon.appiconset');
    assert.ok(fs.existsSync(path.join(iconSetDir, 'Contents.json')), 'appiconset contents must be written');
    assert.ok(fs.existsSync(path.join(iconSetDir, 'icon_1024.png')), 'resized app icons must be generated');

    const plist = fs.readFileSync(path.join(iosRuntime, 'Info.plist'), 'utf8');
    assert.ok(plist.includes('CFBundleDisplayName'), plist.slice(0, 400));
    assert.ok(plist.includes('com.dframework.app'), 'bundle identifier must be injected');

    const swift = fs.readFileSync(path.join(iosRuntime, 'dframework', 'ViewController.swift'), 'utf8');
    assert.ok(swift.includes('preferredStatusBarStyle'), 'theme injection must reach the view controller');
  });

  it('injectAndroid runs icons identity theme static and polyfill injection', async () => {
    const androidRuntime = copyRuntime('android');
    const injector = new AssetInjector(work.projectRoot, androidRuntime, { macosImageToolsAvailable: false });
    await injector.injectAndroid();

    const resDir = path.join(androidRuntime, 'app', 'src', 'main', 'res');
    for (const bucket of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
      assert.ok(fs.existsSync(path.join(resDir, `mipmap-${bucket}`, 'ic_launcher.png')), `ic_launcher must be generated for ${bucket}`);
    }

    const strings = fs.readFileSync(path.join(resDir, 'values', 'strings.xml'), 'utf8');
    assert.ok(strings.includes('app_name'), strings);

    const gradle = fs.readFileSync(path.join(androidRuntime, 'app', 'build.gradle'), 'utf8');
    assert.ok(gradle.includes('com.dframework.app'), 'application id must be injected into build.gradle');
  });

  it('injectDesktop runs icons including ico identity static and polyfill injection', async () => {
    const desktopRuntime = copyRuntime('desktop');
    const injector = new AssetInjector(work.projectRoot, desktopRuntime, { macosImageToolsAvailable: false });
    await injector.injectDesktop();

    const iconsDir = path.join(desktopRuntime, 'src-tauri', 'icons');
    for (const file of ['32x32.png', '128x128.png', '256x256.png', '512x512.png', 'icon.png', 'icon.ico']) {
      const full = path.join(iconsDir, file);
      assert.ok(fs.existsSync(full), `${file} must be generated`);
      assert.ok(fs.statSync(full).size > 0, `${file} must not be empty`);
    }

    const conf = JSON.parse(fs.readFileSync(path.join(desktopRuntime, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    assert.equal(conf.identifier, 'com.dframework.app');
    assert.ok(conf.productName, 'product name must be set from native config');
  });
});