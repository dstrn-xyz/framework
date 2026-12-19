/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export function stripSqlComments(sql) {
  if (typeof sql !== 'string') return '';
  return sql.replace(/--[^\r\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
}

export function normalizeSqlShape(sql) {
  if (typeof sql !== 'string') return '';
  return sql
    .replace(/\s+/g, ' ')
    .replace(/'(?:[^'\\]|\\.)*'/g, '?')
    .replace(/\b\d+\b/g, '?')
    .replace(/IN\s*\([^\)]+\)/gi, 'IN (?)')
    .trim();
}

export function parseTableAlias(table) {
  const str = String(table).trim();
  const asMatch = str.match(/^(.+?)\s+(?:as\s+)?([a-zA-Z0-9_]+)$/i);
  const rawTable = asMatch ? asMatch[1].trim() : str;
  const alias = asMatch ? asMatch[2].trim() : null;
  const parts = rawTable.split('.');
  if (parts.length === 2) {
    const schema = parts[0].replace(/[^a-zA-Z0-9_]/g, '');
    const tbl = parts[1].replace(/[^a-zA-Z0-9_]/g, '');
    return { tableName: tbl, schema, alias };
  }
  const clean = rawTable.replace(/[^a-zA-Z0-9_]/g, '');
  return { tableName: clean, schema: null, alias };
}

