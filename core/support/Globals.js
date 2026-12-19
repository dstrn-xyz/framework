/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import * as Helpers from './Helpers.js';
import Route from '../facades/Route.js';
import Socket from '../facades/Socket.js';
import Mail from '../facades/Mail.js';
import Config from './Config.js';
import Storage from '../storage/Storage.js';
import appFacade from '../facades/app.js';
import { setActiveApp, clearActiveApp, clearAuthCache } from './RuntimeRegistry.js';

const installed = new Map();
const priorValues = new Map();
let installedApp = null;

// recording the prior value per key lets clear restore foreign globals install overwrote
function recordInstall(key, value) {
  if (!priorValues.has(key)) {
    priorValues.set(key, { existed: key in globalThis, value: globalThis[key] });
  } else if (installed.has(key) && globalThis[key] !== installed.get(key)) {
    priorValues.set(key, { existed: key in globalThis, value: globalThis[key] });
  }
  globalThis[key] = value;
  installed.set(key, value);
}

export function installGlobals(appInstance = null) {
  if (appInstance) {
    installedApp = appInstance;
    setActiveApp(appInstance);
    Route.router = appInstance.router || null;
    Socket.router = appInstance.socketRouter || null;
  }
  for (const key of Object.keys(Helpers)) {
    if (key === 'default' || key === 'SYM_TRANSLATE_SYNC') continue;
    recordInstall(key, Helpers[key]);
  }
  recordInstall('app', appFacade);
  recordInstall('Config', Config);
  recordInstall('Storage', Storage);
  recordInstall('Mail', Mail);
}

export function clearGlobals(appInstance = null) {
  if (appInstance && installedApp !== appInstance) return;
  if (!installedApp && installed.size === 0) return;
  Route.router = null;
  Socket.router = null;
  clearAuthCache();
  clearActiveApp(installedApp);
  if (installed.get('Mail') === Mail && globalThis.Mail === Mail) {
    try { Mail.restore(); } catch { }
  }
  for (const [key, value] of installed) {
    if (globalThis[key] !== value) continue;
    const prior = priorValues.get(key);
    if (prior?.existed) {
      globalThis[key] = prior.value;
    } else {
      delete globalThis[key];
    }
  }
  installed.clear();
  priorValues.clear();
  installedApp = null;
}
