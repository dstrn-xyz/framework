/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import App from '../App.js';
import Config from '../support/Config.js';
import { projectBasePath } from '../support/BasePath.js';
import Env from '../support/Env.js';
import path from 'path';
import fs from 'fs';
import Logger from '../diagnostics/Logger.js';
import { installGlobals, clearGlobals } from '../support/Globals.js';

async function loadConfigFiles(cwd = projectBasePath()) {
  const configDir = path.join(cwd, 'config');
  await Config.loadDirectory(configDir);
}

export async function bootstrapJobWorker(cwd = projectBasePath()) {
  const bootstrapLogger = new Logger({ env: process.env.NODE_ENV || 'local', level: 'info' });

  // a missing resolved file preserves keys from any earlier load instead of wiping them
  const envFile = Env.resolveEnvFile(cwd);
  if (fs.existsSync(envFile)) Env.reload(envFile);

  await loadConfigFiles(cwd);

  const app = new App({
    basePath: cwd,
    viewsPath: path.join(cwd, 'views'),
    publicPath: path.join(cwd, 'public'),
    enableWatcher: false,
    enableQueue: false
  });

  installGlobals(app);

  if (app.views && typeof app.views.preload === 'function') {
    await app.views.preload();
  }

  return {
    app,
    db: app.db,
    cleanup: async () => {
      try {
        await app.close();
      } catch (e) {
        bootstrapLogger.warn(`[job] app close failed: ${e.message}`);
      } finally {
        clearGlobals(app);
        await bootstrapLogger.close();
      }
    }
  };
}