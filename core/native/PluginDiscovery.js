/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

export const PLUGIN_FILES = Object.freeze({
  js: 'index.js',
  swift: 'Plugin.swift',
  kt: 'Plugin.kt',
  rs: 'Plugin.rs',
});

const NAME_PATTERN = /^[a-z][a-z0-9]*$/;

export function isNameValid(name) {
  return NAME_PATTERN.test(name);
}

export function readSource(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function existsNonEmpty(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    return stat.size > 0;
  } catch {
    return false;
  }
}

export function pluginDir(pluginsRoot, name) {
  return path.join(pluginsRoot, name);
}

export function discoverOne(pluginDir) {
  const name = path.basename(pluginDir);
  if (!isNameValid(name)) {
    return { name, valid: false, reason: 'invalid name (lowercase alphanumeric only)', path: pluginDir };
  }

  const jsPath = path.join(pluginDir, PLUGIN_FILES.js);
  const hasJs = existsNonEmpty(jsPath);
  const swiftPath = path.join(pluginDir, PLUGIN_FILES.swift);
  const ktPath = path.join(pluginDir, PLUGIN_FILES.kt);
  const rsPath = path.join(pluginDir, PLUGIN_FILES.rs);

  if (!hasJs) {
    return {
      name,
      valid: false,
      reason: `missing or empty js implementation (${PLUGIN_FILES.js})`,
      path: pluginDir,
      files: { js: null, swift: null, kt: null, rs: null },
    };
  }

  return {
    name,
    valid: true,
    path: pluginDir,
    files: {
      js: jsPath,
      swift: existsNonEmpty(swiftPath) ? swiftPath : null,
      kt: existsNonEmpty(ktPath) ? ktPath : null,
      rs: existsNonEmpty(rsPath) ? rsPath : null,
    },
  };
}

export function discover(pluginsRoot) {
  if (!pluginsRoot || !fs.existsSync(pluginsRoot)) return [];
  const entries = fs.readdirSync(pluginsRoot, { withFileTypes: true });
  const plugins = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    plugins.push(discoverOne(path.join(pluginsRoot, entry.name)));
  }
  return plugins;
}

export function discoverValid(pluginsRoot) {
  return discover(pluginsRoot).filter((p) => p.valid);
}