/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { Buffer } from 'buffer';
import Config from '../../../core/support/Config.js';
import { resolveBasePath } from '../../../core/support/BasePath.js';
import NativeConfig from './NativeConfig.js';
import NativeToolchain from './NativeToolchain.js';
import PolyfillBuilder from './PolyfillBuilder.js';
import { spliceNativeImplementation } from '../../../core/native/PluginInjector.js';
import AssetCompiler from '../../../core/views/AssetCompiler.js';
import Terminal from '../../Terminal.js';

export default class AssetInjector {
  #macosImageToolsAvailable = false;

  constructor(projectRoot, frameworkRuntimesDir, options = {}) {
    this.projectRoot = resolveBasePath([process.env.DSTRN_PROJECT_PATH, projectRoot, Config.get('app.basePath')]);
    this.frameworkRuntimesDir = frameworkRuntimesDir;
    this.config = null;
    this.#macosImageToolsAvailable = options.macosImageToolsAvailable !== undefined
      ? Boolean(options.macosImageToolsAvailable)
      : this.hasMacOsImageTools();
  }

  userPluginsRoot() {
    return path.join(this.projectRoot, 'native', 'plugins');
  }

  async init() {
    this.config = await NativeConfig.load(this.projectRoot);
    return this;
  }

  static #isIconComposerJson(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const groups = Array.isArray(parsed.groups) && parsed.groups.length > 0;
    const layers = Array.isArray(parsed.layers) && parsed.layers.length > 0;
    const fill = parsed.fill && typeof parsed.fill === 'object' && !Array.isArray(parsed.fill);
    const platforms = (parsed.supportedPlatforms && typeof parsed.supportedPlatforms === 'object')
      || (parsed['supported-platforms'] && typeof parsed['supported-platforms'] === 'object');
    return Boolean(groups || layers || fill || platforms || parsed.icon);
  }

  static #hasIconComposerJson(source) {
    const iconJsonPath = path.join(source, 'icon.json');
    if (!fs.existsSync(iconJsonPath)) return false;
    try {
      return AssetInjector.#isIconComposerJson(JSON.parse(fs.readFileSync(iconJsonPath, 'utf8')));
    } catch {
      return false;
    }
  }

  static resolveIconKind(platform, source) {
    if (!source) return 'missing';
    let stats;
    try { stats = fs.statSync(source); } catch { return 'missing'; }
    if (stats.isFile()) return 'file';
    // only ios can consume an icon composer bundle, other platforms need a raster file
    if (platform === 'ios' && stats.isDirectory() && source.endsWith('.icon') && AssetInjector.#hasIconComposerJson(source)) {
      return 'bundle';
    }
    return 'unsupported';
  }

  getIconPath(platform = null) {
    const configured = platform ? NativeConfig.get(`${platform}.icon.source`, null) : null;
    if (configured) {
      const kind = AssetInjector.resolveIconKind(platform, configured);
      if (kind === 'missing') {
        Terminal.warn(`configured ${platform} icon source not found: ${configured}`);
      } else if (kind === 'unsupported') {
        Terminal.warn(`configured ${platform} icon source is unusable for ${platform}: ${configured}`);
      }
    }

    const found = this.#existingIconPath([
      NativeConfig.resolveIconSource(platform),
      NativeConfig.get('icon.source'),
      path.join(this.projectRoot, 'native', 'assets', 'icon.png'),
      path.join(this.projectRoot, 'native', 'asset', 'icon.png'),
    ], platform);
    if (found) return found;
    return this.#ensureDefaultIcon();
  }

  #existingIconPath(candidates, platform = null) {
    const seen = new Set();
    for (const candidate of candidates) {
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      const kind = AssetInjector.resolveIconKind(platform, candidate);
      if (kind === 'file' || kind === 'bundle') return candidate;
    }
    return null;
  }

  #ensureDefaultIcon() {
    const fallbackIcon = path.join(this.projectRoot, 'native', 'assets', 'icon.png');
    const frameworkIcon = fileURLToPath(new URL('../../../runtimes/assets/icon.png', import.meta.url));
    const defaultIcon = [
      frameworkIcon,
      path.join(this.projectRoot, 'node_modules', '@dstrn/framework', 'runtimes', 'assets', 'icon.png'),
    ].find(p => fs.existsSync(p));

    const dir = path.join(this.projectRoot, 'native', 'assets');
    if (!fs.existsSync(dir)) {
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { }
    }

    if (!fs.existsSync(fallbackIcon)) {
      if (defaultIcon) {
        fs.copyFileSync(defaultIcon, fallbackIcon);
      } else {
        const dummyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
        fs.writeFileSync(fallbackIcon, dummyPng);
      }
    }

    return fallbackIcon;
  }

  #resolveIconFileFallback() {
    return this.#existingIconPath([
      NativeConfig.get('icon.source'),
      path.join(this.projectRoot, 'native', 'assets', 'icon.png'),
      path.join(this.projectRoot, 'native', 'asset', 'icon.png'),
    ]) || this.#ensureDefaultIcon();
  }

  hexToRgb(hex) {
    const h = hex.replace('#', '');
    const full = h.length === 3
      ? h.split('').map(c => c + c).join('')
      : h;
    return {
      r: parseInt(full.substring(0, 2), 16),
      g: parseInt(full.substring(2, 4), 16),
      b: parseInt(full.substring(4, 6), 16),
    };
  }

  hexToAndroidColor(hex) {
    const h = hex.replace('#', '');
    const full = h.length === 3
      ? h.split('').map(c => c + c).join('')
      : h;
    return `#FF${full.toUpperCase()}`;
  }

  launchColor() {
    return NativeConfig.get('theme.background') || NativeConfig.get('splash.background') || '#0a0a0a';
  }

  async injectIos() {
    await this.init();
    const iconPath = this.getIconPath('ios');

    this.cleanStaleArtifacts('ios');
    await this.injectIosIcons(iconPath);
    this.injectIosIdentity();
    this.injectIosTheme();
    this.injectIosSplash();
    await this.injectStaticSite('ios');
    this.injectTargetUrl('ios');
    PolyfillBuilder.injectIos(this.frameworkRuntimesDir, this.userPluginsRoot());
    spliceNativeImplementation('ios', this.frameworkRuntimesDir, this.userPluginsRoot());
  }

  #iosIconBundle(source) {
    return AssetInjector.resolveIconKind('ios', source) === 'bundle' ? source : null;
  }

  // templates shipped without a catalog reference or app icon name never compile Assets.car at all, so every injection brings older copies up to the wired state
  #ensureIosAssetCatalog(assetsDir, bundleInstalled = false) {
    fs.mkdirSync(assetsDir, { recursive: true });
    const contentsPath = path.join(assetsDir, 'Contents.json');
    if (!fs.existsSync(contentsPath)) {
      fs.writeFileSync(contentsPath, '{\n  "info" : {\n    "author" : "xcode",\n    "version" : 1\n  }\n}\n');
    }

    const pbxprojPath = path.join(NativeToolchain.resolveIosProject(this.frameworkRuntimesDir).projectPath, 'project.pbxproj');
    if (!fs.existsSync(pbxprojPath)) return;
    let pbxproj = fs.readFileSync(pbxprojPath, 'utf8');
    const original = pbxproj;

    if (/ASSETCATALOG_COMPILER_APPICON_NAME\s*=/.test(pbxproj)) {
      pbxproj = pbxproj.replace(/ASSETCATALOG_COMPILER_APPICON_NAME\s*=\s*[^;]+;/g, 'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;');
    } else {
      pbxproj = pbxproj.replace(/^([ \t]*)(PRODUCT_BUNDLE_IDENTIFIER\s*=\s*[^;]+;)$/gm, '$1$2\n$1ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;');
    }

    if (!pbxproj.includes('Assets.xcassets')) {
      const refId = 'AA12C3D4E5F60708090A0B0D';
      const buildId = 'AA12C3D4E5F60708090A0B0C';
      pbxproj = pbxproj.replace('/* End PBXBuildFile section */', `\t\t${buildId} /* Assets.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = ${refId} /* Assets.xcassets */; };\n/* End PBXBuildFile section */`);
      pbxproj = pbxproj.replace('/* End PBXFileReference section */', `\t\t${refId} /* Assets.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = Assets.xcassets; sourceTree = "<group>"; };\n/* End PBXFileReference section */`);
      pbxproj = pbxproj.replace(/(\t\t\t\tPF12C3D4E5F60708090A0B0D \/\* polyfill \*\/,\n)/, `$1\t\t\t\t${refId} /* Assets.xcassets */,\n`);
      pbxproj = pbxproj.replace(/(\t\t\t\tPF12C3D4E5F60708090A0B0C \/\* polyfill in Resources \*\/,\n)/, `$1\t\t\t\t${buildId} /* Assets.xcassets in Resources */,\n`);
    }

    const iconRefId = 'CC12C3D4E5F60708090A0B0D';
    const iconBuildId = 'CC12C3D4E5F60708090A0B0C';
    if (bundleInstalled && !pbxproj.includes('folder.iconcomposer.icon')) {
      pbxproj = pbxproj.replace('/* End PBXBuildFile section */', `\t\t${iconBuildId} /* AppIcon.icon in Resources */ = {isa = PBXBuildFile; fileRef = ${iconRefId} /* AppIcon.icon */; };\n/* End PBXBuildFile section */`);
      pbxproj = pbxproj.replace('/* End PBXFileReference section */', `\t\t${iconRefId} /* AppIcon.icon */ = {isa = PBXFileReference; lastKnownFileType = folder.iconcomposer.icon; path = AppIcon.icon; sourceTree = "<group>"; };\n/* End PBXFileReference section */`);
      pbxproj = pbxproj.replace(/(\t\t\t\tPF12C3D4E5F60708090A0B0D \/\* polyfill \*\/,\n)/, `$1\t\t\t\t${iconRefId} /* AppIcon.icon */,\n`);
      pbxproj = pbxproj.replace(/(\t\t\t\tPF12C3D4E5F60708090A0B0C \/\* polyfill in Resources \*\/,\n)/, `$1\t\t\t\t${iconBuildId} /* AppIcon.icon in Resources */,\n`);
    } else if (!bundleInstalled && pbxproj.includes(iconRefId)) {
      pbxproj = pbxproj.split('\n').filter((line) => !line.includes(iconRefId) && !line.includes(iconBuildId)).join('\n');
    }

    if (!pbxproj.includes('ST12C3D4E5F60708090A0B0D')) {
      const refId = 'ST12C3D4E5F60708090A0B0D';
      const buildId = 'ST12C3D4E5F60708090A0B0C';
      pbxproj = pbxproj.replace('/* End PBXBuildFile section */', `\t\t${buildId} /* static in Resources */ = {isa = PBXBuildFile; fileRef = ${refId} /* static */; };\n/* End PBXBuildFile section */`);
      pbxproj = pbxproj.replace('/* End PBXFileReference section */', `\t\t${refId} /* static */ = {isa = PBXFileReference; lastKnownFileType = folder; path = static; sourceTree = "<group>"; };\n/* End PBXFileReference section */`);
      pbxproj = pbxproj.replace(/(\t\t\t\tAA12C3D4E5F60708090A0B0D \/\* Assets\.xcassets \*\/,\n)/, `$1\t\t\t\t${refId} /* static */,\n`);
      pbxproj = pbxproj.replace(/(\t\t\t\tAA12C3D4E5F60708090A0B0C \/\* Assets\.xcassets in Resources \*\/,\n)/, `$1\t\t\t\t${buildId} /* static in Resources */,\n`);
    }

    if (pbxproj !== original) fs.writeFileSync(pbxprojPath, pbxproj);
  }

  async injectIosIcons(iconPath) {
    const bundleSource = this.#iosIconBundle(iconPath);
    if (!bundleSource && iconPath && fs.existsSync(iconPath) && fs.statSync(iconPath).isDirectory()) {
      Terminal.warn(`icon source ${iconPath} is not a valid .icon bundle (missing or malformed icon.json), falling back to generated sizes`);
      iconPath = this.#resolveIconFileFallback();
    }

    const rasterIcon = bundleSource ? this.#resolveIconFileFallback() : iconPath;

    const rootIcon = path.join(this.frameworkRuntimesDir, 'icon.png');
    try { fs.copyFileSync(rasterIcon, rootIcon); } catch (e) { }

    const sourceDir = NativeToolchain.resolveIosSourceDir(this.frameworkRuntimesDir);
    const assetsDir = path.join(sourceDir, 'Assets.xcassets');
    const appIconSetDir = path.join(assetsDir, 'AppIcon.appiconset');
    this.#ensureIosAssetCatalog(assetsDir, Boolean(bundleSource));

    if (bundleSource) {
      const dest = path.join(sourceDir, 'AppIcon.icon');
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(bundleSource, dest, { recursive: true });
    } else {
      fs.rmSync(path.join(sourceDir, 'AppIcon.icon'), { recursive: true, force: true });
    }
    fs.rmSync(path.join(assetsDir, 'AppIcon.icon'), { recursive: true, force: true });

    // the raster set stays as the fallback
    fs.rmSync(appIconSetDir, { recursive: true, force: true });
    fs.mkdirSync(appIconSetDir, { recursive: true });

    const contentsJson = {
      images: [{
        filename: 'icon_1024.png',
        idiom: 'universal',
        scale: '1x',
        size: '1024x1024',
      }],
      info: { version: 1, author: 'xcode' },
    };

    fs.writeFileSync(path.join(appIconSetDir, 'Contents.json'), JSON.stringify(contentsJson, null, 2));
    await this.resizeIconToFile(rasterIcon, path.join(appIconSetDir, 'icon_1024.png'), 1024, this.logger);
  }

  injectIosIdentity() {
    const plistPath = path.join(this.frameworkRuntimesDir, 'Info.plist');
    if (!fs.existsSync(plistPath)) return;

    let plist = fs.readFileSync(plistPath, 'utf8');

    const name = NativeConfig.get('name', 'dframework');
    const identifier = NativeConfig.get('identifier', 'com.dframework.app');
    const version = NativeConfig.get('version', '1.0.0');
    const build = String(NativeConfig.get('build', 1));
    const orientation = NativeConfig.get('ios.orientation', 'all');
    const statusBarHidden = NativeConfig.get('ios.statusBarHidden', false);

    const escapedName = this.escapeXml(name);
    plist = this.setPlistValue(plist, 'CFBundleName', escapedName);
    plist = this.setPlistValue(plist, 'CFBundleIdentifier', identifier);
    plist = this.setPlistValue(plist, 'CFBundleShortVersionString', version);
    plist = this.setPlistValue(plist, 'CFBundleVersion', build);

    if (!plist.includes('CFBundleDisplayName')) {
      plist = plist.replace(
        /<key>CFBundleName<\/key>/,
        `<key>CFBundleDisplayName</key>\n\t<string>${escapedName}</string>\n\t<key>CFBundleName</key>`
      );
    } else {
      plist = this.setPlistValue(plist, 'CFBundleDisplayName', escapedName);
    }

    if (statusBarHidden && !plist.includes('UIStatusBarHidden')) {
      plist = plist.replace(
        '</dict>\n</plist>',
        `\t<key>UIStatusBarHidden</key>\n\t<true/>\n</dict>\n</plist>`
      );
    }

    const orientationValues = this.getIosOrientationValues(orientation);
    plist = this.setIosOrientations(plist, orientationValues);

    fs.writeFileSync(plistPath, plist);

    const pbxprojPath = path.join(NativeToolchain.resolveIosProject(this.frameworkRuntimesDir).projectPath, 'project.pbxproj');
    if (fs.existsSync(pbxprojPath)) {
      let pbxproj = fs.readFileSync(pbxprojPath, 'utf8');
      pbxproj = pbxproj.replace(/(PRODUCT_BUNDLE_IDENTIFIER\s*=\s*)[^;]+;/g, `$1${identifier};`);
      pbxproj = pbxproj.replace(/(MARKETING_VERSION\s*=\s*)[^;]+;/g, `$1${version};`);
      pbxproj = pbxproj.replace(/(CURRENT_PROJECT_VERSION\s*=\s*)[^;]+;/g, `$1${build};`);
      pbxproj = pbxproj.replace(/(CODE_SIGNING_ALLOWED\s*=\s*)[^;]+;/g, '$1YES;');

      const teamIdRaw = NativeConfig.get('ios.teamId', null);
      if (teamIdRaw) {
        const teamId = String(teamIdRaw).trim();
        if (!/^[A-Za-z0-9]+$/.test(teamId)) {
          Terminal.warn(`ignoring ios.teamId "${teamIdRaw}": expected an alphanumeric apple team id`);
        } else {
          pbxproj = pbxproj.replace(/(CODE_SIGN_STYLE\s*=\s*)[^;]+;/g, '$1Automatic;');
          pbxproj = pbxproj.replace(/(CODE_SIGN_IDENTITY\s*=\s*)[^;]+;/g, '$1"Apple Development";');
          if (/DEVELOPMENT_TEAM\s*=/.test(pbxproj)) {
            pbxproj = pbxproj.replace(/(DEVELOPMENT_TEAM\s*=\s*)[^;]+;/g, `$1${teamId};`);
          } else if (/CODE_SIGN_STYLE\s*=/.test(pbxproj)) {
            pbxproj = pbxproj.replace(/(CODE_SIGN_STYLE\s*=\s*[^;]+;)/g, `$1\n\t\t\t\tDEVELOPMENT_TEAM = ${teamId};`);
          } else {
            Terminal.warn(`ios.teamId is set but no DEVELOPMENT_TEAM or CODE_SIGN_STYLE was found in ${pbxprojPath}`);
          }
        }
      }

      fs.writeFileSync(pbxprojPath, pbxproj);
    }

    const entitlementsPath = NativeToolchain.resolveIosEntitlements(this.frameworkRuntimesDir) || path.join(this.frameworkRuntimesDir, 'dframework.entitlements');
    if (fs.existsSync(entitlementsPath)) {
      let entitlements = fs.readFileSync(entitlementsPath, 'utf8');
      entitlements = entitlements.replace(
        /<string>\$\(AppIdentifierPrefix\)[^<]*<\/string>/,
        `<string>$(AppIdentifierPrefix)${identifier}</string>`
      );
      fs.writeFileSync(entitlementsPath, entitlements);
    }
  }

  injectIosTheme() {
    const sourceDir = NativeToolchain.resolveIosSourceDir(this.frameworkRuntimesDir);
    const vcPath = path.join(sourceDir, 'ViewController.swift');
    const launchRgb = this.hexToRgb(this.launchColor());
    const component = (value) => `0x${value.toString(16).toUpperCase().padStart(2, '0')}`;

    const colorsetDir = path.join(sourceDir, 'Assets.xcassets', 'LaunchBackground.colorset');
    fs.mkdirSync(colorsetDir, { recursive: true });
    fs.writeFileSync(path.join(colorsetDir, 'Contents.json'), `{
  "colors" : [
    {
      "idiom" : "universal",
      "color" : {
        "color-space" : "srgb",
        "components" : {
          "alpha" : "1.000",
          "blue" : "${component(launchRgb.b)}",
          "green" : "${component(launchRgb.g)}",
          "red" : "${component(launchRgb.r)}"
        }
      }
    }
  ],
  "info" : {
    "author" : "xcode",
    "version" : 1
  }
}
`);

    const plistPath = path.join(this.frameworkRuntimesDir, 'Info.plist');
    if (fs.existsSync(plistPath)) {
      let plist = fs.readFileSync(plistPath, 'utf8');
      if (/<key>UIColorName<\/key>\s*<string>[^<]*<\/string>/.test(plist)) {
        plist = plist.replace(/(<key>UIColorName<\/key>\s*<string>)[^<]*(<\/string>)/, '$1LaunchBackground$2');
      } else if (/<key>UILaunchScreen<\/key>\s*<dict\/>/.test(plist)) {
        plist = plist.replace(
          /<key>UILaunchScreen<\/key>\s*<dict\/>/,
          `<key>UILaunchScreen</key>\n\t<dict>\n\t\t<key>UIColorName</key>\n\t\t<string>LaunchBackground</string>\n\t</dict>`
        );
      } else if (/<key>UILaunchScreen<\/key>\s*<dict>/.test(plist)) {
        plist = plist.replace(
          /(<key>UILaunchScreen<\/key>\s*<dict>)/,
          `$1\n\t\t<key>UIColorName</key>\n\t\t<string>LaunchBackground</string>`
        );
      } else if (!plist.includes('<key>UILaunchScreen</key>')) {
        plist = plist.replace(
          '</dict>\n</plist>',
          `\t<key>UILaunchScreen</key>\n\t<dict>\n\t\t<key>UIColorName</key>\n\t\t<string>LaunchBackground</string>\n\t</dict>\n</dict>\n</plist>`
        );
      }
      fs.writeFileSync(plistPath, plist);
    }

    if (!fs.existsSync(vcPath)) return;

    let swift = fs.readFileSync(vcPath, 'utf8');

    const statusBar = NativeConfig.get('theme.statusBar', 'light');
    const bg = this.launchColor();
    const safeArea = NativeConfig.get('theme.safeArea', true);
    const rgb = this.hexToRgb(bg);

    const statusBarStyle = statusBar === 'dark' ? '.darkContent' : '.lightContent';
    if (!swift.includes('preferredStatusBarStyle')) {
      const insertAfter = 'class ViewController: UIViewController, WKNavigationDelegate {';
      swift = swift.replace(
        insertAfter,
        `${insertAfter}\n    override var preferredStatusBarStyle: UIStatusBarStyle { return ${statusBarStyle} }`
      );
    } else {
      swift = swift.replace(
        /override var preferredStatusBarStyle: UIStatusBarStyle \{ return \.[a-zA-Z]+ \}/,
        `override var preferredStatusBarStyle: UIStatusBarStyle { return ${statusBarStyle} }`
      );
    }

    const bgLine = `self.view.backgroundColor = UIColor(red: ${(rgb.r / 255).toFixed(3)}, green: ${(rgb.g / 255).toFixed(3)}, blue: ${(rgb.b / 255).toFixed(3)}, alpha: 1.0)`;
    if (!swift.includes('self.view.backgroundColor')) {
      swift = swift.replace(
        'super.viewDidLoad()',
        `super.viewDidLoad()\n        ${bgLine}`
      );
    } else {
      swift = swift.replace(
        /self\.view\.backgroundColor = UIColor\(red: (?:[0-9.]+|NaN), green: (?:[0-9.]+|NaN), blue: (?:[0-9.]+|NaN), alpha: 1\.0\)/,
        bgLine
      );
    }

    const webViewBgLine = `webView.backgroundColor = UIColor(red: ${(launchRgb.r / 255).toFixed(3)}, green: ${(launchRgb.g / 255).toFixed(3)}, blue: ${(launchRgb.b / 255).toFixed(3)}, alpha: 1.0)`;
    if (!swift.includes('webView.backgroundColor')) {
      swift = swift.replace(
        'webView.navigationDelegate = self',
        `webView.navigationDelegate = self\n        ${webViewBgLine}`
      );
    } else {
      swift = swift.replace(
        /webView\.backgroundColor = UIColor\(red: (?:[0-9.]+|NaN), green: (?:[0-9.]+|NaN), blue: (?:[0-9.]+|NaN), alpha: 1\.0\)/,
        webViewBgLine
      );
    }

    if (!swift.includes('webView.isOpaque')) {
      swift = swift.replace(webViewBgLine, () => `${webViewBgLine}\n        webView.isOpaque = false`);
    }

    const launchCss = this.launchColor();
    const launchCssLine = `let launchBackgroundCss = "html{background-color:${launchCss}!important}body{background-color:${launchCss}!important}"`;
    if (swift.includes('let launchBackgroundCss = ')) {
      swift = swift.replace(
        /let launchBackgroundCss = "html\{background-color:#[0-9a-fA-F]+!important\}body\{background-color:#[0-9a-fA-F]+!important\}"/,
        () => launchCssLine
      );
    } else {
      const launchLines = [
        `        ${launchCssLine}`,
        `        let launchBackgroundScript = WKUserScript(source: "(function(){var s=document.createElement('style');s.textContent='\\(launchBackgroundCss)';(document.head||document.documentElement).appendChild(s);})();", injectionTime: .atDocumentStart, forMainFrameOnly: true)`,
        `        config.userContentController.addUserScript(launchBackgroundScript)`,
      ].join('\n');
      swift = swift.replace(
        'config.userContentController.addUserScript(consoleScript)',
        () => `config.userContentController.addUserScript(consoleScript)\n${launchLines}`
      );
    }

    if (!safeArea) {
      if (!swift.includes('scrollView.contentInsetAdjustmentBehavior')) {
        swift = swift.replace(
          'webView.navigationDelegate = self',
          `webView.navigationDelegate = self\n        webView.scrollView.contentInsetAdjustmentBehavior = .never`
        );
      }
    }

    fs.writeFileSync(vcPath, swift);
  }

  injectIosSplash() {
    const vcPath = path.join(NativeToolchain.resolveIosSourceDir(this.frameworkRuntimesDir), 'ViewController.swift');
    if (!fs.existsSync(vcPath)) return;

    let swift = fs.readFileSync(vcPath, 'utf8');
    const splashEnabled = NativeConfig.get('splash.enabled', true);

    const hasSplashDelimiters = swift.includes('// @@DSTRN_SPLASH_START@@') && swift.includes('// @@DSTRN_SPLASH_END@@');
    const hasAnimateDelimiters = swift.includes('// @@DSTRN_SPLASH_ANIMATE_START@@') && swift.includes('// @@DSTRN_SPLASH_ANIMATE_END@@');

    if (!splashEnabled) {
      if (hasSplashDelimiters) {
        swift = swift.replace(
          /\/\/\s*@@DSTRN_SPLASH_START@@[\s\S]*?\/\/\s*@@DSTRN_SPLASH_END@@/,
          '// @@DSTRN_SPLASH_START@@\n        // @@DSTRN_SPLASH_END@@'
        );
      } else {
        swift = swift.replace(/let splashOverlay = UIView[\s\S]*?self\.view\.addSubview\(splashOverlay\)/, '');
      }

      if (hasAnimateDelimiters) {
        swift = swift.replace(
          /\/\/\s*@@DSTRN_SPLASH_ANIMATE_START@@[\s\S]*?\/\/\s*@@DSTRN_SPLASH_ANIMATE_END@@/,
          '// @@DSTRN_SPLASH_ANIMATE_START@@\n        // @@DSTRN_SPLASH_ANIMATE_END@@'
        );
      } else {
        swift = swift.replace(/if let splash = self\.view\.viewWithTag\(999\)[\s\S]*?\}\)\s*\}/, '');
      }

      fs.writeFileSync(vcPath, swift);
      return;
    }

    const bg = NativeConfig.get('splash.background') || '#0a0a0a';
    const fadeOut = NativeConfig.get('splash.fadeOut', 300);
    const rgb = this.hexToRgb(bg);
    const fadeDuration = (fadeOut / 1000).toFixed(3);
    const iconSizeFactor = NativeConfig.get('splash.iconSize', 0.3);

    const r = (rgb.r / 255).toFixed(3);
    const g = (rgb.g / 255).toFixed(3);
    const b = (rgb.b / 255).toFixed(3);

    if (hasSplashDelimiters) {
      const splashBlock = `// @@DSTRN_SPLASH_START@@
        let splashOverlay = UIView(frame: self.view.bounds)
        splashOverlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        splashOverlay.backgroundColor = UIColor(red: ${r}, green: ${g}, blue: ${b}, alpha: 1.0)
        splashOverlay.tag = 999
        let splashIcon = UIImageView(image: UIImage(named: "icon.png"))
        splashIcon.contentMode = .scaleAspectFit
        let iconSize: CGFloat = min(self.view.bounds.width, self.view.bounds.height) * ${iconSizeFactor}
        splashIcon.frame = CGRect(x: 0, y: 0, width: iconSize, height: iconSize)
        splashIcon.center = splashOverlay.center
        splashIcon.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
        splashOverlay.addSubview(splashIcon)
        self.view.addSubview(splashOverlay)
        // @@DSTRN_SPLASH_END@@`;
      swift = swift.replace(
        /\/\/\s*@@DSTRN_SPLASH_START@@[\s\S]*?\/\/\s*@@DSTRN_SPLASH_END@@/,
        splashBlock
      );
    } else {
      swift = swift.replace(
        /splashOverlay\.backgroundColor = UIColor\(red: (?:[0-9.]+|NaN), green: (?:[0-9.]+|NaN), blue: (?:[0-9.]+|NaN), alpha: 1\.0\)/,
        `splashOverlay.backgroundColor = UIColor(red: ${r}, green: ${g}, blue: ${b}, alpha: 1.0)`
      );
      swift = swift.replace(
        /let iconSize: CGFloat = min\(self\.view\.bounds\.width, self\.view\.bounds\.height\) \* [0-9.]+/,
        `let iconSize: CGFloat = min(self.view.bounds.width, self.view.bounds.height) * ${iconSizeFactor}`
      );
    }

    if (hasAnimateDelimiters) {
      const animateBlock = `// @@DSTRN_SPLASH_ANIMATE_START@@
        if let splash = self.view.viewWithTag(999) {
            UIView.animate(withDuration: ${fadeDuration}, animations: {
                splash.alpha = 0
            }, completion: { _ in
                splash.removeFromSuperview()
            })
        }
        // @@DSTRN_SPLASH_ANIMATE_END@@`;
      swift = swift.replace(
        /\/\/\s*@@DSTRN_SPLASH_ANIMATE_START@@[\s\S]*?\/\/\s*@@DSTRN_SPLASH_ANIMATE_END@@/,
        animateBlock
      );
    } else {
      swift = swift.replace(
        /UIView\.animate\(withDuration: [0-9.]+, animations:/,
        `UIView.animate(withDuration: ${fadeDuration}, animations:`
      );
    }

    fs.writeFileSync(vcPath, swift);
  }

  async injectAndroid() {
    await this.init();
    const iconPath = this.getIconPath('android');

    await this.injectAndroidIcons(iconPath);
    this.injectAndroidIdentity();
    this.injectAndroidTheme();
    await this.injectStaticSite('android');
    this.injectTargetUrl('android');
    PolyfillBuilder.injectAndroid(this.frameworkRuntimesDir, this.userPluginsRoot());
    spliceNativeImplementation('android', this.frameworkRuntimesDir, this.userPluginsRoot());
  }

  async injectAndroidIcons(iconPath) {
    const resDir = path.join(this.frameworkRuntimesDir, 'app', 'src', 'main', 'res');
    const sizes = [
      { size: 48, bucket: 'mdpi' },
      { size: 72, bucket: 'hdpi' },
      { size: 96, bucket: 'xhdpi' },
      { size: 144, bucket: 'xxhdpi' },
      { size: 192, bucket: 'xxxhdpi' },
    ];

    for (const s of sizes) {
      const mipmapDir = path.join(resDir, `mipmap-${s.bucket}`);
      if (!fs.existsSync(mipmapDir)) fs.mkdirSync(mipmapDir, { recursive: true });
      const out = path.join(mipmapDir, 'ic_launcher.png');
      const outRound = path.join(mipmapDir, 'ic_launcher_round.png');
      await this.resizeIconToFile(iconPath, out, s.size, this.logger);
      if (fs.existsSync(out)) {
        fs.copyFileSync(out, outRound);
      }
    }
  }

  injectAndroidIdentity() {
    const name = NativeConfig.get('name', 'dframework');
    const identifierRaw = NativeConfig.get('identifier', 'com.dframework.app');
    const identifier = typeof identifierRaw === 'string' && identifierRaw.trim() ? identifierRaw.trim() : 'com.dframework.app';
    const version = NativeConfig.get('version', '1.0.0');
    const toInt = (value, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
    };
    const build = toInt(NativeConfig.get('build', 1), 1);
    const minSdk = toInt(NativeConfig.get('android.minSdk', 24), 24);
    const targetSdk = toInt(NativeConfig.get('android.targetSdk', 34), 34);
    const orientation = NativeConfig.get('android.orientation', 'unspecified');
    const permissions = NativeConfig.get('android.permissions', ['INTERNET']);

    const stringsPath = path.join(this.frameworkRuntimesDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
    if (fs.existsSync(stringsPath)) {
      fs.writeFileSync(stringsPath, `<resources>\n    <string name="app_name">${this.escapeXml(name)}</string>\n</resources>\n`);
    }

    const gradlePath = path.join(this.frameworkRuntimesDir, 'app', 'build.gradle');
    if (fs.existsSync(gradlePath)) {
      let gradle = fs.readFileSync(gradlePath, 'utf8');
      gradle = gradle.replace(/applicationId\s+"[^"]*"/, `applicationId "${identifier}"`);
      gradle = gradle.replace(/versionCode\s+[\d.]+/, `versionCode ${build}`);
      gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${version}"`);
      gradle = gradle.replace(/minSdk\s+[\d.]+/, `minSdk ${minSdk}`);
      gradle = gradle.replace(/targetSdk\s+[\d.]+/, `targetSdk ${targetSdk}`);
      fs.writeFileSync(gradlePath, gradle);
    }

    const manifestPath = path.join(this.frameworkRuntimesDir, 'app', 'src', 'main', 'AndroidManifest.xml');
    if (fs.existsSync(manifestPath)) {
      let manifest = fs.readFileSync(manifestPath, 'utf8');
      manifest = manifest.replace(/\s*package="[^"]*"/, '');
      manifest = manifest.replace(/android:label="[^"]*"/, `android:label="${this.escapeXml(name)}"`);

      if (orientation !== 'unspecified') {
        if (manifest.includes('android:screenOrientation')) {
          manifest = manifest.replace(/android:screenOrientation="[^"]*"/, `android:screenOrientation="${orientation}"`);
        } else {
          manifest = manifest.replace(
            'android:exported="true"',
            `android:exported="true" android:screenOrientation="${orientation}"`
          );
        }
      }

      const existingPerms = manifest.match(/<uses-permission[^>]*>/g) || [];
      let permBlock = '';
      for (const perm of permissions) {
        const fullPerm = perm.includes('.') ? perm : `android.permission.${perm}`;
        const tag = `<uses-permission android:name="${fullPerm}" />`;
        if (!existingPerms.some(e => e.includes(fullPerm))) {
          permBlock += `    ${tag}\n`;
        }
      }

      if (permBlock) {
        const existingPermLines = existingPerms.map(p => `    ${p}`).join('\n');
        if (existingPermLines) {
          const lastPerm = existingPerms[existingPerms.length - 1];
          manifest = manifest.replace(lastPerm, `${lastPerm}\n${permBlock.trimEnd()}`);
        }
      }

      fs.writeFileSync(manifestPath, manifest);
    }
  }

  injectAndroidTheme() {
    const primary = NativeConfig.get('theme.primary') || '#d3ac5f';
    const launchBg = this.launchColor();
    const navBar = NativeConfig.get('theme.navigationBar') || '#0a0a0a';
    const statusBar = NativeConfig.get('theme.statusBar', 'light');

    const valuesDir = path.join(this.frameworkRuntimesDir, 'app', 'src', 'main', 'res', 'values');
    if (!fs.existsSync(valuesDir)) return;

    const colorsPath = path.join(valuesDir, 'colors.xml');
    const colors = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">${this.hexToAndroidColor(primary)}</color>
    <color name="colorPrimaryDark">${this.hexToAndroidColor(this.darkenHex(primary, 0.2))}</color>
    <color name="colorAccent">${this.hexToAndroidColor(primary)}</color>
    <color name="colorBackground">${this.hexToAndroidColor(launchBg)}</color>
    <color name="colorNavigationBar">${this.hexToAndroidColor(navBar)}</color>
    <color name="black">#FF000000</color>
    <color name="white">#FFFFFFFF</color>
</resources>
`;
    fs.writeFileSync(colorsPath, colors);

    const lightStatusBar = statusBar === 'light';
    const themesPath = path.join(valuesDir, 'themes.xml');
    if (fs.existsSync(themesPath)) {
      const themes = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="Theme.App" parent="Theme.AppCompat.Light.NoActionBar">
        <item name="colorPrimary">@color/colorPrimary</item>
        <item name="colorPrimaryDark">@color/colorPrimaryDark</item>
        <item name="colorAccent">@color/colorAccent</item>
        <item name="android:windowBackground">@color/colorBackground</item>
        <item name="android:statusBarColor">@color/colorBackground</item>
        <item name="android:navigationBarColor">@color/colorNavigationBar</item>
        <item name="android:windowLightStatusBar">${lightStatusBar}</item>
    </style>
</resources>
`;
      fs.writeFileSync(themesPath, themes);
    }

    const mainPath = path.join(this.frameworkRuntimesDir, 'app', 'src', 'main', 'java', 'com', 'dframework', 'MainActivity.kt');
    if (fs.existsSync(mainPath)) {
      let kt = fs.readFileSync(mainPath, 'utf8');
      const launchCssLine = `val launchBackgroundCss = "(function(){var s=document.createElement('style');s.textContent='html{background-color:${launchBg}!important}body{background-color:${launchBg}!important}';(document.head||document.documentElement).appendChild(s);})();"`;
      if (kt.includes('val launchBackgroundCss = ')) {
        kt = kt.replace(
          /val launchBackgroundCss = "\(function\(\)\{var s=document\.createElement\('style'\);s\.textContent='html\{background-color:#[0-9a-fA-F]+!important\}body\{background-color:#[0-9a-fA-F]+!important\}';\(document\.head\|\|document\.documentElement\)\.appendChild\(s\);}\)\(\);"/,
          () => launchCssLine
        );
      } else {
        kt = kt.replace(
          'webView.setBackgroundColor(ContextCompat.getColor(this, R.color.colorBackground))',
          () => `webView.setBackgroundColor(ContextCompat.getColor(this, R.color.colorBackground))\n        ${launchCssLine}`
        );
      }
      if (kt.includes('val launchBackgroundCss = ') && !kt.includes('view?.evaluateJavascript(launchBackgroundCss, null)')) {
        kt = kt.replace(
          'view?.evaluateJavascript(secretScript + polyfillSource, null)',
          () => `view?.evaluateJavascript(secretScript + polyfillSource, null)\n                view?.evaluateJavascript(launchBackgroundCss, null)`
        );
      }
      fs.writeFileSync(mainPath, kt);
    }
  }

  async injectDesktop(opts = {}) {
    await this.init();
    const iconPath = this.getIconPath('desktop');

    const tauriDir = path.join(this.frameworkRuntimesDir, 'src-tauri');
    if (!fs.existsSync(path.join(tauriDir, 'Cargo.toml'))) return;

    await this.injectDesktopIcons(iconPath, tauriDir);
    this.injectDesktopIdentity(tauriDir);
    await this.injectStaticSite('desktop');
    this.injectTargetUrl('desktop', opts.targetUrl);
    PolyfillBuilder.injectDesktop(this.frameworkRuntimesDir, this.userPluginsRoot());
    spliceNativeImplementation('desktop', this.frameworkRuntimesDir, this.userPluginsRoot());
  }

  async injectDesktopIcons(iconPath, tauriDir) {
    const iconsDir = path.join(tauriDir, 'icons');
    if (!fs.existsSync(iconsDir)) fs.mkdirSync(iconsDir, { recursive: true });

    const rgbaIcon = path.join(iconsDir, '_src_rgba.png');
    await this.prepareDesktopIcon(iconPath, rgbaIcon);

    const sizes = [32, 128, 256, 512];
    for (const size of sizes) {
      await this.resizeIconToFile(rgbaIcon, path.join(iconsDir, `${size}x${size}.png`), size, this.logger);
    }
    const p512 = path.join(iconsDir, '512x512.png');
    const p256 = path.join(iconsDir, '256x256.png');
    if (fs.existsSync(p512)) fs.copyFileSync(p512, path.join(iconsDir, 'icon.png'));
    if (fs.existsSync(p256)) fs.copyFileSync(p256, path.join(iconsDir, '128x128@2x.png'));

    await this.generateIco(rgbaIcon, path.join(iconsDir, 'icon.ico'), p256);
    if (this.#macosImageToolsAvailable) {
      await this.generateIcns(iconsDir, path.join(iconsDir, 'icon.icns'));
    } else if (this.logger?.info) {
      this.logger.info(`[native icons] skipped icon.icns (iconutil only available on macos)`);
    }

    try { fs.unlinkSync(rgbaIcon); } catch (e) { }
  }

  async prepareDesktopIcon(sourcePath, outPath) {
    try {
      const { PNG } = await import('pngjs');
      const inputBuffer = fs.readFileSync(sourcePath);
      const src = PNG.sync.read(inputBuffer);
      if (!this.#hasFullBleedContent(src)) {
        fs.copyFileSync(sourcePath, outPath);
      } else {
        const padded = this.#padIconCanvas(src, PNG);
        fs.writeFileSync(outPath, PNG.sync.write(padded));
      }
    } catch {
      fs.copyFileSync(sourcePath, outPath);
    }
    if (this.#macosImageToolsAvailable) {
      spawnSync('sips', ['-m', '/System/Library/ColorSync/Profiles/sRGB Profile.icc', outPath, '--out', outPath]);
    }
  }

  #hasFullBleedContent(src) {
    const { width, height, data } = src;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    let ptr = 3;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++, ptr += 4) {
        if (data[ptr] <= 10) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const contentW = maxX - minX + 1;
    const contentH = maxY - minY + 1;
    return (contentW / width > 0.88) || (contentH / height > 0.88);
  }

  #padIconCanvas(src, PNGClass) {
    const targetCanvas = 1024;
    const maxDimension = 824;
    const aspect = src.width / src.height;
    let targetW = maxDimension;
    let targetH = maxDimension;
    if (aspect > 1) {
      targetH = Math.round(maxDimension / aspect);
    } else if (aspect < 1) {
      targetW = Math.round(maxDimension * aspect);
    }
    const offsetX = Math.round((targetCanvas - targetW) / 2);
    const offsetY = Math.round((targetCanvas - targetH) / 2);

    const resampled = this.#resamplePng(src, targetW, targetH, PNGClass);
    const dst = new PNGClass({ width: targetCanvas, height: targetCanvas });
    const dstData = dst.data;
    const resData = resampled.data;
    const rowBytes = targetW * 4;
    for (let y = 0; y < targetH; y++) {
      const srcIdx = y * rowBytes;
      const dstIdx = ((y + offsetY) * targetCanvas + offsetX) * 4;
      resData.copy(dstData, dstIdx, srcIdx, srcIdx + rowBytes);
    }
    return dst;
  }

  async generateIco(sourcePng, outPath, icon256Path = null) {
    const icoSrc = icon256Path && fs.existsSync(icon256Path) ? icon256Path : outPath + '.tmp.png';
    const isTemp = icoSrc !== icon256Path;
    if (isTemp) {
      await this.resizeIconToFile(sourcePng, icoSrc, 256, this.logger);
    }

    let pngData;
    try { pngData = fs.readFileSync(icoSrc); } catch { return; }
    const headerSize = 6;
    const entrySize = 16;
    const dataOffset = headerSize + entrySize;

    const header = Buffer.alloc(headerSize);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(1, 4);

    const entry = Buffer.alloc(entrySize);
    entry.writeUInt8(0, 0);
    entry.writeUInt8(0, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(pngData.length, 8);
    entry.writeUInt32LE(dataOffset, 12);

    fs.writeFileSync(outPath, Buffer.concat([header, entry, pngData]));
    if (isTemp) {
      try { fs.unlinkSync(icoSrc); } catch (e) { }
    }
  }

  async generateIcns(iconsDir, outPath) {
    if (!this.#macosImageToolsAvailable) return;

    const iconsetDir = path.join(iconsDir, '_icon.iconset');
    if (!fs.existsSync(iconsetDir)) fs.mkdirSync(iconsetDir, { recursive: true });

    const mappings = [
      ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
    ];

    const source = path.join(iconsDir, '_src_rgba.png');
    if (fs.existsSync(source)) {
      const generated = new Map();
      for (const [name, size] of mappings) {
        const dest = path.join(iconsetDir, name);
        const existing = path.join(iconsDir, `${size}x${size}.png`);
        if (generated.has(size)) {
          fs.copyFileSync(generated.get(size), dest);
        } else if (fs.existsSync(existing)) {
          fs.copyFileSync(existing, dest);
          generated.set(size, dest);
        } else {
          await this.resizeIconToFile(source, dest, size, this.logger);
          if (fs.existsSync(dest)) generated.set(size, dest);
        }
      }
    }

    spawnSync('iconutil', ['-c', 'icns', iconsetDir, '-o', outPath]);
    fs.rmSync(iconsetDir, { recursive: true, force: true });
  }

  injectDesktopIdentity(tauriDir) {
    const name = NativeConfig.get('name', 'dframework');
    const identifier = NativeConfig.get('identifier', 'com.dframework.app');
    const version = NativeConfig.get('version', '1.0.0');

    const configPath = path.join(tauriDir, 'tauri.conf.json');
    if (!fs.existsSync(configPath)) return;

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.productName = name;
    config.identifier = identifier;
    config.version = version;

    if (config.app && config.app.windows && config.app.windows[0]) {
      config.app.windows[0].title = name;
      config.app.windows[0].width = NativeConfig.get('desktop.width', 1280);
      config.app.windows[0].height = NativeConfig.get('desktop.height', 720);
      config.app.windows[0].minWidth = NativeConfig.get('desktop.minWidth', undefined);
      config.app.windows[0].minHeight = NativeConfig.get('desktop.minHeight', undefined);
      config.app.windows[0].resizable = NativeConfig.get('desktop.resizable', true);
      config.app.windows[0].backgroundColor = this.launchColor();
    }

    fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');

    const cargoPath = path.join(tauriDir, 'Cargo.toml');
    if (fs.existsSync(cargoPath)) {
      let cargo = fs.readFileSync(cargoPath, 'utf8');
      cargo = cargo.replace(/^name\s*=\s*"[^"]*"/m, `name = "${name.toLowerCase().replace(/\s+/g, '-')}"`);
      cargo = cargo.replace(/^version\s*=\s*"[^"]*"/m, `version = "${version}"`);
      fs.writeFileSync(cargoPath, cargo);
    }
  }

  cleanStaleArtifacts(platform) {
    if (platform === 'ios') {
      const srcTauriDir = path.join(this.frameworkRuntimesDir, 'src-tauri');
      if (fs.existsSync(srcTauriDir)) {
        fs.rmSync(srcTauriDir, { recursive: true, force: true });
      }
    }
  }

  setPlistValue(plist, key, value) {
    const regex = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
    if (regex.test(plist)) {
      return plist.replace(regex, `$1${value}$2`);
    }
    return plist;
  }

  getIosOrientationValues(orientation) {
    const all = [
      'UIInterfaceOrientationPortrait',
      'UIInterfaceOrientationPortraitUpsideDown',
      'UIInterfaceOrientationLandscapeLeft',
      'UIInterfaceOrientationLandscapeRight',
    ];

    switch (orientation) {
      case 'portrait': return [all[0]];
      case 'landscape': return [all[2], all[3]];
      default: return all;
    }
  }

  setIosOrientations(plist, values) {
    if (plist.includes('UISupportedInterfaceOrientations')) {
      const regex = /<key>UISupportedInterfaceOrientations<\/key>\s*<array>[\s\S]*?<\/array>/;
      const arrayContent = values.map(v => `\t\t<string>${v}</string>`).join('\n');
      const replacement = `<key>UISupportedInterfaceOrientations</key>\n\t<array>\n${arrayContent}\n\t</array>`;
      return plist.replace(regex, replacement);
    }

    const arrayContent = values.map(v => `\t\t<string>${v}</string>`).join('\n');
    return plist.replace(
      '</dict>\n</plist>',
      `\t<key>UISupportedInterfaceOrientations</key>\n\t<array>\n${arrayContent}\n\t</array>\n</dict>\n</plist>`
    );
  }

  escapeXml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  darkenHex(hex, amount) {
    const rgb = this.hexToRgb(hex);
    const darken = (v) => Math.max(0, Math.round(v * (1 - amount)));
    const r = darken(rgb.r).toString(16).padStart(2, '0');
    const g = darken(rgb.g).toString(16).padStart(2, '0');
    const b = darken(rgb.b).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
  }

  async injectStaticSite(platform) {
    const targetDir = this.staticSiteTargetDir(platform);
    if (!targetDir) return;

    const staticDir = path.join(this.projectRoot, 'native', 'static');
    if (fs.existsSync(staticDir)) {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      fs.cpSync(staticDir, targetDir, { recursive: true });

      const indexPath = path.join(targetDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        this.rewriteIndexPaths(indexPath);
      }
    }

    await this.shipFrameworkAssets(targetDir);
  }

  staticSiteTargetDir(platform) {
    switch (platform) {
      case 'ios':
        return path.join(NativeToolchain.resolveIosSourceDir(this.frameworkRuntimesDir), 'static');
      case 'android':
        return path.join(this.frameworkRuntimesDir, 'app', 'src', 'main', 'assets', 'static');
      case 'desktop':
        return path.join(this.frameworkRuntimesDir, 'dist');
      default:
        return null;
    }
  }

  rewriteIndexPaths(indexPath) {
    let html = fs.readFileSync(indexPath, 'utf8');
    let changed = false;
    const rewrites = [
      { from: /href=["']\/css\//g, to: 'href="./css/' },
      { from: /src=["']\/js\//g, to: 'src="./js/' },
    ];
    for (const r of rewrites) {
      const next = html.replace(r.from, r.to);
      if (next !== html) {
        html = next;
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(indexPath, html);
    }
  }

  async shipFrameworkAssets(targetDir) {
    if (!fs.existsSync(targetDir)) return;

    const indexPath = path.join(targetDir, 'index.html');
    if (!fs.existsSync(indexPath)) return;
    const html = fs.readFileSync(indexPath, 'utf8');
    const wantsCss = /dstrn\.css/.test(html);
    const wantsJs = /dstrn\.js/.test(html);

    if (wantsJs || wantsCss) {
      await this.compileFrameworkAssets(wantsJs, wantsCss);
    }

    if (wantsCss) {
      this.copyFrameworkAsset(targetDir, 'css', 'dstrn.css');
      this.copyFrameworkFonts(targetDir);
      this.rewriteFontUrls(path.join(targetDir, 'css', 'dstrn.css'));
    }
    if (wantsJs) {
      this.copyFrameworkAsset(targetDir, 'js', 'dstrn.js');
    }
  }

  async compileFrameworkAssets(wantsJs, wantsCss) {
    if (wantsJs) {
      const res = await AssetCompiler.compileJs(this.projectRoot);
      if (res && res.success === false) {
        Terminal.warn(`failed to compile js bundle: ${res.error?.message || 'unknown error'}`);
      }
    }
    if (wantsCss) {
      const res = AssetCompiler.compileCss(this.projectRoot);
      if (res && res.success === false) {
        Terminal.warn(`failed to compile css bundle: ${res.error?.message || 'unknown error'}`);
      }
    }
  }

  copyFrameworkAsset(targetDir, sub, file) {
    const userStatic = path.join(this.projectRoot, 'native', 'static', sub, file);
    if (fs.existsSync(userStatic)) return;

    const assetSubDir = path.join(targetDir, sub);
    if (!fs.existsSync(assetSubDir)) fs.mkdirSync(assetSubDir, { recursive: true });
    const dest = path.join(assetSubDir, file);

    const shadowSource = path.join(this.projectRoot, 'storage', 'framework', 'public', sub, file);
    if (!fs.existsSync(shadowSource)) {
      Terminal.warn(`compiled asset not found: ${sub}/${file}`);
      return;
    }

    fs.copyFileSync(shadowSource, dest);
  }

  copyFrameworkFonts(targetDir) {
    const shadowFontDir = path.join(this.projectRoot, 'storage', 'framework', 'public', 'font');
    if (!fs.existsSync(shadowFontDir)) {
      Terminal.warn('compiled asset not found: font');
      return;
    }

    const fontDir = path.join(targetDir, 'font');
    const fonts = fs.readdirSync(shadowFontDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.woff2'));
    for (const font of fonts) {
      // user supplied fonts already landed here through the static copy
      if (fs.existsSync(path.join(this.projectRoot, 'native', 'static', 'font', font.name))) continue;
      if (!fs.existsSync(fontDir)) fs.mkdirSync(fontDir, { recursive: true });
      fs.copyFileSync(path.join(shadowFontDir, font.name), path.join(fontDir, font.name));
    }
  }

  rewriteFontUrls(cssPath) {
    if (!fs.existsSync(cssPath)) return;

    const css = fs.readFileSync(cssPath, 'utf8');
    // the shipped css sits in css/ so font urls must climb one level
    const rewritten = css
      .replace(/url\(\/font\//g, 'url(../font/')
      .replace(/url\("\/font\//g, 'url("../font/')
      .replace(/url\('\/font\//g, "url('../font/");
    if (rewritten !== css) {
      fs.writeFileSync(cssPath, rewritten);
    }
  }

  injectTargetUrl(platform, overrideUrl = null) {
    const targetUrl = overrideUrl || NativeConfig.resolveUrl(platform);

    switch (platform) {
      case 'ios': {
        const vcPath = path.join(NativeToolchain.resolveIosSourceDir(this.frameworkRuntimesDir), 'ViewController.swift');
        if (!fs.existsSync(vcPath)) return;
        let swift = fs.readFileSync(vcPath, 'utf8');
        swift = swift.replace(
          /targetUrl\s*=\s*"[^"]*"/,
          `targetUrl = "${targetUrl}"`
        );
        swift = swift.replace(
          /var allowedOrigins:\s*Set<String>\s*=\s*\[[\s\S]*?\]/,
          `var allowedOrigins: Set<String> = ${AssetInjector.#swiftArrayLiteral(this.allowedOriginsList(platform))}`
        );
        fs.writeFileSync(vcPath, swift);
        break;
      }
      case 'android': {
        const stringsPath = path.join(this.frameworkRuntimesDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
        if (fs.existsSync(stringsPath)) {
          let strings = fs.readFileSync(stringsPath, 'utf8');
          if (strings.includes('dstrn_target_url')) {
            strings = strings.replace(
              /<string name="dstrn_target_url">.*<\/string>/,
              `<string name="dstrn_target_url">${this.escapeXml(targetUrl)}</string>`
            );
          } else {
            strings = strings.replace(
              '</resources>',
              `    <string name="dstrn_target_url">${this.escapeXml(targetUrl)}</string>\n</resources>`
            );
          }
          fs.writeFileSync(stringsPath, strings);
        }

        const mainPath = path.join(this.frameworkRuntimesDir, 'app', 'src', 'main', 'java', 'com', 'dframework', 'MainActivity.kt');
        if (fs.existsSync(mainPath)) {
          let kt = fs.readFileSync(mainPath, 'utf8');
          const origins = this.allowedOriginsList(platform);
          if (origins.length === 0) {
            kt = kt.replace(/b\.allowedOrigins\s*=\s*[^\n]+/, 'b.allowedOrigins = emptySet()');
          } else {
            const ktSet = origins.map((o) => `"${AssetInjector.#escapeCodeString(o)}"`).join(', ');
            kt = kt.replace(/b\.allowedOrigins\s*=\s*[^\n]+/, `b.allowedOrigins = setOf(${ktSet})`);
          }
          fs.writeFileSync(mainPath, kt);
        }
        break;
      }
      case 'desktop': {
        const configPath = path.join(this.frameworkRuntimesDir, 'src-tauri', 'tauri.conf.json');
        if (fs.existsSync(configPath)) {
          const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
          config.build = config.build || {};
          config.build.devUrl = targetUrl;
          fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
        }
        const mainRsPath = path.join(this.frameworkRuntimesDir, 'src-tauri', 'src', 'main.rs');
        if (fs.existsSync(mainRsPath)) {
          let mainRs = fs.readFileSync(mainRsPath, 'utf8');
          const origins = this.allowedOriginsList(platform);
          const rustArray = origins.map((o) => `"${AssetInjector.#escapeCodeString(o)}"`).join(', ');
          mainRs = mainRs.replace(
            /\/\* @dstrn-allowed-origins \*\/[\s\S]*?\/\* @end-dstrn-allowed-origins \*\//,
            `/* @dstrn-allowed-origins */ ${rustArray} /* @end-dstrn-allowed-origins */`
          );
          fs.writeFileSync(mainRsPath, mainRs);
        }
        break;
      }
    }
  }

  allowedOriginsList(platform) {
    return NativeConfig.resolveAllowedOrigins(platform);
  }

  hasMacOsImageTools() {
    if (process.platform !== 'darwin') return false;
    const sips = spawnSync('which', ['sips'], { stdio: 'ignore' });
    if (sips.status !== 0) return false;
    const iconutil = spawnSync('which', ['iconutil'], { stdio: 'ignore' });
    if (iconutil.status !== 0) return false;
    return true;
  }

  async resizeIconToFile(sourcePath, outPath, size, logger) {
    if (this.#macosImageToolsAvailable) {
      spawnSync('sips', ['-z', String(size), String(size), sourcePath, '--out', outPath]);
      return;
    }
    try {
      const { PNG } = await import('pngjs');
      const inputBuffer = fs.readFileSync(sourcePath);
      const src = PNG.sync.read(inputBuffer);
      const dst = this.#resamplePng(src, size, size, PNG);
      const outputBuffer = PNG.sync.write(dst);
      fs.writeFileSync(outPath, outputBuffer);
    } catch (e) {
      if (logger?.warn) logger.warn(`[native icons] failed to write ${outPath}: ${e.message}`);
    }
  }

  #resamplePng(src, targetWidth, targetHeight, PNGClass) {
    const dst = new PNGClass({ width: targetWidth, height: targetHeight });
    const srcWidth = src.width;
    const srcHeight = src.height;
    const srcData = src.data;
    const dstData = dst.data;
    const xRatio = srcWidth / targetWidth;
    const yRatio = srcHeight / targetHeight;

    for (let y = 0; y < targetHeight; y++) {
      const srcY = y * yRatio;
      const y0 = Math.floor(srcY);
      const y1 = Math.min(y0 + 1, srcHeight - 1);
      const yWeight = srcY - y0;

      for (let x = 0; x < targetWidth; x++) {
        const srcX = x * xRatio;
        const x0 = Math.floor(srcX);
        const x1 = Math.min(x0 + 1, srcWidth - 1);
        const xWeight = srcX - x0;

        const dstIdx = (y * targetWidth + x) * 4;

        for (let c = 0; c < 4; c++) {
          const p00 = srcData[(y0 * srcWidth + x0) * 4 + c];
          const p10 = srcData[(y0 * srcWidth + x1) * 4 + c];
          const p01 = srcData[(y1 * srcWidth + x0) * 4 + c];
          const p11 = srcData[(y1 * srcWidth + x1) * 4 + c];

          const top = p00 + (p10 - p00) * xWeight;
          const bottom = p01 + (p11 - p01) * xWeight;
          dstData[dstIdx + c] = Math.round(top + (bottom - top) * yWeight);
        }
      }
    }
    return dst;
  }

  static #escapeCodeString(str) {
    return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  static #swiftArrayLiteral(arr) {
    if (arr.length === 0) return '[]';
    return '[' + arr.map((o) => `"${AssetInjector.#escapeCodeString(o)}"`).join(', ') + ']';
  }
}