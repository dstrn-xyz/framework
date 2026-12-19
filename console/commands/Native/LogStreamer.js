/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { spawn } from 'child_process';
import Terminal from '../../Terminal.js';
import NativeToolchain from './NativeToolchain.js';

export default class LogStreamer {
  #lineBuffer = '';
  #stopped = false;

  constructor(options = {}) {
    this.platform = options.platform || 'android';
    this.adbPath = options.adbPath || null;
    this.deviceId = options.deviceId || null;
    this.processName = options.processName || 'dframework';
    this.process = null;
    this.#lineBuffer = '';
    this.#stopped = false;
  }

  start(options = {}) {
    if (options.adbPath) this.adbPath = options.adbPath;
    if (options.deviceId) this.deviceId = options.deviceId;
    this.#lineBuffer = '';
    this.#stopped = false;
    if (this.platform === 'android') {
      this.startAndroid();
    } else if (this.platform === 'ios') {
      this.startIos();
    }
  }

  stop() {
    this.#stopped = true;
    this.#lineBuffer = '';
    if (this.process) {
      this.process.kill();
      this.process = null;
    }
  }

  static formatEntry(level, module, message) {
    const c = Terminal.colors;
    const ts = Terminal.formatTimestamp();
    const color = LogStreamer.levelColor(level);
    return `  ${c.content_d}${ts}${c.reset} ${color}${String(level).padEnd(5)}${c.reset} ${c.content_d}${module}${c.reset} ${message}`;
  }

  formatLine(raw) {
    const line = raw.trim();
    if (!line) return null;

    const structured = line.match(/\[dstrn:(\w+)\]\s*(\w+):\s*(.*)/);
    if (structured) {
      const [, level, module, message] = structured;
      return LogStreamer.formatEntry(level, module, message);
    }

    if (line.includes('[dstrn]')) {
      const clean = line.replace(/.*\[dstrn\]\s*/, '');

      if (clean.startsWith('JS error:') || clean.startsWith('JS Error:')) {
        return LogStreamer.formatEntry('error', 'js', clean.replace(/^JS [eE]rror:\s*/, ''));
      }
      if (clean.startsWith('JS log:') || clean.startsWith('JS Log:')) {
        return LogStreamer.formatEntry('log', 'js', clean.replace(/^JS [lL]og:\s*/, ''));
      }
      if (clean.startsWith('[console]')) {
        return LogStreamer.formatEntry('log', 'js', clean.replace('[console] ', ''));
      }

      return LogStreamer.formatEntry('info', 'bridge', clean);
    }

    if (line.includes('[console]')) {
      const clean = line.replace(/.*\[console\]\s*/, '');
      return LogStreamer.formatEntry('log', 'js', clean);
    }

    return null;
  }

  static levelColor(level) {
    const c = Terminal.colors;
    switch (level) {
      case 'debug': return c.content_d;
      case 'info': return c.blue;
      case 'log': return c.cyan;
      case 'warn': return c.yellow;
      case 'error': return c.red;
      default: return c.reset;
    }
  }

  pipeOutput(data) {
    this.#lineBuffer += data.toString();
    const lines = this.#lineBuffer.split('\n');
    this.#lineBuffer = lines.pop() ?? '';
    for (const raw of lines) {
      const formatted = this.formatLine(raw);
      if (formatted) process.stdout.write(formatted + '\n');
    }
  }

  startAndroid() {
    const adb = this.adbPath || NativeToolchain.findAndroidBinary('adb');
    const baseArgs = this.deviceId ? ['-s', this.deviceId] : [];
    const clearProc = spawn(adb, [...baseArgs, 'logcat', '-c']);
    clearProc.on('error', () => {});
    clearProc.on('close', () => {
      if (this.#stopped) return;
      this.process = spawn(adb, [...baseArgs, 'logcat', '-v', 'raw', '-s', 'dstrn:V']);
      this.process.on('error', () => {});
      this.process.stdout?.on('data', (data) => this.pipeOutput(data));
    });
  }

  startIos() {
    this.process = spawn('xcrun', ['simctl', 'spawn', 'booted', 'log', 'stream', '--predicate', `process == "${this.processName}"`]);
    this.process.on('error', () => {});
    this.process.stdout?.on('data', (data) => this.pipeOutput(data));
  }
}
