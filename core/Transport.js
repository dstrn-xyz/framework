/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import HttpTransport from './transports/HttpTransport.js';
import NativeTransport from './transports/NativeTransport.js';
import { getTransportState } from './support/RuntimeState.js';

/**
 * unified transport layer
 * selects the appropriate listener based on whether a native module is available
 */
export default class Transport {
  #activeTransport;

  /**
   * @param {App} app - the application instance
   * @param {object|null} [nativeModule=null] - native transport module
   */
  constructor(app, nativeModule = null, tlsOptions = null) {
    // transport fields live in one symbol keyed record so they stay off the public property surface of the instance
    const state = getTransportState(this);
    state.app = app;
    state.nativeModule = nativeModule;
    state.tlsOptions = tlsOptions;
    this.#activeTransport = nativeModule ? new NativeTransport(this) : new HttpTransport(this);
  }

  /**
   * start listening on the given port using the appropriate transport
   * @param {number} port - port number
   * @param {string} [host] - host to bind to
   * @returns {Promise<object>} server object
   */
  async listen(port, host = null) {
    return this.#activeTransport.listen(port, host);
  }
}