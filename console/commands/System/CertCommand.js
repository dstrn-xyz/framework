/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync, spawnSync } from 'child_process';
import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';

export const SYM_CERT_OBTAIN = Symbol('certObtain');
export const SYM_CERT_STATUS = Symbol('certStatus');
export const SYM_CERT_ENSURE_LEGO = Symbol('certEnsureLego');
export const SYM_CERT_SYNC_LEGO_CERTS = Symbol('certSyncLegoCerts');
export const SYM_CERT_VALIDATE_DOMAINS = Symbol('certValidateDomains');

const LEGO_FETCH_TIMEOUT_MS = 120000;
const LEGO_MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;

export default class CertCommand extends Command {
  #ensureLegoImpl;

  [SYM_CERT_OBTAIN](opts) { return this.#obtain(opts); }
  [SYM_CERT_STATUS](opts) { return this.#status(opts); }
  [SYM_CERT_ENSURE_LEGO](targetDir) { return this.#ensureLego(targetDir); }
  [SYM_CERT_SYNC_LEGO_CERTS](certsDir, domains) { return this.#syncLegoCerts(certsDir, domains); }
  [SYM_CERT_VALIDATE_DOMAINS](domainOpt) { return this.#validateDomains(domainOpt); }

  constructor(options = {}) {
    super();
    this.#ensureLegoImpl = options.ensureLego || ((targetDir) => this.#ensureLego(targetDir));
  }
  get signature() {
    return 'cert {action : obtain|renew|status} {--domain= : domain name(s)} {--email= : acme email} {--dir= : target project directory} {--staging : use staging ca}';
  }

  get description() {
    return 'manage tls certificates';
  }

  get group() {
    return 'system';
  }

  async handle(args = []) {
    let action = this.action || null;
    let actionArgs = args;

    if (!action && args[0] && ['obtain', 'renew', 'status'].includes(args[0])) {
      action = args[0];
      actionArgs = args.slice(1);
    }

    const opts = this.#parseArgs(actionArgs);

    try {
      switch (action) {
        case 'obtain':
          return await this.#obtain(opts);
        case 'renew':
          return await this.#renew(opts);
        case 'status':
          return this.#status(opts);
        default:
          this.error(!action && args[0] ? `unknown cert action: ${args[0]}` : action ? `unknown cert action: ${action}` : 'cert action required: obtain, renew, or status');
          this.log('  usage: dstrn cert:obtain --domain=example.com --email=you@example.com');
          return 1;
      }
    } catch (err) {
      this.error(err.message);
      return 1;
    }
  }

  #parseArgs(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['staging'] });
    const opts = {
      domain: null,
      email: typeof options.email === 'string' ? options.email.trim() : null,
      staging: Boolean(options.staging),
      dir: typeof options.dir === 'string' ? options.dir.trim() : null
    };

    if (options.domain === true) {
      opts.domain = true;
    } else if (typeof options.domain === 'string') {
      const val = options.domain.trim();
      opts.domain = val.includes(',') ? val.split(',').map(d => d.trim()) : val;
    }

    return opts;
  }

  #validateDomains(domainOpt) {
    if (!domainOpt) {
      throw new Error('--domain is required');
    }
    if (domainOpt === true) {
      throw new Error('--domain requires a domain name');
    }
    const domains = Array.isArray(domainOpt) ? domainOpt : [domainOpt];
    const DOMAIN_REGEX = /^(\*\.)?[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*(\.[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*)+$/;
    for (const d of domains) {
      if (typeof d !== 'string' || !DOMAIN_REGEX.test(d)) {
        throw new Error(`invalid domain: ${d}`);
      }
    }
    return domains;
  }

  async #obtain(opts) {
    return this.#runLego('obtain', opts);
  }

  async #renew(opts) {
    return this.#runLego('renew', opts);
  }

  async #runLego(mode, opts) {
    const domains = this.#validateDomains(opts.domain);
    if (!opts.email) {
      throw new Error('--email is required');
    }

    // an explicit dir is user input relative to cwd while the omitted
    // default belongs to the configured project root
    const targetDir = this.resolveTargetDir(opts.dir);
    const certsDir = path.join(targetDir, 'storage', 'certs');
    if (mode === 'obtain') {
      this.ensureDir(certsDir);
    }

    const verb = mode === 'renew' ? 'renewing' : 'obtaining';
    this.header(`${verb} certificate for ${domains.join(', ')}`);

    const legoBin = await this.#ensureLegoImpl(targetDir);
    const legoArgs = [
      'run',
      `--email=${opts.email}`,
      '--accept-tos',
      ...domains.map(d => `--domains=${d}`),
      '--http',
      '--http.address', ':80',
      '--path', certsDir
    ];
    if (opts.staging) {
      legoArgs.push('--server=https://acme-staging-v02.api.letsencrypt.org/directory');
    }

    if (mode === 'renew') {
      legoArgs.push('--renew-days', '30');
    }

    const result = spawnSync(legoBin, legoArgs, { stdio: 'inherit' });
    if (result.status !== 0) {
      throw new Error(mode === 'renew' ? 'renewal challenge failed' : 'acme challenge failed');
    }
    this.#syncLegoCerts(certsDir, domains);
    this.completion(mode === 'renew' ? 'certificate renewed' : 'certificate obtained');
    return 0;
  }

  #syncLegoCerts(certsDir, domains) {
    const legoCertsDir = path.join(certsDir, 'certificates');
    if (!fs.existsSync(legoCertsDir) || !Array.isArray(domains) || domains.length === 0) return;
    const primary = domains[0];
    const findLegoFile = (dom, ext) => {
      const p1 = path.join(legoCertsDir, `${dom}${ext}`);
      if (fs.existsSync(p1)) return p1;
      const safe = dom.replace(/\*/g, '_');
      const p2 = path.join(legoCertsDir, `${safe}${ext}`);
      if (fs.existsSync(p2)) return p2;
      return null;
    };
    for (const domain of domains) {
      const srcCert = findLegoFile(domain, '.crt') || findLegoFile(primary, '.crt');
      const srcKey = findLegoFile(domain, '.key') || findLegoFile(primary, '.key');
      const srcIssuer = findLegoFile(domain, '.issuer.crt') || findLegoFile(primary, '.issuer.crt');

      if (srcCert && srcKey) {
        const safeDomain = domain.replace(/\*/g, '_');
        const destDir = path.join(certsDir, safeDomain);
        fs.mkdirSync(destDir, { recursive: true });
        fs.copyFileSync(srcCert, path.join(destDir, 'cert.pem'));
        fs.copyFileSync(srcKey, path.join(destDir, 'key.pem'));
        if (srcIssuer) {
          fs.copyFileSync(srcIssuer, path.join(destDir, 'ca.pem'));
        }
      }
    }
  }

  #status(opts) {
    // an explicit dir is user input relative to cwd while the omitted
    // default belongs to the configured project root
    const targetDir = this.resolveTargetDir(opts.dir);
    const certsDir = path.join(targetDir, 'storage', 'certs');
    const filterDomains = opts.domain ? new Set(this.#validateDomains(opts.domain).map(d => d.replace(/\*/g, '_'))) : null;
    this.header('tls certificate status');

    if (!fs.existsSync(certsDir)) {
      this.completion('no certificates found in storage/certs');
      return 0;
    }

    const entries = fs.readdirSync(certsDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && e.name !== 'accounts' && e.name !== 'certificates')
      .filter(e => !filterDomains || filterDomains.has(e.name));
    if (entries.length === 0) {
      this.completion('no certificates found in storage/certs');
      return 0;
    }

    let validCount = 0;
    let checkedCount = 0;
    for (const entry of entries) {
      const certFile = this.#findCert(path.join(certsDir, entry.name));
      if (!certFile) continue;

      checkedCount++;
      try {
        const certPem = fs.readFileSync(certFile, 'utf8');
        const x509 = new crypto.X509Certificate(certPem);
        const validTo = new Date(x509.validTo);
        const daysLeft = Math.floor((validTo.getTime() - Date.now()) / 86400000);
        const status = daysLeft > 30 ? 'ok' : daysLeft > 0 ? 'warn' : 'error';
        if (status === 'ok') validCount++;

        this.item(entry.name, status, { tag: `[expires: ${validTo.toISOString().slice(0, 10)}] (${daysLeft}d left)` });
        this.log(`    issuer:  ${x509.issuer}`);
        this.log(`    subject: ${x509.subject}`);
      } catch (e) {
        this.item(entry.name, 'error', { tag: `failed to parse (${e.message})` });
      }
    }

    if (checkedCount === 0) {
      this.completion('no certificates found in storage/certs');
      return 0;
    }

    this.completion(`${checkedCount} certificate${checkedCount === 1 ? '' : 's'} checked (${validCount} valid)`);
    return 0;
  }

  async #ensureLego(targetDir = projectBasePath()) {
    try {
      execFileSync(process.platform === 'win32' ? 'where' : 'which', ['lego'], { stdio: 'ignore' });
      return 'lego';
    } catch {}

    const binName = process.platform === 'win32' ? 'lego.exe' : 'lego';
    const localBin = path.join(targetDir, 'storage', '.bin', binName);
    if (fs.existsSync(localBin)) return localBin;

    const binDir = path.join(targetDir, 'storage', '.bin');
    this.ensureDir(binDir);

    const arch = process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : process.arch;
    const platform = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'windows' : 'linux';
    const version = 'v5.3.1';
    const ext = process.platform === 'win32' ? 'zip' : 'tar.gz';
    const url = `https://github.com/go-acme/lego/releases/download/${version}/lego_${version}_${platform}_${arch}.${ext}`;

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'dframework' },
        redirect: 'follow',
        signal: AbortSignal.timeout(LEGO_FETCH_TIMEOUT_MS)
      });

      if (!res.ok) {
        throw new Error(`http ${res.status}`);
      }

      const declaredLength = parseInt(res.headers?.get('content-length') || '', 10);
      if (Number.isFinite(declaredLength) && declaredLength > LEGO_MAX_DOWNLOAD_BYTES) {
        throw new Error(`lego download exceeds maximum size ${LEGO_MAX_DOWNLOAD_BYTES} bytes`);
      }

      const reader = res.body?.getReader ? res.body.getReader() : null;
      if (!reader) {
        throw new Error('lego download response has no readable body');
      }
      const chunks = [];
      let totalBytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.length;
        if (totalBytes > LEGO_MAX_DOWNLOAD_BYTES) {
          try { await reader.cancel(); } catch { }
          throw new Error(`lego download exceeds maximum size ${LEGO_MAX_DOWNLOAD_BYTES} bytes`);
        }
        chunks.push(Buffer.from(value));
      }
      const buffer = Buffer.concat(chunks);

      if (process.platform === 'win32') {
        const tempZip = path.join(binDir, 'lego.zip');
        fs.writeFileSync(tempZip, buffer);
        try {
          execFileSync('tar', ['-xf', tempZip, '-C', binDir, 'lego.exe'], { stdio: ['ignore', 'inherit', 'inherit'] });
        } finally {
          try { fs.unlinkSync(tempZip); } catch {}
        }
      } else {
        execFileSync('tar', ['-xzf', '-', '-C', binDir, 'lego'], { input: buffer, stdio: ['pipe', 'inherit', 'inherit'] });
        fs.chmodSync(localBin, 0o755);
      }
      this.item('acme client', 'ok', { tag: '[downloaded]' });
      return localBin;
    } catch (err) {
      throw new Error(`failed to download: ${err.message}`);
    }
  }

  #findCert(dir) {
    for (const name of ['cert.pem', 'fullchain.pem', 'certificate.crt']) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) return p;
    }
    const dirName = path.basename(dir);
    const legoCert = path.join(dir, `${dirName}.crt`);
    if (fs.existsSync(legoCert)) return legoCert;
    return null;
  }
}