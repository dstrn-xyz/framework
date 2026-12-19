/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from './RequestContext.js';
import MiddlewareRunner from './MiddlewareRunner.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Config from '../support/Config.js';
import RequestTracker from '../diagnostics/RequestTracker.js';
import {
  SUPPORTED_METHODS, MUTATING_METHODS, detectLocaleFromCookies, isLocalEnv,
  hydrateSessionProfile,
  verifyCsrfOrAbort, verifyShieldOrAbort,
  buildLogPayload, finalizeRouteLog,
  resolveBasicAuthMiddleware, normalizeMiddleware, logSessionFlushFailure,
  compileConstraint, checkWhereConstraints,
  RouteTrieNode,
  WILDCARD_KEY, WILDCARD_PARAM,
  pathSpecificity, compareSpecificity,
  decodePathSegments,
  pathToRegex, domainToRegex,
  parseReqHostAndPort, matchRouteDomainAndPort,
} from './RouteRuntime.js';
import { levenshtein } from '../support/InternalHelpers.js';
import { runCompiledRoute } from './CompiledRoute.js';
import { getAppState } from '../support/AppState.js';
import { installState } from '../support/StateRecord.js';
import {
  getRouteCompiled,
  setRouteViews,
  getRouteProfile,
  setRouteProfile,
  registerRouterState,
  getRouterState,
  SYM_ROUTE_STATE
} from './RouterState.js';
import Request from './Request.js';
import Response from './Response.js';
import { getRequestCold, getRequestHeader, getRequestCookie, setRequestRouteFlags, ensureRequestBodyParsed, awaitFlash } from './RequestState.js';
import { isResponseSent, flushResponsePending } from './ResponseState.js';

export class Route {
  /**
   * compiled route record, fields are set by the route compiler
   * @param {object} [fields={}] - compiled fields: method, pathPattern, regex, paramNames, handler and routing flags
   */
  constructor(fields = {}) {
    this.method = fields.method;
    this.pathPattern = fields.pathPattern;
    this.regex = fields.regex;
    this.paramNames = fields.paramNames;
    this.specificity = fields.specificity;
    this.domainTier = fields.domainTier;
    this.catchAllSuffix = fields.catchAllSuffix;
    this.isDynamic = fields.isDynamic;
    this.domain = fields.domain;
    this.domainRegex = fields.domainRegex;
    this.domainParamNames = fields.domainParamNames;
    this.isDynamicDomain = fields.isDynamicDomain;
    this.port = fields.port;
    this.handler = fields.handler;
    this.log = fields.log;
    this.track = fields.track;
    this.name = fields.name ?? null;
    this.csrf = fields.csrf;
    this.shield = fields.shield;
    this.whereConstraints = fields.whereConstraints;
    installState(this, SYM_ROUTE_STATE, { compiled: null, views: null, profile: null });
  }
}

/**
 * Router registers routes, supports :param in path, middleware, and controller methods.
 * 
 * @callback RouteHandler
 * @param {import('./Request.js').default} req
 * @param {import('./Response.js').default} res
 * @param {function} [next]
 * @returns {void|Promise<void>}
 */
export default class Router {
  #state;
  #currentPrefix;
  #currentMiddleware;
  #currentNamePrefix;
  #currentDomain;
  #currentPort;
  #currentCsrf;
  #currentShield;
  #currentLog;
  #currentTrack;

