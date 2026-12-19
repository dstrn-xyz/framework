/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import util from 'util';
import { fileURLToPath } from 'url';
import { Worker, isMainThread } from 'worker_threads';
import RequestContext from '../http/RequestContext.js';
import { getDebugMeta } from '../support/RuntimeState.js';
import { getRequestCold } from '../http/RequestState.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';
import { redact, safeReadValue } from '../support/Redact.js';
import { IDX_HEAD, IDX_TAIL, IDX_DROPPED, IDX_CLOSED, IDX_WAKE, IDX_DRAIN_LOCK, HEADER_BYTES, SENTINEL_WRAP, readRingFrames } from './RingDrain.js';
import Config from '../support/Config.js';
import { projectBasePath } from '../support/BasePath.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const pad = (n, z = 2) => n.toString().padStart(z, '0');
export const getLogDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const LOG_SEVERITY = {
  debug: 0,
  hot: 1,
  route: 1,
  info: 1,
  table: 1,
  warn: 2,
  error: 3,
};

const ANSI_REGEX = /\x1b\[[0-9;]*m/g;

export const SYM_WRITE_FORMATTED_ERROR = Symbol('writeFormattedError');

const RING_SIZE = 2 * 1024 * 1024;

export default class Logger {
  #dataSize;
  #initialized;
  #worker;
  #sab;
  #control;
  #dataBuf;
  #exitHandler;

  /**
   * @param {object} [options]
   * @param {string} [options.env='local'] - runtime environment
   * @param {string} [options.level='debug'] - minimum log level
   * @param {string} [options.basePath=null] - custom directory path for log files
   * @param {number} [options.ringSize=2097152] - ring buffer byte size
   */
  constructor({ env = Config.get('app.env') || 'local', level = Config.get('app.debug') ? 'debug' : 'info', basePath = null, ringSize = RING_SIZE } = {}) {
    this.env = env;
    this.level = level;

    this.basePath = basePath || path.join(projectBasePath(), 'logs', env === 'local' ? 'dev' : 'prod');
    this.ringSize = ringSize;
    this.#dataSize = ringSize - HEADER_BYTES;
    this.#initialized = false;
    this.#worker = null;
    this.#sab = null;
    this.#control = null;
    this.#dataBuf = null;
    this.#exitHandler = null;

    this.colors = {
      reset: '\x1b[0m',
      bright: '\x1b[1m',
      dim: '\x1b[2m',
      red: '\x1b[31m',
      green: '\x1b[32m',
      yellow: '\x1b[33m',
      blue: '\x1b[34m',
      magenta: '\x1b[35m',
      cyan: '\x1b[36m',
      white: '\x1b[37m',
      orange: '\x1b[38;5;208m',
      accent: '\x1b[38;2;211;172;95m',
      content_d: '\x1b[38;2;100;100;100m',
      content: '\x1b[38;2;200;200;200m',
    };

    this.backgrounds = {
      red: "\x1b[41m",
      green: "\x1b[42m",
      yellow: "\x1b[43m",
      blue: "\x1b[44m",
      magenta: "\x1b[45m",
      cyan: "\x1b[46m",
      white: "\x1b[47m",
      orange: "\x1b[48;5;208m",
      accent: '\x1b[38;2;211;172;95m',
      reset: "\x1b[49m",
    };

    this.levelColors = {
      debug: this.colors.cyan,
      info: this.colors.blue,
      warn: this.colors.yellow,
      error: this.colors.red,
      route: this.colors.accent,
      hot: this.colors.orange,
      table: this.colors.magenta,
    };

    const activeApp = getActiveApp();
    if (activeApp) {
      activeApp.registerCleanup(() => this.close());
    }
  }

  #getBadge(level, label) {
    switch (level) {
      case 'info':
        return `${this.backgrounds.blue}${this.colors.white} ${label} ${this.backgrounds.reset}${this.colors.reset}`;
      case 'error':
        return `${this.backgrounds.red}${this.colors.white} ${label} ${this.backgrounds.reset}${this.colors.reset}`;
      case 'warn':
        return `${this.backgrounds.yellow}${this.colors.white} ${label} ${this.backgrounds.reset}${this.colors.reset}`;
      case 'route':
        return `${this.backgrounds.accent}${this.colors.white} ${label} ${this.backgrounds.reset}${this.colors.reset}`;
      case 'hot':
        return `${this.backgrounds.orange}${this.colors.white} ${label} ${this.backgrounds.reset}${this.colors.reset}`;
      case 'table':
        return `${this.backgrounds.magenta}${this.colors.white} ${label} ${this.backgrounds.reset}${this.colors.reset}`;
      default:
        return `${this.backgrounds.white}${this.colors.white} ${label} ${this.backgrounds.reset}${this.colors.reset}`;
    }
  }

  #getTimestamp() {
    const d = new Date();
    return `${getLogDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  #getFilePath() {
    const dateStr = getLogDate();
    return path.join(this.basePath, `dframework_${dateStr}.log`);
  }

  #shouldLog(level) {
    if (this.env === 'testing') return false;
    const min = LOG_SEVERITY[this.level] ?? 0;
    const target = LOG_SEVERITY[level];
    if (target === undefined) return false;
    return target >= min;
  }

  #consoleWrite(level, timestamp, line, logMsg, reqTag = '') {
    if (this.env === 'testing') return;
    if (this.env === 'local') {
      const color = this.levelColors[level] || this.colors.white;

      if (level === 'route' && logMsg) {
        console.log(`${this.colors.content_d}[${timestamp}] ${color}${logMsg.trim()}${this.colors.reset}`);
        return;
      }
      console.log(`${this.colors.content_d}[${timestamp}]${this.colors.reset} ${this.#getBadge(level, level.toUpperCase())} ${color}${reqTag}${line.trim()}${this.colors.reset}`);
      return;
    }

    // production
    const output = `[${timestamp}] [${level.toUpperCase()}] ${reqTag}${line.trim()}`;
    if (['warn', 'error'].includes(level)) console.error(output);
    else console.log(output);
  }

  #initPipeline() {
    this.#initialized = true;
    if (!fs.existsSync(this.basePath)) {
      try { fs.mkdirSync(this.basePath, { recursive: true }); } catch { }
    }

    if (typeof SharedArrayBuffer === 'undefined' || !isMainThread) {
      return;
    }

    try {
      this.#sab = new SharedArrayBuffer(this.ringSize);
      this.#control = new Int32Array(this.#sab, 0, 16);
      this.#dataBuf = Buffer.from(this.#sab, HEADER_BYTES, this.#dataSize);

      const workerPath = path.join(__dirname, 'LogWorker.js');
      const worker = new Worker(workerPath, {
        workerData: {
          sab: this.#sab,
          basePath: this.basePath
        }
      });
      worker.unref();
      worker.on('error', () => {
        if (this.#worker === worker) this.#worker = null;
      });
      worker.on('exit', () => {
        if (this.#worker === worker) this.#worker = null;
      });
      this.#worker = worker;

      this.#exitHandler = () => this.#syncFlush();
      process.once('exit', this.#exitHandler);
    } catch {
      this.#worker = null;
      this.#sab = null;
      this.#control = null;
      this.#dataBuf = null;
    }
  }

  #writeToRingBuffer(line) {
    const byteLen = Buffer.byteLength(line, 'utf8');
    const frameLen = 4 + byteLen;
    const alignedLen = (frameLen + 3) & ~3;
    const dataSize = this.#dataSize;
    if (alignedLen > dataSize - 4) {
      Atomics.add(this.#control, IDX_DROPPED, 1);
      return;
    }

    const head = Atomics.load(this.#control, IDX_HEAD);
    const tail = Atomics.load(this.#control, IDX_TAIL);

    if (head >= tail) {
      const maxAvailable = tail === 0 ? dataSize - head - 4 : dataSize - head;
      if (alignedLen <= maxAvailable) {
        this.#dataBuf.writeUInt32LE(byteLen, head);
        this.#dataBuf.write(line, head + 4, 'utf8');
        const newHead = (head + alignedLen) % dataSize;
        Atomics.store(this.#control, IDX_HEAD, newHead);
      } else if (tail > alignedLen) {
        this.#dataBuf.writeUInt32LE(SENTINEL_WRAP, head);
        this.#dataBuf.writeUInt32LE(byteLen, 0);
        this.#dataBuf.write(line, 4, 'utf8');
        Atomics.store(this.#control, IDX_HEAD, alignedLen);
      } else {
        Atomics.add(this.#control, IDX_DROPPED, 1);
        return;
      }
    } else {
      const available = tail - head - 4;
      if (alignedLen <= available) {
        this.#dataBuf.writeUInt32LE(byteLen, head);
        this.#dataBuf.write(line, head + 4, 'utf8');
        Atomics.store(this.#control, IDX_HEAD, head + alignedLen);
      } else {
        Atomics.add(this.#control, IDX_DROPPED, 1);
        return;
      }
    }

    Atomics.store(this.#control, IDX_WAKE, 1);
    Atomics.notify(this.#control, IDX_WAKE, 1);
  }

  #syncFlush() {
    if (!this.#control || !this.#dataBuf) return;
    let spins = 0;
    const maxSpins = 50000;
    while (Atomics.compareExchange(this.#control, IDX_DRAIN_LOCK, 0, 1) !== 0) {
      spins++;
      if (spins > maxSpins) {
        return;
      }
    }
    try {
      const { chunks, tail, head, advanced } = readRingFrames(this.#control, this.#dataBuf, this.#dataSize);
      if (tail === head && chunks.length === 0 && !advanced) return;

      Atomics.store(this.#control, IDX_TAIL, tail);

      const dropped = Atomics.exchange(this.#control, IDX_DROPPED, 0);
      if (dropped > 0) {
        chunks.unshift(`[WARN] logger dropped ${dropped} messages due to ring buffer overflow\n`);
      }

      if (chunks.length > 0) {
        this.#appendFileSafe(this.#getFilePath(), chunks.join(''));
      }
    } finally {
      Atomics.store(this.#control, IDX_DRAIN_LOCK, 0);
    }
  }

  #appendFileSafe(targetPath, data) {
    try {
      fs.appendFileSync(targetPath, data, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') return;
      try {
        fs.mkdirSync(this.basePath, { recursive: true });
        fs.appendFileSync(targetPath, data, 'utf8');
      } catch { }
    }
  }

  #fileWrite(line) {
    if (this.env === 'testing') return;
    if (!this.#initialized) {
      this.#initPipeline();
    }
    if (this.#worker && this.#control && this.#dataBuf) {
      this.#writeToRingBuffer(line);
      return;
    }
    this.#appendFileSafe(this.#getFilePath(), line);
  }

  #write(level, msg, logMsg = null, fileMsgOverride = null, reqIdOverride = null) {
    if (!this.#shouldLog(level)) return;

    const timestamp = this.#getTimestamp();
    const fileMsg = fileMsgOverride !== null
      ? fileMsgOverride
      : (level === 'table' ? msg : String(msg).replace(/\r?\n/g, '\\n'));
    const req = RequestContext.get();
    const reqCold = req ? getRequestCold(req) : null;
    const reqId = reqIdOverride || reqCold?.trackingId;
    const reqTag = reqId ? `[${reqId}] ` : '';
    const line = `[${timestamp}] [${level.toUpperCase()}] ${reqTag}${fileMsg}\n`;

    if (reqCold?.debug && !getDebugMeta(reqCold.debug)?.skipLoggerPush && level !== 'route') {
      reqCold.debug.logs.push({ level, msg: `[${level.toUpperCase()}] ${fileMsg.replace(ANSI_REGEX, '')}`, ts: timestamp });
    }

    this.#consoleWrite(level, timestamp, msg, logMsg, reqTag);
    this.#fileWrite(line.replace(ANSI_REGEX, ''));
  }

  [SYM_WRITE_FORMATTED_ERROR](msg, fileMsg = null) {
    this.#write('error', msg, null, fileMsg);
    return true;
  }

  #pad(...str) {
    const max = Math.max(...str.map(s => s.length));
    const total = 100;
    return '.'.repeat(Math.max(total - max, 0));
  }

  #formatErrorForFile(err) {
    const raw = err.stack || err.message || String(err);
    const lines = String(raw).split(/\r?\n/);
    const header = [];
    const stackLines = [];
    let inStack = false;
    for (const line of lines) {
      if (!inStack && /^\s+at\s/.test(line)) {
        inStack = true;
      }
      if (inStack) {
        stackLines.push(/^\s/.test(line) ? line : `    ${line}`);
      } else {
        header.push(line);
      }
    }
    const safeHeader = header.join('\\n');
    return stackLines.length > 0 ? `${safeHeader}\n${stackLines.join('\n')}` : safeHeader;
  }

  // nested errors render in full by inspect so they are compacted to name and message here
  #sanitizeForInspect(arg) {
    return redact(arg, new WeakSet(), 0, {
      leafPassthrough: true,
      safeRead: true,
      onError: (err) => `[${safeReadValue(err, 'name')}: ${safeReadValue(err, 'message')}]`
    });
  }

  #formatFileArgs(...args) {
    return args.map(arg => {
      if (arg instanceof Error) return this.#formatErrorForFile(arg);
      if (typeof arg === 'string') return arg.replace(/\r?\n/g, '\\n');
      if (arg instanceof Promise) return 'Promise { <pending> }';
      return util.inspect(this.#sanitizeForInspect(arg), { colors: false, depth: 3 }).replace(/\r?\n/g, '\\n');
    }).join(' ');
  }

  #formatArgs(...args) {
    return args.map(arg => {
      if (arg instanceof Error) return arg.stack || arg.message;
      if (typeof arg === 'string') return arg;
      if (arg instanceof Promise) return 'Promise { <pending> }';
      return util.inspect(this.#sanitizeForInspect(arg), { colors: this.env === 'local', depth: 3 });
    }).join(' ');
  }

  #writeArgs(level, args) {
    if (!this.#shouldLog(level)) return;
    const msg = this.#formatArgs(...args);
    const hasError = args.some(arg => arg instanceof Error);
    const fileMsg = hasError ? this.#formatFileArgs(...args) : null;
    this.#write(level, msg, null, fileMsg);
  }

  /**
   * log data as a formatted table
   * @param {Array<Object>} rows - array of objects representing rows in the table
   * @param {string} [title=''] - optional title for the table
   */
  table(rows, title = '') {
    if (!Array.isArray(rows) || rows.length === 0) return;
    rows = rows.map((row) => this.#sanitizeForInspect(row));

    const headers = Object.keys(rows[0]);
    const colWidths = headers.map(h =>
      Math.max(
        h.length,
        ...rows.map(r => String(r[h] ?? '').length)
      )
    );

    const line = () =>
      '┌' + colWidths.map(w => '─'.repeat(w + 2)).join('┬') + '┐';

    const separator = () =>
      '├' + colWidths.map(w => '─'.repeat(w + 2)).join('┼') + '┤';

    const bottom = () =>
      '└' + colWidths.map(w => '─'.repeat(w + 2)).join('┴') + '┘';

    const formatRow = row =>
      '│ ' +
      headers
        .map((h, i) =>
          String(row[h] ?? '').padEnd(colWidths[i])
        )
        .join(' │ ') +
      ' │';

    const headerRow =
      '│ ' +
      headers
        .map((h, i) => h.padEnd(colWidths[i]))
        .join(' │ ') +
      ' │';

    const tableLines = [
      line(),
      headerRow,
      separator(),
      ...rows.map(formatRow),
      bottom()
    ];

    const msg = `${title}\n${this.colors.reset}${tableLines.join('\n')}`;

    this.#write('table', msg);
  }
  /**
   * log a debug message (only outputs if level='debug')
   * @param {...any} args - arguments to log
   */
  debug(...args) { this.#writeArgs('debug', args); }

  /**
   * log an info message
   * @param {...any} args - arguments to log
   */
  info(...args) { this.#writeArgs('info', args); }

  /**
   * log a hot reload event
   * @param {...any} args - arguments to log
   */
  hot(...args) { this.#writeArgs('hot', args); }

  /**
   * log a warning message
   * @param {...any} args - arguments to log
   */
  warn(...args) { this.#writeArgs('warn', args); }

  /**
   * log an error message
   * @param {...any} args - arguments to log
   */
  error(...args) { this.#writeArgs('error', args); }

  /**
   * log an http request route execution
   * @param {string} method - http method
   * @param {string} route - request path
   * @param {object} [payload=null] - request body data
   * @param {number} [responseTimeMs=null] - elapsed time
   */
  route(method, route, payload = null, responseTimeMs = null, reqId = null) {
    if (this.env === 'testing') return;
    let msg = `${method.toUpperCase()} ${route}`;

    if (payload && Object.keys(payload).length > 0) {
      msg += ` | payload: ${util.inspect(this.#sanitizeForInspect(payload), { depth: 2 })}`;
    }

    if (responseTimeMs != null) {
      msg += ` | ${responseTimeMs.toFixed(2)}ms`;
    }

    if (this.env === 'local') {
      const base = `${method.toUpperCase()} ${route} ${this.colors.reset}`;
      const timeStr = responseTimeMs != null ? `${responseTimeMs.toFixed(2)}ms` : '';
      const dots = this.#pad(base, timeStr);
      const logMsg = `${method.toUpperCase()} ${route} ${this.colors.content_d}${dots} ${this.colors.reset}${timeStr}`;

      this.#write('route', msg, logMsg, msg, reqId);
      return;
    }

    // production
    this.#write('route', msg, null, msg, reqId);
  }

  /**
   * end the log stream
   * @returns {Promise<void>}
   */
  async close() {
    if (this.#exitHandler) {
      process.removeListener('exit', this.#exitHandler);
      this.#exitHandler = null;
    }
    if (this.#worker) {
      const worker = this.#worker;
      this.#worker = null;
      Atomics.store(this.#control, IDX_CLOSED, 1);
      Atomics.store(this.#control, IDX_WAKE, 1);
      Atomics.notify(this.#control, IDX_WAKE, 1);
      await new Promise(resolve => {
        let timer = null;
        const onExit = () => {
          if (timer) clearTimeout(timer);
          resolve();
        };
        timer = setTimeout(onExit, 500);
        worker.once('exit', onExit);
      });
    }
    this.#syncFlush();
  }
}
