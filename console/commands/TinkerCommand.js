/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import repl from 'repl';
import util from 'util';
import { pathToFileURL } from 'url';
import Command from '../Command.js';
import Terminal from '../Terminal.js';
import { projectBasePath } from '../../core/support/BasePath.js';
import { getActiveApp } from '../../core/support/RuntimeRegistry.js';
import { walkDirSync, isCodeFile, stripCodeExtension } from '../../core/support/InternalHelpers.js';
import { CHAINABLE_QUERY_METHODS, TERMINAL_QUERY_METHODS } from '../../core/database/ModelQueryBuilder.js';

const MODEL_STATIC_METHODS = [
  'all', 'find', 'get', 'first', 'firstWhere', 'firstOrCreate', 'updateOrCreate',
  'create', 'query', 'factory', 'latest', 'paginate', 'with', 'when', 'unless',
  ...CHAINABLE_QUERY_METHODS.filter(m => m !== 'table'),
  ...TERMINAL_QUERY_METHODS
];

const FACADE_COMPLETIONS = {
  DB: ['table', 'query', 'insert', 'update', 'delete', 'transaction', 'inTransaction', 'transactionDepth', 'currentConnection', 'getTableNames', 'getPrimaryKeys', 'close'],
  Schema: ['create', 'table', 'hasTable', 'hasColumn', 'drop', 'dropIfExists', 'rename'],
  Factory: ['make', 'create', 'count', 'times', 'state', 'sequence', 'for', 'has', 'afterMaking', 'afterCreating'],
  fake: ['uuid', 'name', 'firstName', 'lastName', 'username', 'email', 'password', 'word', 'words', 'sentence', 'paragraph', 'slug', 'url', 'number', 'integer', 'float', 'boolean', 'pick', 'shuffle', 'date', 'pastDate', 'futureDate', 'phone', 'ip'],
  Auth: ['check', 'user', 'id', 'login', 'logout', 'guard'],
  Session: ['get', 'set', 'has', 'forget', 'flash', 'permanent', 'regenerate', 'flush', 'all', 'id'],
  Route: ['get', 'post', 'put', 'delete', 'patch', 'group', 'prefix', 'middleware', 'shield', 'csrf', 'track', 'domain', 'port', 'basicAuth', 'url'],
  Socket: ['on', 'broadcast', 'toUser', 'toUsers', 'toSession', 'setState', 'liveNotify', 'revokeUser'],
  Job: ['dispatch', 'fake', 'assertDispatched', 'assertNotDispatched'],
  Mail: ['send', 'raw', 'fake', 'assertSent', 'assertNotSent'],
  Config: ['get', 'set', 'has', 'all'],
  Storage: ['disk', 'put', 'get', 'exists', 'delete', 'url'],
  Log: ['info', 'warn', 'error', 'debug'],
  Tracker: ['capture', 'sink', 'flush']
};

const DOT_COMMANDS = ['.models', '.factories', '.facades', '.tables', '.help', '.exit', '.clear', '.break'];
const REPL_KEYWORDS = ['await', 'const', 'let', 'return', 'async', 'true', 'false', 'null'];

export const SYM_TINKER_EXTRACT_CODE = Symbol('tinkerExtractCode');
export const SYM_TINKER_BOOTSTRAP_APP = Symbol('tinkerBootstrapApp');
export const SYM_TINKER_PRELOAD_FRAMEWORK = Symbol('tinkerPreloadFramework');
export const SYM_TINKER_LOAD_MODELS_INTO_STATE = Symbol('tinkerLoadModelsIntoState');
export const SYM_TINKER_COMPLETER = Symbol('tinkerCompleter');

