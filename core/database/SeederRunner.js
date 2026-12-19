/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'node:url';
import makeQueryBuilder from './QueryBuilder.js';
import Model from './Model.js';
import { makeTxDb, naturalSort, withGlobalTxContext, isCodeFile, stripCodeExtension } from '../support/InternalHelpers.js';
import { getModelDb, setModelDb, withRunLock } from './ModelState.js';
import Terminal from '../../console/Terminal.js';

class SkipSeederError extends Error {
  constructor() {
    super();
    this.name = 'SkipSeederError';
  }
}

export default class SeederRunner {
  static #matchTargetFiles(files, targetSeeder, seedsDir) {
    const cleanTarget = stripCodeExtension(targetSeeder.trim()).toLowerCase();
    const matched = files.filter(f => {
      const withoutExt = stripCodeExtension(f).toLowerCase();
      const withoutPrefix = withoutExt.replace(/^\d+_/, '');
      return withoutExt === cleanTarget || withoutPrefix === cleanTarget;
    });
    if (matched.length === 0) {
      throw new Error(`seeder "${targetSeeder}" not found in ${seedsDir}`);
    }
    return matched;
  }

  static async #runSubSeeder(files, name, seedsDir, txContext, executedFiles = null, stats = null, runnerState = null) {
    const subFiles = SeederRunner.#matchTargetFiles(files, name, seedsDir);
    for (const subFile of subFiles) {
      if (executedFiles?.has(subFile)) {
        continue;
      }
      if (executedFiles) {
        executedFiles.add(subFile);
      }
      const prevFile = runnerState?.currentFile;
      if (runnerState) {
        runnerState.currentFile = subFile;
      }
      const subPath = path.resolve(seedsDir, subFile);
      const subMod = await import(pathToFileURL(subPath).href + `?update=${Date.now()}`);
      const subRun = subMod.run || subMod.default || null;
      if (typeof subRun === 'function') {
        const startTime = process.hrtime.bigint();
        try {
          await subRun(txContext);
          const durationMs = Number(process.hrtime.bigint() - startTime) / 1e6;
          Terminal.item(subFile, 'ok', { durationMs });
          if (stats) stats.seededCount++;
        } catch (err) {
          if (err?.name !== 'SkipSeederError') {
            Terminal.item(subFile, 'error');
          }
          throw err;
        } finally {
          if (runnerState) {
            runnerState.currentFile = prevFile;
          }
        }
      } else {
        Terminal.item(subFile, 'skip', { tag: '[skipped: missing async run()]' });
        if (stats) stats.skippedCount++;
        if (runnerState) {
          runnerState.currentFile = prevFile;
        }
      }
    }
  }
  /**
   * run all available seeders or a targeted seeder
   * @param {string} seedsDir - absolute path to the seeders directory
   * @param {DB} db - database connection
   * @param {string|null} [targetSeeder=null] - optional seeder name to run
   * @returns {Promise<void>}
   */
  static async seed(seedsDir, db, targetSeeder = null) {
    return withRunLock(() => SeederRunner.#runSeed(seedsDir, db, targetSeeder));
  }

  static async #runSeed(seedsDir, db, targetSeeder = null) {
    const runStartTime = process.hrtime.bigint();
    try {
      await db.ensureDatabaseExists();

      if (!fs.existsSync(seedsDir)) {
        Terminal.completionError(`no seeders directory found: ${seedsDir}`);
        return;
      }
      const files = fs.readdirSync(seedsDir).filter(f => isCodeFile(f)).sort(naturalSort);
      if (files.length === 0) {
        Terminal.completion('no seeders found to run');
        return;
      }

      let filesToRun = files;
      if (targetSeeder) {
        filesToRun = SeederRunner.#matchTargetFiles(files, targetSeeder, seedsDir);
      }

      const executedFiles = new Set();
      const runnerState = { currentFile: '' };
      let currentFileSkipped = false;
      const stats = { seededCount: 0, skippedCount: 0 };

      Terminal.header('running seeders');
      for (const file of filesToRun) {
        if (executedFiles.has(file)) {
          continue;
        }
        executedFiles.add(file);
        runnerState.currentFile = file;
        currentFileSkipped = false;
        const startTime = process.hrtime.bigint();
        const fullPath = path.resolve(seedsDir, file);

        let runFn;
        try {
          const mod = await import(pathToFileURL(fullPath).href + `?update=${Date.now()}`);
          runFn = mod.run || mod.default || null;
        } catch (err) {
          Terminal.item(file, 'error');
          throw err;
        }

        if (typeof runFn !== 'function') {
          Terminal.item(file, 'skip', { tag: '[skipped: missing async run()]' });
          stats.skippedCount++;
          continue;
        }
        try {
          await db.transaction(async (conn) => {
            const seededTables = new Set();
            const txDb = makeTxDb(db, conn);
            const txQb = makeQueryBuilder(txDb);
            // this guard only covers helper, table, and model inserts; raw query inserts bypass it
            const checkTableEmpty = async (tblName) => {
              if (!seededTables.has(tblName)) {
                let cnt = 0;
                try {
                  cnt = await txQb.table(tblName).count();
                } catch (e) {
                  const isTableMissing = e.code === 'ER_NO_SUCH_TABLE' || e.code === '42P01' || /no such table|doesn't exist|does not exist/i.test(e.message);
                  if (!isTableMissing) throw e;
                }
                if (cnt > 0) {
                  const activeFile = runnerState.currentFile || file;
                  Terminal.item(activeFile, 'warn', { tag: `[skipped: ${tblName} table not empty]` });
                  currentFileSkipped = true;
                  stats.skippedCount++;
                  throw new SkipSeederError();
                }
                seededTables.add(tblName);
              }
            };

            const origTable = txDb.table.bind(txDb);
            txDb.table = (tblName) => {
              const builder = origTable(tblName);
              const origInsert = builder.insert.bind(builder);
              builder.insert = async (data) => {
                await checkTableEmpty(tblName);
                return origInsert(data);
              };
              return builder;
            };

            const origInsert = txDb.insert?.bind(txDb);
            if (origInsert) {
              txDb.insert = async (table, data, options = {}) => {
                await checkTableEmpty(table);
                return origInsert(table, data, options);
              };
            }

            const origDbTable = typeof db?.table === 'function' ? db.table.bind(db) : null;
            const origDbInsert = typeof db?.insert === 'function' ? db.insert.bind(db) : null;
            if (origDbTable) {
              db.table = (tblName) => {
                const builder = origDbTable(tblName);
                const origInsert = builder.insert.bind(builder);
                builder.insert = async (data) => {
                  await checkTableEmpty(tblName);
                  return origInsert(data);
                };
                return builder;
              };
            }
            if (origDbInsert) {
              db.insert = async (table, data, options = {}) => {
                await checkTableEmpty(table);
                return origDbInsert(table, data, options);
              };
            }

            let prevModelDb = null;
            if (Model) {
              prevModelDb = getModelDb(Model);
              setModelDb(Model, db);
            }

            const txContext = {
              table: txDb.table.bind(txDb),
              db: txDb,
              query: (sql, params = []) => txDb.query(sql, params),
              call: (name) => SeederRunner.#runSubSeeder(files, name, seedsDir, txContext, executedFiles, stats, runnerState)
            };

            try {
              await withGlobalTxContext(txDb, txContext, async () => {
                await runFn(txContext);
              });
            } finally {
              if (origDbTable) db.table = origDbTable;
              if (origDbInsert) db.insert = origDbInsert;
              if (Model) setModelDb(Model, prevModelDb);
            }
          });
        } catch (e) {
          const isSkip = e?.name === 'SkipSeederError' || e?.cause?.name === 'SkipSeederError';
          if (!isSkip) {
            Terminal.item(file, 'error');
            const innerMsg = e?.message || String(e);
            const rethrow = new Error(`seeder ${file} failed: ${innerMsg}`, { cause: e });
            if (e && typeof e === 'object') {
              if (e.code) rethrow.code = e.code;
              if (e.sqlState) rethrow.sqlState = e.sqlState;
              if (e.errno) rethrow.errno = e.errno;
            }
            throw rethrow;
          }
        }
        
        if (!currentFileSkipped) {
          stats.seededCount++;
          const diff = Number(process.hrtime.bigint() - startTime);
          const timeMs = diff / 1e6;
          Terminal.item(file, 'ok', { durationMs: timeMs });
        }
      }

      const totalDiff = Number(process.hrtime.bigint() - runStartTime);
      const totalMs = totalDiff / 1e6;
      const skipSummary = stats.skippedCount > 0 ? ` (${stats.skippedCount} skipped)` : '';
      Terminal.completion(`seeded ${stats.seededCount} seeder${stats.seededCount === 1 ? '' : 's'}${skipSummary}`, totalMs);
    } catch (e) {
      const totalDiff = Number(process.hrtime.bigint() - runStartTime);
      const totalMs = totalDiff / 1e6;
      const rawMsg = e?.message || String(e);
      const msg = rawMsg.startsWith('seeder') ? rawMsg : `seeder failed: ${rawMsg}`;
      Terminal.completionError(msg, totalMs);
      throw e;
    }
  }
}