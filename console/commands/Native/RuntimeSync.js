/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import Terminal from '../../Terminal.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST_NAME = '.dframework-runtime.json';
const HASH_PATTERN = /^[a-f0-9]{64}$/;

export default class RuntimeSync {
  #iosNameMap = undefined;

  constructor(projectRoot, platform, options = {}) {
    this.projectRoot = projectRoot;
    this.platform = platform;
    this.runtimeDir = options.runtimeDir || path.join(projectRoot, 'native', 'runtimes', platform);
    this.templateDir = options.templateDir || path.join(__dirname, '..', '..', '..', 'runtimes', platform);
    this.version = options.frameworkVersion || RuntimeSync.frameworkVersion();
    this.warn = options.warn || ((msg) => Terminal.warn(msg));
    this.exempt = RuntimeSync.exemptPaths(platform, this.templateDir);
  }

  static frameworkVersion() {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8'));
      return pkg.version || 'unknown';
    } catch {
      return 'unknown';
    }
  }

  manifestPath() {
    return path.join(this.runtimeDir, MANIFEST_NAME);
  }

  readManifest() {
    const empty = { frameworkVersion: null, files: {} };
    const manifestPath = this.manifestPath();
    if (!fs.existsSync(manifestPath)) return empty;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.warn(`ignoring malformed runtime manifest ${manifestPath}`);
        return empty;
      }
      const files = {};
      if (parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files)) {
        for (const [rel, hash] of Object.entries(parsed.files)) {
          if (typeof hash === 'string' && HASH_PATTERN.test(hash)) files[rel] = hash;
        }
      }
      return {
        frameworkVersion: typeof parsed.frameworkVersion === 'string' ? parsed.frameworkVersion : null,
        files,
      };
    } catch (err) {
      this.warn(`ignoring unreadable runtime manifest ${manifestPath}: ${err.message}`);
      return empty;
    }
  }

  writeManifest(files) {
    const sorted = {};
    for (const rel of Object.keys(files).sort()) sorted[rel] = files[rel];
    const payload = { frameworkVersion: this.version, files: sorted };
    if (!this.#ensureWritableTarget(this.manifestPath())) {
      throw new Error(`refusing to write runtime manifest through a symlink at ${this.manifestPath()}`);
    }
    // write beside the manifest and rename so a crash never leaves truncated json behind
    const tmpPath = `${this.manifestPath()}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n');
    fs.renameSync(tmpPath, this.manifestPath());
  }

  static recordBaseline(runtimeDir, templateDir, platform = null, options = {}) {
    const sync = new RuntimeSync(null, platform || path.basename(runtimeDir), { runtimeDir, templateDir });
    const files = sync.#templateHashes(options.copyHashes || []);
    sync.writeManifest(files);
    return files;
  }

  // a new or old copy gets template hashes as a conservative baseline, an existing manifest is kept
  static ensureBaseline(runtimeDir, templateDir, platform = null, options = {}) {
    if (fs.existsSync(path.join(runtimeDir, MANIFEST_NAME))) return false;
    RuntimeSync.recordBaseline(runtimeDir, templateDir, platform, options);
    return true;
  }

  ensureBaseline(options = {}) {
    if (fs.existsSync(this.manifestPath())) return false;
    this.writeManifest(this.#templateHashes(options.copyHashes || []));
    return true;
  }

  update() {
    const result = { updated: [], conflicts: [], missing: [], added: [], removed: [], unchanged: [] };
    if (!fs.existsSync(this.runtimeDir)) return result;
    if (!fs.existsSync(this.templateDir)) {
      throw new Error(`framework runtime template for ${this.platform} not found at ${this.templateDir}`);
    }

    const manifest = this.readManifest();
    const recorded = { ...manifest.files };
    let manifestChanged = false;

    const upstream = new Map();
    for (const rel of RuntimeSync.#listTemplateFiles(this.templateDir)) {
      if (this.#isExempt(rel)) {
        // an exempt file is injection owned so an old record for it is dropped without touching the copy
        if (recorded[rel] !== undefined) {
          delete recorded[rel];
          manifestChanged = true;
        }
        continue;
      }
      const content = fs.readFileSync(path.join(this.templateDir, ...rel.split('/')));
      upstream.set(rel, RuntimeSync.#sha256(content));
    }

    const rels = [...new Set([...upstream.keys(), ...Object.keys(recorded)])].sort();
    for (const rel of rels) {
      const mappedRel = this.#copyRel(rel);
      const target = mappedRel ? this.#resolveTarget(mappedRel) : null;
      if (!target) {
        this.warn(`skipping unsafe runtime path ${rel}`);
        result.conflicts.push(rel);
        continue;
      }

      const upstreamHash = upstream.has(rel) ? upstream.get(rel) : null;
      const recordedHash = recorded[rel] ?? null;
      const currentHash = this.#currentHash(target);

      if (upstreamHash === null) {
        if (recordedHash === null) continue;
        if (currentHash === recordedHash) {
          if (!this.#ensureWritableTarget(target)) {
            this.warn(`skipping removal of ${rel}: not a safe regular file inside ${this.runtimeDir}`);
            result.conflicts.push(rel);
            continue;
          }
          fs.rmSync(target);
          delete recorded[rel];
          manifestChanged = true;
          result.removed.push(rel);
        } else {
          result.conflicts.push(rel);
        }
        continue;
      }

      if (recordedHash === null) {
        if (currentHash !== null && currentHash !== upstreamHash) {
          result.conflicts.push(rel);
          continue;
        }
        if (!this.#ensureWritableTarget(target)) {
          this.warn(`skipping update of ${rel}: not a safe regular file inside ${this.runtimeDir}`);
          result.conflicts.push(rel);
          continue;
        }
        if (currentHash === upstreamHash) {
          recorded[rel] = upstreamHash;
          manifestChanged = true;
          result.unchanged.push(rel);
          continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, fs.readFileSync(path.join(this.templateDir, ...rel.split('/'))));
        recorded[rel] = upstreamHash;
        manifestChanged = true;
        result.added.push(rel);
        continue;
      }

      if (currentHash === null) {
        // never restore a deleted file because it may be an intentional user deletion
        result.missing.push(rel);
        continue;
      }

      if (currentHash === recordedHash) {
        if (upstreamHash === recordedHash) {
          result.unchanged.push(rel);
          continue;
        }
        if (!this.#ensureWritableTarget(target)) {
          this.warn(`skipping update of ${rel}: not a safe regular file inside ${this.runtimeDir}`);
          result.conflicts.push(rel);
          continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, fs.readFileSync(path.join(this.templateDir, ...rel.split('/'))));
        recorded[rel] = upstreamHash;
        manifestChanged = true;
        result.updated.push(rel);
        continue;
      }

      // the copy differs from the baseline, keep user edits unless they already match upstream
      if (currentHash === upstreamHash) {
        recorded[rel] = upstreamHash;
        manifestChanged = true;
        result.unchanged.push(rel);
        continue;
      }
      if (upstreamHash === recordedHash) {
        result.unchanged.push(rel);
        continue;
      }
      result.conflicts.push(rel);
    }

    if (manifestChanged) this.writeManifest(recorded);
    return result;
  }

  /**
   * relative paths owned by injection, never tracked and never touched by update
   * a trailing slash marks a directory tree and a trailing dash marks a generated name prefix
   */
  static exemptPaths(platform, templateDir = null) {
    const entries = new Set();

    if (platform === 'ios') {
      const source = RuntimeSync.#iosSourceDir(templateDir);
      entries.add('Info.plist');
      entries.add('icon.png');
      entries.add(`${source}/ViewController.swift`);
      entries.add(`${source}/Plugins.swift`);
      entries.add(`${source}/polyfill/bridge.js`);
      entries.add(`${source}/static/`);
      entries.add(`${source}/Assets.xcassets/AppIcon.appiconset/`);
      entries.add(`${source}/Assets.xcassets/AppIcon.icon/`);
      entries.add(`${source}/plugins/`);

      let rootEntries = [];
      try { rootEntries = fs.readdirSync(templateDir, { withFileTypes: true }); } catch { rootEntries = []; }
      for (const entry of rootEntries) {
        if (entry.isFile() && entry.name.endsWith('.entitlements')) entries.add(entry.name);
        if (entry.isDirectory() && entry.name.endsWith('.xcodeproj')) entries.add(`${entry.name}/project.pbxproj`);
      }
      if (![...entries].some((e) => e.endsWith('.entitlements'))) entries.add('dframework.entitlements');
      if (![...entries].some((e) => e.includes('.xcodeproj/'))) entries.add('dframework.xcodeproj/project.pbxproj');
    } else if (platform === 'android') {
      entries.add('app/src/main/AndroidManifest.xml');
      entries.add('app/build.gradle');
      entries.add('app/src/main/res/values/strings.xml');
      entries.add('app/src/main/res/values/themes.xml');
      entries.add('app/src/main/res/values/colors.xml');
      entries.add('app/src/main/assets/bridge.js');
      entries.add('app/src/main/java/com/dframework/native/Plugins.kt');
      entries.add('app/src/main/java/com/dframework/MainActivity.kt');
      entries.add('app/src/main/res/mipmap-');
      entries.add('app/src/main/assets/static/');
      entries.add('app/src/main/java/com/dframework/native/plugins/');
    } else if (platform === 'desktop') {
      entries.add('src-tauri/tauri.conf.json');
      entries.add('src-tauri/Cargo.toml');
      entries.add('src-tauri/icons/');
      entries.add('dist/');
      entries.add('src-tauri/src/');
    }

    return [...entries].sort();
  }

  static isExempt(rel, exempt) {
    for (const entry of exempt) {
      if (entry.endsWith('/') || entry.endsWith('-')) {
        if (rel.startsWith(entry)) return true;
      } else if (rel === entry) {
        return true;
      }
    }
    return false;
  }

  #isExempt(rel) {
    return RuntimeSync.isExempt(rel, this.exempt);
  }

  #copyRel(rel) {
    if (this.platform !== 'ios') return rel;
    if (this.#iosNameMap === undefined) {
      const from = RuntimeSync.#iosSourceDir(this.templateDir);
      const to = RuntimeSync.#iosCopySourceDir(this.runtimeDir, this.templateDir, from);
      this.#iosNameMap = to === null ? 'unmapped' : (from === to ? null : { from, to });
    }
    if (this.#iosNameMap === 'unmapped') {
      // only paths under the renamed source names need the mapping, everything else resolves as is
      const from = RuntimeSync.#iosSourceDir(this.templateDir);
      const touches = rel.split('/').some((seg) => seg === from || seg === `${from}.xcodeproj` || seg === `${from}.xcscheme`);
      return touches ? null : rel;
    }
    if (!this.#iosNameMap) return rel;
    const { from, to } = this.#iosNameMap;
    return rel.split('/').map((seg) => {
      if (seg === from) return to;
      if (seg === `${from}.xcodeproj`) return `${to}.xcodeproj`;
      if (seg === `${from}.xcscheme`) return `${to}.xcscheme`;
      return seg;
    }).join('/');
  }

  static #iosCopySourceDir(runtimeDir, templateDir, templateSource) {
    let entries = [];
    try { entries = fs.readdirSync(runtimeDir, { withFileTypes: true }); } catch { entries = []; }
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    for (const name of dirs) {
      if (fs.existsSync(path.join(runtimeDir, name, 'ViewController.swift'))) return name;
    }
    if (dirs.includes(templateSource)) return templateSource;
    // a copy whose shell file is gone can still be recognized by shared template file suffix
    const suffixes = RuntimeSync.#listTemplateFiles(templateDir)
      .filter((rel) => rel.startsWith(`${templateSource}/`))
      .map((rel) => rel.slice(templateSource.length + 1));
    for (const name of dirs) {
      if (name.endsWith('.xcodeproj')) continue;
      if (suffixes.some((suffix) => fs.existsSync(path.join(runtimeDir, name, ...suffix.split('/'))))) return name;
    }
    return null;
  }

  #templateHashes(copyHashes = []) {
    if (!fs.existsSync(this.templateDir)) {
      throw new Error(`framework runtime template for ${this.platform} not found at ${this.templateDir}`);
    }
    const fromCopy = new Set(copyHashes);
    const files = {};
    for (const rel of RuntimeSync.#listTemplateFiles(this.templateDir)) {
      if (this.#isExempt(rel)) continue;
      if (fromCopy.has(rel)) {
        const mappedRel = this.#copyRel(rel);
        const current = mappedRel ? this.#currentHash(path.join(this.runtimeDir, ...mappedRel.split('/'))) : null;
        if (current !== null) {
          files[rel] = current;
          continue;
        }
      }
      const content = fs.readFileSync(path.join(this.templateDir, ...rel.split('/')));
      files[rel] = RuntimeSync.#sha256(content);
    }
    return files;
  }

  #currentHash(target) {
    try {
      return RuntimeSync.#sha256(fs.readFileSync(target));
    } catch {
      return null;
    }
  }

  #resolveTarget(rel) {
    if (typeof rel !== 'string' || !rel || rel.includes('\0') || path.isAbsolute(rel)) return null;
    const segments = rel.split('/');
    if (segments.some((s) => !s || s === '.' || s === '..')) return null;
    const root = path.resolve(this.runtimeDir);
    const target = path.resolve(root, ...segments);
    if (!target.startsWith(root + path.sep)) return null;
    return target;
  }

  #ensureWritableTarget(target) {
    const root = path.resolve(this.runtimeDir);
    let realRoot;
    try { realRoot = fs.realpathSync(root); } catch { return false; }
    const withinRoot = (real) => real === realRoot || real.startsWith(realRoot + path.sep);

    const rel = path.relative(root, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    const segments = rel.split(path.sep);

    let current = root;
    for (let i = 0; i < segments.length; i++) {
      current = path.join(current, segments[i]);
      const isFinal = i === segments.length - 1;
      let stats;
      try {
        stats = fs.lstatSync(current);
      } catch (err) {
        return err.code === 'ENOENT';
      }
      if (stats.isSymbolicLink()) {
        if (isFinal) return false;
        let real;
        try { real = fs.realpathSync(current); } catch { return false; }
        if (!withinRoot(real)) return false;
        try {
          if (!fs.statSync(real).isDirectory()) return false;
        } catch {
          return false;
        }
        current = real;
        continue;
      }
      if (isFinal) return stats.isFile();
      if (!stats.isDirectory()) return false;
    }
    return true;
  }

  static #listTemplateFiles(dir) {
    const files = [];
    const walk = (current, prefix = '') => {
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && (entry.name === 'target' || entry.name === '.gradle' || entry.name === 'node_modules')) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full, rel);
        else if (entry.isFile()) files.push(rel);
      }
    };
    walk(dir);
    files.sort();
    return files;
  }

  static #iosSourceDir(templateDir) {
    let entries = [];
    try { entries = fs.readdirSync(templateDir, { withFileTypes: true }); } catch { entries = []; }
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    for (const name of dirs) {
      if (fs.existsSync(path.join(templateDir, name, 'ViewController.swift'))) return name;
    }
    return dirs.includes('dframework') ? 'dframework' : (dirs[0] || 'dframework');
  }

  static #sha256(content) {
    return crypto.createHash('sha256').update(content).digest('hex');
  }
}