export default class TinkerCommand extends Command {
  [SYM_TINKER_EXTRACT_CODE](args) { return this.#extractCode(args); }
  [SYM_TINKER_BOOTSTRAP_APP]() { return this.#bootstrapApp(); }
  [SYM_TINKER_PRELOAD_FRAMEWORK]() { return this.#preloadFramework(); }
  [SYM_TINKER_LOAD_MODELS_INTO_STATE]() { return this.#loadModelsIntoState(); }
  [SYM_TINKER_COMPLETER](line) { return this.#completer(line); }
  #loadedModels;
  #loadedFactories;
  #loadedFramework;

  constructor() {
    super();
    this.#loadedModels = [];
    this.#loadedFactories = [];
    this.#loadedFramework = [];
  }

  get signature() {
    return 'tinker [code] {--execute= : code to execute directly}';
  }

  get description() {
    return 'run an interactive dframework shell or execute code directly';
  }

  async handle(args = []) {
    try {
      await this.#bootstrapApp();
    } catch (e) {
      this.error(`failed to bootstrap application: ${e.message}`);
      return 1;
    }

    try {
      await this.#preloadFramework();
      this.#loadedModels = await this.loadModels();
      await this.#loadFactories();

      const { code, executeMode } = this.#parseCodeArgs(args);
      if (code !== null && code !== undefined && code.trim() !== '') {
        return await this.#executeCode(code.trim(), executeMode);
      }

      return await this.#startRepl();
    } finally {
      const activeApp = getActiveApp();
      if (activeApp?.close) {
        try { await activeApp.close(); } catch {}
      }
    }
  }

  async #preloadFramework() {
    const exportsMod = await import('../../core/Exports.js');
    const excluded = new Set([
      'App', 'Database', 'Request',
      'RequestContext', 'Response', 'Router', 'version'
    ]);
    const names = Object.keys(exportsMod).filter(key => !excluded.has(key));

    this.#loadedFramework = [];
    for (const key of names) {
      if (exportsMod[key] === undefined) continue;
      if (!(key in globalThis)) {
        globalThis[key] = exportsMod[key];
      }
      this.#loadedFramework.push(key);
    }
    if ('Config' in globalThis && !this.#loadedFramework.includes('Config')) {
      this.#loadedFramework.push('Config');
    }
  }

  async #loadFactories() {
    const base = projectBasePath();
    const dir = path.join(base, 'database', 'factories');
    this.#loadedFactories = [];
    if (!fs.existsSync(dir)) return;

    const files = walkDirSync(dir).filter(f => isCodeFile(f));
    for (const fullPath of files) {
      const name = stripCodeExtension(path.basename(fullPath));
      try {
        const mod = await import(pathToFileURL(fullPath).href);
        if (mod.default !== undefined && !(name in globalThis)) {
          globalThis[name] = mod.default;
        }
        this.#loadedFactories.push(name);
      } catch (e) {
        this.warn(`failed to load factory ${name}: ${e.message}`);
      }
    }
  }

  async #loadModelsIntoState() {
    this.#loadedModels = await this.loadModels();
  }

  #extractCode(args = []) {
    return this.#parseCodeArgs(args).code;
  }

  #parseCodeArgs(args = []) {
    const { options, positional } = this.parseCommandArguments(args, {});
    if (typeof options.execute === 'string') return { code: options.execute, executeMode: true };
    if (typeof options.e === 'string') return { code: options.e, executeMode: true };
    return {
      code: positional.length > 0 && typeof positional[0] === 'string' ? positional[0] : null,
      executeMode: false
    };
  }

