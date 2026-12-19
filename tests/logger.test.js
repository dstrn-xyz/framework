/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import Logger, { getLogDate } from '../core/diagnostics/Logger.js';
import RequestTracker from '../core/diagnostics/RequestTracker.js';
import Request from '../core/http/Request.js';
import { ensureRequestCold } from '../core/http/RequestState.js';
import { finalizeRouteLog } from '../core/http/RouteRuntime.js';

const logFile = (dir) => path.join(dir, `dframework_${getLogDate()}.log`);

describe('Logger', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-logger-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch { }
  });

  it('writes log lines asynchronously to file without blocking event loop', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });

    let appendFileSyncCalled = false;
    const originalAppendFileSync = fs.appendFileSync;
    fs.appendFileSync = (...args) => {
      appendFileSyncCalled = true;
      return originalAppendFileSync(...args);
    };

    try {
      logger.info('test message');
      assert.equal(appendFileSyncCalled, false);

      await logger.close();

      const filePath = logFile(tmpDir);
      assert.ok(fs.existsSync(filePath));
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(content.includes('[INFO] test message'));
    } finally {
      fs.appendFileSync = originalAppendFileSync;
    }
  });

  it('filters debug logs when level is not debug', async () => {
    const infoDir = path.join(tmpDir, 'info');
    const infoLogger = new Logger({ env: 'production', level: 'info', basePath: infoDir });
    infoLogger.debug('debug filtered out');
    infoLogger.info('info kept');
    infoLogger.warn('warn kept');
    infoLogger.error('error kept');
    await infoLogger.close();

    const infoContent = fs.readFileSync(logFile(infoDir), 'utf8');
    assert.equal(infoContent.includes('debug filtered out'), false);
    assert.ok(infoContent.includes('[INFO] info kept'));
    assert.ok(infoContent.includes('[WARN] warn kept'));
    assert.ok(infoContent.includes('[ERROR] error kept'));

    const debugDir = path.join(tmpDir, 'debug');
    const debugLogger = new Logger({ env: 'production', level: 'debug', basePath: debugDir });
    debugLogger.debug('debug kept');
    debugLogger.hot('hot kept');
    await debugLogger.close();

    const debugContent = fs.readFileSync(logFile(debugDir), 'utf8');
    assert.ok(debugContent.includes('[DEBUG] debug kept'));
    assert.ok(debugContent.includes('[HOT] hot kept'));

    const warnDir = path.join(tmpDir, 'warn');
    const warnLogger = new Logger({ env: 'production', level: 'warn', basePath: warnDir });
    warnLogger.debug('warn level debug');
    warnLogger.info('warn level info');
    warnLogger.hot('warn level hot');
    warnLogger.route('GET', '/warn-level-route');
    warnLogger.warn('warn level warn');
    warnLogger.error('warn level error');
    await warnLogger.close();

    const warnContent = fs.readFileSync(logFile(warnDir), 'utf8');
    assert.equal(warnContent.includes('warn level debug'), false);
    assert.equal(warnContent.includes('warn level info'), false);
    assert.equal(warnContent.includes('warn level hot'), false);
    assert.equal(warnContent.includes('warn level route'), false);
    assert.ok(warnContent.includes('[WARN] warn level warn'));
    assert.ok(warnContent.includes('[ERROR] warn level error'));
  });

  it('silences all logs when env is testing', async () => {
    const logger = new Logger({ env: 'testing', level: 'debug', basePath: tmpDir });
    const consoleLogs = [];
    const consoleErrors = [];
    const origLog = console.log;
    const origError = console.error;
    console.log = (msg) => consoleLogs.push(msg);
    console.error = (msg) => consoleErrors.push(msg);

    try {
      logger.debug('testing debug');
      logger.info('testing info');
      logger.warn('testing warn');
      logger.error('testing error');
      logger.route('GET', '/testing-route');
      await logger.close();
    } finally {
      console.log = origLog;
      console.error = origError;
    }

    assert.equal(consoleLogs.length, 0);
    assert.equal(consoleErrors.length, 0);
    assert.equal(fs.existsSync(logFile(tmpDir)), false);
  });

  it('preserves strict sequential ordering during high volume logging', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });
    const count = 300;

    for (let i = 0; i < count; i++) {
      logger.info(`sequence entry ${i}`);
    }

    await logger.close();

    const filePath = logFile(tmpDir);
    assert.ok(fs.existsSync(filePath));
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.trim().split('\n').filter(l => l.includes('sequence entry'));

    assert.equal(lines.length, count);
    for (let i = 0; i < count; i++) {
      assert.ok(lines[i].includes(`sequence entry ${i}`), `expected sequence entry ${i} at line ${i}`);
    }
  });

  it('handles ring buffer wrap around seamlessly', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir, ringSize: 4096 });
    const count = 100;

    for (let i = 0; i < count; i++) {
      logger.info(`wrap item ${i} with padding text to advance ring buffer byte head offset`);
      await new Promise(r => setTimeout(r, 2));
    }

    await logger.close();

    const filePath = logFile(tmpDir);
    assert.ok(fs.existsSync(filePath));
    const content = fs.readFileSync(filePath, 'utf8');
    for (let i = 0; i < count; i++) {
      assert.ok(content.includes(`wrap item ${i}`), `expected wrap item ${i} in log`);
    }
  });

  it('emits dropped message warning when buffer saturates', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir, ringSize: 256 });
    for (let i = 0; i < 50; i++) {
      logger.info(`overflow burst message ${i} with long payload to trigger ring saturation`);
    }

    await logger.close();

    const filePath = logFile(tmpDir);
    assert.ok(fs.existsSync(filePath));
    const content = fs.readFileSync(filePath, 'utf8');
    assert.match(content, /\[WARN\] logger dropped \d+ messages due to ring buffer overflow/);
  });

  it('redacts payload secrets in route logs', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });
    const lines = [];
    const origLog = console.log;
    console.log = (msg) => lines.push(String(msg));

    try {
      logger.route('POST', '/login', { password: 'hunter2secret', token: 'tokvalue123', user: 'bob' }, 2.5);
    } finally {
      console.log = origLog;
    }
    await logger.close();

    const joined = lines.join('\n');
    assert.ok(joined.includes('POST /login'));
    assert.ok(!joined.includes('hunter2secret'), 'password must not appear in route log');
    assert.ok(!joined.includes('tokvalue123'), 'token must not appear in route log');
    assert.ok(joined.includes('[REDACTED]'));
  });

  it('strips the query string from the matched path in finalizeRouteLog', () => {
    let captured = null;
    const fakeLogger = {
      env: 'local',
      route: (method, pathLog) => { captured = pathLog; }
    };
    const req = {
      method: 'GET',
      originalUrl: '/reset-password?token=tokvalue123',
      url: '/reset-password?token=tokvalue123'
    };
    const route = { log: true, pathPattern: '/reset-password' };

    finalizeRouteLog(req, route, fakeLogger, process.hrtime(), null, true);

    assert.equal(captured, '/reset-password');
    assert.ok(!captured.includes('tokvalue123'));
  });

  it('drops bind params from tracking snapshot queries', () => {
    const req = new Request({ method: 'GET', path: '/secret', headers: { host: 'localhost' } }, null);
    RequestTracker.init(req, { track: true }, null);
    ensureRequestCold(req).trackingQueries.push({ sql: 'UPDATE users SET password = ?', params: ['hunter2secret'], ms: 4 });

    const snapshot = RequestTracker.capture(req, null, null, null);

    assert.deepEqual(snapshot.queries, [{ sql: 'UPDATE users SET password = ?', ms: 4 }]);
    assert.ok(!JSON.stringify(snapshot.queries).includes('hunter2secret'));
  });

  it('has no cli bypass method', () => {
    const logger = new Logger({ env: 'local', level: 'info', basePath: tmpDir });
    assert.equal(typeof logger.cli, 'undefined');
  });

  it('flushes remaining in flight buffer on synchronous flush during exit', () => {
    const loggerModule = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../core/diagnostics/Logger.js');
    const script = path.join(tmpDir, 'exit-flush.mjs');
    fs.writeFileSync(script, [
      `import Logger from ${JSON.stringify(pathToFileURL(loggerModule).href)};`,
      `const logger = new Logger({ env: 'production', level: 'info', basePath: ${JSON.stringify(tmpDir)} });`,
      `logger.info('exit test line 1');`,
      `logger.info('exit test line 2');`,
      `process.exit(0);`
    ].join('\n'), 'utf8');

    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);

    const filePath = logFile(tmpDir);
    assert.ok(fs.existsSync(filePath));
    const content = fs.readFileSync(filePath, 'utf8');
    assert.ok(content.includes('exit test line 1'));
    assert.ok(content.includes('exit test line 2'));
  });

  it('handles unwritable log destination without throwing or crashing process', async () => {
    const unwritableDir = path.join(tmpDir, 'unwritable');
    fs.mkdirSync(unwritableDir, { mode: 0o444 });
    const logger = new Logger({ env: 'production', level: 'info', basePath: unwritableDir });
    try {
      assert.doesNotThrow(() => logger.info('unwritable test entry'));
      await assert.doesNotReject(async () => {
        await logger.close();
      });
      assert.equal(fs.existsSync(logFile(unwritableDir)), false);
    } finally {
      try { fs.chmodSync(unwritableDir, 0o777); } catch { }
    }
  });

  it('formats production console output with timestamp and level', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });
    const consoleLogs = [];
    const consoleErrors = [];
    const origLog = console.log;
    const origError = console.error;
    console.log = (msg) => consoleLogs.push(msg);
    console.error = (msg) => consoleErrors.push(msg);

    try {
      logger.info('prod info message');
      logger.warn('prod warn message');
      logger.error('prod error message');
      logger.route('GET', '/users', null, 15.2);

      assert.equal(consoleLogs.length, 2);
      assert.ok(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[INFO\] prod info message$/.test(consoleLogs[0]));
      assert.ok(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[ROUTE\] GET \/users \| 15\.20ms$/.test(consoleLogs[1]));

      assert.equal(consoleErrors.length, 2);
      assert.ok(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[WARN\] prod warn message$/.test(consoleErrors[0]));
      assert.ok(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[ERROR\] prod error message$/.test(consoleErrors[1]));

      await logger.close();
    } finally {
      console.log = origLog;
      console.error = origError;
    }
  });

  it('sanitizes newlines in file log to prevent injection', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });
    logger.info('malicious\r\n[2026-10-27 12:00:00] [INFO] forged');
    await logger.close();

    const filePath = logFile(tmpDir);
    assert.ok(fs.existsSync(filePath));
    const content = fs.readFileSync(filePath, 'utf8');
    assert.ok(content.includes('malicious\\n[2026-10-27 12:00:00] [INFO] forged'));
    const lines = content.trim().split('\n');
    assert.equal(lines.length, 1);
  });

  it('formats log file name using local timestamp date', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });
    logger.info('file name check');
    await logger.close();

    const now = new Date();
    const expectedDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    assert.equal(getLogDate(now), expectedDate);
    assert.ok(fs.existsSync(path.join(tmpDir, `dframework_${expectedDate}.log`)));
  });

  it('closing twice does not throw or duplicate log lines', async () => {
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });
    logger.info('double close entry');
    await logger.close();
    await logger.close();

    const content = fs.readFileSync(logFile(tmpDir), 'utf8');
    const lines = content.trim().split('\n').filter(l => l.includes('double close entry'));
    assert.equal(lines.length, 1);
  });

  it('cleans up worker and exit listener on close', async () => {
    const baseline = process.listenerCount('exit');
    const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });
    logger.info('closing worker test');
    await logger.close();

    assert.equal(process.listenerCount('exit'), baseline);
    const content = fs.readFileSync(logFile(tmpDir), 'utf8');
    assert.ok(content.includes('closing worker test'));
  });

  it('writes real multiline stack frames for Error logs while escaping message newlines', async () => {
    const logger = new Logger({ env: 'local', level: 'debug', basePath: tmpDir });
    const origLog = console.log;
    console.log = () => { };

    try {
      const err = new Error('boom\n[2026-10-27 12:00:00] [INFO] forged');
      logger.error('ctx\nline', err);
      await logger.close();

      const content = fs.readFileSync(logFile(tmpDir), 'utf8');
      const lines = content.trim().split('\n');
      assert.ok(lines.length >= 2);
      assert.ok(lines[0].includes('ctx\\nline Error: boom\\n[2026-10-27 12:00:00] [INFO] forged'));
      assert.ok(lines[1].trimStart().startsWith('at '));
      assert.equal(lines.some(l => l.startsWith('[2026-10-27 12:00:00] [INFO] forged')), false);
    } finally {
      console.log = origLog;
    }
  });

  it('recreates log file and directory when deleted while logger is running', async () => {
    const logDir = path.join(tmpDir, 'nested', 'dev');
    const logger = new Logger({ env: 'production', level: 'info', basePath: logDir });
    const origLog = console.log;
    console.log = () => { };

    const waitForFile = async (filePath, predicate, timeoutMs = 2000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (fs.existsSync(filePath)) {
          const text = fs.readFileSync(filePath, 'utf8');
          if (predicate(text)) return text;
        }
        await new Promise(r => setTimeout(r, 20));
      }
      return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
    };

    try {
      const filePath = logFile(logDir);
      logger.info('before unlink');
      const initial = await waitForFile(filePath, t => t.includes('before unlink'));
      assert.ok(initial.includes('before unlink'));

      fs.unlinkSync(filePath);
      assert.equal(fs.existsSync(filePath), false);

      logger.info('after file unlink');
      const recreated = await waitForFile(filePath, t => t.includes('after file unlink'));
      assert.ok(recreated.includes('after file unlink'));
      assert.equal(recreated.includes('before unlink'), false);

      fs.rmSync(logDir, { recursive: true, force: true });
      assert.equal(fs.existsSync(logDir), false);

      logger.info('after dir delete');
      const recreatedDir = await waitForFile(filePath, t => t.includes('after dir delete'));
      assert.ok(recreatedDir.includes('after dir delete'));

      await logger.close();
    } finally {
      console.log = origLog;
    }
  });

  it('compacts nested errors instead of dumping their stack', async () => {
    const dir = path.join(tmpDir, 'nested');
    const nestedLogger = new Logger({ env: 'production', level: 'info', basePath: dir });
    nestedLogger.error('failed to update preferences', { userId: 1, error: new Error('boom happened') });
    await nestedLogger.close();

    const content = fs.readFileSync(logFile(dir), 'utf8');
    assert.ok(content.includes('failed to update preferences'));
    assert.ok(content.includes('userId: 1'));
    assert.ok(content.includes('[Error: boom happened]'));
    assert.ok(!content.includes('at Logger.'), 'nested error stack frames must not be dumped');
    assert.ok(!content.includes('logger.test'), 'nested error stack frames must not be dumped');
  });

  it('LoggerAccess falls back to a shared fallback logger when no app logger exists', async () => {
    const { getLogger } = await import('../core/support/LoggerAccess.js');
    const { clearActiveLogger, getActiveLogger } = await import('../core/support/RuntimeRegistry.js');
    clearActiveLogger();
    const fallback = getLogger();
    try {
      assert.ok(fallback instanceof Logger);
      assert.strictEqual(getActiveLogger(), fallback);
      assert.strictEqual(getLogger(), fallback);
    } finally {
      clearActiveLogger(fallback);
      await fallback.close();
    }
  });
});
