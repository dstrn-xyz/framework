/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import SessionDriver from './SessionDriver.js';
import Hash from '../support/Hash.js';
import Config from '../support/Config.js';

export default class StealthSessionDriver extends SessionDriver {
  async find(sessionId) {
    try {
      const decrypted = Hash.decrypt(sessionId, Hash.encryptionKey());
      if (!decrypted) {
        this.#logDecryptionFailure();
        return null;
      }
      const data = JSON.parse(decrypted);
      // expiry lives inside the payload because a stateless cookie cannot be expired server side
      if (data._exp && data._exp < Date.now()) return null;
      return data;
    } catch (e) {
      this.#logDecryptionFailure(e);
      return null;
    }
  }

  #logDecryptionFailure(err = null) {
    if (!Config.get('app.debug')) return;
    const detail = err ? `: ${err.message}` : '';
    const msg = `[session] failed to decrypt stealth session${detail}`;
    if (globalThis.Log?.debug) globalThis.Log.debug(msg);
    else console.warn(msg);
  }

  // the session travels inside the encrypted cookie value itself so there is no server side store, destroy and gc are no ops by design
  async save(sessionId, data, expiresAt, explicit = false) {
    if (data && data._exp && data._exp > expiresAt && !explicit) {
      expiresAt = data._exp;
    }
    const payload = (data && typeof data === 'object') ? { ...data, _exp: expiresAt } : { _exp: expiresAt };
    return Hash.encrypt(JSON.stringify(payload), Hash.encryptionKey());
  }

  async destroy(sessionId) {
    // stealth cookies cannot be revoked server side so destroy is a no op by design
    return true;
  }

  async gc() { }
}