  static #compareRoutes(a, b) {
    const dDiff = (b.domainTier || 0) - (a.domainTier || 0);
    if (dDiff !== 0) return dDiff;
    return compareSpecificity(a.specificity, b.specificity);
  }

  static #stripNullPassword(config) {
    if (!config || typeof config !== 'object') return config;
    if (config.pass !== null && config.password !== null) return config;
    const copy = { ...config };
    if (copy.pass === null) delete copy.pass;
    if (copy.password === null) delete copy.password;
    return copy;
  }

  static #normalizeBasicAuthArgs(optionsOrUser, password, realm, callback) {
    let groupCallback = null;
    let authConfig = optionsOrUser;
    let authPass = password;
    let authRealm = realm;

    if (typeof callback === 'function') {
      groupCallback = callback;
    } else if (typeof realm === 'function') {
      groupCallback = realm;
      authRealm = null;
    } else if (typeof password === 'function') {
      groupCallback = password;
      authPass = null;
    }

    if (groupCallback) {
      let authOpt;
      if (typeof authConfig === 'string') {
        authOpt = { user: authConfig };
        if (authPass !== null && authPass !== undefined) authOpt.pass = authPass;
        if (authRealm !== null && authRealm !== undefined) authOpt.realm = authRealm;
      } else if (typeof authConfig === 'function') {
        const customRealm = authPass || authRealm || null;
        authOpt = customRealm ? { validator: authConfig, realm: customRealm } : authConfig;
      } else if (typeof authConfig === 'object' && authConfig !== null) {
        authOpt = Router.#stripNullPassword({ ...authConfig });
        if (authPass && !authOpt.realm) authOpt.realm = authPass;
        if (authRealm && !authOpt.realm) authOpt.realm = authRealm;
      } else {
        authOpt = true;
      }
      return { groupCallback, authOpt };
    }

    return { groupCallback: null, authConfig: Router.#stripNullPassword(authConfig), authPass, authRealm };
  }
  /**
   * @param {App|null} [app=null]
   * @param {object} [options={}]
   * @param {Logger|null} [options.logger=null]
   * @param {string} [options.env='production']
   */
  constructor(app = null, options = {}) {
    this.logger = options.logger || app?.logger || null;
    this.env = options.env || app?.env || 'production';
    const staticRoutes = new Map();
    for (const m of SUPPORTED_METHODS) staticRoutes.set(m, Object.create(null));
    this.#state = {
      app,
      appState: getAppState(app),
      routes: [],
      staticRoutes,
      namedRoutes: new Map(),
      routeTrie: new RouteTrieNode(),
      hasDomainOrPortRoutes: false,
      hasDynamicRoutes: false,
      fallbackRouter: null
    };
    registerRouterState(this, this.#state);
    this.#resetScope();
  }

  /** @returns {object|null} app instance bound to this router, null when unbound */
  get app() { return this.#state?.app ?? null; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, app is read-only
   */
  set app(_) { throw DiagnosticError.readonly('router', 'app'); }

  #snapshotScope() {
    return {
      prefix: this.#currentPrefix,
      middleware: [...this.#currentMiddleware],
      namePrefix: this.#currentNamePrefix,
      domain: this.#currentDomain,
      port: this.#currentPort,
      csrf: this.#currentCsrf,
      shield: this.#currentShield,
      log: this.#currentLog,
      track: this.#currentTrack
    };
  }

  #restoreScope(scope) {
    this.#currentPrefix = scope.prefix;
    this.#currentMiddleware = scope.middleware;
    this.#currentNamePrefix = scope.namePrefix;
    this.#currentDomain = scope.domain;
    this.#currentPort = scope.port;
    this.#currentCsrf = scope.csrf;
    this.#currentShield = scope.shield;
    this.#currentLog = scope.log;
    this.#currentTrack = scope.track;
  }

  #resetScope() {
    this.#currentPrefix = '';
    this.#currentMiddleware = [];
    this.#currentNamePrefix = '';
    this.#currentDomain = null;
    this.#currentPort = null;
    this.#currentCsrf = true;
    this.#currentShield = true;
    this.#currentLog = false;
    this.#currentTrack = false;
  }

  /**
   * register a GET route
   * @param {string} p - url path pattern (e.g. '/users/:id')
   * @param {string|Array<string|RouteHandler>|RouteHandler} handler - controller reference or handler chain
   * @returns {{name: Function}} chainable object with .name()
   */
  get(p, handler) { return this.add('GET', p, handler); }

  /**
   * register a POST route
   * @param {string} p - url path pattern
   * @param {string|Array<string|RouteHandler>|RouteHandler} handler - controller reference or handler chain
   * @returns {{name: Function}}
   */
  post(p, handler) { return this.add('POST', p, handler); }

  /**
   * register a PUT route
   * @param {string} p - url path pattern
   * @param {string|Array<string|RouteHandler>|RouteHandler} handler - controller reference or handler chain
   * @returns {{name: Function}}
   */
  put(p, handler) { return this.add('PUT', p, handler); }

  /**
   * register a DELETE route
   * @param {string} p - url path pattern
   * @param {string|Array<string|RouteHandler>|RouteHandler} handler - controller reference or handler chain
   * @returns {{name: Function}}
   */
  delete(p, handler) { return this.add('DELETE', p, handler); }

  /**
   * register a PATCH route
   * @param {string} p - url path pattern
   * @param {string|Array<string|RouteHandler>|RouteHandler} handler - controller reference or handler chain
   * @returns {{name: Function}}
   */
  patch(p, handler) { return this.add('PATCH', p, handler); }

  /**
   * register a HEAD route
   * @param {string} p - url path pattern
   * @param {string|Array<string|RouteHandler>|RouteHandler} handler - controller reference or handler chain
   * @returns {{name: Function}}
   */
  head(p, handler) { return this.add('HEAD', p, handler); }

  /**
   * register an OPTIONS route
   * @param {string} p - url path pattern
   * @param {string|Array<string|RouteHandler>|RouteHandler} handler - controller reference or handler chain
   * @returns {{name: Function}}
   */
  options(p, handler) { return this.add('OPTIONS', p, handler); }

  /**
   * group routes with shared prefix and middleware
   * @param {{prefix?: string, middleware?: string|string[], domain?: string, port?: number|string, csrf?: boolean, shield?: boolean}} attributes - group options
   * @param {function(Router): void} callback - receives the router instance
   */
  group(attributes, callback) {
    if (typeof attributes === 'function' && !callback) {
      callback = attributes;
      attributes = {};
    }
    attributes = attributes || {};
    // group scope is snapshotted and restored around the callback so nested groups cannot leak prefix or middleware into sibling routes
    const prev = this.#snapshotScope();

    this.#currentPrefix = prev.prefix + (attributes.prefix || '');
    if (attributes.middleware) {
      const rawMw = Array.isArray(attributes.middleware) ? attributes.middleware : [attributes.middleware];
      this.#currentMiddleware = this.#currentMiddleware.concat(rawMw.map(normalizeMiddleware));
    }
    if (attributes.basicAuth !== undefined && attributes.basicAuth !== false) {
      const mw = resolveBasicAuthMiddleware(attributes.basicAuth);
      this.#currentMiddleware = this.#currentMiddleware.concat([mw]);
    }
    const nameAttr = attributes.name || attributes.as;
    if (nameAttr) {
      this.#currentNamePrefix = prev.namePrefix + nameAttr;
    }
    if (attributes.domain !== undefined) {
      this.#currentDomain = attributes.domain || null;
    }
    if (attributes.port !== undefined) {
      this.#currentPort = attributes.port !== null ? Number(attributes.port) : null;
    }
    if (attributes.csrf !== undefined) {
      this.#currentCsrf = Boolean(attributes.csrf);
    }
    if (attributes.shield !== undefined) {
      this.#currentShield = Boolean(attributes.shield);
    }
    if (attributes.log !== undefined) {
      this.#currentLog = Boolean(attributes.log);
    }
    if (attributes.track !== undefined) {
      this.#currentTrack = attributes.track;
    }

    try {
      if (typeof callback === 'function') {
        callback(this);
      }
    } finally {
      this.#restoreScope(prev);
    }
  }

  #createChainable(scopeOpts = {}) {
    const self = this;
    const scope = {
      prefix: scopeOpts.prefix || '',
      middleware: [],
      domain: scopeOpts.domain !== undefined ? scopeOpts.domain : undefined,
      port: scopeOpts.port !== undefined ? (scopeOpts.port !== null ? Number(scopeOpts.port) : null) : undefined,
      csrf: scopeOpts.csrf !== undefined ? Boolean(scopeOpts.csrf) : undefined,
      shield: scopeOpts.shield !== undefined ? Boolean(scopeOpts.shield) : undefined,
      log: scopeOpts.log !== undefined ? Boolean(scopeOpts.log) : undefined,
      track: scopeOpts.track !== undefined ? scopeOpts.track : undefined,
      namePrefix: scopeOpts.name || scopeOpts.as || '',
    };

    if (scopeOpts.middleware) {
      const rawMw = Array.isArray(scopeOpts.middleware) ? scopeOpts.middleware : [scopeOpts.middleware];
      scope.middleware = rawMw.map(normalizeMiddleware);
    }

    const registerWithScope = (method, p, handler) => {
      const prev = self.#snapshotScope();
      self.#currentPrefix = prev.prefix + scope.prefix;
      self.#currentMiddleware = self.#currentMiddleware.concat(scope.middleware);
      if (scope.domain !== undefined) self.#currentDomain = scope.domain;
      if (scope.port !== undefined) self.#currentPort = scope.port;
      if (scope.csrf !== undefined) self.#currentCsrf = scope.csrf;
      if (scope.shield !== undefined) self.#currentShield = scope.shield;
      if (scope.log !== undefined) self.#currentLog = scope.log;
      if (scope.track !== undefined) self.#currentTrack = scope.track;
      if (scope.namePrefix) self.#currentNamePrefix = prev.namePrefix + scope.namePrefix;

      try {
        return self[method](p, handler);
      } finally {
        self.#restoreScope(prev);
      }
    };

    return {
      group(attributes, callback) {
        if (typeof attributes === 'function' && !callback) {
          callback = attributes;
          attributes = {};
        }
        attributes = attributes || {};
        const groupOpts = {
          prefix: scope.prefix + (attributes.prefix || ''),
          middleware: scope.middleware.concat(
            attributes.middleware
              ? (Array.isArray(attributes.middleware) ? attributes.middleware : [attributes.middleware]).map(normalizeMiddleware)
              : []
          ),
          domain: attributes.domain !== undefined ? attributes.domain : scope.domain,
          port: attributes.port !== undefined ? attributes.port : scope.port,
          csrf: attributes.csrf !== undefined ? attributes.csrf : scope.csrf,
          shield: attributes.shield !== undefined ? attributes.shield : scope.shield,
          log: attributes.log !== undefined ? attributes.log : scope.log,
          track: attributes.track !== undefined ? attributes.track : scope.track,
          name: scope.namePrefix + (attributes.name || attributes.as || ''),
          basicAuth: attributes.basicAuth
        };
        self.group(groupOpts, callback);
        return self;
      },
      /** @param {string} prefixString - path segment to prepend @param {Function} [callback] - group callback, returns a chainable scope when omitted */
      prefix(prefixString, callback) {
        if (typeof callback === 'function') {
          return this.group({ prefix: prefixString }, callback);
        }
        return self.#createChainable({
          ...scope,
          prefix: scope.prefix + prefixString
        });
      },
      /** @param {string} domainPattern - domain pattern @param {Function} [callback] - group callback, returns a chainable scope when omitted */
      domain(domainPattern, callback) {
        if (typeof callback === 'function') {
          return this.group({ domain: domainPattern }, callback);
        }
        return self.#createChainable({
          ...scope,
          domain: domainPattern
        });
      },
      /** @param {number|string} portValue - port to scope routes to @param {Function} [callback] - group callback, returns a chainable scope when omitted */
      port(portValue, callback) {
        if (typeof callback === 'function') {
          return this.group({ port: portValue }, callback);
        }
        return self.#createChainable({
          ...scope,
          port: portValue !== null && portValue !== undefined ? Number(portValue) : null
        });
      },
      /** @param {string|string[]|Function|Array} fn - middleware to add to the scope @returns {object} chainable scope with the middleware appended */
      middleware(fn) {
        const rawMw = Array.isArray(fn) ? fn : [fn];
        return self.#createChainable({
          ...scope,
          middleware: scope.middleware.concat(rawMw.map(normalizeMiddleware))
        });
      },
      /** @param {boolean|Function} [enable=true] - shield toggle or group callback @param {Function} [callback] - group callback, returns a chainable scope when omitted */
      shield(enable = true, callback) {
        if (typeof enable === 'function' && !callback) {
          callback = enable;
          enable = true;
        }
        if (typeof callback === 'function') {
          return this.group({ shield: enable }, callback);
        }
        return self.#createChainable({
          ...scope,
          shield: Boolean(enable)
        });
      },
      /** @param {boolean|Function} [enable=true] - csrf toggle or group callback @param {Function} [callback] - group callback, returns a chainable scope when omitted */
      csrf(enable = true, callback) {
        if (typeof enable === 'function' && !callback) {
          callback = enable;
          enable = true;
        }
        if (typeof callback === 'function') {
          return this.group({ csrf: enable }, callback);
        }
        return self.#createChainable({
          ...scope,
          csrf: Boolean(enable)
        });
      },
      /** @param {boolean|Function} [enable=true] - logging toggle or group callback @param {Function} [callback] - group callback, returns a chainable scope when omitted */
      log(enable = true, callback) {
        if (typeof enable === 'function' && !callback) {
          callback = enable;
          enable = true;
        }
        if (typeof callback === 'function') {
          return this.group({ log: enable }, callback);
        }
        return self.#createChainable({
          ...scope,
          log: Boolean(enable)
        });
      },
      /** @param {boolean|string|Function} [enable=true] - tracking toggle, name, or group callback @param {Function} [callback] - group callback, returns a chainable scope when omitted */
      track(enable = true, callback) {
        if (typeof enable === 'function' && !callback) {
          callback = enable;
          enable = true;
        }
        if (typeof callback === 'function') {
          return this.group({ track: enable }, callback);
        }
        return self.#createChainable({
          ...scope,
          track: typeof enable === 'string' ? enable : Boolean(enable)
        });
      },
      /** @param {object|string|Function} optionsOrUser - auth options, user, or validator function @param {string} [password] - basic auth password @param {string} [realm] - basic auth realm @param {Function} [callback] - group callback, returns a chainable scope when omitted */
      basicAuth(optionsOrUser, password, realm, callback) {
        const { groupCallback, authOpt, authConfig, authPass, authRealm } = Router.#normalizeBasicAuthArgs(
          optionsOrUser, password, realm, callback
        );
        if (groupCallback) {
          return this.group({ basicAuth: authOpt }, groupCallback);
        }
        const mw = resolveBasicAuthMiddleware(authConfig, authPass, authRealm);
        return self.#createChainable({
          ...scope,
          middleware: scope.middleware.concat([mw])
        });
      },
      /** @param {string} p - url path pattern @param {string|Array|string} handler - handler reference or chain @returns {{name: Function}} route registered in this scope */
      get(p, handler) { return registerWithScope('get', p, handler); },
      /** @param {string} p - url path pattern @param {string|Array|string} handler - handler reference or chain @returns {{name: Function}} route registered in this scope */
      post(p, handler) { return registerWithScope('post', p, handler); },
      /** @param {string} p - url path pattern @param {string|Array|string} handler - handler reference or chain @returns {{name: Function}} route registered in this scope */
      put(p, handler) { return registerWithScope('put', p, handler); },
      /** @param {string} p - url path pattern @param {string|Array|string} handler - handler reference or chain @returns {{name: Function}} route registered in this scope */
      delete(p, handler) { return registerWithScope('delete', p, handler); },
      /** @param {string} p - url path pattern @param {string|Array|string} handler - handler reference or chain @returns {{name: Function}} route registered in this scope */
      patch(p, handler) { return registerWithScope('patch', p, handler); },
      /** @param {string} p - url path pattern @param {string|Array|string} handler - handler reference or chain @returns {{name: Function}} route registered in this scope */
      head(p, handler) { return registerWithScope('head', p, handler); },
      /** @param {string} p - url path pattern @param {string|Array|string} handler - handler reference or chain @returns {{name: Function}} route registered in this scope */
      options(p, handler) { return registerWithScope('options', p, handler); },
    };
  }

  /**
   * prefix routes with a shared path segment
   * @param {string} prefixString - url prefix
   * @param {function(Router): void} [callback] - optional callback
   */
  prefix(prefixString, callback) {
    if (typeof callback === 'function') {
      this.group({ prefix: prefixString }, callback);
      return this;
    }
    return this.#createChainable({ prefix: prefixString });
  }

  /**
   * restrict routes to a specific domain or subdomain pattern
   * @param {string} domainPattern - domain pattern (e.g. 'admin.example.com' or ':sub.example.com')
   * @param {function(Router): void} [callback] - optional callback
   */
  domain(domainPattern, callback) {
    if (typeof callback === 'function') {
      this.group({ domain: domainPattern }, callback);
      return this;
    }
    return this.#createChainable({ domain: domainPattern });
  }

  /**
   * restrict routes to a specific port
   * @param {number|string} portValue - port number (e.g. 8080)
   * @param {function(Router): void} [callback] - optional callback
   */
  port(portValue, callback) {
    if (typeof callback === 'function') {
      this.group({ port: portValue }, callback);
      return this;
    }
    return this.#createChainable({ port: portValue });
  }

  /**
   * chain a middleware function before subsequent route definitions
   * @param {Function} fn - middleware function (req, res, next)
   */
  middleware(fn) {
    const rawMw = Array.isArray(fn) ? fn : [fn];
    return this.#createChainable({ middleware: rawMw.map(normalizeMiddleware) });
  }

  /**
   * enable or disable shield on subsequent routes or route group
   * @param {boolean} [enable=true] - whether shield protection is enabled
   * @param {function(Router): void} [callback] - optional group callback
   */
  shield(enable = true, callback) {
    if (typeof enable === 'function' && !callback) {
      callback = enable;
      enable = true;
    }
    if (typeof callback === 'function') {
      this.group({ shield: enable }, callback);
      return this;
    }
    return this.#createChainable({ shield: enable });
  }

  /**
   * enable or disable csrf on subsequent routes or route group
   * @param {boolean} [enable=true] - whether csrf protection is enabled
   * @param {function(Router): void} [callback] - optional group callback
   */
  csrf(enable = true, callback) {
    if (typeof enable === 'function' && !callback) {
      callback = enable;
      enable = true;
    }
    if (typeof callback === 'function') {
      this.group({ csrf: enable }, callback);
      return this;
    }
    return this.#createChainable({ csrf: enable });
  }

  /**
   * enable or disable route logging on subsequent routes or route group
   * @param {boolean} [enable=true] - whether logging is enabled
   * @param {function(Router): void} [callback] - optional group callback
   */
  log(enable = true, callback) {
    if (typeof enable === 'function' && !callback) {
      callback = enable;
      enable = true;
    }
    if (typeof callback === 'function') {
      this.group({ log: enable }, callback);
      return this;
    }
    return this.#createChainable({ log: enable });
  }

  /**
   * enable or disable request tracking on subsequent routes or route group
   * @param {boolean|string} [enable=true] - whether tracking is enabled ('all', 'errors', or boolean)
   * @param {function(Router): void} [callback] - optional group callback
   */
  track(enable = true, callback) {
    if (typeof enable === 'function' && !callback) {
      callback = enable;
      enable = true;
    }
    if (typeof callback === 'function') {
      this.group({ track: enable }, callback);
      return this;
    }
    return this.#createChainable({ track: typeof enable === 'string' ? enable : Boolean(enable) });
  }

  /**
   * protect subsequent routes with basic auth
   * @param {object|string|Function} [optionsOrUser] - credentials object, username string, or validator function
   * @param {string} [password] - password string if first arg was username
   * @param {string} [realm] - authentication realm
   * @param {function(Router): void} [callback] - optional group callback
   */
  basicAuth(optionsOrUser, password, realm, callback) {
    const { groupCallback, authOpt, authConfig, authPass, authRealm } = Router.#normalizeBasicAuthArgs(
      optionsOrUser, password, realm, callback
    );
    if (groupCallback) {
      this.group({ basicAuth: authOpt }, groupCallback);
      return this;
    }
    const mw = resolveBasicAuthMiddleware(authConfig, authPass, authRealm);
    return this.#createChainable({ middleware: [mw] });
  }

  #insertRouteIntoTrie(route, segments) {
    let currentNode = this.#state.routeTrie;
    let insertedCatchAll = false;

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];

      if (segment === WILDCARD_KEY) {
        if (i === segments.length - 1) {
          if (!currentNode.catchAlls.has(route.method)) {
            currentNode.catchAlls.set(route.method, []);
          }
          this.#insertSorted(currentNode.catchAlls.get(route.method), route);
          insertedCatchAll = true;
          break;
        }
        if (!currentNode.wildcardChild) {
          currentNode.wildcardChild = new RouteTrieNode();
        }
        currentNode = currentNode.wildcardChild;
      } else if (segment.startsWith(':')) {
        if (!currentNode.paramChild) {
          currentNode.paramChild = new RouteTrieNode();
        }
        currentNode = currentNode.paramChild;
      } else {
        if (!currentNode.children.has(segment)) {
          currentNode.children.set(segment, new RouteTrieNode());
        }
        currentNode = currentNode.children.get(segment);
      }
    }

    if (!insertedCatchAll) {
      this.#insertSorted(currentNode.routes, route);
    }
  }

  #insertSorted(list, route) {
    list.push(route);
    for (let i = list.length - 1; i > 0; i--) {
      if (Router.#compareRoutes(list[i], list[i - 1]) < 0) {
        const tmp = list[i];
        list[i] = list[i - 1];
        list[i - 1] = tmp;
      } else {
        break;
      }
    }
  }

  #searchTrie(method, segments) {
    let currentNodes = [this.#state.routeTrie];
    let nextNodes = [];
    const catches = [];
    let completed = true;

    for (let i = 0; i < segments.length; i++) {
      nextNodes.length = 0;

      for (const node of currentNodes) {
        if (method === null) {
          for (const catchAll of node.catchAlls.values()) {
            for (let c = 0; c < catchAll.length; c++) {
              catches.push({ route: catchAll[c], depth: i });
            }
          }
        } else {
          const catchAll = node.catchAlls.get(method);
          if (catchAll) {
            for (let c = 0; c < catchAll.length; c++) {
              catches.push({ route: catchAll[c], depth: i });
            }
          }
        }
        if (node.children.size > 0 && node.children.has(segments[i])) {
          nextNodes.push(node.children.get(segments[i]));
        }
        if (node.paramChild) {
          nextNodes.push(node.paramChild);
        }
        if (node.wildcardChild) {
          nextNodes.push(node.wildcardChild);
        }
      }

      if (nextNodes.length === 0) {
        completed = false;
        break;
      }
      const temp = currentNodes;
      currentNodes = nextNodes;
      nextNodes = temp;
    }

    const routes = [];
    if (completed) {
      for (const node of currentNodes) {
        for (const r of node.routes) {
          if (method === null || r.method === method) routes.push(r);
        }
        if (method === null) {
          for (const catchAll of node.catchAlls.values()) {
            for (let c = 0; c < catchAll.length; c++) {
              routes.push(catchAll[c]);
            }
          }
        } else {
          const catchAll = node.catchAlls.get(method);
          if (catchAll) {
            for (let c = 0; c < catchAll.length; c++) {
              routes.push(catchAll[c]);
            }
          }
        }
      }
      if (routes.length > 0) {
        routes.sort(Router.#compareRoutes);
      }
    }

    if (catches.length > 0) {
      catches.sort((a, b) => b.depth !== a.depth ? b.depth - a.depth : Router.#compareRoutes(a.route, b.route));
      if (catches.length > 1) {
        const seenRoutes = new Set(routes);
        for (const c of catches) {
          if (!seenRoutes.has(c.route)) {
            seenRoutes.add(c.route);
            routes.push(c.route);
          }
        }
      } else {
        for (const c of catches) {
          if (!routes.includes(c.route)) {
            routes.push(c.route);
          }
        }
      }
    }

    return routes;
  }

  #createRouteChain(route, namePrefix = '') {
    const self = this;
    const chain = {
      name(routeName) {
        const fullPath = namePrefix + routeName;
        route.name = fullPath;
        self.#state.namedRoutes.set(fullPath, route);
        return chain;
      },
      middleware(fn) {
        const raw = Array.isArray(fn) ? fn : [fn];
        const normalized = raw.map(normalizeMiddleware);
        const current = Array.isArray(route.handler) ? [...route.handler] : [route.handler];
        if (current.length === 0) {
          route.handler = normalized;
          return chain;
        }
        const controller = current.pop();
        route.handler = [...current, ...normalized, controller];
        return chain;
      },
      csrf(enable = true) {
        route.csrf = enable;
        return chain;
      },
      shield(enable = true) {
        route.shield = enable;
        return chain;
      },
      log(enable = true) {
        route.log = Boolean(enable);
        return chain;
      },
      track(enable = true) {
        route.track = typeof enable === 'string' ? enable : Boolean(enable);
        return chain;
      },
      views(viewNames) {
        setRouteViews(route, Array.isArray(viewNames) ? viewNames : [viewNames]);
        return chain;
      },
      profile(overrides) {
        setRouteProfile(route, overrides);
        return chain;
      },
      basicAuth(optionsOrUser, password, realm) {
        const mw = resolveBasicAuthMiddleware(Router.#stripNullPassword(optionsOrUser), password, realm);
        const current = Array.isArray(route.handler) ? [...route.handler] : [route.handler];
        if (current.length === 0) {
          route.handler = [mw];
          return chain;
        }
        const controller = current.pop();
        route.handler = [...current, mw, controller];
        return chain;
      },
      where(name, pattern) {
        const whereKeys = typeof name === 'object' && name !== null ? Object.keys(name) : [name];
        const allowedKeys = new Set([...(route.paramNames || []), ...(route.domainParamNames || [])]);
        for (const key of whereKeys) {
          if (!allowedKeys.has(key)) {
            throw new DiagnosticError(
              `where constraint for unknown parameter "${key}"`,
              {
                for: 'where',
                received: key,
                expected: `one of: ${[...allowedKeys].join(', ') || '(route has no parameters)'}`,
                tip: `route "${route.method} ${route.pathPattern}" has no :${key} parameter or domain parameter to constrain`
              }
            );
          }
        }
        if (!route.whereConstraints) route.whereConstraints = {};
        if (typeof name === 'object' && name !== null) {
          for (const [k, p] of Object.entries(name)) {
            route.whereConstraints[k] = compileConstraint(p);
          }
        } else {
          route.whereConstraints[name] = compileConstraint(pattern);
        }
        return chain;
      },
    };
    chain.route = route;
    return chain;
  }

  /**
   * register a route with method, path, handler chain, and optional logging
   * @param {string} method - HTTP method (GET, POST, PUT, DELETE)
   * @param {string} pathPattern - url path pattern
   * @param {string|Array<string|RouteHandler>|RouteHandler} handler - controller reference or middleware chain
   * @param {boolean} [log=false] - enable request/response logging
   * @returns {{name: Function, csrf: Function, log: Function}} chainable route object
   */
  add(method, pathPattern, handler, log = false) {
    const m = typeof method === 'string' ? method.toUpperCase() : '';
    if (!SUPPORTED_METHODS.has(m)) {
      throw new DiagnosticError(
        `unsupported method: ${method ?? '(no method provided)'}`,
        {
          for: 'method',
          received: method,
          expected: Array.from(SUPPORTED_METHODS).join(', '),
          tip: 'use router.get/post/put/delete/patch/head/options helpers'
        }
      );
    }

    if (typeof pathPattern !== 'string' || pathPattern.length === 0) {
      throw new DiagnosticError(
        'invalid route path, path must be a non empty string',
        {
          for: 'path',
          received: pathPattern,
          expected: 'a string path like "/users/:id"',
          tip: 'pass a path string as the first argument after the method, for example router.get("/users", handler)'
        }
      );
    }

    const rawHandlerEntries = Array.isArray(handler) ? handler : [handler];
    if (rawHandlerEntries.length === 0) {
      throw new DiagnosticError(
        'invalid route handler, handler must not be empty',
        {
          for: 'handler',
          received: handler,
          expected: 'a handler function, a "Class@method" string, or a non empty chain of them',
          tip: 'pass a controller reference like "UserController@index" or a handler function'
        }
      );
    }
    for (const entry of rawHandlerEntries) {
      const isValidEntry = typeof entry === 'function'
        || (typeof entry === 'string' && entry.trim().length > 0)
        || (entry !== null && typeof entry === 'object' && typeof entry.middleware === 'function');
      if (!isValidEntry) {
        throw new DiagnosticError(
          'invalid route handler or middleware: expected function or "Class@method" string',
          {
            for: 'handler',
            received: entry,
            expected: 'a handler function, a "Class@method" string, or an object with a middleware() method',
            tip: 'pass a controller reference like "UserController@index" or a handler function'
          }
        );
      }
    }

    let finalPath = this.#currentPrefix + pathPattern;
    finalPath = '/' + finalPath.replace(/^\/+/, '').replace(/\/+/g, '/');
    finalPath = decodePathSegments(finalPath);

    const seenParamNames = new Set();
    for (const segment of finalPath.split('/').filter(s => s !== '')) {
      if (!segment.startsWith(':')) continue;
      const paramName = segment.slice(1);
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(paramName)) {
        throw new DiagnosticError(
          `invalid route parameter ":${paramName}" in path "${finalPath}"`,
          {
            for: 'path',
            received: segment,
            expected: 'a whole segment parameter like :id with a valid identifier name',
            tip: 'a parameter must occupy the whole segment, for example /files/:name instead of /files/:name.:ext'
          }
        );
      }
      if (paramName === '__proto__') {
        throw new DiagnosticError(
          'invalid route parameter ":__proto__"',
          {
            for: 'path',
            received: segment,
            expected: 'any identifier except __proto__',
            tip: 'rename the parameter, route params are stored on a plain object'
          }
        );
      }
      if (seenParamNames.has(paramName)) {
        throw new DiagnosticError(
          `duplicate route parameter ":${paramName}" in path "${finalPath}"`,
          {
            for: 'path',
            received: segment,
            expected: 'each parameter name used once per path',
            tip: 'rename one of the duplicate parameters'
          }
        );
      }
      seenParamNames.add(paramName);
    }

    const { regex, paramNames, catchAllSuffix, isDynamic } = pathToRegex(finalPath);
    const specificity = pathSpecificity(finalPath);

    let finalHandler = Array.isArray(handler) ? [...handler] : [handler];
    finalHandler = finalHandler.map(normalizeMiddleware);
    if (this.#currentMiddleware.length > 0) {
      finalHandler = [...this.#currentMiddleware, ...finalHandler];
    }

    let domainRegex = null;
    let domainParamNames = [];
    let isDynamicDomain = false;
    let normDomain = null;
    if (this.#currentDomain) {
      normDomain = this.#currentDomain.toLowerCase();
      const parsedDomain = domainToRegex(normDomain);
      domainRegex = parsedDomain.regex;
      domainParamNames = parsedDomain.paramNames;
      isDynamicDomain = parsedDomain.isDynamic;
      this.#state.hasDomainOrPortRoutes = true;
    }

    let parsedPort = null;
    if (this.#currentPort !== null && this.#currentPort !== undefined) {
      parsedPort = Number(this.#currentPort);
      this.#state.hasDomainOrPortRoutes = true;
    }

    const routeLog = Boolean(log || this.#currentLog);

    // dynamic route tiers outrank plain routes before specificity decides, static matches use category priority instead
    const domainTier = (normDomain !== null && !isDynamicDomain) ? 3 : (normDomain !== null ? 2 : ((parsedPort !== null && parsedPort !== undefined) ? 1 : 0));

    const route = new Route({
      method: m,
      pathPattern: finalPath,
      regex,
      paramNames,
      specificity,
      domainTier,
      catchAllSuffix: !!catchAllSuffix,
      isDynamic: !!isDynamic,
      domain: normDomain,
      domainRegex,
      domainParamNames,
      isDynamicDomain,
      port: parsedPort,
      handler: finalHandler,
      log: routeLog,
      track: this.#currentTrack || false,
      name: null,
      csrf: this.#currentCsrf,
      shield: this.#currentShield
    });

    // static paths skip the trie entirely and resolve by map lookup, only patterned routes pay trie matching cost per request
    if (!isDynamic) {
      let normPath = finalPath;
      if (normPath.length > 1 && normPath.charCodeAt(normPath.length - 1) === 47) normPath = normPath.slice(0, -1);
      const methodMap = this.#state.staticRoutes.get(m);
      const existing = methodMap[normPath];
      if (existing) {
        if (!Array.isArray(existing)) {
          methodMap[normPath] = [existing, route];
        } else {
          existing.push(route);
        }
      } else {
        methodMap[normPath] = route;
      }
    } else {
      this.#insertRouteIntoTrie(route, finalPath.split('/').filter(s => s !== ''));
    }

    if (isDynamic) this.#state.hasDynamicRoutes = true;
    this.#state.routes.push(route);
    return this.#createRouteChain(route, this.#currentNamePrefix);
  }

  /**
   * clear all routes
   */
  clear() {
    this.#state.routes = [];
    this.#state.staticRoutes = new Map();
    for (const m of SUPPORTED_METHODS) this.#state.staticRoutes.set(m, Object.create(null));
    this.#state.namedRoutes.clear();
    this.#state.routeTrie = new RouteTrieNode();
    this.#state.hasDomainOrPortRoutes = false;
    this.#state.hasDynamicRoutes = false;
    this.#state.fallbackRouter = null;
    this.#resetScope();
  }

  /**
   * swap this router route tables for the tables of another router
   * @param {object} source - router instance or router state to adopt
   */
  replaceRoutes(source) {
    const src = getRouterState(source) || source;
    this.#state.routes = src.routes;
    this.#state.staticRoutes = src.staticRoutes;
    this.#state.namedRoutes = src.namedRoutes;
    this.#state.routeTrie = src.routeTrie;
    this.#state.hasDomainOrPortRoutes = src.hasDomainOrPortRoutes;
    this.#state.hasDynamicRoutes = typeof src.hasDynamicRoutes === 'boolean'
      ? src.hasDynamicRoutes
      : (src.routes || []).some(r => r.isDynamic);
    this.#resetScope();
    this.#state.fallbackRouter = null;
  }

  /**
   * remove a route from every route table and the named route registry
   * @param {object} route - compiled route record to remove, falsy input is a no-op
   */
  remove(route) {
    if (!route) return;
    const idx = this.#state.routes.indexOf(route);
    if (idx !== -1) this.#state.routes.splice(idx, 1);
    if (route.name) this.#state.namedRoutes.delete(route.name);

    let normPath = route.pathPattern;
    if (normPath.length > 1 && normPath.charCodeAt(normPath.length - 1) === 47) {
      normPath = normPath.slice(0, -1);
    }

    const staticMap = this.#state.staticRoutes.get(route.method);
    if (staticMap && staticMap[normPath]) {
      const entry = staticMap[normPath];
      if (Array.isArray(entry)) {
        const filtered = entry.filter(r => r !== route);
        if (filtered.length > 1) {
          staticMap[normPath] = filtered;
        } else if (filtered.length === 1) {
          staticMap[normPath] = filtered[0];
        } else {
          delete staticMap[normPath];
        }
      } else if (entry === route) {
        delete staticMap[normPath];
      }
    }

    const segments = route.pathPattern.split('/').filter(s => s !== '');
    let currentNode = this.#state.routeTrie;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg === WILDCARD_KEY) {
        if (i === segments.length - 1) {
          const list = currentNode.catchAlls.get(route.method);
          if (list) {
            const rIdx = list.indexOf(route);
            if (rIdx !== -1) list.splice(rIdx, 1);
          }
          break;
        }
        currentNode = currentNode.wildcardChild;
      } else if (seg.startsWith(':')) {
        currentNode = currentNode.paramChild;
      } else {
        currentNode = currentNode.children.get(seg);
      }
      if (!currentNode) break;
    }
    if (currentNode) {
      const rIdx = currentNode.routes.indexOf(route);
      if (rIdx !== -1) currentNode.routes.splice(rIdx, 1);
    }
  }

  /**
   * generate a url from a named route
   * @param {string} name - route name set via .name()
   * @param {object} [params={}] - key/value pairs for :param substitution
   * @returns {string} resolved url
   */
  url(name, params = {}) {
    const route = this.#state.namedRoutes.get(name);
    if (!route) {
      const fb = this.#state.fallbackRouter;
      if (fb && typeof fb.url === 'function') {
        return fb.url(name, params);
      }
      const suggestion = this.#suggestRouteName(name);
      throw new DiagnosticError(
        `route "${name}" not found`,
        {
          for: 'name',
          received: name,
          expected: 'a name previously set via route.name(...)',
          tip: suggestion
            ? `did you mean "${suggestion}"?`
            : 'no named routes are registered yet; call .name() on a route definition'
        }
      );
    }
    const urlSegments = String(route.pathPattern).split('/');
    for (let i = 0; i < urlSegments.length; i++) {
      const segment = urlSegments[i];
      if (segment === WILDCARD_PARAM && i === urlSegments.length - 1) {
        const wildcardValue = params[WILDCARD_PARAM];
        if (wildcardValue !== undefined && wildcardValue !== null) {
          const cleaned = String(wildcardValue).replace(/^\/+/, '');
          urlSegments[i] = cleaned ? cleaned.split('/').map(encodeURIComponent).join('/') : null;
        }
      } else if (segment.startsWith(':')) {
        const paramValue = params[segment.slice(1)];
        if (paramValue !== undefined && paramValue !== null) {
          urlSegments[i] = encodeURIComponent(paramValue);
        }
      }
    }
    let url = urlSegments.filter(s => s !== null).join('/');

    const routeParamNames = route.paramNames && route.paramNames.length > 0
      ? route.paramNames
      : String(route.pathPattern).split('/').filter(s => s.startsWith(':')).map(s => s.slice(1));
    const missingLabels = [];
    for (const paramName of routeParamNames) {
      if (paramName === WILDCARD_PARAM) continue;
      if ((params[paramName] === undefined || params[paramName] === null) && !missingLabels.includes(paramName)) {
        missingLabels.push(paramName);
      }
    }
    const missingWildcard = route.catchAllSuffix && (params[WILDCARD_PARAM] === undefined || params[WILDCARD_PARAM] === null);
    if (missingLabels.length > 0) {
      throw new DiagnosticError(
        `missing required parameters for route "${name}": ${missingLabels.join(', ')}`,
        {
          for: 'params',
          received: params,
          expected: `object including { ${missingLabels.join(', ')} }`,
          tip: `route "${name}" is "${route.pathPattern}"; pass { ${missingLabels.map(l => `${l}: <value>`).join(', ')} }`
        }
      );
    }
    if (missingWildcard) {
      throw new DiagnosticError(
        `missing required parameters for route "${name}": *`,
        {
          for: 'params',
          received: params,
          expected: `object including { *: <wildcard path> }`,
          tip: `route "${name}" ends with /* which requires the wildcard param`
        }
      );
    }
    if (route.domain && route.isDynamicDomain && route.domainParamNames) {
      const missingDomain = route.domainParamNames.filter(dp => params[dp] === undefined || params[dp] === null);
      if (missingDomain.length > 0) {
        throw new DiagnosticError(
          `missing required parameters for route "${name}": ${missingDomain.join(', ')}`,
          {
            for: 'params',
            received: params,
            expected: `object including { ${missingDomain.join(', ')} }`,
            tip: `route "${name}" domain is "${route.domain}"; pass { ${missingDomain.map(l => `${l}: <value>`).join(', ')} }`
          }
        );
      }
    }

    const resolvedPath = url === '/' ? '/' : '/' + url.replace(/^\/+/, '');
    const hasPort = route.port !== null && route.port !== undefined && Number(route.port) !== 80 && Number(route.port) !== 443;
    const portSuffix = hasPort ? `:${route.port}` : '';

    if (route.domain) {
      let domainStr = route.domain;
      if (route.isDynamicDomain && route.domainParamNames) {
        for (const dp of route.domainParamNames) {
          if (params[dp] !== undefined) {
            domainStr = domainStr.replace(`:${dp}`, () => encodeURIComponent(params[dp]))
              .replace(`{${dp}}`, () => encodeURIComponent(params[dp]));
          }
        }
      }
      return `//${domainStr}${portSuffix}${resolvedPath === '/' ? '' : resolvedPath}`;
    }

    if (hasPort) {
      const appUrl = Config.get('app.url');
      let host = 'localhost';
      if (appUrl) {
        try { host = new URL(appUrl).hostname; } catch {}
      }
      return `//${host}${portSuffix}${resolvedPath === '/' ? '' : resolvedPath}`;
    }

    return resolvedPath;
  }

  #suggestRouteName(name) {
    if (typeof name !== 'string' || name.length === 0) return null;
    let best = null;
    let bestScore = Infinity;
    const threshold = Math.max(2, Math.floor(name.length / 3));
    for (const candidate of this.#state.namedRoutes.keys()) {
      const d = levenshtein(name, candidate);
      if (d < bestScore && d <= threshold) {
        bestScore = d;
        best = candidate;
      }
    }
    return best;
  }

  /**
   * match and dispatch a request to its handler
   * @param {Request} req - incoming request
   * @param {Response} res - outgoing response
   * @returns {Promise<*>} handler result or false if no match
   */
  route(req, res) {
    const method = req.method ? String(req.method).toUpperCase() : '';
    const rawPath = req.path || '/';
    // trailing slash normalization happens once at the request boundary, so a double trailing slash intentionally fails to match static routes
    const urlPath = decodePathSegments(rawPath);
    const rState = this.#state;

    // apps without domain or port routes skip host parsing and domain matching entirely on this fast path
    if (!rState.hasDomainOrPortRoutes) {
      const mRoutes = rState.staticRoutes.get(method);
      let matchedStatic = mRoutes ? mRoutes[urlPath] : undefined;

      // head requests fall back to the get routes when no explicit head route matches
      if (!matchedStatic && method === 'HEAD') {
        const getRoutes = rState.staticRoutes.get('GET');
        matchedStatic = getRoutes ? getRoutes[urlPath] : undefined;
      }

      if (matchedStatic) {
        // duplicate static registrations collect into an array and the last registration always wins
        const target = Array.isArray(matchedStatic) ? matchedStatic[matchedStatic.length - 1] : matchedStatic;
        return this.#dispatchStatic(target, req, res, method, urlPath);
      }

      if (!req.locale) {
        req.locale = detectLocaleFromCookies(req);
      }

      if (!rState.hasDynamicRoutes) {
        return this.#respondMethodNotAllowed(req, res, method, urlPath, '', null) ? true : false;
      }
      const dynamicResult = this.#dispatchDynamicCore(req, res, method, urlPath);
      if (dynamicResult.matched) return dynamicResult.result;
      return this.#respondMethodNotAllowed(req, res, method, urlPath, '', null) ? true : false;
    }

    const { host, port } = parseReqHostAndPort(req);
    const mRoutes = rState.staticRoutes.get(method);
    let staticMatch = this.#findStaticMatch(mRoutes, urlPath, host, port);

    if (!staticMatch && method === 'HEAD') {
      const getRoutes = rState.staticRoutes.get('GET');
      staticMatch = this.#findStaticMatch(getRoutes, urlPath, host, port);
    }

    if (staticMatch) {
      return this.#dispatchStatic(staticMatch.route, req, res, method, urlPath, staticMatch.domainParams);
    }

    if (!req.locale) {
      req.locale = detectLocaleFromCookies(req);
    }

    if (!rState.hasDynamicRoutes) {
      return this.#respondMethodNotAllowed(req, res, method, urlPath, host, port) ? true : false;
    }
    const dynamicResult = this.#dispatchDynamicCore(req, res, method, urlPath, host, port);
    if (dynamicResult.matched) return dynamicResult.result;
    return this.#respondMethodNotAllowed(req, res, method, urlPath, host, port) ? true : false;
  }

  #hasStaticRouteForMethod(method, urlPath, host, port) {
    if (this.#state.hasDomainOrPortRoutes) {
      return this.#findStaticMatch(this.#state.staticRoutes.get(method), urlPath, host, port) !== null;
    }
    const methodMap = this.#state.staticRoutes.get(method);
    return Boolean(methodMap && methodMap[urlPath]);
  }

  #allowedMethods(urlPath, segments, host, port) {
    const allowed = new Set();
    for (const candidate of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      if (this.#hasStaticRouteForMethod(candidate, urlPath, host, port)) allowed.add(candidate);
    }
    if (this.#state.hasDynamicRoutes) {
      const candidates = this.#searchTrie(null, segments);
      const seen = new Set();
      for (const candidate of candidates) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        if (this.#matchDynamicCandidate(candidate, urlPath, host, port) !== null) allowed.add(candidate.method);
      }
    }
    return allowed;
  }

  #respondMethodNotAllowed(req, res, method, urlPath, host, port) {
    if (!res || typeof res.status !== 'function' || typeof res.set !== 'function' || typeof res.send !== 'function') return false;
    const segments = urlPath.split('/').filter(s => s !== '');
    const methodSet = this.#allowedMethods(urlPath, segments, host, port);
    const allowed = [];
    for (const candidate of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      if (methodSet.has(candidate)) allowed.push(candidate);
    }
    if (allowed.includes('GET') && !allowed.includes('HEAD')) {
      allowed.splice(allowed.indexOf('GET') + 1, 0, 'HEAD');
    }
    if (allowed.length === 0) return false;
    const explicitOptions = methodSet.has('OPTIONS');
    const allowHeader = [...allowed, 'OPTIONS'].join(', ');
    if (method === 'OPTIONS' && !explicitOptions) {
      res.status(204).set('Allow', allowHeader).send('');
      return true;
    }
    if (method === 'OPTIONS') return false;
    res.status(405).set('Allow', allowHeader).send('Method Not Allowed');
    return true;
  }

  #findStaticMatch(mRoutes, urlPath, host, port) {
    const raw = mRoutes ? mRoutes[urlPath] : undefined;
    if (!raw) return null;
    if (!Array.isArray(raw)) {
      const domParams = matchRouteDomainAndPort(raw, host, port);
      if (domParams === null) return null;
      if (raw.whereConstraints && !checkWhereConstraints(raw.whereConstraints, domParams)) return null;
      return { route: raw, domainParams: domParams };
    }
    let exactMatch = null;
    let dynamicDomainMatch = null;
    let portMatch = null;
    let fallbackMatch = null;
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i];
      const domParams = matchRouteDomainAndPort(r, host, port);
      if (domParams === null) continue;
      if (r.whereConstraints && !checkWhereConstraints(r.whereConstraints, domParams)) continue;
      if (r.domain !== null && !r.isDynamicDomain) {
        exactMatch = { route: r, domainParams: domParams };
      } else if (r.domain !== null) {
        dynamicDomainMatch = { route: r, domainParams: domParams };
      } else if (r.port !== null && r.port !== undefined) {
        portMatch = { route: r, domainParams: domParams };
      } else {
        fallbackMatch = { route: r, domainParams: domParams };
      }
    }
    return exactMatch || dynamicDomainMatch || portMatch || fallbackMatch;
  }

  #runCompiled(route, compiled, req, res, initialParams = {}) {
    // callers initialize tracking before entering the compiled fast path;
    // generated handlers set csrf/log route flags themselves
    req.params = initialParams;
    req.routeName = route.name || null;
    return runCompiledRoute(compiled, req, res, this.app, this);
  }

  #hasSession(req) {
    if (getRequestCold(req)?.sid) return true;
    const cookieStr = getRequestHeader(req, 'cookie');
    if (typeof cookieStr !== 'string') return false;
    const cookieName = this.app?.sessionCookieName || 'sid';
    if (cookieStr.indexOf(cookieName + '=') === -1) return false;
    return Boolean(getRequestCookie(req, cookieName, cookieStr));
  }

  #dispatchStatic(matchedStatic, req, res, method, urlPath, domainParams = undefined) {
    const reqCold = getRequestCold(req);
    const initialParams = domainParams || {};
    if (matchedStatic.track || this.#state.appState?.trackingEnabled || this.#state.appState?.trackingMode === 'errors') {
      RequestTracker.init(req, matchedStatic, this.app);
    }

    const compiledFn = getRouteCompiled(matchedStatic);
    const isDebug = Boolean(reqCold?.debug);
    // compiled handlers bake in csrf and log flags so anything debug shaped must bypass them and take the interpreted path
    if (compiledFn && typeof compiledFn === 'function' && !isDebug) {
      return this.#runCompiled(matchedStatic, compiledFn, req, res, initialParams);
    }

    const isGet = method === 'GET' || method === 'HEAD';
    const shouldLog = matchedStatic.log || isDebug || isLocalEnv(this.logger);
    const hasSid = this.#hasSession(req);

    if (!hasSid && isGet && !shouldLog) {
      req.params = initialParams;
      req.routeName = matchedStatic.name || null;
      setRequestRouteFlags(req, matchedStatic.csrf !== false, Boolean(matchedStatic.log));
      if (!req.locale) {
        req.locale = detectLocaleFromCookies(req);
      }
      return RequestContext.run(req, () => this.#run(matchedStatic.handler, req, res));
    }

    if (!req.locale) {
      req.locale = detectLocaleFromCookies(req);
    }

    return RequestContext.run(req, () => this.#asyncRoute(req, res, matchedStatic, initialParams, method, urlPath, hasSid, isGet, shouldLog));
  }

  #run(handler, req, res) {
    let result;
    try {
      result = MiddlewareRunner.run(handler, req, res, this);
    } catch (err) {
      const reqCold = getRequestCold(req);
      if (reqCold?.flashPromise) {
        return awaitFlash(req).then(async () => {
          if (reqCold.sessionDirty) {
            try { await req.flushSession(); } catch (flushErr) { logSessionFlushFailure(flushErr, this.app, this); }
          }
          throw err;
        });
      }
      if (reqCold?.sessionDirty) {
        return req.flushSession().catch((flushErr) => { logSessionFlushFailure(flushErr, this.app, this); }).then(() => { throw err; });
      }
      throw err;
    }
    if (result instanceof Promise) {
      return result.then(async (val) => {
        const pending = flushResponsePending(res);
        if (pending && typeof pending.then === 'function') await pending;
        const reqCold = getRequestCold(req);
        await awaitFlash(req);
        if (reqCold?.sessionDirty) await req.flushSession();
        return val;
      }).catch(async (err) => {
        const reqCold = getRequestCold(req);
        await awaitFlash(req);
        if (reqCold?.sessionDirty) {
          try { await req.flushSession(); } catch (flushErr) { logSessionFlushFailure(flushErr, this.app, this); }
        }
        throw err;
      });
    }
    if (!isResponseSent(res)) {
      const pending = flushResponsePending(res);
      if (pending && typeof pending.then === 'function') {
        return pending.then(async () => {
          const reqCold = getRequestCold(req);
          await awaitFlash(req);
          if (reqCold?.sessionDirty) await req.flushSession();
          return result;
        });
      }
    }
    const reqCold = getRequestCold(req);
    if (reqCold?.flashPromise) {
      return awaitFlash(req).then(async () => {
        if (reqCold.sessionDirty) await req.flushSession();
        return result;
      });
    }
    if (reqCold?.sessionDirty) {
      return req.flushSession().then(() => result);
    }
    return result;
  }

  #matchDynamicCandidate(candidate, urlPath, host, port) {
    const domParams = this.#state.hasDomainOrPortRoutes ? matchRouteDomainAndPort(candidate, host, port) : {};
    if (domParams === null) return null;
    const m = urlPath.match(candidate.regex);
    if (!m) return null;
    const currentParams = { ...domParams };
    const pNames = candidate.paramNames;
    for (let j = 0, pLen = pNames.length; j < pLen; j++) {
      const value = m[j + 1];
      currentParams[pNames[j]] = (value === undefined && pNames[j] === WILDCARD_PARAM) ? '' : value;
    }
    if (candidate.whereConstraints && !checkWhereConstraints(candidate.whereConstraints, currentParams)) {
      return null;
    }
    return currentParams;
  }

  #findDynamicMatch(method, urlPath, segments, host = '', port = null) {
    const matches = this.#searchTrie(method, segments);
    for (let i = 0; i < matches.length; i++) {
      const candidate = matches[i];
      const currentParams = this.#matchDynamicCandidate(candidate, urlPath, host, port);
      if (currentParams !== null) {
        return { route: candidate, params: currentParams };
      }
    }
    return null;
  }

  #dispatchDynamic(req, res, method, urlPath, host = '', port = null) {
    const core = this.#dispatchDynamicCore(req, res, method, urlPath, host, port);
    return core.matched ? core.result : false;
  }

  #dispatchDynamicCore(req, res, method, urlPath, host = '', port = null) {
    const reqCold = getRequestCold(req);
    const segments = urlPath.split('/').filter(s => s !== '');

    let match = this.#findDynamicMatch(method, urlPath, segments, host, port);
    if (!match && method === 'HEAD') {
      match = this.#findDynamicMatch('GET', urlPath, segments, host, port);
    }

    if (!match) return { matched: false, result: false };

    const r = match.route;
    if (r.track || this.#state.appState?.trackingEnabled || this.#state.appState?.trackingMode === 'errors') {
      RequestTracker.init(req, r, this.app);
    }
    const matchedParams = match.params || {};

    const compiledFn = getRouteCompiled(r);
    const isDebug = Boolean(reqCold?.debug);
    if (compiledFn && typeof compiledFn === 'function' && !isDebug) {
      return { matched: true, result: this.#runCompiled(r, compiledFn, req, res, matchedParams) };
    }

    const isGet = method === 'GET' || method === 'HEAD';
    const hasSid = this.#hasSession(req);
    const shouldLog = r.log || isDebug || isLocalEnv(this.logger);

    if (!hasSid && isGet && !shouldLog) {
      req.params = matchedParams;
      req.routeName = r.name || null;
      setRequestRouteFlags(req, r.csrf !== false, Boolean(r.log));
      return { matched: true, result: RequestContext.run(req, () => this.#run(r.handler, req, res)) };
    }

    return { matched: true, result: RequestContext.run(req, () => this.#asyncRoute(req, res, r, matchedParams, method, urlPath, hasSid, isGet, shouldLog)) };
  }

  async #asyncRoute(req, res, r, matchedParams, method, urlPath, hasSid, isGet, shouldLog) {
    req.params = matchedParams || {};
    req.routeName = r.name || null;
    setRequestRouteFlags(req, r.csrf !== false, Boolean(r.log));

    const profile = getRouteProfile(r) || null;
    const { shouldWritePrevious, previousUrl } = await hydrateSessionProfile(req, this.app, profile, hasSid);

    if (!isGet) {
      await ensureRequestBodyParsed(req);
    }

    if (r.csrf && MUTATING_METHODS.has(method)) {
      if (verifyCsrfOrAbort(req, res, this.app, urlPath)) return true;
    }

    if (r.shield && MUTATING_METHODS.has(method)) {
      if (await verifyShieldOrAbort(req, res, this.app, urlPath, hasSid)) return true;
    }

    const stack = r.handler;
    const startTime = shouldLog ? process.hrtime() : null;
    const logPayload = shouldLog ? buildLogPayload(req) : null;

    let finalResult;
    try {
      const result = MiddlewareRunner.run(stack, req, res, this);
      finalResult = result instanceof Promise ? await result : result;

      const pending = flushResponsePending(res);
      if (pending && typeof pending.then === 'function') await pending;

      if (shouldWritePrevious) {
        const status = res.statusCode;
        if (status >= 200 && status < 300 && res.isHtml) {
          await req.session.set('_previous', previousUrl);
        }
      }

      await awaitFlash(req);

      if (typeof req.flushSession === 'function') {
        await req.flushSession();
      }
    } catch (err) {
      try {
        if (typeof req.flushSession === 'function') {
          await req.flushSession();
        }
      } catch (flushErr) {
        (this.logger || req.app?.logger)?.error?.(`failed to flush session during error handling: ${flushErr.message}`);
      }
      throw err;
    } finally {
      if (shouldLog) {
        finalizeRouteLog(req, r, this.logger, startTime, logPayload, shouldLog);
      }
    }

    return finalResult;
  }
}