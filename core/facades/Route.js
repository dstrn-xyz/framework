/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';
import app from './app.js';
import { makeFacadeProxy, SYM_FACADE_MISS } from '../support/RuntimeRegistry.js';

let _activeRouter = null;

function resolveRouter() {
  return _activeRouter || app('router') || null;
}

/**
 * router facade over the active app router, with a settable router property overriding the app router
 * every other property delegates bound to the resolved router, access before initialization throws
 */
export const Route = makeFacadeProxy({
  resolve: resolveRouter,
  specialGet: (prop) => {
    if (prop === 'router') return resolveRouter();
    return SYM_FACADE_MISS;
  },
  specialHas: (prop) => prop === 'router',
  onMissing: (prop) => {
    if (prop === 'then' || typeof prop === 'symbol') {
      return undefined;
    }
    throw new DiagnosticError(
      `Route.${String(prop)} called before app initialization`,
      {
        for: 'context',
        received: 'no router attached',
        expected: 'a running app instance with the router attached',
      }
    );
  },
  setProp: (target, prop, value) => {
    if (prop === 'router') {
      _activeRouter = value || null;
      return true;
    }
    const router = resolveRouter();
    if (router) {
      router[prop] = value;
      return true;
    }
    target[prop] = value;
    return true;
  },
  deleteProp: (target, prop) => {
    if (prop === 'router') {
      _activeRouter = null;
      return true;
    }
    const router = resolveRouter();
    if (router) {
      return delete router[prop];
    }
    return delete target[prop];
  }
});

export default Route;
