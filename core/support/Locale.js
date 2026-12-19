/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Config from './Config.js';
import RequestContext from '../http/RequestContext.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

const getLocaleDefault = () => Config.get('app.locale') || 'en';


const COOKIE_NAME = 'locale';
const LOCALE_TAG_RE = /^[a-zA-Z]{2,10}(-[a-zA-Z0-9]{2,10})*$/;
const LANG_TAG_RE = /^[a-zA-Z]{2,10}$/;

/** locale detection and management */
export const LocaleManager = {
  getDefault() {
    return getLocaleDefault();
  },

  /**
   * detect the locale from cookies or accept-language header
   * @param {object} [reqHeaders={}] - request headers
   * @param {object} [cookies={}] - parsed cookies
   * @returns {string} detected locale code
   */
  detect(reqHeaders = {}, cookies = {}) {
    const c = cookies || {};
    const h = reqHeaders || {};
    if (c[COOKIE_NAME]) {
      const cookieLocale = c[COOKIE_NAME];
      if (typeof cookieLocale === 'string') {
        const normalized = cookieLocale.replace(/_/g, '-');
        if (LOCALE_TAG_RE.test(normalized)) {
          return normalized;
        }
      }
    }

    const header = h['accept-language'] || h['Accept-Language'];
    if (header) {
      const first = header.split(',')[0].trim().split(';')[0].replace(/_/g, '-');
      if (first && LOCALE_TAG_RE.test(first)) {
        return first;
      }
      const lang = first.split('-')[0];
      if (lang && LANG_TAG_RE.test(lang)) {
        return lang;
      }
    }

    return getLocaleDefault();
  },



  /**
   * set the locale in request context
   * @param {string} locale - locale code (e.g. 'en', 'ja')
   * @param {boolean} [requestOnly=false] - whether to skip saving to persistent session
   */
  async setLocale(locale, requestOnly = false) {
    const normalized = typeof locale === 'string' ? locale.replace(/_/g, '-') : locale;
    if (typeof normalized !== 'string' || !LOCALE_TAG_RE.test(normalized)) {
      throw new DiagnosticError(
        `invalid locale format`,
        {
          for: 'locale',
          received: locale,
          expected: '/^[a-zA-Z]{2,10}(-[a-zA-Z0-9]{2,10})*$/',
        }
      );
    }
    const req = RequestContext.get();
    if (req) {
      req.locale = normalized;
      if (!requestOnly) {
        if (req.res) {
          req.res.cookie('locale', normalized, {
            path: '/',
            maxAge: 365 * 24 * 60 * 60,
            secure: req.app?.env !== 'local',
            sameSite: 'Lax'
          });
        }
        if (req.session) {
          await req.session.set('locale', normalized);
        }
      }
    }
  },

  /**
   * get the locale from request context
   * @returns {string} locale code (e.g. 'en', 'ja')
   */
  getLocale() {
    const req = RequestContext.get();
    if (req) {
      if (!req.locale) {
        req.locale = LocaleManager.detect(req.headers, req.cookies);
      }
      return req.locale;
    }
    return getLocaleDefault();
  }
};

/**
 * set the user's locale preference
 * @param {string} locale - locale code (e.g. 'en', 'ja')
 * @param {boolean} [requestOnly=false] - set to true to only change it for this request, false persists it to session
 */
export async function set(locale, requestOnly = false) {
  return LocaleManager.setLocale(locale, requestOnly);
}

/**
 * get the locale from request context
 * @returns {string} locale code (e.g. 'en', 'ja')
 */
export function get() {
  return LocaleManager.getLocale();
}


/**
 * get the default locale
 * @returns {string} default locale code (e.g. 'en', 'ja')
 */
export function getDefault() {
  return LocaleManager.getDefault();
}


/**
 * detect the locale from cookies or accept-language header
 * @param {object} [reqHeaders={}] - request headers
 * @param {object} [cookies={}] - parsed cookies
 * @returns {string} detected locale code
 */
export function detect(reqHeaders = {}, cookies = {}) {
  return LocaleManager.detect(reqHeaders, cookies);
}

export default { LocaleManager, set, get, getDefault, detect };