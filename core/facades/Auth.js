/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { resolveModelKey } from '../support/ModelKey.js';
import { getActiveApp, registerAuthCacheClearer } from '../support/RuntimeRegistry.js';
import { getAppAuthResolver } from '../support/AppState.js';
import { getRequestCold, ensureRequestCold } from '../http/RequestState.js';
import { resolveGuardSessionKey } from '../session/AuthResolver.js';

function defaultGuardName(currentApp) {
  return getAppAuthResolver(currentApp)?.defaultGuard || 'web';
}

function getGuardConfig(currentApp, guardName) {
  const resolver = currentApp ? getAppAuthResolver(currentApp) : null;
  if (resolver && resolver.guards && !resolver.guards[guardName]) {
    throw new DiagnosticError(
      `auth guard '${guardName}' is not configured`,
      {
        for: 'auth.guards',
        received: guardName,
        expected: Object.keys(resolver.guards).join(', '),
        tip: `configure the '${guardName}' guard in config/auth.js under guards`
      }
    );
  }
  return resolver?.getGuard(guardName) || { model: 'User', sessionKey: resolveGuardSessionKey(guardName, resolver?.defaultGuard || defaultGuardName(currentApp), null) };
}

function getUser(req, guardName, defaultGuard) {
  if (!req) return null;
  const authMap = getRequestCold(req)?.auth;
  if (authMap && authMap[guardName] !== undefined) return authMap[guardName];
  if (guardName === defaultGuard && req.user !== undefined) return req.user;
  return null;
}

function checkUser(req, guardName, defaultGuard) {
  if (!req) return false;
  const authMap = getRequestCold(req)?.auth;
  if (authMap && authMap[guardName]) return true;
  if (guardName === defaultGuard && !!req.user) return true;
  return false;
}

function getUserId(req, guardName, defaultGuard) {
  const u = getUser(req, guardName, defaultGuard);
  return resolveModelKey(u);
}

async function loginUser(guardName, defaultGuard, sessionKey, user, data = {}, permanent = false, req = RequestContext.get()) {
  const session = req?.session;
  if (!user) return;
  const userId = resolveModelKey(user);
  if (session) {
    if (typeof session.regenerate === 'function') {
      await session.regenerate(true);
    }
    const payload = { ...data, [sessionKey]: userId };
    if (permanent) await session.permanent(payload);
    else await session.set(payload);
  }
  if (req) {
    const reqCold = ensureRequestCold(req);
    if (reqCold) {
      if (!reqCold.auth) reqCold.auth = {};
      reqCold.auth[guardName] = user;
    }
    if (guardName === defaultGuard) {
      req.user = user;
    }
  }
}

async function logoutUser(guardName, defaultGuard, sessionKey, req = RequestContext.get(), currentApp = null) {
  const user = getUser(req, guardName, defaultGuard);
  let userId = resolveModelKey(user);
  const session = req?.session;
  if (userId === null || userId === undefined) {
    const sessionData = (req ? getRequestCold(req)?.sessionData : null) || (session ? await session.get() : null);
    if (sessionData && sessionData[sessionKey] !== undefined && sessionData[sessionKey] !== null) {
      userId = sessionData[sessionKey];
    }
  }
  if (session) {
    await session.forget(sessionKey);
    if (typeof session.regenerate === 'function') {
      await session.regenerate(true);
    }
  }
  if (req) {
    const reqCold = getRequestCold(req);
    if (reqCold?.auth) delete reqCold.auth[guardName];
    if (guardName === defaultGuard) req.user = null;
  }
  if (userId !== null && userId !== undefined) {
    const targetApp = currentApp || req?.app || getActiveApp();
    if (targetApp?.socketRouter) {
      targetApp.socketRouter.revokeUser(userId, guardName);
    }
  }
}

const guardCache = new Map();
registerAuthCacheClearer(() => guardCache.clear());

