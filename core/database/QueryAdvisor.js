/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import Hash from '../support/Hash.js';
import { projectBasePath } from '../support/BasePath.js';
import RequestContext from '../http/RequestContext.js';
import { sanitizeTable, groupIndexColumns } from './SqlHelpers.js';
import { normalizeSqlShape, extractTable, extractWhereColumns, extractOrderByColumns, isSelectQuery } from './SqlInspect.js';
import { getRequestCold } from '../http/RequestState.js';
import { isAppDebugEnabled } from '../support/AppState.js';
import { withQueryFlags } from './ModelState.js';

const MAX_TRACKED_SHAPES = 1000;
const MAX_TABLE_INDEX_CACHE = 500;
const MAX_RECOMMENDATIONS = 200;

export default class QueryAdvisor {
  static #analyzedShapes = new Set();
  static #tableIndexes = new Map();
  static #recommendations = new Map();

  static #trimToMax(collection, max) {
    while (collection.size > max) {
      const oldest = collection.keys().next().value;
      if (oldest === undefined) break;
      collection.delete(oldest);
    }
  }

  static #persistRecommendations() {
    const p = QueryAdvisor.getPersistPath();
    if (!p) return;
    try {
      const data = JSON.stringify(Array.from(QueryAdvisor.#recommendations.values()), null, 2);
      fs.promises.writeFile(p, data, 'utf8').catch(() => {});
    } catch {}
  }

  static #loadPersistedRecommendations() {
    const p = QueryAdvisor.getPersistPath();
    if (!p || !fs.existsSync(p)) return;
    try {
      const raw = fs.readFileSync(p, 'utf8');
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        for (const r of list) {
          if (r?.id && !QueryAdvisor.#recommendations.has(r.id)) {
            QueryAdvisor.#recommendations.set(r.id, r);
          }
        }
        QueryAdvisor.#trimToMax(QueryAdvisor.#recommendations, MAX_RECOMMENDATIONS);
      }
    } catch {}
  }

  static #attachExistingRecommendation(table) {
    const req = RequestContext.get();
    const debugState = req ? getRequestCold(req)?.debug : null;
    if (!debugState) return;
    for (const rec of QueryAdvisor.#recommendations.values()) {
      if (rec.table === table) {
        if (!debugState.advisor) debugState.advisor = [];
        if (!debugState.advisor.some(r => r.id === rec.id)) {
          debugState.advisor.push(rec);
        }
      }
    }
  }

  static async #getTableIndexes(db, table) {
    const tableKey = String(table).toLowerCase();
    const cached = QueryAdvisor.#tableIndexes.get(tableKey);
    if (cached) return cached;

    try {
      const getIndexes = typeof db?.getTableIndexes === 'function'
        ? db.getTableIndexes.bind(db)
        : (typeof db?.driver?.getTableIndexes === 'function' ? db.driver.getTableIndexes.bind(db.driver) : null);
      if (getIndexes) {
        const indexes = await getIndexes(table);
        const indexList = (indexes || []).map(idx => (idx.columns || []).map(c => c.toLowerCase()));
        QueryAdvisor.#tableIndexes.set(tableKey, indexList);
        QueryAdvisor.#trimToMax(QueryAdvisor.#tableIndexes, MAX_TABLE_INDEX_CACHE);
        return indexList;
      }

      let rawRows = null;
      const isMySql = db?.driverName === 'mysql' || !db?.driverName;
      if (isMySql) {
        const cleanTable = sanitizeTable(table);
        if (typeof db?.query === 'function') {
          const res = await db.query(`SHOW INDEX FROM \`${cleanTable}\``);
          rawRows = Array.isArray(res) ? (Array.isArray(res[0]) && res[0].length && !('Key_name' in res[0]) ? res[0] : res) : [];
        } else if (db?.pool?.execute) {
          const [r] = await db.pool.execute(`SHOW INDEX FROM \`${cleanTable}\``);
          rawRows = r;
        }
      }
      if (rawRows) {
        const indexList = groupIndexColumns(rawRows).map(idx => idx.columns);
        QueryAdvisor.#tableIndexes.set(tableKey, indexList);
        QueryAdvisor.#trimToMax(QueryAdvisor.#tableIndexes, MAX_TABLE_INDEX_CACHE);
        return indexList;
      }
      return [];
    } catch {
      return [];
    }
  }

  static async #evaluateExplain(db, table, sql, explainRows, shape) {
    const targetRow = explainRows.find(r => r.table?.toLowerCase() === table) || explainRows[0];
    if (!targetRow) return;

    const isFullScan = (targetRow.type === 'ALL' && (targetRow.rows === undefined || targetRow.rows > 5)) ||
      (typeof targetRow.detail === 'string' && (targetRow.detail.includes('SCAN TABLE') || targetRow.detail.startsWith('SCAN '))) ||
      (typeof targetRow['QUERY PLAN'] === 'string' && targetRow['QUERY PLAN'].includes('Seq Scan'));

    const isFilesort = typeof targetRow.Extra === 'string' && targetRow.Extra.includes('Using filesort');
    const isFilteredScan = targetRow.type === 'ref' && typeof targetRow.Extra === 'string' && targetRow.Extra.includes('Using where');
    if (!isFullScan && !isFilesort && !isFilteredScan) return;

    const whereCols = extractWhereColumns(sql);
    const orderCols = extractOrderByColumns(sql);
    const candidateCols = [...whereCols];
    for (const c of orderCols) {
      if (!candidateCols.includes(c)) candidateCols.push(c);
    }
    if (candidateCols.length === 0) return;
    if (isFilteredScan && candidateCols.length <= 1) return;

    const existingIndexes = await QueryAdvisor.#getTableIndexes(db, table);
    const isCovered = existingIndexes.some(idxCols => {
      if (idxCols.length < candidateCols.length) return false;
      return candidateCols.every((col, i) => idxCols[i] === col);
    });
    if (isCovered) return;

    const recCols = candidateCols.slice(0, 4);
    const indexName = `idx_${table}_${recCols.join('_')}`.slice(0, 64);
    const recId = Hash.cyrb53(`${table}:${recCols.join('_')}`);
    const reason = isFullScan
      ? `full table scan (${targetRow.rows || 0} rows scanned)`
      : (isFilesort
        ? `filesort on ${orderCols.join(', ') || 'unindexed columns'}`
        : `unindexed filter on ${whereCols.slice(1).join(', ')}`);

    const rec = {
      id: recId,
      table,
      columns: recCols,
      indexName,
      reason,
      rowsScanned: targetRow.rows || 0,
      sql: sql.trim(),
      shape,
      migrationCode: QueryAdvisor.generateMigrationCode({ table, columns: recCols, indexName }),
      migrationFileName: `${Date.now()}_add_idx_${table}_${recCols.join('_')}.js`
    };

    QueryAdvisor.#recommendations.set(recId, rec);
    QueryAdvisor.#trimToMax(QueryAdvisor.#recommendations, MAX_RECOMMENDATIONS);
    QueryAdvisor.#persistRecommendations();

    const req = RequestContext.get();
    const debugState = req ? getRequestCold(req)?.debug : null;
    if (debugState) {
      if (!debugState.advisor) debugState.advisor = [];
      if (!debugState.advisor.some(r => r.id === recId)) {
        debugState.advisor.push(rec);
      }
    }
  }
  /**
   * determine if query advisor is enabled
   * @param {object} app - application instance
   * @returns {boolean}
   */
  static isEnabled(app) {
    return Boolean(app && app.env === 'local' && isAppDebugEnabled(app));
  }

  /**
   * resolve storage path for advisor recommendations
   * @returns {string|null}
   */
  static getPersistPath() {
    const base = projectBasePath();
    const candidates = [
      path.join(base, 'storage', 'framework'),
      path.join(base, 'storage'),
      path.join(base, 'tmp')
    ];
    for (const dir of candidates) {
      if (fs.existsSync(dir)) return path.join(dir, 'advisor.json');
    }
    return null;
  }

  /**
   * get all index recommendations
   * @returns {Array<object>}
   */
  static getRecommendations() {
    QueryAdvisor.#loadPersistedRecommendations();
    return Array.from(QueryAdvisor.#recommendations.values());
  }

  /**
   * clear cached index metadata for a table or all tables
   * @param {string} [table] - table name
   */
  static clearTableCache(table) {
    if (table) QueryAdvisor.#tableIndexes.delete(table.toLowerCase());
    else QueryAdvisor.#tableIndexes.clear();
  }

  /**
   * clear all advisor state and persisted recommendations
   */
  static clear() {
    QueryAdvisor.#analyzedShapes.clear();
    QueryAdvisor.#tableIndexes.clear();
    QueryAdvisor.#recommendations.clear();
    const p = this.getPersistPath();
    if (p && fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch {}
    }
  }

  /**
   * generate migration stub for index recommendation
   * @param {object} rec - recommendation payload
   * @returns {string} migration code
   */
  static generateMigrationCode(rec) {
    const cols = rec.columns.map(c => `'${c}'`).join(', ');
    return `export async function up() {\n  await Schema.table('${rec.table}', (table) => {\n    table.index([${cols}], '${rec.indexName}');\n  });\n}\n\nexport async function down() {\n  await Schema.table('${rec.table}', (table) => {\n    table.dropIndex('${rec.indexName}');\n  });\n}\n`;
  }

  /**
   * analyze query execution plan and recommend missing indexes
   * @param {object} db - database connection instance
   * @param {string} sql - query string
   * @param {Array} [params=[]] - bound parameters
   * @param {bigint} [durationNs=0n] - query execution duration in nanoseconds
   */
  static analyze(db, sql, params = []) {
    if (/^\s*EXPLAIN\b/i.test(sql)) return;
    if (!isSelectQuery(sql)) return;
    if (/\b(?:information_schema|migrations)\b/i.test(sql)) return;

    const hasWhere = /\bWHERE\b/i.test(sql);
    const hasOrder = /\bORDER\s+BY\b/i.test(sql);
    const hasJoin = /\bJOIN\b/i.test(sql);
    if (!hasWhere && !hasOrder && !hasJoin) return;

    const table = extractTable(sql);
    if (!table) return;

    const shape = normalizeSqlShape(sql);
    const shapeKey = `${table}:${shape}`;
    if (QueryAdvisor.#analyzedShapes.has(shapeKey)) {
      QueryAdvisor.#attachExistingRecommendation(table);
      return;
    }
    QueryAdvisor.#analyzedShapes.add(shapeKey);
    QueryAdvisor.#trimToMax(QueryAdvisor.#analyzedShapes, MAX_TRACKED_SHAPES);

    setImmediate(async () => {
      try {
        let rows = [];
        try {
          const explainSql = db.grammar?.compileExplain ? db.grammar.compileExplain(sql) : `EXPLAIN ${sql}`;
          if (typeof db.query === 'function') {
            try {
              rows = await db.query(explainSql, params, withQueryFlags({ skipTrack: true }));
            } catch {
              rows = await db.query(`EXPLAIN ${sql}`, params, withQueryFlags({ skipTrack: true }));
            }
          } else if (db.pool?.execute) {
            try {
              const [r] = await db.pool.execute(explainSql, params);
              rows = r;
            } catch {
              const [r] = await db.pool.execute(`EXPLAIN ${sql}`, params);
              rows = r;
            }
          }
        } catch {}
        if (!rows || rows.length === 0) return;
        await QueryAdvisor.#evaluateExplain(db, table, sql, rows, shape);
      } catch {}
    });
  }
}