/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { spawn, execSync } from 'child_process';
import Command from '../Command.js';
import AssetCompiler from '../../core/views/AssetCompiler.js';
import Terminal from '../Terminal.js';
import Config from '../../core/support/Config.js';
import { resolveEnvName } from '../../core/support/Env.js';
import { sqliteFlagArgs } from '../../core/support/SqliteFlag.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SYM_PARSE_OPTIONS = Symbol('parseOptions');
export const SYM_CHECK_PORT_CONFLICT = Symbol('checkPortConflict');

export function watchdogExitCode(code, signal) {
  if (code !== null && code !== undefined) return code;
  if (signal) return 128 + (os.constants.signals[signal] || 0);
  return 1;
}

export default class ServeCommand extends Command {
  [SYM_PARSE_OPTIONS](args) { return this.#parseOptions(args); }
  [SYM_CHECK_PORT_CONFLICT](port) { return this.#checkPortConflict(port); }
  get signature() {
    return 'serve {--host= : host address to bind the server to} {--port= : port number to listen on}';
  }

  get description() {
    return 'run the application server in the current directory';
  }

  #parseOptions(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: [] });
    let host = typeof options.host === 'string' ? options.host : (options.host === true ? '0.0.0.0' : null);
    let port = null;
    const rawPort = options.port || options.p;
    if (rawPort !== undefined && rawPort !== null) {
      const p = parseInt(rawPort, 10);
      if (!isNaN(p)) port = p;
    }
    return { host, port };
  }

  async handle(args = []) {
    const isLocal = resolveEnvName(Config.get('app.env')) === 'local';

    if (isLocal) {
      if (!process.env.DSTRN_WORKER) {
        this.#startWatchdog(args);
        return;
      }

      const cssResult = AssetCompiler.compileCss();
      if (!cssResult.success) {
        this.error(cssResult.error?.message || 'compiling css failed');
        return 1;
      }

      const jsResult = await AssetCompiler.compileJs();
      if (!jsResult.success) {
        this.error(jsResult.error?.message || 'compiling js failed');
        return 1;
      }
    }

    if (process.env.DSTRN_WORKER && (process.send || process.channel)) {
      process.on('disconnect', () => {
        process.exit(0);
      });
    }

    const options = this.#parseOptions(args);
    const host = options.host || Config.get('app.host', null);
    const hasCliPort = options.port !== undefined && options.port !== null;
    const rawPort = hasCliPort ? options.port : Config.get('app.port', 8250);
    const port = parseInt(rawPort, 10);
    if (isNaN(port) || port < 1 || port > 65535) {
      this.error(`invalid port number: ${rawPort}`);
      return 1;
    }
    const conflictPid = this.#checkPortConflict(port);

    if (conflictPid) {
      this.error(`port ${port} is already in use by process ${conflictPid}`);
      this.log(`  stop the existing process, use --port to specify another port or change app.port in config/app.js\n`);
      return 1;
    }

    const { default: App } = await import('../../core/App.js');
    const app = new App();

    const server = await app.listen(hasCliPort ? port : null, host);
    const actualPort = server.address().port;
    Terminal.startupBanner(Config.get('app.url') || "http://localhost", actualPort, host);
  }

  #checkPortConflict(port) {
    if (process.platform === 'win32') {
      try {
        const output = execSync('netstat -ano -p tcp', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
        const lines = output.split('\n');
        const portSuffix = `:${port}`;
        for (const line of lines) {
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 5 && parts[0].toUpperCase() === 'TCP') {
            const localAddr = parts[1];
            const state = parts[3].toUpperCase();
            const pid = parts[4];
            if (state === 'LISTENING' && localAddr.endsWith(portSuffix)) {
              return pid;
            }
          }
        }
        return null;
      } catch {
        return null;
      }
    }

    try {
      const output = execSync(`lsof -tiTCP:${port} -sTCP:LISTEN`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      const pid = output.trim().split('\n')[0];
      if (pid) return pid;
    } catch {}

    if (process.platform === 'linux') {
      try {
        const output = execSync(`ss -tlnp sport = :${port}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
        const match = output.match(/pid=(\d+)/);
        if (match) return match[1];
      } catch {}

      try {
        const output = execSync(`fuser ${port}/tcp`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
        const pid = output.trim().split(/\s+/)[0];
        if (pid) return pid;
      } catch {}
    }

    return null;
  }

  #startWatchdog(args = []) {
    let child = null;
    let shuttingDown = false;

    const cleanup = () => {
      if (shuttingDown) return;
      shuttingDown = true;

      if (child) {
        try { child.kill('SIGTERM'); } catch { }

        const forceKill = setTimeout(() => {
          if (child && child.pid) {
            try { child.kill('SIGKILL'); } catch { }
          }
        }, 1500);
        forceKill.unref();
      }

      const safetyExit = setTimeout(() => {
        process.exit(130);
      }, 3000);
      safetyExit.unref();
    };

    process.once('SIGINT', cleanup);
    process.once('SIGTERM', cleanup);
    process.once('SIGHUP', cleanup);
    process.once('SIGQUIT', cleanup);
    process.on('exit', () => {
      if (child && child.pid) {
        try { child.kill('SIGKILL'); } catch { }
      }
    });

    let lastStartTime = 0;
    let rapidCrashCount = 0;

    const run = () => {
      const entry = path.resolve(__dirname, '../../bin/cli.js');
      lastStartTime = Date.now();

      // spawn ignores the execArgv option so the flag goes in argv or the
      // worker boots without it on flag gated node versions
      child = spawn(process.execPath, [...sqliteFlagArgs(), entry, 'serve', ...args], {
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        env: { ...process.env, DSTRN_WORKER: '1', DSTRN_SUPERVISED: '1' }
      });

      let spawnError = false;
      child.on('error', (err) => {
        if (spawnError || shuttingDown) return;
        spawnError = true;
        child = null;
        Terminal.error(`failed to start server process: ${err.message}`);
        process.exit(1);
      });

      child.on('exit', (code, signal) => {
        child = null;
        const exitCode = watchdogExitCode(code, signal);
        if (shuttingDown) {
          process.exit(exitCode);
          return;
        }
        if (code === 51) {
          const uptime = Date.now() - lastStartTime;
          if (uptime < 1000) {
            rapidCrashCount++;
            if (rapidCrashCount >= 5) {
              Terminal.error('server terminated after repeated rapid crashes');
              process.exit(1);
              return;
            }
            const delay = Math.min(rapidCrashCount * 300, 2000);
            setTimeout(run, delay);
          } else {
            rapidCrashCount = 0;
            run();
          }
        } else {
          process.exit(exitCode);
        }
      });
    };

    run();
  }
}