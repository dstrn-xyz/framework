/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Command from '../../Command.js';
import Config from '../../../core/support/Config.js';
import { resolveEnvFile } from '../../../core/support/Env.js';
import { needsSqliteFlag } from '../../../core/support/SqliteFlag.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import { walkDirSync, isCodeFile } from '../../../core/support/InternalHelpers.js';
import TemplateManager from '../../TemplateManager.js';

const FRAMEWORK_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NODE_STRIP_TYPES_FLOOR = [22, 18, 0];
const TS_DIRS = ['config', 'controllers', 'middlewares', 'models', 'jobs', 'console', 'database', 'routes', 'tests'];
const MIN_ADDON_SIZE = 10000;
const ADDON_FIX = 'node node_modules/dframework/dfws/fetch.mjs';
const TEMPLATE_FIX = 'node node_modules/dframework/scripts/postinstall.mjs';

function parseVersion(raw) {
  const match = String(raw || '').trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)];
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

// only the comparator forms node engines fields use in practice
function matchesRange(version, range) {
  const clauses = String(range || '').split('||').map(c => c.trim()).filter(Boolean);
  if (clauses.length === 0) return true;
  return clauses.some((clause) => clause.split(/\s+/).every((token) => {
    if (token === '*' || token.toLowerCase() === 'x') return true;
    const match = token.match(/^(>=|<=|>|<|=)?v?(\d+(?:\.\d+){0,2})$/);
    if (!match) return true;
    const expected = parseVersion(match[2]);
    const cmp = compareVersions(version, expected);
    switch (match[1] || '=') {
      case '>=': return cmp >= 0;
      case '<=': return cmp <= 0;
      case '>': return cmp > 0;
      case '<': return cmp < 0;
      default: return cmp === 0;
    }
  }));
}

function envFileHasAppKey(envFile) {
  if (!fs.existsSync(envFile)) return false;
  let content;
  try {
    content = fs.readFileSync(envFile, 'utf8');
  } catch {
    return false;
  }
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?APP_KEY\s*=\s*(.*)$/);
    if (!match) continue;
    const value = match[1].split('#')[0].trim().replace(/^['"]|['"]$/g, '');
    if (value) return true;
  }
  return false;
}

export default class DoctorCommand extends Command {
  #frameworkRoot;
  #nodeVersion;
  #argv;

  constructor(options = {}) {
    super();
    this.#frameworkRoot = options.frameworkRoot || FRAMEWORK_ROOT;
    this.#nodeVersion = options.nodeVersion || process.versions.node;
    this.#argv = options.argv || [...process.execArgv, ...process.argv];
  }

  get signature() {
    return 'doctor {--json : output as json}';
  }

  get description() {
    return 'check installation and environment readiness';
  }

