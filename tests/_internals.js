/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import {
  SYM_CTX_MARKER,
  getCtxState,
  ensureCtxState,
  isCtxAborted,
  isCtxOversize,
  isCtxAbortedOrOversize,
  markCtxAborted
} from '../core/http/HttpState.js';

export { setActiveApp, clearActiveApp, getActiveApp, resetPepperCache, resetEncryptionKeyCache, consumeDeferredBinder, getActiveLogger, setActiveLogger, clearActiveLogger, clearTranslationCache } from '../core/support/RuntimeRegistry.js';
export { getSocketState, getTransportState, getDebugMeta, retainUploadedFile, isRetainedUploadedFile } from '../core/support/RuntimeState.js';
export { getRouterState } from '../core/http/RouterState.js';
export { getDriverState, getModelClassState, getModelDb, setModelDb, getTableQueryState, getQueryFlags, getModelClassOps, getModelQueryState } from '../core/database/ModelState.js';
import { SYM_TABLE_QUERY_STATE, getTableQueryState as getTableQueryStateRecord } from '../core/database/ModelState.js';
import { installState } from '../core/support/StateRecord.js';

export function setTableQueryState(tq, state) {
  if (!tq || typeof tq !== 'object') throw new TypeError('setTableQueryState requires a table query object');
  const existing = getTableQueryStateRecord(tq);
  if (existing) {
    if (existing === state) return;
    for (const key of Object.keys(existing)) delete existing[key];
    if (state) Object.assign(existing, state);
    return;
  }
  if (state) installState(tq, SYM_TABLE_QUERY_STATE, state);
}
import { getModelClassOps } from '../core/database/ModelState.js';
export { getWorkerState } from '../core/queue/WorkerPool.js';
import MemoryQueueDriver, { SYM_CREATE_WORKER, SYM_SETUP_WORKER_EVENTS, SYM_SEND_JOB_TO_WORKER, SYM_HANDLE_FAILURE, SYM_DRAIN_NEXT, SYM_PENDING_RETRIES, SYM_CLOSED } from '../core/queue/drivers/MemoryQueueDriver.js';
import DatabaseQueueDriver, { SYM_RESERVE_JOB, SYM_RUN_RESERVED_JOB, SYM_HANDLE_SUCCESS, SYM_HANDLE_JOB_FAILURE, SYM_POLL, SYM_SET_IDLE_POLLS, SYM_MISSING_TABLE_WARNED, SYM_TABLE_CHECKED, SYM_IS_WORKER } from '../core/queue/drivers/DatabaseQueueDriver.js';
import { SYM_EAGER_LOAD } from '../core/database/ModelQueryBuilder.js';
import CssOptimizer, { SYM_UPDATE_FILES_WITH_CLASS_MAP } from '../core/views/CssOptimizer.js';
export { serveOps, simulateOps, tinkerOps, certOps, deployOps } from './commandStates.js';

import { buildSessionCookieOptions } from '../core/session/Session.js';
import Model from '../core/database/Model.js';
import ViewCompiler, { SYM_COMPILE_VIEW_TO_CODE } from '../core/views/ViewCompiler.js';
import { getSchedulerState as getSchedulerRecord } from '../core/queue/SchedulerState.js';
import { getSocketRouterState as getSocketRouterRecord } from '../core/socket/SocketRouterState.js';
import {
  getRequestCold,
  ensureRequestCold,
  getRequestHeader,
  getRequestCookie,
  getRequestTransport,
  isRequestCsrfEnabled,
  isRequestRouteLog,
  setRequestHeaders,
  setRequestIp,
  setRequestRouteFlags,
  setRequestCookies,
  setRequestQuery,
  initRequestJobContext,
  cloneRequestCold
} from '../core/http/RequestState.js';
import {
  isAppClosed,
  isAppDebugEnabled,
  isAppShieldEnabled,
  isAppBooted,
  isAppTrackingEnabled,
  getAppTrackingMode,
  getAppStaticAssets,
  getAppAuthResolver,
  getAppPipeline,
  ensureAppRoutesLoaded,
  ensureAppSchedulerLoaded,
  updateAppState
} from '../core/support/AppState.js';
import {
  getRouteCompiled,
  setRouteCompiled,
  getRouteViews,
  setRouteViews,
  getRouteProfile,
  setRouteProfile,
  getRouterRoutes,
  getRouterNamedRoutes
} from '../core/http/RouterState.js';

