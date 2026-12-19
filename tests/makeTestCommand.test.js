/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import MakeTestCommand from '../console/commands/Generators/MakeTestCommand.js';

describe('make test command', () => {
  it('scaffolds feature test by default', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-test-'));
    const origCwd = process.cwd();

    try {
      process.chdir(tmpDir);
      const cmd = new MakeTestCommand();
      const res = cmd.handle(['User']);

      const expectedPath = path.join(tmpDir, 'tests', 'feature', 'UserTest.test.js');
      assert.ok(fs.existsSync(expectedPath));

      const content = fs.readFileSync(expectedPath, 'utf8');
      assert.ok(content.includes("from 'dframework/testing'"));
      assert.ok(content.includes('Tester'));
    } finally {
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('scaffolds browser test when option is provided', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-test-'));
    const origCwd = process.cwd();

    try {
      process.chdir(tmpDir);
      const cmd = new MakeTestCommand();
      cmd.handle(['Login', '--browser']);

      const expectedPath = path.join(tmpDir, 'tests', 'browser', 'LoginTest.test.js');
      assert.ok(fs.existsSync(expectedPath));

      const content = fs.readFileSync(expectedPath, 'utf8');
      assert.ok(content.includes('browse'));
    } finally {
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('scaffolds unit test when option is provided', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-test-'));
    const origCwd = process.cwd();

    try {
      process.chdir(tmpDir);
      const cmd = new MakeTestCommand();
      cmd.handle(['Calculator', '--unit']);

      const expectedPath = path.join(tmpDir, 'tests', 'unit', 'CalculatorTest.test.js');
      assert.ok(fs.existsSync(expectedPath));

      const content = fs.readFileSync(expectedPath, 'utf8');
      assert.ok(content.includes("from 'dframework/testing'"));
      assert.ok(!content.includes('testApp'));
    } finally {
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles subdirectories and preserves test suffix', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-test-'));
    const origCwd = process.cwd();

    try {
      process.chdir(tmpDir);
      const cmd = new MakeTestCommand();
      cmd.handle(['Auth/RegistrationTest.test.js']);

      const expectedPath = path.join(tmpDir, 'tests', 'feature', 'Auth', 'RegistrationTest.test.js');
      assert.ok(fs.existsSync(expectedPath));
    } finally {
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
