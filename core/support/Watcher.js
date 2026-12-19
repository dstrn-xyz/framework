/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs/promises';
import Config from './Config.js';
import { resolveBasePath } from './BasePath.js';
import { lazyImport } from './Lazy.js';
import WatcherRuntime from './WatcherRuntime.js';

export default class Watcher {
  #runtime;
  #app;
  #logger;
  #watchPaths = {};
  #watchers = [];
  #routeFiles = new Set();

  /**
   * @param {App} app - the application instance
   */
  constructor(app) {
    this.#app = app;
    this.#logger = app.logger;
    this.#runtime = new WatcherRuntime(app, () => this.#watchPaths, this.#routeFiles);
  }

  get projectRoot() {
    return resolveBasePath([this.#app?.basePath, Config.get('app.basePath')]);
  }

  /**
   * return default directory paths watched for hot reloading
   * @param {string|null} [cwd=null]
   * @returns {object}
   */
  getDefaultWatchPaths(cwd = null) {
    const root = cwd || this.projectRoot;
    return {
      routes: path.join(root, 'routes'),
      controllers: path.join(root, 'controllers'),
      middlewares: path.join(root, 'middlewares'),
      models: path.join(root, 'models'),
      config: path.join(root, 'config'),
      plugins: path.join(root, 'native', 'plugins'),
      publicJsComponents: path.join(root, 'public', 'js', 'components'),
      publicCssComponents: path.join(root, 'public', 'css', 'components'),
      views: path.join(root, 'views'),
      // both env files watch for restart only because boot still loads exactly one deterministic env file
      env: path.join(root, '.env'),
      envTesting: path.join(root, '.env.testing')
    };
  }

  /**
   * start watching core framework paths for changes
   * @param {object} [paths={}] - additional paths to watch
   */
  async watch(paths = {}) {
    this.#watchPaths = { ...this.getDefaultWatchPaths(), ...paths };

    await this.#runtime.scanForRouteFiles();
    await this.#runtime.initRouteHashes();

    const chokidar = await lazyImport('chokidar');
    await Promise.all(Object.values(this.#watchPaths).map(async p => {
      try {
        await fs.stat(p);
      } catch {
        return;
      }

      const watcher = chokidar.watch(p, { ignoreInitial: true });
      watcher
        .on('add', file => this.#runtime.handleFile(file))
        .on('change', file => this.#runtime.handleFile(file))
        .on('unlink', file => this.#runtime.handleRemove(file))
        .on('error', err => {
          if (this.#logger?.error) {
            this.#logger.error(`watcher error: ${err.message || err}`);
          }
        });

      this.#watchers.push(watcher);
      this.#app.registerCleanup(() => watcher.close());
    }));
  }

  async close() {
    this.#runtime.close();
    for (const watcher of this.#watchers) {
      try { await watcher.close(); } catch { }
    }
    this.#watchers = [];
  }
}
