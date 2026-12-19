/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import MemorySessionDriver from '../core/session/MemorySessionDriver.js';
import DatabaseSessionDriver from '../core/session/DatabaseSessionDriver.js';
import StealthSessionDriver from '../core/session/StealthSessionDriver.js';
import SessionDriver from '../core/session/SessionDriver.js';
import Config from '../core/support/Config.js';
import { getActiveLogger, setActiveLogger } from './_internals.js';

describe('MemorySessionDriver', () => {
  let driver;

  beforeEach(() => {
    driver = new MemorySessionDriver();
  });

  it('save and find round trip', async () => {
    await driver.save('s1', { name: 'Satou' }, Date.now() + 60000);
    const data = await driver.find('s1');
    assert.equal(data.name, 'Satou');
  });

  it('isolates stored session from mutations to returned or passed objects', async () => {
    const initial = { user: { name: 'satou', role: 'admin' }, tags: ['a', 'b'] };

    await driver.save('sess-1', initial, Date.now() + 60000);

    initial.user.name = 'tampered';
    initial.tags.push('c');

    const retrieved = await driver.find('sess-1');
    assert.equal(retrieved.user.name, 'satou');
    assert.deepEqual(retrieved.tags, ['a', 'b']);

    retrieved.user.name = 'mutated';
    const secondGet = await driver.find('sess-1');
    assert.equal(secondGet.user.name, 'satou');
  });

  it('find returns null for missing id', async () => {
    const data = await driver.find('nonexistent');
    assert.equal(data, null);
  });

  it('find returns null for expired session', async () => {
    await driver.save('s2', { temp: true }, Date.now() - 1000);
    driver.sessions.get('s2').expires = Date.now() - 1000;
    const data = await driver.find('s2');
    assert.equal(data, null);
  });

  it('save preserves longer existing ttl', async () => {
    const farFuture = Date.now() + 999999;
    driver.sessions.set('s3', { data: { a: 1 }, expires: farFuture });
    await driver.save('s3', { a: 2 }, Date.now() + 1000);
    assert.equal(driver.sessions.get('s3').expires, farFuture);
  });

  it('supports explicit shortening of session expiry', async () => {
    const farFuture = Date.now() + 1000000;
    await driver.save('s5', { role: 'admin' }, farFuture);
    assert.equal(driver.sessions.get('s5').expires, farFuture);

    const nearFuture = Date.now() + 5000;
    await driver.save('s5', { role: 'admin' }, nearFuture, true);
    assert.equal(driver.sessions.get('s5').expires, nearFuture);
  });

  it('destroy removes session', async () => {
    await driver.save('s4', { x: 1 }, Date.now() + 60000);
    await driver.destroy('s4');
    const data = await driver.find('s4');
    assert.equal(data, null);
  });

  it('gc cleans expired sessions', async () => {
    driver.sessions.set('live', { data: {}, expires: Date.now() + 60000 });
    driver.sessions.set('dead', { data: {}, expires: Date.now() - 1000 });
    await driver.gc();
    assert.equal(driver.sessions.has('live'), true);
    assert.equal(driver.sessions.has('dead'), false);
  });

  it('gc cleans expired sessions across large session sets', async () => {
    const largeDriver = new MemorySessionDriver({ maxSessions: 3000 });
    const now = Date.now();
    for (let i = 0; i < 2500; i++) {
      largeDriver.sessions.set(`s_${i}`, { data: {}, expires: i % 2 === 0 ? now - 1000 : now + 60000 });
    }
    await largeDriver.gc();
    assert.equal(largeDriver.sessions.size, 1250);
  });

  it('enforces max sessions limit via lru eviction', async () => {
    const limited = new MemorySessionDriver({ maxSessions: 3 });
    await limited.save('s1', { user: 1 }, Date.now() + 60000);
    await limited.save('s2', { user: 2 }, Date.now() + 60000);
    await limited.save('s3', { user: 3 }, Date.now() + 60000);

    assert.equal(limited.sessions.size, 3);
    assert.ok(await limited.find('s1'));

    await limited.save('s4', { user: 4 }, Date.now() + 60000);
    assert.equal(limited.sessions.size, 3);
    assert.equal(await limited.find('s2'), null);
    assert.ok(await limited.find('s1'));
    assert.ok(await limited.find('s3'));
    assert.ok(await limited.find('s4'));
  });
});

