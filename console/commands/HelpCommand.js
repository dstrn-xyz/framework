/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../Command.js';
import Kernel from '../Kernel.js';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export default class HelpCommand extends Command {
  static #SECTION_ORDER = ['commands', 'database', 'generators', 'native', 'architecture', 'system'];
  static #ALIASES = new Set(['-v', '-h', '--version', '--help']);
  static #kernelDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  static #parseSignature(sig, fallbackKey) {
    if (!sig) return { usage: fallbackKey, options: [] };
    const parts = sig.split(/\s+/).filter(Boolean);
    const usage = [parts[0]];
    const options = [];
    const optionTokens = [];

    for (let i = 1; i < parts.length; i++) {
      const tok = parts[i];
      if (tok.startsWith('{--')) {
        let full = tok;
        while (i < parts.length - 1 && !full.endsWith('}')) {
          full += ' ' + parts[++i];
        }
        optionTokens.push(full);
      } else {
        usage.push(tok);
      }
    }

    for (const tok of optionTokens) {
      const inner = tok.slice(1, -1).trim();
      const isFlag = !inner.includes('=');
      const name = inner.split(/[:=]/)[0].trim().replace(/^--/, '');
      const label = isFlag ? `--${name}` : `--${name}=`;
      const descMatch = inner.match(/:\s*(.+)$/);
      const desc = descMatch ? descMatch[1].trim() : '';
      options.push({ label, desc });
    }

    return { usage: usage.join(' '), options };
  }
  get signature() {
    return 'help';
  }

  get description() {
    return 'show available dframework commands and their usage';
  }

  async handle(args = []) {
    const targetCmd = args[0];
    if (targetCmd) {
      const entry = await this.#loadEntry(targetCmd);
      if (!entry) {
        this.error(`command "${targetCmd}" not found`);
        return 1;
      }

      this.log(`usage: dstrn ${entry.usage}`);
      if (entry.description) {
        this.log('');
        this.log('description:');
        this.log(`  ${entry.description}`);
      }

      if (entry.options && entry.options.length > 0) {
        this.log('');
        this.log('options:');
        const maxOpt = Math.max(...entry.options.map(o => o.label.length));
        for (const opt of entry.options) {
          const pad = ' '.repeat(Math.max(maxOpt - opt.label.length + 2, 2));
          this.log(`  ${opt.label}${pad}${opt.desc}`);
        }
      }

      return 0;
    }

    this.log('usage: dstrn <command>');

    const seen = new Set();
    const entries = [];
    for (const key of Object.keys(Kernel.commands)) {
      if (HelpCommand.#ALIASES.has(key)) continue;
      const entry = await this.#loadEntry(key);
      if (!entry || seen.has(entry.usage)) continue;
      seen.add(entry.usage);
      entries.push(entry);
    }

    const byGroup = new Map();
    for (const entry of entries) {
      if (!entry) continue;
      const group = entry.group || 'commands';
      if (!byGroup.has(group)) byGroup.set(group, []);
      byGroup.get(group).push(entry);
    }

    const orderedGroups = [
      ...HelpCommand.#SECTION_ORDER.filter(g => byGroup.has(g)),
      ...[...byGroup.keys()].filter(g => !HelpCommand.#SECTION_ORDER.includes(g)).sort()
    ];

    for (const group of orderedGroups) {
      this.log('');
      this.log(`${group}:`);
      const groupEntries = byGroup.get(group);
      const maxSig = Math.max(...groupEntries.map(e => e.usage.length));
      for (const e of groupEntries) {
        const pad = ' '.repeat(Math.max(maxSig - e.usage.length + 2, 2));
        this.log(`  ${e.usage}${pad}${e.description}`);
        const maxOpt = e.options.length > 0 ? Math.max(...e.options.map(o => o.label.length)) : 0;
        for (const opt of e.options) {
          const optPad = ' '.repeat(Math.max(maxOpt - opt.label.length + 2, 2));
          this.log(`    ${opt.label}${optPad}${opt.desc}`);
        }
      }
    }

    this.log('');
    this.log('aliases:');
    this.log('  -v, --version    dstrn version');
    this.log('  -h, --help       dstrn help');

    return 0;
  }

  async #loadEntry(key) {
    const cmdPath = Kernel.commands[key];
    if (!cmdPath) return null;
    const absolute = path.isAbsolute(cmdPath) ? cmdPath : path.resolve(HelpCommand.#kernelDir, cmdPath);
    try {
      const { default: CommandClass } = await import(pathToFileURL(absolute).href);
      const instance = Object.create(CommandClass.prototype);
      const sig = typeof instance.signature === 'string' ? instance.signature : null;
      const desc = typeof instance.description === 'string' ? instance.description : null;
      if (!sig && !desc) return null;
      const group = typeof instance.group === 'string' ? instance.group : 'commands';

      const parsed = HelpCommand.#parseSignature(sig, key);
      return {
        key,
        usage: parsed.usage,
        options: parsed.options,
        description: desc || '',
        group
      };
    } catch (err) {
      this.warn(`failed to load command "${key}": ${err.message}`);
      return null;
    }
  }
}
