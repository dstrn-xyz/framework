/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sqliteFlagArgs } from '../core/support/SqliteFlag.js';

const packageRoot = path.resolve(import.meta.dirname, '..');
const userArgs = process.argv.slice(2);
const useCoverage = userArgs.includes('--coverage');
const testTargets = userArgs.filter(arg => arg !== '--coverage');
const flags = [...sqliteFlagArgs()];
if (useCoverage) flags.push('--experimental-test-coverage');
const parsedTimeout = Number.parseInt(process.env.DFRAMEWORK_TEST_TIMEOUT_MS || '', 10);
const testTimeoutMs = Number.isInteger(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 120000;
// the timeout bounds one test file process so a hung test or a leaked handle fails instead of hanging the suite
flags.push(`--test-timeout=${testTimeoutMs}`);

const targets = testTargets.length > 0 ? testTargets : ['tests/*.test.js'];
// no env option so caller env including CI passes through to the test process unchanged
const result = spawnSync(process.execPath, [...flags, '--test', ...targets], {
  stdio: 'inherit',
  cwd: packageRoot,
  timeout: testTimeoutMs,
  killSignal: 'SIGKILL',
  detached: true
});

if (result.pid) {
  try {
    process.kill(-result.pid, 'SIGKILL');
  } catch (err) {
    if (err.code !== 'ESRCH') throw err;
  }
}

if (result.error) {
  console.error(`test runner failed: ${result.error.message}${result.signal ? ` (signal ${result.signal})` : ''}`);
  process.exit(1);
}
if (result.signal) {
  console.error(`test runner terminated by signal ${result.signal}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
