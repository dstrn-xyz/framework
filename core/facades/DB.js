/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';
import app from './app.js';
import { makeFacadeProxy } from '../support/RuntimeRegistry.js';

/**
 * database facade over the active app database connection
 * every property delegates bound to the database instance, access before initialization throws
 */
export const DB = makeFacadeProxy({
  resolve: () => app()?.db || null,
  onMissing: (prop) => {
    if (prop === 'then' || typeof prop === 'symbol') {
      return undefined;
    }
    throw new DiagnosticError(
      'DB facade used before app initialization',
      {
        for: 'context',
        received: 'no app.db available',
        expected: 'a running app instance with database initialized',
      }
    );
  }
});

export default DB;
