/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import GraphCommand from '../console/commands/Architecture/GraphCommand.js';

let tmpDir;
let originalCwd;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-graph-test '));
  originalCwd = process.cwd();
  process.chdir(tmpDir);
}

function teardown() {
  process.chdir(originalCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function write(relPath, content) {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

describe('GraphCommand', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('renders separate sections for http routes and socket routes', async () => {
    write('routes/web.js', `
      Route.get('/feed', 'FeedController@index');
    `);

    write('routes/wire.js', `
      Socket.on('chat:message', 'ChatController@message');
    `);

    write('controllers/FeedController.js', `
      export default class FeedController {
        async index() { return null; }
      }
    `);

    write('controllers/ChatController.js', `
      export default class ChatController {
        async message() { return null; }
      }
    `);

    const command = new GraphCommand();
    const logs = [];
    const origLog = console.log;

    console.log = (...args) => {
      logs.push(args.join(' '));
    };

    let code;
    try {
      code = await command.handle([]);
    } finally {
      console.log = origLog;
    }

    assert.equal(code, 0);

    const output = logs.join('\n');
    assert.ok(output.includes('http routes'), `expected output to contain 'http routes', got: ${output}`);
    assert.ok(output.includes('get /feed'), `expected output to contain 'get /feed', got: ${output}`);
    assert.ok(output.includes('socket routes'), `expected output to contain 'socket routes', got: ${output}`);
    assert.ok(output.includes('chat:message'), `expected output to contain 'chat:message', got: ${output}`);
  });
});
