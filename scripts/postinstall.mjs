/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import child_process from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import TemplateManager from '../console/TemplateManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

try {
  const fetchScript = path.join(rootDir, 'dfws', 'fetch.mjs');
  child_process.execFileSync(process.execPath, [fetchScript], { stdio: 'inherit', timeout: 180000 });
} catch (err) {
  console.log('[native] native binary fetch skipped or failed, falling back to http transport');
}

try {
  console.log('[template] caching base project template...');
  await TemplateManager.fetchAndCacheTemplate();
  console.log('[template] base project template cached successfully');
} catch (err) {
  console.log('[template] template fetch skipped or failed:', err.message);
}