describe('DatabaseSessionDriver', () => {
  it('executes delete query for expired sessions during gc', async () => {
    const mockQueries = [];
    const mockDb = {
      query: async (sql, params) => {
        mockQueries.push({ sql, params });
        return { affectedRows: 0 };
      }
    };

    const driver = new DatabaseSessionDriver(mockDb);
    await driver.gc();

    assert.ok(mockQueries.some(q => q.sql.includes('DELETE FROM sessions WHERE expires_at < ?')));
  });

  it('creates sessions table schema with index on expires_at', async () => {
    const executedQueries = [];
    const mockDb = {
      query: async (sql) => {
        executedQueries.push(sql);
        return {};
      }
    };
    const driver = new DatabaseSessionDriver(mockDb);
    await driver.ensureTable();
    const countAfterFirst = executedQueries.length;
    await driver.ensureTable();
    assert.equal(executedQueries.length, countAfterFirst);
    assert.ok(executedQueries.some(q => q.includes('expires_at')));
  });

  it('throws DiagnosticError on circular json payload', async () => {
    Config.register('app', { key: '12345678901234567890123456789012' });
    const mockDb = { query: async () => [] };
    const driver = new DatabaseSessionDriver(mockDb);

    const circular = {};
    circular.self = circular;

    await assert.rejects(
      async () => {
        await driver.save('test-id', circular, Date.now() + 60000);
      },
      (err) => {
        assert.equal(err.name, 'DiagnosticError');
        assert.equal(err.message.includes('session data could not be serialized'), true);
        return true;
      }
    );
  });

  it('extracts userId correctly according to auth config without hijacking by unrelated id keys', async () => {
    Config.register('app', { key: '12345678901234567890123456789012' });
    const saved = [];
    const driver = new DatabaseSessionDriver({
      grammar: {
        compileUpsert: () => 'INSERT INTO sessions',
        compileTableCreation: () => 'CREATE TABLE IF NOT EXISTS sessions (id TEXT)',
        compileIndex: () => 'CREATE INDEX IF NOT EXISTS idx_sessions ON sessions (expires_at)'
      },
      query: async (sql, params) => {
        if (sql.includes('INSERT INTO sessions')) saved.push(params[2]);
        return [];
      }
    });

    Config.register('auth', {
      default: 'web',
      guards: {
        web: { model: 'User', sessionKey: 'userId' },
        admin: { model: 'Admin', sessionKey: 'adminId' }
      }
    });

    await driver.save('s1', { userId: 42, cartId: 99 }, Date.now() + 60000);
    await driver.save('s2', { cartId: 99 }, Date.now() + 60000);
    await driver.save('s3', null, Date.now() + 60000);
    assert.deepEqual(saved, ['42', null, null]);
  });

  it('extracts userId correctly across secondary guards when non default guard is authenticated', async () => {
    Config.register('app', { key: '12345678901234567890123456789012' });
    const saved = [];
    const driver = new DatabaseSessionDriver({
      grammar: {
        compileUpsert: () => 'INSERT INTO sessions',
        compileTableCreation: () => 'CREATE TABLE IF NOT EXISTS sessions (id TEXT)',
        compileIndex: () => 'CREATE INDEX IF NOT EXISTS idx_sessions ON sessions (expires_at)'
      },
      query: async (sql, params) => {
        if (sql.includes('INSERT INTO sessions')) saved.push(params[2]);
        return [];
      }
    });

    Config.register('auth', {
      default: 'web',
      guards: {
        web: { model: 'User', sessionKey: 'userId' },
        admin: { model: 'Admin', sessionKey: 'adminId' },
        partner: { model: 'Partner', sessionKey: 'partner_token_id' }
      }
    });

    await driver.save('s1', { adminId: 77 }, Date.now() + 60000);
    await driver.save('s2', { partner_token_id: 88 }, Date.now() + 60000);
    await driver.save('s3', { userId: 10, adminId: 20 }, Date.now() + 60000);
    await driver.save('s4', { userId: { b: 2, a: 1 } }, Date.now() + 60000);
    assert.deepEqual(saved, ['77', '88', '10', JSON.stringify({ a: 1, b: 2 })]);
  });

  it('find restores session payload without injecting userId into custom guard sessions', async () => {
    Config.register('app', { key: '12345678901234567890123456789012' });
    const Hash = (await import('../core/support/Hash.js')).default;
    const crypto = (await import('crypto')).default;
    const key = crypto.createHash('sha256').update('12345678901234567890123456789012').digest('hex');
    const encrypted = Hash.encrypt(JSON.stringify({ adminId: 5, theme: 'dark' }), key);

    const mockDb = {
      query: async (sql) => sql.includes('SELECT') ? [{ data: encrypted, user_id: 5, expires_at: Date.now() + 60000 }] : []
    };
    const driver = new DatabaseSessionDriver(mockDb);

    const data = await driver.find('session-1');
    assert.deepEqual(data, { adminId: 5, theme: 'dark' });
    assert.equal(data.userId, undefined);
  });

  it('find returns null and logs diagnostic warning on decryption failure in debug mode', async () => {
    Config.register('app', { key: '12345678901234567890123456789012', debug: true });
    const mockDb = {
      query: async (sql) => sql.includes('SELECT') ? [{ data: 'corrupted-data', user_id: 1, expires_at: Date.now() + 60000 }] : []
    };
    const driver = new DatabaseSessionDriver(mockDb);

    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    const originalLogger = getActiveLogger();
    setActiveLogger({
      debug: (...args) => warnings.push(args.join(' ')),
      warn: (...args) => warnings.push(args.join(' '))
    });
    try {
      const data = await driver.find('session-corrupt');
      assert.equal(data, null);
      const Hash = (await import('../core/support/Hash.js')).default;
      const fingerprint = Hash.fingerprint('session-corrupt').slice(0, 8);
      assert.ok(warnings.some(w => w.includes(`[session] failed to decrypt session ${fingerprint}`)), warnings.join('\n'));
      assert.ok(!warnings.some(w => w.includes('session-corrupt')), warnings.join('\n'));
    } finally {
      console.warn = originalWarn;
      setActiveLogger(originalLogger);
      Config.register('app', { debug: false });
    }
  });
});

