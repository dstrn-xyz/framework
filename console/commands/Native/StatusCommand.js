/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import NativeConfig from './NativeConfig.js';
import AssetInjector from './AssetInjector.js';

export default class StatusCommand extends Command {
  get signature() {
    return 'native:status';
  }

  get description() {
    return 'display the resolved native config and readiness';
  }

  get group() {
    return 'native';
  }

  async handle(args) {
    const projectRoot = projectBasePath();
    await NativeConfig.load(projectRoot);
    const config = NativeConfig.all();

    this.header('native configuration');

    this.log(`  name          ${config.name}`);
    this.log(`  identifier    ${config.identifier}`);
    this.log(`  version       ${config.version} (${config.build})`);

    this.log('');
    this.log(`  ${this.colors.content_d}icon${this.colors.reset}`);
    // the global icon is classified with ios rules since only ios consumes a .icon bundle
    const icon = this.#iconState('ios', config.icon.source);
    this.log(`  source        ${config.icon.source} (${icon.label})`);
    this.log(`  background    ${config.icon.background}`);
    this.log(`  padding       ${config.icon.padding}`);

    if (icon.kind === 'file') {
      let stats = null;
      try { stats = fs.statSync(config.icon.source); } catch { stats = null; }
      if (stats) this.log(`  size          ${Math.round(stats.size / 1024)}KB`);
    }

    this.log('');
    this.log(`  ${this.colors.content_d}splash${this.colors.reset}`);
    this.log(`  enabled       ${config.splash.enabled}`);
    this.log(`  background    ${config.splash.background}`);
    this.log(`  fadeOut       ${config.splash.fadeOut}ms`);

    this.log('');
    this.log(`  ${this.colors.content_d}theme${this.colors.reset}`);
    this.log(`  statusBar     ${config.theme.statusBar}`);
    this.log(`  primary       ${config.theme.primary}`);
    this.log(`  background    ${config.theme.background}`);
    this.log(`  safeArea      ${config.theme.safeArea}`);

    this.log('');
    this.log(`  ${this.colors.content_d}platforms${this.colors.reset}`);
    this.log(`  ios           orientation=${config.ios.orientation}`);
    this.log(`  android       minSdk=${config.android.minSdk} targetSdk=${config.android.targetSdk}`);
    this.log(`  desktop       ${config.desktop.width}x${config.desktop.height} resizable=${config.desktop.resizable}`);

    this.log('');
    this.log(`  ${this.colors.content_d}resolved icons${this.colors.reset}`);
    for (const platform of ['ios', 'android', 'desktop']) {
      const source = NativeConfig.resolveIconSource(platform);
      const icon = this.#iconState(platform, source);
      this.log(`  ${platform.padEnd(13)} ${source || 'framework default'} (${source ? icon.label : 'framework default'})`);
    }

    const runtimeLines = [];
    for (const platform of ['ios', 'android', 'desktop']) {
      const runtimeDir = path.join(projectRoot, 'native', 'runtimes', platform);
      if (!fs.existsSync(runtimeDir)) continue;
      const tracked = fs.existsSync(path.join(runtimeDir, '.dframework-runtime.json'));
      runtimeLines.push(`  ${platform.padEnd(13)} ${tracked ? 'tracked' : 'no manifest'}`);
    }
    if (runtimeLines.length > 0) {
      this.log('');
      this.log(`  ${this.colors.content_d}runtime copies${this.colors.reset}`);
      for (const line of runtimeLines) this.log(line);
    }

    const pluginsDir = path.join(projectRoot, 'native', 'plugins');
    if (fs.existsSync(pluginsDir)) {
      const plugins = fs.readdirSync(pluginsDir).filter(f =>
        fs.statSync(path.join(pluginsDir, f)).isDirectory()
      );
      if (plugins.length > 0) {
        this.log('');
        this.log(`  ${this.colors.content_d}plugins${this.colors.reset}`);
        for (const p of plugins) {
          this.log(`  ${p}`);
        }
      }
    }

    this.log('');
    return 0;
  }

  #iconState(platform, source) {
    const kind = AssetInjector.resolveIconKind(platform, source);
    const label = {
      file: 'found',
      bundle: 'found (.icon bundle)',
      missing: 'not found',
      unsupported: 'unsupported type',
    }[kind];
    return { kind, label };
  }
}
