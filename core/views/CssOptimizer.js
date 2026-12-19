/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { walkDir, walkDirSync, getAppKey, signContent, readJsonManifest, writeJsonManifest } from '../support/InternalHelpers.js';
import { FRAMEWORK_BANNER } from '../Version.js';
import UtilityGenerator from './UtilityGenerator.js';
import {
  minifyCss,
  pruneCssClassRules,
  extractClassNames,
  scanClassUsage,
  parseUtilityRules,
  buildResponsiveRules,
  plainResponsiveSelector,
  matchesDynamicPrefix,
  matchesSafelist,
} from './CssText.js';
import { projectBasePath } from '../support/BasePath.js';

export const SYM_UPDATE_FILES_WITH_CLASS_MAP = Symbol('updateFilesWithClassMap');

export default class CssOptimizer {
  [SYM_UPDATE_FILES_WITH_CLASS_MAP](classMap) {
    return this.#updateFilesWithClassMap(classMap);
  }

  static #OBFUSCATED_TOKEN_RE = /[a-zA-Z0-9_\-:]+/g;
  static #CLASSNAME_ASSIGN_RE = /(\.className\s*(?:\+?=|=)\s*)(["'`])([\s\S]*?)\2/g;
  static #SET_ATTR_CLASS_RE = /(\bsetAttribute\s*\(\s*["'](?:class|className)["']\s*,\s*)(["'`])([\s\S]*?)\2/g;
  static #GLOBAL_DOM_HELPERS_RE = /\b(toggleClass|addClass|removeClass|hasClass)\s*\(\s*(["'`])([\s\S]*?)\2/g;
  static #ELEMENT_DOM_HELPERS_RE = /(\.\s*(?:addClass|removeClass|toggleClass|hasClass)\s*\(\s*)(["'`])([\s\S]*?)\2/g;
  static #CLASSLIST_METHOD_RE = /(\bclassList\s*\.\s*(?:add|remove|toggle|contains|replace)\s*\()([\s\S]*?)(\))/g;
  static #SELECTOR_QUERY_RE = /(\b(?:select|selectAll|querySelector|querySelectorAll|closest|matches|find)\s*\(\s*)(["'`])([\s\S]*?)\2/g;
  static #GET_BY_CLASS_RE = /(\bgetElementsByClassName\s*\(\s*)(["'`])([\s\S]*?)\2/g;

