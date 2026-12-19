/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import SessionDriver from './SessionDriver.js';
import Config from '../support/Config.js';

export default class MemorySessionDriver extends SessionDriver {
  constructor(options = {}) {
    super();
    this.maxSessions = options.maxSessions || parseInt(Config.get('session.maxSessions', 10000), 10) || 10000;
    this.sessions = new Map();
  }

  find(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    if (session.expires < Date.now()) {
      this.sessions.delete(sessionId);
      return null;
    }
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, session);
    return session.data ? structuredClone(session.data) : null;
  }

  save(sessionId, data, expiresAt, explicit = false) {
    const existing = this.sessions.get(sessionId);
    if (!existing && this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey !== undefined) this.sessions.delete(oldestKey);
    }
    const session = existing || { data: {}, expires: expiresAt };
    session.data = data ? structuredClone(data) : {};
    session.expires = (existing && !explicit) ? Math.max(existing.expires, expiresAt) : expiresAt;
    if (existing) this.sessions.delete(sessionId);
    this.sessions.set(sessionId, session);
    return true;
  }
  
  destroy(sessionId) {
    this.sessions.delete(sessionId);
    return true;
  }

  async gc() {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (session.expires < now) this.sessions.delete(id);
    }
  }
}