import {
  getResponseCold,
  ensureResponseCold,
  isResponseSent,
  isResponseCompleted,
  getRawResponse,
  setResponseInDispatch,
  markResponseSent,
  flushResponsePending,
  acceptsGzipEncoding
} from '../core/http/ResponseState.js';

export const getModelState = (instance) => {
  if (!instance || typeof instance !== 'object') throw new TypeError('getModelState requires a model instance');
  const ops = getModelClassOps(instance.constructor);
  if (!ops) throw new TypeError('getModelState requires an instance of a registered model class');
  return ops.instanceRecord(instance);
};
export const getSchedulerState = (scheduler) => {
  const requireRecord = () => {
    const record = getSchedulerRecord(scheduler);
    if (!record) throw new TypeError('getSchedulerState requires a Scheduler instance');
    return record;
  };
  return {
    tasks: () => requireRecord().tasks,
    timers: () => requireRecord().timers,
    started: () => requireRecord().started,
    stopped: () => requireRecord().stopped
  };
};
export const getCssOptimizerState = (optimizer) => ({
  updateFilesWithClassMap: (classMap) => {
    if (!(optimizer instanceof CssOptimizer)) throw new TypeError('updateFilesWithClassMap requires a CssOptimizer instance');
    return optimizer[SYM_UPDATE_FILES_WITH_CLASS_MAP](classMap);
  }
});
export const getSocketRouterState = (router) => {
  const requireRecord = () => {
    const record = getSocketRouterRecord(router);
    if (!record) throw new TypeError('getSocketRouterState requires a SocketRouter instance');
    return record;
  };
  return {
    clients: () => requireRecord().clients,
    events: () => requireRecord().events,
    currentMiddleware: () => requireRecord().currentMiddleware,
    setWss: (wss) => { requireRecord().wss = wss; }
  };
};
export const getMemoryDriverState = (driver) => {
  if (!(driver instanceof MemoryQueueDriver)) throw new TypeError('getMemoryDriverState requires a MemoryQueueDriver instance');
  return {
    handleFailure: (jobInfo, err, jobConfig) => driver[SYM_HANDLE_FAILURE](jobInfo, err, jobConfig),
    createWorker: () => driver[SYM_CREATE_WORKER](),
    setupWorkerEvents: (worker) => driver[SYM_SETUP_WORKER_EVENTS](worker),
    sendJobToWorker: (worker, item) => driver[SYM_SEND_JOB_TO_WORKER](worker, item),
    drainNext: () => driver[SYM_DRAIN_NEXT](),
    getPendingRetries: () => driver[SYM_PENDING_RETRIES],
    isClosed: () => driver[SYM_CLOSED]
  };
};
export const getDatabaseDriverState = (driver) => {
  if (!(driver instanceof DatabaseQueueDriver)) throw new TypeError('getDatabaseDriverState requires a DatabaseQueueDriver instance');
  return {
    reserveJob: () => driver[SYM_RESERVE_JOB](),
    runReservedJob: (jobRow, onComplete) => driver[SYM_RUN_RESERVED_JOB](jobRow, onComplete),
    handleSuccess: (jobInfo, duration) => driver[SYM_HANDLE_SUCCESS](jobInfo, duration),
    handleJobFailure: (jobInfo, err, jobConfig) => driver[SYM_HANDLE_JOB_FAILURE](jobInfo, err, jobConfig),
    poll: () => driver[SYM_POLL](),
    getMissingTableWarned: () => driver[SYM_MISSING_TABLE_WARNED],
    getTableChecked: () => driver[SYM_TABLE_CHECKED],
    getIsWorker: () => driver[SYM_IS_WORKER],
    setIdlePolls: (val) => { driver[SYM_SET_IDLE_POLLS](val); }
  };
};
export const compileViewToCodeInternal = async (compiler, viewName) => {
  if (!(compiler instanceof ViewCompiler)) throw new TypeError('compileViewToCodeInternal requires a ViewCompiler instance');
  return compiler[SYM_COMPILE_VIEW_TO_CODE](viewName);
};

export const reqBridge = {
  getCold: getRequestCold,
  ensureCold: ensureRequestCold,
  ensureBodyParsed: (req) => (req && typeof req.ensureBodyParsed === 'function' ? req.ensureBodyParsed() : Promise.resolve()),
  getHeader: getRequestHeader,
  getCookie: getRequestCookie,
  transportOf: getRequestTransport,
  isCsrfEnabled: isRequestCsrfEnabled,
  isRouteLog: isRequestRouteLog,
  setHeaders: setRequestHeaders,
  setIp: setRequestIp,
  setRouteFlags: setRequestRouteFlags,
  setResponse: (req, res) => { req.res = res; },
  cloneCold: cloneRequestCold,
  setCookies: setRequestCookies,
  setQuery: setRequestQuery,
  initJobContext: initRequestJobContext,
  resolveHeaders: (req) => req?.headers
};

