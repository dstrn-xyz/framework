/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { getLogger } from '../support/LoggerAccess.js';

// explicit frozen whitelist instead of the proxy factory so only these logger methods are exposed
export const Log = Object.freeze({
  /**
   * write a debug log entry to the active logger
   * @param {*} args - message and context arguments forwarded to the logger
   */
  debug: (...args) => getLogger().debug(...args),
  /**
   * write an info log entry to the active logger
   * @param {*} args - message and context arguments forwarded to the logger
   */
  info: (...args) => getLogger().info(...args),
  /**
   * write a warning log entry to the active logger
   * @param {*} args - message and context arguments forwarded to the logger
   */
  warn: (...args) => getLogger().warn(...args),
  /**
   * write an error log entry to the active logger
   * @param {*} args - message and context arguments forwarded to the logger
   */
  error: (...args) => getLogger().error(...args),
  /**
   * print rows as a table through the active logger
   * @param {Array} rows - rows to print
   * @param {string} [title=''] - optional table title
   */
  table: (rows, title = '') => getLogger().table(rows, title),
});

export default Log;