export const Auth = {
  /**
   * get a guard instance, cached per guard name
   * @param {string} [name] - guard name, the default guard when omitted or empty
   * @returns {object} guard with user, check, id, login and logout methods
   * @throws {DiagnosticError} when a named guard is not configured
   */
  guard: (name) => {
    const isNamed = typeof name === 'string' && Boolean(name);
    const cacheKey = isNamed ? name : '__default__';
    const cached = guardCache.get(cacheKey);
    if (cached) return cached;

    const initApp = RequestContext.get()?.app || getActiveApp();
    if (initApp && isNamed) {
      getGuardConfig(initApp, name);
    }

    const guardInstance = {
      /**
       * get the authenticated user for this guard in the current request
       * @returns {*} the user, null when unauthenticated or outside a request
       */
      user: () => {
        const req = RequestContext.get();
        if (!req) return null;
        const currentApp = req.app || getActiveApp();
        const defaultGuard = defaultGuardName(currentApp);
        const guardName = isNamed ? name : defaultGuard;
        return getUser(req, guardName, defaultGuard);
      },
      /**
       * check whether this guard has an authenticated user in the current request
       * @returns {boolean} true when authenticated, false outside a request
       */
      check: () => {
        const req = RequestContext.get();
        if (!req) return false;
        const currentApp = req.app || getActiveApp();
        const defaultGuard = defaultGuardName(currentApp);
        const guardName = isNamed ? name : defaultGuard;
        return checkUser(req, guardName, defaultGuard);
      },
      /**
       * get the authenticated user key for this guard in the current request
       * @returns {*} the user key, null when unauthenticated or outside a request
       */
      id: () => {
        const req = RequestContext.get();
        if (!req) return null;
        const currentApp = req.app || getActiveApp();
        const defaultGuard = defaultGuardName(currentApp);
        const guardName = isNamed ? name : defaultGuard;
        return getUserId(req, guardName, defaultGuard);
      },
      /**
       * log a user in on this guard, regenerating the session id
       * @param {*} user - user to authenticate
       * @param {object} [data={}] - extra session data stored alongside the user key
       * @param {boolean} [permanent=false] - store the login for the whole session lifetime
       * @returns {Promise<void>} resolves when the login is stored
       */
      login: (user, data = {}, permanent = false) => {
        const req = RequestContext.get();
        const currentApp = req?.app || getActiveApp();
        const defaultGuard = defaultGuardName(currentApp);
        const guardName = isNamed ? name : defaultGuard;
        const guardConfig = getGuardConfig(currentApp, guardName);
        const sessionKey = resolveGuardSessionKey(guardName, defaultGuard, guardConfig);
        return loginUser(guardName, defaultGuard, sessionKey, user, data, permanent, req);
      },
      /**
       * log the current user out on this guard and revoke their socket sessions
       * @returns {Promise<void>} resolves when the logout completes
       */
      logout: () => {
        const req = RequestContext.get();
        const currentApp = req?.app || getActiveApp();
        const defaultGuard = defaultGuardName(currentApp);
        const guardName = isNamed ? name : defaultGuard;
        const guardConfig = getGuardConfig(currentApp, guardName);
        const sessionKey = resolveGuardSessionKey(guardName, defaultGuard, guardConfig);
        return logoutUser(guardName, defaultGuard, sessionKey, req, currentApp);
      }
    };

    guardCache.set(cacheKey, guardInstance);
    return guardInstance;
  },

  /**
   * get the authenticated user on the default guard in the current request
   * @returns {*} the user, null when unauthenticated or outside a request
   */
  user: () => {
    const req = RequestContext.get();
    const currentApp = req?.app || getActiveApp();
    const defaultGuard = defaultGuardName(currentApp);
    return getUser(req, defaultGuard, defaultGuard);
  },

  /**
   * check whether the default guard has an authenticated user in the current request
   * @returns {boolean} true when authenticated, false outside a request
   */
  check: () => {
    const req = RequestContext.get();
    const currentApp = req?.app || getActiveApp();
    const defaultGuard = defaultGuardName(currentApp);
    return checkUser(req, defaultGuard, defaultGuard);
  },

  /**
   * get the authenticated user key on the default guard in the current request
   * @returns {*} the user key, null when unauthenticated or outside a request
   */
  id: () => {
    const req = RequestContext.get();
    const currentApp = req?.app || getActiveApp();
    const defaultGuard = defaultGuardName(currentApp);
    return getUserId(req, defaultGuard, defaultGuard);
  },

  /**
   * log a user in on the default guard, regenerating the session id
   * @param {*} user - user to authenticate
   * @param {object} [data={}] - extra session data stored alongside the user key
   * @param {boolean} [permanent=false] - store the login for the whole session lifetime
   * @returns {Promise<void>} resolves when the login is stored
   * @throws {DiagnosticError} when the default guard is not configured
   */
  login: (user, data = {}, permanent = false) => {
    const req = RequestContext.get();
    const currentApp = req?.app || getActiveApp();
    const defaultGuard = defaultGuardName(currentApp);
    const guardConfig = getGuardConfig(currentApp, defaultGuard);
    const sessionKey = resolveGuardSessionKey(defaultGuard, defaultGuard, guardConfig);
    return loginUser(defaultGuard, defaultGuard, sessionKey, user, data, permanent, req);
  },

  /**
   * log the current user out on the default guard and revoke their socket sessions
   * @returns {Promise<void>} resolves when the logout completes
   * @throws {DiagnosticError} when the default guard is not configured
   */
  logout: () => {
    const req = RequestContext.get();
    const currentApp = req?.app || getActiveApp();
    const defaultGuard = defaultGuardName(currentApp);
    const guardConfig = getGuardConfig(currentApp, defaultGuard);
    const sessionKey = resolveGuardSessionKey(defaultGuard, defaultGuard, guardConfig);
    return logoutUser(defaultGuard, defaultGuard, sessionKey, req, currentApp);
  },

  /**
   * log out every guard at once and revoke all of the user socket sessions
   * @returns {Promise<void>} resolves when the flush completes
   */
  flush: async () => {
    const req = RequestContext.get();
    const currentApp = req?.app || getActiveApp();
    const session = req?.session;
    const reqCold = req ? getRequestCold(req) : null;
    const userToRevoke = req?.user;
    const authToRevoke = reqCold?.auth ? { ...reqCold.auth } : null;
    let fallbackSessionData = null;
    if (session && (!userToRevoke || !authToRevoke || Object.keys(authToRevoke).length === 0)) {
      fallbackSessionData = reqCold?.sessionData || await session.get();
    }
    if (session) {
      await session.forget();
    }
    if (req) {
      if (userToRevoke && currentApp?.socketRouter) {
        const uid = resolveModelKey(userToRevoke);
        if (uid !== null && uid !== undefined) currentApp.socketRouter.revokeUser(uid);
      } else if (currentApp?.socketRouter) {
        const defaultGuard = defaultGuardName(currentApp);
        const resolver = getAppAuthResolver(currentApp);
        const fallbackKey = typeof resolver?.getSessionKey === 'function'
          ? resolver.getSessionKey(defaultGuard)
          : resolveGuardSessionKey(defaultGuard, defaultGuard, null);
        const fallbackId = fallbackSessionData?.[fallbackKey];
        if (fallbackId !== undefined && fallbackId !== null) {
          currentApp.socketRouter.revokeUser(fallbackId);
        }
      }
      if (authToRevoke && currentApp?.socketRouter) {
        for (const [gName, gUser] of Object.entries(authToRevoke)) {
          if (!gUser) continue;
          const gid = resolveModelKey(gUser);
          if (gid !== null && gid !== undefined) currentApp.socketRouter.revokeUser(gid, gName);
        }
      }
      const reqCold = ensureRequestCold(req);
      if (reqCold) reqCold.auth = {};
      req.user = null;
    }
  }
};

export default Auth;