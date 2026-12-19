/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { escapeHtml } from '../support/Escape.js';

export default class Paginator {
  /**
   * @param {Array} [items=[]] - items for the current page
   * @param {number} [total=0] - total number of items
   * @param {number} [perPage=10] - items per page
   * @param {number} [currentPage=1] - current page number
   * @param {object} [options={}] - options (pageName, path, queryParams)
   */
  constructor(items = [], total = 0, perPage = 10, currentPage = 1, options = {}) {
    this.items = Array.isArray(items) ? items : [];
    this.perPage = typeof perPage === 'number' && !isNaN(perPage) && perPage > 0 ? Math.floor(perPage) : 10;

    let computedTotal = typeof total === 'number' && !isNaN(total) && total >= 0 ? Math.floor(total) : 0;
    const explicitLastPage = options.last_page || options.lastPage;
    if (computedTotal === 0 && explicitLastPage) {
      computedTotal = explicitLastPage * this.perPage;
    }
    this.total = computedTotal;

    const parsedPage = typeof currentPage === 'number' ? currentPage : parseInt(currentPage, 10);
    this.currentPage = !isNaN(parsedPage) && parsedPage >= 1 ? Math.floor(parsedPage) : 1;
    if (!explicitLastPage && this.items.length > 0) {
      const minimumTotal = (this.currentPage - 1) * this.perPage + this.items.length;
      if (this.total < minimumTotal) this.total = minimumTotal;
    }
    this.lastPage = explicitLastPage ? Math.max(1, Math.floor(explicitLastPage)) : Math.max(1, Math.ceil(this.total / this.perPage));
    this.pageName = options.pageName || 'page';
    this.path = options.path || '';
    this.queryParams = {};

    const req = RequestContext.get();
    if (req) {
      if (!this.path && req.url) {
        this.path = req.url.split('?')[0];
      }
      if (req.query && typeof req.query === 'object') {
        Object.assign(this.queryParams, req.query);
      }
    }

    if (options.queryParams && typeof options.queryParams === 'object') {
      Object.assign(this.queryParams, options.queryParams);
    }
  }

  /** @returns {Array} items for the current page */
  get data() { return this.items; }
  /** @returns {number} items per page */
  get per_page() { return this.perPage; }
  /** @returns {number} current page number */
  get current_page() { return this.currentPage; }
  /** @returns {number} last page number, at least 1 */
  get last_page() { return this.lastPage; }
  /** @returns {string|null} url of the previous page, null on the first page */
  get prev_page_url() { return this.prevPageUrl; }
  /** @returns {string|null} url of the next page, null on the last page */
  get next_page_url() { return this.nextPageUrl; }
  /** @returns {string} url of the first page */
  get first_page_url() { return this.firstPageUrl; }
  /** @returns {string} url of the last page */
  get last_page_url() { return this.lastPageUrl; }
  /** @returns {number|null} 1-based index of the first item on this page, null when empty */
  get from() { return this.firstItem(); }
  /** @returns {number|null} 1-based index of the last item on this page, null when empty */
  get to() { return this.lastItem(); }
  /** @returns {number} number of items on the current page */
  get length() { return this.items.length; }

  /** @returns {string|null} url of the previous page, null on the first page */
  get prevPageUrl() {
    return this.currentPage > 1 ? this.url(this.currentPage - 1) : null;
  }

  /** @returns {string|null} url of the next page, null on the last page */
  get nextPageUrl() {
    return this.hasMorePages() ? this.url(this.currentPage + 1) : null;
  }

  /** @returns {string} url of the first page */
  get firstPageUrl() {
    return this.url(1);
  }

  /** @returns {string} url of the last page */
  get lastPageUrl() {
    return this.url(this.lastPage);
  }

  [Symbol.iterator]() {
    return this.items[Symbol.iterator]();
  }

  /** @returns {boolean} true when there is more than one page */
  hasPages() {
    return this.lastPage > 1;
  }

  /** @returns {boolean} true when a page after the current one exists */
  hasMorePages() {
    return this.currentPage < this.lastPage;
  }

  /** @returns {boolean} true when the current page is the first page */
  onFirstPage() {
    return this.currentPage === 1;
  }

  /** @returns {boolean} true when the current page is the last page or beyond */
  onLastPage() {
    return this.currentPage >= this.lastPage;
  }

  /** @returns {number} number of items on the current page */
  count() {
    return this.items.length;
  }

  /** @returns {number|null} 1-based index of the first item on this page, null when empty */
  firstItem() {
    if (this.items.length === 0) return null;
    return (this.currentPage - 1) * this.perPage + 1;
  }

  /** @returns {number|null} 1-based index of the last item on this page, null when empty */
  lastItem() {
    if (this.items.length === 0 || this.total === 0) return null;
    return Math.min(this.total, (this.currentPage - 1) * this.perPage + this.items.length);
  }

  /**
   * set the base path used by generated urls
   * @param {string} path - base path
   * @returns {Paginator} this instance
   */
  setPath(path) {
    this.path = path;
    return this;
  }

  /**
   * set the query parameter name carrying the page number
   * @param {string} name - page parameter name
   * @returns {Paginator} this instance
   */
  setPageName(name) {
    this.pageName = name;
    return this;
  }

