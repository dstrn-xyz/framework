/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import Terminal from './Terminal.js';
import Inflector from '../core/support/Inflector.js';
import Config from '../core/support/Config.js';
import Env from '../core/support/Env.js';
import { resolveBasePath, projectBasePath } from '../core/support/BasePath.js';
import { walkDirSync, isCodeFile, stripCodeExtension } from '../core/support/InternalHelpers.js';

export default class Command {
  static #templatesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'templates');

  constructor() {
    this.terminal = Terminal;
    this.options = Object.create(null);
    this.arguments = [];
  }

  /**
   * parse cli arguments into options and positional values
   * @param {string[]} [argv=[]] - raw arguments
   * @param {object} [optionsConfig={}] - option parser config
   * @returns {{ options: object, positional: Array }}
   */
  parseCommandArguments(argv = [], optionsConfig = {}) {
    const defaults = [
      'dry-run', 'force', 'preview', 'archive', 'verbose', 'v',
      'help', 'h', 'quiet', 'q', 'debug', 'all',
      'yes', 'y', 'no', 'raw', 'json', 'sync', 'async',
      'watch', 'fix', 'prod', 'dev', 'local',
      'staging', 'proxy', 'edge', 'install'
    ];
    const booleanList = Array.isArray(optionsConfig.booleans)
      ? [...defaults, ...optionsConfig.booleans]
      : defaults;
    const booleanSet = new Set(booleanList.map(b => b.toLowerCase()));

    const options = Object.create(null);
    const positional = [];

    const setOption = (k, v) => {
      if (k === '__proto__' || k === 'prototype' || k === 'constructor') return;
      options[k] = v;
    };

    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (typeof arg !== 'string') {
        positional.push(arg);
        continue;
      }
      if (arg === '--') {
        positional.push(...argv.slice(i + 1));
        break;
      }
      if (arg.startsWith('--')) {
        const eqIdx = arg.indexOf('=');
        if (eqIdx !== -1) {
          const key = arg.slice(2, eqIdx);
          const rawValue = arg.slice(eqIdx + 1);
          // boolean flags coerce their =value so --force=false really means false
          setOption(key, booleanSet.has(key.toLowerCase()) ? Env.parseBoolean(rawValue, false) : rawValue);
        } else {
          const key = arg.slice(2);
          const isBool = booleanSet.has(key.toLowerCase());
          if (!isBool && i + 1 < argv.length && (!String(argv[i + 1]).startsWith('-') || /^-?[0-9.]+$/.test(String(argv[i + 1])))) {
            setOption(key, argv[++i]);
          } else {
            setOption(key, true);
          }
        }
      } else if (arg.startsWith('-') && arg.length > 1 && !/^[0-9.-]+$/.test(arg)) {
        const eqIdx = arg.indexOf('=');
        if (eqIdx !== -1) {
          const key = arg.slice(1, eqIdx);
          const rawValue = arg.slice(eqIdx + 1);
          setOption(key, booleanSet.has(key.toLowerCase()) ? Env.parseBoolean(rawValue, false) : rawValue);
        } else {
          const key = arg.slice(1);
          const isBool = booleanSet.has(key.toLowerCase());
          if (!isBool && i + 1 < argv.length && (!String(argv[i + 1]).startsWith('-') || /^-?[0-9.]+$/.test(String(argv[i + 1])))) {
            setOption(key, argv[++i]);
          } else {
            setOption(key, true);
          }
        }
      } else {
        positional.push(arg);
      }
    }

