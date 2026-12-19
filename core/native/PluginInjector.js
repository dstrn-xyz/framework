/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { discoverValid } from './PluginDiscovery.js';
import { pascalCase } from '../support/Inflector.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_PLUGINS_DIR = path.join(__dirname, 'plugins');

const BROWSER_GLOBAL_ALIASES = [
  'var navigator = window.navigator;',
  'var localStorage = window.localStorage;',
  'var sessionStorage = window.sessionStorage;',
  'var crypto = window.crypto;',
  'var Audio = window.Audio;',
  'var Notification = window.Notification;',
  'var MediaMetadata = window.MediaMetadata;',
].join('\n');

export function collectPlugins(userPluginsRoot) {
  const map = new Map();
  for (const p of discoverValid(CORE_PLUGINS_DIR)) map.set(p.name, p);
  if (userPluginsRoot) {
    for (const p of discoverValid(userPluginsRoot)) {
      if (!map.has(p.name)) map.set(p.name, p);
    }
  }
  return Array.from(map.values());
}

function emitPluginsPrologue(userPluginsRoot) {
  const items = [];
  const collected = collectPlugins(userPluginsRoot);
  for (const plugin of collected) {
    const src = fs.readFileSync(plugin.files.js, 'utf8');
    const implFn = '(function () {\n' + BROWSER_GLOBAL_ALIASES + '\n' + src + '\n})()';
    items.push(JSON.stringify(plugin.name) + ': ' + implFn);
  }
  if (items.length === 0) return '';
  return 'window.__dstrn_install_plugins({ ' + items.join(', ') + ' });';
}

export function substitutePlugins(source, userPluginsRoot) {
  const startMarker = '/* @dstrn-plugins */';
  const endMarker = '/* @end-dstrn-plugins */';
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  if (start === -1 || end === -1 || end < start) return source;
  const prologue = emitPluginsPrologue(userPluginsRoot);
  const before = source.slice(0, start);
  const after = source.slice(end + endMarker.length);
  return before + prologue + after;
}

