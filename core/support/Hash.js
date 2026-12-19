/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from "crypto";
import Config from "./Config.js";
import DiagnosticError from "../diagnostics/DiagnosticError.js";
import { lazyImport } from './Lazy.js';
import { registerHashResetters } from './RuntimeRegistry.js';

const PEPPER_UNSET = Symbol("pepper.unset");
let pepperCache = PEPPER_UNSET;
let cachedPepperInput = null;
let cachedKeyInput = null;
let cachedEncryptionKey = null;

function resetPepperCache() {
  pepperCache = PEPPER_UNSET;
  cachedPepperInput = null;
  cachedKeyInput = null;
  cachedEncryptionKey = null;
}

function resetEncryptionKeyCache() {
  cachedKeyInput = null;
  cachedEncryptionKey = null;
}

registerHashResetters({ resetPepperCache, resetEncryptionKeyCache });

/**
 * hash plaintext password (12 rounds)
 * @param {string} value - plaintext password (max 72 chars)
 * @returns {Promise<string>} bcrypt hash
 */
async function make(value) {
  const byteLen = typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0;
  if (typeof value !== 'string' || byteLen > 72) {
    throw new DiagnosticError(
      `invalid password`,
      {
        for: 'value',
        received: typeof value === 'string' ? `<string, ${byteLen} bytes>` : typeof value,
        expected: 'a string of at most 72 bytes',
        tip: 'bcrypt truncates inputs over 72 bytes; trim long passwords or switch to Hash.fast() for non password tokens'
      }
    );
  }
  const bcrypt = await lazyImport('bcrypt');
  const salt = await bcrypt.genSalt(12);
  return bcrypt.hash(value, salt);
}

/**
 * compare a plaintext value against hash
 * @param {string} value - plaintext input
 * @param {string} hash - bcrypt hash to compare against
 * @returns {Promise<boolean>}
 */
async function verify(value, hash) {
  if (typeof value !== 'string' || typeof hash !== 'string') {
    return false;
  }
  if (Buffer.byteLength(value, 'utf8') > 72) {
    return false;
  }
  try {
    const bcrypt = await lazyImport('bcrypt');
    return await bcrypt.compare(value, hash);
  } catch (err) {
    return false;
  }
}

/**
 * deterministic fast hash using sha256 and server side pepper
 * useful for high entropy tokens allowing exact database lookups
 * throws if APP_KEY is not configured
 * @param {string} value - value to hash
 * @returns {string} hex digest
 */
function fast(value) {
  const key = Config.get('app.key');
  if (!key) {
    throw new DiagnosticError(
      `APP_KEY is not configured`,
      {
        for: 'app.key',
        received: Config.get('app.key'),
        expected: 'a non empty string in app.key (set via APP_KEY env var)',
        tip: 'run "dstrn key:generate" and copy APP_KEY into your .env file'
      }
    );
  }
  if (key !== cachedPepperInput || pepperCache === PEPPER_UNSET) {
    cachedPepperInput = key;
    pepperCache = key;
  }
  return crypto.createHmac('sha256', pepperCache).update(String(value)).digest('hex');
}

/**
 * generate cryptographically secure random string
 * @param {number} [bytes=32] - number of random bytes
 * @param {string} [encoding='hex'] - output encoding (hex, base64, etc.)
 * @returns {string}
 */
function random(bytes = 32, encoding = 'hex') {
  return crypto.randomBytes(bytes).toString(encoding);
}

/**
 * encrypt string using aes-256-gcm
 * @param {string} text - plaintext to encrypt
 * @param {string} key - 32 byte hex key
 * @returns {string} encrypted string (iv:authTag:ciphertext)
 */
function encrypt(text, key) {
  if (typeof text !== 'string') {
    throw new DiagnosticError(
      'invalid plaintext input, text must be a string',
      {
        for: 'text',
        received: text === null ? 'null' : typeof text,
        expected: 'a string',
        tip: 'convert non string values (e.g. JSON.stringify) before calling Hash.encrypt()'
      }
    );
  }
  if (typeof key !== 'string' || key.length !== 64) {
    throw new DiagnosticError(
      'invalid encryption key length, key must be a 32-byte hex string',
      {
        for: 'key',
        received: typeof key === 'string' ? `${key.length} characters` : typeof key,
        expected: 'a 64-character hex string (32 bytes)',
        tip: 'use Hash.encryptionKey() to derive a valid key from APP_KEY'
      }
    );
  }
  const keyBuf = Buffer.from(key, 'hex');
  if (keyBuf.length !== 32) {
    throw new DiagnosticError(
      'invalid encryption key format, key must be a valid hex string',
      {
        for: 'key',
        received: 'invalid hex encoding',
        expected: 'a 64-character hex string (32 bytes)',
        tip: 'use Hash.encryptionKey() to derive a valid key from APP_KEY'
      }
    );
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * decrypt string using aes-256-gcm
 * @param {string} hash - encrypted string (iv:authTag:ciphertext)
 * @param {string} key - 32 byte hex key
 * @returns {string|null} plaintext or null on failure
 */
function decrypt(hash, key) {
  try {
    if (typeof hash !== 'string' || typeof key !== 'string' || key.length !== 64) return null;
    let raw = hash.trim();
    if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
    if (raw.includes('%3A') || raw.includes('%3a')) {
      try { raw = decodeURIComponent(raw); } catch {}
    }
    const parts = raw.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, authTagHex, encryptedHex] = parts;
    if (!ivHex || !authTagHex || encryptedHex === undefined) return null;
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    if (iv.length !== 12 || authTag.length !== 16) return null;
    const keyBuf = Buffer.from(key, 'hex');
    if (keyBuf.length !== 32) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (e) {
    return null;
  }
}

/**
 * generate fingerprint hash
 * should only be used for non security purposes like generating short identifiers, cache keys, or checksums
 * @param {string} value - value to hash
 * @returns {string} sha1 hash
 */
function fingerprint(value) {
  return crypto
    .createHash('sha1')
    .update(value)
    .digest('hex');
}

/**
 * cyrb53 hash function
 * @param {string} str - value to hash
 * @param {number} [seed=0] - seed value
 * @returns {string} 36 character hash
 */
function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed,
    h2 = 0x41c6ce57 ^ seed;

  for (let i = 0, ch; i < str.length; i++) {
    ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }

  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);

  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);

  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * compare two strings in constant time
 * @param {string} a - first string
 * @param {string} b - second string
 * @returns {boolean} true only when both inputs are equal strings
 */
function safeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * derive the shared encryption key from an app key
 * @param {string} [appKey=null] - app key, falls back to the app.key config value
 * @returns {string} hex sha256 digest of the app key
 * @throws {DiagnosticError} when no app key is configured
 */
function encryptionKey(appKey = null) {
  const key = appKey || Config.get('app.key');
  if (!key) {
    throw new DiagnosticError(
      'APP_KEY is not configured, encryption requires a secure key',
      {
        for: 'app.key',
        received: key,
        expected: 'a non empty string in app.key (set via APP_KEY env var)',
        tip: 'run "dstrn key:generate" and copy APP_KEY into your .env file'
      }
    );
  }
  if (key === cachedKeyInput && cachedEncryptionKey) {
    return cachedEncryptionKey;
  }
  cachedKeyInput = key;
  cachedEncryptionKey = crypto.createHash('sha256').update(key).digest('hex');
  return cachedEncryptionKey;
}

export { make, verify, fast, random, encrypt, decrypt, fingerprint, cyrb53, safeCompare, encryptionKey };
export default { make, verify, fast, random, encrypt, decrypt, fingerprint, cyrb53, safeCompare, encryptionKey };