/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  routeIs, url, route, escapeHtml, emptyImage, now, limit
} from '../core/support/Helpers.js';
import RequestContext from '../core/http/RequestContext.js';
import { createMockReq } from './_mocks.js';

let _routerUrlReturn;

const mockRouter = {
  url(name, params) {
    _routerUrlReturn.push({ name, params });
    return '/resolved/' + name + (params ? '-' + JSON.stringify(params) : '');
  }
};

route.router = mockRouter;

function makeReq(routeName, params = {}) {
  const req = createMockReq();
  req.routeName = routeName;
  req.params = { ...params };
  return req;
}

describe('routeIs', () => {
  it('returns true for exact name match', () => {
    RequestContext.run(makeReq('home'), () => {
      assert.equal(routeIs('home'), true);
    });
  });

  it('returns false when route name differs', () => {
    RequestContext.run(makeReq('home'), () => {
      assert.equal(routeIs('dashboard'), false);
    });
  });

  it('returns false when no route context', () => {
    assert.equal(routeIs('home'), false);
  });

  it('returns false when route name input is null or undefined', () => {
    RequestContext.run(makeReq('home'), () => {
      assert.equal(routeIs(null), false);
      assert.equal(routeIs(undefined), false);
      assert.equal(routeIs(123), false);
    });
  });

  it('wildcard matches prefix', () => {
    RequestContext.run(makeReq('admin.users'), () => {
      assert.equal(routeIs('admin.*'), true);
    });
  });

  it('wildcard does not match unrelated prefix', () => {
    RequestContext.run(makeReq('admin.users'), () => {
      assert.equal(routeIs('dashboard.*'), false);
    });
  });

  it('wildcard matches self', () => {
    RequestContext.run(makeReq('admin'), () => {
      assert.equal(routeIs('admin*'), true);
    });
  });

  it('wildcard does not escape special characters badly', () => {
    RequestContext.run(makeReq('dot.files'), () => {
      assert.equal(routeIs('dot.*'), true);
    });

    RequestContext.run(makeReq('route-with.hyphens'), () => {
      assert.equal(routeIs('route-with.*'), true);
    });

    RequestContext.run(makeReq('handler$special'), () => {
      assert.equal(routeIs('handler$special'), true);
    });

    RequestContext.run(makeReq('blog.show'), () => {
      assert.equal(routeIs('blog.*'), true);
      assert.equal(routeIs('blog.*'), true);
      assert.equal(routeIs('admin.*'), false);
    });
  });

  describe('params argument', () => {
    it('empty params object treats as no-params call', () => {
      RequestContext.run(makeReq('docs.render', { slug: 'foo', page: 'bar' }), () => {
        assert.equal(routeIs('docs.render', {}), true);
      });
    });

    it('undefined params treats as no-params call', () => {
      RequestContext.run(makeReq('docs.render', { slug: 'foo', page: 'bar' }), () => {
        assert.equal(routeIs('docs.render', undefined), true);
      });
    });

    it('returns true when all supplied params match req.params', () => {
      RequestContext.run(makeReq('docs.render', { slug: 'getting-started', page: 'installation' }), () => {
        assert.equal(routeIs('docs.render', { slug: 'getting-started', page: 'installation' }), true);
      });
    });

    it('returns false when a single param differs', () => {
      RequestContext.run(makeReq('docs.render', { slug: 'getting-started', page: 'installation' }), () => {
        assert.equal(routeIs('docs.render', { slug: 'wrong-slug', page: 'installation' }), false);
      });
    });

    it('returns false when params key is missing from req.params', () => {
      RequestContext.run(makeReq('docs.render', { slug: 'getting-started' }), () => {
        assert.equal(routeIs('docs.render', { slug: 'getting-started', page: 'any' }), false);
      });
    });

    it('coerces both sides to string for comparison', () => {
      RequestContext.run(makeReq('user.show', { id: 42 }), () => {
        assert.equal(routeIs('user.show', { id: '42' }), true);
        assert.equal(routeIs('user.show', { id: 42 }), true);
      });
    });

    it('returns true with exact name match when params match but wildcard does not apply', () => {
      RequestContext.run(makeReq('admin.route', { entity: 'users' }), () => {
        assert.equal(routeIs('admin.*', { entity: 'users' }), true);
      });
    });

    it('wildcard matches with empty or omitted params', () => {
      RequestContext.run(makeReq('admin.route', { entity: 'users' }), () => {
        assert.equal(routeIs('admin.*'), true);
        assert.equal(routeIs('admin.*', {}), true);
      });
    });

    it('wildcard returns false when supplied params differ', () => {
      RequestContext.run(makeReq('admin.route', { entity: 'users' }), () => {
        assert.equal(routeIs('admin.*', { entity: 'posts' }), false);
      });
    });
  });
});

describe('route helper', () => {
  beforeEach(() => {
    _routerUrlReturn = [];
  });

  it('delegates to router.url', () => {
    const req = createMockReq();
    RequestContext.run(req, () => {
      const result = route('profile.show', { handle: 'tarou' });
      assert.equal(_routerUrlReturn.length, 1);
      assert.equal(_routerUrlReturn[0].name, 'profile.show');
      assert.deepEqual(_routerUrlReturn[0].params, { handle: 'tarou' });
      assert.ok(result.startsWith('/resolved/'), 'returns the resolved url');
    });
  });

  it('throws when router is not attached', () => {
    const saved = route.router;
    delete route.router;
    try {
      assert.throws(() => route('any'), /route\(\) called before app initialization/);
    } finally {
      route.router = saved;
    }
  });
});

describe('url helper', () => {
  it('replaces single param', () => {
    assert.equal(url('users/:id', { id: 42 }), '/users/42');
  });

  it('replaces multiple params', () => {
    assert.equal(url('posts/:slug/comments/:id', { slug: 'hello-world', id: 7 }), '/posts/hello-world/comments/7');
  });

  it('encodes param values', () => {
    assert.equal(url('search/:q', { q: 'hello from dframework' }), '/search/hello%20from%20dframework');
  });

  it('returns / for root path', () => {
    assert.equal(url('/'), '/');
  });

  it('handles empty params object', () => {
    assert.equal(url('api/ping', {}), '/api/ping');
  });

  it('normalizes leading slashes and prevents double slash', () => {
    assert.equal(url('/users'), '/users');
    assert.equal(url('users'), '/users');
    assert.equal(url('//users'), '/users');
    assert.equal(url('/users/:id', { id: 42 }), '/users/42');
  });
});

describe('other critical helpers', () => {
  it('escapeHtml returns empty string for null', () => {
    assert.equal(escapeHtml(null), '');
  });

  it('emptyImage returns valid base64 data URI', () => {
    assert.ok(emptyImage().startsWith('data:image/gif;base64,'));
  });

  it('now returns ISO 8601 string', () => {
    const d = new Date(now());
    assert.ok(d.toString() !== 'Invalid Date');
  });

  it('limit returns first N chars of a string', () => {
    assert.equal(limit('abcdef', 3), 'abc');
  });

  it('limit returns input when not string or array', () => {
    assert.equal(limit(42, 1), 42);
  });
});