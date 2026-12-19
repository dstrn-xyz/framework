/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import os from 'os';

const backgrounds = {
  black: '\x1b[40m',
  red: '\x1b[41m',
  green: '\x1b[42m',
  yellow: '\x1b[43m',
  blue: '\x1b[44m',
  magenta: '\x1b[45m',
  cyan: '\x1b[46m',
  white: '\x1b[47m',
  orange: '\x1b[48;5;208m',
  accent: '\x1b[48;2;211;172;95m',
  content_d: '\x1b[48;2;100;100;100m',
  content: '\x1b[48;2;200;200;200m',
  reset: '\x1b[49m',
};

const styles = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',
  inverse: '\x1b[7m',
  hidden: '\x1b[8m',
  strikethrough: '\x1b[9m',
};

const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  black: '\x1b[30m',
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

export default class Terminal {

  static write(msg) {
    process.stdout.write(msg);
  }

  static badge(label, color = 'blue') {
    const bg = backgrounds[color] || backgrounds.blue;
    return `${bg}${colors.white} ${label} ${backgrounds.reset}${colors.reset}`;
  }

  static table(headers, rows) {
    const widths = headers.map((h, idx) => {
      const cellMax = rows.reduce((max, r) => Math.max(max, String(r[idx] ?? '').length), 0);
      return Math.max(h.length, cellMax);
    });

    const formatRow = (cols) => '  ' + cols.map((c, idx) => {
      const str = String(c ?? '');
      return idx === cols.length - 1 ? str : str.padEnd(widths[idx]);
    }).join('  ');
    const separator = '  ' + widths.map(w => '-'.repeat(w)).join('  ');

    return [
      formatRow(headers),
      separator,
      ...rows.map(formatRow)
    ].join('\n');
  }

  static info(msg) {
    const clean = String(msg || '').trimEnd();
    console.log(`\n ${Terminal.badge('INFO', 'blue')} ${clean}\n`);
  }

  static success(msg) {
    const clean = String(msg || '').trimEnd();
    console.log(`\n ${Terminal.badge('OK', 'green')} ${clean}\n`);
  }

  static error(msg) {
    const clean = String(msg || '').trimEnd();
    console.error(`\n ${Terminal.badge('ERROR', 'red')} ${clean}\n`);
  }

  static warn(msg) {
    const clean = String(msg || '').trimEnd();
    console.error(`\n ${Terminal.badge('WARN', 'yellow')} ${clean}\n`);
  }

  static log(msg) {
    console.log(msg);
  }

  static header(action) {
    Terminal.info(action);
  }

  static formatDuration(durationMs) {
    if (durationMs === null || durationMs === undefined) return '';
    const ms = typeof durationMs === 'number' ? durationMs.toFixed(2) : String(durationMs);
    return ` (${ms}ms)`;
  }

  static item(name, status = 'ok', options = {}) {
    const norm = String(status).toLowerCase();
    let badge = Terminal.badge('OK', 'green');
    if (norm === 'error' || norm === 'failed' || norm === 'fail') {
      badge = Terminal.badge('ERROR', 'red');
    } else if (norm === 'warn' || norm === 'warning') {
      badge = Terminal.badge('WARN', 'yellow');
    } else if (norm === 'skip' || norm === 'skipped') {
      badge = Terminal.badge('SKIP', 'yellow');
    } else if (norm === 'pending') {
      badge = Terminal.badge('PENDING', 'yellow');
    }

    const indent = options.indent || '  ';
    const cleanName = String(name || '').trim();
    const width = options.width || 60;
    const dotsCount = Math.max(width - cleanName.length, 2);
    const dots = `${colors.content_d}${'.'.repeat(dotsCount)}${colors.reset}`;
    const tag = options.tag ? ` ${colors.content_d}${options.tag}${colors.reset}` : '';
    const dur = Terminal.formatDuration(options.durationMs);
    const durationStr = dur ? ` ${colors.content_d}${dur.trimStart()}${colors.reset}` : '';
    console.log(`${indent}${cleanName} ${dots} ${badge}${tag}${durationStr}`);
  }

  static completion(summary, durationMs = null) {
    Terminal.success(`${summary}${Terminal.formatDuration(durationMs)}`);
  }

  static completionError(summary, durationMs = null) {
    Terminal.error(`${summary}${Terminal.formatDuration(durationMs)}`);
  }

  static clearLine() {
    if (process.stdout.isTTY) {
      process.stdout.write('\r\x1b[K');
    }
  }

  static progress(label, percent = null) {
    if (!process.stdout.isTTY) return;
    const clean = String(label || '').trim();
    const pct = percent !== null && percent !== undefined ? ` (${percent}%)` : '';
    process.stdout.write(`\r  ${colors.content_d}${clean}${colors.reset}${pct}\x1b[K`);
  }

