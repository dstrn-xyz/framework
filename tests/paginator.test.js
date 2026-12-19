/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Paginator from '../core/database/Paginator.js';
import RequestContext from '../core/http/RequestContext.js';

describe('Paginator', () => {
  it('instantiates with default values and normalizes properties', () => {
    const p = new Paginator(['a', 'b', 'c'], 25, 10, 2);

    assert.equal(p.total, 25);
    assert.equal(p.perPage, 10);
    assert.equal(p.per_page, 10);
    assert.equal(p.currentPage, 2);
    assert.equal(p.current_page, 2);
    assert.equal(p.lastPage, 3);
    assert.equal(p.last_page, 3);
    assert.deepEqual(p.items, ['a', 'b', 'c']);
    assert.deepEqual(p.data, ['a', 'b', 'c']);
    assert.equal(p.count(), 3);
    assert.equal(p.length, 3);
  });

  it('handles edge case bounds for empty data and single page', () => {
    const empty = new Paginator([], 0, 10, 1);
    assert.equal(empty.lastPage, 1);
    assert.equal(empty.currentPage, 1);
    assert.equal(empty.hasPages(), false);
    assert.equal(empty.hasMorePages(), false);
    assert.equal(empty.onFirstPage(), true);
    assert.equal(empty.onLastPage(), true);
    assert.equal(empty.firstItem(), null);
    assert.equal(empty.lastItem(), null);
    assert.equal(empty.from, null);
    assert.equal(empty.to, null);

    const single = new Paginator(['a'], 1, 10, 1);
    assert.equal(single.hasPages(), false);
    assert.equal(single.firstItem(), 1);
    assert.equal(single.lastItem(), 1);
    assert.equal(single.from, 1);
    assert.equal(single.to, 1);
  });

  it('returns true for onLastPage when currentPage exceeds lastPage', () => {
    const p = new Paginator([], 20, 10, 5);
    assert.equal(p.lastPage, 2);
    assert.equal(p.currentPage, 5);
    assert.equal(p.onLastPage(), true);
  });

  it('calculates firstItem and lastItem correctly on intermediate pages', () => {
    const p = new Paginator(['x', 'y', 'z'], 23, 10, 3);
    assert.equal(p.firstItem(), 21);
    assert.equal(p.lastItem(), 23);
    assert.equal(p.from, 21);
    assert.equal(p.to, 23);
  });

  it('supports direct iteration via Symbol.iterator', () => {
    const items = ['alpha', 'beta', 'gamma'];
    const p = new Paginator(items, 30, 10, 1);
    const collected = [];

    for (const item of p) {
      collected.push(item);
    }

    assert.deepEqual(collected, items);
    assert.deepEqual([...p], items);
  });

  it('generates page urls and preserves query parameters', () => {
    const p = new Paginator(['a'], 50, 10, 2, {
      path: '/items',
      queryParams: { filter: 'active', sort: 'desc', page: '2' }
    });

    assert.equal(p.url(1), '/items?filter=active&sort=desc&page=1');
    assert.equal(p.url(3), '/items?filter=active&sort=desc&page=3');
    assert.equal(p.prevPageUrl, '/items?filter=active&sort=desc&page=1');
    assert.equal(p.prev_page_url, '/items?filter=active&sort=desc&page=1');
    assert.equal(p.nextPageUrl, '/items?filter=active&sort=desc&page=3');
    assert.equal(p.next_page_url, '/items?filter=active&sort=desc&page=3');
    assert.equal(p.firstPageUrl, '/items?filter=active&sort=desc&page=1');
    assert.equal(p.lastPageUrl, '/items?filter=active&sort=desc&page=5');
  });

  it('reads query parameters and path from RequestContext automatically', async () => {
    await RequestContext.run({ url: '/users?category=admin&page=1', query: { category: 'admin', page: '1' } }, async () => {
      const p = new Paginator(['u1'], 30, 10, 1);
      assert.equal(p.path, '/users');
      assert.equal(p.url(2), '/users?category=admin&page=2');
      assert.equal(p.nextPageUrl, '/users?category=admin&page=2');
      assert.equal(p.prevPageUrl, null);
    });
  });

  it('supports custom page parameter names', () => {
    const p = new Paginator(['u1'], 40, 10, 2, {
      pageName: 'user_page',
      path: '/dashboard',
      queryParams: { tab: 'users', post_page: '3' }
    });

    assert.equal(p.url(1), '/dashboard?tab=users&post_page=3&user_page=1');
    assert.equal(p.url(3), '/dashboard?tab=users&post_page=3&user_page=3');
  });

  it('supports fluent appends, setPath, and setPageName methods', () => {
    const p = new Paginator(['a'], 30, 10, 1);
    p.setPath('/search').setPageName('p').appends('q', 'framework').appends({ lang: 'en' });

    assert.equal(p.url(2), '/search?q=framework&lang=en&p=2');
  });

  it('serializes to clean json representation', () => {
    const p = new Paginator(['item1', 'item2'], 20, 10, 1, { path: '/api/items' });
    const json = p.toJSON();

    assert.deepEqual(json, {
      data: ['item1', 'item2'],
      total: 20,
      per_page: 10,
      current_page: 1,
      last_page: 2,
      first_page_url: '/api/items?page=1',
      last_page_url: '/api/items?page=2',
      next_page_url: '/api/items?page=2',
      prev_page_url: null,
      from: 1,
      to: 2
    });
  });

  it('renders empty string when total pages <= 1', () => {
    const p = new Paginator(['only'], 1, 10, 1);
    assert.equal(p.render(), '');
    assert.equal(p.links(), '');
  });

  it('renders default standard pagination controls without d-link', () => {
    const p = new Paginator(['a'], 50, 10, 3, { path: '/items' });
    const html = p.render();

    assert.ok(html.includes('class="pagination"'));
    assert.ok(!html.includes('d-link'));
    assert.ok(html.includes('href="/items?page=1"'));
    assert.ok(html.includes('href="/items?page=2"'));
    assert.ok(html.includes('href="/items?page=3"'));
    assert.ok(html.includes('href="/items?page=4"'));
    assert.ok(html.includes('href="/items?page=5"'));
    assert.ok(html.includes('btn-accent'));
    assert.ok(html.includes('dstrn-arrows-left-line'));
    assert.ok(html.includes('dstrn-arrows-right-line'));
  });

  it('renders spa pagination controls with d-link when isSpa is true', () => {
    const p = new Paginator(['a'], 50, 10, 3, { path: '/items' });
    const html = p.render({ isSpa: true });

    assert.ok(html.includes('d-link'));
  });

  it('renders target selector for spa navigation when provided', () => {
    const p = new Paginator(['a'], 30, 10, 1, { path: '/users' });
    const html = p.render({ isSpa: true, target: '#user-table' });

    assert.ok(html.includes('target="#user-table"'));
    assert.ok(html.includes('d-link'));
  });

  it('throws error when target selector contains invalid characters', () => {
    const p = new Paginator(['a'], 30, 10, 1);
    assert.throws(() => {
      p.render({ target: '<script>alert(1)</script>' });
    }, /invalid css selector/i);
  });

  it('renders via static Paginator.renderHtml with both instances and plain objects', () => {
    const p = new Paginator(['a'], 30, 10, 2, { path: '/test' });
    const html1 = Paginator.renderHtml(p);
    assert.ok(html1.includes('class="pagination"'));

    const plain = {
      data: ['a'],
      total: 30,
      per_page: 10,
      current_page: 2
    };
    const html2 = Paginator.renderHtml(plain);
    assert.ok(html2.includes('class="pagination"'));
  });

  it('escapes url query parameters and path in html pagination buttons', () => {
    const paginator = new Paginator([1, 2, 3], 30, 5, 2, {
      path: '/items?search="><script>alert(1)</script>'
    });
    const html = paginator.render();
    assert.equal(html.includes('"><script>'), false);
    assert.ok(html.includes('&quot;&gt;&lt;script&gt;'));
  });

  it('escapes custom class in pagination navigation element', () => {
    const paginator = new Paginator([1, 2, 3], 30, 5, 2, { path: '/items' });
    const html = paginator.links({ class: 'custom-class" onmouseover="alert(1)' });
    assert.equal(html.includes('" onmouseover="'), false);
    assert.ok(html.includes('&quot; onmouseover=&quot;'));
  });

  it('derives total from items when total is zero', () => {
    const paginator = new Paginator([1, 2, 3], 0, 10, 1);
    assert.equal(paginator.total, 3);
    assert.equal(paginator.from, 1);
    assert.equal(paginator.to, 3);
    assert.equal(paginator.lastPage, 1);
  });

  it('derives minimum total from page offset plus items', () => {
    const paginator = new Paginator([1, 2, 3, 4, 5], 0, 10, 3);
    assert.equal(paginator.total, 25);
    assert.equal(paginator.from, 21);
    assert.equal(paginator.to, 25);
  });
});