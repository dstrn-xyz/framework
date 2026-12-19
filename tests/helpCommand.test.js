/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HelpCommand from '../console/commands/HelpCommand.js';

function capture() {
  const lines = [];
  const origLog = console.log;
  console.log = (msg) => { lines.push(String(msg)); };
  return lines;
}

describe('HelpCommand render by Kernel.commands', () => {
  it('iterates the registry and surfaces migrate:status', async () => {
    const instance = new HelpCommand();
    const lines = capture();
    const origLog = console.log;

    let code;
    try {
      code = await instance.handle();
    } finally {
      console.log = origLog;
    }

    assert.equal(code, 0);
    const joined = lines.join('\n');
    assert.ok(joined.includes('migrate:status'), 'migrate:status should be rendered');
    assert.ok(joined.includes('version'), 'version should be rendered');
    assert.ok(joined.includes('aliases:'), 'aliases section should be rendered');
    assert.ok(joined.includes('-v, --version'), '-v, --version should be documented');
    assert.ok(joined.includes('-h, --help'), '-h, --help should be documented');
  });

  it('renders command specific help when argument is provided', async () => {
    const instance = new HelpCommand();
    const lines = capture();
    const origLog = console.log;

    let code;
    try {
      code = await instance.handle(['serve']);
    } finally {
      console.log = origLog;
    }

    assert.equal(code, 0);
    const joined = lines.join('\n');
    assert.ok(joined.includes('usage: dstrn serve'));
    assert.ok(joined.includes('description:'));
    assert.ok(joined.includes('run the application server'));
    assert.ok(joined.includes('--port='));
  });

  it('kernel maps --help and --version to ungated commands', async () => {
    const { default: Kernel } = await import('../console/Kernel.js');
    assert.ok(Kernel.ungatedCommands.has('--help'));
    assert.ok(Kernel.ungatedCommands.has('--version'));
    assert.ok(Kernel.commands['--help']);
    assert.ok(Kernel.commands['--version']);
  });

  it('does not treat positional parameter tokens as options', async () => {
    const instance = new HelpCommand();
    const lines = capture();
    const origLog = console.log;

    let code;
    try {
      code = await instance.handle(['cert']);
    } finally {
      console.log = origLog;
    }

    assert.equal(code, 0);
    const joined = lines.join('\n');
    assert.ok(joined.includes('usage: dstrn cert {action'));
    assert.ok(!joined.includes('--action'));
  });
});