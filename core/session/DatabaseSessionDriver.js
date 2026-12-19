/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import SessionDriver from './SessionDriver.js';
import Hash from '../support/Hash.js';
import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import makeSchema from '../database/Schema.js';
import { serializeModelId } from '../support/ModelKey.js';
import { resolveGuardSessionKey } from './AuthResolver.js';

const KNOWN_EXPIRY_CAP = 10000;

export default class DatabaseSessionDriver extends SessionDriver {
  #tableChecked = false;
  #tableCheckPromise = null;
  #knownExpiry = new Map();

  /**
   * create a database session driver instance
   * @param {object} db - database connection instance
   */
  constructor(db) {
    super();
    this.db = db;
  }

  #trackExpiry(sessionId, expiresAt) {
    if (!this.#knownExpiry.has(sessionId) && this.#knownExpiry.size >= KNOWN_EXPIRY_CAP) {
      const oldest = this.#knownExpiry.keys().next().value;
      if (oldest !== undefined) this.#knownExpiry.delete(oldest);
    }
    this.#knownExpiry.set(sessionId, expiresAt);
  }

  /**
   * ensure sessions schema exists in database
   * @returns {Promise<void>}
   */
  async ensureTable() {
    if (this.#tableChecked) return;
    if (this.#tableCheckPromise) return this.#tableCheckPromise;
    this.#tableCheckPromise = (async () => {
      const schema = makeSchema(this.db);
      await schema.create('sessions', table => {
        table.string('id').primary();
        table.text('data');
        table.string('user_id', 255).index().nullable();
        table.bigInteger('expires_at').index();
      });
      this.#tableChecked = true;
    })().finally(() => {
      this.#tableCheckPromise = null;
    });
    return this.#tableCheckPromise;
  }

  /**
   * find and decrypt session by id
   * @param {string} sessionId - session identifier
   * @returns {Promise<object|null>} decrypted session payload or null
   */
  async find(sessionId) {
    await this.ensureTable();
    const rows = await this.db.query('SELECT data, user_id, expires_at FROM sessions WHERE id = ?', [sessionId]);
    if (!rows.length) return null;
    const session = rows[0];
    if (session.expires_at < Date.now()) {
      await this.destroy(sessionId);
      return null;
    }
    this.#trackExpiry(sessionId, session.expires_at);
    try {
      const decrypted = Hash.decrypt(session.data, Hash.encryptionKey());
      if (!decrypted) {
        this.#logDecryptionFailure(sessionId);
        return null;
      }
      return JSON.parse(decrypted);
    } catch (e) {
      this.#logDecryptionFailure(sessionId, e);
      return null;
    }
  }

  #logDecryptionFailure(sessionId, err = null) {
    if (!Config.get('app.debug')) return;
    const detail = err ? `: ${err.message}` : '';
    const msg = `[session] failed to decrypt session ${Hash.fingerprint(String(sessionId)).slice(0, 8)}${detail}`;
    if (globalThis.Log?.debug) globalThis.Log.debug(msg);
    else console.warn(msg);
  }

  #extractUserId(data) {
    if (!data || typeof data !== 'object') return null;
    const authConfig = Config.get('auth');
    const defaultGuard = authConfig?.default || 'web';
    const guard = authConfig?.guards?.[defaultGuard];
    const defaultKey = resolveGuardSessionKey(defaultGuard, defaultGuard, guard);
    let raw = null;
    if (data[defaultKey] !== undefined && data[defaultKey] !== null) {
      raw = data[defaultKey];
    } else if (authConfig?.guards && typeof authConfig.guards === 'object') {
      for (const [name, g] of Object.entries(authConfig.guards)) {
        if (name === defaultGuard) continue;
        const k = resolveGuardSessionKey(name, defaultGuard, g);
        if (data[k] !== undefined && data[k] !== null) {
          raw = data[k];
          break;
        }
      }
    }
    if (raw === null) return null;
    if (typeof raw === 'object') {
      const serialized = serializeModelId(raw);
      return serialized || null;
    }
    return String(raw);
  }

  /**
   * encrypt and persist session record
   * @param {string} sessionId - session identifier
   * @param {object} data - session payload
   * @param {number} expiresAt - unix timestamp in milliseconds
   * @param {boolean} [explicit=false] - override existing expiry timestamp
   * @returns {Promise<boolean>} success
   */
  async save(sessionId, data, expiresAt, explicit = false) {
    await this.ensureTable();
    const userId = this.#extractUserId(data);
    let dataStr;
    try {
      dataStr = JSON.stringify(data);
    } catch (err) {
      throw new DiagnosticError('session data could not be serialized to json', {
        cause: err
      });
    }
    const encrypted = Hash.encrypt(dataStr, Hash.encryptionKey());

    if (!explicit) {
      const known = this.#knownExpiry.get(sessionId);
      if (known !== undefined) {
        if (known > expiresAt) {
          expiresAt = known;
        }
        this.#knownExpiry.delete(sessionId);
      } else {
        const existing = await this.db.query('SELECT expires_at FROM sessions WHERE id = ?', [sessionId]);
        if (existing.length > 0 && existing[0].expires_at > expiresAt) {
          expiresAt = existing[0].expires_at;
        }
      }
    } else {
      this.#knownExpiry.delete(sessionId);
    }

    const sql = this.db.grammar.compileUpsert(
      'sessions',
      ['id', 'data', 'user_id', 'expires_at'],
      ['data', 'user_id', 'expires_at'],
      ['id']
    );
    await this.db.query(sql, [sessionId, encrypted, userId, expiresAt]);

    this.#trackExpiry(sessionId, expiresAt);
    return true;
  }

  /**
   * delete session record by id
   * @param {string} sessionId - session identifier
   * @returns {Promise<boolean>} success
   */
  async destroy(sessionId) {
    this.#knownExpiry.delete(sessionId);
    await this.ensureTable();
    await this.db.query('DELETE FROM sessions WHERE id = ?', [sessionId]);
    return true;
  }

  /**
   * remove expired sessions from database
   * @returns {Promise<void>}
   */
  async gc() {
    await this.ensureTable();
    await this.db.query('DELETE FROM sessions WHERE expires_at < ?', [Date.now()]);
  }
}