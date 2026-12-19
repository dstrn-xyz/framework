/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import Config from '../support/Config.js';
import { projectBasePath } from '../support/BasePath.js';
import { FRAMEWORK_BANNER } from '../Version.js';
import { substitutePlugins } from '../native/PluginInjector.js';
import { lazyImport } from '../support/Lazy.js';
import UtilityGenerator from './UtilityGenerator.js';
import {
  minifyCss,
  pruneCssClassRules,
  stripBanner,
  scanClassUsage,
  parseUtilityRules,
  buildResponsiveRules,
  responsiveVariantUsed,
  matchesDynamicPrefix,
  matchesSafelist,
} from './CssText.js';

const __dirname = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGEX_ALLOWED_WORDS = new Set(['return', 'throw', 'case', 'in', 'instanceof', 'typeof', 'void', 'yield', 'await', 'delete', 'new', 'else', 'do']);
const CLASS_EXPR_WORDS = new Set(['return', 'throw', 'new', 'typeof', 'void', 'yield', 'await', 'delete', 'case', 'in', 'instanceof', 'of', 'export', 'default']);

export default class AssetCompiler {
  static #buildJsBundleFiles(coreJsDir, componentDir, rootDir = projectBasePath()) {
    const coreComponents = this.#orderedCoreComponents(componentDir);
    const userComponents = this.#userComponentFiles(rootDir);
    const userMap = new Map(userComponents.map(([key, absPath]) => [key.toLowerCase(), [key, absPath]]));

    const bundledComponents = [];
    bundledComponents.push(['components/dComponent', 'components/dComponent.js']);

    for (const f of coreComponents) {
      if (f === 'dComponent.js') continue;
      const key = `components/${f.replace('.js', '')}`;
      const userOverride = userMap.get(key.toLowerCase());
      // a user component with the same name replaces the core one, user dComponent files are filtered out before bundling
      if (userOverride) {
        bundledComponents.push(userOverride);
        userMap.delete(key.toLowerCase());
      } else {
        bundledComponents.push([key, `components/${f}`]);
      }
    }

    for (const [lowerKey, [key, absPath]] of userMap.entries()) {
      if (lowerKey === 'components/dcomponent') continue;
      bundledComponents.push([key, absPath]);
    }

