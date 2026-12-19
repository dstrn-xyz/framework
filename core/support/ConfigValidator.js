/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Config from './Config.js';

const ALLOWED_ENVS = new Set(['local', 'production', 'testing']);
const ALLOWED_DB_DRIVERS = new Set(['sqlite', 'mysql', 'pgsql']);
const ALLOWED_SESSION_DRIVERS = new Set(['memory', 'database', 'stealth']);
const ALLOWED_QUEUE_DRIVERS = new Set(['sync', 'memory', 'database']);
const ALLOWED_MAIL_TRANSPORTS = new Set(['log', 'smtp', 'ses', 'webhook']);

function validateAppConfig(env, isTesting, options) {
  if (!ALLOWED_ENVS.has(env)) {
    throw new DiagnosticError('invalid app.env configuration', {
      for: 'app.env',
      received: env,
      expected: 'one of: local, production, testing',
      tip: 'set APP_ENV to local, production, or testing in your .env file'
    });
  }

  const appKey = Config.get('app.key');
  const requiresKey = (env === 'production' && !isTesting) || Boolean(options.requireKey);
  if (requiresKey && (!appKey || typeof appKey !== 'string' || appKey.trim() === '')) {
    throw new DiagnosticError('missing application encryption key', {
      for: 'app.key',
      received: appKey === undefined ? 'undefined' : String(appKey),
      expected: 'a non empty application key string',
      tip: 'run "dstrn key:generate" to generate an APP_KEY in your .env file'
    });
  }
}

function validateDatabaseConfig() {
  if (!Config.has('database')) return;
  const driver = Config.get('database.driver');
  if (!driver) return;

  if (!ALLOWED_DB_DRIVERS.has(driver)) {
    throw new DiagnosticError('invalid database driver', {
      for: 'database.driver',
      received: driver,
      expected: 'one of: sqlite, mysql, pgsql',
      tip: 'configure DB_DRIVER with a supported driver in config/database.js'
    });
  }

  if (driver === 'mysql' || driver === 'pgsql') {
    const host = Config.get('database.host', 'localhost');
    const socket = Config.get('database.socket') || Config.get('database.socketPath');
    if (!host && !socket) {
      throw new DiagnosticError('missing database host', {
        for: 'database.host',
        received: 'undefined',
        expected: 'a valid host name or socket path',
        tip: 'set DB_HOST in your .env file'
      });
    }
  }
}

function validateSessionConfig() {
  if (!Config.has('session.driver')) return;
  const driver = Config.get('session.driver');
  if (!ALLOWED_SESSION_DRIVERS.has(driver)) {
    throw new DiagnosticError('invalid session driver', {
      for: 'session.driver',
      received: driver,
      expected: 'one of: memory, database, stealth',
      tip: 'set SESSION_DRIVER in config/session.js to a supported driver'
    });
  }
}

function validateQueueConfig() {
  const driver = Config.get('queue.driver') || Config.get('app.queue.driver');
  if (!driver) return;

  if (!ALLOWED_QUEUE_DRIVERS.has(driver)) {
    throw new DiagnosticError('invalid queue driver', {
      for: 'queue.driver',
      received: driver,
      expected: 'one of: sync, memory, database',
      tip: 'set QUEUE_DRIVER in your environment or queue config'
    });
  }
}

function validateMailConfig() {
  if (!Config.has('mail')) return;
  const defaultMailer = Config.get('mail.default', 'log');
  if (!defaultMailer) {
    throw new DiagnosticError('missing default mailer', {
      for: 'mail.default',
      received: 'undefined',
      expected: 'a default mailer name',
      tip: 'specify default mailer in config/mail.js'
    });
  }

  const mailers = Config.get('mail.mailers');
  const mailerConfig = mailers?.[defaultMailer];
  if (Config.has('mail.default') && mailers && !mailerConfig && defaultMailer !== 'log') {
    throw new DiagnosticError(`mailer configuration not found for "${defaultMailer}"`, {
      for: 'mail.default',
      received: defaultMailer,
      expected: `a configured entry under mail.mailers.${defaultMailer}`,
      tip: `add mailers.${defaultMailer} to config/mail.js`
    });
  }

  const transport = mailerConfig?.transport || defaultMailer;
  if (!ALLOWED_MAIL_TRANSPORTS.has(transport)) {
    throw new DiagnosticError(`invalid mail transport "${transport}"`, {
      for: 'mail.mailers.transport',
      received: transport,
      expected: 'one of: log, smtp, ses, webhook',
      tip: 'set a valid transport for your mailer in config/mail.js'
    });
  }
}

export default class ConfigValidator {
  static validate(app = null, options = {}) {
    const env = options.env || Config.get('app.env') || app?.env || 'production';
    const isTestProcess = Boolean(
      process.env.NODE_TEST_CONTEXT ||
      process.env.NODE_ENV === 'test' ||
      process.env.NODE_ENV === 'testing' ||
      process.execArgv?.includes('--test') ||
      process.argv?.includes('--test') ||
      process.argv?.some(a => typeof a === 'string' && (a.includes('.test.') || a.includes('tests/')))
    );
    const isTesting = env === 'testing' || (app !== null && isTestProcess && !options.requireKey);

    validateAppConfig(env, isTesting, options);
    validateDatabaseConfig();
    validateSessionConfig();
    validateQueueConfig();
    validateMailConfig();
  }
}