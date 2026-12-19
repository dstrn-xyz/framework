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
import DispatchJobCommand from '../console/commands/DispatchJobCommand.js';

let tmpDir;
let originalCwd;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-dispatch-'));
  originalCwd = process.cwd();
  process.chdir(tmpDir);
}

async function teardown() {
  await new Promise(r => setTimeout(r, 60));
  process.chdir(originalCwd);
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {}
}

function run(cmd, args) {
  const logs = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...a) => logs.push(a.join(' '));
  console.error = (...a) => logs.push(a.join(' '));

  return cmd.handle(args).then(
    (code) => {
      console.log = origLog;
      console.error = origError;
      return { exitCodes: [typeof code === 'number' ? code : 0], logs };
    },
    (err) => {
      console.log = origLog;
      console.error = origError;
      throw err;
    }
  );
}

describe('DispatchJobCommand', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('exits with 1 when job name is missing', async () => {
    const cmd = new DispatchJobCommand();
    const result = await run(cmd, []);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('missing job name')));
  });

  it('exits with 1 when job file does not exist', async () => {
    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['NonExistent']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('not found')));
  });

  it('exits with 1 when payload is invalid json', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'jobs', 'SampleJob.js'), 'export default class SampleJob { handle() {} }');

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['SampleJob', '--payload', 'invalid-json']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('--payload must be valid json')));
  });

  it('exits with 1 when job module has no default export', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'jobs', 'NoExportJob.js'), 'export const named = 1;');

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['NoExportJob']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('has no default export')));
  });

  it('exits with 1 when job class misses handle method', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'jobs', 'NoHandleJob.js'), 'export default class NoHandleJob {}');

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['NoHandleJob']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('missing handle() method')));
  });

  it('exits with 1 and logs error when job handle throws', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'jobs', 'FailingJob.js'),
      'export default class FailingJob { async handle() { throw new Error("database timeout"); } }'
    );

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['FailingJob']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('job failed')));
  });

  it('logs dispatching info message and succeeds with clean line break', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'jobs', 'SampleJob.js'),
      'export default class SampleJob { async handle(p) { return { processed: true, p }; } }'
    );

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['SampleJob', '--payload', '{"test":123}']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('dispatching SampleJob')));
    assert.ok(result.logs.some(l => l.includes('job dispatched')));
    assert.ok(result.logs.some(l => l.includes('"processed": true')));
  });

  it('handles --payload={"key":"val"} format', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'jobs', 'PayloadJob.js'),
      'export default class PayloadJob { async handle(p) { return { received: p.key }; } }'
    );

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['PayloadJob', '--payload={"key":"val"}']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('"received": "val"')));
  });

  it('handles payload flag preceding job name argument', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'jobs', 'OrderJob.js'),
      'export default class OrderJob { async handle(p) { return { orderId: p.id }; } }'
    );

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['--payload', '{"id":99}', 'OrderJob']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('"orderId": 99')));
  });

  it('exits with 1 when payload flag is passed without value', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'jobs', 'BarePayloadJob.js'), 'export default class BarePayloadJob { handle() {} }');

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['BarePayloadJob', '--payload']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('--payload must be valid json')));
  });

  it('strips jobs directory prefix and js extension from tab completed path', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'jobs', 'PrefixedJob.js'),
      'export default class PrefixedJob { async handle() { return { ok: true }; } }'
    );

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['jobs/PrefixedJob.js']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('dispatching PrefixedJob')));
  });

  it('propagates tracking id flag to job instance', async () => {
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'jobs', 'TrackedCliJob.js'),
      'export default class TrackedCliJob { async handle() { return { trackingId: this.trackingId, requestId: this.requestId }; } }'
    );

    const cmd = new DispatchJobCommand();
    const result = await run(cmd, ['TrackedCliJob', '--tracking-id=cli-track-123']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('"trackingId": "cli-track-123"')));
  });
});
