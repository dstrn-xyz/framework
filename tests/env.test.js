/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';

describe('Env', () => {
  let tmpDir, envFile;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-env-'));
    envFile = path.join(tmpDir, '.env');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function loadEnv(content) {
    await fs.writeFile(envFile, content, 'utf8');
    const Env = (await import(`../core/support/Env.js?t=${Date.now()}`)).default;
    Env.reload(envFile);
    return Env;
  }

  it('parses basic KEY=value', async () => {
    const Env = await loadEnv('APP_NAME=TestApp\nAPP_PORT=3000');
    assert.equal(Env.value('APP_NAME'), 'TestApp');
  });

  it('coerces true/false to boolean', async () => {
    const Env = await loadEnv('DEBUG=true\nVERBOSE=false');
    assert.equal(Env.value('DEBUG'), true);
    assert.equal(Env.value('VERBOSE'), false);
  });

  it('coerces unquoted integers and null while keeping non integers as strings', async () => {
    const Env = await loadEnv('PORT=8080\nCOUNT=-5\nPI=3.14\nVAL=null\nQUOTED_PORT="8080"\nQUOTED_BOOL="true"');
    assert.equal(Env.value('PORT'), 8080);
    assert.equal(Env.value('COUNT'), -5);
    assert.equal(Env.value('PI'), '3.14');
    assert.equal(Env.value('VAL'), null);
    assert.equal(Env.value('QUOTED_PORT'), '8080');
    assert.equal(Env.value('QUOTED_BOOL'), 'true');
  });

  it('strips double quotes', async () => {
    const Env = await loadEnv('NAME="hello from dframework"');
    assert.equal(Env.value('NAME'), 'hello from dframework');
  });

  it('strips single quotes', async () => {
    const Env = await loadEnv("NAME='hello from dframework'");
    assert.equal(Env.value('NAME'), 'hello from dframework');
  });

  it('returns fallback for missing key', async () => {
    const Env = await loadEnv('');
    assert.equal(Env.value('MISSING', 'default'), 'default');
  });

  it('returns null for missing key without fallback', async () => {
    const Env = await loadEnv('');
    assert.equal(Env.value('MISSING'), null);
  });

  it('reload clears old values and loads new', async () => {
    const Env = await loadEnv('KEY=old');
    assert.equal(Env.value('KEY'), 'old');

    await fs.writeFile(envFile, 'KEY=new\nEXTRA=yes', 'utf8');
    Env.reload(envFile);
    assert.equal(Env.value('KEY'), 'new');
  });

  it('does not strip unpaired quotes', async () => {
    const Env = await loadEnv('KEY=plain"noquote');
    assert.equal(Env.value('KEY'), 'plain"noquote');
  });

  it('does not strip mismatched quote pair', async () => {
    const Env = await loadEnv("KEY=\"mixed'end'");
    assert.equal(Env.value('KEY'), "\"mixed'end'");
  });

  it('strips paired single quotes when value contains inner double quotes', async () => {
    const Env = await loadEnv("KEY='said \"hi\"'");
    assert.equal(Env.value('KEY'), 'said "hi"');
  });

  it('does not strip if only leading quote', async () => {
    const Env = await loadEnv('KEY="unterminated');
    assert.equal(Env.value('KEY'), '"unterminated');
  });

  it('does not strip if only trailing quote', async () => {
    const Env = await loadEnv('KEY=trailing only"');
    assert.equal(Env.value('KEY'), 'trailing only"');
  });

  it('parses long strings without backtracking and safely ignores unterminated quotes', async () => {
    const longUnterminated = 'LONG_KEY="' + 'a'.repeat(50000);
    const Env = await loadEnv(longUnterminated);
    const val = Env.value('LONG_KEY');
    assert.ok(val.startsWith('"aaaa'));
  });

  it('correctly trims and unwraps matching quotes', async () => {
    const Env = await loadEnv('QUOTED="wrapped value"\nSINGLE=\'single wrapped\'');
    assert.equal(Env.value('QUOTED'), 'wrapped value');
    assert.equal(Env.value('SINGLE'), 'single wrapped');
  });

  it('parses files with windows crlf line endings accurately', async () => {
    const Env = await loadEnv('PORT=3000\r\nDEBUG=true\r\nNAME="hello world"\r\nFLAG=false\r\nNULL_VAL=null\r\n');
    assert.strictEqual(Env.value('PORT'), 3000);
    assert.strictEqual(Env.value('DEBUG'), true);
    assert.strictEqual(Env.value('NAME'), 'hello world');
    assert.strictEqual(Env.value('FLAG'), false);
    assert.strictEqual(Env.value('NULL_VAL'), null);
  });

  it('trims trailing whitespace from unquoted values', async () => {
    const Env = await loadEnv('FOO=bar   \nNUM=123   ');
    assert.strictEqual(Env.value('FOO'), 'bar');
    assert.strictEqual(Env.value('NUM'), 123);
  });

  it('strips quotes from values with trailing whitespace', async () => {
    const Env = await loadEnv('FOO="bar"   \nBAZ=\'qux\'   ');
    assert.strictEqual(Env.value('FOO'), 'bar');
    assert.strictEqual(Env.value('BAZ'), 'qux');
  });

  it('strips unquoted inline comments from env values', async () => {
    const Env = await loadEnv('APP_DEBUG=false # local only\nDB_PORT=3306 # mysql port\nSECRET="key#123" # secret\nNAME=app # name');
    assert.strictEqual(Env.value('APP_DEBUG'), false);
    assert.strictEqual(Env.value('DB_PORT'), 3306);
    assert.strictEqual(Env.value('SECRET'), 'key#123');
    assert.strictEqual(Env.value('NAME'), 'app');
  });

  it('handles empty variable definitions with trailing inline comments', async () => {
    const Env = await loadEnv('DB_PASSWORD= # local blank password\nEMPTY_VAL=   # comment');
    assert.strictEqual(Env.value('DB_PASSWORD'), '');
    assert.strictEqual(Env.value('EMPTY_VAL'), '');
  });

  it('preserves hash characters in unquoted values without preceding whitespace', async () => {
    const Env = await loadEnv('DB_PASS=secret#123\nHEX_COLOR=#ff0000\nAPP_URL=http://localhost:8250/#/dashboard\nWITH_COMMENT=secret#123 # trailing');
    assert.strictEqual(Env.value('DB_PASS'), 'secret#123');
    assert.strictEqual(Env.value('HEX_COLOR'), '#ff0000');
    assert.strictEqual(Env.value('APP_URL'), 'http://localhost:8250/#/dashboard');
    assert.strictEqual(Env.value('WITH_COMMENT'), 'secret#123');
  });

  it('parses primitives from process.env fallbacks', async () => {
    const Env = await loadEnv('EXISTING=ok');
    process.env.TEST_INJECTED_BOOL = 'false';
    process.env.TEST_INJECTED_NUM = '8080';
    process.env.TEST_INJECTED_NULL = 'null';
    process.env.TEST_INJECTED_STR = 'somestring';

    try {
      assert.strictEqual(Env.value('TEST_INJECTED_BOOL'), false);
      assert.strictEqual(Env.value('TEST_INJECTED_NUM'), 8080);
      assert.strictEqual(Env.value('TEST_INJECTED_NULL'), null);
      assert.strictEqual(Env.value('TEST_INJECTED_STR'), 'somestring');
    } finally {
      delete process.env.TEST_INJECTED_BOOL;
      delete process.env.TEST_INJECTED_NUM;
      delete process.env.TEST_INJECTED_NULL;
      delete process.env.TEST_INJECTED_STR;
    }
  });

  it('does not leak prototype properties', async () => {
    const Env = await loadEnv('APP_NAME=dframework');
    assert.strictEqual(Env.value('toString'), null);
    assert.strictEqual(Env.value('toString', 'default_val'), 'default_val');
    assert.strictEqual(Env.value('valueOf'), null);
  });

  it('parses lines with leading whitespace or indentation', async () => {
    const Env = await loadEnv('  INDENTED_KEY=indented_val\n\tTABBED_KEY=tabbed_val');
    assert.strictEqual(Env.value('INDENTED_KEY'), 'indented_val');
    assert.strictEqual(Env.value('TABBED_KEY'), 'tabbed_val');
  });

  it('parses export prefixed keys', async () => {
    const Env = await loadEnv('export FOO=bar\nexport  SPACED=baz\nPLAIN=qux');
    assert.equal(Env.value('FOO'), 'bar');
    assert.equal(Env.value('SPACED'), 'baz');
    assert.equal(Env.value('PLAIN'), 'qux');
  });

  it('parses multiline double quoted values', async () => {
    const Env = await loadEnv('MULTI="line1\nline2\nline3"\nAFTER=ok');
    assert.equal(Env.value('MULTI'), 'line1\nline2\nline3');
    assert.equal(Env.value('AFTER'), 'ok');
  });

  it('keeps leading zero digit strings as strings', async () => {
    const Env = await loadEnv('CODE=00123\nZERO=0\nNEG=-00123\nPLAIN=123');
    assert.strictEqual(Env.value('CODE'), '00123');
    assert.strictEqual(Env.value('ZERO'), 0);
    assert.strictEqual(Env.value('NEG'), '-00123');
    assert.strictEqual(Env.value('PLAIN'), 123);
  });

  it('parses booleans case insensitively agreeing with parseBoolean', async () => {
    const Env = await loadEnv('A=FALSE\nB=True\nC=fAlSe');
    assert.strictEqual(Env.value('A'), false);
    assert.strictEqual(Env.value('B'), true);
    assert.strictEqual(Env.value('C'), false);
    assert.strictEqual(Env.parseBoolean('FALSE'), false);
  });

  it('does not load cwd env at import time', async () => {
    await fs.writeFile(envFile, 'IMPORT_ONLY=should_not_load\n', 'utf8');
    const origCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const Env = (await import(`../core/support/Env.js?t=import-${Date.now()}`)).default;
      assert.equal(Env.value('IMPORT_ONLY'), null);
      Env.load(envFile);
      assert.equal(Env.value('IMPORT_ONLY'), 'should_not_load');
    } finally {
      process.chdir(origCwd);
    }
  });

  it('resolveEnvName applies the app rule', async () => {
    const Env = await loadEnv('');
    assert.equal(Env.resolveEnvName('local'), 'local');
    assert.equal(Env.resolveEnvName('production'), 'production');
    assert.equal(Env.resolveEnvName('testing'), 'testing');
    assert.equal(Env.resolveEnvName(undefined), 'production');
    assert.equal(Env.resolveEnvName(null), 'production');
    assert.equal(Env.resolveEnvName('staging'), 'production');
  });

  it('resolveEnvFile selects .env.testing only when APP_ENV is testing', async () => {
    const Env = await loadEnv('');
    const origAppEnv = process.env.APP_ENV;
    try {
      delete process.env.APP_ENV;
      assert.equal(Env.resolveEnvFile(tmpDir), path.join(tmpDir, '.env'));
      process.env.APP_ENV = 'production';
      assert.equal(Env.resolveEnvFile(tmpDir), path.join(tmpDir, '.env'));
      process.env.APP_ENV = 'testing';
      assert.equal(Env.resolveEnvFile(tmpDir), path.join(tmpDir, '.env.testing'));
    } finally {
      if (origAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = origAppEnv;
    }
  });

  it('loadedEnvKeys lists keys loaded from the env file', async () => {
    const Env = await loadEnv('ALPHA=1\nBETA=2');
    assert.deepEqual([...Env.loadedEnvKeys()].sort(), ['ALPHA', 'BETA']);
    const snapshot = Env.loadedEnvKeys();
    snapshot.push('JUNK');
    snapshot.length = 0;
    assert.deepEqual([...Env.loadedEnvKeys()].sort(), ['ALPHA', 'BETA'], 'mutating the returned array must not corrupt internal state');
    Env.reload(path.join(tmpDir, 'does-not-exist.env'));
    assert.deepEqual(Env.loadedEnvKeys(), []);
  });

  it('resolveEnvName warns once per load and reload resets the latch', async () => {
    const Env = await loadEnv('A=1');
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (m) => warnings.push(String(m));
    try {
      Env.resolveEnvName('staging');
      Env.resolveEnvName('staging');
      assert.equal(warnings.length, 1);
      Env.reload(envFile);
      Env.resolveEnvName('staging');
      assert.equal(warnings.length, 2);
    } finally {
      console.warn = origWarn;
    }
  });

  it('preserves existing host process.env variables over file defaults', async () => {
    process.env.CONTAINER_PORT = '9000';
    try {
      const Env = await loadEnv('CONTAINER_PORT=3000\nLOCAL_PORT=4000');
      assert.strictEqual(Env.value('CONTAINER_PORT'), 9000);
      assert.strictEqual(process.env.CONTAINER_PORT, '9000');
      assert.strictEqual(Env.value('LOCAL_PORT'), 4000);
      assert.strictEqual(process.env.LOCAL_PORT, '4000');
    } finally {
      delete process.env.CONTAINER_PORT;
    }
  });
});