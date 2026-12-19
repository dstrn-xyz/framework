/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { sanitizeTable } from './SqlHelpers.js';

export default class SchemaDumper {
  static #escapeSqlString(val) {
    return String(val).replace(/'/g, "''");
  }

  static #formatPgColumnDef(col) {
    let typeSql = col.data_type;
    if (col.data_type === 'character varying' && col.character_maximum_length) {
      typeSql = `varchar(${col.character_maximum_length})`;
    } else if (col.data_type === 'numeric' && col.numeric_precision) {
      typeSql = col.numeric_scale
        ? `numeric(${col.numeric_precision}, ${col.numeric_scale})`
        : `numeric(${col.numeric_precision})`;
    } else if (col.data_type === 'USER-DEFINED' && col.udt_name) {
      typeSql = col.udt_name;
    }

    const parts = [`"${col.column_name}"`, typeSql];
    if (col.is_generated === 'YES' && col.generation_expression) {
      parts.push(`GENERATED ALWAYS AS (${col.generation_expression}) STORED`);
    } else if (col.is_identity === 'YES') {
      parts.push(`GENERATED ${col.identity_generation || 'BY DEFAULT'} AS IDENTITY`);
    } else if (col.column_default !== null && col.column_default !== undefined) {
      parts.push(`DEFAULT ${col.column_default}`);
    }
    if (col.is_nullable === 'NO') {
      parts.push('NOT NULL');
    }
    return parts.join(' ');
  }

  static #migrationsTableDdl(driverName) {
    if (driverName === 'mysql') {
      return 'CREATE TABLE IF NOT EXISTS `migrations` (`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY, `name` varchar(255) NOT NULL UNIQUE, `batch` int, `migrated_at` datetime DEFAULT CURRENT_TIMESTAMP);';
    }
    if (driverName === 'pgsql') {
      return 'CREATE TABLE IF NOT EXISTS "migrations" ("id" serial PRIMARY KEY, "name" varchar(255) NOT NULL UNIQUE, "batch" integer, "migrated_at" timestamp DEFAULT CURRENT_TIMESTAMP);';
    }
    return 'CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, batch INTEGER, migrated_at DATETIME DEFAULT CURRENT_TIMESTAMP);';
  }

  static async #readMigrationRows(db) {
    try {
      const rows = await db.query('SELECT name, batch FROM migrations ORDER BY id ASC');
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      // only a missing migrations table is an expected empty result everything else must surface instead of silently dropping records
      let current = err;
      while (current) {
        const message = String(current.message || current);
        const code = current.code;
        if (code === '42P01' || code === 'ER_NO_SUCH_TABLE' || /no such table[:\s].*migrations|relation "migrations" does not exist|table 'migrations' doesn't exist|table "migrations" does not exist/i.test(message)) {
          return [];
        }
        current = current.cause;
      }
      throw err;
    }
  }

  static async #dumpSqlite(db) {
    const rows = await db.query(
      "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name != 'migrations' ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'trigger' THEN 3 WHEN 'view' THEN 4 ELSE 5 END, name ASC"
    );
    return (rows || []).map((row) => {
      const sql = String(row.sql || '').trim();
      return sql.endsWith(';') ? sql : `${sql};`;
    });
  }

  static async #dumpMysql(db) {
    const tables = await db.query('SHOW FULL TABLES');
    const statements = ['SET FOREIGN_KEY_CHECKS = 0;'];
    const views = [];

    for (const row of tables || []) {
      const [name, type] = Object.values(row);
      if (!name || name === 'migrations') continue;
      const cleanName = sanitizeTable(name);
      const isView = String(type || '').toUpperCase() === 'VIEW';
      const showSql = isView ? `SHOW CREATE VIEW \`${cleanName}\`` : `SHOW CREATE TABLE \`${cleanName}\``;
      const res = await db.query(showSql);
      const defRow = res?.[0];
      const ddl = defRow?.['Create Table'] || defRow?.['Create View'];
      if (ddl) {
        const trimmed = String(ddl).trim();
        const stmt = trimmed.endsWith(';') ? trimmed : `${trimmed};`;
        if (isView) {
          views.push(stmt);
        } else {
          statements.push(stmt);
        }
      }
    }

    statements.push(...views);
    statements.push('SET FOREIGN_KEY_CHECKS = 1;');
    return statements;
  }

  static async #dumpPostgres(db) {
    const statements = [];
    const seqs = await db.query(
      "SELECT c.relname AS seqname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'S' AND n.nspname = current_schema() ORDER BY c.relname ASC"
    );
    for (const s of seqs || []) {
      const seqName = sanitizeTable(s.seqname);
      statements.push(`CREATE SEQUENCE IF NOT EXISTS "${seqName}";`);
    }

    const tables = await db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename != 'migrations' ORDER BY tablename ASC"
    );

    const createStatements = [];
    const foreignKeyStatements = [];
    const indexStatements = [];
    for (const row of tables || []) {
      const tableName = sanitizeTable(row.tablename);
      const tableStatements = await SchemaDumper.#dumpPostgresTable(db, tableName);
      createStatements.push(...tableStatements.create);
      foreignKeyStatements.push(...tableStatements.foreignKeys);
      indexStatements.push(...tableStatements.indexes);
    }
    statements.push(...createStatements, ...foreignKeyStatements, ...indexStatements);

    const views = await db.query(
      'SELECT viewname, definition FROM pg_views WHERE schemaname = current_schema() ORDER BY viewname ASC'
    );
    for (const v of views || []) {
      const viewName = sanitizeTable(v.viewname);
      const def = String(v.definition || '').trim().replace(/;+$/, '');
      if (def) {
        statements.push(`CREATE OR REPLACE VIEW "${viewName}" AS ${def};`);
      }
    }

    return statements;
  }

  static async #dumpPostgresTable(db, tableName) {
    const create = [];
    const indexesOut = [];
    const cols = await db.query(
      'SELECT column_name, data_type, udt_name, character_maximum_length, numeric_precision, numeric_scale, is_nullable, column_default, is_identity, identity_generation, is_generated, generation_expression FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position ASC',
      [tableName]
    );
    const constraints = await db.query(
      'SELECT con.conname, con.contype, pg_get_constraintdef(con.oid) AS condef FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace WHERE nsp.nspname = current_schema() AND rel.relname = ? ORDER BY con.contype ASC, con.conname ASC',
      [tableName]
    );

    const defs = (cols || []).map(SchemaDumper.#formatPgColumnDef);
    const deferredFk = [];
    for (const c of constraints || []) {
      if (c.contype === 'f') {
        deferredFk.push(`ALTER TABLE "${tableName}" ADD CONSTRAINT "${c.conname}" ${c.condef};`);
      } else if (c.condef) {
        defs.push(`CONSTRAINT "${c.conname}" ${c.condef}`);
      }
    }

    if (defs.length > 0) {
      create.push(`CREATE TABLE "${tableName}" (\n  ${defs.join(',\n  ')}\n);`);
    }

    const indexes = await db.query(
      'SELECT c.relname AS indexname, pg_get_indexdef(c.oid) AS indexdef FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE t.relname = ? AND n.nspname = current_schema() AND NOT i.indisprimary AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = c.oid) ORDER BY c.relname ASC',
      [tableName]
    );
    for (const idx of indexes || []) {
      const def = String(idx.indexdef || '').trim();
      if (def) indexesOut.push(def.endsWith(';') ? def : `${def};`);
    }

    return { create, foreignKeys: deferredFk, indexes: indexesOut };
  }
  static defaultSchemaPath(basePath, driverName = 'sqlite') {
    const cleanDriver = String(driverName || 'sqlite').toLowerCase();
    return path.join(basePath, 'database', 'schema', `${cleanDriver}-schema.sql`);
  }

  static resolveSchemaPath(projectRoot, driverName = 'sqlite', cliPath = null) {
    if (typeof cliPath === 'string' && cliPath.trim()) {
      return path.resolve(projectRoot, cliPath.trim());
    }
    const configured = Config.get('database.schema_path') || Config.get('database.schemaPath');
    if (configured) {
      return path.resolve(projectRoot, configured);
    }
    return SchemaDumper.defaultSchemaPath(projectRoot, driverName);
  }

  static async dump(db, migrationRows = null) {
    if (!db) {
      throw new DiagnosticError('database connection required to dump schema', {
        for: 'SchemaDumper.dump',
        received: 'null',
        expected: 'initialized Database instance'
      });
    }

    const driverName = String(db.driverName || 'sqlite').toLowerCase();
    const sections = [`-- dframework ${driverName} schema snapshot`];

    if (driverName === 'sqlite') {
      sections.push(...await SchemaDumper.#dumpSqlite(db));
    } else if (driverName === 'mysql') {
      sections.push(...await SchemaDumper.#dumpMysql(db));
    } else if (driverName === 'pgsql') {
      sections.push(...await SchemaDumper.#dumpPostgres(db));
    } else {
      throw new DiagnosticError(`unsupported database driver "${driverName}" for schema dump`, {
        for: 'database.driver',
        received: driverName,
        expected: 'sqlite, mysql, or pgsql'
      });
    }

    const rows = Array.isArray(migrationRows) ? migrationRows : await SchemaDumper.#readMigrationRows(db);
    if (rows.length > 0) {
      sections.push('-- recorded migrations');
      sections.push(SchemaDumper.#migrationsTableDdl(driverName));
      for (const row of rows) {
        const name = SchemaDumper.#escapeSqlString(row.name);
        const batch = Number(row.batch) || 1;
        sections.push(`INSERT INTO migrations (name, batch) VALUES ('${name}', ${batch});`);
      }
    }

    return sections.join('\n\n') + '\n';
  }

  static splitStatements(sql) {
    const statements = [];
    let current = '';
    let inSingle = false;
    let inDouble = false;
    let inBacktick = false;
    let inLineComment = false;
    let inBlockComment = false;
    let blockDepth = 0;
    const len = sql.length;

    for (let i = 0; i < len; i++) {
      const ch = sql[i];
      const next = sql[i + 1];

      if (inLineComment) {
        if (ch === '\n') inLineComment = false;
        continue;
      }
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          i += 1;
        }
        continue;
      }
      if (inSingle) {
        current += ch;
        if (ch === '\\' && next) {
          current += next;
          i += 1;
        } else if (ch === "'" && next === "'") {
          current += next;
          i += 1;
        } else if (ch === "'") {
          inSingle = false;
        }
        continue;
      }
      if (inDouble) {
        current += ch;
        if (ch === '\\' && next) {
          current += next;
          i += 1;
        } else if (ch === '"' && next === '"') {
          current += next;
          i += 1;
        } else if (ch === '"') {
          inDouble = false;
        }
        continue;
      }
      if (inBacktick) {
        current += ch;
        if (ch === '`') inBacktick = false;
        continue;
      }

      if (ch === '-' && next === '-') {
        inLineComment = true;
        i += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i += 1;
        continue;
      }

      const isWordBoundaryBefore = i === 0 || !/[a-zA-Z0-9_]/.test(sql[i - 1]);
      if (isWordBoundaryBefore && (sql.slice(i, i + 4).toUpperCase() === 'CASE' && !/[a-zA-Z0-9_]/.test(sql[i + 4] || ''))) {
        blockDepth += 1;
      } else if (isWordBoundaryBefore && sql.slice(i, i + 5).toUpperCase() === 'BEGIN' && !/[a-zA-Z0-9_]/.test(sql[i + 5] || '')) {
        const isTx = /^BEGIN(\s+(TRANSACTION|WORK|DEFERRED|IMMEDIATE|EXCLUSIVE))?\s*;/i.test(sql.slice(i));
        if (!isTx) blockDepth += 1;
      } else if (isWordBoundaryBefore && sql.slice(i, i + 3).toUpperCase() === 'END' && !/[a-zA-Z0-9_]/.test(sql[i + 3] || '')) {
        if (blockDepth > 0) blockDepth -= 1;
      }

      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === '`') inBacktick = true;
      else if (ch === ';') {
        if (blockDepth > 0) {
          current += ch;
          continue;
        }
        const trimmed = current.trim();
        if (trimmed) statements.push(trimmed);
        current = '';
        continue;
      }

      current += ch;
    }

    const tail = current.trim();
    if (tail) statements.push(tail);
    return statements;
  }

  static async load(db, schemaPath) {
    if (!fs.existsSync(schemaPath)) return 0;
    const sql = await fs.promises.readFile(schemaPath, 'utf8');
    const statements = this.splitStatements(sql);
    const execute = async () => {
      let count = 0;
      for (const stmt of statements) {
        if (/^BEGIN(\s+(TRANSACTION|WORK|DEFERRED|IMMEDIATE|EXCLUSIVE))?$/i.test(stmt)) continue;
        if (/^(COMMIT|END)(\s+(TRANSACTION|WORK))?$/i.test(stmt)) continue;
        await db.query(stmt);
        count++;
      }
      return count;
    };
    if (typeof db?.transaction === 'function') {
      return db.transaction(execute);
    }
    return execute();
  }
}
