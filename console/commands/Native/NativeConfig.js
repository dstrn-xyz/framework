/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import Config from '../../../core/support/Config.js';
import Terminal from '../../Terminal.js';

export default class NativeConfig {
  static #DEFAULTS = {
    name: null,
    index: null,
    fallback: 'native/static/index.html',
    identifier: 'com.dframework.app',
    version: '1.0.0',
    build: 1,

    icon: {
      source: 'native/assets/icon.png',
      background: '#ffffff',
      padding: 0,
    },

    splash: {
      enabled: true,
      background: '#0a0a0a',
      icon: 'native/assets/icon.png',
      iconSize: 0.3,
      fadeOut: 300,
    },

    theme: {
      statusBar: 'light',
      primary: '#d3ac5f',
      background: '#0a0a0a',
      navigationBar: '#0a0a0a',
      safeArea: true,
    },

    ios: {
      orientation: 'all',
      statusBarHidden: false,
      index: null,
      icon: null,
      teamId: null,
    },

    android: {
      orientation: 'unspecified',
      minSdk: 24,
      targetSdk: 34,
      permissions: ['INTERNET'],
      index: null,
      icon: null,
    },

    desktop: {
      width: 1280,
      height: 720,
      resizable: true,
      minWidth: 800,
      minHeight: 600,
      titleBarStyle: 'default',
      index: null,
      icon: null,
    },
  };

  static #resolved = null;
  static #cacheByRoot = new Map();

  static #deepMerge(target, source) {
    const result = { ...target };
    for (const key of Object.keys(source)) {
      if (source[key] === undefined) continue;
      if (
        source[key] !== null &&
        typeof source[key] === 'object' &&
        !Array.isArray(source[key]) &&
        typeof target[key] === 'object' &&
        target[key] !== null
      ) {
        result[key] = NativeConfig.#deepMerge(target[key], source[key]);
      } else {
        result[key] = source[key];
      }
    }
    return result;
  }

  static #isValidHex(color) {
    return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color);
  }

  static #normalizeColors(config, projectRoot) {
    const colorFields = [
      'icon.background',
      'splash.background',
      'theme.primary',
      'theme.background',
      'theme.navigationBar',
    ];

    for (const field of colorFields) {
      const parts = field.split('.');
      let obj = config;
      for (let i = 0; i < parts.length - 1; i++) obj = obj?.[parts[i]];
      if (obj && obj[parts[parts.length - 1]]) {
        const val = obj[parts[parts.length - 1]];
        if (!NativeConfig.#isValidHex(val)) {
          obj[parts[parts.length - 1]] = NativeConfig.#DEFAULTS[parts[0]][parts[parts.length - 1]];
        }
      }
    }

    const pathFields = [
      'icon.source',
      'ios.icon.source',
      'android.icon.source',
      'desktop.icon.source',
      'splash.icon',
    ];
    for (const field of pathFields) {
      const parts = field.split('.');
      let obj = config;
      for (let i = 0; i < parts.length - 1; i++) obj = obj?.[parts[i]];
      if (obj && obj[parts[parts.length - 1]]) {
        const val = obj[parts[parts.length - 1]];
        if (!path.isAbsolute(val)) {
          obj[parts[parts.length - 1]] = path.resolve(projectRoot, val);
        }
      }
    }

    return config;
  }

  static #rootKey(projectRoot) {
    const resolvedRoot = path.resolve(projectRoot);
    try {
      return fs.realpathSync(resolvedRoot);
    } catch {
      return resolvedRoot;
    }
  }

  static async load(projectRoot) {
    const rootKey = NativeConfig.#rootKey(projectRoot);
    const cached = NativeConfig.#cacheByRoot.get(rootKey);
    if (cached) {
      NativeConfig.#resolved = cached;
      return cached;
    }

    const configPath = path.join(rootKey, 'config', 'native.js');
    let userConfig = {};

    if (fs.existsSync(configPath)) {
      try {
        const mod = await import(`${pathToFileURL(configPath).href}?dstrn=${Date.now()}-${Math.random()}`);
        userConfig = mod.default || {};
      } catch (e) {
        Terminal.warn(`failed to load native config ${configPath}: ${e.message}`);
      }
    }

    const resolved = NativeConfig.#deepMerge(structuredClone(NativeConfig.#DEFAULTS), userConfig);

    if (resolved.name === null) {
      resolved.name = Config.get('app.name', 'dframework');
    }

    const normalized = NativeConfig.#normalizeColors(resolved, rootKey);
    NativeConfig.#cacheByRoot.set(rootKey, normalized);
    NativeConfig.#resolved = normalized;

    return normalized;
  }

  static get(key, fallback = null) {
    if (!NativeConfig.#resolved) return fallback;

    const parts = key.split('.');
    let value = NativeConfig.#resolved;

    for (const part of parts) {
      if (value && Object.prototype.hasOwnProperty.call(value, part)) {
        value = value[part];
      } else {
        return fallback;
      }
    }

    return value;
  }

  static all() {
    return NativeConfig.#resolved || structuredClone(NativeConfig.#DEFAULTS);
  }

  static resolveIcon(platform = null) {
    const base = this.get('icon', null) || {};
    const platformIcon = platform ? this.get(`${platform}.icon`, null) : null;
    const override = platformIcon && typeof platformIcon === 'object' ? platformIcon : {};
    return { source: override.source || base.source || null };
  }

  static resolveIconSource(platform = null) {
    return this.resolveIcon(platform).source;
  }

  static buildUrl(rawUrl, fallbackPort) {
    const raw = String(rawUrl || 'http://localhost');
    const fullUrl = raw.match(/^https?:\/\//) ? raw : `http://${raw}`;
    try {
      const parsed = new URL(fullUrl);
      // the url parser drops explicit default ports so their presence is read from the raw authority
      const authority = fullUrl.slice(fullUrl.indexOf('://') + 3).split(/[/?#]/)[0];
      const hostPart = authority.slice(authority.lastIndexOf('@') + 1);
      const hasExplicitPort = /:\d+$/.test(hostPart);
      if (!hasExplicitPort && !parsed.port && fallbackPort !== null && fallbackPort !== undefined && fallbackPort !== '') {
        const port = String(fallbackPort);
        const isDefaultPort = (parsed.protocol === 'https:' && port === '443') || (parsed.protocol === 'http:' && port === '80');
        if (!isDefaultPort) parsed.port = port;
      }
      const pathname = parsed.pathname.replace(/\/+$/, '');
      const userinfo = parsed.username ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@` : '';
      return `${parsed.protocol}//${userinfo}${parsed.host}${pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return fullUrl;
    }
  }

  static resolveUrl(platform = null) {
    const platformIndex = platform ? this.get(`${platform}.index`, null) : null;
    const explicit = platformIndex || this.get('index');
    if (explicit) return explicit;

    const built = this.buildUrl(Config.get('app.url', 'http://localhost'), Config.get('app.port', 8250));
    try {
      const parsed = new URL(built);
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch {
      return built;
    }
  }

  static resolveAllowedOrigins(platform = null) {
    const origins = new Set();
    const main = this.resolveUrl(platform);
    if (main) {
      try {
        const origin = new URL(main).origin;
        origins.add(origin !== 'null' ? origin : main.replace(/\/$/, ''));
      } catch {
        origins.add(main.replace(/\/$/, ''));
      }
    }
    const extras = this.get('allowedOrigins') ?? this.get('native.allowedOrigins', null);
    if (Array.isArray(extras)) for (const o of extras) if (o) origins.add(String(o));
    return Array.from(origins);
  }

  static resolveTimeout() {
    const v = this.get('timeout') ?? this.get('native.timeout', 30000);
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 30000;
    return Math.floor(n);
  }

  static reset(projectRoot = null) {
    if (projectRoot !== null && projectRoot !== undefined) {
      const rootKey = NativeConfig.#rootKey(projectRoot);
      const cached = NativeConfig.#cacheByRoot.get(rootKey);
      NativeConfig.#cacheByRoot.delete(rootKey);
      if (cached && NativeConfig.#resolved === cached) {
        NativeConfig.#resolved = null;
      }
      return;
    }
    NativeConfig.#cacheByRoot.clear();
    NativeConfig.#resolved = null;
  }
}