  static #ADBLOCK_CLASS_BLOCKLIST = new Set([
    'ad', 'ads', 'adv', 'banner', 'banners', 'sponsor', 'sponsors', 'sponsored', 'promo', 'track', 'tracker'
  ]);

  static #extractCssClassSelectors(css) {
    const names = new Set();
    if (!css) return names;
    const re = /\.([a-zA-Z_][a-zA-Z0-9_\-]*)/g;
    let m;
    while ((m = re.exec(css)) !== null) {
      names.add(m[1]);
    }
    return names;
  }

  static async #collectAllUsedClasses(dcDir, scriptFiles, inverseMap = null) {
    const texts = [];

    if (dcDir && existsSync(dcDir)) {
      const files = walkDirSync(dcDir, { filter: (full) => full.endsWith('.dc') || full.endsWith('.d') });
      for (const full of files) {
        try {
          texts.push(await fs.readFile(full, 'utf8'));
        } catch {}
      }
    }

    for (const scriptPath of scriptFiles) {
      if (existsSync(scriptPath)) {
        try {
          texts.push(await fs.readFile(scriptPath, 'utf8'));
        } catch {}
      }
    }

    const { used, dynamicPrefixes } = scanClassUsage(texts, { inverseMap });
    used.dynamicPrefixes = dynamicPrefixes;
    return used;
  }

  static #generateObfuscatedName(index) {
    const chars = 'abcdefghijklmnopqrstuvwxyz';
    let name = '';
    let i = index;
    do {
      name = chars[i % 26] + name;
      i = Math.floor(i / 26) - 1;
    } while (i >= 0);
    return name;
  }

  static #decodeObfuscatedIndex(name) {
    if (!/^[a-z]+$/.test(name)) return -1;
    let idx = 0;
    for (let i = 0; i < name.length; i++) {
      idx = idx * 26 + (name.charCodeAt(i) - 97) + 1;
    }
    return idx - 1;
  }

  static #replaceClassTokens(inner, classMap) {
    CssOptimizer.#OBFUSCATED_TOKEN_RE.lastIndex = 0;
    return inner.replace(CssOptimizer.#OBFUSCATED_TOKEN_RE, (token) => classMap[token] || token);
  }

  static #replaceTemplateLiteralClasses(inner, classMap) {
    let result = '';
    let i = 0;
    const len = inner.length;
    while (i < len) {
      const exprStart = inner.indexOf('${', i);
      if (exprStart === -1) {
        result += CssOptimizer.#replaceClassTokens(inner.slice(i), classMap);
        break;
      }
      result += CssOptimizer.#replaceClassTokens(inner.slice(i, exprStart), classMap);
      result += '${';
      let depth = 1;
      let j = exprStart + 2;
      let inQuote = null;
      while (j < len && depth > 0) {
        const c = inner[j];
        if (inQuote) {
          if (c === '\\') {
            j += 2;
            continue;
          }
          if (c === inQuote) {
            inQuote = null;
          }
        } else {
          if (c === '"' || c === "'" || c === '`') {
            inQuote = c;
          } else if (c === '{') {
            depth++;
          } else if (c === '}') {
            depth--;
          }
        }
        j++;
      }
      const exprContent = inner.slice(exprStart + 2, j - 1);
      const rewrittenExpr = exprContent.replace(/(["'`])((?:\\.|(?!\1)[^\\])*?)\1/g, (m, q, s) => {
        return `${q}${CssOptimizer.#replaceClassTokens(s, classMap)}${q}`;
      });
      result += rewrittenExpr + '}';
      i = j;
    }
    return result;
  }

  static #skipQuotedString(content, start) {
    const quote = content[start];
    const len = content.length;
    let i = start + 1;
    if (quote !== '`') {
      while (i < len) {
        if (content[i] === '\\') { i += 2; continue; }
        if (content[i] === quote) return i + 1;
        i++;
      }
      return len;
    }
    while (i < len) {
      const c = content[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') return i + 1;
      if (c === '$' && content[i + 1] === '{') {
        i += 2;
        let depth = 1;
        while (i < len && depth > 0) {
          const ec = content[i];
          if (ec === '"' || ec === "'" || ec === '`') {
            i = CssOptimizer.#skipQuotedString(content, i);
            continue;
          }
          if (ec === '{') depth++;
          else if (ec === '}') depth--;
          i++;
        }
        continue;
      }
      i++;
    }
    return len;
  }

  static #findArrayLiteralEnd(content, bracketStart) {
    const len = content.length;
    let depth = 0;
    let i = bracketStart;
    while (i < len) {
      const c = content[i];
      if (c === '"' || c === "'" || c === '`') {
        i = CssOptimizer.#skipQuotedString(content, i);
        continue;
      }
      if (c === '[') depth++;
      else if (c === ']') {
        depth--;
        if (depth === 0) return i;
      }
      i++;
    }
    return -1;
  }

  static #replaceArrayLiteralClasses(inner, classMap) {
    let result = '';
    let i = 0;
    const len = inner.length;
    while (i < len) {
      const c = inner[i];
      if (c === '"' || c === "'" || c === '`') {
        const end = CssOptimizer.#skipQuotedString(inner, i);
        if (end > len || end < i + 2 || inner[end - 1] !== c) {
          result += inner.slice(i);
          break;
        }
        const segment = inner.slice(i + 1, end - 1);
        const replaced = c === '`'
          ? CssOptimizer.#replaceTemplateLiteralClasses(segment, classMap)
          : CssOptimizer.#replaceClassTokens(segment, classMap);
        result += `${c}${replaced}${c}`;
        i = end;
        continue;
      }
      result += c;
      i++;
    }
    return result;
  }

  static #replaceHelperArrayClasses(content, classMap) {
    const re = /(?:\b(?:toggleClass|addClass|removeClass|hasClass)|\.\s*(?:addClass|removeClass|toggleClass|hasClass))\s*\(\s*\[/g;
    let result = '';
    let lastIndex = 0;
    let match;
    while ((match = re.exec(content)) !== null) {
      const bracketStart = match.index + match[0].length - 1;
      const bracketEnd = CssOptimizer.#findArrayLiteralEnd(content, bracketStart);
      if (bracketEnd === -1) continue;
      result += content.slice(lastIndex, bracketStart + 1);
      result += CssOptimizer.#replaceArrayLiteralClasses(content.slice(bracketStart + 1, bracketEnd), classMap);
      result += ']';
      lastIndex = bracketEnd + 1;
      re.lastIndex = lastIndex;
    }
    result += content.slice(lastIndex);
    return result;
  }

  static #findDirectiveEnd(inner, start, isRaw, len) {
    let j = start;
    let inQuote = null;
    while (j < len) {
      const c = inner[j];
      if (inQuote) {
        if (c === '\\') { j += 2; continue; }
        if (c === inQuote) inQuote = null;
        j++;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        inQuote = c;
        j++;
        continue;
      }
      if (isRaw && c === '!' && j + 2 < len && inner[j + 1] === '!' && inner[j + 2] === '}') {
        return j;
      }
      if (!isRaw && c === '}' && j + 1 < len && inner[j + 1] === '}') {
        return j;
      }
      j++;
    }
    return -1;
  }

  static #replaceTemplateDirectiveClasses(inner, classMap) {
    let result = '';
    let i = 0;
    const len = inner.length;
    while (i < len) {
      const rawStart = inner.indexOf('{!!', i);
      const escStart = inner.indexOf('{{', i);
      const isRaw = rawStart !== -1 && (escStart === -1 || rawStart < escStart);
      const exprStart = isRaw ? rawStart : escStart;
      if (exprStart === -1) {
        result += CssOptimizer.#replaceClassTokens(inner.slice(i), classMap);
        break;
      }
      result += CssOptimizer.#replaceClassTokens(inner.slice(i, exprStart), classMap);
      const openLen = isRaw ? 3 : 2;
      const end = CssOptimizer.#findDirectiveEnd(inner, exprStart + openLen, isRaw, len);
      if (end === -1) {
        result += inner.slice(exprStart);
        break;
      }
      const exprContent = inner.slice(exprStart + openLen, end);
      const rewrittenExpr = exprContent.replace(/(["'`])((?:\\.|(?!\1)[^\\])*?)\1/g, (m, q, s) => {
        return `${q}${CssOptimizer.#replaceClassTokens(s, classMap)}${q}`;
      });
      const openTag = isRaw ? '{!!' : '{{';
      const closeTag = isRaw ? '!!}' : '}}';
      result += openTag + rewrittenExpr + closeTag;
      i = end + (isRaw ? 3 : 2);
    }
    return result;
  }

  static #findClassAttrEnd(content, startIdx, quote) {
    const len = content.length;
    let i = startIdx;
    let inExpr = null;
    let braceDepth = 0;
    let exprQuote = null;

    while (i < len) {
      const c = content[i];
      const next = content[i + 1];

      if (inExpr) {
        if (exprQuote) {
          if (c === '\\') { i += 2; continue; }
          if (c === exprQuote) exprQuote = null;
          i++;
          continue;
        }
        if (c === '"' || c === "'" || c === '`') {
          exprQuote = c;
          i++;
          continue;
        }
        if (inExpr === 'template') {
          if (c === '{') braceDepth++;
          else if (c === '}') {
            braceDepth--;
            if (braceDepth === 0) inExpr = null;
          }
        } else if (inExpr === 'directive') {
          if (c === '}' && next === '}') {
            inExpr = null;
            i += 2;
            continue;
          }
        } else if (inExpr === 'rawDirective') {
          if (c === '!' && next === '!' && content[i + 2] === '}') {
            inExpr = null;
            i += 3;
            continue;
          }
        }
        i++;
        continue;
      }

      if (c === '\\') { i += 2; continue; }
      if (c === '$' && next === '{') {
        inExpr = 'template';
        braceDepth = 1;
        i += 2;
        continue;
      }
      if (c === '{' && next === '{') {
        inExpr = 'directive';
        i += 2;
        continue;
      }
      if (c === '{' && next === '!' && content[i + 2] === '!') {
        inExpr = 'rawDirective';
        i += 3;
        continue;
      }

      if (c === quote) return i;
      i++;
    }
    return -1;
  }

  static #replaceClassAttributes(content, classMap) {
    const attrStartRe = /\b(class|:class|x-bind:class|v-bind:class|d-nav-active|d-active)(\s*=\s*)(["'`])/g;
    let result = '';
    let lastIndex = 0;
    let match;

    while ((match = attrStartRe.exec(content)) !== null) {
      const fullMatch = match[0];
      const matchIndex = match.index;
      const attr = match[1];
      const eq = match[2];
      const quote = match[3];
      const valStart = matchIndex + fullMatch.length;
      const valEnd = CssOptimizer.#findClassAttrEnd(content, valStart, quote);

      if (valEnd === -1) continue;

      result += content.slice(lastIndex, matchIndex);
      const inner = content.slice(valStart, valEnd);
      let replaced;
      if (quote === '`' || inner.includes('${')) {
        replaced = CssOptimizer.#replaceTemplateLiteralClasses(inner, classMap);
      } else if (inner.includes('{{') || inner.includes('{!!')) {
        replaced = CssOptimizer.#replaceTemplateDirectiveClasses(inner, classMap);
      } else {
        replaced = CssOptimizer.#replaceClassTokens(inner, classMap);
      }
      result += `${attr}${eq}${quote}${replaced}${quote}`;
      lastIndex = valEnd + 1;
      attrStartRe.lastIndex = lastIndex;
    }
    result += content.slice(lastIndex);
    return result;
  }

  static #replaceClassSelectors(selectorStr, classMap) {
    return selectorStr.replace(/\.([\w\-\\:]+)/g, (match, rawCls) => {
      const unescaped = rawCls.replace(/\\/g, '');
      const mapped = classMap[unescaped] || classMap[rawCls];
      if (!mapped) return match;
      const escaped = mapped.includes(':') ? mapped.replace(/:/g, '\\:') : mapped;
      return `.${escaped}`;
    });
  }

  constructor(options = {}) {
    const base = projectBasePath();
    this.dcPath = options.dcPath || path.join(base, 'storage', 'framework', 'views');
    this.coreCssDir = options.coreCssDir;
    this.storagePublicDir = options.storagePublicDir === null ? null : (options.storagePublicDir || path.join(base, 'storage', 'framework', 'public'));
    this.outputPath = options.outputPath || path.join(base, 'storage', 'framework', 'public', 'css', 'dstrn.css');
    this.jsPath = options.jsPath === null ? null : (options.jsPath || path.join(base, 'storage', 'framework', 'public', 'js', 'dstrn.js'));
    this.publicDir = options.publicDir === null ? null : (options.publicDir || path.join(base, 'public'));
    this.userComponentsDir = options.userComponentsDir || path.join(base, 'public', 'css', 'components');
    this.mapPath = options.mapPath || path.join(base, 'storage', 'framework', 'css-map.json');
    this.banner = options.banner || FRAMEWORK_BANNER;
    this.optimizeCss = options.optimize !== false;
    this.appKey = options.appKey || getAppKey();
    this.safelist = options.safelist || [];
  }

  async #getScriptFiles() {
    const scripts = new Set();
    if (this.jsPath && existsSync(this.jsPath)) {
      scripts.add(path.resolve(this.jsPath));
    }
    if (this.publicDir && existsSync(this.publicDir)) {
      const publicFiles = await walkDir(this.publicDir, {
        filter: (full) => full.endsWith('.js')
      });
      for (const f of publicFiles) {
        scripts.add(path.resolve(f));
      }
    }
    return Array.from(scripts);
  }

  async #loadCoreComponentsCss() {
    const compDir = path.join(this.coreCssDir, 'components');
    if (existsSync(compDir)) {
      const files = await fs.readdir(compDir);
      const parts = await Promise.all(
        files
          .filter(f => f.endsWith('.css'))
          .sort()
          .map(f => fs.readFile(path.join(compDir, f), 'utf8'))
      );
      return parts.join('\n');
    }
    return '';
  }

  async optimize() {
    if (!this.coreCssDir) return;

    const [baseCss, rawUtilsCss, iconsCss, componentsCss] = await Promise.all([
      fs.readFile(path.join(this.coreCssDir, 'dstrn.css'), 'utf8'),
      fs.readFile(path.join(this.coreCssDir, 'dstrn-utils.css'), 'utf8'),
      fs.readFile(path.join(this.coreCssDir, 'dstrn-icons.css'), 'utf8'),
      this.#loadCoreComponentsCss(),
    ]);

    const dynamicUtils = UtilityGenerator.generate();
    const utilsCss = `${rawUtilsCss}\n${dynamicUtils}`;

    let userCss = '';
    if (existsSync(this.userComponentsDir)) {
      const files = await fs.readdir(this.userComponentsDir);
      const parts = await Promise.all(
        files
          .filter(f => f.endsWith('.css'))
          .map(f => fs.readFile(path.join(this.userComponentsDir, f), 'utf8'))
      );
      userCss = parts.join('\n');
    }

    if (!this.optimizeCss) {
      const { rules } = parseUtilityRules(utilsCss);
      const responsiveRules = buildResponsiveRules(rules, plainResponsiveSelector);
      const combined = [baseCss, iconsCss, componentsCss, userCss, utilsCss, responsiveRules].join('\n');
      const output = `${this.banner}\n${minifyCss(combined)}`;
      if (!existsSync(path.dirname(this.outputPath))) {
        await fs.mkdir(path.dirname(this.outputPath), { recursive: true });
      }
      await fs.writeFile(this.outputPath, output, 'utf8');
      return { usedClassCount: 0, outputPath: this.outputPath };
    }

    const existingMapPath = this.mapPath;
    let existingMap = {};
    if (existsSync(existingMapPath)) {
      try {
        existingMap = JSON.parse(await fs.readFile(existingMapPath, 'utf8'));
        if (!existingMap || typeof existingMap !== 'object' || Array.isArray(existingMap)) {
          existingMap = {};
        }
      } catch {
        existingMap = {};
      }
    }
    const inverseMap = {};
    for (const [orig, mangled] of Object.entries(existingMap)) inverseMap[mangled] = orig;
    const hasExistingMap = Object.keys(existingMap).length > 0;

    const scriptFiles = await this.#getScriptFiles();
    const usedClasses = await CssOptimizer.#collectAllUsedClasses(this.dcPath, scriptFiles, hasExistingMap ? inverseMap : null);
    if (userCss) {
      for (const cls of extractClassNames(userCss)) usedClasses.add(cls);
    }
    if (this.publicDir && existsSync(this.publicDir)) {
      const publicCssFiles = await walkDir(this.publicDir, { filter: (full) => full.endsWith('.css') });
      for (const full of publicCssFiles) {
        try {
          for (const cls of extractClassNames(await fs.readFile(full, 'utf8'))) usedClasses.add(cls);
        } catch {}
      }
    }
    const dynamicPrefixes = usedClasses.dynamicPrefixes || new Set();
    const { rules, atRules } = parseUtilityRules(utilsCss);

    const existingClasses = new Set();
    for (const rule of rules) {
      for (const sel of rule.selectors) {
        if (sel.bareClass) existingClasses.add(sel.bareClass);
      }
    }
    if (componentsCss) {
      for (const name of CssOptimizer.#extractCssClassSelectors(componentsCss)) existingClasses.add(name);
    }
    if (iconsCss) {
      for (const name of CssOptimizer.#extractCssClassSelectors(iconsCss)) existingClasses.add(name);
    }
    if (userCss) {
      for (const name of CssOptimizer.#extractCssClassSelectors(userCss)) existingClasses.add(name);
    }

    const classMap = { ...existingMap };
    let obfIndex = 0;
    for (const [orig, mangled] of Object.entries(classMap)) {
      if (orig === mangled) continue;
      const idx = CssOptimizer.#decodeObfuscatedIndex(mangled);
      if (idx >= obfIndex) obfIndex = idx + 1;
    }

    const keptUtils = [];
    for (const rule of rules) {
      const isNonClassRule = rule.selectors.every(s => !s.bareClass);
      if (isNonClassRule) {
        keptUtils.push(`${rule.rawSelector}{${rule.declarations}}`);
        continue;
      }
      const activeSelectors = [];
      for (const sel of rule.selectors) {
        if (!sel.bareClass) {
          activeSelectors.push(sel.full);
          continue;
        }
        const isDynamic = matchesDynamicPrefix(sel.bareClass, dynamicPrefixes);
        const isSafelisted = matchesSafelist(sel.bareClass, this.safelist);
        if (usedClasses.has(sel.bareClass) || usedClasses.has(sel.rawClass) || isDynamic || isSafelisted) {
          let obfName = classMap[sel.bareClass];
          if (isDynamic || isSafelisted) {
            obfName = sel.bareClass;
            classMap[sel.bareClass] = sel.bareClass;
          } else if (!obfName) {
            do {
              obfName = CssOptimizer.#generateObfuscatedName(obfIndex++);
            } while (CssOptimizer.#ADBLOCK_CLASS_BLOCKLIST.has(obfName) || existingClasses.has(obfName));
            classMap[sel.bareClass] = obfName;
          }
          activeSelectors.push(`.${obfName}${sel.pseudo}${sel.extra}`);
        }
      }
      if (activeSelectors.length > 0) {
        keptUtils.push(`${activeSelectors.join(',')}{${rule.declarations}}`);
      }
    }

    const keptResponsive = buildResponsiveRules(rules, (sel, bp) => {
      if (!sel.bareClass) return null;
      const prefixed = `${bp}:${sel.bareClass}`;
      const isDynamic = matchesDynamicPrefix(prefixed, dynamicPrefixes);
      const isSafelisted = matchesSafelist(prefixed, this.safelist)
        || matchesSafelist(sel.bareClass, this.safelist);
      if (!(usedClasses.has(prefixed) || isDynamic || isSafelisted)) return null;
      let obfName = classMap[prefixed];
      if (isDynamic || isSafelisted) {
        obfName = prefixed;
        classMap[prefixed] = prefixed;
      } else if (!obfName) {
        do {
          obfName = CssOptimizer.#generateObfuscatedName(obfIndex++);
        } while (CssOptimizer.#ADBLOCK_CLASS_BLOCKLIST.has(obfName) || existingClasses.has(obfName));
        classMap[prefixed] = obfName;
      }
      const selEscaped = obfName.includes(':') ? obfName.replace(/:/g, '\\:') : obfName;
      return `.${selEscaped}${sel.pseudo}${sel.extra}`;
    });

    await this.#updateFilesWithClassMap(classMap);
    
    const mapPath = this.mapPath;
    if (!existsSync(path.dirname(mapPath))) {
      await fs.mkdir(path.dirname(mapPath), { recursive: true });
    }
    await fs.writeFile(mapPath, JSON.stringify(classMap, null, 2), 'utf8');

    const keptIconsCss = dynamicPrefixes.has('dstrn-')
      ? iconsCss
      : pruneCssClassRules(iconsCss, (cls) => (
        !cls.startsWith('dstrn-')
        || usedClasses.has(cls)
        || matchesDynamicPrefix(cls, dynamicPrefixes)
        || matchesSafelist(cls, this.safelist)
      ));

    const combined = [baseCss, keptIconsCss, componentsCss, userCss, atRules.join('\n'), keptUtils.join('\n'), keptResponsive].join('\n');
    const output = `${this.banner}\n${minifyCss(combined)}`;
    if (!existsSync(path.dirname(this.outputPath))) {
      await fs.mkdir(path.dirname(this.outputPath), { recursive: true });
    }
    await fs.writeFile(this.outputPath, output, 'utf8');

    return { usedClassCount: Object.keys(classMap).length, outputPath: this.outputPath };
  }

  async #updateFilesWithClassMap(classMap) {
    if (Object.keys(classMap).length === 0) return;

    const replaceContent = (content) => {
      let result = content;

      result = CssOptimizer.#replaceClassAttributes(result, classMap);

      CssOptimizer.#CLASSNAME_ASSIGN_RE.lastIndex = 0;
      result = result.replace(CssOptimizer.#CLASSNAME_ASSIGN_RE, (match, prefix, quote, inner) => {
        const replaced = quote === '`' ? CssOptimizer.#replaceTemplateLiteralClasses(inner, classMap) : CssOptimizer.#replaceClassTokens(inner, classMap);
        return `${prefix}${quote}${replaced}${quote}`;
      });

      CssOptimizer.#SET_ATTR_CLASS_RE.lastIndex = 0;
      result = result.replace(CssOptimizer.#SET_ATTR_CLASS_RE, (match, prefix, quote, inner) => {
        const replaced = quote === '`' ? CssOptimizer.#replaceTemplateLiteralClasses(inner, classMap) : CssOptimizer.#replaceClassTokens(inner, classMap);
        return `${prefix}${quote}${replaced}${quote}`;
      });

      result = CssOptimizer.#replaceHelperArrayClasses(result, classMap);

      CssOptimizer.#GLOBAL_DOM_HELPERS_RE.lastIndex = 0;
      result = result.replace(CssOptimizer.#GLOBAL_DOM_HELPERS_RE, (match, fn, quote, inner) => {
        const replaced = quote === '`' ? CssOptimizer.#replaceTemplateLiteralClasses(inner, classMap) : CssOptimizer.#replaceClassTokens(inner, classMap);
        return `${fn}(${quote}${replaced}${quote}`;
      });

      CssOptimizer.#ELEMENT_DOM_HELPERS_RE.lastIndex = 0;
      result = result.replace(CssOptimizer.#ELEMENT_DOM_HELPERS_RE, (match, prefix, quote, inner) => {
        const replaced = quote === '`' ? CssOptimizer.#replaceTemplateLiteralClasses(inner, classMap) : CssOptimizer.#replaceClassTokens(inner, classMap);
        return `${prefix}${quote}${replaced}${quote}`;
      });

      CssOptimizer.#CLASSLIST_METHOD_RE.lastIndex = 0;
      result = result.replace(CssOptimizer.#CLASSLIST_METHOD_RE, (match, prefix, args, suffix) => {
        const rewrittenArgs = args.replace(/(["'`])((?:\\.|(?!\1)[^\\])*?)\1/g, (m, q, inner) => {
          const replaced = q === '`' ? CssOptimizer.#replaceTemplateLiteralClasses(inner, classMap) : CssOptimizer.#replaceClassTokens(inner, classMap);
          return `${q}${replaced}${q}`;
        });
        return `${prefix}${rewrittenArgs}${suffix}`;
      });

      CssOptimizer.#SELECTOR_QUERY_RE.lastIndex = 0;
      result = result.replace(CssOptimizer.#SELECTOR_QUERY_RE, (match, prefix, quote, inner) => {
        const replaced = CssOptimizer.#replaceClassSelectors(inner, classMap);
        return `${prefix}${quote}${replaced}${quote}`;
      });

      CssOptimizer.#GET_BY_CLASS_RE.lastIndex = 0;
      result = result.replace(CssOptimizer.#GET_BY_CLASS_RE, (match, prefix, quote, inner) => {
        const replaced = quote === '`' ? CssOptimizer.#replaceTemplateLiteralClasses(inner, classMap) : CssOptimizer.#replaceClassTokens(inner, classMap);
        return `${prefix}${quote}${replaced}${quote}`;
      });

      return result;
    };

    if (this.dcPath && existsSync(this.dcPath)) {
      const manifestPath = path.join(this.dcPath, 'manifest.json');
      const manifest = await readJsonManifest(manifestPath);
      let manifestModified = false;

      const files = await walkDir(this.dcPath, { filter: (full) => full.endsWith('.dc') || full.endsWith('.d') });
      for (const full of files) {
        const content = await fs.readFile(full, 'utf8');
        const replaced = replaceContent(content);
        if (content === replaced) continue;

        await fs.writeFile(full, replaced, 'utf8');
        if (this.appKey && full.endsWith('.dc')) {
          const relative = path.relative(this.dcPath, full);
          const viewName = relative.replace(/\.dc$/, '').split(path.sep).join('.');
          manifest[`${viewName}.dc`] = signContent(replaced, this.appKey);
          manifestModified = true;
        }
      }

      if (manifestModified) {
        await writeJsonManifest(manifestPath, manifest);
      }
    }

    const scriptFiles = await this.#getScriptFiles();
    for (const scriptPath of scriptFiles) {
      if (existsSync(scriptPath)) {
        const resolvedSrc = path.resolve(scriptPath);
        const isFrameworkBundle = this.jsPath && resolvedSrc === path.resolve(this.jsPath);

        const jsContent = await fs.readFile(resolvedSrc, 'utf8');
        const replacedJs = replaceContent(jsContent);

        if (isFrameworkBundle) {
          if (jsContent !== replacedJs) {
            await fs.writeFile(resolvedSrc, replacedJs, 'utf8');
          }
        } else if (this.storagePublicDir) {
          const rel = this.publicDir ? path.relative(this.publicDir, resolvedSrc) : path.basename(resolvedSrc);
          const targetRel = rel.startsWith('..') ? path.basename(resolvedSrc) : rel;
          const targetPath = path.join(this.storagePublicDir, targetRel);
          await fs.mkdir(path.dirname(targetPath), { recursive: true });
          await fs.writeFile(targetPath, replacedJs, 'utf8');
        }
      }
    }
  }
}