  /**
   * add query parameters carried by every generated url
   * @param {string|object} keyOrObj - parameter name, or an object of parameters
   * @param {*} [value] - parameter value when the first argument is a name
   * @returns {Paginator} this instance
   */
  appends(keyOrObj, value) {
    if (typeof keyOrObj === 'string') {
      this.queryParams[keyOrObj] = value;
    } else if (keyOrObj && typeof keyOrObj === 'object') {
      Object.assign(this.queryParams, keyOrObj);
    }
    return this;
  }

  /**
   * build the url for a page, carrying the appended query parameters
   * @param {number|string} page - target page, clamped to at least 1
   * @returns {string} url with the page parameter set
   */
  url(page) {
    const targetPage = Math.max(1, parseInt(page, 10) || 1);
    const params = new URLSearchParams();
    for (const [key, val] of Object.entries(this.queryParams)) {
      if (key === this.pageName) continue;
      if (val !== undefined && val !== null) {
        if (Array.isArray(val)) {
          for (const item of val) {
            params.append(key, String(item));
          }
        } else {
          params.set(key, String(val));
        }
      }
    }
    params.set(this.pageName, String(targetPage));
    const queryStr = params.toString();
    const base = this.path || '';
    if (!queryStr) return base || '?';
    const separator = base.includes('?') ? '&' : '?';
    return `${base}${separator}${queryStr}`;
  }

  /** @returns {object} serializable pagination state with snake_case keys */
  toJSON() {
    return {
      data: this.items,
      total: this.total,
      per_page: this.perPage,
      current_page: this.currentPage,
      last_page: this.lastPage,
      first_page_url: this.firstPageUrl,
      last_page_url: this.lastPageUrl,
      next_page_url: this.nextPageUrl,
      prev_page_url: this.prevPageUrl,
      from: this.from,
      to: this.to
    };
  }

  /**
   * render pagination navigation links html
   * @param {object} [options={}] rendering options
   * @returns {string} html string
   */
  links(options = {}) {
    return this.render(options);
  }

  /**
   * render pagination navigation html
   * @param {object} [options={}] rendering options
   * @returns {string} html string
   */
  render(options = {}) {
    if (!this.hasPages()) return '';

    const isSpa = options.isSpa ?? false;
    const target = options.target ?? null;
    const maxVis = options.maxVisible ?? 5;
    const customClass = options.class ? ` ${escapeHtml(String(options.class))}` : '';

    let safeTarget = '';
    if (target) {
      const targetStr = String(target);
      if (!/^[a-zA-Z0-9#._\- ]+$/.test(targetStr)) {
        throw new DiagnosticError(
          'invalid css selector in pagination target',
          {
            for: 'target',
            received: targetStr,
            expected: 'a valid css selector matching /^[a-zA-Z0-9#._\\- ]+$/',
            tip: 'pass a valid element id or class selector, e.g. target: "#content"'
          }
        );
      }
      safeTarget = escapeHtml(targetStr);
    }

    const spaAttr = isSpa
      ? (safeTarget ? `d-link target="${safeTarget}"` : 'd-link')
      : '';

    const renderButton = (label, page, active, disabled) => {
      const cls = `btn ${active ? 'btn-accent' : 'btn-gray'}${disabled ? ' disabled' : ''}`;
      const href = escapeHtml(this.url(page));
      const attrStr = (!disabled && spaAttr) ? ` ${spaAttr}` : '';
      return `<a href="${href}" class="${cls}" style="width:3em"${attrStr}>${label}</a>`;
    };

    let html = `<nav class="pagination${customClass}" style="display:flex; gap:0.25rem; align-items:center;">`;
    html += renderButton('<i class="dstrn-arrows-left-line"></i>', 1, false, this.onFirstPage());
    html += renderButton('<i class="dstrn-left-line"></i>', Math.max(1, this.currentPage - 1), false, this.onFirstPage());

    let start = Math.max(1, this.currentPage - Math.floor(maxVis / 2));
    let end = Math.min(this.lastPage, start + maxVis - 1);
    if (end - start + 1 < maxVis) {
      start = Math.max(1, end - maxVis + 1);
    }

    for (let i = start; i <= end; i++) {
      html += renderButton(i, i, i === this.currentPage, false);
    }

    html += renderButton('<i class="dstrn-right-line"></i>', Math.min(this.lastPage, this.currentPage + 1), false, this.onLastPage());
    html += renderButton('<i class="dstrn-arrows-right-line"></i>', this.lastPage, false, this.onLastPage());
    html += '</nav>';

    return html;
  }

  /**
   * render pagination html from a paginator or plain paginator data
   * @param {Paginator|object} paginatorOrData - paginator instance or object with data, total and per_page fields
   * @param {object} [options={}] - rendering options forwarded to render
   * @returns {string} html string, empty for falsy input
   */
  static renderHtml(paginatorOrData, options = {}) {
    if (!paginatorOrData) return '';
    if (paginatorOrData instanceof Paginator) {
      return paginatorOrData.render(options);
    }

    const lastPage = paginatorOrData.last_page || paginatorOrData.lastPage;
    const paginator = new Paginator(
      paginatorOrData.data || [],
      paginatorOrData.total || 0,
      paginatorOrData.per_page || paginatorOrData.perPage || 10,
      paginatorOrData.current_page || paginatorOrData.currentPage || 1,
      { ...options, lastPage }
    );
    return paginator.render(options);
  }
}