function findClosingParen(str, openIdx) {
  let depth = 0;
  let inStr = false;
  let strChar = '';
  for (let i = openIdx; i < str.length; i++) {
    const c = str[i];
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === strChar) inStr = false;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      inStr = true;
      strChar = c;
      continue;
    }
    if (c === '(') {
      depth++;
    } else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function jsMethodNames(plugin) {
  if (!plugin.files.js) return [];
  const rawSrc = fs.readFileSync(plugin.files.js, 'utf8');
  const src = rawSrc.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (match, quote) => {
    return quote ? match : ' ';
  });

  let topLevel = '';
  let inReturnObj = false;
  let objDepth = 0;
  let fileDepth = 0;
  let inString = false;
  let stringChar = '';

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === stringChar) inString = false;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      inString = true;
      stringChar = c;
      continue;
    }

    if (!inReturnObj) {
      if (c === '{') {
        fileDepth++;
      } else if (c === '}') {
        if (fileDepth > 0) fileDepth--;
      } else if (fileDepth === 0 && c === 'r' && src.startsWith('return', i)) {
        const after = src.slice(i + 6).match(/^\s*\{/);
        if (after) {
          inReturnObj = true;
          objDepth = 1;
          i += 6 + after[0].length - 1;
          continue;
        }
      }
    } else {
      if (c === '{') {
        if (objDepth === 1) topLevel += '{';
        objDepth++;
      } else if (c === '}') {
        objDepth--;
        if (objDepth === 1) topLevel += '}';
        else if (objDepth === 0) break;
      } else if (objDepth === 1) {
        topLevel += c;
      }
    }
  }

  const target = topLevel || src;
  const methods = new Set();
  const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'class', 'return']);
  const methodHeaderRegex = /(?:^|\n|,|\{)\s*(?:(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\(|([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*(?:async\s+)?(?:function\b\s*)?\()/g;
  let m;
  while ((m = methodHeaderRegex.exec(target)) !== null) {
    const name = m[1] || m[2];
    if (!name || KEYWORDS.has(name)) continue;
    const openIdx = methodHeaderRegex.lastIndex - 1;
    const closeIdx = findClosingParen(target, openIdx);
    if (closeIdx !== -1) {
      const rest = target.slice(closeIdx + 1);
      const after = rest.match(/^\s*(?:\{|=>)/);
      if (after) methods.add(name);
    }
  }

  const arrowNoParen = /(?:^|\n|,|\{)\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*(?:async\s+)?[A-Za-z_$][A-Za-z0-9_$]*\s*=>/g;
  while ((m = arrowNoParen.exec(target)) !== null) {
    if (m[1] && !KEYWORDS.has(m[1])) methods.add(m[1]);
  }

  return Array.from(methods);
}

// scanner stays local instead of reusing Scanner.js because that parses js only so rust lifetimes chars and kotlin swift dispatch forms misfire under it
function isTripleQuote(src, i) {
  return src[i] === '"' && src[i + 1] === '"' && src[i + 2] === '"';
}

function stripNativeComments(src) {
  let result = '';
  let inString = false;
  let inTripleString = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = i + 1 < src.length ? src[i + 1] : '';
    if (inTripleString) {
      result += c;
      if (isTripleQuote(src, i)) { result += '""'; i += 2; inTripleString = false; }
      continue;
    }
    if (inLineComment) {
      if (c === '\n') { inLineComment = false; result += c; }
      continue;
    }
    if (inBlockComment) {
      if (c === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (inString) {
      result += c;
      if (c === '\\' && i + 1 < src.length) result += src[++i];
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"' && isTripleQuote(src, i)) { inTripleString = true; result += '"""'; i += 2; continue; }
    if (c === '"') { inString = true; result += c; continue; }
    if (c === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (c === '/' && next === '*') { inBlockComment = true; i++; continue; }
    result += c;
  }
  return result;
}

function findBlockEnd(src, openIdx) {
  let depth = 0;
  let inString = false;
  let inTripleString = false;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (inTripleString) {
      if (isTripleQuote(src, i)) { inTripleString = false; i += 2; }
      continue;
    }
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"' && isTripleQuote(src, i)) { inTripleString = true; i += 2; continue; }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// branches scanned at dispatch block depth only so nested switches on other values never register a method
function collectDispatchBranches(block, fileKey, declared) {
  let depth = 1;
  let inString = false;
  let inTripleString = false;
  for (let i = 0; i < block.length; i++) {
    const c = block[i];
    if (inTripleString) {
      if (isTripleQuote(block, i)) { inTripleString = false; i += 2; }
      continue;
    }
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"' && isTripleQuote(block, i)) { inTripleString = true; i += 2; continue; }
    if (c === '"') {
      if (depth === 1 && fileKey !== 'swift') {
        const rest = block.slice(i);
        const branch = fileKey === 'kt'
          ? rest.match(/^"([^"]*)"\s*(?:,\s*"[^"]*"\s*)*->/)
          : rest.match(/^"([^"]*)"\s*(?:\|\s*"[^"]*"\s*)*=>/);
        if (branch) {
          for (const q of branch[0].matchAll(/"([^"]*)"/g)) declared.add(q[1]);
          i += branch[0].length - 1;
          continue;
        }
      }
      inString = true;
      continue;
    }
    if (c === '{') { depth++; continue; }
    if (c === '}') { depth--; continue; }
    if (depth === 1 && fileKey === 'swift' && c === 'c' && block.startsWith('case', i)
      && !/[A-Za-z0-9_$]/.test(i > 0 ? block[i - 1] : ' ')
      && !/[A-Za-z0-9_$]/.test(block[i + 4] || ' ')) {
      const m = block.slice(i).match(/^case\s+((?:"[^"]*"\s*(?:,\s*)?)+):/);
      if (m) {
        for (const q of m[1].matchAll(/"([^"]*)"/g)) declared.add(q[1]);
        i += m[0].length - 1;
      }
    }
  }
}

function nativeDeclaredMethods(plugin, fileKey) {
  const declared = new Set();
  const src = stripNativeComments(fs.readFileSync(plugin.files[fileKey], 'utf8'));
  const handleMatch = src.match(/\bhandle\s*\(/);
  const region = handleMatch ? src.slice(handleMatch.index) : src;

  const paramMatch = region.match(/\bhandle\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*:/)
    || region.match(/\bhandle\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)/);
  const methodParam = paramMatch ? paramMatch[1] : 'method';

  const dispatchRe = /(?:switch|match)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\{|\bwhen\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)\s*\{/g;
  let dispatch = null;
  let dispatchMatch;
  while ((dispatchMatch = dispatchRe.exec(region)) !== null) {
    if ((dispatchMatch[1] || dispatchMatch[2]) === methodParam) {
      dispatch = dispatchMatch;
      break;
    }
  }
  if (dispatch) {
    const openIdx = dispatch.index + dispatch[0].length - 1;
    const closeIdx = findBlockEnd(region, openIdx);
    const block = closeIdx === -1 ? region.slice(openIdx + 1) : region.slice(openIdx + 1, closeIdx);
    collectDispatchBranches(block, fileKey, declared);
  } else {
    let m;
    const eq = new RegExp('\\b' + methodParam + '\\s*==\\s*"([^"]+)"', 'g');
    while ((m = eq.exec(region)) !== null) declared.add(m[1]);
    const eqRev = new RegExp('"([^"]+)"\\s*==\\s*' + methodParam + '\\b', 'g');
    while ((m = eqRev.exec(region)) !== null) declared.add(m[1]);
  }
  return jsMethodNames(plugin).filter((name) => declared.has(name));
}

export function buildNativeMethodsMapping(platform, userPluginsRoot) {
  const fileKey = platform === 'ios' ? 'swift'
    : platform === 'android' ? 'kt'
      : platform === 'desktop' ? 'rs'
        : null;
  if (!fileKey) throw new Error('unknown platform: ' + platform);

  const mapping = {};
  for (const plugin of collectPlugins(userPluginsRoot)) {
    if (!plugin.files[fileKey]) continue;
    const declared = nativeDeclaredMethods(plugin, fileKey);
    if (declared.length > 0) mapping[plugin.name] = declared;
  }
  return mapping;
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function writeFile(filePath, content) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content);
}

function displayName(name) {
  return pascalCase(name);
}

function varName(name) {
  const p = pascalCase(name);
  return p.charAt(0).toLowerCase() + p.slice(1);
}

function swiftDictLiteral(obj, indent) {
  const pad = indent;
  const entries = Object.entries(obj).map(([k, v]) => {
    const methods = v.map((m) => '"' + m + '"').join(', ');
    return `${pad}"${k}": [${methods}]`;
  });
  return `[${entries.length > 0 ? '\n' + entries.join(',\n') + '\n' + pad.slice(0, -4) : ''}]`;
}

function generatePluginRegistrySwift(userPluginsRoot) {
  const plugins = collectPlugins(userPluginsRoot).filter((p) => p.files.swift);
  const importSet = new Set(['Foundation']);
  const bodies = [];
  for (const plugin of plugins) {
    let src = fs.readFileSync(plugin.files.swift, 'utf8');
    src = src.replace(/^\/\*[\s\S]*?\*\/\s*/, '');
    const importRe = /^import\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/gm;
    let m;
    while ((m = importRe.exec(src)) !== null) importSet.add(m[1]);
    src = src.replace(importRe, '').replace(/\n{3,}/g, '\n\n').trim();
    bodies.push(`enum ${displayName(plugin.name)}Namespace {\n${src}\n}`);
  }
  const imports = Array.from(importSet).sort().map((i) => `import ${i}`).join('\n');
  const mapping = buildNativeMethodsMapping('ios', userPluginsRoot);
  const dispatchEntries = plugins.map((p) => {
    const vName = `${varName(p.name)}Plugin`;
    const cName = `${displayName(p.name)}Plugin`;
    const nsName = `${displayName(p.name)}Namespace`;
    return `        case "${p.name}":\n            if ${vName} == nil {\n                ${vName} = ${nsName}.${cName}(bridge: bridge)\n            }\n            ${vName}?.bridge = bridge\n            ${vName}?.handle(method: method, params: params, callId: callId)`;
  });
  dispatchEntries.push(`        default:\n            bridge?.reject(callId: callId, error: "native: unknown module \\(name)")`);
  const pluginProperties = plugins.map((p) => `    private var ${varName(p.name)}Plugin: ${displayName(p.name)}Namespace.${displayName(p.name)}Plugin?`).join('\n');

  return `/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 *
 * plugins.swift (auto generated by dstrn build/simulate).
 * contains every ios Plugin.swift file concatenated and a PluginRegistry
 * that dispatches by module name into the matching plugin struct.
 * do not edit by hand. regenerate via dstrn build --ios or dstrn simulate --ios.
 */

${imports}

${bodies.join('\n\n')}

class PluginRegistry {
    static let shared = PluginRegistry()
${pluginProperties.length > 0 ? pluginProperties + '\n' : ''}
    func dispatch(name: String, method: String, params: [String: Any], callId: String, bridge: Bridge?) {
        switch name {
${dispatchEntries.join('\n')}
        }
    }

    func nativeMethodsMapping() -> [String: [String]] {
        return ${swiftDictLiteral(mapping, '        ')};
    }
}
`;
}

function kotlinMapLiteral(obj, indent) {
  const entries = Object.entries(obj).map(([k, v]) => {
    const methods = v.map((m) => '"' + m + '"').join(', ');
    return `${indent}Pair("${k}", arrayOf(${methods}))`;
  });
  return entries.length === 0 ? 'hashMapOf<String, Array<String>>()' : 'hashMapOf(\n' + entries.join(',\n') + '\n' + indent.slice(0, -4) + ')';
}

function generatePluginRegistryKt(userPluginsRoot) {
  const plugins = collectPlugins(userPluginsRoot).filter((p) => p.files.kt);
  const importSet = new Set(['android.content.Context', 'org.json.JSONObject']);
  const bodies = [];
  for (const plugin of plugins) {
    let src = fs.readFileSync(plugin.files.kt, 'utf8');
    src = src.replace(/^\/\*[\s\S]*?\*\/\s*/, '');
    src = src.replace(/^package\s+[A-Za-z0-9_.]+\s*;?\s*$/m, '');
    const importRe = /^import\s+([A-Za-z_][A-Za-z0-9_.]*(?:\.\*|\s+as\s+[A-Za-z_][A-Za-z0-9_]*)?)\s*;?\s*$/gm;
    let m;
    while ((m = importRe.exec(src)) !== null) importSet.add(m[1]);
    src = src.replace(importRe, '').replace(/\n{3,}/g, '\n\n').trim();
    bodies.push(`object ${displayName(plugin.name)}Namespace {\n${src}\n}`);
  }
  const imports = Array.from(importSet).sort().map((i) => `import ${i}`).join('\n');
  const mapping = buildNativeMethodsMapping('android', userPluginsRoot);
  const dispatchEntries = plugins.map((p) => {
    const vName = `${varName(p.name)}Plugin`;
    return `        "${p.name}" -> { ${vName}.handle(method, args, callId) }`;
  });
  dispatchEntries.push(`        else -> bridge.reject(callId, "native: unknown module $module")`);
  const pluginProperties = plugins.map((p) => `    private val ${varName(p.name)}Plugin by lazy { ${displayName(p.name)}Namespace.${displayName(p.name)}Plugin(context, bridge) }`).join('\n');

  return `/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 *
 * Plugins.kt (auto generated by dstrn build/simulate).
 * contains every android Plugin.kt file concatenated and a PluginRegistry
 * that dispatches by module name into the matching plugin class.
 * do not edit by hand. regenerate via dstrn build --android or dstrn simulate --android.
 */

package com.dframework.native

${imports}

${bodies.join('\n\n')}

class PluginRegistry(private val context: Context, private val bridge: Bridge) {
${pluginProperties.length > 0 ? pluginProperties + '\n' : ''}
    fun dispatch(module: String, method: String, args: JSONObject, callId: String) {
        when (module) {
${dispatchEntries.join('\n')}
        }
    }

    fun nativeMethodsMapping(): Map<String, Array<String>> {
        return ${kotlinMapLiteral(mapping, '        ')};
    }
}
`;
}

function generatePluginsRs(userPluginsRoot) {
  const plugins = collectPlugins(userPluginsRoot).filter((p) => p.files.rs);
  const modDecls = plugins.map((p) => {
    if (['auth', 'storage'].includes(p.name)) {
      return `pub use crate::${p.name};`;
    }
    return `#[path = "${p.name}.rs"]\npub mod ${p.name};`;
  }).join('\n');
  const dispatchEntries = plugins.map((p) =>
    `        "${p.name}" => ${p.name}::handle(method, params),`
  );
  dispatchEntries.push(`        _ => (false, serde_json::json!(null), serde_json::json!(format!("native: unknown module {}", module))),`);
  const mapping = buildNativeMethodsMapping('desktop', userPluginsRoot);
  const mapEntries = Object.entries(mapping).map(([k, v]) => {
    const methods = v.map((m) => `"${m}".to_string()`).join(', ');
    return `        map.insert("${k}".to_string(), vec![${methods}]);`;
  });

  return `/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 *
 * plugins.rs (auto generated by dstrn build/simulate).
 * declares per plugin modules and exposes a dispatch() that routes
 * (module, method, params) into the matching Plugin.rs handle().
 * do not edit by hand. regenerate via dstrn build --desktop or dstrn simulate --desktop.
 */

${modDecls}

pub fn dispatch(module: &str, method: &str, params: &serde_json::Value) -> (bool, serde_json::Value, serde_json::Value) {
    match module {
${dispatchEntries.join('\n')}
    }
}

pub fn native_methods_mapping() -> std::collections::HashMap<String, Vec<String>> {
    let mut map = std::collections::HashMap::new();
${mapEntries.length > 0 ? mapEntries.join('\n') + '\n' : '    // no native plugins present'}
    map
}
`;
}

function copyPluginRsFiles(runtimeDir, userPluginsRoot) {
  const plugins = collectPlugins(userPluginsRoot).filter((p) => p.files.rs);
  const srcDir = path.join(runtimeDir, 'src-tauri', 'src');
  for (const plugin of plugins) {
    const content = fs.readFileSync(plugin.files.rs, 'utf8');
    writeFile(path.join(srcDir, plugin.name + '.rs'), content);
  }
}

// init renames the ios source folder after the app
export function resolveIosSourceDir(runtimeDir) {
  let entries = [];
  try { entries = fs.readdirSync(runtimeDir, { withFileTypes: true }); } catch { return path.join(runtimeDir, 'dframework'); }
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const name of dirs) {
    if (fs.existsSync(path.join(runtimeDir, name, 'ViewController.swift'))) return path.join(runtimeDir, name);
  }
  return path.join(runtimeDir, dirs.includes('dframework') ? 'dframework' : (dirs[0] || 'dframework'));
}

export function spliceNativeImplementation(platform, runtimeDir, userPluginsRoot) {
  if (platform === 'ios') {
    const sourceDir = resolveIosSourceDir(runtimeDir);
    const dir = path.join(sourceDir, 'plugins');
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    writeFile(path.join(sourceDir, 'Plugins.swift'), generatePluginRegistrySwift(userPluginsRoot));
    return { dispatcher: 'Plugins.swift' };
  }
  if (platform === 'android') {
    const dir = path.join(runtimeDir, 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'plugins');
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    writeFile(path.join(runtimeDir, 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Plugins.kt'), generatePluginRegistryKt(userPluginsRoot));
    return { dispatcher: 'Plugins.kt' };
  }
  if (platform === 'desktop') {
    copyPluginRsFiles(runtimeDir, userPluginsRoot);
    writeFile(path.join(runtimeDir, 'src-tauri', 'src', 'plugins.rs'), generatePluginsRs(userPluginsRoot));
    return { dispatcher: 'plugins.rs' };
  }
  throw new Error('unknown platform: ' + platform);
}