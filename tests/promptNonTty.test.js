/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const harness = `
import { confirmSelect } from '${path.resolve(process.cwd(), 'console/Prompt.js')}';

const result = await confirmSelect('proceed?');
process.stdout.write('resolved:' + String(result));
process.exit(0);
`;

describe('Prompt confirmSelect in non tty', () => {
  it('resolves false when stdin is not a tty instead of throwing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-prompt-'));
    const scriptPath = path.join(tmp, 'harness.mjs');
    fs.writeFileSync(scriptPath, harness);

    try {
      const child = spawnSync(process.execPath, ['--input-type=module', '--eval', fs.readFileSync(scriptPath, 'utf8')], {
        stdio: ['pipe', 'pipe', 'pipe'],
        cwd: process.cwd(),
        timeout: 8000
      });

      const out = (child.stdout?.toString() || '') + (child.stderr?.toString() || '');
      assert.equal(child.status, 0, `child exited ${child.status}, output: ${out}`);
      assert.match(out, /resolved:false/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('resolves true on y keypress', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-prompt-y-'));
    const scriptPath = path.join(tmp, 'harness.mjs');
    const keyHarness = `
import { confirmSelect } from '${path.resolve(process.cwd(), 'console/Prompt.js')}';
process.stdin.isTTY = true;
process.stdin.setRawMode = () => {};
const promise = confirmSelect('proceed?');
process.stdin.emit('keypress', 'y', { name: 'y', sequence: 'y' });
const result = await promise;
process.stdout.write('resolved:' + String(result));
process.exit(0);
`;
    fs.writeFileSync(scriptPath, keyHarness);

    try {
      const child = spawnSync(process.execPath, ['--input-type=module', '--eval', fs.readFileSync(scriptPath, 'utf8')], {
        stdio: ['pipe', 'pipe', 'pipe'],
        cwd: process.cwd(),
        timeout: 8000
      });

      const out = (child.stdout?.toString() || '') + (child.stderr?.toString() || '');
      assert.equal(child.status, 0, `child exited ${child.status}, output: ${out}`);
      assert.match(out, /resolved:true/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('resolves false on n keypress', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-prompt-n-'));
    const scriptPath = path.join(tmp, 'harness.mjs');
    const keyHarness = `
import { confirmSelect } from '${path.resolve(process.cwd(), 'console/Prompt.js')}';
process.stdin.isTTY = true;
process.stdin.setRawMode = () => {};
const promise = confirmSelect('proceed?');
process.stdin.emit('keypress', 'n', { name: 'n', sequence: 'n' });
const result = await promise;
process.stdout.write('resolved:' + String(result));
process.exit(0);
`;
    fs.writeFileSync(scriptPath, keyHarness);

    try {
      const child = spawnSync(process.execPath, ['--input-type=module', '--eval', fs.readFileSync(scriptPath, 'utf8')], {
        stdio: ['pipe', 'pipe', 'pipe'],
        cwd: process.cwd(),
        timeout: 8000
      });

      const out = (child.stdout?.toString() || '') + (child.stderr?.toString() || '');
      assert.equal(child.status, 0, `child exited ${child.status}, output: ${out}`);
      assert.match(out, /resolved:false/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});