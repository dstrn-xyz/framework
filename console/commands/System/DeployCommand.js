/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import Command from '../../Command.js';
import Config from '../../../core/support/Config.js';
import { ensureAppKey } from '../../KeyHelper.js';
import CertCommand, { SYM_CERT_OBTAIN } from './CertCommand.js';

export const SYM_DEPLOY_PARSE_ARGS = Symbol('deployParseArgs');
export const SYM_DEPLOY_MERGE_CADDYFILE = Symbol('deployMergeCaddyfile');
export const SYM_DEPLOY_SANITIZE_USER = Symbol('deploySanitizeUser');
export const SYM_DEPLOY_GENERATE_DIRECT_SERVICE = Symbol('deployGenerateDirectService');
export const SYM_DEPLOY_RESOLVE_CLI_PATH = Symbol('deployResolveCliPath');

export default class DeployCommand extends Command {
  [SYM_DEPLOY_PARSE_ARGS](args) { return this.#parseArgs(args); }
  [SYM_DEPLOY_MERGE_CADDYFILE](caddyPath, serviceName, newConfig) { return this.#mergeCaddyfile(caddyPath, serviceName, newConfig); }
  [SYM_DEPLOY_SANITIZE_USER](user) { return this.#sanitizeUser(user); }
  [SYM_DEPLOY_GENERATE_DIRECT_SERVICE](opts) { return this.#generateDirectService(opts); }
  [SYM_DEPLOY_RESOLVE_CLI_PATH](targetDir, safeTarget) { return this.#resolveCliPath(targetDir, safeTarget); }
  get signature() {
    return 'deploy {--domain= : target domain(s), comma separated} {--port= : app port} {--user= : system user} {--dir= : working directory} {--email= : acme account email} {--proxy : caddy reverse proxy mode} {--edge : direct with cloudflare guidance} {--dry-run : preview only} {--install : write to system paths}';
  }

  get description() {
    return 'generate production deployment configurations';
  }

  get group() {
    return 'system';
  }

  async handle(args = []) {
    let opts;
    try {
      opts = this.#parseArgs(args);
    } catch (err) {
      this.error(err.message);
      return 1;
    }

    // an explicit dir is user input relative to cwd while the omitted
    // default belongs to the configured project root
    const targetDir = this.resolveTargetDir(opts.dir);

    if (!fs.existsSync(targetDir)) {
      this.error(`directory ${targetDir} does not exist`);
      return 1;
    }

    if (!opts.dryRun) {
      const keyResult = ensureAppKey(targetDir);
      if (keyResult.generated) {
        this.info(`generated missing APP_KEY in ${path.join(targetDir, '.env')}`);
      }
    }

    if (opts.proxy) {
      return this.#deployProxy(opts, targetDir);
    }
    if (opts.edge) {
      return this.#deployEdge(opts, targetDir);
    }
    return this.#deployDirect(opts, targetDir);
  }

  #parseArgs(args = []) {
    const { options } = this.parseCommandArguments(args, {
      booleans: ['dry-run', 'install', 'proxy', 'edge']
    });
    const opts = {
      domain: null,
      port: null,
      user: null,
      dir: null,
      email: null,
      proxy: Boolean(options.proxy),
      edge: Boolean(options.edge),
      dryRun: Boolean(options['dry-run']),
      install: Boolean(options.install)
    };

    if (options.user === true) throw new Error('--user requires a username');
    if (typeof options.user === 'string') opts.user = options.user.trim();

    if (options.dir === true) throw new Error('--dir requires a directory path');
    if (typeof options.dir === 'string') opts.dir = options.dir.trim();

    if (options.email === true) throw new Error('--email requires an email address');
    if (typeof options.email === 'string') opts.email = options.email.trim();

    if (options.domain === true) throw new Error('--domain requires a domain name');
    if (typeof options.domain === 'string') {
      const val = options.domain.trim();
      opts.domain = val.includes(',') ? val.split(',').map(d => d.trim()) : val;
    }

    if (options.port === true) throw new Error('--port requires a port number');
    if (typeof options.port === 'string') {
      const raw = options.port.trim();
      const parsed = parseInt(raw, 10);
      if (!/^\d+$/.test(raw) || isNaN(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`invalid port "${raw}": must be a valid integer between 1 and 65535`);
      }
      opts.port = parsed;
    }

    return opts;
  }

  async #deployDirect(opts, targetDir) {
    const appName = this.#sanitizeAppName(path.basename(targetDir));
    const serviceName = `dframework-${appName}`;
    const domains = this.#resolveDomains(opts, targetDir);
    const user = opts.user || (process.env.USER || 'ubuntu');
    const email = opts.email || this.#resolveEmailFromEnv(targetDir);

    if (domains.length === 0) {
      this.error('no domain specified (use --domain= or set APP_URL in .env)');
      return 1;
    }

    const certsBase = path.join(targetDir, 'storage', 'certs');
    if (!opts.dryRun) this.ensureDir(certsBase);

    const missingCerts = domains.filter(d => !this.#hasCert(path.join(certsBase, d)));

    if (missingCerts.length > 0 && !opts.dryRun) {
      if (!email) {
        this.warn('missing email for certificate provisioning (--email=you@example.com)');
      } else {
        this.info(`obtaining certificates for: ${missingCerts.join(', ')}`);
        try {
          const certCmd = new CertCommand();
          await certCmd[SYM_CERT_OBTAIN]({ domain: missingCerts, email, dir: targetDir });
        } catch (e) {
          this.warn(`certificate provisioning skipped or failed: ${e.message}`);
        }
      }
    }

    const systemdConfig = this.#generateDirectService({
      appName,
      user,
      targetDir,
      nodeBin: process.execPath
    });

    const renewTimer = this.#generateRenewalTimer(serviceName);
    const renewService = this.#generateRenewalService({
      serviceName,
      targetDir,
      nodeBin: process.execPath,
      domains,
      email: email || 'admin@example.com'
    });

    return this.#writeDeployFiles({
      targetDir,
      serviceName,
      files: {
        [`${serviceName}.service`]: systemdConfig,
        [`${serviceName}-renew.timer`]: renewTimer,
        [`${serviceName}-renew.service`]: renewService
      },
      isDryRun: opts.dryRun,
      install: opts.install
    });
  }

  async #deployProxy(opts, targetDir) {
    const appName = this.#sanitizeAppName(path.basename(targetDir));
    const serviceName = `dframework-${appName}`;
    const domains = this.#resolveDomains(opts, targetDir);
    const port = opts.port || Config.get('app.port', 8250);
    const user = opts.user || (process.env.USER || 'ubuntu');

    if (domains.length === 0) {
      domains.push('api.example.com');
    }

    const caddyConfig = domains.map(d => `${d} {\n    reverse_proxy 127.0.0.1:${port}\n}`).join('\n\n') + '\n';
    const systemdConfig = this.#generateProxyService({
      appName,
      user,
      targetDir,
      nodeBin: process.execPath
    });

    return this.#writeDeployFiles({
      targetDir,
      serviceName,
      files: {
        'Caddyfile': caddyConfig,
        [`${serviceName}.service`]: systemdConfig
      },
      isDryRun: opts.dryRun,
      install: opts.install,
      postInstall: [
        'sudo systemctl reload caddy'
      ]
    });
  }

  async #deployEdge(opts, targetDir) {
    const appName = this.#sanitizeAppName(path.basename(targetDir));
    const serviceName = `dframework-${appName}`;
    const domains = this.#resolveDomains(opts, targetDir);
    const port = opts.port || Config.get('app.port', 8250);
    const user = opts.user || (process.env.USER || 'ubuntu');

    const systemdConfig = this.#generateProxyService({
      appName,
      user,
      targetDir,
      nodeBin: process.execPath
    });

    const code = this.#writeDeployFiles({
      targetDir,
      serviceName,
      files: {
        [`${serviceName}.service`]: systemdConfig
      },
      isDryRun: opts.dryRun,
      install: opts.install
    });

    if (code === 0) {
      this.log('cloudflare configuration:');
      this.log('  - add dns A record for each domain pointing to your server ip');
      this.log('  - set ssl/tls mode to "full" in cloudflare dashboard');
      this.log(`  - ensure your app listens on port ${port}`);
      this.log(`  - restrict port ${port} access to cloudflare ip ranges only via firewall`);
    }
    return code;
  }

  #resolveDomains(opts, targetDir) {
    if (opts.domain) {
      return Array.isArray(opts.domain) ? opts.domain : [opts.domain];
    }
    const envDomain = this.#resolveDomainFromEnv(targetDir);
    return envDomain ? [envDomain] : [];
  }

  #resolveDomainFromEnv(targetDir) {
    const envPath = path.join(targetDir, '.env');
    if (!fs.existsSync(envPath)) return null;

    const content = fs.readFileSync(envPath, 'utf8');
    const match = content.match(/^APP_URL[ \t]*=[ \t]*(\S+)/m);
    if (!match || !match[1]) return null;

    try {
      const parsedUrl = new URL(match[1]);
      return parsedUrl.hostname || null;
    } catch {
      return null;
    }
  }

  #resolveEmailFromEnv(targetDir) {
    const envPath = path.join(targetDir, '.env');
    if (!fs.existsSync(envPath)) return null;

    const content = fs.readFileSync(envPath, 'utf8');
    const match = content.match(/^ACME_EMAIL[ \t]*=[ \t]*(\S+)/m);
    return match && match[1] ? match[1] : null;
  }

  #sanitizeAppName(name) {
    if (!name) return 'app';
    return name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'app';
  }

  #sanitizeUser(user) {
    if (!user) return 'ubuntu';
    const cleaned = String(user).replace(/[^a-zA-Z0-9_$-]/g, '');
    return cleaned || 'ubuntu';
  }

  #sanitizePath(p) {
    if (!p) return '';
    return String(p).replace(/[\r\n]/g, '').trim();
  }

  #hasCert(domainDir) {
    if (!fs.existsSync(domainDir)) return false;
    const files = fs.readdirSync(domainDir);
    const hasCert = files.some(f => /\.(pem|crt)$/.test(f));
    const hasKey = files.some(f => /\.key$/.test(f) || f === 'privkey.pem' || f === 'key.pem');
    return hasCert && hasKey;
  }

  #resolveCliPath(targetDir, safeTarget) {
    const aliased = path.join(targetDir, 'node_modules', 'dframework', 'bin', 'cli.js');
    if (fs.existsSync(aliased)) {
      return path.join(safeTarget, 'node_modules', 'dframework', 'bin', 'cli.js');
    }

    const scoped = path.join(targetDir, 'node_modules', '@dstrn', 'framework', 'bin', 'cli.js');
    if (fs.existsSync(scoped)) {
      return path.join(safeTarget, 'node_modules', '@dstrn', 'framework', 'bin', 'cli.js');
    }

    try {
      const pkgPath = path.join(targetDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const deps = pkg.dependencies || {};
        if (deps['@dstrn/framework']) {
          return path.join(safeTarget, 'node_modules', '@dstrn', 'framework', 'bin', 'cli.js');
        }
      }
    } catch {}

    return path.join(safeTarget, 'node_modules', 'dframework', 'bin', 'cli.js');
  }

  #generateDirectService({ appName, user, targetDir, nodeBin }) {
    const safeApp = this.#sanitizeAppName(appName);
    const safeUser = this.#sanitizeUser(user);
    const safeTarget = this.#sanitizePath(targetDir);
    const safeNode = this.#sanitizePath(nodeBin);
    const cliPath = this.#resolveCliPath(targetDir, safeTarget);
    return `[Unit]
Description=${safeApp} application server
After=network.target

[Service]
Type=simple
User=${safeUser}
WorkingDirectory=${safeTarget}
ExecStart=${safeNode} ${cliPath} serve
Restart=always
RestartSec=3
Environment=NODE_ENV=production
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
`;
  }

  #generateProxyService({ appName, user, targetDir, nodeBin }) {
    const safeApp = this.#sanitizeAppName(appName);
    const safeUser = this.#sanitizeUser(user);
    const safeTarget = this.#sanitizePath(targetDir);
    const safeNode = this.#sanitizePath(nodeBin);
    const cliPath = this.#resolveCliPath(targetDir, safeTarget);
    return `[Unit]
Description=${safeApp} application server
After=network.target

[Service]
Type=simple
User=${safeUser}
WorkingDirectory=${safeTarget}
ExecStart=${safeNode} ${cliPath} serve
Restart=always
RestartSec=3
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
`;
  }

  #generateRenewalTimer(serviceName) {
    const safeName = this.#sanitizeAppName(serviceName);
    return `[Unit]
Description=certificate renewal timer for ${safeName}

[Timer]
OnCalendar=weekly
RandomizedDelaySec=3600
Persistent=true

[Install]
WantedBy=timers.target
`;
  }

  #generateRenewalService({ serviceName, targetDir, nodeBin, domains, email }) {
    const safeName = this.#sanitizeAppName(serviceName);
    const safeTarget = this.#sanitizePath(targetDir);
    const safeNode = this.#sanitizePath(nodeBin);
    const cliPath = this.#resolveCliPath(targetDir, safeTarget);
    const safeDomains = (domains || []).map(d => String(d).replace(/[^a-zA-Z0-9.-]/g, '')).filter(Boolean);
    const safeEmail = email ? String(email).replace(/[^a-zA-Z0-9@._+-]/g, '') : 'admin@example.com';
    const domainFlags = safeDomains.map(d => `--domain=${d}`).join(' ');
    return `[Unit]
Description=certificate renewal for ${safeName}

[Service]
Type=oneshot
WorkingDirectory=${safeTarget}
ExecStart=${safeNode} ${cliPath} cert:renew ${domainFlags} --email=${safeEmail}
ExecStartPost=/bin/systemctl restart ${safeName}
`;
  }

  #writeDeployFiles({ targetDir, serviceName, files, isDryRun, install, postInstall = [] }) {
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const deployDir = path.join(targetDir, 'deploy');

    if (isDryRun) {
      for (const [name, content] of Object.entries(files)) {
        this.log(`\n--- ${name} ---`);
        this.log(content.trim());
      }
      this.log('\n-----------------');
      return 0;
    }

    this.ensureDir(deployDir);
    this.header('production deployment');
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(deployDir, name), content);
      this.item(name, 'ok', { tag: '[generated]' });
    }

    if (install && isRoot) {
      return this.#installToSystem({ files, serviceName });
    }

    if (install && !isRoot) {
      this.item('--install', 'warn', { tag: '[requires root privileges]' });
    }
    this.completion(`configurations generated in ${path.relative(process.cwd(), deployDir)}`);
    this.log('manual installation commands:');
    for (const name of Object.keys(files)) {
      if (name.endsWith('.service') || name.endsWith('.timer')) {
        this.log(`  sudo cp ${path.join(deployDir, name)} /etc/systemd/system/`);
      } else if (name === 'Caddyfile') {
        this.log(`  # add or merge ${path.join(deployDir, name)} into /etc/caddy/Caddyfile`);
      }
    }
    this.log('  sudo systemctl daemon-reload');
    this.log(`  sudo systemctl enable ${serviceName}`);
    this.log(`  sudo systemctl start ${serviceName}`);
    if (files[`${serviceName}-renew.timer`]) {
      this.log(`  sudo systemctl enable ${serviceName}-renew.timer`);
      this.log(`  sudo systemctl start ${serviceName}-renew.timer`);
    }
    for (const cmd of postInstall) {
      this.log(`  ${cmd}`);
    }
    this.log('');
    return 0;
  }

  #mergeCaddyfile(caddyPath, serviceName, newConfig) {
    const beginMarker = `# BEGIN dframework:${serviceName}`;
    const endMarker = `# END dframework:${serviceName}`;
    const block = `${beginMarker}\n${newConfig.trim()}\n${endMarker}`;

    if (!fs.existsSync(caddyPath)) {
      this.ensureDir(path.dirname(caddyPath));
      fs.writeFileSync(caddyPath, block + '\n');
      return;
    }

    const existing = fs.readFileSync(caddyPath, 'utf8');
    const escapedBegin = beginMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedEnd = endMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`${escapedBegin}[\\s\\S]*?${escapedEnd}`, 'g');

    if (pattern.test(existing)) {
      const updated = existing.replace(pattern, block);
      fs.writeFileSync(caddyPath, updated);
      return;
    }

    const separator = existing.endsWith('\n\n') ? '' : (existing.endsWith('\n') ? '\n' : '\n\n');
    fs.writeFileSync(caddyPath, existing + separator + block + '\n');
  }

  #installToSystem({ files, serviceName }) {
    try {
      for (const name of Object.keys(files)) {
        if (name.endsWith('.service') || name.endsWith('.timer')) {
          const dest = `/etc/systemd/system/${name}`;
          this.log(`writing ${dest}`);
          fs.writeFileSync(dest, files[name]);
        } else if (name === 'Caddyfile') {
          this.log('updating /etc/caddy/Caddyfile');
          this.#mergeCaddyfile('/etc/caddy/Caddyfile', serviceName, files[name]);
        }
      }

      this.log('reloading systemd daemon');
      execFileSync('systemctl', ['daemon-reload']);

      this.log(`enabling and starting ${serviceName}`);
      execFileSync('systemctl', ['enable', serviceName]);
      execFileSync('systemctl', ['start', serviceName]);

      if (files[`${serviceName}-renew.timer`]) {
        execFileSync('systemctl', ['enable', `${serviceName}-renew.timer`]);
        execFileSync('systemctl', ['start', `${serviceName}-renew.timer`]);
      }

      if (files['Caddyfile']) {
        this.log('reloading caddy');
        try {
          execFileSync('systemctl', ['reload', 'caddy']);
        } catch {
          this.warn('caddy reload failed; ensure caddy is active');
        }
      }

      this.completion(`service ${serviceName} deployed successfully`);
      return 0;
    } catch (err) {
      this.completionError(`install failed: ${err.message}`);
      return 1;
    }
  }
}