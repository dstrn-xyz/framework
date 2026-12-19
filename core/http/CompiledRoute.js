/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from './RequestContext.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { getResponseCold } from './ResponseState.js';

/**
 * execute a precompiled route handler and settle its sync or async mode
 * @param {Function} compiled - compiled route handler
 * @param {import('./Request.js').default} req
 * @param {import('./Response.js').default} res
 * @param {import('../App.js').default|null} app
 * @param {object} router
 * @returns {*} handler result
 */
export function runCompiledRoute(compiled, req, res, app, router) {
  if (compiled.isAsync === false) {
    // sync branch uses the module slot only so the fast path pays no async local storage cost
    // the generated sync wrapper marks handler-origin promises in response cold state, finalize origin promises stay unmarked so framework finalize work keeps the original promote or cold view behavior below
    // bodies compiled before marking existed have no mark call and therefore take the finalize origin path, which matches their original behavior
    const result = RequestContext.runSync(req, compiled, req, res, app, router);
    if (result && typeof result.then === 'function') {
      const cold = getResponseCold(res);
      if (cold?.syncHandlerPromise) {
        result.then(undefined, (err) => {
          try {
            const logger = app?.logger || router?.logger || null;
            if (logger && typeof logger.error === 'function') logger.error(`sync-classified compiled route handler promise rejected after diagnostic error: ${err?.message || err}`);
            else if (logger && typeof logger.warn === 'function') logger.warn(`sync-classified compiled route handler promise rejected after diagnostic error: ${err?.message || err}`);
          } catch { }
        });
        throw new DiagnosticError(
          'sync-classified compiled route handler returned a promise and cannot run on the sync path, declare the handler async',
          { tip: 'declare the handler async so it runs on the async path' }
        );
      }
      if (!cold?.coldViewRender) compiled.isAsync = true;
      return result;
    }
    return result;
  }

  const result = RequestContext.run(req, () => compiled(req, res, app, router));
  if (result && typeof result.then === 'function') compiled.isAsync = true;
  else if (compiled.isAsync === undefined) compiled.isAsync = false;
  return result;
}