    // this list puts dComponent first among components and utils last while dependency sorting later only reorders the component slots
    return [
      ['dstrn', 'dstrn.js'],
      ['native', 'native.js'],
      ...bundledComponents,
      ['utils', 'utils.js']
    ];
  }

  static #orderedCoreComponents(componentDir) {
    if (!fs.existsSync(componentDir)) return [];
    const files = fs.readdirSync(componentDir).filter(f => f.endsWith('.js'));
    return [
      ...files.filter(f => f === 'dComponent.js'),
      ...files.filter(f => f !== 'dComponent.js')
    ].filter(f => f !== 'native.js' && f !== 'utils.js');
  }

  static #walkProjectFiles(dir, extensions) {
    const out = [];
    const visit = (current) => {
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          visit(full);
        } else if (extensions.some(ext => entry.name.endsWith(ext))) {
          out.push(full);
        }
      }
    };
    visit(dir);
    return out;
  }

  static #readFilesText(files) {
    const texts = [];
    for (const f of files) {
      try {
        texts.push(fs.readFileSync(f, 'utf8'));
      } catch {}
    }
    return texts;
  }

  static #scanProjectClassUsage(projectRoot, coreJsDir, extraTexts = []) {
    const projectFiles = [
      ...this.#walkProjectFiles(path.join(projectRoot, 'views'), ['.d']),
      ...this.#walkProjectFiles(path.join(projectRoot, 'storage', 'framework', 'views'), ['.dc', '.d']),
      ...this.#walkProjectFiles(path.join(projectRoot, 'public'), ['.js', '.css'])
    ];
    const coreFiles = [
      path.join(coreJsDir, 'dstrn.js'),
      path.join(coreJsDir, 'native.js'),
      path.join(coreJsDir, 'utils.js'),
      ...this.#walkProjectFiles(path.join(coreJsDir, 'components'), ['.js'])
    ];
    const texts = [...this.#readFilesText(projectFiles), ...this.#readFilesText(coreFiles), ...extraTexts];
    const { used, dynamicPrefixes } = scanClassUsage(texts);
    return { used, dynamicPrefixes, foundProject: projectFiles.length > 0 };
  }

  static #pruneUnusedCoreComponents(files, coreJsDir, projectRoot) {
    // server side app code can reference components from plain strings so those sources count as usage too
    const serverDirs = ['controllers', 'routes', 'middlewares', 'models', 'jobs', 'database', 'services'];
    const projectTexts = this.#readFilesText([
      ...this.#walkProjectFiles(path.join(projectRoot, 'views'), ['.d']),
      ...this.#walkProjectFiles(path.join(projectRoot, 'storage', 'framework', 'views'), ['.dc', '.d']),
      ...this.#walkProjectFiles(path.join(projectRoot, 'public'), ['.js', '.css']),
      ...serverDirs.flatMap(dir => this.#walkProjectFiles(path.join(projectRoot, dir), ['.js', '.mjs']))
    ]);
    if (projectTexts.length === 0) return files;

    const dynamicRe = /(^|[^a-z0-9-])d-(?=['"`]|\$\{)/;
    const usedTags = new Set();
    const absorb = (text) => {
      const tagRe = /d-[a-z0-9-]+/g;
      let m;
      while ((m = tagRe.exec(text)) !== null) usedTags.add(m[0]);
    };
    for (const text of projectTexts) {
      if (dynamicRe.test(text)) return files;
      absorb(text);
    }

    const coreContents = new Map();
    for (const [key, filename] of files) {
      if (!key.startsWith('components/') || path.isAbsolute(filename)) continue;
      try {
        coreContents.set(key, fs.readFileSync(path.join(coreJsDir, filename), 'utf8'));
      } catch {}
    }
    for (const filename of ['dstrn.js', 'native.js', 'utils.js']) {
      try {
        const text = fs.readFileSync(path.join(coreJsDir, filename), 'utf8');
        if (dynamicRe.test(text)) return files;
        absorb(text);
      } catch {}
    }

    const kept = new Set(['dstrn', 'native', 'utils', 'components/dComponent']);
    const tagByKey = new Map();
    const classOwner = new Map();
    const parentByKey = new Map();
    for (const [key, content] of coreContents) {
      const tagMatch = content.match(/static\s+get\s+tag\s*\(\)\s*\{\s*return\s*['"]([^'"]+)['"]/)
        || content.match(/static\s+tag\s*=\s*['"]([^'"]+)['"]/);
      if (tagMatch) {
        tagByKey.set(key, tagMatch[1].toLowerCase());
      } else {
        kept.add(key);
      }
      if (dynamicRe.test(content)) return files;
      const classMatch = content.match(/\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+([A-Za-z_$][\w$]*)/);
      if (classMatch) {
        classOwner.set(classMatch[1], key);
        parentByKey.set(key, classMatch[2]);
      }
    }

    for (const [key, tag] of tagByKey) {
      if (usedTags.has(tag)) kept.add(key);
    }
    const queue = [...kept];
    while (queue.length > 0) {
      const key = queue.shift();
      const content = coreContents.get(key);
      if (content) absorb(content);
      const parent = parentByKey.get(key);
      const owner = parent ? classOwner.get(parent) : null;
      if (owner && !kept.has(owner)) {
        kept.add(owner);
        queue.push(owner);
      }
      for (const [otherKey, tag] of tagByKey) {
        if (usedTags.has(tag) && !kept.has(otherKey)) {
          kept.add(otherKey);
          queue.push(otherKey);
        }
      }
    }

    return files.filter(([key, filename]) => (
      !key.startsWith('components/') || path.isAbsolute(filename) || kept.has(key)
    ));
  }

  static #userComponentFiles(rootDir) {
    const userDir = path.join(rootDir, 'public', 'js', 'components');
    if (!fs.existsSync(userDir)) return [];
    return fs.readdirSync(userDir)
      .filter(f => f.endsWith('.js'))
      .filter(f => !/^(?:d-?component|component)\.js$/i.test(f))
      .sort()
      .map(f => [`components/${f.replace('.js', '')}`, path.join(userDir, f)]);
  }

  static discoverPlugins(rootDir = projectBasePath()) {
    const pluginsDir = path.join(rootDir, 'native', 'plugins');
    if (!fs.existsSync(pluginsDir)) return [];

    const entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
    const result = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const indexPath = path.join(pluginsDir, entry.name, 'index.js');
      if (fs.existsSync(indexPath)) {
        result.push({ key: `plugins/${entry.name}`, filePath: indexPath });
      }
    }
    result.sort((a, b) => a.key.localeCompare(b.key));
    return result;
  }

  // generated from the server sources so the browser bundle cannot drift from Escape.js and the pure Helpers type checks
  static async #generateUtilsSection() {
    try {
      const escapeSource = stripBanner(await fs.promises.readFile(path.join(__dirname, 'support', 'Escape.js'), 'utf8'))
        .replace(/^export function /gm, 'function ');
      const helpersSource = await fs.promises.readFile(path.join(__dirname, 'support', 'Helpers.js'), 'utf8');
      const typeStart = helpersSource.indexOf('// type checks');
      const typeEnd = helpersSource.indexOf('// string and array utilities');
      if (typeStart === -1 || typeEnd === -1 || typeEnd <= typeStart) return null;
      const typeSection = helpersSource.slice(typeStart, typeEnd).replace(/^export const /gm, 'const ');
      const hasValue = "  const hasValue = (value) => {\n    return !isEmpty(value) && !isNull(value) && !isUndefined(value);\n  };";
      return `${escapeSource}\n${typeSection}${hasValue}`;
    } catch {
      return null;
    }
  }

  static async compileJs(projectRoot = projectBasePath(), options = {}) {
    const outputPath = path.join(projectRoot, 'storage', 'framework', 'public', 'js', 'dstrn.js');
    const coreJsDir = path.join(__dirname, 'js');
    const componentDir = path.join(coreJsDir, 'components');

    const files = this.#buildJsBundleFiles(coreJsDir, componentDir, projectRoot);
    const plugins = this.discoverPlugins(projectRoot);

    const isLocal = Config.get('app.env', 'local') === 'local';
    const isDebug = isLocal && Config.get('app.debug') === true;
    const pruneEnabled = options.pruneComponents !== undefined
      ? options.pruneComponents !== false
      : Config.get('app.pruneComponents', true) !== false;
    const bundleFiles = (!isLocal && pruneEnabled)
      ? this.#pruneUnusedCoreComponents(files, coreJsDir, projectRoot)
      : files;

    const jsContent = {};
    const componentDeps = new Map();
    for (const [key, filename] of bundleFiles) {
      const filePath = path.isAbsolute(filename) ? filename : path.join(coreJsDir, filename);
      let content;
      try {
        content = await fs.promises.readFile(filePath, 'utf8');
      } catch {
        const err = new Error(`compiling js failed, ${filePath} doesn't exist`);
        return { success: false, error: err };
      }
      if (filename === 'native.js') {
        const userPluginsRoot = path.join(projectRoot, 'native', 'plugins');
        content = substitutePlugins(content, fs.existsSync(userPluginsRoot) ? userPluginsRoot : null);
      }
      content = stripBanner(content);

      if (key === 'utils') {
        const generated = await this.#generateUtilsSection();
        const beginMarker = '// __BEGIN_GENERATED_UTILS__';
        const endMarker = '// __END_GENERATED_UTILS__';
        const begin = content.indexOf(beginMarker);
        const end = begin === -1 ? -1 : content.indexOf(endMarker, begin);
        if (!generated || begin === -1 || end === -1) {
          const err = new Error('compiling js failed, generated utils section markers missing in utils.js');
          return { success: false, error: err };
        }
        content = content.slice(0, begin) + `${beginMarker}\n${generated}\n  ` + content.slice(end);
      }

      if (key.startsWith('components/') && key !== 'components/dComponent') {
        const compName = key.replace('components/', '');
        let syntaxError = null;
        try {
          vm.compileFunction(content);
        } catch (e) {
          syntaxError = e;
        }

        if (syntaxError) {
          if (isDebug) {
            console.warn(`[component] failed to parse component "${compName}": ${syntaxError.message}`);
            const safeMsg = JSON.stringify(`[component] failed to parse component "${compName}": ${syntaxError.message}`);
            content = `if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) { console.warn(${safeMsg}); }`;
          } else {
            const err = new Error(`compiling js failed, syntax error in ${key}: ${syntaxError.message}`);
            return { success: false, error: err };
          }
        } else {
          const { hoistedCode, classNames, parentNames } = this.#hoistTopLevelClasses(content);
          componentDeps.set(key, { classNames, parentNames });
          const varDecl = classNames.length > 0 ? `var ${classNames.join(', ')};\n` : '';
          content = `${varDecl}try {\n${hoistedCode}\n} catch (err) {\n  if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) {\n    console.warn('[component] failed to initialize component "${compName}":', err);\n  }\n}`;
        }
      }

      jsContent[key] = content;
    }

    const orderedKeys = this.#orderBundleKeys(Object.keys(jsContent), componentDeps);
    const combinedJs = orderedKeys.map(k => jsContent[k]).join('\n');
    let minified;
    try {
      const terser = await lazyImport('terser');
      const terserOptions = {
        keep_fnames: false,
        keep_classnames: false,
      };
      const globalDefs = {
        __DF_DEBUG__: isDebug,
        'window.__DF_DEBUG__': isDebug
      };
      if (isLocal) {
        terserOptions.compress = { passes: 1, global_defs: globalDefs };
        terserOptions.mangle = false;
        terserOptions.format = { comments: 'all', beautify: true };
      } else {
        terserOptions.compress = { passes: 3, reduce_funcs: true, inline: true, global_defs: globalDefs };
        terserOptions.mangle = { toplevel: true };
      }
      minified = await terser.minify(combinedJs, terserOptions);
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      return { success: false, error: err };
    }

    if (minified.error) {
      const err = minified.error instanceof Error ? minified.error : new Error(minified.error);
      return { success: false, error: err };
    }

    const outputDir = path.dirname(outputPath);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    const banner = options.banner || FRAMEWORK_BANNER;
    const tmpPath = `${outputPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, `${banner}\n${minified.code}`);
      fs.renameSync(tmpPath, outputPath);
    } catch (e) {
      try { fs.unlinkSync(tmpPath); } catch { }
      const err = e instanceof Error ? e : new Error(String(e));
      return { success: false, error: err };
    }

    return { success: true, outputPath, pluginCount: plugins.length };
  }

  static #loadCoreComponentsCss(coreCssDir) {
    const compDir = path.join(coreCssDir, 'components');
    if (fs.existsSync(compDir)) {
      const files = fs.readdirSync(compDir).filter(f => f.endsWith('.css')).sort();
      return files.map(f => fs.readFileSync(path.join(compDir, f), 'utf8')).join('\n');
    }
    return '';
  }

  static compileCss(projectRoot = projectBasePath(), options = {}) {
    const outputPath = path.join(projectRoot, 'storage', 'framework', 'public', 'css', 'dstrn.css');
    const outputDir = path.dirname(outputPath);
    const coreCssDir = path.join(__dirname, 'css');

    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    const baseCssPath = path.join(coreCssDir, 'dstrn.css');
    const iconsCssPath = path.join(coreCssDir, 'dstrn-icons.css');
    const utilsCssPath = path.join(coreCssDir, 'dstrn-utils.css');

    if (!fs.existsSync(baseCssPath) || !fs.existsSync(iconsCssPath) || !fs.existsSync(utilsCssPath)) {
      const missing = !fs.existsSync(baseCssPath) ? baseCssPath : (!fs.existsSync(iconsCssPath) ? iconsCssPath : utilsCssPath);
      const err = new Error(`compiling css failed, ${missing} doesn't exist`);
      return { success: false, error: err };
    }

    const baseCss = fs.readFileSync(baseCssPath, 'utf8');
    const iconsCss = fs.readFileSync(iconsCssPath, 'utf8');
    const rawUtilsCss = fs.readFileSync(utilsCssPath, 'utf8');
    const dynamicUtils = UtilityGenerator.generate();
    const utilsCss = `${rawUtilsCss}\n${dynamicUtils}`;
    const componentsCss = this.#loadCoreComponentsCss(coreCssDir);

    const userComponentsDir = path.join(projectRoot, 'public', 'css', 'components');
    let userComponentsCss = '';
    if (fs.existsSync(userComponentsDir)) {
      fs.readdirSync(userComponentsDir).filter(f => f.endsWith('.css')).forEach(f => {
        userComponentsCss += fs.readFileSync(path.join(userComponentsDir, f), 'utf8') + '\n';
      });
    }

    const safelist = options.safelist || [];
    let usedClasses = null;
    let dynamicPrefixes = new Set();
    if (options.prune !== false && Config.get('app.env', 'local') !== 'local') {
      const scan = this.#scanProjectClassUsage(projectRoot, path.join(__dirname, 'js'), [componentsCss, userComponentsCss]);
      if (scan.foundProject) {
        usedClasses = scan.used;
        dynamicPrefixes = scan.dynamicPrefixes;
      }
    }

    const { rules: parsedRules } = parseUtilityRules(utilsCss);
    const output = buildResponsiveRules(parsedRules, (sel, prefix) => {
      const m = sel.full.match(/^\.([a-zA-Z0-9\-_]+)/);
      if (!m) return null;
      if (usedClasses && !responsiveVariantUsed(sel.bareClass, m[1], prefix, usedClasses, dynamicPrefixes, safelist)) return null;
      return sel.full.replace(/^\.([a-zA-Z0-9\-_]+)/, `.${prefix}\\:$1`);
    });

    const keptIconsCss = (usedClasses && !dynamicPrefixes.has('dstrn-'))
      ? pruneCssClassRules(iconsCss, (cls) => (
        !cls.startsWith('dstrn-')
        || usedClasses.has(cls)
        || matchesDynamicPrefix(cls, dynamicPrefixes)
        || matchesSafelist(cls, safelist)
      ))
      : iconsCss;

    const combined = `${baseCss}\n${keptIconsCss}\n${componentsCss}\n${userComponentsCss}\n${utilsCss}\n${output}`;
    const minified = minifyCss(combined);

    const banner = options.banner || FRAMEWORK_BANNER;
    const tmpPath = `${outputPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, `${banner}\n${minified}`);
      fs.renameSync(tmpPath, outputPath);
    } catch (e) {
      if (fs.existsSync(tmpPath)) {
        try { fs.unlinkSync(tmpPath); } catch {}
      }
      const err = e instanceof Error ? e : new Error(String(e));
      return { success: false, error: err };
    }

    this.syncFonts(projectRoot);
    return { success: true, outputPath };
  }

  static syncFonts(projectRoot = projectBasePath()) {
    const coreFontsDir = path.join(__dirname, 'fonts');
    const targetDir = path.join(projectRoot, 'storage', 'framework', 'public', 'font');
    if (!fs.existsSync(coreFontsDir)) return { success: true, count: 0 };

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const fontFiles = fs.readdirSync(coreFontsDir).filter(f => f.endsWith('.woff2'));
    for (const f of fontFiles) {
      const src = path.join(coreFontsDir, f);
      const dest = path.join(targetDir, f);
      fs.copyFileSync(src, dest);
    }
    return { success: true, count: fontFiles.length };
  }


  static #skipCommentOrString(code, i) {
    const ch = code[i];
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2);
      return nl === -1 ? code.length : nl + 1;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      return end === -1 ? code.length : end + 2;
    }
    if (ch === '\'' || ch === '"') {
      let j = i + 1;
      while (j < code.length) {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === ch) return j + 1;
        j++;
      }
      return code.length;
    }
    return -1;
  }

  static #skipRegex(code, i) {
    let j = i + 1;
    let inCharClass = false;
    while (j < code.length) {
      const ch = code[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === '[') { inCharClass = true; j++; continue; }
      if (ch === ']' && inCharClass) { inCharClass = false; j++; continue; }
      if (ch === '/' && !inCharClass) {
        j++;
        while (j < code.length && /[a-z]/i.test(code[j])) j++;
        return j;
      }
      if (ch === '\n') return i + 1;
      j++;
    }
    return code.length;
  }

  static #isRegexAllowed(prevNonWs, prevWord) {
    if (!prevNonWs) return true;
    if ('=(,[?:!&|+-*/%^~<>{};'.includes(prevNonWs)) return true;
    return REGEX_ALLOWED_WORDS.has(prevWord);
  }

  static #isClassDeclContext(prevNonWs, prevWord) {
    if (prevNonWs && '=(,[?:!&|+-*/%^~<>'.includes(prevNonWs)) return false;
    return !CLASS_EXPR_WORDS.has(prevWord);
  }

  static #hoistTopLevelClasses(code) {
    const classNames = [];
    const parentNames = [];
    const templateStack = [];
    const out = [];
    let lastPos = 0;
    let depth = 0;
    let inTemplate = false;
    let prevNonWs = null;
    let prevWord = '';
    let pendingClassDepth = -1;
    let i = 0;

    while (i < code.length) {
      const ch = code[i];

      if (inTemplate) {
        if (ch === '\\') { i += 2; continue; }
        if (ch === '`') { inTemplate = false; prevNonWs = '`'; prevWord = ''; i++; continue; }
        if (ch === '$' && code[i + 1] === '{') {
          templateStack.push(depth);
          inTemplate = false;
          depth++;
          prevNonWs = '{';
          prevWord = '';
          i += 2;
          continue;
        }
        i++;
        continue;
      }

      const skipped = this.#skipCommentOrString(code, i);
      if (skipped !== -1) {
        if (ch === '\'' || ch === '"') { prevNonWs = ch; prevWord = ''; }
        i = skipped;
        continue;
      }

      if (ch === '/' && this.#isRegexAllowed(prevNonWs, prevWord)) {
        i = this.#skipRegex(code, i);
        prevNonWs = '/';
        prevWord = '';
        continue;
      }

      if (ch === '`') { inTemplate = true; i++; continue; }

      if (ch === '{') {
        depth++;
        prevNonWs = '{';
        prevWord = '';
        i++;
        continue;
      }

      if (ch === '}') {
        depth = Math.max(0, depth - 1);
        if (templateStack.length > 0 && templateStack[templateStack.length - 1] === depth) {
          templateStack.pop();
          inTemplate = true;
        } else if (pendingClassDepth === depth) {
          pendingClassDepth = -1;
          let k = i + 1;
          while (k < code.length && /\s/.test(code[k])) k++;
          if (code[k] !== ';') {
            out.push(code.slice(lastPos, i + 1), ';');
            lastPos = i + 1;
          }
        }
        prevNonWs = '}';
        prevWord = '';
        i++;
        continue;
      }

      if (/[A-Za-z_$]/.test(ch)) {
        let end = i + 1;
        while (end < code.length && /[A-Za-z0-9_$]/.test(code[end])) end++;
        const word = code.slice(i, end);

        if (depth === 0 && word === 'class' && this.#isClassDeclContext(prevNonWs, prevWord)) {
          const rest = code.slice(end);
          const declMatch = rest.match(/^(\s+)([A-Za-z_$][A-Za-z0-9_$]*)(?:\s+extends\s+([A-Za-z_$][A-Za-z0-9_$]*))?/);
          if (declMatch && declMatch[2] !== 'extends') {
            const name = declMatch[2];
            if (!classNames.includes(name)) classNames.push(name);
            if (declMatch[3] && !parentNames.includes(declMatch[3])) parentNames.push(declMatch[3]);
            out.push(code.slice(lastPos, i), `${name} = class${declMatch[1]}${name}`);
            lastPos = end + declMatch[1].length + name.length;
            pendingClassDepth = 0;
            prevNonWs = name[name.length - 1];
            prevWord = name;
            i = lastPos;
            continue;
          }
        }

        prevWord = word;
        prevNonWs = word[word.length - 1];
        i = end;
        continue;
      }

      if (!/\s/.test(ch)) {
        prevNonWs = ch;
        prevWord = '';
      }
      i++;
    }

    out.push(code.slice(lastPos));
    return { hoistedCode: out.join(''), classNames, parentNames };
  }

  static #orderBundleKeys(keys, componentDeps) {
    const compKeys = keys.filter(k => k.startsWith('components/') && k !== 'components/dComponent');
    if (compKeys.length <= 1) return keys;

    const classOwner = new Map();
    for (const k of compKeys) {
      const info = componentDeps.get(k);
      if (!info) continue;
      for (const cls of info.classNames) classOwner.set(cls, k);
    }

    const visited = new Set();
    const visiting = new Set();
    const sorted = [];

    const visit = (k) => {
      if (visited.has(k) || visiting.has(k)) return;
      visiting.add(k);
      const info = componentDeps.get(k);
      if (info) {
        for (const parent of info.parentNames) {
          const owner = classOwner.get(parent);
          if (owner && owner !== k) visit(owner);
        }
      }
      visiting.delete(k);
      visited.add(k);
      sorted.push(k);
    };

    for (const k of compKeys) visit(k);

    let compIdx = 0;
    return keys.map(k => (k.startsWith('components/') && k !== 'components/dComponent') ? sorted[compIdx++] : k);
  }
}