  async #bootstrapApp() {
    const base = projectBasePath();
    const { default: App } = await import('../../core/App.js');
    const app = new App({ basePath: base, enableWatcher: false, enableQueue: false });
    await app.boot();
  }

  async #executeCode(code, executeMode = false) {
    const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;
    const compile = (body) => {
      try { return new AsyncFunction(body); } catch { return null; }
    };
    let fn = compile('return (\n' + code + '\n)');
    if (!fn) {
      const trimmed = code.trim().replace(/;$/, '');
      fn = compile('return (\n' + trimmed + '\n)');
      if (!fn) {
        const lastSemi = trimmed.lastIndexOf(';');
        if (lastSemi !== -1) {
          const preamble = trimmed.slice(0, lastSemi + 1);
          const lastExpr = trimmed.slice(lastSemi + 1).trim();
          fn = compile(`${preamble}\nreturn (\n${lastExpr}\n);`);
        }
        if (!fn) fn = new AsyncFunction(code);
      }
    }

    let result;
    try {
      result = await fn();
    } catch (err) {
      this.error(err.message);
      return 1;
    }

    if (result !== undefined || executeMode) {
      const formatted = util.inspect(result, {
        colors: Boolean(process.stdout.isTTY),
        depth: null
      });
      this.log(formatted);
    }
    return 0;
  }

  #resolveTarget(expr) {
    const parts = expr.split('.').filter(Boolean);
    if (parts.length === 0) return null;
    let current = globalThis[parts[0]];
    for (let i = 1; i < parts.length; i++) {
      if (current === null || current === undefined) return null;
      current = current[parts[i]];
    }
    return current;
  }

  #collectMemberNames(target, rootName) {
    const names = new Set();
    if (rootName && Object.hasOwn(FACADE_COMPLETIONS, rootName)) {
      for (const m of FACADE_COMPLETIONS[rootName]) names.add(m);
    }
    if (target === null || target === undefined) return Array.from(names);

    if (typeof target === 'function' && (target.name === 'Model' || typeof target.tableName === 'function')) {
      for (const m of MODEL_STATIC_METHODS) names.add(m);
    }

    let curr = target;
    let depth = 0;
    while (curr && curr !== Object.prototype && curr !== Function.prototype && depth < 4) {
      for (const prop of Object.getOwnPropertyNames(curr)) {
        if (!prop.startsWith('_') && prop !== 'constructor' && prop !== 'prototype' && prop !== 'length' && prop !== 'name') {
          names.add(prop);
        }
      }
      curr = Object.getPrototypeOf(curr);
      depth += 1;
    }
    return Array.from(names);
  }

  #completer(line) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('.')) {
      const hits = DOT_COMMANDS.filter(c => c.startsWith(trimmed));
      return [hits.length ? hits : DOT_COMMANDS, trimmed];
    }

    const memberMatch = line.match(/([a-zA-Z_$][a-zA-Z0-9_$.]*)\.([a-zA-Z0-9_$]*)$/);
    if (memberMatch) {
      const rootExpr = memberMatch[1];
      const partial = memberMatch[2] || '';
      const target = this.#resolveTarget(rootExpr);
      const members = this.#collectMemberNames(target, rootExpr.includes('.') ? null : rootExpr);
      const hits = members.filter(m => m.startsWith(partial)).sort();
      return [hits, partial];
    }

    const identMatch = line.match(/([a-zA-Z_$][a-zA-Z0-9_$]*)$/);
    const partial = identMatch ? identMatch[1] : '';
    const candidates = new Set([
      ...this.#loadedModels,
      ...this.#loadedFactories,
      ...this.#loadedFramework,
      ...Object.keys(FACADE_COMPLETIONS),
      ...REPL_KEYWORDS
    ]);
    for (const key of Object.keys(globalThis)) {
      if (!key.startsWith('__')) candidates.add(key);
    }

    const list = Array.from(candidates);
    const hits = list.filter(c => c.startsWith(partial)).sort();
    return [hits, partial];
  }

  #registerDotCommands(replServer) {
    replServer.defineCommand('models', {
      help: 'list preloaded project models',
      action: () => {
        this.log(this.#loadedModels.length ? this.#loadedModels.join(', ') : '(none)');
        replServer.displayPrompt();
      }
    });

    replServer.defineCommand('factories', {
      help: 'list preloaded model factories',
      action: () => {
        this.log(this.#loadedFactories.length ? this.#loadedFactories.join(', ') : '(none)');
        replServer.displayPrompt();
      }
    });

    replServer.defineCommand('facades', {
      help: 'list preloaded facades and framework utilities',
      action: () => {
        this.log(this.#loadedFramework.join(', '));
        replServer.displayPrompt();
      }
    });

    replServer.defineCommand('tables', {
      help: 'list tables in the active database',
      action: async () => {
        try {
          const db = getActiveApp()?.db;
          if (!db) throw new Error('no active database connection');
          const tables = await db.getTableNames();
          this.log(tables.length ? tables.join(', ') : '(no tables)');
        } catch (err) {
          this.error(`failed to list tables: ${err.message}`);
        }
        replServer.displayPrompt();
      }
    });
  }

  #startRepl() {
    const activeApp = getActiveApp();
    if (activeApp) {
      Terminal.tinkerBanner(activeApp.env);
    }

    return new Promise((resolve) => {
      const replServer = repl.start({
        prompt: 'dframework> ',
        useGlobal: true,
        ignoreUndefined: true,
        completer: (line) => this.#completer(line)
      });

      this.#registerDotCommands(replServer);

      const base = projectBasePath();
      replServer.setupHistory(path.join(base, '.dframework_history'), () => { });
      replServer.on('exit', () => resolve(0));
    });
  }
}