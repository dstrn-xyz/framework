/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import Config from '../support/Config.js';
import { projectBasePath } from '../support/BasePath.js';

export default class TlsResolver {
  static resolve(logger = null) {
    const explicitCert = Config.get('tls.cert');
    const explicitKey = Config.get('tls.key');

    if (explicitCert && explicitKey) {
      return TlsResolver.#resolveExplicit(explicitCert, explicitKey, logger);
    }

    if (explicitCert && !explicitKey) {
      logger?.error?.('[tls] tls.cert is configured but tls.key is missing');
      return null;
    }
    if (!explicitCert && explicitKey) {
      logger?.error?.('[tls] tls.key is configured but tls.cert is missing');
      return null;
    }

    return TlsResolver.#resolveConvention(logger);
  }

  static #resolveExplicit(certPath, keyPath, logger) {
    const base = projectBasePath();
    const resolvedCert = path.resolve(base, certPath);
    const resolvedKey = path.resolve(base, keyPath);

    if (!fs.existsSync(resolvedCert)) {
      logger?.error?.(`[tls] cert file not found: ${resolvedCert}`);
      return null;
    }
    if (!fs.existsSync(resolvedKey)) {
      logger?.error?.(`[tls] key file not found: ${resolvedKey}`);
      return null;
    }

    const caPath = Config.get('tls.ca');
    const resolvedCa = caPath ? path.resolve(base, caPath) : null;
    if (resolvedCa && !fs.existsSync(resolvedCa)) {
      logger?.error?.(`[tls] ca file not found: ${resolvedCa}`);
      return null;
    }

    const domain = TlsResolver.#extractDomain();
    return {
      primary: { domain, cert: resolvedCert, key: resolvedKey, ca: resolvedCa },
      additional: [],
      redirect: Config.get('tls.redirect', true)
    };
  }

  static #resolveConvention(logger) {
    const certsDir = path.join(projectBasePath(), 'storage', 'certs');
    if (!fs.existsSync(certsDir)) {
      TlsResolver.#warnIfHttps(logger);
      return null;
    }

    let entries;
    try {
      entries = fs.readdirSync(certsDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'accounts' && e.name !== 'certificates');
    } catch {
      return null;
    }

    if (entries.length === 0) {
      TlsResolver.#warnIfHttps(logger);
      return null;
    }

    const domains = [];
    for (const entry of entries) {
      const domainDir = path.join(certsDir, entry.name);
      const certFile = TlsResolver.#findCertFile(domainDir);
      const keyFile = TlsResolver.#findKeyFile(domainDir);

      if (!certFile || !keyFile) {
        logger?.warn?.(`[tls] skipping ${entry.name}: missing cert or key file`);
        continue;
      }

      const domainName = entry.name.startsWith('_.') ? '*' + entry.name.slice(1) : entry.name;
      domains.push({
        domain: domainName,
        cert: certFile,
        key: keyFile,
        ca: TlsResolver.#findCaFile(domainDir)
      });
    }

    if (domains.length === 0) {
      TlsResolver.#warnIfHttps(logger);
      return null;
    }

    const primaryDomain = TlsResolver.#extractDomain();
    let primaryIdx = domains.findIndex(d => Boolean(primaryDomain && d.domain === primaryDomain));
    if (primaryIdx === -1) {
      primaryIdx = domains.findIndex(d => {
        if (!primaryDomain || !d.domain?.startsWith('*.')) return false;
        const root = d.domain.slice(2);
        if (!primaryDomain.endsWith('.' + root)) return false;
        const prefix = primaryDomain.slice(0, -(root.length + 1));
        return prefix.length > 0 && !prefix.includes('.');
      });
    }
    if (primaryIdx === -1) primaryIdx = 0;

    const primary = domains[primaryIdx];
    const additional = domains.filter((_, i) => i !== primaryIdx);

    return {
      primary,
      additional,
      redirect: Config.get('tls.redirect', true)
    };
  }

  static #findCertFile(dir) {
    const candidates = ['fullchain.pem', 'cert.pem', 'certificate.crt'];
    for (const name of candidates) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) return p;
    }
    const dirName = path.basename(dir);
    const legoCert = path.join(dir, `${dirName}.crt`);
    if (fs.existsSync(legoCert)) return legoCert;
    return null;
  }

  static #findKeyFile(dir) {
    const candidates = ['key.pem', 'privkey.pem', 'private.key'];
    for (const name of candidates) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) return p;
    }
    const dirName = path.basename(dir);
    const legoKey = path.join(dir, `${dirName}.key`);
    if (fs.existsSync(legoKey)) return legoKey;
    return null;
  }

  static #findCaFile(dir) {
    const candidates = ['ca.pem', 'chain.pem', 'issuer.crt'];
    for (const name of candidates) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  static #extractDomain() {
    const appUrl = Config.get('app.url');
    if (!appUrl) return null;
    try {
      return new URL(appUrl).hostname;
    } catch {
      return null;
    }
  }

  static #warnIfHttps(logger) {
    const env = Config.get('app.env', 'production');
    if (env !== 'production') return;

    const appUrl = Config.get('app.url', '');
    if (appUrl.startsWith('https://')) {
      logger?.warn?.('[tls] APP_URL uses https but no certificates found in storage/certs/');
    }
  }
}