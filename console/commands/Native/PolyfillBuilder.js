/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { substitutePlugins, buildNativeMethodsMapping, resolveIosSourceDir } from '../../../core/native/PluginInjector.js';
import NativeConfig from './NativeConfig.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const POLYFILL_DIR = path.join(__dirname, '..', '..', '..', 'core', 'js', 'polyfill');
const BRIDGE_FILE = path.join(__dirname, '..', '..', '..', 'core', 'js', 'native.js');

export default class PolyfillBuilder {
  static build(platform, userPluginsRoot) {
    const transportFile = path.join(POLYFILL_DIR, `transport-${platform}.js`);
    const transport = fs.readFileSync(transportFile, 'utf8');
    let bridge = fs.readFileSync(BRIDGE_FILE, 'utf8');
    bridge = substitutePlugins(bridge, userPluginsRoot);
    bridge = PolyfillBuilder.substituteTimeout(bridge);

    let reg = '';
    try {
      const mapping = buildNativeMethodsMapping(platform, userPluginsRoot);
      reg = `\nif (typeof window !== 'undefined' && typeof window.__dstrn_register_native_methods === 'function') { window.__dstrn_register_native_methods(${JSON.stringify(mapping)}); }\n`;
    } catch { }

    return transport + '\n' + bridge + reg;
  }

  static substituteTimeout(source, timeoutMs) {
    const ms = (timeoutMs !== undefined && timeoutMs !== null)
      ? Math.max(1, Math.floor(Number(timeoutMs) || 30000))
      : NativeConfig.resolveTimeout();
    return source.replace(
      /\/\*\s*@dstrn-timeout\s*\*\/\s*\d+\s*\/\*\s*@end-dstrn-timeout\s*\*\//,
      String(ms)
    );
  }

  static injectIos(runtimeDir, userPluginsRoot) {
    const polyfill = PolyfillBuilder.build('ios', userPluginsRoot);
    const assetsDir = path.join(resolveIosSourceDir(runtimeDir), 'polyfill');
    if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'bridge.js'), polyfill);
  }

  static injectAndroid(runtimeDir, userPluginsRoot) {
    const polyfill = PolyfillBuilder.build('android', userPluginsRoot);
    const assetsDir = path.join(runtimeDir, 'app', 'src', 'main', 'assets');
    if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'bridge.js'), polyfill);
  }

  static injectDesktop(runtimeDir, userPluginsRoot) {
    const polyfill = PolyfillBuilder.build('desktop', userPluginsRoot);
    const destPath = path.join(runtimeDir, 'src-tauri', 'src', 'bridge.js');
    const destDir = path.dirname(destPath);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    fs.writeFileSync(destPath, polyfill);
  }
}
