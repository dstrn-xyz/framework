/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import http from 'http';
import https from 'https';
import tls from 'tls';
import fs from 'fs';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Config from '../support/Config.js';
import { resolveRedirectHost } from './TransportCommon.js';
import { getTransportState } from '../support/RuntimeState.js';

export default class HttpTransport {
  #transport;
  #app;

  constructor(transport) {
    this.#transport = transport;
    this.#app = getTransportState(transport).app;
  }

  async listen(port, host = null) {
    let server;
    const transportState = getTransportState(this.#transport);
    const tlsOptions = transportState.tlsOptions;

    if (tlsOptions) {
      const tlsCert = fs.readFileSync(tlsOptions.primary.cert);
      const tlsKey = fs.readFileSync(tlsOptions.primary.key);
      const httpsOpts = { cert: tlsCert, key: tlsKey };
      if (tlsOptions.primary.ca) {
        httpsOpts.ca = fs.readFileSync(tlsOptions.primary.ca);
      }
      const additionals = Array.isArray(tlsOptions.additional) ? tlsOptions.additional : [];
      if (additionals.length > 0) {
        const secureContexts = new Map();
        for (const item of additionals) {
          if (item.domain && item.cert && item.key) {
            const ctxOpts = {
              cert: fs.readFileSync(item.cert),
              key: fs.readFileSync(item.key)
            };
            if (item.ca) ctxOpts.ca = fs.readFileSync(item.ca);
            secureContexts.set(item.domain.toLowerCase(), tls.createSecureContext(ctxOpts));
          }
        }
        if (secureContexts.size > 0) {
          httpsOpts.SNICallback = (serverName, cb) => {
            const lower = serverName ? serverName.toLowerCase() : '';
            let ctx = secureContexts.get(lower);
            if (!ctx) {
              // wildcard contexts match exactly one subdomain label, deeper names fall back to the primary context
              for (const [dom, c] of secureContexts) {
                if (dom.startsWith('*.') && lower.endsWith(dom.slice(1))) {
                  const prefix = lower.slice(0, -dom.slice(1).length);
                  if (prefix && !prefix.includes('.')) {
                    ctx = c;
                    break;
                  }
                }
              }
            }
            cb(null, ctx || undefined);
          };
        }
      }
      server = https.createServer(httpsOpts, this.#app.handler());
    } else {
      server = http.createServer(this.#app.handler());
    }

    await this.#app.socketRouter.boot(server);

    return new Promise((resolve, reject) => {
      const onError = (err) => {
        reject(new DiagnosticError(`http server failed to listen on port ${port}: ${err.message}`, {
          for: 'transport',
          expected: `available port ${port}`,
          tip: 'check if another process is using this port'
        }));
      };
      server.once('error', onError);

      const onListen = () => {
        server.removeListener('error', onError);
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr?.port ? addr.port : port;
        if (tlsOptions && tlsOptions.redirect) {
          this.#startHttpRedirect(actualPort);
        }
        let closed = false;
        const close = () => new Promise((resolveClose) => {
          if (closed) return resolveClose();
          closed = true;
          if (transportState.redirectServer) {
            try { transportState.redirectServer.close(); } catch { }
          }
          // open keep alive sockets are destroyed first so close settles without waiting on idle connections
          if (typeof server.closeAllConnections === 'function') {
            try { server.closeAllConnections(); } catch { }
          }
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolveClose();
          };
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            if (this.#app?.logger?.error) {
              this.#app.logger.error('[transport] http server close timed out; continuing shutdown');
            }
            resolveClose();
          }, 5000);
          try {
            server.close(() => finish());
          } catch {
            finish();
          }
        });
        if (typeof this.#app.registerCleanup === 'function') {
          this.#app.registerCleanup(close);
        }
        resolve({
          listen: () => { },
          close,
          address: () => server.address()
        });
      };

      if (host) {
        server.listen(port, host, onListen);
      } else {
        server.listen(port, onListen);
      }
    });
  }

  #startHttpRedirect(httpsPort) {
    const redirectServer = http.createServer((req, res) => {
      try {
        const host = resolveRedirectHost(req.headers.host, Config.get('app.url'));
        const cleanUrl = (req.url || '/').replace(/[\r\n]/g, '');
        const location = `https://${host}${httpsPort !== 443 ? ':' + httpsPort : ''}${cleanUrl}`;
        res.writeHead(301, { 'location': location });
        res.end();
      } catch {
        try {
          res.writeHead(400);
          res.end();
        } catch {}
      }
    });
    redirectServer.on('error', (err) => {
      if (this.#app?.logger?.warn) {
        this.#app.logger.warn(`[tls] redirect server error on port 80: ${err.message}`);
      }
    });
    try {
      redirectServer.listen(80);
      getTransportState(this.#transport).redirectServer = redirectServer;
      this.#app.registerCleanup(() => {
        try { redirectServer.close(); } catch { }
      });
    } catch (err) {
      if (this.#app?.logger?.warn) {
        this.#app.logger.warn(`[tls] redirect server failed to listen on port 80: ${err.message}`);
      }
    }
  }
}