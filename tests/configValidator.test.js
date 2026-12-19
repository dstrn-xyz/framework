/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Config from '../core/support/Config.js';
import ConfigValidator from '../core/support/ConfigValidator.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';

describe('ConfigValidator', () => {
  beforeEach(() => {
    Config.clear();
  });

  afterEach(() => {
    Config.clear();
  });

  it('throws when app.env is not in allowed list', () => {
    Config.register('app', { env: 'staging', key: 'base64:validkey' });
    assert.throws(
      () => ConfigValidator.validate(),
      (err) => err instanceof DiagnosticError && err.message.includes('invalid app.env')
    );
  });

  it('throws when app instance has invalid app.env configured', () => {
    Config.register('app', { env: 'staging', key: 'base64:validkey' });
    const mockApp = { env: 'production' };
    assert.throws(
      () => ConfigValidator.validate(mockApp),
      (err) => err instanceof DiagnosticError && err.message.includes('invalid app.env')
    );
  });

  it('throws when app.key is missing in production', () => {
    Config.register('app', { env: 'production', key: '' });
    assert.throws(
      () => ConfigValidator.validate(null, { env: 'production', requireKey: true }),
      (err) => err instanceof DiagnosticError && err.message.includes('missing application encryption key')
    );
  });

  it('allows missing app.key in local environment', () => {
    Config.register('app', { env: 'local', key: '' });
    assert.doesNotThrow(() => ConfigValidator.validate(null, { env: 'local' }));
  });

  it('allows missing app.key in testing mode by default', () => {
    Config.register('app', { env: 'testing', key: '' });
    assert.doesNotThrow(() => ConfigValidator.validate());
  });

  it('throws on missing app.key in testing if requireKey option is set', () => {
    Config.register('app', { env: 'testing', key: '' });
    assert.throws(
      () => ConfigValidator.validate(null, { requireKey: true }),
      (err) => err instanceof DiagnosticError && err.message.includes('missing application encryption key')
    );
  });

  it('throws when database.driver is unsupported', () => {
    Config.register('app', { env: 'testing', key: 'testkey' });
    Config.register('database', { driver: 'oracle' });
    assert.throws(
      () => ConfigValidator.validate(),
      (err) => err instanceof DiagnosticError && err.message.includes('invalid database driver')
    );
  });

  it('throws when mysql database driver is missing host', () => {
    Config.register('app', { env: 'testing', key: 'testkey' });
    Config.register('database', { driver: 'mysql', host: '' });
    assert.throws(
      () => ConfigValidator.validate(),
      (err) => err instanceof DiagnosticError && err.message.includes('missing database host')
    );
  });

  it('allows omitted database host and defaults to localhost', () => {
    Config.register('app', { env: 'testing', key: 'testkey' });
    Config.register('database', { driver: 'mysql' });
    assert.doesNotThrow(() => ConfigValidator.validate());
  });

  it('throws when session.driver is unsupported', () => {
    Config.register('app', { env: 'testing', key: 'testkey' });
    Config.register('session', { driver: 'redis' });
    assert.throws(
      () => ConfigValidator.validate(),
      (err) => err instanceof DiagnosticError && err.message.includes('invalid session driver')
    );
  });

  it('throws when queue.driver is unsupported', () => {
    Config.register('app', { env: 'testing', key: 'testkey' });
    Config.register('queue', { driver: 'rabbitmq' });
    assert.throws(
      () => ConfigValidator.validate(),
      (err) => err instanceof DiagnosticError && err.message.includes('invalid queue driver')
    );
  });

  it('throws when mail.default points to unconfigured mailer', () => {
    Config.register('app', { env: 'testing', key: 'testkey' });
    Config.register('mail', { default: 'smtp', mailers: {} });
    assert.throws(
      () => ConfigValidator.validate(),
      (err) => err instanceof DiagnosticError && err.message.includes('mailer configuration not found')
    );
  });

  it('throws when mail transport is invalid', () => {
    Config.register('app', { env: 'testing', key: 'testkey' });
    Config.register('mail', {
      default: 'smtp',
      mailers: {
        smtp: { transport: 'unknown_transport' }
      }
    });
    assert.throws(
      () => ConfigValidator.validate(),
      (err) => err instanceof DiagnosticError && err.message.includes('invalid mail transport')
    );
  });

  it('passes on valid full configuration', () => {
    Config.register('app', { env: 'local', key: 'base64:somesecretkeyhere' });
    Config.register('database', { driver: 'sqlite', database: ':memory:' });
    Config.register('session', { driver: 'memory' });
    Config.register('queue', { driver: 'database' });
    Config.register('mail', {
      default: 'log',
      mailers: {
        log: { transport: 'log' }
      }
    });

    assert.doesNotThrow(() => ConfigValidator.validate());
  });

  it('allows mail.default as log without explicit mailers config', () => {
    Config.register('app', { env: 'local', key: 'base64:somesecretkeyhere' });
    Config.register('mail', {
      mailers: {
        smtp: { transport: 'smtp', host: 'localhost' }
      }
    });

    assert.doesNotThrow(() => ConfigValidator.validate());
  });

  it('throws when postgres driver alias is used instead of pgsql', () => {
    Config.register('app', { key: 'base64:12345678901234567890123456789012', env: 'local' });
    Config.register('database', {
      driver: 'postgres',
      host: 'localhost',
      name: 'test'
    });
    assert.throws(
      () => ConfigValidator.validate(),
      (err) => err instanceof DiagnosticError && err.message.includes('invalid database driver')
    );
  });
});