export function isSelectQuery(sql) {
  if (typeof sql !== 'string') return false;
  return /^\s*\(?\s*(?:SELECT|VALUES|TABLE|SHOW|DESCRIBE|EXPLAIN|PRAGMA)\b/i.test(sql) || (/^\s*WITH\b/i.test(sql) && !/\b(?:UPDATE|DELETE|INSERT)\b/i.test(sql));
}

export function extractTable(sql) {
  if (typeof sql !== 'string') return null;
  const stripped = stripSqlComments(sql).replace(/'(?:[^'\\]|\\.)*'/g, "''");
  const m = stripped.match(/\b(?:FROM|INTO|UPDATE)\s+(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/i)
    || stripped.match(/\bDELETE\s+(?:(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1\s+)?FROM\s+(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\3/i);
  if (!m) return null;
  const tbl = m[4] || m[2];
  return tbl ? tbl.toLowerCase() : null;
}

export function extractTables(sql) {
  if (typeof sql !== 'string') return [];
  const tables = [];
  const stripped = stripSqlComments(sql).replace(/'(?:[^'\\]|\\.)*'/g, "''");
  const normalizedSql = stripped.replace(/\s+/g, ' ').toUpperCase();

  // conservative escalation: forms this extractor cannot enumerate safely invalidate every cached table
  if (/\bUNION\b/.test(normalizedSql)) return ['*'];
  if ((normalizedSql.match(/\bFROM\b/g) || []).length > 1) return ['*'];
  if (/\bINSERT\s+INTO\b[^;]*\bSELECT\b/.test(normalizedSql)) return ['*'];
  const fromSegment = normalizedSql.match(/\bFROM\s+(.+?)(?:\bWHERE\b|\bGROUP\s+BY\b|\bORDER\s+BY\b|\bLIMIT\b|\bJOIN\b|\)|;|$)/);
  if (fromSegment && fromSegment[1].includes(',')) return ['*'];

  if (/^\s*(?:SELECT|WITH)\b/i.test(stripped)) {
    const selectMatch = normalizedSql.match(/FROM\s+(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/);
    if (selectMatch && !tables.includes(selectMatch[2].toLowerCase())) {
      tables.push(selectMatch[2].toLowerCase());
    }
    const joinRegex = /(?:JOIN|INNER\s+JOIN|LEFT\s+JOIN|RIGHT\s+JOIN|CROSS\s+JOIN)\s+(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/gi;
    let jm;
    while ((jm = joinRegex.exec(normalizedSql)) !== null) {
      const tbl = jm[2].toLowerCase();
      if (!tables.includes(tbl)) tables.push(tbl);
    }
  }

  const insertMatch = normalizedSql.match(/INSERT\s+INTO\s+(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/);
  if (insertMatch && !tables.includes(insertMatch[2].toLowerCase())) {
    tables.push(insertMatch[2].toLowerCase());
  }

  const updateMatch = normalizedSql.match(/UPDATE\s+(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/);
  if (updateMatch && !tables.includes(updateMatch[2].toLowerCase())) {
    tables.push(updateMatch[2].toLowerCase());
  }

  const deleteMatch = normalizedSql.match(/DELETE\s+(?:(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1\s+)?FROM\s+(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\3/);
  if (deleteMatch) {
    const tbl = (deleteMatch[4] || deleteMatch[2]).toLowerCase();
    if (!tables.includes(tbl)) {
      tables.push(tbl);
    }
  }

  const truncateMatch = normalizedSql.match(/TRUNCATE\s+(?:TABLE\s+)?(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/);
  if (truncateMatch && !tables.includes(truncateMatch[2].toLowerCase())) {
    tables.push(truncateMatch[2].toLowerCase());
  }

  const replaceMatch = normalizedSql.match(/REPLACE\s+(?:INTO\s+)?(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/);
  if (replaceMatch && !tables.includes(replaceMatch[2].toLowerCase())) {
    tables.push(replaceMatch[2].toLowerCase());
  }

  const dropMatch = normalizedSql.match(/DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(.+)/);
  if (dropMatch) {
    const tableTokens = dropMatch[1].split(',');
    for (let i = 0; i < tableTokens.length; i++) {
      const tokenMatch = tableTokens[i].trim().match(/(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/);
      if (tokenMatch) {
        const tbl = tokenMatch[2].toLowerCase();
        if (!tables.includes(tbl)) tables.push(tbl);
      }
    }
  }

  const alterMatch = normalizedSql.match(/ALTER\s+TABLE\s+(?:[`"]?\w+[`"]?\.)?([`"]?)(\w+)\1/);
  if (alterMatch && !tables.includes(alterMatch[2].toLowerCase())) {
    tables.push(alterMatch[2].toLowerCase());
  }

  if (normalizedSql.includes('CALL ')) tables.push('*');

  if (tables.length === 0 && stripped.trim().length > 0 && !isSelectQuery(stripped) && !/^\s*SET\b/i.test(stripped)) {
    tables.push('*');
  }

  return tables;
}

export function normalizePrimaryKey(pk) {
  if (!pk) return [];
  if (Array.isArray(pk)) return pk.length > 0 ? pk : [];
  return [pk];
}

export function primaryKeyColumn(pk) {
  if (!pk) return null;
  if (Array.isArray(pk)) return pk[0] || null;
  return pk;
}

export function extractWhereColumns(sql) {
  if (typeof sql !== 'string') return [];
  const whereMatch = sql.match(/\bWHERE\s+(.+?)(?:\bORDER\s+BY|\bGROUP\s+BY|\bLIMIT\b|$)/is);
  if (!whereMatch) return [];
  const whereBody = whereMatch[1];
  const colRegex = /[`"]?(\w+)[`"]?\s*(?:=|<=|>=|<|>|\bIN\b|\bLIKE\b|\bBETWEEN\b)/gi;
  const cols = [];
  let m;
  while ((m = colRegex.exec(whereBody)) !== null) {
    const col = m[1].toLowerCase();
    if (!['and', 'or', 'not', 'select'].includes(col) && !cols.includes(col)) {
      cols.push(col);
    }
  }
  return cols;
}

export function extractOrderByColumns(sql) {
  if (typeof sql !== 'string') return [];
  const orderMatch = sql.match(/\bORDER\s+BY\s+([^;]+?)(?:\bLIMIT\b|$)/is);
  if (!orderMatch) return [];
  const parts = orderMatch[1].split(',');
  const cols = [];
  for (const p of parts) {
    const m = p.trim().match(/^(?:[`"]?\w+[`"]?\.)?[`"]?(\w+)[`"]?/);
    if (m) {
      const col = m[1].toLowerCase();
      if (!cols.includes(col)) cols.push(col);
    }
  }
  return cols;
}

export function extractInsertColumns(sql) {
  if (typeof sql !== 'string') return [];
  const match = sql.match(/\bINSERT\s+INTO\s+[^()]+\(([^)]+)\)/i);
  if (!match) return [];
  return match[1].split(',').map(s => s.trim().replace(/["`]/g, '').toLowerCase());
}

export function formatPrimaryKeyResult(cols) {
  if (!cols || cols.length === 0) return null;
  return cols.length === 1 ? cols[0] : cols;
}

export function hasReturningClause(sql) {
  if (typeof sql !== 'string') return false;
  const stripped = stripSqlComments(sql).replace(/'(?:''|\\'|[^'])*'/g, "''").replace(/"(?:""|\\"|[^"])*"/g, '""');
  return /\bRETURNING\b/i.test(stripped);
}

export function stripTablePrefix(col, table) {
  if (!col || typeof col !== 'string') return '';
  if (table && col.startsWith(`${table}.`)) {
    return col.slice(table.length + 1);
  }
  const dot = col.lastIndexOf('.');
  return dot >= 0 ? col.slice(dot + 1) : col;
}

export default {
  stripSqlComments,
  normalizeSqlShape,
  parseTableAlias,
  isSelectQuery,
  extractTable,
  extractTables,
  normalizePrimaryKey,
  primaryKeyColumn,
  extractWhereColumns,
  extractOrderByColumns,
  extractInsertColumns,
  formatPrimaryKeyResult,
  hasReturningClause,
  stripTablePrefix
};
