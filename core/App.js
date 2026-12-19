/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs';
import { pathToFileURL, fileURLToPath } from 'url';
import { isMainThread } from 'worker_threads';

import { resolveBasePath } from './support/BasePath.js';
import Env from './support/Env.js';
import {
  Config,
  Storage
} from './facades/index.js';
import Router from './http/Router.js';
import SocketRouter from './socket/SocketRouter.js';
import ViewEngine from './views/ViewEngine.js';
import DB from './database/Database.js';
import Logger from './diagnostics/Logger.js';
import SessionStore from './session/SessionStore.js';
import ErrorHandler from './diagnostics/ErrorHandler.js';
import Queue from './queue/Queue.js';
import Mailer from './mail/Mailer.js';
import Request from './http/Request.js';
import RequestTracker from './diagnostics/RequestTracker.js';
import RequestPipeline from './http/RequestPipeline.js';
import CacheBuster from './views/CacheBuster.js';
import version from './Version.js';
import Server from './Server.js';
import AuthResolver from './session/AuthResolver.js';
import DiagnosticError from './diagnostics/DiagnosticError.js';
import ConfigValidator from './support/ConfigValidator.js';
import { resolveEnvName } from './support/Env.js';
import { getAppKey, walkDir, isCodeFile } from './support/InternalHelpers.js';
import { resolveTrackingMode } from './support/TrackingMode.js';
import { lazyImport } from './support/Lazy.js';
import {
  getActiveApp,
  setActiveApp,
  clearActiveApp,
  getActiveLogger,
  setActiveLogger,
  clearActiveLogger,
  consumeDeferredBinder
} from './support/RuntimeRegistry.js';
import { registerAppState, isAppClosed } from './support/AppState.js';
import { getRouterRoutes, setRouteCompiled } from './http/RouterState.js';
import { installGlobals, clearGlobals } from './support/Globals.js';
import { getResponseHeaderPresets } from './http/ResponseState.js';

export default class App {
  static #listeningApps = new Set();
  static #signalHandlersBound = false;
  static #shuttingDown = false;
  static #coreDir = path.dirname(fileURLToPath(import.meta.url));

