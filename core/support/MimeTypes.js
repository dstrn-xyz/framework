/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * MimeTypes - Extension to MIME type mapping
 * Centralizes all known MIME types used by the framework
 */
const MIME_TYPES = Object.freeze(Object.assign(Object.create(null), {
  js: 'application/javascript',
  mjs: 'application/javascript',
  cjs: 'application/javascript',
  css: 'text/css',
  html: 'text/html',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  json: 'application/json',
  wasm: 'application/wasm',
  txt: 'text/plain',
  csv: 'text/csv',
  pdf: 'application/pdf',
  ttf: 'font/ttf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  eot: 'application/vnd.ms-fontobject',
  otf: 'font/otf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  zip: 'application/zip',
  xml: 'application/xml',
  rss: 'application/rss+xml',
  atom: 'application/atom+xml',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  htm: 'text/html',
  md: 'text/markdown',
  m4v: 'video/mp4',
  heic: 'image/heic',
  heif: 'image/heif',
  rar: 'application/vnd.rar',
  mov: 'video/quicktime',
  gz: 'application/gzip',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
}));

const FALLBACK = 'application/octet-stream';

const CANONICAL_EXTENSIONS = Object.freeze(Object.assign(Object.create(null), {
  jpg: 'jpeg',
  htm: 'html',
  tif: 'tiff',
  m4v: 'mp4',
  heif: 'heic'
}));

function normalizeExtension(ext) {
  if (!ext || typeof ext !== 'string') return '';
  return (ext.charCodeAt(0) === 46 ? ext.slice(1) : ext).toLowerCase();
}

/**
 * canonical extension token for equivalent spellings (jpg folds to jpeg)
 * @param {string} ext - file extension with or without a leading dot
 * @returns {string} canonical extension, empty for invalid input
 */
export function canonicalExtension(ext) {
  const normalized = normalizeExtension(ext);
  return CANONICAL_EXTENSIONS[normalized] || normalized;
}

/**
 * mime type for an extension, undefined when the extension is not in the table
 * @param {string} ext - file extension with or without a leading dot
 * @returns {string|undefined} mime type string
 */
export function mimeForExtension(ext) {
  return MIME_TYPES[normalizeExtension(ext)];
}

const EXTENSION_BY_MIME = Object.create(null);
for (const [ext, mime] of Object.entries(MIME_TYPES)) {
  if (!Object.hasOwn(EXTENSION_BY_MIME, mime)) EXTENSION_BY_MIME[mime] = canonicalExtension(ext);
}
Object.assign(EXTENSION_BY_MIME, {
  'image/jpg': 'jpeg',
  'image/pjpeg': 'jpeg',
  'image/x-png': 'png',
  'image/x-ms-bmp': 'bmp',
  'image/vnd.microsoft.icon': 'ico',
  'application/x-pdf': 'pdf',
  'audio/mp3': 'mp3',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'application/x-rar-compressed': 'rar',
  'text/xml': 'xml',
  'application/xhtml+xml': 'html'
});
Object.freeze(EXTENSION_BY_MIME);

/**
 * canonical extension token for a mime type, including common alias mime types
 * @param {string} mime - mime type string
 * @returns {string|undefined} canonical extension
 */
export function extensionForMime(mime) {
  if (!mime || typeof mime !== 'string') return undefined;
  return EXTENSION_BY_MIME[mime.trim().toLowerCase()];
}

/**
 * guess mime type from file extension
 * @param {string} ext - file extension (without dot)
 * @returns {string} mime type string
 */
export function guessMime(ext) {
  return MIME_TYPES[normalizeExtension(ext)] || FALLBACK;
}