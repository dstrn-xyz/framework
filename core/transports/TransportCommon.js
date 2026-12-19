/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export function readHeaders(nativeReq) {
  const headers = {};
  if (!nativeReq) return headers;
  try {
    if (typeof nativeReq.getHeaders === 'function') {
      Object.assign(headers, nativeReq.getHeaders());
    } else if (typeof nativeReq.forEach === 'function') {
      nativeReq.forEach((key, value) => { headers[key] = value; });
    }
  } catch {
    // native request stack frame might have unwound
  }
  return headers;
}

// shared redirect host resolution for both transports
// signature: resolveRedirectHost(hostHeader, appUrl) returns a sanitized host for https redirect urls
// bracketed ipv6 literals keep their brackets and lose any port suffix
// empty or invalid host headers fall back to the app.url hostname then localhost
export function resolveRedirectHost(hostHeader, appUrl) {
  let host = typeof hostHeader === 'string' ? hostHeader.replace(/[\r\n]/g, '').trim() : '';
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end !== -1) return host.slice(0, end + 1);
    host = host.slice(1);
  }
  host = host.replace(/[^a-zA-Z0-9.\-:]/g, '');
  const colonCount = host.split(':').length - 1;
  if (colonCount >= 2) {
    // unbracketed ipv6 has no separable port suffix so the whole literal is bracketed
    return `[${host}]`;
  }
  if (colonCount === 1) {
    host = host.slice(0, host.indexOf(':'));
  }
  if (!host) {
    const fallbackUrl = typeof appUrl === 'string' ? appUrl : '';
    if (fallbackUrl) {
      try {
        const parsed = new URL(fallbackUrl).hostname.replace(/[\r\n]/g, '');
        host = parsed.includes(':') && !parsed.startsWith('[') ? `[${parsed}]` : parsed;
      } catch { }
    }
    if (!host) host = 'localhost';
  }
  return host;
}

export function readContentType(nativeReq) {
  if (!nativeReq) return '';
  try {
    if (typeof nativeReq.getHeader === 'function') {
      return nativeReq.getHeader('content-type') || '';
    }
    const headers = readHeaders(nativeReq);
    return headers['content-type'] || '';
  } catch {
    // native request stack frame might have unwound
    return '';
  }
}