  get group() {
    return 'system';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['json'] });
    const report = this.#collect();
    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
      return report.summary.fail > 0 ? 1 : 0;
    }
    this.#renderHuman(report);
    return report.summary.fail > 0 ? 1 : 0;
  }

  #collect() {
    const base = projectBasePath();
    const frameworkPkg = JSON.parse(fs.readFileSync(path.join(this.#frameworkRoot, 'package.json'), 'utf8'));
    const frameworkVersion = frameworkPkg.version;
    const engineRange = typeof frameworkPkg.engines?.node === 'string' ? frameworkPkg.engines.node : null;
    const app = Config.get('app', {}) || {};
    const checks = [];
    const add = (id, group, label, status, detail, fix = null) => {
      checks.push({ id, group, label, status, detail, fix: status === 'ok' ? null : fix });
    };

    const nodeParsed = parseVersion(this.#nodeVersion);
    const nodeCompatible = nodeParsed ? (engineRange ? matchesRange(nodeParsed, engineRange) : true) : false;
    const engineMatch = engineRange ? engineRange.match(/>=?\s*v?(\d+(?:\.\d+){0,2})/) : null;
    const engineMin = engineMatch ? parseVersion(engineMatch[1]) : null;
    const minMajor = engineMin ? engineMin[0] : 22;
    add(
      'node',
      'environment',
      'node version',
      nodeCompatible ? 'ok' : 'fail',
      `node ${this.#nodeVersion}${engineRange ? ` (requires ${engineRange})` : ''}`,
      `nvm install ${minMajor} && nvm use ${minMajor}`
    );

    const sqliteNeeded = needsSqliteFlag(this.#nodeVersion);
    const sqliteFlagPresent = this.#argv.includes('--experimental-sqlite');
    if (!sqliteNeeded) {
      add('sqlite', 'environment', 'sqlite flag', 'ok', `not required on node ${this.#nodeVersion}`);
    } else if (sqliteFlagPresent) {
      add('sqlite', 'environment', 'sqlite flag', 'ok', `required on node ${this.#nodeVersion}, flag is active`);
    } else {
      add(
        'sqlite',
        'environment',
        'sqlite flag',
        'warn',
        `required on node ${this.#nodeVersion}, flag is not set on this process`,
        'node --experimental-sqlite node_modules/dframework/bin/cli.js doctor'
      );
    }

    const appKey = typeof app.key === 'string' ? app.key.trim() : '';
    const envFile = resolveEnvFile(base);
    const envFileName = path.basename(envFile);
    const envKeyPresent = envFileHasAppKey(envFile);
    if (!appKey) {
      add('app_key', 'configuration', 'app key', 'fail', 'APP_KEY is not set in config', 'dstrn key:generate');
    } else if (!fs.existsSync(envFile)) {
      add('app_key', 'configuration', 'app key', 'warn', `APP_KEY set in config but ${envFileName} not found`, 'dstrn key:generate');
    } else if (!envKeyPresent) {
      add('app_key', 'configuration', 'app key', 'warn', `APP_KEY set in config but missing from ${envFileName}`, 'dstrn key:generate');
    } else {
      add('app_key', 'configuration', 'app key', 'ok', `APP_KEY set in config and ${envFileName}`);
    }

    const addonName = `dfws_${process.platform}_${process.arch}_${process.versions.modules}.node`;
    const addonPath = path.join(this.#frameworkRoot, 'dfws', addonName);
    const expectedTag = `v${frameworkVersion}`;
    let addonSize = 0;
    try {
      addonSize = fs.statSync(addonPath).size;
    } catch {
      addonSize = 0;
    }
    const addonPresent = addonSize > MIN_ADDON_SIZE;
    if (addonPresent) {
      add('addon', 'native', 'native addon', 'ok', `${addonName} present (expected release ${expectedTag})`);
    } else if (addonSize > 0) {
      add('addon', 'native', 'native addon', 'warn', `${addonName} is too small to be usable (expected release ${expectedTag})`, ADDON_FIX);
    } else {
      add('addon', 'native', 'native addon', 'warn', `${addonName} missing (expected release ${expectedTag})`, ADDON_FIX);
    }

    const transportConfig = app.transport === undefined || app.transport === null ? null : String(app.transport);
    if (transportConfig === 'http') {
      add('transport', 'native', 'transport', 'ok', 'http (configured)');
    } else if (addonPresent) {
      add('transport', 'native', 'transport', 'ok', `native (${addonName})`);
    } else if (transportConfig === 'native') {
      add('transport', 'native', 'transport', 'fail', 'native required by app.transport but the addon is unavailable', ADDON_FIX);
    } else {
      add('transport', 'native', 'transport', 'warn', `http fallback because ${addonName} is unavailable`, ADDON_FIX);
    }

    const cacheDir = TemplateManager.getCacheDir();
    if (TemplateManager.hasCachedTemplate()) {
      let cachedVersion = null;
      try {
        cachedVersion = JSON.parse(fs.readFileSync(path.join(cacheDir, 'package.json'), 'utf8')).version || null;
      } catch {
        cachedVersion = null;
      }
      if (cachedVersion === frameworkVersion) {
        add('template', 'template', 'template cache', 'ok', `template ${expectedTag} cached at ${cacheDir}`);
      } else {
        add(
          'template',
          'template',
          'template cache',
          'warn',
          `cached template version ${cachedVersion || 'unknown'} does not match framework ${frameworkVersion}`,
          TEMPLATE_FIX
        );
      }
    } else {
      add('template', 'template', 'template cache', 'warn', `template cache missing for ${expectedTag}`, TEMPLATE_FIX);
    }

    const tsFiles = [];
    for (const dir of TS_DIRS) {
      for (const file of walkDirSync(path.join(base, dir), { filter: (fullPath) => fullPath.endsWith('.ts') && isCodeFile(fullPath) })) {
        tsFiles.push(path.relative(base, file));
      }
    }
    const stripSupported = nodeParsed ? compareVersions(nodeParsed, NODE_STRIP_TYPES_FLOOR) >= 0 : false;
    if (tsFiles.length === 0) {
      // the typescript check only exists for typescript projects, otherwise it is noise in the report
    } else if (stripSupported) {
      add('typescript', 'project', 'typescript', 'ok', `${tsFiles.length} .ts files detected, node type stripping is available`);
    } else {
      add(
        'typescript',
        'project',
        'typescript',
        'warn',
        `${tsFiles.length} .ts files detected but node ${this.#nodeVersion} strips types by default only from 22.18`,
        'nvm install 22.18.0 && nvm use 22.18.0'
      );
    }

    const summary = {
      ok: checks.filter((check) => check.status === 'ok').length,
      warn: checks.filter((check) => check.status === 'warn').length,
      fail: checks.filter((check) => check.status === 'fail').length
    };

    return {
      framework: { version: frameworkVersion, engine: engineRange },
      project: {
        name: app.name ?? null,
        env: app.env ?? null,
        port: app.port ?? null,
        basePath: base
      },
      checks,
      summary
    };
  }

  #renderHuman(report) {
    const c = this.colors;
    this.header('doctor');
    this.log(`  ${c.content_d}project:${c.reset}   ${report.project.name || '-'} (${report.project.env || '-'}, port ${report.project.port ?? '-'})`);
    this.log(`  ${c.content_d}framework:${c.reset} ${report.framework.version}`);
    let currentGroup = null;
    for (const check of report.checks) {
      if (check.group !== currentGroup) {
        currentGroup = check.group;
        this.log('');
        this.log(`  ${c.content_d}${currentGroup}${c.reset}`);
      }
      this.item(check.label, check.status === 'fail' ? 'error' : check.status, { tag: check.detail, width: 34 });
      if (check.fix) this.log(`      ${c.content_d}fix:${c.reset} ${check.fix}`);
    }
    this.log('');
    this.log(`  ${c.content_d}architecture checks: dstrn architecture${c.reset}`);
    this.log(`  ${c.content_d}toolchain checks: dstrn native:doctor${c.reset}`);
    this.log('');
    const summary = report.summary;
    if (summary.fail > 0) {
      this.completionError(`doctor: ${summary.fail} failed, ${summary.warn} warnings, ${summary.ok} ok`);
    } else {
      this.completion(`doctor: ${summary.warn} warnings, ${summary.ok} ok`);
    }
  }
}
