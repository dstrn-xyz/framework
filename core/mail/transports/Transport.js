/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export default class Transport {
  static resolveTimeout(options = {}, cap, fallback = 15000, zeroAsFallback = false) {
    const parsed = parseInt(options.timeout, 10);
    if (Number.isNaN(parsed)) return fallback;
    if (zeroAsFallback && parsed === 0) return fallback;
    return Math.min(parsed, cap);
  }

  static async readCappedText(response, maxBytes = 65536) {
    try {
      if (response?.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
            if (total + chunk.length > maxBytes) {
              chunks.push(chunk.subarray(0, maxBytes - total));
              await reader.cancel().catch(() => {});
              break;
            }
            chunks.push(chunk);
            total += chunk.length;
          }
        } finally {
          reader.releaseLock();
        }
        return Buffer.concat(chunks).toString('utf8');
      }
      if (typeof response?.text === 'function') {
        return (await response.text()).slice(0, maxBytes);
      }
      return '';
    } catch {
      return '';
    }
  }

  timeoutSignal() {
    return this.timeout > 0 && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(Math.min(this.timeout, 4294967295))
      : undefined;
  }

  static makeReceipt(messageId, accepted, rejected = []) {
    return { messageId, accepted, rejected };
  }

  async send(mailMessage) {
    throw new Error('send method must be implemented by transport driver');
  }
}
