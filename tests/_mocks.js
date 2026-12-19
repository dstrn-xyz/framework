/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import EventEmitter from 'node:events';
import path from 'node:path';

function countPlaceholders(sql) {
  let count = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const prev = i > 0 ? sql[i - 1] : '';

    if (ch === "'" && prev !== '\\' && !inDoubleQuote && !inBacktick) {
      inSingleQuote = !inSingleQuote;
    } else if (ch === '"' && prev !== '\\' && !inSingleQuote && !inBacktick) {
      inDoubleQuote = !inDoubleQuote;
    } else if (ch === '`' && !inSingleQuote && !inDoubleQuote) {
      inBacktick = !inBacktick;
    } else if (ch === '?' && !inSingleQuote && !inDoubleQuote && !inBacktick) {
      count++;
    }
  }

  return count;
}

function cleanIdentifier(id) {
  if (!id) return '';
  return id.replace(/[`"']/g, '').trim();
}

function extractTableName(sql) {
  const match = sql.match(/(?:from|into|update|join|table)\s+((?:`[^`]+`|[\w.]+))/i);
  if (!match) return '__default__';
  const parts = match[1].split('.');
  return cleanIdentifier(parts[parts.length - 1]);
}

export function createMockDb() {
  const calls = [];
  const tables = new Map();

  function getTableData(name) {
    const cleanName = cleanIdentifier(name);
    if (!tables.has(cleanName)) {
      tables.set(cleanName, { rows: [], autoIncrement: 1 });
    }
    return tables.get(cleanName);
  }

  const mockTable = (tableName) => {
    const builder = {
      _table: tableName,
      _calls: calls,
      _lastSql: null,
      _lastParams: null,
      _queryResult: null,
      _insertResult: null,

      seed(name, rows) {
        const table = getTableData(name);
        rows.forEach(r => {
          const row = { ...r };
          if (!row.id) {
            row.id = table.autoIncrement++;
          } else if (typeof row.id === 'number' && row.id >= table.autoIncrement) {
            table.autoIncrement = row.id + 1;
          }
          table.rows.push(row);
        });
        return builder;
      },

      getTableRows(name) {
        return getTableData(name).rows;
      },

      async query(sql, params = []) {
        calls.push({ method: 'query', sql, params });
        builder._lastSql = sql;
        builder._lastParams = params;

        const expectedPlaceholders = countPlaceholders(sql);
        if (expectedPlaceholders !== params.length) {
          throw new Error(
            `sql parameter mismatch (expected ${expectedPlaceholders} params for placeholders, received ${params.length})`
          );
        }

        if (builder._queryResult !== null) {
          return builder._queryResult;
        }

        const trimmed = sql.trim();
        const upper = trimmed.toUpperCase();

        if (upper.startsWith('INSERT')) {
          return handleInsert(sql, params);
        }
        if (upper.startsWith('UPDATE')) {
          return handleUpdate(sql, params);
        }
        if (upper.startsWith('DELETE')) {
          return handleDelete(sql, params);
        }
        if (upper.startsWith('SELECT')) {
          return handleSelect(sql, params);
        }

        throw new Error(`unrecognized sql statement in mock db: ${sql}`);
      },

      async insert(table, data) {
        calls.push({ method: 'insert', table, data });
        if (builder._insertResult !== null) {
          return builder._insertResult;
        }
        const targetTable = getTableData(table || tableName);
        const row = { ...data };
        if (!row.id) {
          row.id = targetTable.autoIncrement++;
        }
        targetTable.rows.push(row);
        return { insertId: row.id, affectedRows: 1 };
      },

      async ensureTableExists(table) {
        const target = table || tableName;
        calls.push({ method: 'ensureTableExists', table: target });
        getTableData(target);
      },

      table(name) {
        return mockTable(name);
      },

      cfg: { name: 'test_db' }
    };

    function parseWhereConditions(whereSql, params) {
      if (!whereSql || !whereSql.trim()) return () => true;

      const conditions = [];
      let paramIdx = 0;
      const parts = whereSql.split(/\s+AND\s+/i);

      for (const part of parts) {
        const trimmed = part.trim();
        if (!trimmed) continue;

        const isNullMatch = trimmed.match(/^((?:`[^`]+`|[\w.]+))\s+IS\s+NULL$/i);
        if (isNullMatch) {
          const col = cleanIdentifier(isNullMatch[1].split('.').pop());
          conditions.push(row => row[col] === null || row[col] === undefined);
          continue;
        }

        const isNotNullMatch = trimmed.match(/^((?:`[^`]+`|[\w.]+))\s+IS\s+NOT\s+NULL$/i);
        if (isNotNullMatch) {
          const col = cleanIdentifier(isNotNullMatch[1].split('.').pop());
          conditions.push(row => row[col] !== null && row[col] !== undefined);
          continue;
        }

        const inMatch = trimmed.match(/^((?:`[^`]+`|[\w.]+))\s+IN\s*\(([^)]+)\)$/i);
        if (inMatch) {
          const col = cleanIdentifier(inMatch[1].split('.').pop());
          const inPlaceholders = inMatch[2].split(',').map(s => s.trim());
          const inVals = [];
          for (const item of inPlaceholders) {
            if (item === '?') {
              inVals.push(params[paramIdx++]);
            } else {
              inVals.push(cleanIdentifier(item));
            }
          }
          conditions.push(row => inVals.some(v => String(row[col]) === String(v)));
          continue;
        }

        const opMatch = trimmed.match(/^((?:`[^`]+`|[\w.]+))\s*(=|!=|<>|<=|>=|<|>)\s*(\?|'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?)$/i);
        if (opMatch) {
          const col = cleanIdentifier(opMatch[1].split('.').pop());
          const op = opMatch[2] === '<>' ? '!=' : opMatch[2];
          const valToken = opMatch[3];
          const val = valToken === '?' ? params[paramIdx++] : cleanIdentifier(valToken);

          conditions.push(row => {
            const rowVal = row[col];
            if (op === '=') return String(rowVal) === String(val);
            if (op === '!=') return String(rowVal) !== String(val);
            if (op === '<') return Number(rowVal) < Number(val);
            if (op === '<=') return Number(rowVal) <= Number(val);
            if (op === '>') return Number(rowVal) > Number(val);
            if (op === '>=') return Number(rowVal) >= Number(val);
            return false;
          });
          continue;
        }

        throw new Error(`unrecognized where condition in mock db: ${trimmed}`);
      }

      if (conditions.length === 0) {
        throw new Error(`unrecognized where condition in mock db: ${whereSql}`);
      }

      return row => conditions.every(c => c(row));
    }

    function parseOrderLimit(sql) {
      const isClauseToken = (token) => token === '?' || /^-?\d+$/.test(token) || /^\d+,\d+$/.test(token);
      let limit = null;
      let offset = 0;
      for (const m of sql.matchAll(/\bLIMIT\s+([^\s;]+)/gi)) {
        const token = m[1].replace(/;$/, '');
        if (!isClauseToken(token)) continue;
        if (token === '?') throw new Error(`unrecognized limit in mock db: ${token}`);
        if (/^\d+,\d+$/.test(token)) {
          const [commaOffset, commaLimit] = token.split(',').map(Number);
          offset = commaOffset;
          limit = commaLimit;
        } else if (!/^-\d+$/.test(token)) {
          limit = Number(token);
        }
        break;
      }
      for (const m of sql.matchAll(/\bOFFSET\s+([^\s;]+)/gi)) {
        const token = m[1].replace(/;$/, '');
        if (!isClauseToken(token)) continue;
        if (token === '?') throw new Error(`unrecognized offset in mock db: ${token}`);
        if (/^-?\d+$/.test(token)) offset = Math.max(0, Number(token));
        break;
      }
      const orderMatch = sql.match(/\s+ORDER\s+BY\s+(.+?)(?:\s+LIMIT\s+|\s+OFFSET\s+|\s*$)/i);
      const orders = [];
      if (orderMatch) {
        for (const part of orderMatch[1].split(',')) {
          const m = part.trim().match(/^((?:`[^`]+`|[\w.]+))(?:\s+(ASC|DESC))?$/i);
          if (!m) throw new Error(`unrecognized order by in mock db: ${part.trim()}`);
          orders.push({ col: cleanIdentifier(m[1].split('.').pop()), desc: (m[2] || 'ASC').toUpperCase() === 'DESC' });
        }
      }
      return { orders, limit, offset };
    }

    function applyOrderLimit(rows, sql) {
      const { orders, limit, offset } = parseOrderLimit(sql);
      let out = rows;
      if (orders.length > 0) {
        out = [...out].sort((a, b) => {
          for (const order of orders) {
            const av = a[order.col];
            const bv = b[order.col];
            if (av === bv) continue;
            const cmp = av < bv ? -1 : 1;
            return order.desc ? -cmp : cmp;
          }
          return 0;
        });
      }
      if (limit !== null || offset > 0) {
        out = out.slice(offset, limit === null ? undefined : offset + limit);
      }
      return out;
    }

    function handleInsert(sql, params) {
      const table = getTableData(extractTableName(sql));
      const colMatch = sql.match(/\(([^)]+)\)\s*values/i);
      if (!colMatch) {
        throw new Error(`unrecognized insert in mock db: ${sql}`);
      }
      const cols = colMatch[1].split(',').map(c => cleanIdentifier(c));
      const valuesIndex = sql.search(/\bVALUES\b/i);
      const valuesClause = sql.slice(valuesIndex).split(/\bRETURNING\b|\bON\s+CONFLICT\b/i)[0];
      const groups = [...valuesClause.matchAll(/\(([^)]*)\)/g)].map(m => m[1].split(',').map(token => token.trim()));
      if (groups.length === 0) {
        throw new Error(`unrecognized insert values in mock db: ${sql}`);
      }
      for (const tokens of groups) {
        if (tokens.length !== cols.length || tokens.some(token => token !== '?')) {
          throw new Error(`unrecognized insert values in mock db: ${sql}`);
        }
      }
      let paramIdx = 0;
      let firstId = null;
      for (const tokens of groups) {
        const row = {};
        cols.forEach((col, idx) => {
          row[col] = params[paramIdx + idx];
        });
        paramIdx += tokens.length;
        if (!row.id) {
          row.id = table.autoIncrement++;
        } else if (typeof row.id === 'number' && row.id >= table.autoIncrement) {
          table.autoIncrement = row.id + 1;
        }
        if (firstId === null) firstId = row.id;
        table.rows.push(row);
      }
      return { insertId: firstId, affectedRows: groups.length };
    }

    function handleUpdate(sql, params) {
      const table = getTableData(extractTableName(sql));
      const setMatch = sql.match(/\s+SET\s+(.+?)(?:\s+WHERE|\s+ORDER\s+BY|\s+LIMIT|\s*$)/i);
      const whereMatch = sql.match(/\s+WHERE\s+(.+?)(?:\s+ORDER\s+BY|\s+LIMIT|\s+OFFSET|\s*$)/i);
      if (!setMatch) {
        throw new Error(`unrecognized update in mock db: ${sql}`);
      }

      const updates = {};
      let paramIdx = 0;

      for (const part of setMatch[1].split(',')) {
        const eqMatch = part.trim().match(/^((?:`[^`]+`|[\w.]+))\s*=\s*(\?|'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?|NULL)$/i);
        if (!eqMatch) {
          throw new Error(`unrecognized set clause in mock db: ${part.trim()}`);
        }
        const col = cleanIdentifier(eqMatch[1].split('.').pop());
        const valToken = eqMatch[2].trim();
        if (valToken === '?') {
          updates[col] = params[paramIdx++];
        } else if (/^NULL$/i.test(valToken)) {
          updates[col] = null;
        } else {
          updates[col] = cleanIdentifier(valToken);
        }
      }

      const whereParams = params.slice(paramIdx);
      const filter = whereMatch ? parseWhereConditions(whereMatch[1], whereParams) : () => true;
      const matched = applyOrderLimit(table.rows.filter(filter), sql);

      for (const row of matched) {
        Object.assign(row, updates);
      }
      return { affectedRows: matched.length, changedRows: matched.length };
    }

    function handleDelete(sql, params) {
      const table = getTableData(extractTableName(sql));
      const whereMatch = sql.match(/\s+WHERE\s+(.+?)(?:\s+ORDER\s+BY|\s+LIMIT|\s+OFFSET|\s*$)/i);
      if (!whereMatch) {
        const matched = applyOrderLimit(table.rows, sql);
        const doomed = new Set(matched);
        table.rows = table.rows.filter(row => !doomed.has(row));
        return { affectedRows: matched.length };
      }

      const filter = parseWhereConditions(whereMatch[1], params);
      const matched = applyOrderLimit(table.rows.filter(filter), sql);
      const doomed = new Set(matched);
      table.rows = table.rows.filter(row => !doomed.has(row));
      return { affectedRows: matched.length };
    }

    function handleSelect(sql, params) {
      const upper = sql.toUpperCase();
      if (/\bJOIN\b/.test(upper) || /\bGROUP\s+BY\b/.test(upper) || /\bHAVING\b/.test(upper) || /\bUNION\b/.test(upper)) {
        throw new Error(`unrecognized select in mock db: ${sql}`);
      }
      const targetTable = extractTableName(sql);
      const table = getTableData(targetTable);

      let rows = [...table.rows];
      const whereMatch = sql.match(/\s+WHERE\s+(.+?)(?:\s+ORDER\s+BY|\s+LIMIT|\s+OFFSET|\s*$)/i);
      if (whereMatch) {
        const filter = parseWhereConditions(whereMatch[1], params);
        rows = rows.filter(filter);
      }

      if (upper.includes('COUNT(')) {
        return [{ count: rows.length, 'count(*)': rows.length, 'COUNT(*)': rows.length }];
      }
      if (/\b(SUM|AVG|MIN|MAX)\s*\(/.test(upper)) {
        throw new Error(`unrecognized select in mock db: ${sql}`);
      }

      return applyOrderLimit(rows, sql);
    }

    builder.query = builder.query.bind(builder);
    builder.insert = builder.insert.bind(builder);
    builder.ensureTableExists = builder.ensureTableExists.bind(builder);
    builder.table = builder.table.bind(builder);
    builder.seed = builder.seed.bind(builder);
    builder.getTableRows = builder.getTableRows.bind(builder);

    return builder;
  };

  const db = mockTable('__root__');
  db.calls = calls;
  return db;
}

export function createMockReq(overrides = {}) {
  const sessionData = {};
  const urlPath = overrides.path || overrides.url || '/';

  class MockReq extends EventEmitter {
    constructor() {
      super();
      this.method = 'GET';
      this.path = urlPath;
      this.url = urlPath;
      this.originalUrl = urlPath;
      this.headers = {};
      this.body = {};
      this.query = {};
      this.params = {};
      this.cookies = {};
      this.locale = 'en';
      this.flash = null;
      this.previousUrl = null;
      this.routeName = null;
      this.user = null;
      this._req = { socket: { remoteAddress: '127.0.0.1' } };
      this.session = {
        get: async (key, fallback) => key ? (sessionData[key] ?? fallback ?? null) : sessionData,
        set: async (key, value) => { if (typeof key === 'object' && key !== null) Object.assign(sessionData, key); else sessionData[key] = value; },
        put: async (key, value) => { if (typeof key === 'object' && key !== null) Object.assign(sessionData, key); else sessionData[key] = value; },
        forget: async (key) => { if (key) delete sessionData[key]; else Object.keys(sessionData).forEach(k => delete sessionData[k]); },
        flash: async (key, value) => { sessionData['_flash'] = { [key]: value }; },
        permanent: async (data) => { Object.assign(sessionData, data); },
        regenerate: async (preserveData = true) => { if (!preserveData) Object.keys(sessionData).forEach(k => delete sessionData[k]); }
      };
      Object.assign(this, overrides);
    }

    async csrfToken() {
      return 'test-csrf-token';
    }

    async _ensureBodyParsed() {}
  }

  return new MockReq();
}

function createCaseInsensitiveHeaders(initial = {}) {
  const raw = {};
  const handler = {
    get(target, prop) {
      if (typeof prop !== 'string') return target[prop];
      if (prop in target) return target[prop];
      const lower = prop.toLowerCase();
      for (const k of Object.keys(target)) {
        if (k.toLowerCase() === lower) return target[k];
      }
      return undefined;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    }
  };
  return new Proxy(Object.assign(raw, initial), handler);
}

export function createMockRes() {
  class MockRes extends EventEmitter {
    constructor() {
      super();
      this.state = {
        statusCode: 200,
        headers: createCaseInsensitiveHeaders(),
        body: null,
        rendered: null,
        redirectUrl: null,
        aborted: false,
        writableEnded: false,
        headersSent: false,
        backpressure: false,
        chunks: [],
        calls: []
      };
    }

    get _state() { return this.state; }
    get writableEnded() { return this.state.writableEnded; }
    get headersSent() { return this.state.headersSent; }
    get statusCode() { return this.state.statusCode; }
    set statusCode(code) { this.state.statusCode = code; }
    get _headers() { return this.state.headers; }
    get _body() { return this.state.body; }
    get _chunks() { return this.state.chunks; }

    setBackpressure(val) {
      this.state.backpressure = Boolean(val);
      if (!this.state.backpressure) {
        this.emit('drain');
      }
    }

    setHeader(k, v) {
      this.state.headers[k] = v;
      this.state.calls.push({ method: 'setHeader', args: [k, v] });
      return this;
    }

    getHeader(k) {
      return this.state.headers[k];
    }

    writeHead(code, headers = {}) {
      this.state.statusCode = code;
      this.state.headersSent = true;
      Object.entries(headers).forEach(([k, v]) => {
        this.state.headers[k] = v;
      });
      this.state.calls.push({ method: 'writeHead', args: [code, headers] });
      return this;
    }

    write(chunk) {
      this.state.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      this.state.calls.push({ method: 'write', args: [chunk] });
      return !this.state.backpressure;
    }

    end(data) {
      if (data) {
        this.state.chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
      }
      if (this.state.chunks.length > 0) {
        this.state.body = Buffer.concat(this.state.chunks).toString();
      }
      this.state.writableEnded = true;
      this.state.calls.push({ method: 'end', args: [data] });
      this.emit('finish');
      return this;
    }

    status(code) {
      this.state.statusCode = code;
      this.state.calls.push({ method: 'status', args: [code] });
      return this;
    }

    send(data) {
      this.state.body = data;
      this.state.writableEnded = true;
      this.state.calls.push({ method: 'send', args: [data] });
      return this;
    }

    json(data) {
      const serialized = JSON.stringify(data);
      this.state.headers['Content-Type'] = 'application/json';
      this.state.body = serialized;
      if (serialized !== undefined) {
        this.state.chunks.push(Buffer.from(serialized));
      }
      this.state.writableEnded = true;
      this.state.calls.push({ method: 'json', args: [data] });
      return this;
    }

    render(view, data) {
      this.state.rendered = { view, data };
      this.state.calls.push({ method: 'render', args: [view, data] });
      return this;
    }

    redirect(url, code) {
      this.state.redirectUrl = url;
      this.state.headers['Location'] = url;
      this.state.statusCode = code || 302;
      this.state.writableEnded = true;
      this.state.calls.push({ method: 'redirect', args: [url, code] });
      return this;
    }

    abort(code, message = null) {
      this.state.aborted = true;
      this.state.statusCode = code;
      if (message !== null && message !== undefined) {
        this.state.body = { error: message };
      }
      this.state.writableEnded = true;
      this.state.calls.push({ method: 'abort', args: [code, message] });
      return this;
    }

    set(key, value) {
      this.state.headers[key] = value;
      this.state.calls.push({ method: 'set', args: [key, value] });
      return this;
    }

    withData(extraData) {
      if (!this._renderData) this._renderData = {};
      Object.assign(this._renderData, extraData);
      return this;
    }
  }

  return new MockRes();
}

export function createTestApp(overrides = {}) {
  const base = overrides.basePath || process.cwd();
  const env = overrides.env || 'local';
  const logger = overrides.logger || {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    route: () => {}
  };
  return {
    basePath: base,
    env,
    logger,
    viewsPath: overrides.viewsPath || path.join(base, 'views'),
    publicPath: overrides.publicPath || path.join(base, 'public'),
    sessionDriver: overrides.sessionDriver || 'memory',
    sessionCookieName: overrides.sessionCookieName || 'sid',
    db: overrides.db || null,
    registerCleanup: () => {},
    ...overrides
  };
}