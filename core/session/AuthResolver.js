/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import { pathToFileURL } from 'url';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import { resolveCodeFile } from '../support/InternalHelpers.js';
import { serializeModelId, extractModelId } from '../support/ModelKey.js';
import { getRequestCold, ensureRequestCold } from '../http/RequestState.js';

export function resolveGuardSessionKey(guardName, defaultGuard = 'web', guard = null) {
  if (guard && typeof guard === 'object' && guard.sessionKey) return guard.sessionKey;
  return guardName === 'web' || guardName === defaultGuard ? 'userId' : `${guardName}Id`;
}

/**
 * resolves authenticated users from session by model name and guard
 * handles model loading, caching, and guard lookup
 */
export default class AuthResolver {
  #models = {};

  /**
   * @param {App} app - the application instance
   */
  constructor(app) {
    this.app = app;
    this.#initGuards();
  }

  #initGuards() {
    const authConfig = Config.get('auth');
    if (authConfig && typeof authConfig === 'object' && authConfig.guards && typeof authConfig.guards === 'object') {
      this.defaultGuard = authConfig.default || 'web';
      this.guards = {};
      for (const [name, guard] of Object.entries(authConfig.guards)) {
        if (!guard) continue;
        const model = typeof guard === 'string' ? guard : (guard.model || 'User');
        const sessionKey = resolveGuardSessionKey(name, this.defaultGuard, guard);
        this.guards[name] = { model, sessionKey };
      }
      if (!this.guards[this.defaultGuard]) {
        this.guards[this.defaultGuard] = { model: 'User', sessionKey: 'userId' };
      }
      return;
    }

    const modelName = typeof authConfig === 'string'
      ? authConfig
      : (authConfig?.model || Config.get('auth.model', 'User'));
    this.defaultGuard = 'web';
    this.guards = {
      web: { model: modelName, sessionKey: 'userId' }
    };
  }

  /**
   * get cached models map
   * @returns {object}
   */
  get models() {
    return this.#models;
  }

  /**
   * get guard definition by name
   * @param {string} [name]
   * @returns {object|null}
   */
  getGuard(name) {
    const guardName = name || this.defaultGuard;
    return this.guards[guardName] || null;
  }

  getSessionKey(name) {
    const guardName = name || this.defaultGuard;
    return resolveGuardSessionKey(guardName, this.defaultGuard, this.guards?.[guardName] || null);
  }

  #extractModelId(model) {
    if (!model) return null;
    return extractModelId(model);
  }

  /**
   * resolve user model instance for a specific guard
   * @param {string} guardName
   * @param {string|number|object} userId
   * @param {Request} [req]
   * @returns {Promise<Model|null>}
   */
  async resolveUserForGuard(guardName, userId, req) {
    if (userId === null || userId === undefined || userId === '') return null;
    const guard = this.getGuard(guardName);
    if (!guard) return null;

    const targetId = typeof userId === 'object' && userId !== null
      ? serializeModelId(userId)
      : (typeof userId === 'string' && userId.startsWith('{') && userId.endsWith('}') ? serializeModelId(userId) : userId);
    const reqCold = req ? getRequestCold(req) : null;
    const cachedGuard = reqCold?.auth?.[guardName];
    if (cachedGuard) {
      const cachedId = this.#extractModelId(cachedGuard);
      if (cachedId !== null && cachedId !== undefined && targetId !== null && targetId !== undefined && String(cachedId) === String(targetId)) return cachedGuard;
    }
    if (guardName === this.defaultGuard && req && req.user) {
      const cachedId = this.#extractModelId(req.user);
      if (cachedId !== null && cachedId !== undefined && targetId !== null && targetId !== undefined && String(cachedId) === String(targetId)) return req.user;
    }

    try {
      const modelName = guard.model;
      const useCache = this.app.env !== 'local';
      let Model = useCache ? this.#models[modelName] : undefined;
      if (!Model) {
        const base = resolveBasePath([this.app?.basePath, Config.get('app.basePath')]);
        const modelPath = resolveCodeFile(path.join(base, 'models', modelName)) || path.join(base, 'models', `${modelName}.js`);
        const mod = await import(pathToFileURL(modelPath).href);
        Model = mod.default || mod[modelName];
        if (useCache) this.#models[modelName] = Model;
      }
      if (Model && typeof Model.find === 'function') {
        const user = await Model.find(userId);
        if (user && req) {
          const cold = ensureRequestCold(req);
          if (!cold.auth) cold.auth = {};
          cold.auth[guardName] = user;
          if (guardName === this.defaultGuard) {
            req.user = user;
          }
        }
        return user;
      }
    } catch (e) {
      if (this.app.logger) this.app.logger.debug(`[auth] could not resolve auth model for guard ${guardName}: ${e.message}`);
    }
    return null;
  }

  /**
   * resolve the authenticated user from the session by user id for default guard
   * @param {string|number} userId
   * @param {Request} [req]
   * @returns {Promise<Model|null>}
   */
  async resolveUser(userId, req) {
    return this.resolveUserForGuard(this.defaultGuard, userId, req);
  }
}