export const resBridge = {
  getCold: getResponseCold,
  ensureCold: ensureResponseCold,
  isSent: isResponseSent,
  isCompleted: isResponseCompleted,
  getRawRes: getRawResponse,
  setInDispatch: setResponseInDispatch,
  markSent: markResponseSent,
  flushPending: flushResponsePending,
  acceptsGzipEncoding
};

export const routeBridge = {
  getCompiled: getRouteCompiled,
  setCompiled: setRouteCompiled,
  getViews: getRouteViews,
  setViews: setRouteViews,
  getProfileOverride: getRouteProfile,
  setProfileOverride: setRouteProfile
};

export const routerBridge = {
  getRoutes: getRouterRoutes,
  getNamedRoutes: getRouterNamedRoutes
};

export const appBridge = {
  isClosed: isAppClosed,
  isDebugEnabled: isAppDebugEnabled,
  isShieldEnabled: isAppShieldEnabled,
  isBooted: isAppBooted,
  isTrackingEnabled: isAppTrackingEnabled,
  getTrackingMode: getAppTrackingMode,
  getStaticAssets: getAppStaticAssets,
  getAuthResolver: getAppAuthResolver,
  getPipeline: getAppPipeline,
  ensureRoutesLoaded: ensureAppRoutesLoaded,
  ensureSchedulerLoaded: ensureAppSchedulerLoaded,
  setDb: (app, value) => updateAppState(app, { db: value }),
  setQueue: (app, value) => updateAppState(app, { queue: value }),
  setRouter: (app, value) => updateAppState(app, { router: value }),
  setViews: (app, value) => updateAppState(app, { views: value }),
  setErrorHandler: (app, value) => updateAppState(app, { errorHandler: value }),
  setSessionStore: (app, value) => updateAppState(app, { sessionStore: value }),
  setSocketRouter: (app, value) => updateAppState(app, { socketRouter: value }),
  setLogger: (app, value) => updateAppState(app, { logger: value })
};

export const viewCompilerBridge = {
  compileViewToCode: async (compiler, viewName) => {
    if (!(compiler instanceof ViewCompiler)) throw new TypeError('compileViewToCode requires a ViewCompiler instance');
    return compiler[SYM_COMPILE_VIEW_TO_CODE](viewName);
  }
};

export function getModelQueryOps(qb) {
  if (!qb || typeof qb !== 'object' || typeof qb[SYM_EAGER_LOAD] !== 'function') {
    throw new TypeError('getModelQueryOps requires a model query builder instance');
  }
  return {
    eagerLoad: (models) => qb[SYM_EAGER_LOAD](models)
  };
}

export const dbDriverOps = (driver) => getDatabaseDriverState(driver);
export const memoryDriverOps = (driver) => getMemoryDriverState(driver);
export const updateFilesWithClassMap = (optimizer, classMap) => {
  if (!(optimizer instanceof CssOptimizer)) throw new TypeError('updateFilesWithClassMap requires a CssOptimizer instance');
  return optimizer[SYM_UPDATE_FILES_WITH_CLASS_MAP](classMap);
};

export const ctxBridge = {
  isNativeContext: (obj) => Boolean(obj?.[SYM_CTX_MARKER]),
  isAborted: (ctx) => isCtxAborted(ctx),
  isOverSize: (ctx) => isCtxOversize(ctx),
  isAbortedOrOverSize: (ctx) => isCtxAbortedOrOversize(ctx),
  isBodyDone: (ctx) => Boolean(getCtxState(ctx)?.bodyDone),
  getBodyChunks: (ctx) => getCtxState(ctx)?.chunks ?? null,
  getBodyPromise: (ctx) => getCtxState(ctx)?.promise ?? null,
  getBodyStream: (ctx) => getCtxState(ctx)?.stream ?? null,
  setBodyStream: (ctx, stream) => { if (ctx) ensureCtxState(ctx).stream = stream; },
  getStreamHeaders: (ctx) => getCtxState(ctx)?.streamHeaders ?? null,
  markAborted: (ctx) => markCtxAborted(ctx)
};

export function getSessionOps(session) {
  if (!session || typeof session !== 'object') throw new TypeError('getSessionOps requires a session object');
  return {
    buildCookieOptions: (ttl) => buildSessionCookieOptions(session, ttl)
  };
}