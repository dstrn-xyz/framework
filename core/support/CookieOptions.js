/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Config from './Config.js';
import Env from './Env.js';
import { getRequestCold } from '../http/RequestState.js';

export function buildCookieOptions(req, ttl = undefined, options = {}) {
  const sessionConfig = Config.get('session') || {};
  const configuredSecure = sessionConfig.secure ?? Config.get('session.secure');
  const secure = Env.parseBoolean(configuredSecure, req?.app?.env !== 'local');
  const sameSite = sessionConfig.same_site || sessionConfig.sameSite || Config.get('session.same_site', 'Lax');
  const path = sessionConfig.path || Config.get('session.path', '/');
  const domain = sessionConfig.domain || Config.get('session.domain');
  const httpOnly = options.httpOnly !== undefined && options.httpOnly !== null
    ? Env.parseBoolean(options.httpOnly, true)
    : Env.parseBoolean(sessionConfig.http_only ?? sessionConfig.httpOnly ?? Config.get('session.http_only', true), true);

  const opts = { httpOnly, secure, sameSite, path };
  if (domain) opts.domain = domain;
  if (options.withExpires) {
    const reqCold = getRequestCold(req);
    const effectiveTtl = ttl ?? reqCold?.pendingTtl;
    if (effectiveTtl !== undefined && effectiveTtl !== null) {
      opts.expires = new Date(Date.now() + effectiveTtl);
    } else if (reqCold?.sessionData?._exp) {
      opts.expires = new Date(reqCold.sessionData._exp);
    }
  }
  return opts;
}