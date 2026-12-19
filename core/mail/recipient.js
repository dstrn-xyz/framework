/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

function cleanHeaderString(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(/[\r\n]/g, '').trim();
}

export function normalizeRecipient(recipient) {
  if (!recipient) return null;
  if (typeof recipient === 'string') return cleanHeaderString(recipient);
  if (typeof recipient === 'object') {
    const addr = recipient.address || recipient.email;
    if (addr) {
      const cleanAddr = cleanHeaderString(addr);
      return recipient.name
        ? { address: cleanAddr, name: cleanHeaderString(recipient.name) }
        : cleanAddr;
    }
  }
  return cleanHeaderString(recipient);
}

export function appendRecipients(targetList, recipient) {
  if (Array.isArray(recipient)) {
    for (const r of recipient) {
      const item = normalizeRecipient(r);
      if (item) targetList.push(item);
    }
  } else if (recipient) {
    const item = normalizeRecipient(recipient);
    if (item) targetList.push(item);
  }
  return targetList;
}

export function formatRecipient(recipient) {
  if (!recipient) return '';
  if (typeof recipient === 'string') return cleanHeaderString(recipient);
  if (typeof recipient === 'object') {
    const addr = cleanHeaderString(recipient.address || recipient.email);
    if (recipient.name && addr) {
      const escapedName = cleanHeaderString(recipient.name).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      return `"${escapedName}" <${addr}>`;
    }
    return addr || '';
  }
  return cleanHeaderString(recipient);
}

export function extractRecipientAddress(recipient) {
  if (!recipient) return '';
  const raw = typeof recipient === 'object'
    ? (recipient.address || recipient.email || '')
    : recipient;
  const str = String(raw);
  const match = str.match(/<([^>]+)>/);
  return cleanHeaderString(match ? match[1] : str);
}

export function formatRecipientList(recipients) {
  if (!recipients) return '';
  if (Array.isArray(recipients)) {
    return recipients.map(formatRecipient).filter(Boolean).join(', ');
  }
  return formatRecipient(recipients);
}

export function extractAddressList(recipients) {
  if (!recipients) return [];
  if (Array.isArray(recipients)) {
    return recipients.map(extractRecipientAddress).filter(Boolean);
  }
  const addr = extractRecipientAddress(recipients);
  return addr ? [addr] : [];
}
