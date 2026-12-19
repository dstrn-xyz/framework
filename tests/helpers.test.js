/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  isUndefined, isNull, isBoolean, isNumber, isInteger, isString,
  isArray, isObject, isFunction, isEmpty, move, remove, replace,
  limit, uniquify, escapeHtml, escapeJs, arrayFirst, arrayLast, pluck, merge,
  asset, url, get, set, has, forget, validate, sanitizeBody, old,
  formatTime, formatDate, localizeDate
} from '../core/support/Helpers.js';
import RequestContext from '../core/http/RequestContext.js';
import Env from '../core/support/Env.js';
import { populateMultipart } from '../core/support/InternalHelpers.js';

describe('type checks', () => {
  it('isUndefined', () => {
    assert.equal(isUndefined(undefined), true);
    assert.equal(isUndefined(null), false);
    assert.equal(isUndefined(0), false);
  });

  it('isNull', () => {
    assert.equal(isNull(null), true);
    assert.equal(isNull(undefined), false);
    assert.equal(isNull(''), false);
  });

  it('isBoolean', () => {
    assert.equal(isBoolean(true), true);
    assert.equal(isBoolean(false), true);
    assert.equal(isBoolean(0), false);
    assert.equal(isBoolean('true'), false);
  });

  it('isNumber', () => {
    assert.equal(isNumber(42), true);
    assert.equal(isNumber(3.14), true);
    assert.equal(isNumber(NaN), false);
    assert.equal(isNumber('42'), false);
  });

  it('isInteger', () => {
    assert.equal(isInteger(42), true);
    assert.equal(isInteger(3.14), false);
    assert.equal(isInteger('42'), false);
  });

  it('isString', () => {
    assert.equal(isString('hello'), true);
    assert.equal(isString(''), true);
    assert.equal(isString(42), false);
  });

  it('isArray', () => {
    assert.equal(isArray([]), true);
    assert.equal(isArray([1, 2]), true);
    assert.equal(isArray('hello'), false);
    assert.equal(isArray({}), false);
  });

  it('isObject rejects nulls, arrays, and class instances', () => {
    assert.equal(isObject({}), true);
    assert.equal(isObject({ a: 1 }), true);
    assert.equal(isObject(null), false);
    assert.equal(isObject([]), false);
    assert.equal(isObject(new Date()), false);
  });

  it('isFunction', () => {
    assert.equal(isFunction(() => {}), true);
    assert.equal(isFunction(function() {}), true);
    assert.equal(isFunction('fn'), false);
  });
});

describe('isEmpty', () => {
  it('null and undefined are empty', () => {
    assert.equal(isEmpty(null), true);
    assert.equal(isEmpty(undefined), true);
  });

  it('empty string, array, object are empty', () => {
    assert.equal(isEmpty(''), true);
    assert.equal(isEmpty([]), true);
    assert.equal(isEmpty({}), true);
  });

  it('non empty values are not empty', () => {
    assert.equal(isEmpty('hello'), false);
    assert.equal(isEmpty([1]), false);
    assert.equal(isEmpty({ a: 1 }), false);
  });

  it('numbers and booleans are not empty', () => {
    assert.equal(isEmpty(0), false);
    assert.equal(isEmpty(false), false);
  });
});

describe('string and array utilities', () => {
  it('move rearranges string characters', () => {
    assert.equal(move('abcde', 0, 2), 'bcade');
  });

  it('move preserves surrogate pairs', () => {
    assert.equal(move('𠮷abc', 0, 2), 'ab𠮷c');
  });

  it('move rearranges array elements', () => {
    assert.deepEqual(move([1, 2, 3, 4], 0, 2), [2, 3, 1, 4]);
  });

  it('move returns non string/array as is', () => {
    assert.equal(move(42, 0, 1), 42);
  });

  it('move handles out of bounds indices gracefully', () => {
    assert.deepEqual(move(['a', 'b'], 5, 0), ['a', 'b']);
    assert.deepEqual(move(['a', 'b'], -1, 0), ['a', 'b']);
    assert.equal(move('ab', 5, 0), 'ab');
    assert.equal(move('ab', -1, 0), 'ab');
  });

  it('remove from string', () => {
    assert.equal(remove('abcde', 2), 'abde');
  });

  it('remove from array', () => {
    assert.deepEqual(remove([1, 2, 3, 4], 1), [1, 3, 4]);
  });

  it('remove with negative index', () => {
    assert.equal(remove('abcde', -1), 'abcd');
    assert.equal(remove('abcde', -2), 'abce');
  });

  it('replace in string', () => {
    assert.equal(replace('abcde', 2, 'X'), 'abXde');
  });

  it('replace with negative index', () => {
    assert.equal(replace('abcde', -1, 'X'), 'abcdX');
    assert.equal(replace('abcde', -2, 'X'), 'abcXe');
  });

  it('replace in array', () => {
    assert.deepEqual(replace([1, 2, 3], 1, 99), [1, 99, 3]);
  });

  it('limit truncates string', () => {
    assert.equal(limit('hello from dframework', 5), 'hello');
  });

  it('limit truncates array', () => {
    assert.deepEqual(limit([1, 2, 3, 4, 5], 3), [1, 2, 3]);
  });

  it('uniquify deduplicates string chars', () => {
    assert.equal(uniquify('aabbcc'), 'abc');
  });

  it('uniquify preserves surrogate pairs', () => {
    assert.equal(uniquify('𠮷𠮷abc'), '𠮷abc');
  });

  it('uniquify deduplicates array values', () => {
    assert.deepEqual(uniquify([1, 2, 2, 3, 3]), [1, 2, 3]);
  });
});

