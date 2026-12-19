/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { test } from 'node:test';
import assert from 'assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import NativeConfig from '../console/commands/Native/NativeConfig.js';
import AssetInjector from '../console/commands/Native/AssetInjector.js';
import Terminal from '../console/Terminal.js';

function makeProject(configSource) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-icon-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  if (configSource !== undefined) {
    fs.writeFileSync(path.join(root, 'config', 'native.js'), configSource);
  }
  return root;
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function captureWarnings() {
  const warnings = [];
  const orig = Terminal.warn;
  Terminal.warn = (msg) => warnings.push(String(msg));
  return { warnings, restore: () => { Terminal.warn = orig; } };
}

test('resolveIcon prefers the platform source and falls back to the global icon source', async () => {
  const root = makeProject(`export default {
    icon: { source: 'assets/global.png' },
    ios: { icon: { source: 'assets/ios.png' } },
  };`);
  try {
    NativeConfig.reset();
    await NativeConfig.load(root);
    const base = fs.realpathSync(root);

    assert.deepEqual(NativeConfig.resolveIcon('ios'), { source: path.join(base, 'assets/ios.png') });
    assert.deepEqual(NativeConfig.resolveIcon('android'), { source: path.join(base, 'assets/global.png') });
  } finally {
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('getIconPath falls back to the global icon and warns when the platform source is missing', async () => {
  const root = makeProject(`export default {
    icon: { source: 'assets/global.png' },
    ios: { icon: { source: 'assets/missing-ios.png' } },
  };`);
  try {
    writeFile(root, 'assets/global.png', 'global');
    const base = fs.realpathSync(root);
    const capture = captureWarnings();
    try {
      NativeConfig.reset();
      const injector = new AssetInjector(root, path.join(root, 'runtimes'), { macosImageToolsAvailable: false });
      await injector.init();

      assert.equal(injector.getIconPath('ios'), path.join(base, 'assets/global.png'));
      assert.ok(capture.warnings.some((w) => w.includes('ios') && w.includes('missing-ios.png')));

      writeFile(root, 'assets/missing-ios.png', 'ios');
      capture.warnings.length = 0;
      assert.equal(injector.getIconPath('ios'), path.join(base, 'assets/missing-ios.png'));
      assert.deepEqual(capture.warnings, []);
    } finally {
      capture.restore();
    }
  } finally {
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('getIconPath warns and skips a .icon bundle configured for android', async () => {
  const root = makeProject(`export default {
    android: { icon: { source: 'assets/Brand.icon' } },
  };`);
  try {
    writeFile(root, 'assets/Brand.icon/icon.json', JSON.stringify({ groups: [{ layers: [{ name: 'fg' }] }] }));
    const capture = captureWarnings();
    try {
      NativeConfig.reset();
      const injector = new AssetInjector(root, path.join(root, 'runtimes'), { macosImageToolsAvailable: false });
      await injector.init();

      const resolved = injector.getIconPath('android');
      assert.ok(!resolved.endsWith('.icon'), 'directory source is not used for android');
      assert.ok(capture.warnings.some((w) => w.includes('android') && w.includes('unusable')));

      assert.equal(AssetInjector.resolveIconKind('android', path.join(root, 'assets', 'Brand.icon')), 'unsupported');
      assert.equal(AssetInjector.resolveIconKind('ios', path.join(root, 'assets', 'Brand.icon')), 'bundle');
    } finally {
      capture.restore();
    }
  } finally {
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('injectIosIcons installs the bundle loose in the source folder and keeps a single-size fallback appiconset', async () => {
  const root = makeProject();
  try {
    const runtime = path.join(root, 'runtimes', 'ios');
    const assets = path.join(runtime, 'dframework', 'Assets.xcassets');
    const sourceDir = path.join(runtime, 'dframework');
    writeFile(assets, 'AppIcon.appiconset/Contents.json', '{}');
    writeFile(assets, 'AppIcon.icon/stale-layer.png', 'stale');
    writeFile(sourceDir, 'AppIcon.icon/leftover.png', 'leftover');

    const bundle = path.join(root, 'assets', 'Brand.icon');
    writeFile(bundle, 'icon.json', JSON.stringify({ groups: [{ layers: [{ name: 'foreground' }] }] }));
    writeFile(bundle, 'foreground.png', 'layer v1');

    const injector = new AssetInjector(root, runtime, { macosImageToolsAvailable: false });
    await injector.init();
    await injector.injectIosIcons(bundle);

    assert.ok(fs.existsSync(path.join(sourceDir, 'AppIcon.icon', 'icon.json')), 'bundle sits loose in the source folder');
    assert.ok(fs.existsSync(path.join(sourceDir, 'AppIcon.icon', 'foreground.png')));
    assert.ok(!fs.existsSync(path.join(sourceDir, 'AppIcon.icon', 'leftover.png')), 'stale bundle files are removed');
    assert.ok(!fs.existsSync(path.join(assets, 'AppIcon.icon')), 'no bundle is left inside the catalog');
    const fallbackContents = JSON.parse(fs.readFileSync(path.join(assets, 'AppIcon.appiconset', 'Contents.json'), 'utf8'));
    assert.equal(fallbackContents.images.length, 1);
    assert.equal(fallbackContents.images[0].filename, 'icon_1024.png');
    assert.ok(fs.existsSync(path.join(assets, 'AppIcon.appiconset', 'icon_1024.png')));
    assert.ok(fs.existsSync(path.join(assets, 'Contents.json')), 'catalog root contents are ensured');

    fs.rmSync(path.join(bundle, 'foreground.png'));
    writeFile(bundle, 'background.png', 'layer v2');
    writeFile(sourceDir, 'AppIcon.icon/leftover.png', 'leftover');
    await injector.injectIosIcons(bundle);

    assert.ok(fs.existsSync(path.join(sourceDir, 'AppIcon.icon', 'background.png')));
    assert.ok(!fs.existsSync(path.join(sourceDir, 'AppIcon.icon', 'foreground.png')), 'old bundle layer is gone after re-copy');
    assert.ok(!fs.existsSync(path.join(sourceDir, 'AppIcon.icon', 'leftover.png')), 'leftover file is gone after re-copy');
  } finally {
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('injectIosIcons wires the catalog and loose bundle into the pbxproj and unwires on raster', async () => {
  const root = makeProject();
  try {
    const runtime = path.join(root, 'runtimes', 'ios');
    const sourceDir = path.join(runtime, 'dframework');
    const pbxPath = writeFile(runtime, 'dframework.xcodeproj/project.pbxproj', [
      '\t\tPF12C3D4E5F60708090A0B0C /* polyfill in Resources */ = {isa = PBXBuildFile; fileRef = PF12C3D4E5F60708090A0B0D /* polyfill */; };',
      '/* End PBXBuildFile section */',
      '\t\tPF12C3D4E5F60708090A0B0D /* polyfill */ = {isa = PBXFileReference; lastKnownFileType = folder; path = polyfill; sourceTree = "<group>"; };',
      '/* End PBXFileReference section */',
      '\t\t\t\tPF12C3D4E5F60708090A0B0D /* polyfill */,',
      '\t\t\t\tPF12C3D4E5F60708090A0B0C /* polyfill in Resources */,',
      '\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.example.app;',
      ''
    ].join('\n'));

    const bundle = path.join(root, 'assets', 'Brand.icon');
    writeFile(bundle, 'icon.json', JSON.stringify({ groups: [{ layers: [{ name: 'foreground' }] }] }));
    writeFile(bundle, 'foreground.png', 'layer');

    const injector = new AssetInjector(root, runtime, { macosImageToolsAvailable: false });
    await injector.init();
    await injector.injectIosIcons(bundle);

    let pbxproj = fs.readFileSync(pbxPath, 'utf8');
    assert.ok(pbxproj.includes('folder.iconcomposer.icon'), 'loose bundle file reference is wired');
    assert.ok(pbxproj.includes('AppIcon.icon in Resources'), 'loose bundle is in the resources phase');
    assert.ok(pbxproj.includes('Assets.xcassets'), 'catalog reference is wired');
    assert.ok(pbxproj.includes('path = static;'), 'fallback static folder reference is wired');
    assert.ok(pbxproj.includes('static in Resources'), 'fallback static folder is in the resources phase');
    assert.ok(pbxproj.includes('ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;'), 'app icon name is set');

    const rasterSource = path.join(root, 'runtimes', 'assets', 'icon.png');
    fs.mkdirSync(path.dirname(rasterSource), { recursive: true });
    fs.copyFileSync(new URL('../runtimes/assets/icon.png', import.meta.url), rasterSource);
    await injector.injectIosIcons(rasterSource);

    pbxproj = fs.readFileSync(pbxPath, 'utf8');
    assert.ok(!pbxproj.includes('folder.iconcomposer.icon'), 'loose bundle wiring is removed for raster');
    assert.ok(!fs.existsSync(path.join(sourceDir, 'AppIcon.icon')), 'loose bundle is removed for raster');
    assert.ok(pbxproj.includes('ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;'), 'app icon name stays for the raster set');
    assert.ok(pbxproj.includes('path = static;'), 'fallback static folder reference stays for the raster set');
  } finally {
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('injectIosIcons warns and generates sizes for malformed .icon bundles', async () => {
  const cases = ['not json', '{}'];
  for (const content of cases) {
    const root = makeProject();
    const capture = captureWarnings();
    try {
      const runtime = path.join(root, 'runtimes', 'ios');
      const bundle = path.join(root, 'assets', 'Broken.icon');
      writeFile(bundle, 'icon.json', content);

      const injector = new AssetInjector(root, runtime, { macosImageToolsAvailable: false });
      await injector.init();
      await injector.injectIosIcons(bundle);

      const assets = path.join(runtime, 'dframework', 'Assets.xcassets');
      assert.ok(fs.existsSync(path.join(assets, 'AppIcon.appiconset', 'Contents.json')));
      assert.ok(!fs.existsSync(path.join(assets, 'AppIcon.icon')));
      assert.ok(capture.warnings.some((w) => w.includes('icon.json')), `malformed bundle is reported for ${content}`);
    } finally {
      capture.restore();
      NativeConfig.reset();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('injectIosIdentity writes ios.teamId into the pbxproj and updates an existing team', async () => {
  const root = makeProject(`export default { ios: { teamId: 'ABCDE12345' } };`);
  try {
    const runtime = path.join(root, 'runtimes', 'ios');
    writeFile(runtime, 'Info.plist', '<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n</dict>\n</plist>\n');
    const pbxPath = writeFile(
      runtime,
      'dframework.xcodeproj/project.pbxproj',
      'CODE_SIGN_STYLE = Manual;\nPRODUCT_BUNDLE_IDENTIFIER = com.dframework.app;\n'
    );

    NativeConfig.reset();
    const injector = new AssetInjector(root, runtime, { macosImageToolsAvailable: false });
    await injector.init();

    injector.injectIosIdentity();
    let pbx = fs.readFileSync(pbxPath, 'utf8');
    assert.match(pbx, /DEVELOPMENT_TEAM = ABCDE12345;/);
    assert.match(pbx, /PRODUCT_BUNDLE_IDENTIFIER = com\.dframework\.app;/);

    injector.injectIosIdentity();
    pbx = fs.readFileSync(pbxPath, 'utf8');
    assert.equal((pbx.match(/DEVELOPMENT_TEAM/g) || []).length, 1, 'existing team is replaced, not duplicated');
  } finally {
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('injectIosIdentity warns when ios.teamId is set but the pbxproj has no signing anchor', async () => {
  const root = makeProject(`export default { ios: { teamId: 'ABCDE12345' } };`);
  const capture = captureWarnings();
  try {
    const runtime = path.join(root, 'runtimes', 'ios');
    writeFile(runtime, 'Info.plist', '<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n</dict>\n</plist>\n');
    writeFile(runtime, 'dframework.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = com.dframework.app;\n');

    NativeConfig.reset();
    const injector = new AssetInjector(root, runtime, { macosImageToolsAvailable: false });
    await injector.init();
    injector.injectIosIdentity();

    assert.ok(capture.warnings.some((w) => w.includes('ios.teamId') && w.includes('DEVELOPMENT_TEAM')));
  } finally {
    capture.restore();
    NativeConfig.reset();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
