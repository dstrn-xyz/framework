/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import MySqlGrammar from './MySqlGrammar.js';
import PostgreSqlGrammar from './PostgreSqlGrammar.js';
import SqliteGrammar from './SqliteGrammar.js';
import MySqlDriver from './MySqlDriver.js';
import PostgreSqlDriver from './PostgreSqlDriver.js';
import SqliteDriver from './SqliteDriver.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

/**
 * create a grammar instance for specified driver name
 * @param {string} [driverName='mysql'] - database driver name
 * @returns {MySqlGrammar|PostgreSqlGrammar|SqliteGrammar} grammar instance
 */
export function createGrammar(driverName = 'mysql') {
  const normalized = String(driverName).toLowerCase();
  if (normalized === 'mysql') return new MySqlGrammar();
  if (normalized === 'pgsql') return new PostgreSqlGrammar();
  if (normalized === 'sqlite') return new SqliteGrammar();

  throw new DiagnosticError(`unsupported database driver "${driverName}"`, {
    for: 'database.driver',
    received: driverName,
    expected: 'mysql, pgsql, or sqlite',
    tip: 'set DB_DRIVER=mysql, DB_DRIVER=pgsql, or DB_DRIVER=sqlite in .env'
  });
}

/**
 * create a database driver instance
 * @param {string} [driverName='mysql'] - driver name
 * @param {object} [config={}] - database connection options
 * @param {object} [grammar=null] - grammar instance
 * @returns {MySqlDriver|PostgreSqlDriver|SqliteDriver} driver instance
 */
export function createDriver(driverName = 'mysql', config = {}, grammar = null) {
  const normalized = String(driverName).toLowerCase();
  const g = grammar || createGrammar(normalized);

  if (normalized === 'mysql') return new MySqlDriver(config, g);
  if (normalized === 'pgsql') return new PostgreSqlDriver(config, g);
  if (normalized === 'sqlite') return new SqliteDriver(config, g);

  throw new DiagnosticError(`unsupported database driver "${driverName}"`, {
    for: 'database.driver',
    received: driverName,
    expected: 'mysql, pgsql, or sqlite',
    tip: 'set DB_DRIVER=mysql, DB_DRIVER=pgsql, or DB_DRIVER=sqlite in .env'
  });
}

export {
  MySqlGrammar,
  PostgreSqlGrammar,
  SqliteGrammar,
  MySqlDriver,
  PostgreSqlDriver,
  SqliteDriver
};