describe('escapeHtml', () => {
  it('escapes dangerous characters', () => {
    assert.equal(escapeHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  });

  it('escapes ampersand and single quote', () => {
    assert.equal(escapeHtml("rock & roll's"), "rock &amp; roll&#039;s");
  });

  it('returns empty string for null and undefined', () => {
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
  });

  it('converts numbers to string before escaping', () => {
    assert.equal(escapeHtml(42), '42');
  });
});

describe('escapeJs', () => {
  it('escapes quotes, backticks, backslashes, and dollar signs', () => {
    assert.equal(escapeJs('hello "world", it\'s `cool` \\ \\$foo ${bar}'), 'hello \\"world\\", it\\\'s \\`cool\\` \\\\ \\\\\\$foo \\${bar}');
  });

  it('escapes control characters and newlines', () => {
    assert.equal(escapeJs("line 1\nline 2\r\ttab\b\f\0end"), "line 1\\nline 2\\r\\ttab\\b\\f\\x00end");
  });

  it('escapes slashes to prevent script tag breakout', () => {
    assert.equal(escapeJs('</script><script>alert(1)</script>'), '<\\/script><script>alert(1)<\\/script>');
  });

  it('escapes line and paragraph separators', () => {
    assert.equal(escapeJs('\u2028\u2029'), '\\u2028\\u2029');
  });

  it('returns empty string for null and undefined', () => {
    assert.equal(escapeJs(null), '');
    assert.equal(escapeJs(undefined), '');
  });

  it('converts numbers and booleans to string', () => {
    assert.equal(escapeJs(123), '123');
    assert.equal(escapeJs(false), 'false');
  });
});

describe('arrayFirst and arrayLast', () => {
  it('arrayFirst finds matching element', () => {
    assert.equal(arrayFirst([1, 2, 3, 4], x => x > 2), 3);
  });

  it('arrayFirst returns undefined if no match', () => {
    assert.equal(arrayFirst([1, 2], x => x > 10), undefined);
  });

  it('arrayFirst returns undefined for non array', () => {
    assert.equal(arrayFirst('string', () => true), undefined);
  });

  it('arrayLast finds last matching element', () => {
    assert.equal(arrayLast([1, 2, 3, 4], x => x > 2), 4);
  });

  it('arrayLast returns undefined if no match', () => {
    assert.equal(arrayLast([1, 2], x => x > 10), undefined);
  });
});

describe('pluck', () => {
  it('extracts key from object array', () => {
    const arr = [{ name: 'Satou' }, { name: 'Tarou' }];
    assert.deepEqual(pluck(arr, 'name'), ['Satou', 'Tarou']);
  });

  it('returns empty array for non array', () => {
    assert.deepEqual(pluck('string', 'key'), []);
  });

  it('returns undefined for missing keys', () => {
    assert.deepEqual(pluck([{ a: 1 }], 'b'), [undefined]);
  });

  it('extracts key from class instances and model records', () => {
    class User {
      constructor(name) {
        this.name = name;
      }
    }
    const users = [new User('alice'), new User('bob')];
    assert.deepEqual(pluck(users, 'name'), ['alice', 'bob']);
  });
});

describe('merge', () => {
  it('deep merges objects', () => {
    const a = { x: 1, nested: { a: 1 } };
    const b = { y: 2, nested: { b: 2 } };
    assert.deepEqual(merge(a, b), { x: 1, y: 2, nested: { a: 1, b: 2 } });
  });

  it('merges arrays via concat', () => {
    assert.deepEqual(merge([1, 2], [3, 4]), [1, 2, 3, 4]);
  });

  it('returns empty object when called with zero arguments', () => {
    assert.deepEqual(merge(), {});
  });

  it('scalar override', () => {
    assert.equal(merge('first', 'second'), 'second');
  });

  it('handles null and undefined arguments gracefully', () => {
    const a = { x: 1 };
    assert.deepEqual(merge(a, null), { x: 1 });
    assert.deepEqual(merge(a, undefined), { x: 1 });
    assert.deepEqual(merge(null, a), { x: 1 });
  });
});

describe('asset', () => {
  it('strips leading slashes and prepends one', () => {
    assert.equal(asset('css/app.css'), '/css/app.css');
    assert.equal(asset('/css/app.css'), '/css/app.css');
    assert.equal(asset('///css/app.css'), '/css/app.css');
  });
});

describe('url', () => {
  it('substitutes param placeholders', () => {
    assert.equal(url('users/:id', { id: 42 }), '/users/42');
  });

  it('encodes parameter values', () => {
    assert.equal(url('search/:q', { q: 'hello from dframework' }), '/search/hello%20from%20dframework');
  });

  it('root path stays as /', () => {
    assert.equal(url('/'), '/');
  });

  it('handles null and undefined path gracefully', () => {
    assert.equal(url(null), '/');
    assert.equal(url(undefined), '/');
  });
});

describe('deep object helpers', () => {
  it('get retrieves nested value', () => {
    const obj = { a: { b: { c: 42 } } };
    assert.equal(get(obj, 'a.b.c'), 42);
  });

  it('get returns default for missing path', () => {
    assert.equal(get({ a: 1 }, 'b.c', 'default'), 'default');
  });

  it('get returns root for empty path', () => {
    const obj = { a: 1 };
    assert.deepEqual(get(obj, ''), obj);
  });

  it('set creates intermediate objects', () => {
    const obj = {};
    set(obj, 'a.b.c', 42);
    assert.equal(obj.a.b.c, 42);
  });

  it('set rejects prototype pollution keys', () => {
    const obj = {};
    set(obj, '__proto__.polluted', true);
    assert.equal(({}).polluted, undefined);
    set(obj, 'constructor.prototype.polluted', true);
    assert.equal(({}).polluted, undefined);
  });

  it('merge rejects prototype pollution keys', () => {
    const merged = merge({}, JSON.parse('{"__proto__":{"polluted":true}}'));
    assert.equal(({}).polluted, undefined);
  });

  it('set overwrites existing value', () => {
    const obj = { a: { b: 1 } };
    set(obj, 'a.b', 2);
    assert.equal(obj.a.b, 2);
  });

  it('has returns true for existing path', () => {
    assert.equal(has({ a: { b: 1 } }, 'a.b'), true);
  });

  it('has returns false for missing path', () => {
    assert.equal(has({ a: 1 }, 'a.b'), false);
  });

  it('forget deletes nested property', () => {
    const obj = { a: { b: 1, c: 2 } };
    forget(obj, 'a.b');
    assert.equal(obj.a.b, undefined);
    assert.equal(obj.a.c, 2);
  });

  it('forget removes array element by index', () => {
    const obj = { items: [10, 20, 30] };
    forget(obj, 'items.1');
    assert.deepEqual(obj.items, [10, 30]);
  });

  it('handles class instances and prototype accessors', () => {
    class Profile {
      get avatar() { return 'default.png'; }
    }
    class User {
      constructor() {
        this.profile = new Profile();
        this.name = 'alice';
      }
    }
    const user = new User();
    assert.equal(get(user, 'profile.avatar'), 'default.png');
    assert.equal(has(user, 'profile.avatar'), true);
    assert.equal(has(user, 'name'), true);
    set(user, 'profile.custom', 'image.jpg');
    assert.equal(user.profile.custom, 'image.jpg');
  });

  it('has returns false for Object.prototype methods', () => {
    assert.equal(has({}, 'toString'), false);
    assert.equal(has({}, 'valueOf'), false);
    assert.equal(has({}, 'constructor'), false);
  });
});

describe('validate', () => {
  it('required passes for non empty', () => {
    const r = validate({ name: 'Tarou' }, { name: 'required' });
    assert.equal(r.passes(), true);
  });

  it('required fails for empty', () => {
    const r = validate({ name: '' }, { name: 'required' });
    assert.equal(r.fails(), true);
    assert.ok(r.errors().name);
  });

  it('email validates format', () => {
    assert.equal(validate({ e: 'a@b.c' }, { e: 'email' }).passes(), true);
    assert.equal(validate({ e: 'invalid' }, { e: 'email' }).fails(), true);
  });

  it('min and max for string length', () => {
    assert.equal(validate({ s: 'ab' }, { s: 'min:3' }).fails(), true);
    assert.equal(validate({ s: 'abc' }, { s: 'min:3' }).passes(), true);
    assert.equal(validate({ s: 'abcdef' }, { s: 'max:3' }).fails(), true);
  });

  it('min and max for numeric value', () => {
    assert.equal(validate({ n: 5 }, { n: 'number|min:10' }).fails(), true);
    assert.equal(validate({ n: 15 }, { n: 'number|min:10' }).passes(), true);
  });

  it('min and max for numeric form input strings with explicit rule', () => {
    assert.equal(validate({ age: '25' }, { age: 'number|min:18' }).passes(), true);
    assert.equal(validate({ age: '15' }, { age: 'number|min:18' }).fails(), true);
    assert.equal(validate({ age: '25' }, { age: 'integer|max:30' }).passes(), true);
    assert.equal(validate({ age: '35' }, { age: 'integer|max:30' }).fails(), true);
    assert.equal(validate({ code: '123' }, { code: 'min:4' }).fails(), true);
    assert.equal(validate({ pin: '1234' }, { pin: 'min:4|max:4' }).passes(), true);
    assert.equal(validate({ pin: '4' }, { pin: 'min:4|max:4' }).fails(), true);
    assert.equal(validate({ zip: '90210' }, { zip: 'min:5|max:5' }).passes(), true);
    assert.equal(validate({ password: '99' }, { password: 'min:8' }).fails(), true);
  });

  it('string rule', () => {
    assert.equal(validate({ s: 'hello' }, { s: 'string' }).passes(), true);
    assert.equal(validate({ s: 42 }, { s: 'string' }).fails(), true);
  });

  it('number rule coerces strings', () => {
    assert.equal(validate({ n: '42' }, { n: 'number' }).passes(), true);
    assert.equal(validate({ n: 'abc' }, { n: 'number' }).fails(), true);
    assert.equal(validate({ n: '123abc' }, { n: 'number' }).fails(), true);
    assert.equal(validate({ n: '10px' }, { n: 'number' }).fails(), true);
    assert.equal(validate({ n: '50%' }, { n: 'number' }).fails(), true);
    assert.equal(validate({ n: '-3.14' }, { n: 'number' }).passes(), true);
  });

  it('integer rule', () => {
    assert.equal(validate({ n: 42 }, { n: 'integer' }).passes(), true);
    assert.equal(validate({ n: 3.14 }, { n: 'integer' }).fails(), true);
    assert.equal(validate({ n: '7' }, { n: 'integer' }).passes(), true);
  });

  it('boolean rule accepts truthy strings', () => {
    assert.equal(validate({ b: true }, { b: 'boolean' }).passes(), true);
    assert.equal(validate({ b: 'yes' }, { b: 'boolean' }).passes(), true);
    assert.equal(validate({ b: 'maybe' }, { b: 'boolean' }).fails(), true);
  });

  it('boolean rule accepts the shared on and off vocabulary', () => {
    assert.equal(validate({ b: 'on' }, { b: 'boolean' }).passes(), true);
    assert.equal(validate({ b: 'OFF' }, { b: 'boolean' }).passes(), true);
    assert.equal(validate({ b: '' }, { b: 'boolean' }).fails(), true);
  });

  it('array rule', () => {
    assert.equal(validate({ a: [1, 2] }, { a: 'array' }).passes(), true);
    assert.equal(validate({ a: 'not array' }, { a: 'array' }).fails(), true);
  });

  it('in and not_in rules', () => {
    assert.equal(validate({ r: 'admin' }, { r: 'in:admin,editor' }).passes(), true);
    assert.equal(validate({ r: 'published' }, { r: 'in:draft, published' }).passes(), true);
    assert.equal(validate({ r: 'guest' }, { r: 'in:admin,editor' }).fails(), true);
    assert.equal(validate({ r: 'admin' }, { r: 'not_in:admin,editor' }).fails(), true);
    assert.equal(validate({ r: 'draft' }, { r: 'not_in:published, draft' }).fails(), true);
  });

  it('regex rule is not supported', () => {
    assert.throws(() => validate({ c: 'ABC123' }, { c: 'regex:^[A-Z0-9]+$' }), /validator not implemented/);
  });

  it('nullable skips remaining rules when empty regardless of rule order', () => {
    assert.equal(validate({ e: '' }, { e: 'nullable|email' }).passes(), true);
    assert.equal(validate({ e: null }, { e: 'nullable|email' }).passes(), true);
    assert.equal(validate({ e: null }, { e: 'string|nullable' }).passes(), true);
    assert.equal(validate({ e: '' }, { e: 'email|nullable' }).passes(), true);
  });

  it('combined rules', () => {
    const r = validate(
      { email: 'bad', password: 'short' },
      { email: 'required|email', password: 'required|min:8' }
    );
    assert.equal(r.fails(), true);
    assert.ok(r.errors().email);
    assert.ok(r.errors().password);
    assert.ok(r.first('email'));
  });

  it('custom messages', () => {
    const r = validate(
      { name: '' },
      { name: 'required' },
      { 'name.required': 'name is mandatory' }
    );
    assert.equal(r.first('name'), 'name is mandatory');

    const rField = validate(
      { email: 'invalid' },
      { email: 'email' },
      { email: 'invalid email address provided' }
    );
    assert.equal(rField.first('email'), 'invalid email address provided');

    const rRule = validate(
      { title: '' },
      { title: 'required' },
      { required: ':attribute cannot be blank' }
    );
    assert.equal(rRule.first('title'), 'title cannot be blank');

    const rParam = validate(
      { password: 'short' },
      { password: 'min:8' },
      { 'password.min': ':field must have at least :min characters' }
    );
    assert.equal(rParam.first('password'), 'password must have at least 8 characters');

    const reqMock = { body: { email: 'bad', password: '123', price: 'invalid' } };
    const rReq = validate(
      reqMock,
      { email: 'required|email', password: 'required|min:8', price: 'number' },
      {
        'email.required': 'we need your email to create your account',
        'password.min': 'password must be at least :min characters',
        'price.number': ':field must be formatted as $100 currency'
      }
    );
    assert.equal(rReq.fails(), true);
    assert.equal(rReq.first('password'), 'password must be at least 8 characters');
    assert.equal(rReq.first('price'), 'price must be formatted as $100 currency');
  });

  it('passes() and all() accessors', () => {
    const r = validate({ a: 1 }, { a: 'required' });
    assert.equal(r.passes(), true);
    assert.deepEqual(r.all(), {});
  });

  it('validates single file upload object and arrays', () => {
    const singleFile = { size: 1024, originalFilename: 'doc.pdf', headers: { 'content-type': 'application/pdf' } };
    const reqWithSingle = { body: {}, files: { avatar: singleFile } };
    assert.equal(validate(reqWithSingle, { avatar: 'file|file_required' }).passes(), true);
    assert.equal(validate(reqWithSingle, { avatar: 'file_size:2kb|file_mimes:pdf' }).passes(), true);
    assert.equal(validate(reqWithSingle, { avatar: 'file_size:500b' }).fails(), true);
    assert.equal(validate(reqWithSingle, { avatar: 'file_min_size:2kb' }).fails(), true);
    assert.equal(validate(reqWithSingle, { avatar: 'file_mimes:png,jpg' }).fails(), true);
    assert.equal(validate(reqWithSingle, { avatar: 'file_max_count:1' }).passes(), true);
    assert.equal(validate(reqWithSingle, { avatar: 'file_min_count:2' }).fails(), true);

    const emptyReq = { body: {}, files: {} };
    assert.equal(validate(emptyReq, { avatar: 'file_required' }).fails(), true);
    assert.equal(validate(emptyReq, { avatar: 'file_size:1mb' }).passes(), true);
  });

  it('unknown validator throws', () => {
    assert.throws(() => validate({ a: 1 }, { a: 'nonexistent' }));
  });

  it('does not evaluate prototype methods as custom error messages', () => {
    const res = validate({ toString: '' }, { toString: 'required' }, {});
    assert.equal(res.fails(), true);
    assert.equal(res.first('toString'), 'toString failed validation for required');
  });

  it('handles null or non object custom messages gracefully', () => {
    const res = validate({ email: '' }, { email: 'required' }, null);
    assert.equal(res.fails(), true);
    assert.equal(res.first('email'), 'email failed validation for required');
  });
});

const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-upload-'));

after(() => {
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

const pngBytes = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
]);
const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
const htmlBytes = Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>');
const svgBytes = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>');

let uploadCounter = 0;
function tempUploadFile(bytes) {
  uploadCounter += 1;
  const filePath = path.join(uploadDir, `upload-${uploadCounter}`);
  fs.writeFileSync(filePath, bytes);
  return filePath;
}

function uploadFileObject(overrides = {}) {
  return {
    size: 1024,
    originalFilename: 'avatar.png',
    headers: { 'content-type': 'image/png' },
    ...overrides
  };
}

function fileMimePasses(file, rule = 'file_mimes:png') {
  return validate({ body: {}, files: { avatar: file } }, { avatar: rule }).passes();
}

describe('file_mimes magic byte enforcement', () => {
  it('passes a real png reached through the uploaded file path', () => {
    const file = uploadFileObject({ path: tempUploadFile(pngBytes) });
    assert.equal(fileMimePasses(file), true);
  });

  it('fails html bytes named png and declaring image/png', () => {
    const file = uploadFileObject({ path: tempUploadFile(htmlBytes), headers: { 'content-type': 'image/png' } });
    assert.equal(fileMimePasses(file), false);
    assert.equal(fileMimePasses(uploadFileObject({ buffer: htmlBytes })), false);
    assert.equal(fileMimePasses(uploadFileObject({ content: htmlBytes.toString('utf8') })), false);
  });

  it('fails a html named file declaring image/png', () => {
    assert.equal(fileMimePasses(uploadFileObject({ originalFilename: 'avatar.html' })), false);
    const file = uploadFileObject({ path: tempUploadFile(htmlBytes), originalFilename: 'avatar.html' });
    assert.equal(fileMimePasses(file), false);
  });

  it('fails a file literally named png', () => {
    assert.equal(fileMimePasses(uploadFileObject({ originalFilename: 'png' })), false);
    const file = uploadFileObject({ path: tempUploadFile(pngBytes), originalFilename: 'png' });
    assert.equal(fileMimePasses(file), false);
  });

  it('fails image/pngx content type with and without real png bytes', () => {
    assert.equal(fileMimePasses(uploadFileObject({ headers: { 'content-type': 'image/pngx' } })), false);
    const file = uploadFileObject({ path: tempUploadFile(pngBytes), headers: { 'content-type': 'image/pngx' } });
    assert.equal(fileMimePasses(file), false);
  });

  it('fails a real png whose declared type disagrees', () => {
    const file = uploadFileObject({ path: tempUploadFile(pngBytes), headers: { 'content-type': 'text/html' } });
    assert.equal(fileMimePasses(file), false);
  });

  it('passes a real png declared as generic octet-stream', () => {
    const file = uploadFileObject({ path: tempUploadFile(pngBytes), headers: { 'content-type': 'application/octet-stream' } });
    assert.equal(fileMimePasses(file), true);
  });

  it('fails closed when file_mimes has no allowlist', () => {
    assert.equal(fileMimePasses(uploadFileObject(), 'file_mimes'), false);
  });

  it('fails an empty file claiming to be a png', () => {
    const file = uploadFileObject({ path: tempUploadFile(Buffer.alloc(0)), size: 0 });
    assert.equal(fileMimePasses(file), false);
  });

  it('keeps sniffed head validation working after the temp file is gone', () => {
    const goodPath = tempUploadFile(pngBytes);
    const badPath = tempUploadFile(htmlBytes);
    const target = {};
    populateMultipart(target, {}, {
      good: { path: goodPath, size: pngBytes.length, originalFilename: 'good.png', headers: { 'content-type': 'image/png' } },
      bad: { path: badPath, size: htmlBytes.length, originalFilename: 'bad.png', headers: { 'content-type': 'image/png' } }
    });
    fs.unlinkSync(goodPath);
    fs.unlinkSync(badPath);
    assert.equal(validate({ body: {}, files: { avatar: target.files.good } }, { avatar: 'file_mimes:png' }).passes(), true);
    assert.equal(validate({ body: {}, files: { avatar: target.files.bad } }, { avatar: 'file_mimes:png' }).passes(), false);
  });
});

describe('file_mimes declared agreement without reachable bytes', () => {
  it('still passes declared agreement for metadata only file objects', () => {
    assert.equal(fileMimePasses(uploadFileObject({ originalFilename: 'doc.pdf', headers: { 'content-type': 'application/pdf' } }), 'file_mimes:pdf'), true);
    assert.equal(fileMimePasses(uploadFileObject({ originalFilename: 'doc.pdf', headers: { 'content-type': 'application/pdf' } }), 'file_mimes:png,jpg'), false);
  });

  it('accepts mime type allowlist entries and jpg jpeg aliases', () => {
    assert.equal(fileMimePasses(uploadFileObject({ path: tempUploadFile(jpegBytes), originalFilename: 'photo.jpg', headers: { 'content-type': 'image/jpeg' } }), 'file_mimes:image/jpeg'), true);
    assert.equal(fileMimePasses(uploadFileObject({ path: tempUploadFile(jpegBytes), originalFilename: 'photo.jpeg', headers: { 'content-type': 'image/jpeg' } }), 'file_mimes:jpg'), true);
    assert.equal(fileMimePasses(uploadFileObject({ path: tempUploadFile(jpegBytes), originalFilename: 'photo.jpg', headers: { 'content-type': 'image/jpeg' } }), 'file_mimes:png'), false);
  });
});

describe('file_mimes other sniffable types', () => {
  it('passes real pdf and svg bytes and fails html posing as them', () => {
    assert.equal(fileMimePasses(uploadFileObject({ path: tempUploadFile(pdfBytes), originalFilename: 'doc.pdf', headers: { 'content-type': 'application/pdf' } }), 'file_mimes:pdf'), true);
    assert.equal(fileMimePasses(uploadFileObject({ path: tempUploadFile(htmlBytes), originalFilename: 'doc.pdf', headers: { 'content-type': 'application/pdf' } }), 'file_mimes:pdf'), false);
    assert.equal(fileMimePasses(uploadFileObject({ path: tempUploadFile(svgBytes), originalFilename: 'icon.svg', headers: { 'content-type': 'image/svg+xml' } }), 'file_mimes:svg'), true);
    assert.equal(fileMimePasses(uploadFileObject({ path: tempUploadFile(htmlBytes), originalFilename: 'icon.svg', headers: { 'content-type': 'image/svg+xml' } }), 'file_mimes:svg'), false);
  });

  it('fails the whole list when one file in an array is spoofed', () => {
    const good = uploadFileObject({ path: tempUploadFile(pngBytes) });
    const bad = uploadFileObject({ path: tempUploadFile(htmlBytes) });
    assert.equal(validate({ body: {}, files: { avatar: [good, bad] } }, { avatar: 'file_mimes:png' }).passes(), false);
    assert.equal(validate({ body: {}, files: { avatar: [good] } }, { avatar: 'file_mimes:png' }).passes(), true);
  });
});

describe('file_mimes correctly labeled unmapped types', () => {
  it('passes mp3 under extension and mime allowlist forms', () => {
    const file = uploadFileObject({ originalFilename: 'track.mp3', headers: { 'content-type': 'audio/mpeg' } });
    assert.equal(fileMimePasses(file, 'file_mimes:mp3'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:audio/mpeg'), true);
  });

  it('passes wav under extension and mime allowlist forms', () => {
    const file = uploadFileObject({ originalFilename: 'sound.wav', headers: { 'content-type': 'audio/wav' } });
    assert.equal(fileMimePasses(file, 'file_mimes:wav'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:audio/wav'), true);
  });

  it('passes heic under extension and mime allowlist forms', () => {
    const file = uploadFileObject({ originalFilename: 'photo.heic', headers: { 'content-type': 'image/heic' } });
    assert.equal(fileMimePasses(file, 'file_mimes:heic'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:image/heic'), true);
  });

  it('passes rar under extension and mime allowlist forms', () => {
    const file = uploadFileObject({ originalFilename: 'archive.rar', headers: { 'content-type': 'application/vnd.rar' } });
    assert.equal(fileMimePasses(file, 'file_mimes:rar'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:application/vnd.rar'), true);
  });

  it('passes m4v under extension and mime allowlist forms', () => {
    const file = uploadFileObject({ originalFilename: 'clip.m4v', headers: { 'content-type': 'video/mp4' } });
    assert.equal(fileMimePasses(file, 'file_mimes:m4v'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:video/mp4'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:mp4'), true);
  });

  it('passes an unmapped declared type when the extension agrees', () => {
    const file = uploadFileObject({ originalFilename: 'data.xyz', headers: { 'content-type': 'application/x-custom' } });
    assert.equal(fileMimePasses(file, 'file_mimes:xyz'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:png'), false);
  });

  it('still fails image/pngx under file_mimes:png', () => {
    assert.equal(fileMimePasses(uploadFileObject({ headers: { 'content-type': 'image/pngx' } })), false);
    const file = uploadFileObject({ path: tempUploadFile(pngBytes), headers: { 'content-type': 'image/pngx' } });
    assert.equal(fileMimePasses(file), false);
  });

  it('fails html bytes posing as xml and passes xml with a prolog', () => {
    const bad = uploadFileObject({ path: tempUploadFile(htmlBytes), originalFilename: 'data.xml', headers: { 'content-type': 'application/xml' } });
    assert.equal(fileMimePasses(bad, 'file_mimes:xml'), false);
    const goodBytes = Buffer.from('<?xml version="1.0"?><root><item/></root>');
    const good = uploadFileObject({ path: tempUploadFile(goodBytes), originalFilename: 'data.xml', headers: { 'content-type': 'application/xml' } });
    assert.equal(fileMimePasses(good, 'file_mimes:xml'), true);
  });
});

describe('file_mimes mixed allowlists', () => {
  const mp3Id3Bytes = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const mp3FrameBytes = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(32)]);
  const wavBytes = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(16)]);
  const heicBytes = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(8)]);
  const rarBytes = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00, 0xcf, 0x90, 0x73]);

  it('passes real mp3 bytes under a mixed png,mp3 allowlist', () => {
    const id3 = uploadFileObject({ path: tempUploadFile(mp3Id3Bytes), originalFilename: 'track.mp3', headers: { 'content-type': 'audio/mpeg' } });
    assert.equal(fileMimePasses(id3, 'file_mimes:png,mp3'), true);
    assert.equal(fileMimePasses(id3, 'file_mimes:mp3'), true);
    const frame = uploadFileObject({ path: tempUploadFile(mp3FrameBytes), originalFilename: 'track.mp3', headers: { 'content-type': 'audio/mpeg' } });
    assert.equal(fileMimePasses(frame, 'file_mimes:png,mp3'), true);
  });

  it('passes real wav bytes under a mixed png,wav allowlist', () => {
    const file = uploadFileObject({ path: tempUploadFile(wavBytes), originalFilename: 'sound.wav', headers: { 'content-type': 'audio/wav' } });
    assert.equal(fileMimePasses(file, 'file_mimes:png,wav'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:wav'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:png,webp'), false);
  });

  it('passes real heic bytes under a mixed png,heic allowlist', () => {
    const file = uploadFileObject({ path: tempUploadFile(heicBytes), originalFilename: 'photo.heic', headers: { 'content-type': 'image/heic' } });
    assert.equal(fileMimePasses(file, 'file_mimes:png,heic'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:heic'), true);
  });

  it('passes real rar bytes under a mixed png,rar allowlist', () => {
    const file = uploadFileObject({ path: tempUploadFile(rarBytes), originalFilename: 'archive.rar', headers: { 'content-type': 'application/vnd.rar' } });
    assert.equal(fileMimePasses(file, 'file_mimes:png,rar'), true);
    assert.equal(fileMimePasses(file, 'file_mimes:rar'), true);
  });

  it('fails html bytes in a mp3 file under a sniffable containing allowlist', () => {
    const file = uploadFileObject({ path: tempUploadFile(htmlBytes), originalFilename: 'track.mp3', headers: { 'content-type': 'audio/mpeg' } });
    assert.equal(fileMimePasses(file, 'file_mimes:png,mp3'), false);
    assert.equal(fileMimePasses(file, 'file_mimes:mp3'), false);
  });

  it('fails png bytes in a mp3 file even when png is also allowed', () => {
    const file = uploadFileObject({ path: tempUploadFile(pngBytes), originalFilename: 'track.mp3', headers: { 'content-type': 'audio/mpeg' } });
    assert.equal(fileMimePasses(file, 'file_mimes:png,mp3'), false);
  });

  it('fails heic bytes under an mp4 only allowlist', () => {
    const file = uploadFileObject({ path: tempUploadFile(heicBytes), originalFilename: 'clip.mp4', headers: { 'content-type': 'video/mp4' } });
    assert.equal(fileMimePasses(file, 'file_mimes:mp4'), false);
  });
});

describe('sanitizeBody', () => {
  it('coerces number from string', () => {
    const result = sanitizeBody({ age: '25' }, [{ name: 'age', type: 'number' }]);
    assert.equal(result.age, 25);
  });

  it('coerces integer from string', () => {
    const result = sanitizeBody({ count: '10' }, [{ name: 'count', type: 'integer' }]);
    assert.equal(result.count, 10);
  });

  it('coerces boolean from string', () => {
    const r1 = sanitizeBody({ active: 'true' }, [{ name: 'active', type: 'boolean' }]);
    assert.equal(r1.active, true);
    const r2 = sanitizeBody({ active: 'no' }, [{ name: 'active', type: 'boolean' }]);
    assert.equal(r2.active, false);
  });

  it('coerces boolean from the shared on and off vocabulary', () => {
    const r1 = sanitizeBody({ active: 'on' }, [{ name: 'active', type: 'boolean' }]);
    assert.equal(r1.active, true);
    const r2 = sanitizeBody({ active: 'off' }, [{ name: 'active', type: 'boolean' }]);
    assert.equal(r2.active, false);
    const r3 = sanitizeBody({ active: 'banana' }, [{ name: 'active', type: 'boolean' }]);
    assert.equal(r3.active, undefined);
  });

  it('coerces array from json string', () => {
    const result = sanitizeBody({ tags: '[1,2,3]' }, [{ name: 'tags', type: 'array' }]);
    assert.deepEqual(result.tags, [1, 2, 3]);
  });

  it('coerces array from csv string', () => {
    const result = sanitizeBody({ tags: 'a, b, c' }, [{ name: 'tags', type: 'array' }]);
    assert.deepEqual(result.tags, ['a', 'b', 'c']);
  });

  it('parses json type', () => {
    const result = sanitizeBody({ data: '{"key":"val"}' }, [{ name: 'data', type: 'json' }]);
    assert.deepEqual(result.data, { key: 'val' });
  });

  it('passes through default type', () => {
    const result = sanitizeBody({ name: 'Tarou' }, [{ name: 'name', type: 'string' }]);
    assert.equal(result.name, 'Tarou');
  });

  it('skips null and undefined values', () => {
    const result = sanitizeBody({ name: null }, [{ name: 'name', type: 'string' }]);
    assert.deepEqual(result, {});
  });

  it('returns empty object for null data', () => {
    assert.deepEqual(sanitizeBody(null, []), {});
  });

  it('falls back to string when array parsing produces non array', () => {
    const result = sanitizeBody({ tags: '{"not":"array"}' }, [{ name: 'tags', type: 'array' }]);
    assert.deepEqual(result.tags, ['{"not":"array"}']);
  });
});

describe('old helper', () => {
  it('fetches value from flashed session input', () => {
    return new Promise((resolve) => {
      RequestContext.run({ flash: { _old: { name: 'Satou' } } }, () => {
        assert.equal(old('name'), 'Satou');
        assert.equal(old('unknown', 'def'), 'def');
        resolve();
      });
    });
  });

  it('returns fallback if no req or flash context', () => {
    assert.equal(old('name', 'fallback'), 'fallback');
  });
});

describe('date and time formatting', () => {
  it('formatTime formats seconds into mm:ss', () => {
    assert.equal(formatTime(0), '00:00');
    assert.equal(formatTime(65), '01:05');
    assert.equal(formatTime(360), '06:00');
    assert.equal(formatTime(NaN), '00:00');
    assert.equal(formatTime(Infinity), '00:00');
    assert.equal(formatTime(-5), '00:00');
  });

  it('formatDate formats date instances and strings in GMT 0', () => {
    const d = new Date(Date.UTC(2026, 0, 15, 9, 5, 2));
    assert.equal(formatDate(d, false), '2026-01-15');
    assert.equal(formatDate(d, true), '2026-01-15 09:05:02');
    assert.equal(formatDate('2026-01-15 09:05:02'), '2026-01-15 09:05:02');
  });

  it('formatDate throws on null, undefined, or invalid inputs', () => {
    assert.throws(() => formatDate(null), /invalid date input: null/);
    assert.throws(() => formatDate(undefined), /invalid date input: undefined/);
    assert.throws(() => formatDate('not-a-date'), /invalid date input: not-a-date/);
  });

  it('localizeDate formats date according to locale options with hyphens and space separation', () => {
    const d = new Date(Date.UTC(2026, 0, 15, 9, 5, 2));
    const dateOnly = localizeDate(d, false, 'en-US', 'UTC');
    assert.equal(dateOnly, '01-15-2026');
    const withTime = localizeDate(d, true, 'en-US', 'UTC');
    assert.equal(withTime, '01-15-2026 09:05:02');
    assert.throws(() => localizeDate(null), /invalid date input: null/);
  });
});

describe('guessMime', () => {
  it('returns application/javascript for mjs and cjs extensions', async () => {
    const { guessMime } = await import('../core/support/MimeTypes.js');
    assert.equal(guessMime('mjs'), 'application/javascript');
    assert.equal(guessMime('cjs'), 'application/javascript');
    assert.equal(guessMime('js'), 'application/javascript');
  });

  it('normalizes leading dot and uppercase extensions', async () => {
    const { guessMime } = await import('../core/support/MimeTypes.js');
    assert.equal(guessMime('.png'), 'image/png');
    assert.equal(guessMime('PNG'), 'image/png');
    assert.equal(guessMime('.HTML'), 'text/html');
    assert.equal(guessMime(null), 'application/octet-stream');
  });

  it('returns fallback for object prototype properties', async () => {
    const { guessMime } = await import('../core/support/MimeTypes.js');
    assert.equal(guessMime('toString'), 'application/octet-stream');
    assert.equal(guessMime('valueOf'), 'application/octet-stream');
    assert.equal(guessMime('constructor'), 'application/octet-stream');
  });
});

describe('Job facade', () => {
  it('forwards job name, payload, and options in worker thread mode', async () => {
    const helpersUrl = pathToFileURL(path.resolve('core/support/Helpers.js')).href;
    const workerScript = `
      import { Job } from '${helpersUrl}';
      Job.dispatch('SendEmail', { to: 'user@dstrn.xyz' }, { tries: 3, timeout: 5000 });
    `;
    const worker = new Worker(workerScript, { eval: true });
    const msg = await new Promise((resolve) => worker.once('message', resolve));
    await worker.terminate();
    assert.deepEqual(msg, {
      __dfw_job: true,
      action: 'dispatch',
      jobName: 'SendEmail',
      payload: { to: 'user@dstrn.xyz' },
      options: { tries: 3, timeout: 5000 }
    });
  });

  it('re exports all core facades and utilities from package root', async () => {
    const exportsModule = await import('../core/Exports.js');
    const expectedExports = [
      'App', 'Config', 'Database', 'DiagnosticError', 'Env', 'ErrorHandler',
      'Hash', 'Inflector', 'Locale',
      'Model', 'Paginator', 'QueryBatcher',
      'Request', 'RequestContext', 'Response', 'RateLimiter', 'Route',
      'Socket', 'app', 'Job', 'DB', 'Auth', 'Session', 'Router',
      'Scheduler', 'Queue', 'Schema',
      'ShieldGuard', 'SqlHelpers', 'Storage', 'Log',
      'Tracker', 'Mail', 'Factory', 'fake', 'version'
    ];
    for (const name of expectedExports) {
      assert.ok(exportsModule[name] !== undefined, `expected ${name} to be exported`);
    }
    assert.deepEqual(Object.keys(exportsModule).sort(), [...expectedExports].sort());
    assert.equal(typeof exportsModule.app, 'function');
    assert.equal(exportsModule.Helpers, undefined);
    assert.equal('Helpers' in exportsModule, false);
  });

  it('registers response helpers as globals on app construction', async () => {
    const { default: App } = await import('../core/App.js');
    const { default: Config } = await import('../core/support/Config.js');
    Config.register('app', {
      env: 'testing',
      debug: false,
      url: 'http://localhost',
      key: 'test-app-key-32-chars-long-abc'
    });
    const appInstance = new App({ sessionDriver: 'memory', enableWatcher: false, enableQueue: false });
    try {
      for (const name of ['render', 'json', 'redirect', 'back', 'abort', 'status', 'cookie', 'stream', 'cleanupTranslationWatchers']) {
        assert.equal(typeof globalThis[name], 'function', `expected global ${name} to be registered`);
      }
    } finally {
      await appInstance.close();
    }
  });
});

describe('app boot env reload', () => {
  const sharedKey = 'DFW_R4_SHARED';
  const onlyDotenvKey = 'DFW_R4_ONLY_DOTENV';
  const onlyTestingKey = 'DFW_R4_ONLY_TESTING';
  const hostKey = 'DFW_R4_HOST_ONLY';
  const survivorKey = 'DFW_R4_SURVIVOR';

  function snapshotEnv(keys) {
    return keys.map((key) => [key, Object.hasOwn(process.env, key), process.env[key]]);
  }

  function restoreEnv(snapshot) {
    for (const [key, had, value] of snapshot) {
      if (had) process.env[key] = value;
      else delete process.env[key];
    }
  }

  async function writeProjectFiles(fs, tmp) {
    await fs.writeFile(path.join(tmp, '.env'), `${sharedKey}=from-dotenv\n${onlyDotenvKey}=dotenv-only\n`);
    await fs.writeFile(path.join(tmp, '.env.testing'), `${sharedKey}=from-testing\n${onlyTestingKey}=testing-only\n`);
    await fs.mkdir(path.join(tmp, 'config'), { recursive: true });
    const envUrl = new URL('../core/support/Env.js', import.meta.url).href;
    await fs.writeFile(
      path.join(tmp, 'config', 'round4.js'),
      `import Env from '${envUrl}';\nexport default { marker: Env.value('${sharedKey}', 'fallback') };\n`
    );
    await fs.writeFile(path.join(tmp, 'empty.env'), '');
  }

  function registerTestApp(Config) {
    Config.register('app', {
      env: 'testing',
      debug: false,
      url: 'http://localhost',
      key: 'test-app-key-32-chars-long-abc'
    });
  }

  it('boot loads only .env.testing when APP_ENV is testing', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const { default: App } = await import('../core/App.js');
    const { default: Config } = await import('../core/support/Config.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-boot-env-'));
    const snapshot = snapshotEnv(['APP_ENV', sharedKey, onlyDotenvKey, onlyTestingKey, hostKey]);
    delete process.env[sharedKey];
    delete process.env[onlyDotenvKey];
    delete process.env[onlyTestingKey];
    process.env[hostKey] = 'host-value';
    process.env.APP_ENV = 'testing';
    let instance = null;
    try {
      await writeProjectFiles(fs, tmp);
      registerTestApp(Config);
      assert.equal(Env.value(sharedKey, 'fallback'), 'fallback');
      instance = new App({ basePath: tmp, sessionDriver: 'memory', enableWatcher: false, enableQueue: false });
      await instance.boot();
      assert.equal(Env.value(sharedKey), 'from-testing');
      assert.equal(Env.value(onlyTestingKey), 'testing-only');
      assert.equal(Env.value(onlyDotenvKey), null);
      assert.equal(process.env[hostKey], 'host-value');
      await Config.loadDirectory(path.join(tmp, 'config'));
      assert.equal(Config.get('round4.marker'), 'from-testing');
    } finally {
      if (instance) await instance.close();
      Env.reload(path.join(tmp, 'empty.env'));
      restoreEnv(snapshot);
      Config.clear();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('boot loads only .env when APP_ENV is not testing', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const { default: App } = await import('../core/App.js');
    const { default: Config } = await import('../core/support/Config.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-boot-env-'));
    const snapshot = snapshotEnv(['APP_ENV', sharedKey, onlyDotenvKey, onlyTestingKey]);
    delete process.env.APP_ENV;
    delete process.env[sharedKey];
    delete process.env[onlyDotenvKey];
    delete process.env[onlyTestingKey];
    let instance = null;
    try {
      await writeProjectFiles(fs, tmp);
      registerTestApp(Config);
      instance = new App({ basePath: tmp, sessionDriver: 'memory', enableWatcher: false, enableQueue: false });
      await instance.boot();
      assert.equal(Env.value(sharedKey), 'from-dotenv');
      assert.equal(Env.value(onlyDotenvKey), 'dotenv-only');
      assert.equal(Env.value(onlyTestingKey), null);
    } finally {
      if (instance) await instance.close();
      Env.reload(path.join(tmp, 'empty.env'));
      restoreEnv(snapshot);
      Config.clear();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('boot without a resolved env file keeps previously loaded keys', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const { default: App } = await import('../core/App.js');
    const { default: Config } = await import('../core/support/Config.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-boot-env-'));
    const emptyBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-boot-env-empty-'));
    const snapshot = snapshotEnv(['APP_ENV', survivorKey]);
    delete process.env.APP_ENV;
    delete process.env[survivorKey];
    let instance = null;
    try {
      await fs.writeFile(path.join(tmp, 'preload.env'), `${survivorKey}=still-here\n`);
      await fs.writeFile(path.join(tmp, 'empty.env'), '');
      Env.load(path.join(tmp, 'preload.env'));
      assert.equal(Env.value(survivorKey), 'still-here');
      registerTestApp(Config);
      instance = new App({ basePath: emptyBase, sessionDriver: 'memory', enableWatcher: false, enableQueue: false });
      await instance.boot();
      assert.equal(Env.value(survivorKey), 'still-here');
    } finally {
      if (instance) await instance.close();
      Env.reload(path.join(tmp, 'empty.env'));
      restoreEnv(snapshot);
      Config.clear();
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(emptyBase, { recursive: true, force: true });
    }
  });
});

describe('Env.parseBoolean', () => {
  it('parses the shared boolean vocabulary', () => {
    assert.equal(Env.parseBoolean('true'), true);
    assert.equal(Env.parseBoolean('1'), true);
    assert.equal(Env.parseBoolean('yes'), true);
    assert.equal(Env.parseBoolean('ON'), true);
    assert.equal(Env.parseBoolean('false'), false);
    assert.equal(Env.parseBoolean('0'), false);
    assert.equal(Env.parseBoolean('no'), false);
    assert.equal(Env.parseBoolean('off'), false);
    assert.equal(Env.parseBoolean(true), true);
    assert.equal(Env.parseBoolean(0), false);
  });

  it('falls back for empty and unrecognized values', () => {
    assert.equal(Env.parseBoolean('', true), true);
    assert.equal(Env.parseBoolean('', false), false);
    assert.equal(Env.parseBoolean(null, true), true);
    assert.equal(Env.parseBoolean(undefined, false), false);
    assert.equal(Env.parseBoolean('banana', true), true);
    assert.equal(Env.parseBoolean('banana', false), false);
  });
});