  static formatTimestamp(date = new Date()) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
  }

  static stripColors(str) {
    return String(str || '').replace(/\x1b\[[0-9;]*m/g, '');
  }

  static #detectLanIp() {
    try {
      const interfaces = os.networkInterfaces();
      for (const name of Object.keys(interfaces)) {
        for (const net of interfaces[name]) {
          const isV4 = net.family === 'IPv4' || net.family === 4;
          if (isV4 && !net.internal) {
            return net.address;
          }
        }
      }
    } catch { }
    return null;
  }

  static startupBanner(url, port, host = null) {
    const stripped = (url || '').replace(/\/+$/, '');
    const cleanUrl = `${stripped.replace(/:\d+$/, '')}:${port}`;
    let lanLine = `${backgrounds.content_d}${colors.white}  LAN  ${backgrounds.reset}${colors.reset}    ${colors.content_d}use ${styles.bold}--host${styles.reset} ${colors.content_d}to expose${colors.reset}`;
    if (host === '0.0.0.0') {
      const lanIp = Terminal.#detectLanIp() || '127.0.0.1';
      lanLine = `${backgrounds.orange}${colors.white}  LAN  ${backgrounds.reset}${colors.reset}    ${colors.content}${styles.bold}http://${lanIp}:${port}${styles.reset}${colors.reset}`;
    }

    console.log(`
⠀⠀⠀⠀⠀⠀⠀⠀ ${colors.accent}⢀⡤⠚⠁⠉⠲⣄ ${colors.reset}
 ⠀⠀⠀⠀⠀⠀⠀ ${colors.accent}⣿⣶⣄⠀⢀⡴⠚⢹${colors.reset}       ${colors.accent}${styles.bold}dframework${styles.reset}${colors.reset}            ${colors.content_d}elegant by default${colors.reset}
 ⠀⠀${colors.accent}⣠⣴⣶⣶⣤⡴⣿⣿⣿⣿⠀⠀⠀⢹${colors.reset}       ${colors.content_d}────────────────────────────────────────${colors.reset}
 ${colors.accent}⢠⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⢀⡴⠚⠁${colors.reset}       
 ${colors.accent}⣿⣿⣿⣿⡿⠻⣿⣿⣿⡿⠛⠉⠙⠶⣀⠀${colors.reset}       ${backgrounds.accent}${colors.white} LOCAL ${backgrounds.reset}${colors.reset}    ${colors.content}${styles.bold}${cleanUrl}${styles.reset}${colors.reset}
 ${colors.accent}⣿⣿⣿⣿⣇⠀⠀ ⣿⣶⣄⠀⢀⣤⠚⢻${colors.reset}       ${lanLine}
 ${colors.accent}⠘⣿⣿⣿⣿⣷⣄ ⣿⣿⣿⣿⠀⠀⠀⢹${colors.reset}       
 ⠀${colors.accent}⠈⢿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠀⠀⠀⢹${colors.reset}       ${colors.content_d}────────────────────────────────────────${colors.reset}
 ⠀⠀⠀⠀${colors.accent}⠉⠻⣿⣿⣿⣿⣿⣿⠀⠀⠀⢹${colors.reset}       ${colors.content}ctrl+c to stop the server${colors.reset}
 ⠀⠀⠀⠀⠀⠀⠀⠀${colors.accent}⠙⠿⣿⣿⢀⡤⠒⠉${colors.reset}
`);
  }

  static tinkerBanner(env) {
    console.log(`
⠀⠀⠀⠀⠀⠀⠀⠀ ${colors.accent}⢀⡤⠚⠁⠉⠲⣄ ${colors.reset}
 ⠀⠀⠀⠀⠀⠀⠀ ${colors.accent}⣿⣶⣄⠀⢀⡴⠚⢹${colors.reset}       ${colors.accent}${styles.bold}dframework${styles.reset}${colors.reset}            ${colors.content_d}elegant by default${colors.reset}
 ⠀⠀${colors.accent}⣠⣴⣶⣶⣤⡴⣿⣿⣿⣿⠀⠀⠀⢹${colors.reset}       ${colors.content}tinker shell${colors.reset}
 ${colors.accent}⢠⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⢀⡴⠚⠁${colors.reset}       ${colors.content_d}────────────────────────────────────────${colors.reset}
 ${colors.accent}⣿⣿⣿⣿⡿⠻⣿⣿⣿⡿⠛⠉⠙⠶⣀⠀${colors.reset}       
 ${colors.accent}⣿⣿⣿⣿⣇⠀⠀ ⣿⣶⣄⠀⢀⣤⠚⢻${colors.reset}       ${backgrounds.accent}${colors.white} ENV ${backgrounds.reset}${colors.reset}    ${colors.content}${styles.bold}${env}${styles.reset}${colors.reset}
 ${colors.accent}⠘⣿⣿⣿⣿⣷⣄ ⣿⣿⣿⣿⠀⠀⠀⢹${colors.reset}       
 ⠀${colors.accent}⠈⢿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠀⠀⠀⢹${colors.reset}       ${colors.content_d}────────────────────────────────────────${colors.reset}
 ⠀⠀⠀⠀${colors.accent}⠉⠻⣿⣿⣿⣿⣿⣿⠀⠀⠀⢹${colors.reset}       ${colors.content}ctrl+c or .exit to close${colors.reset}
 ⠀⠀⠀⠀⠀⠀⠀⠀${colors.accent}⠙⠿⣿⣿⢀⡤⠒⠉${colors.reset}
`);
  }

  static get backgrounds() { return backgrounds; }
  static get colors() { return colors; }
}