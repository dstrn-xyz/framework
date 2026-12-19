/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import Command from '../Command.js';
import Config from '../../core/support/Config.js';
import { projectBasePath } from '../../core/support/BasePath.js';
import { stripCodeExtension } from '../../core/support/InternalHelpers.js';

export default class RunCommand extends Command {
  get signature() {
    return 'run <name>';
  }

  get description() {
    return 'run a named command from the project console/commands directory';
  }

  async handle(args = []) {
    const name = args[0];

    if (!name) {
      this.error('missing command name');
      this.log('usage: dstrn run ExampleCommand');
      return 1;
    }

    const base = projectBasePath();
    const commandsDir = path.resolve(base, 'console', 'commands');
    let cleanName = stripCodeExtension(name);
    cleanName = cleanName.replace(/^(\.?[\/\\])?console[\/\\]commands[\/\\]/, '');
    const resolveCommandFile = (target) => {
      const full = path.resolve(commandsDir, target);
      return full.startsWith(commandsDir + path.sep) && fs.existsSync(full) ? full : null;
    };
    const altName = cleanName.endsWith('Command') ? cleanName.slice(0, -7) : `${cleanName}Command`;
    const candidates = [
      `${cleanName}.js`, `${altName}.js`,
      `${cleanName}.ts`, `${altName}.ts`,
      `${cleanName}.mjs`, `${altName}.mjs`
    ];
    let filePath = null;
    for (const candidate of candidates) {
      filePath = resolveCommandFile(candidate);
      if (filePath) break;
    }
    if (!filePath) {
      this.error(`command console/commands/${cleanName}.js not found`);
      return 1;
    }

    let app = null;
    try {
      await import('../../core/Exports.js');
      const { default: App } = await import('../../core/App.js');
      app = new App({
        basePath: base,
        viewsPath: path.join(base, 'views'),
        publicPath: path.join(base, 'public'),
        enableWatcher: false
      });
      await app.boot();
      await this.loadModels(base);

      const module = await import(pathToFileURL(filePath).href);
      const CommandClass = module.default;

      if (!CommandClass) {
        this.error('command must export default class');
        if (app) { try { await app.close(); } catch (closeErr) { this.warn(`app close failed: ${closeErr.message}`); } }
        return 1;
      }

      const instance = new CommandClass();
      if (typeof instance.handle !== 'function') {
        this.error('command must have a handle() method');
        if (app) { try { await app.close(); } catch (closeErr) { this.warn(`app close failed: ${closeErr.message}`); } }
        return 1;
      }

      const rawArgs = args.slice(1);
      const parsed = instance.parseCommandArguments?.(rawArgs) ?? Command.prototype.parseCommandArguments.call(instance, rawArgs);

      if ((!instance.options || Object.keys(instance.options).length === 0) && parsed?.options) {
        instance.options = parsed.options;
      }
      if ((!instance.arguments || instance.arguments.length === 0) && parsed?.positional) {
        instance.arguments = parsed.positional;
      }
      instance.rawArgs = rawArgs;

      if (typeof instance.option !== 'function') {
        instance.option = Command.prototype.option.bind(instance);
      }
      if (typeof instance.hasOption !== 'function') {
        instance.hasOption = Command.prototype.hasOption.bind(instance);
      }
      if (typeof instance.argument !== 'function') {
        instance.argument = Command.prototype.argument.bind(instance);
      }

      const start = Date.now();
      this.header(`running ${cleanName}`);
      const result = await instance.handle(rawArgs, instance.options);
      const exitCode = typeof result === 'number' ? result : 0;
      const ms = Date.now() - start;

      if (app) {
        try { await app.close(); } catch (closeErr) { this.warn(`app close failed: ${closeErr.message}`); }
      }
      if (exitCode !== 0) {
        this.completionError(`command failed with exit code ${exitCode}`, ms);
        return exitCode;
      }
      this.completion('command finished', ms);
      return 0;
    } catch (err) {
      if (app) {
        try { await app.close(); } catch (closeErr) { this.warn(`app close failed: ${closeErr.message}`); }
      }
      this.completionError('command execution failed');
      if (Config.get('app.debug')) console.error(err);
      return 1;
    }
  }
}
