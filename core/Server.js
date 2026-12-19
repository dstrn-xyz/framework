/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Transport from './Transport.js';
import DiagnosticError from './diagnostics/DiagnosticError.js';
import TlsResolver from './http/TlsResolver.js';
import Config from './support/Config.js';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

/**
 * handles transport selection, listening, and lifecycle
 * encapsulates the logic for starting/stopping the http server
 */
export default class Server {
  /**
   * load the native transport module
   * @param {object} [logger=null] logger for transport status messages
   * @returns {object|null} native module or null if unavailable
   */
  static #getNativeModule(logger = null, strict = false) {
    const require = createRequire(import.meta.url);
    const __dirname = path.dirname(fileURLToPath(import.meta.url));

    const platform = process.platform;
    const arch = process.arch;
    const modules = process.versions.modules;

    // the binary name pins platform arch and node abi so a mismatched addon is usually never selected and any load failure falls back to http unless app.transport requires native
    const dfwName = `dfws_${platform}_${arch}_${modules}.node`;
    const dfwDir = path.join(__dirname, '..', 'dfws');
    const dfwPath = path.join(dfwDir, dfwName);

    const failUnusable = (reason, detail) => {
      if (strict) {
        throw new DiagnosticError(`native transport required by app.transport but addon is unusable: ${reason}`, {
          for: 'app.transport',
          received: detail,
          expected: `${dfwName} loading with App and SSLApp exports for this platform, arch and node abi`,
          tip: 'run npm install to fetch the matching native binary or set app.transport to http'
        });
      }
      logger?.warn?.(`[native] ${reason}: ${detail}; falling back to http transport`);
      return null;
    };

    if (!fs.existsSync(dfwPath)) {
      return failUnusable(`missing native addon ${dfwName} in ${dfwDir}`, dfwPath);
    }

    let mod;
    try {
      mod = require(dfwPath);
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      const isAbiMismatch = /different Node\.js version|NODE_MODULE_VERSION|compiled against/.test(message);
      const reason = isAbiMismatch
        ? `native addon ${dfwName} was compiled for a different node abi`
        : `failed to load native addon ${dfwName} (dlopen)`;
      return failUnusable(reason, message);
    }

    const appConstructor = mod?.App || mod?.default?.App;
    const sslAppConstructor = mod?.SSLApp || mod?.default?.SSLApp;
    if (typeof appConstructor !== 'function' || typeof sslAppConstructor !== 'function') {
      return failUnusable(`native addon ${dfwName} does not export expected App and SSLApp constructors`, dfwPath);
    }

    const addonVersion = mod?.version ?? mod?.VERSION ?? mod?.default?.version ?? mod?.default?.VERSION;
    if (addonVersion !== undefined && addonVersion !== null) {
      logger?.debug?.(`[native] addon ${dfwName} version ${addonVersion}`);
    }
    return mod;
  }
  #explicitPort;
  #server;
  #transport;
  #tlsOptions;
  #listenPromise;
  #closePromise;

  /**
   * @param {App} app - the application instance
   * @param {object} [options] - server options
   * @param {number} [options.port] - port to listen on
   * @param {string} [options.host] - host to bind to
   * @param {object} [options.logger] - logger instance
   */
  constructor(app, options = {}) {
    this.app = app;
    this.#explicitPort = options.port !== undefined && options.port !== null;
    this.port = this.#explicitPort ? options.port : Config.get('app.port', 8250);
    this.host = options.host !== undefined && options.host !== null ? options.host : Config.get('app.host', null);
    this.logger = options.logger || app.logger;
    this.#server = null;
    this.#transport = null;
    this.#tlsOptions = null;
    this.#listenPromise = null;
    this.#closePromise = null;
  }

  /**
   * start the server
   * @returns {Promise<object>} server instance with address() method
   */
  async listen() {
    if (this.#closePromise) {
      await this.#closePromise;
      return this.listen();
    }
    if (this.#server) return this.#server;
    if (this.#listenPromise) return this.#listenPromise;
    const promise = this.#doListen().then((server) => {
      this.#server = server;
      return server;
    });
    this.#listenPromise = promise;
    promise.catch(() => {
      if (this.#listenPromise === promise) this.#listenPromise = null;
    });
    return promise;
  }

  async #doListen() {
    const transportConfig = Config.get('app.transport');
    const useNativeConfig = transportConfig !== 'http';
    const strictNative = transportConfig === 'native';
    const nativeModule = useNativeConfig ? Server.#getNativeModule(this.logger, strictNative) : null;
    const useNative = nativeModule !== null;
    if (!useNative) {
      if (!useNativeConfig) {
        this.logger?.debug?.('[transport] native transport disabled by app.transport config; running on node http transport');
      } else if (this.logger?.warn) {
        this.logger.warn('[transport] running on node http fallback transport (native dfws addon unavailable)');
      } else {
        console.warn('[transport] running on node http fallback transport (native dfws addon unavailable)');
      }
    }

    this.#tlsOptions = TlsResolver.resolve(this.logger);
    if (!this.#tlsOptions && (Config.get('tls.cert') || Config.get('tls.key'))) {
      throw new DiagnosticError('explicit tls configuration is incomplete or configured cert/key files are missing', {
        for: 'tls',
        received: 'cert and key must both be configured and exist on disk',
        expected: 'valid tls.cert and tls.key files',
        tip: 'configure both tls.cert and tls.key with existing files or remove the tls config'
      });
    }

    // https inference only overrides a port still sitting on the default 8250 even when that value was configured deliberately
    if (this.#tlsOptions && !this.#explicitPort && (!Config.has('app.port') || Number(Config.get('app.port')) === 8250)) {
      const appUrl = Config.get('app.url', '');
      if (appUrl.startsWith('https://')) {
        let resolvedPort = 443;
        try {
          const parsedPort = new URL(appUrl).port;
          if (parsedPort) resolvedPort = Number(parsedPort);
        } catch {}
        this.port = resolvedPort;
      }
    }

    const appUrl = Config.get('app.url');
    const env = this.app?.env || Config.get('app.env');
    if (!appUrl && env !== 'local') {
      this.logger?.warn?.('[socket] APP_URL is unset in production; all external websocket connections will be blocked');
    }

    this.#transport = new Transport(this.app, useNative ? nativeModule : null, this.#tlsOptions);

    try {
      return await this.#transport.listen(this.port, this.host);
    } catch (err) {
      this.#transport = null;
      throw err;
    }
  }

  /**
   * close the server
   * @returns {Promise<void>}
   */
  async close() {
    if (this.#closePromise) return this.#closePromise;
    const promise = (async () => {
      if (this.#listenPromise) {
        try {
          await this.#listenPromise;
        } catch {}
      }
      // close errors are logged before references are dropped so callers can see why a listener stayed open
      if (this.#server) {
        if (typeof this.#server.close === 'function') {
          try {
            const closeResult = this.#server.close();
            if (closeResult instanceof Promise) {
              await closeResult;
            }
          } catch (err) {
            const message = err && err.message ? err.message : String(err);
            if (this.logger?.error) {
              this.logger.error(`[server] close failed: ${message}`);
            } else if (this.logger?.warn) {
              this.logger.warn(`[server] close failed: ${message}`);
            }
          }
        }
        this.#server = null;
      }
      this.#transport = null;
      this.#listenPromise = null;
    })();
    this.#closePromise = promise;
    try {
      await promise;
    } finally {
      if (this.#closePromise === promise) this.#closePromise = null;
    }
  }
}