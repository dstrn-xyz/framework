/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { realpathSync, existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import CacheBuster from '../views/CacheBuster.js';
import LruMap from '../support/LruMap.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const coreDir = path.resolve(__dirname, '..');
let FRAMEWORK_CORE_REAL = coreDir;
try {
  FRAMEWORK_CORE_REAL = realpathSync(coreDir);
} catch { }

function classifyFrame(framePath, app) {
  if (!framePath) return null;
  const normalized = framePath.replace(/\\/g, '/');
  if (normalized.includes('view:///')) return 'view';
  if (normalized.includes('/config/')) return 'config';
  if (normalized.includes('/controllers/')) return 'controller';
  if (normalized.includes('/middlewares/')) return 'middleware';
  if (normalized.includes('/models/')) return 'model';
  if (normalized.includes('/routes/')) return 'route';
  if (normalized.includes('/jobs/')) return 'job';
  if (normalized.includes('/console/')) return 'command';
  if (normalized.includes('/migrations/')) return 'migration';
  if (normalized.includes('/seeders/')) return 'seeder';
  if (normalized.includes('/storage/framework/hot/')) return null;
  const base = resolveBasePath([app?.basePath, Config.get('app.basePath')]);
  if (normalized.includes(base.replace(/\\/g, '/'))) return 'app';
  return null;
}

function findLineMapEntry(lineMap, frameLine) {
  return lineMap && lineMap[frameLine] ? lineMap[frameLine] : null;
}

function translateViewLine(frameLine, frameText, app) {
  try {
    const viewMatch = frameText.match(/view:\/\/\/([^:]+)\.d/);
    if (!viewMatch) return null;
    const viewName = viewMatch[1];
    const views = app?.views;
    if (!views?.compiledCache) return null;

    const cached = views.compiledCache.get(viewName);
    if (cached?.lineMap) {
      const match = findLineMapEntry(cached.lineMap, frameLine);
      if (match) return match;
    }

    return null;
  } catch {
    return null;
  }
}

function readViewSourceLine(filePath, lineNum, projectRoot, viewSourceCache) {
  const idx = parseInt(lineNum, 10) - 1;
  if (isNaN(idx) || idx < 0) return '';
  try {
    const fullPath = path.isAbsolute(filePath) ? filePath : path.join(projectRoot, filePath);
    let lines = viewSourceCache?.get(fullPath);
    if (lines === undefined) {
      if (!existsSync(fullPath)) {
        viewSourceCache?.set(fullPath, null);
        return '';
      }
      lines = readFileSync(fullPath, 'utf8').split('\n');
      viewSourceCache?.set(fullPath, lines);
    }
    if (!lines) return '';
    return idx < lines.length ? lines[idx].trim() : '';
  } catch {
    return '';
  }
}

function resolveViewFrame(frameInfo, l, err, projectRoot, app, viewSourceCache) {
  if (err?.viewFile && err?.viewLine) {
    frameInfo.filePath = err.viewFile;
    frameInfo.lineNum = String(err.viewLine);
    frameInfo.fnName = err.viewExpr || readViewSourceLine(frameInfo.filePath, frameInfo.lineNum, projectRoot, viewSourceCache);
    return;
  }

  const trans = translateViewLine(parseInt(frameInfo.lineNum, 10), l, app);
  if (trans?.line) frameInfo.lineNum = String(trans.line);
  if (trans?.file) frameInfo.filePath = `view:///${trans.file}.d`;
  if (trans?.expr) frameInfo.fnName = trans.expr;

  const viewMatch = frameInfo.filePath.match(/view:\/\/\/([^:]+)\.d/);
  if (viewMatch) {
    let viewsRoot = app?.views?.viewsRoot || path.join(resolveBasePath([app?.basePath, Config.get('app.basePath')]), 'views');
    if (viewsRoot.startsWith(projectRoot)) {
      viewsRoot = viewsRoot.replace(projectRoot + path.sep, '');
    }
    frameInfo.filePath = path.join(viewsRoot, viewMatch[1].replace(/\./g, '/') + '.d');
  }

  if (!frameInfo.fnName || frameInfo.fnName.includes('[as fn]') || frameInfo.fnName === 'eval' || frameInfo.fnName.startsWith('Object.')) {
    frameInfo.fnName = err?.viewExpr || readViewSourceLine(frameInfo.filePath, frameInfo.lineNum, projectRoot, viewSourceCache);
  }
}

function parseFrameLocation(l, projectRoot, projectRootReal) {
  let fnName = '';
  let filePath = '';
  let lineNum = '';
  const parenMatch = l.match(/^at\s+(.+?)\s+\((.+)\)$/);
  if (parenMatch) {
    fnName = parenMatch[1].replace(/^async\s+/, '');
    const locParts = parenMatch[2].split(':');
    lineNum = locParts.length >= 2 ? locParts[locParts.length - 2] : '';
    filePath = locParts.slice(0, -2).join(':').replace(/^file:\/\//, '');
  } else {
    const simpleMatch = l.match(/^at\s+(.+)$/);
    if (simpleMatch) {
      const locParts = simpleMatch[1].split(':');
      lineNum = locParts.length >= 2 ? locParts[locParts.length - 2] : '';
      filePath = locParts.slice(0, -2).join(':').replace(/^file:\/\//, '');
    }
  }

  if (filePath.startsWith(projectRoot + path.sep)) {
    filePath = filePath.slice(projectRoot.length + 1);
  } else if (filePath.startsWith(projectRootReal + path.sep)) {
    filePath = filePath.slice(projectRootReal.length + 1);
  }

  return { fnName, filePath, lineNum };
}

/**
 * strip framework internal frames and normalize file paths and view lines
 * @param {string} stack
 * @param {Error|null} [err=null]
 * @param {object} [ctx={}]
 * @returns {Array<object>}
 */
export function cleanStack(stack, err = null, ctx = {}) {
  if (!stack) return [];
  const { app = null, viewSourceCache = new LruMap(100) } = ctx;
  const lines = stack.split('\n');
  const projectRoot = resolveBasePath([app?.basePath, Config.get('app.basePath')]);
  let projectRootReal = projectRoot;
  try {
    projectRootReal = realpathSync(projectRoot);
  } catch { }

  const cleaned = lines.filter(line => {
    const l = line.trim();
    if (!l.startsWith('at ')) return true;
    if (l.includes('view:///')) return true;
    if (l.includes(projectRoot) && !l.includes(coreDir) && !l.includes(FRAMEWORK_CORE_REAL) && !l.includes('node_modules')) return true;
    if (l.includes(projectRootReal) && !l.includes(coreDir) && !l.includes(FRAMEWORK_CORE_REAL) && !l.includes('node_modules')) return true;
    if (l.includes('/storage/framework/hot/')) return true;
    return false;
  }).map(line => {
    let l = line.trim();
    if (!l.startsWith('at ')) return l;

    l = l.replace(/\b(async )?Proxy\./g, '$1');
    l = l.replace(/\b(async )?eval /g, '');
    l = l.replace(/\s+\(\)$/g, '');

    if (l.includes('/storage/framework/hot/') || l.includes('storage/framework/hot/') || l.includes('.hot.')) {
      l = CacheBuster.resolve(l, projectRoot);
    }

    return l;
  });

  const frames = cleaned.map(l => {
    if (!l.startsWith('at ')) return null;
    const category = classifyFrame(l, app);
    if (!category) return null;

    const frameInfo = parseFrameLocation(l, projectRoot, projectRootReal);
    if (category === 'view' && frameInfo.lineNum) {
      resolveViewFrame(frameInfo, l, err, projectRoot, app, viewSourceCache);
    }

    if (frameInfo.fnName.includes('[as fn]') || frameInfo.fnName === 'Object.<anonymous>' || frameInfo.fnName === '<anonymous>' || frameInfo.fnName === 'eval') {
      frameInfo.fnName = '';
    }

    if (frameInfo.filePath.startsWith('file://')) {
      try {
        frameInfo.filePath = fileURLToPath(frameInfo.filePath.replace(/\?t=\d+(\.\d+)?/, ''));
      } catch {
        frameInfo.filePath = frameInfo.filePath.slice('file://'.length);
      }
    }
    frameInfo.filePath = frameInfo.filePath.replace(/\?t=\d+(\.\d+)?/, '');
    frameInfo.filePath = frameInfo.filePath.replace(projectRoot + path.sep, '');
    frameInfo.filePath = frameInfo.filePath.replace(projectRootReal + path.sep, '');
    return { category, fnName: frameInfo.fnName, filePath: frameInfo.filePath, lineNum: frameInfo.lineNum, raw: l };
  }).filter(Boolean);

  const deduped = [];
  for (let i = 0; i < frames.length; i++) {
    const curr = frames[i];
    const prev = deduped[deduped.length - 1];
    if (prev && prev.filePath === curr.filePath && prev.lineNum === curr.lineNum) {
      if (!prev.fnName && curr.fnName) {
        prev.fnName = curr.fnName;
      }
      continue;
    }
    deduped.push(curr);
  }
  return deduped;
}
