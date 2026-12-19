/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import Command from '../../Command.js';
import Inflector from '../../../core/support/Inflector.js';
import { isNameValid } from '../../../core/native/PluginDiscovery.js';
import { projectBasePath } from '../../../core/support/BasePath.js';

export default class MakePluginCommand extends Command {
  get signature() {
    return 'make:plugin <name>';
  }

  get description() {
    return 'scaffold a cross platform native plugin';
  }

  get group() {
    return 'native';
  }

  async handle(args = []) {
    const name = args[0];
    if (!name) {
      this.error('please provide a plugin name: dstrn make:plugin sensor');
      return 1;
    }

    if (!isNameValid(name)) {
      this.error('invalid plugin name: lowercase alphanumeric only (e.g. sensor or barcodescanner)');
      return 1;
    }

    const pluginDir = path.resolve(projectBasePath(), 'native', 'plugins', name);
    if (fs.existsSync(pluginDir)) {
      this.error(`plugin "${name}" already exists at native/plugins/${name}`);
      return 1;
    }

    this.ensureDir(pluginDir);

    const files = [
      { tpl: 'native_plugin_js.tpl', out: 'index.js' },
      { tpl: 'native_plugin_swift.tpl', out: 'Plugin.swift' },
      { tpl: 'native_plugin_kt.tpl', out: 'Plugin.kt' },
      { tpl: 'native_plugin_rs.tpl', out: 'Plugin.rs' }
    ];

    const className = Inflector.pascalCase(name);
    let content;
    this.header(`scaffolding native plugin "${name}"`);
    try {
      for (const file of files) {
        content = this.renderTemplate(file.tpl, { name, className });
        fs.writeFileSync(path.join(pluginDir, file.out), content);
        this.item(path.join('native/plugins', name, file.out), 'ok');
      }
    } catch (e) {
      this.completionError(`failed to create native plugin: ${e.message}`);
      return 1;
    }

    this.completion(`native plugin "${name}" created at native/plugins/${name}`);
    return 0;
  }
}