  static #readonlyError(prop) {
    return DiagnosticError.readonly('app', prop);
  }

  static #registerListeningApp(appInstance) {
    if (App.#listeningApps.size === 0 && !App.#signalHandlersBound) {
      App.#signalHandlersBound = true;
      process.once('SIGINT', () => App.#shutdownAll('SIGINT'));
      process.once('SIGTERM', () => App.#shutdownAll('SIGTERM'));
    }
    App.#listeningApps.add(appInstance);
  }

  static async #shutdownAll(signal) {
    if (App.#shuttingDown) {
      process.exit(1);
    }
    App.#shuttingDown = true;

    const exitCode = signal === 'SIGTERM' ? 143 : 130;

    const safety = setTimeout(() => process.exit(exitCode), 5000);
    safety.unref();

    for (const appInstance of App.#listeningApps) {
      try { await appInstance.close(); } catch { }
    }

    process.exit(exitCode);
  }

  #state;
  #queueEnabled = false;
  #cleanup;
  #validateConfig;
  #booting;
  #compiledHandlers;
  #signalRegistered;
  #watcherPromise;
  #watcher;
  #server;
  #closePromise;
  #basePath;
  #env;
  #publicPath;
  #shadowPublicPath;
  #sessionDriver;
  #sessionCookieName;

  /**
   * @param {object} [opts={}]
   * @param {string} [opts.basePath] (base path of application)
   * @param {string} [opts.env] (runtime environment)
   * @param {string|null} [opts.publicPath] (path to public static directory)
   * @param {string|null} [opts.shadowPublicPath] (path to the shadow public directory)
   * @param {string} [opts.viewsPath] (path to views directory)
   * @param {string} [opts.sessionDriver] (session driver name)
   * @param {string} [opts.sessionCookieName] (session cookie name)
   * @param {object} [opts.logger] (logger instance)
   * @param {boolean} [opts.enableBuildPipeline] (run the production build pipeline on listen, default true)
   * @param {boolean} [opts.enableQueue] (enable background queue worker pool)
   * @param {boolean} [opts.enableWatcher] (enable local file watcher)
   */
  constructor(opts = {}) {
    try {
      this.#initContext(opts);
      this.#initInfrastructure(opts);
      this.#initSubsystems(opts);
      installGlobals(this);
    } catch (err) {
      this.#handleConstructorError(err);
    }
  }

  #handleConstructorError(err) {
    if (getActiveApp() !== this) throw err;
    if (this.#state) this.#state.closed = true;
    clearActiveApp(this);
    try {
      const p = this.close();
      if (p?.catch) p.catch(() => { });
    } catch { }
    throw err;
  }

  #initContext(opts) {
    const existingApp = getActiveApp();
    if (existingApp && !isAppClosed(existingApp)) {
      throw new DiagnosticError(
        'only a single dframework application instance may run per process',
        {
          for: 'app',
          received: 'multiple App instances',
          expected: 'a single App instance per process',
          tip: 'dframework enforces a single application instance per process; close the existing instance before creating a new one'
        }
      );
    }
    this.#state = {
      closed: false,
      debugEnabled: false,
      shieldEnabled: false,
      booted: false,
      routesLoaded: false,
      routesPromise: null,
      trackingEnabled: false,
      trackingMode: 'off',
      enableBuildPipeline: opts.enableBuildPipeline !== false,
      baseHeaders: null,
      baseHtmlHeaders: null,
      staticAssets: null,
      authResolver: null,
      pipeline: null,
      router: null,
      socketRouter: null,
      views: null,
      errorHandler: null,
      sessionStore: null,
      mail: null,
      tracker: null,
      logger: null,
      models: null,
      db: null,
      queue: undefined,
      ensureRoutesLoaded: async () => {
        if (this.#state.routesLoaded) return;
        if (!this.#state.routesPromise) {
          const loading = this.#loadRoutes();
          this.#state.routesPromise = loading;
          loading.finally(() => {
            if (this.#state.routesPromise === loading) this.#state.routesPromise = null;
          }).catch(() => { });
        }
        return this.#state.routesPromise;
      },
      ensureSchedulerLoaded: async () => this.#loadScheduler()
    };
    registerAppState(this, this.#state);
    setActiveApp(this);

    this.#basePath = resolveBasePath([opts.basePath, Config.get('app.basePath')]);
    this.#env = ['local', 'production', 'testing'].includes(opts.env)
      ? opts.env
      : resolveEnvName(Config.get('app.env'));

    const isLocalOrTesting = this.#env === 'local' || this.#env === 'testing';
    const presets = getResponseHeaderPresets(isLocalOrTesting);
    this.#state.debugEnabled = isLocalOrTesting && Config.get('app.debug');
    this.#state.shieldEnabled = Config.get('app.shield') || false;
    this.#state.baseHeaders = presets.headers;
    this.#state.baseHtmlHeaders = presets.htmlHeaders;

    this.#state.trackingMode = resolveTrackingMode(Config.get('tracking'), this.#state.debugEnabled);
    this.#state.trackingEnabled = this.#state.trackingMode === 'all';
    this.#state.tracker = new RequestTracker(this);

    this.#sessionDriver = opts.sessionDriver || Config.get('session.driver', 'memory');
    this.#sessionCookieName = opts.sessionCookieName || Config.get('session.cookie', 'sid');

    this.#publicPath = 'publicPath' in opts ? opts.publicPath : path.join(this.#basePath, 'public');
    this.#shadowPublicPath = 'shadowPublicPath' in opts ? opts.shadowPublicPath : path.join(this.#basePath, 'storage', 'framework', 'public');
    this.#state.staticAssets = {
      enabled: false,
      root: null,
      publicPath: this.#publicPath
    };

    Request.configureLimits();

    this.#cleanup = [];
    this.#validateConfig = opts.validateConfig !== undefined ? opts.validateConfig : true;
    this.#booting = null;
    this.#compiledHandlers = new Map();
    this.#signalRegistered = false;
    this.#queueEnabled = false;
    this.#watcherPromise = null;
    this.#watcher = null;
    this.#server = null;
    this.#closePromise = null;
  }

  /** @returns {string} resolved application base path */
  get basePath() { return this.#basePath; }
  /** @returns {string} current environment name */
  get env() { return this.#env; }
  /** @returns {string} public asset directory path */
  get publicPath() { return this.#publicPath; }
  /** @returns {string} shadow public directory path used by the asset pipeline */
  get shadowPublicPath() { return this.#shadowPublicPath; }
  /** @returns {string} configured session driver name */
  get sessionDriver() { return this.#sessionDriver; }
  /** @returns {string} configured session cookie name */
  get sessionCookieName() { return this.#sessionCookieName; }

  /** @returns {object} http router instance */
  get router() { return this.#state.router; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, router is read-only after construction
   */
  set router(_) { throw App.#readonlyError('router'); }
  /** @returns {object} socket router instance */
  get socketRouter() { return this.#state.socketRouter; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, socketRouter is read-only after construction
   */
  set socketRouter(_) { throw App.#readonlyError('socketRouter'); }
  /** @returns {object} view engine instance */
  get views() { return this.#state.views; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, views is read-only after construction
   */
  set views(_) { throw App.#readonlyError('views'); }
  /** @returns {object} error handler instance */
  get errorHandler() { return this.#state.errorHandler; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, errorHandler is read-only after construction
   */
  set errorHandler(_) { throw App.#readonlyError('errorHandler'); }
  /** @returns {object} session store instance */
  get sessionStore() { return this.#state.sessionStore; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, sessionStore is read-only after construction
   */
  set sessionStore(_) { throw App.#readonlyError('sessionStore'); }
  /** @returns {object} mailer instance */
  get mail() { return this.#state.mail; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, mail is read-only after construction
   */
  set mail(_) { throw App.#readonlyError('mail'); }
  /** @returns {object} request tracker instance */
  get tracker() { return this.#state.tracker; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, tracker is read-only after construction
   */
  set tracker(_) { throw App.#readonlyError('tracker'); }
  /** @returns {object} model registry for the application */
  get models() { return this.#state.models; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, models is read-only after construction
   */
  set models(_) { throw App.#readonlyError('models'); }

  /** @returns {object} database connection, created lazily on first access */
  get db() {
    if (this.#state.closed) return this.#state.db;
    if (!this.#state.db) {
      this.#state.db = new DB();
    }
    return this.#state.db;
  }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, db is read-only after construction
   */
  set db(_) { throw App.#readonlyError('db'); }

  /** @returns {object|null} queue instance, created lazily when queues are enabled, null when disabled or closed before creation */
  get queue() {
    if (this.#state.closed) return this.#state.queue ?? null;
    if (this.#state.queue === undefined) {
      this.#state.queue = this.#queueEnabled ? new Queue(this) : null;
    }
    return this.#state.queue;
  }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, queue is read-only after construction
   */
  set queue(_) { throw App.#readonlyError('queue'); }

  /** @returns {object} logger instance */
  get logger() { return this.#state.logger; }
  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, logger is read-only after construction
   */
  set logger(_) { throw App.#readonlyError('logger'); }

  #initInfrastructure(opts) {
    const activeLogger = getActiveLogger();
    if (activeLogger && typeof activeLogger.close === 'function') {
      try { activeLogger.close(); } catch { }
    }
    this.#state.logger = opts.logger || new Logger({
      env: this.env,
      level: Config.get('app.debug') ? 'debug' : 'info',
      basePath: path.join(this.basePath, 'logs', this.env === 'production' ? 'prod' : 'dev')
    });
    setActiveLogger(this.#state.logger);

    Storage.init(this);
  }

  #initSubsystems(opts) {
    const jsFiles = ['/js/dstrn.js'];
    if (this.#state.debugEnabled) jsFiles.push('/js/debugbar.js');

    this.#state.router = new Router(this);
    this.#state.socketRouter = new SocketRouter(this);
    this.#state.views = new ViewEngine(this, {
      ...opts,
      css: opts.css !== undefined ? opts.css : ['/css/dstrn.css'],
      js: opts.js !== undefined ? opts.js : jsFiles
    });
    this.#state.errorHandler = new ErrorHandler(this);
    this.#state.sessionStore = new SessionStore(this);
    this.#state.mail = new Mailer(this);

    this.#queueEnabled = opts.enableQueue !== undefined ? opts.enableQueue : isMainThread;

    this.#state.authResolver = new AuthResolver(this);
    this.#state.models = this.#state.authResolver.models;

    this.#state.pipeline = new RequestPipeline(this, { coreDir: App.#coreDir });

    const watcherEnabled = opts.enableWatcher !== undefined ? opts.enableWatcher : this.env === 'local';
    if (watcherEnabled) {
      this.#watcherPromise = lazyImport('./support/Watcher.js', import.meta.url).then(async (Watcher) => {
        if (this.#state.closed) return;
        this.#watcher = new Watcher(this);
        await this.#watcher.watch();
        if (this.#state.closed && this.#watcher) {
          await this.#watcher.close();
          this.#watcher = null;
        }
      }).catch((err) => {
        if (this.logger) this.logger.warn(`[watcher] failed to initialize: ${err.message}`);
      });
    }
  }

  async #runBuildPipeline(options = {}) {
    try {
      const [BuildPipeline, { routeKey }] = await Promise.all([
        lazyImport('./support/BuildPipeline.js', import.meta.url),
        lazyImport('./http/RouteCompiler.js', import.meta.url)
      ]);
      const pipeline = new BuildPipeline({
        appKey: getAppKey(),
        basePath: this.basePath,
        viewsDir: this.views.viewsRoot,
        coreCssDir: path.join(App.#coreDir, 'css'),
        logger: this.logger,
      });
      const routes = getRouterRoutes(this.router);
      this.#compiledHandlers = await pipeline.run(routes, options);
      for (const [key, fn] of this.#compiledHandlers) {
        const route = routes.findLast(r => routeKey(r) === key);
        if (route && typeof fn === 'function') {
          setRouteCompiled(route, fn);
        } else if (route) {
          if (this.logger) this.logger.warn(`[buildpipeline] compiled handler for ${key} is not a function`);
        }
      }
    } catch (e) {
      if (this.logger) this.logger.warn(`[buildpipeline] skipped: ${e.message}`);
    }
  }

  async #bindDeferredSyncRoutes() {
    const binder = consumeDeferredBinder(this.#compiledHandlers);
    if (typeof binder !== 'function') return;
    try {
      await binder();
    } catch (e) {
      if (this.logger) this.logger.warn(`[buildpipeline] deferred route bind failed: ${e.message}`);
    }
  }

  async #loadRoutes(options = {}) {
    const routesDir = path.join(this.basePath, 'routes');
    if (!fs.existsSync(routesDir)) {
      this.#state.routesLoaded = true;
      return;
    }
    const files = await walkDir(routesDir, {
      filter: (p) => isCodeFile(p)
    });
    files.sort();
    const shouldReload = Boolean(options.cacheBust || this.env === 'testing');
    for (const file of files) {
      try {
        if (shouldReload) {
          await CacheBuster.importWithMtimes(file, { reload: true, projectRoot: this.basePath });
        } else {
          await import(pathToFileURL(file).href);
        }
      } catch (e) {
        const rel = path.relative(this.basePath, file);
        this.logger.error(`[router] failed to load ${rel}: ${e.message}\n${e.stack}`);
        throw e;
      }
    }
    this.#state.routesLoaded = true;
  }

  async #loadScheduler() {
    const scheduleFile = path.join(this.basePath, 'console', 'Schedule.js');
    let exists = false;
    try { await fs.promises.stat(scheduleFile); exists = true; } catch { }
    if (!exists) return;

    try {
      const [{ default: scheduleDefinition }, Scheduler] = await Promise.all([
        import(pathToFileURL(scheduleFile).href),
        lazyImport('./queue/Scheduler.js', import.meta.url)
      ]);
      const scheduler = new Scheduler(this);
      scheduleDefinition(scheduler);
      scheduler.start();
      this.scheduler = scheduler;
      this.registerCleanup(() => scheduler.stop());
    } catch (err) {
      this.logger.error(`[app] scheduler bootstrap failed: ${err.stack || err.message}`);
    }
  }

  /**
   * initialize the application (error handler, storage, view preloading)
   * safe to call multiple times (idempotent)
   * @returns {Promise<void>}
   */
  async boot() {
    if (this.#state.booted) return;
    // concurrent boot calls share one in flight promise and a failed boot clears it so a later call can retry
    if (this.#booting) return this.#booting;

    this.#booting = (async () => {
      try {
        // deterministic env file by APP_ENV: testing loads only .env.testing, anything else only .env
        const envFile = Env.resolveEnvFile(this.basePath);
        if (fs.existsSync(envFile)) {
          Env.reload(envFile);
        }
        if (this.#validateConfig) {
          ConfigValidator.validate(this);
        }
        await this.errorHandler.boot();
        Storage.ensurePublicSymlink(this.basePath);

        // views preload only in production, local clears the js hot cache here while views recompile on demand by mtime
        if (this.env === 'production') {
          await this.views.preload();
        } else if (this.env === 'local') {
          try {
            const hotDir = path.join(this.basePath, 'storage', 'framework', 'hot');
            if (fs.existsSync(hotDir)) {
              await fs.promises.rm(hotDir, { recursive: true, force: true });
            }
          } catch (e) { }
        }

        const trackingSinks = Config.get('tracking.sinks');
        if (trackingSinks && this.tracker) {
          this.tracker.initSinksFromConfig(trackingSinks, this.basePath);
        }

        if (this.#queueEnabled && this.queue) {
          await this.queue.init();
        }

        this.#state.booted = true;
        this.#booting = null;
      } catch (err) {
        this.#booting = null;
        throw err;
      }
    })();

    return this.#booting;
  }

  /**
   * enable static file serving
   * @param {string} [root] - absolute path to the public directory
   */
  serveStatic(root) {
    this.#state.staticAssets.enabled = true;
    this.#state.staticAssets.root = root || this.publicPath;
  }

  /**
   * start the application and listen for requests
   * @param {number|object} [portOrOptions] - optional port override or options { port, host }
   * @param {string} [host] - optional host override
   * @returns {Promise<http.Server>} the running http server
   */
  async listen(portOrOptions = null, host = null) {
    await this.#loadRoutes();
    await this.#loadScheduler();

    if (!this.#state.booted) {
      if (this.env === 'production' && this.#state.enableBuildPipeline) {
        await this.#runBuildPipeline({ deferSyncBind: true });
      }
      await this.boot();
      // deferred sync routes stay bound to placeholders until boot finishes, then the real handlers attach in production
      if (this.env === 'production') {
        await this.#bindDeferredSyncRoutes();
      }
    }

    if (!this.#state.staticAssets.enabled) {
      let publicExists = false;
      try { await fs.promises.stat(this.publicPath); publicExists = true; } catch (e) { }
      if (publicExists) {
        this.serveStatic(this.publicPath);
      }
    }

    if (!this.#server) {
      const isOptObj = typeof portOrOptions === 'object' && portOrOptions !== null;
      const resolvedPort = isOptObj ? portOrOptions.port : portOrOptions;
      const resolvedHost = isOptObj ? portOrOptions.host : host;

      const serverOpts = { logger: this.logger };
      if (resolvedPort !== undefined && resolvedPort !== null) serverOpts.port = resolvedPort;
      if (resolvedHost !== undefined && resolvedHost !== null) serverOpts.host = resolvedHost;

      this.#server = new Server(this, serverOpts);
    }

    let server;
    try {
      server = await this.#server.listen();
    } catch (err) {
      this.#server = null;
      throw err;
    }

    App.#registerListeningApp(this);
    this.#signalRegistered = true;

    return server;
  }

  /**
   * returns the http request handler function
   * @returns {Function} async (req, res) handler
   */
  handler() {
    return this.#state.pipeline.handler();
  }

  /**
   * register a cleanup function
   * @param {function} fn
   */
  registerCleanup(fn) {
    if (!this.#cleanup) this.#cleanup = [];
    this.#cleanup.push(fn);
  }

  /**
   * close the app and run all registered cleanup functions
   * @returns {Promise<void>}
   */
  async close() {
    if (this.#closePromise) return this.#closePromise;
    this.#closePromise = (async () => {
      Storage.clearDisks();

      if (this.socketRouter && typeof this.socketRouter.close === 'function') {
        try { await this.socketRouter.close(); } catch (err) {
          if (this.logger) this.logger.error(`[app] socket server close failed: ${err.message}`);
        }
      }

      if (this.#server) {
        if (typeof this.#server.close === 'function') {
          try {
            const result = this.#server.close();
            if (result instanceof Promise) await result;
          } catch { }
        }
        this.#server = null;
      }

      const cleanups = this.#cleanup || [];
      this.#cleanup = [];
      for (const fn of cleanups) {
        try { await fn(); } catch { }
      }

      this.#state.closed = true;

      if (this.#state.queue && typeof this.#state.queue.close === 'function') {
        try { await this.#state.queue.close(); } catch { }
        this.#state.queue = null;
      }

      if (this.#state.db && typeof this.#state.db.close === 'function') {
        try {
          const result = this.#state.db.close();
          if (result instanceof Promise) await result;
        } catch { }
        this.#state.db = null;
      }

      if (this.#state.tracker) {
        try {
          await this.#state.tracker.drain();
          await this.#state.tracker.clearSinks();
        } catch { }
        this.#state.tracker = null;
      }

      if (this.#watcherPromise) {
        try { await this.#watcherPromise; } catch { }
        this.#watcherPromise = null;
      }

      if (this.#watcher && typeof this.#watcher.close === 'function') {
        try {
          const result = this.#watcher.close();
          if (result instanceof Promise) await result;
        } catch { }
        this.#watcher = null;
      }

      if (this.socketRouter && typeof this.socketRouter.clear === 'function') {
        try { this.socketRouter.clear(); } catch { }
      }

      if (this.#signalRegistered) {
        App.#listeningApps.delete(this);
        this.#signalRegistered = false;
      }

      clearActiveLogger(this.logger);
      clearGlobals(this);

      this.#state.booted = false;
      this.#state.routesLoaded = false;
      this.#state.routesPromise = null;
      this.#booting = null;
      this.#compiledHandlers.clear();
    })();

    return this.#closePromise;
  }

  /**
   * get the version of the application.
   * @returns {string} the application version
   */
  version() {
    return version();
  }
}