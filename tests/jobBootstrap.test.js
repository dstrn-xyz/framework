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
import { bootstrapJobWorker } from '../core/queue/JobBootstrap.js';
import Config from '../core/support/Config.js';
import Env from '../core/support/Env.js';
import { getActiveApp } from './_internals.js';

describe('JobBootstrap worker initialization and lifecycle', () => {
  let tmpDir;
  let originalCwd;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-job-bootstrap-'));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('boots job worker, loads config directory, and registers global facades', async () => {
    const configDir = path.join(tmpDir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'worker.js'),
      'export default { timeout: 45000, maxRetries: 5 };\n'
    );

    const { app, db, cleanup } = await bootstrapJobWorker();

    assert.ok(app);
    assert.equal(Config.get('worker.timeout'), 45000);
    assert.equal(Config.get('worker.maxRetries'), 5);
    assert.equal(globalThis.Config, Config);
    assert.ok(globalThis.Route);
    assert.ok(globalThis.DB);
    assert.ok(globalThis.Auth);
    assert.equal(getActiveApp(), app);

    await cleanup();

    assert.equal(getActiveApp(), null);
    assert.equal(globalThis.Config, undefined);
  });

  it('handles absent config directory gracefully', async () => {
    const { app, cleanup } = await bootstrapJobWorker();
    assert.ok(app);
    await cleanup();
  });

  it('supports repeated bootstrapJobWorker and cleanup cycles in the same process', async () => {
    const first = await bootstrapJobWorker(tmpDir);
    await first.cleanup();

    const second = await bootstrapJobWorker(tmpDir);
    assert.ok(second.app);
    await second.cleanup();
  });

  it('preserves loaded env keys when the resolved env file is missing on rebootstrap', async () => {
    const origAppEnv = process.env.APP_ENV;
    delete process.env.APP_ENV;
    try {
      fs.writeFileSync(path.join(tmpDir, '.env'), 'BOOTSTRAP_PRESERVE=keepme\n');

      const first = await bootstrapJobWorker(tmpDir);
      assert.equal(process.env.BOOTSTRAP_PRESERVE, 'keepme');
      await first.cleanup();

      fs.rmSync(path.join(tmpDir, '.env'));
      const second = await bootstrapJobWorker(tmpDir);
      assert.equal(process.env.BOOTSTRAP_PRESERVE, 'keepme', 'missing resolved file must not wipe earlier loads');
      assert.equal(Env.value('BOOTSTRAP_PRESERVE'), 'keepme');
      await second.cleanup();
    } finally {
      Env.reload(path.join(tmpDir, 'does-not-exist.env'));
      if (origAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = origAppEnv;
    }
  });

  it('boots unchanged with a valid config directory', async () => {
    const configDir = path.join(tmpDir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'valid.js'), 'export default { enabled: true };\n');

    const { app, cleanup } = await bootstrapJobWorker(tmpDir);
    assert.ok(app);
    assert.equal(Config.get('valid.enabled'), true);
    await cleanup();
  });

  it('throws through bootstrap when a config file throws on load', async () => {
    const configDir = path.join(tmpDir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'broken.js'), "throw new Error('config boom');\n");

    await assert.rejects(
      bootstrapJobWorker(tmpDir),
      /failed to load config files: broken\.js: config boom/
    );
  });

  it('throws through bootstrap when a config file has no default export', async () => {
    const configDir = path.join(tmpDir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'nodefault.js'), 'export const named = 1;\n');

    await assert.rejects(
      bootstrapJobWorker(tmpDir),
      /failed to load config files: nodefault\.js: missing default export/
    );
  });
});
