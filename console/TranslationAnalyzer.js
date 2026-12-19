/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { projectBasePath } from '../core/support/BasePath.js';
import { walkDirSync } from '../core/support/InternalHelpers.js';

export default class TranslationAnalyzer {
  static #walkFiles(dir, extFilter) {
    return walkDirSync(dir, { filter: (full, entry) => extFilter(entry.name) });
  }

  static #flattenKeys(obj, prefix = '') {
    const keys = new Set();
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return keys;

    for (const [k, v] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const nested = TranslationAnalyzer.#flattenKeys(v, fullKey);
        for (const nk of nested) keys.add(nk);
      } else {
        keys.add(fullKey);
      }
    }
    return keys;
  }
  constructor(cwd = projectBasePath()) {
    this.cwd = cwd;
  }

  async analyze() {
    const { locales, keysByLocale, allKeys, fileErrors } = this.#loadTranslations();
    const { references, dynamicPrefixes } = this.#scanReferences();

    const missingInReferences = this.#findMissingInReferences(references, locales, keysByLocale, allKeys);
    const asymmetricKeys = this.#findAsymmetricKeys(locales, keysByLocale, allKeys);
    const unusedKeys = this.#findUnusedKeys(allKeys, references, dynamicPrefixes, locales, keysByLocale);

    const totalIssues = missingInReferences.length + asymmetricKeys.length + fileErrors.length;

    return {
      locales,
      totalKeys: allKeys.size,
      referencesCount: references.length,
      missingInReferences,
      asymmetricKeys,
      unusedKeys,
      fileErrors,
      totalIssues
    };
  }

  #findMissingInReferences(references, locales, keysByLocale, allKeys) {
    const missing = [];
    for (const ref of references) {
      const missingLocales = [];
      for (const loc of locales) {
        const locKeys = keysByLocale.get(loc) || new Set();
        if (!locKeys.has(ref.key)) {
          missingLocales.push(loc);
        }
      }

      if (missingLocales.length > 0) {
        missing.push({
          ...ref,
          missingLocales,
          definedInAny: allKeys.has(ref.key)
        });
      }
    }
    return missing;
  }

  #findAsymmetricKeys(locales, keysByLocale, allKeys) {
    const asymmetric = [];
    for (const loc of locales) {
      const locKeys = keysByLocale.get(loc) || new Set();
      for (const key of allKeys) {
        if (!locKeys.has(key)) {
          const definedIn = locales.filter(l => (keysByLocale.get(l) || new Set()).has(key));
          asymmetric.push({
            locale: loc,
            key,
            definedIn
          });
        }
      }
    }
    return asymmetric;
  }

  #findUnusedKeys(allKeys, references, dynamicPrefixes, locales, keysByLocale) {
    const referencedKeySet = new Set(references.map(r => r.key));
    const unused = [];

    for (const key of allKeys) {
      if (referencedKeySet.has(key)) continue;
      if (this.#isCoveredByPrefix(key, dynamicPrefixes)) continue;

      const definedIn = locales.filter(l => (keysByLocale.get(l) || new Set()).has(key));
      unused.push({
        key,
        definedIn
      });
    }

    unused.sort((a, b) => a.key.localeCompare(b.key));
    return unused;
  }

  #isCoveredByPrefix(key, prefixes) {
    for (const prefix of prefixes) {
      if (key === prefix || key.startsWith(`${prefix}.`)) {
        return true;
      }
    }
    return false;
  }

  #loadTranslations() {
    const langDir = path.join(this.cwd, 'lang');
    const locales = [];
    const keysByLocale = new Map();
    const allKeys = new Set();
    const fileErrors = [];

    if (!fs.existsSync(langDir)) {
      return { locales, keysByLocale, allKeys, fileErrors };
    }

    const entries = fs.readdirSync(langDir);
    for (const entry of entries) {
      if (entry.startsWith('.')) continue;
      const locPath = path.join(langDir, entry);
      if (!fs.statSync(locPath).isDirectory()) continue;

      const locale = entry;
      locales.push(locale);
      const locKeys = new Set();

      const jsonFiles = TranslationAnalyzer.#walkFiles(locPath, f => f.endsWith('.json'));
      for (const jf of jsonFiles) {
        const rel = path.relative(locPath, jf);
        const namespace = rel.replace(/\.json$/, '').split(path.sep).join('.');
        try {
          const content = fs.readFileSync(jf, 'utf8');
          const data = JSON.parse(content);
          const flat = TranslationAnalyzer.#flattenKeys(data, namespace);
          for (const k of flat) {
            locKeys.add(k);
            allKeys.add(k);
          }
        } catch (e) {
          fileErrors.push({
            file: path.relative(this.cwd, jf),
            error: e.message
          });
        }
      }
      keysByLocale.set(locale, locKeys);
    }

    locales.sort();
    return { locales, keysByLocale, allKeys, fileErrors };
  }

  #scanReferences() {
    const references = [];
    const dynamicPrefixes = new Set();

    const viewDirs = ['views', 'components'];
    for (const vd of viewDirs) {
      const dirPath = path.join(this.cwd, vd);
      const viewFiles = TranslationAnalyzer.#walkFiles(dirPath, f => f.endsWith('.d'));
      for (const vf of viewFiles) {
        this.#scanFile(vf, 'view', references, dynamicPrefixes);
      }
    }

    const codeDirs = [
      'controllers',
      'models',
      'middlewares',
      'routes',
      'jobs',
      'sockets',
      'console',
      'services',
      'app',
      'mail',
      'notifications',
      'events',
      'components',
      path.join('public', 'js', 'components')
    ];

    for (const cd of codeDirs) {
      const dirPath = path.join(this.cwd, cd);
      const jsFiles = TranslationAnalyzer.#walkFiles(dirPath, f => f.endsWith('.js'));
      for (const jf of jsFiles) {
        this.#scanFile(jf, 'code', references, dynamicPrefixes);
      }
    }

    return {
      references,
      dynamicPrefixes: Array.from(dynamicPrefixes)
    };
  }

  #scanFile(filePath, kind, references, dynamicPrefixes) {
    const relPath = path.relative(this.cwd, filePath);
    const content = fs.readFileSync(filePath, 'utf8');

    const staticQuotedRe = /(?:@t|\bLocale\.t|\bt)\s*\(\s*(?:(?:req|_req)\s*,\s*)?['"`]([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+)['"`]/g;
    const staticUnquotedRe = /@t\s*\(\s*(?:(?:req|_req)\s*,\s*)?([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+)/g;
    const dynamicTemplateRe = /(?:@t|\bLocale\.t|\bt)\s*\(\s*(?:(?:req|_req)\s*,\s*)?`([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)\.\$\{/g;
    const dynamicConcatRe = /(?:@t|\bLocale\.t|\bt)\s*\(\s*(?:(?:req|_req)\s*,\s*)?['"`]([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)\.['"`]\s*\+/g;

    let m;
    while ((m = staticQuotedRe.exec(content))) {
      if (m[1] && m[1].includes('.')) {
        const line = content.slice(0, m.index).split('\n').length;
        references.push({ key: m[1], file: relPath, line, kind });
      }
    }

    while ((m = staticUnquotedRe.exec(content))) {
      if (m[1] && m[1].includes('.')) {
        const line = content.slice(0, m.index).split('\n').length;
        references.push({ key: m[1], file: relPath, line, kind });
      }
    }

    while ((m = dynamicTemplateRe.exec(content))) {
      if (m[1]) {
        dynamicPrefixes.add(m[1]);
      }
    }

    while ((m = dynamicConcatRe.exec(content))) {
      if (m[1]) {
        dynamicPrefixes.add(m[1]);
      }
    }
  }
}