describe('StealthSessionDriver', () => {
  let driver;

  beforeEach(() => {
    Config.register('app', { key: 'test-stealth-key-32-chars-minimum!' });
    driver = new StealthSessionDriver();
  });

  it('save returns encrypted string', async () => {
    const result = await driver.save(null, { user: 'Tarou' }, Date.now() + 60000);
    assert.equal(typeof result, 'string');
    assert.ok(result.includes(':'));
  });

  it('save does not mutate input object properties', async () => {
    const input = { role: 'admin' };
    const exp = Date.now() + 60000;
    const encrypted = await driver.save(null, input, exp);
    assert.equal(input._exp, undefined);
    const data = await driver.find(encrypted);
    assert.equal(data.role, 'admin');
  });

  it('round trip encrypt/decrypt', async () => {
    const encrypted = await driver.save(null, { score: 42 }, Date.now() + 60000);
    const data = await driver.find(encrypted);
    assert.equal(data.score, 42);
  });

  it('find returns null for expired data', async () => {
    const encrypted = await driver.save(null, { temp: true }, Date.now() - 1000);
    const data = await driver.find(encrypted);
    assert.equal(data, null);
  });

  it('find returns null for malformed input', async () => {
    const data = await driver.find('not:valid:data');
    assert.equal(data, null);
  });

  it('find returns null for null input', async () => {
    const data = await driver.find(null);
    assert.equal(data, null);
  });

  it('destroy always returns true', async () => {
    const result = await driver.destroy('anything');
    assert.equal(result, true);
  });

  it('preserves longer existing _exp', async () => {
    const farFuture = Date.now() + 999999;
    const encrypted = await driver.save(null, { _exp: farFuture }, Date.now() + 1000);
    const data = await driver.find(encrypted);
    assert.equal(data._exp, farFuture);
  });

  it('supports explicit shortening of session expiry', async () => {
    const farFuture = Date.now() + 1000000;
    const encryptedFar = await driver.save(null, { _exp: farFuture }, farFuture);
    const dataFar = await driver.find(encryptedFar);
    assert.equal(dataFar._exp, farFuture);

    const nearFuture = Date.now() + 5000;
    const encryptedNear = await driver.save(null, dataFar, nearFuture, true);
    const dataNear = await driver.find(encryptedNear);
    assert.equal(dataNear._exp, nearFuture);
  });

  it('throws DiagnosticError when app key is not configured', async () => {
    Config.register('app', { key: '' });
    await assert.rejects(
      () => driver.save(null, { test: 1 }, Date.now() + 60000),
      (err) => {
        assert.equal(err.name, 'DiagnosticError');
        assert.ok(err.message.includes('APP_KEY is not configured'));
        return true;
      }
    );
  });

  it('find returns null for tampered ciphertext or iv', async () => {
    const encrypted = await driver.save(null, { valid: true }, Date.now() + 60000);
    const parts = encrypted.split(':');
    assert.equal(parts.length, 3);

    const flip = (hex) => (hex.startsWith('ff') ? '00' : 'ff') + hex.slice(2);
    const tamperedCiphertext = `${parts[0]}:${parts[1]}:${flip(parts[2])}`;
    assert.equal(await driver.find(tamperedCiphertext), null);

    const tamperedIv = `${flip(parts[0])}:${parts[1]}:${parts[2]}`;
    assert.equal(await driver.find(tamperedIv), null);

    const tamperedAuthTag = `${parts[0]}:${flip(parts[1])}:${parts[2]}`;
    assert.equal(await driver.find(tamperedAuthTag), null);
  });

  it('isolates stored session from mutations to input and returned objects', async () => {
    const original = { user: { name: 'satou' }, tags: ['x'] };
    const encrypted = await driver.save(null, original, Date.now() + 60000);
    original.user.name = 'tampered';
    original.tags.push('y');

    const retrieved = await driver.find(encrypted);
    assert.equal(retrieved.user.name, 'satou');
    assert.deepEqual(retrieved.tags, ['x']);

    retrieved.user.name = 'mutated';
    const secondGet = await driver.find(encrypted);
    assert.equal(secondGet.user.name, 'satou');
  });

  it('different app keys produce incompatible session blobs', async () => {
    const encrypted = await driver.save(null, { secret: 'data' }, Date.now() + 60000);
    Config.register('app', { key: 'different-app-key-32-chars-long!!' });
    const otherDriver = new StealthSessionDriver();
    const data = await otherDriver.find(encrypted);
    assert.equal(data, null);
  });

  it('gc completes cleanly without error', async () => {
    await assert.doesNotReject(async () => {
      await driver.gc();
    });
  });

  it('find returns null and logs diagnostic warning on decryption failure in debug mode', async () => {
    Config.register('app', { key: 'test-stealth-key-32-chars-minimum!', debug: true });
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    const originalLogger = getActiveLogger();
    setActiveLogger({
      debug: (...args) => warnings.push(args.join(' ')),
      warn: (...args) => warnings.push(args.join(' '))
    });
    try {
      const data = await driver.find('not:valid:data');
      assert.equal(data, null);
      assert.ok(warnings.some(w => w.includes('[session] failed to decrypt stealth session')));
    } finally {
      console.warn = originalWarn;
      setActiveLogger(originalLogger);
      Config.register('app', { debug: false });
    }
  });

  it('base SessionDriver declares expected save signature', async () => {
    const base = new SessionDriver();
    await assert.rejects(() => base.save('s1', {}, 1000, true), /save\(\) not implemented/);
  });
});