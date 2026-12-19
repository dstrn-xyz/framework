/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Hash from '../core/support/Hash.js';
import Config from '../core/support/Config.js';
import { resetEncryptionKeyCache } from './_internals.js';

describe('Hash', () => {
  beforeEach(() => {
    Config.register('app', { key: 'test-secret-key-for-hashing' });
  });

  describe('make and verify', () => {
    it('make returns a bcrypt hash string', async () => {
      const hashed = await Hash.make('password123');
      assert.equal(typeof hashed, 'string');
      assert.ok(hashed.startsWith('$2'));
    });

    it('verify matches correct password', async () => {
      const hashed = await Hash.make('mypassword');
      const valid = await Hash.verify('mypassword', hashed);
      assert.equal(valid, true);
    });

    it('verify rejects wrong password', async () => {
      const hashed = await Hash.make('mypassword');
      const valid = await Hash.verify('wrongpass', hashed);
      assert.equal(valid, false);
    });

    it('make rejects strings longer than 72 chars', async () => {
      await assert.rejects(
        () => Hash.make('a'.repeat(73)),
        { message: 'invalid password' }
      );
    });

    it('make rejects non string input', async () => {
      await assert.rejects(() => Hash.make(12345));
    });

    it('verify returns false for non string inputs', async () => {
      assert.equal(await Hash.verify(null, 'hash'), false);
      assert.equal(await Hash.verify('val', null), false);
    });
  });

  describe('fast', () => {
    it('is deterministic', () => {
      const h1 = Hash.fast('test-value');
      const h2 = Hash.fast('test-value');
      assert.equal(h1, h2);
    });

    it('different inputs produce different hashes', () => {
      const h1 = Hash.fast('value-a');
      const h2 = Hash.fast('value-b');
      assert.notEqual(h1, h2);
    });

    it('returns 64 char hex string', () => {
      const h = Hash.fast('test');
      assert.equal(h.length, 64);
      assert.ok(/^[0-9a-f]+$/.test(h));
    });

    it('updates pepper when application key changes', () => {
      const originalKey = Config.get('app.key');
      const hashA = Hash.fast('test-payload');
      Config.register('app', { key: 'new_rotated_key_1234567890123456' });
      const hashB = Hash.fast('test-payload');
      assert.notEqual(hashA, hashB);
      Config.register('app', { key: originalKey });
      const hashC = Hash.fast('test-payload');
      assert.equal(hashA, hashC);
    });
  });

  describe('random', () => {
    it('returns hex string of correct length', () => {
      const r = Hash.random(16);
      assert.equal(r.length, 32);
      assert.ok(/^[0-9a-f]+$/.test(r));
    });

    it('two calls produce different values', () => {
      const r1 = Hash.random();
      const r2 = Hash.random();
      assert.notEqual(r1, r2);
    });

    it('respects encoding parameter', () => {
      const r = Hash.random(16, 'base64');
      assert.equal(typeof r, 'string');
      assert.ok(r.length > 0);
    });
  });

  describe('encrypt and decrypt', () => {
    const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    it('round trip produces original plaintext', () => {
      const encrypted = Hash.encrypt('secret message', key);
      const decrypted = Hash.decrypt(encrypted, key);
      assert.equal(decrypted, 'secret message');
    });

    it('encrypted output differs from plaintext', () => {
      const encrypted = Hash.encrypt('hello', key);
      assert.notEqual(encrypted, 'hello');
    });

    it('tampered ciphertext returns null', () => {
      const encrypted = Hash.encrypt('hello', key);
      const tampered = (encrypted.startsWith('ff') ? '00' : 'ff') + encrypted.slice(2);
      const decrypted = Hash.decrypt(tampered, key);
      assert.equal(decrypted, null);
    });

    it('encrypts and decrypts empty string successfully', () => {
      const encrypted = Hash.encrypt('', key);
      const decrypted = Hash.decrypt(encrypted, key);
      assert.strictEqual(decrypted, '');
    });

    it('throws diagnostic error when encryption key length is invalid', () => {
      assert.throws(
        () => Hash.encrypt('hello', 'too-short'),
        /invalid encryption key length/
      );
    });

    it('throws diagnostic error when plaintext input is not a string', () => {
      for (const bad of [123, null, undefined, { a: 1 }]) {
        assert.throws(
          () => Hash.encrypt(bad, key),
          (err) => {
            assert.equal(err.isDiagnostic, true);
            assert.equal(err.for, 'text');
            return true;
          }
        );
      }
    });

    it('returns null when decryption key length is invalid', () => {
      const encrypted = Hash.encrypt('hello', key);
      const decrypted = Hash.decrypt(encrypted, 'invalid-key');
      assert.equal(decrypted, null);
    });

    it('returns null when ciphertext has extra colon delimited segments', () => {
      const encrypted = Hash.encrypt('hello', key);
      const tampered = `${encrypted}:extra`;
      assert.equal(Hash.decrypt(tampered, key), null);
    });
  });

  describe('fingerprint', () => {
    it('is deterministic', () => {
      assert.equal(Hash.fingerprint('test'), Hash.fingerprint('test'));
    });

    it('different inputs differ', () => {
      assert.notEqual(Hash.fingerprint('a'), Hash.fingerprint('b'));
    });

    it('returns 40-char hex sha1', () => {
      const fp = Hash.fingerprint('test');
      assert.equal(fp.length, 40);
      assert.ok(/^[0-9a-f]+$/.test(fp));
    });
  });

  describe('cyrb53', () => {
    it('is deterministic', () => {
      assert.equal(Hash.cyrb53('test'), Hash.cyrb53('test'));
    });

    it('seed changes output', () => {
      assert.notEqual(Hash.cyrb53('test', 0), Hash.cyrb53('test', 1));
    });

    it('returns a base 36 string', () => {
      const h = Hash.cyrb53('hello');
      assert.equal(typeof h, 'string');
      assert.ok(/^[0-9a-z]+$/.test(h));
    });
  });

  describe('safeCompare', () => {
    it('returns true for matching strings', () => {
      assert.equal(Hash.safeCompare('admin', 'admin'), true);
      assert.equal(Hash.safeCompare('', ''), true);
      assert.equal(Hash.safeCompare('long-password-123456', 'long-password-123456'), true);
    });

    it('returns false for mismatched strings', () => {
      assert.equal(Hash.safeCompare('admin', 'admin2'), false);
      assert.equal(Hash.safeCompare('admin', 'adm'), false);
      assert.equal(Hash.safeCompare('admin', ''), false);
    });

    it('returns false for non string types', () => {
      assert.equal(Hash.safeCompare(null, 'admin'), false);
      assert.equal(Hash.safeCompare('admin', undefined), false);
      assert.equal(Hash.safeCompare(123, 123), false);
      assert.equal(Hash.safeCompare({}, {}), false);
    });
  });

  describe('encryptionKey', () => {
    it('caches derived encryption key across repeated calls', () => {
      Config.register('app', { key: 'test-app-key-longer-than-32-chars-ok' });
      resetEncryptionKeyCache();
      const k1 = Hash.encryptionKey();
      const k2 = Hash.encryptionKey();
      assert.equal(k1, k2);
      assert.equal(typeof k1, 'string');
    });
  });
});