    if (this && this !== Command.prototype) {
      this.options = options;
      this.arguments = positional;
    }
    return { options, positional };
  }

  /**
   * execute the command logic
   * @param {string[]} args - command line arguments
   * @returns {Promise<void>}
   */
  async handle(args) {
    throw new Error('command must implement handle()');
  }

  info(msg) { this.terminal.info(msg); }
  success(msg) { this.terminal.success(msg); }
  error(msg) { this.terminal.error(msg); }
  warn(msg) { this.terminal.warn(msg); }
  log(msg) { this.terminal.log(msg); }
  header(action) { this.terminal.header(action); }
  item(name, status, options) { this.terminal.item(name, status, options); }
  completion(summary, durationMs) { this.terminal.completion(summary, durationMs); }
  completionError(summary, durationMs) { this.terminal.completionError(summary, durationMs); }
  table(headers, rows) { return this.terminal.table(headers, rows); }
  option(name, fallback = null) {
    return this.options && this.options[name] !== undefined ? this.options[name] : fallback;
  }
  hasOption(name) {
    return Boolean(this.options && Object.prototype.hasOwnProperty.call(this.options, name));
  }
  argument(index = 0, fallback = null) {
    return this.arguments && this.arguments[index] !== undefined ? this.arguments[index] : fallback;
  }
  clearLine() { this.terminal.clearLine(); }
  progress(label, percent) { this.terminal.progress(label, percent); }
  get colors() { return this.terminal.colors; }
  badge(label, color = 'blue') { return this.terminal.badge(label, color); }
  stripColors(str) { return this.terminal.stripColors(str); }

  async confirmAction(message) {
    const { confirmSelect } = await import('./Prompt.js');
    return confirmSelect(`\n ${this.badge('WARN', 'yellow')} ${message}`);
  }

  async guardConfirmation(force, nonTtyMsg, promptMsg, cancelMsg) {
    if (force) return true;
    if (!process.stdout.isTTY || !process.stdin.isTTY) {
      this.error(nonTtyMsg);
      return false;
    }
    const confirmed = await this.confirmAction(promptMsg);
    if (!confirmed) {
      this.info(cancelMsg);
      return null;
    }
    return true;
  }

  async guardProduction(force, nonTtyMsg, promptMsg, cancelMsg) {
    if (Env.resolveEnvName(Config.get('app.env')) !== 'production') return true;
    return this.guardConfirmation(force, nonTtyMsg, promptMsg, cancelMsg);
  }

  async guardConfirmationCode(force, nonTtyMsg, promptMsg, cancelMsg) {
    return this.#guardExitCode(await this.guardConfirmation(force, nonTtyMsg, promptMsg, cancelMsg));
  }

  async guardProductionCode(force, nonTtyMsg, promptMsg, cancelMsg) {
    return this.#guardExitCode(await this.guardProduction(force, nonTtyMsg, promptMsg, cancelMsg));
  }

  // cancelled guards exit 0 while blocked guards exit 1 so callers can bail with the returned code
  #guardExitCode(ok) {
    if (ok === false) return 1;
    if (ok === null) return 0;
    return null;
  }

  resolveTargetDir(dir) {
    // an explicit dir is user input relative to cwd while the omitted
    // default belongs to the configured project root
    return dir ? path.resolve(process.cwd(), dir) : projectBasePath();
  }

  async loadModels(base = null) {
    const root = resolveBasePath([base, Config.get('app.basePath')]);
    const modelsDir = path.join(root, 'models');
    if (!fs.existsSync(modelsDir)) return [];

    const loaded = [];
    const files = walkDirSync(modelsDir).filter(f => isCodeFile(f));
    for (const fullPath of files) {
      const name = stripCodeExtension(path.basename(fullPath));
      try {
        const mod = await import(pathToFileURL(fullPath).href);
        globalThis[name] = mod.default;
        loaded.push(name);
      } catch (e) {
        this.warn(`failed to load model ${name}: ${e.message}`);
      }
    }
    return loaded;
  }

  migrationTimestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const yyyy = date.getFullYear();
    const mm = pad(date.getMonth() + 1);
    const dd = pad(date.getDate());
    const hh = pad(date.getHours());
    const min = pad(date.getMinutes());
    const ss = pad(date.getSeconds());
    return `${yyyy}_${mm}_${dd}_${hh}${min}${ss}`;
  }

  ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  }

  parseScaffoldArgs(args = []) {
    const { options, positional } = this.parseCommandArguments(args, { booleans: ['ts'] });
    return { positional, extension: options.ts ? '.ts' : '.js' };
  }

  generateClassScaffold({
    rawName,
    suffix = '',
    targetDir,
    templateFile,
    successLabel,
    extension = '.js',
    extraPlaceholders = {}
  }) {
    const subDir = path.dirname(rawName);
    const base = stripCodeExtension(path.basename(rawName));
    let name = Inflector.pascalCase(base);
    if (suffix && !name.endsWith(suffix)) {
      name += suffix;
    }
    const fileName = subDir !== '.' ? path.join(subDir, `${name}${extension}`) : `${name}${extension}`;
    const resolvedPlaceholders = typeof extraPlaceholders === 'function'
      ? extraPlaceholders({ name, base, subDir })
      : extraPlaceholders;

    return this.generateFromTemplate({
      name,
      fileName,
      targetDir,
      templateFile,
      extension,
      placeholders: { name, ...resolvedPlaceholders },
      successLabel
    });
  }

  generateFromTemplate({
    name,
    targetDir,
    templateFile,
    placeholders = {},
    fileName,
    extension = '.js',
    existsCheck = true,
    successLabel
  }) {
    if (!name) {
      throw new Error('name is required');
    }

    const baseRoot = projectBasePath();
    const resolvedTarget = path.isAbsolute(targetDir) ? targetDir : path.join(baseRoot, targetDir);
    this.ensureDir(resolvedTarget);

    const resolvedName = fileName || `${name}${extension}`;
    const filePath = path.join(resolvedTarget, resolvedName);
    const resolvedFilePath = path.resolve(filePath);
    const normalizedTarget = path.resolve(resolvedTarget);
    if (!resolvedFilePath.startsWith(normalizedTarget + path.sep)) {
      throw new Error('invalid target file path');
    }

    this.ensureDir(path.dirname(filePath));

    // ts output prefers a typed template variant and falls back to the js one so every generator keeps working
    let resolvedTemplate = templateFile;
    if (extension === '.ts' && templateFile.endsWith('.js.tpl')) {
      const tsVariant = templateFile.replace(/\.js\.tpl$/, '.ts.tpl');
      if (fs.existsSync(path.join(Command.#templatesDir, tsVariant))) resolvedTemplate = tsVariant;
    }

    const content = this.renderTemplate(resolvedTemplate, placeholders);
    try {
      fs.writeFileSync(filePath, content, existsCheck ? { flag: 'wx' } : {});
    } catch (err) {
      if (err.code === 'EEXIST' && existsCheck) {
        this.error(`file already exists at ${filePath}`);
        return { exists: true, code: 1 };
      }
      throw err;
    }

    const rel = path.relative(baseRoot, filePath);
    this.completion(`${successLabel || 'file'} created at ${rel}`);
    return { filePath, content, code: 0 };
  }

  renderTemplate(templateFile, placeholders = {}) {
    const templatePath = path.join(Command.#templatesDir, templateFile);
    if (!fs.existsSync(templatePath)) {
      throw new Error(`template ${templateFile} not found`);
    }

    let content = fs.readFileSync(templatePath, 'utf8');
    for (const [key, value] of Object.entries(placeholders)) {
      content = content.replaceAll(`{${key}}`, () => value);
    }
    return content;
  }
}