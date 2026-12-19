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
import Kernel from '../console/Kernel.js';
import DeployCommand from '../console/commands/System/DeployCommand.js';
import { deployOps } from './_internals.js';

describe('DeployCommand', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-deploy-test-'));
  });

  afterEach(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('is registered in Kernel.commands', () => {
    assert.ok(Kernel.commands['deploy'], 'deploy command should be registered in Kernel.commands');
    assert.ok(Kernel.commands['cert:obtain'], 'cert:obtain should be registered in Kernel.commands');
    assert.ok(Kernel.commands['cert:renew'], 'cert:renew should be registered in Kernel.commands');
    assert.ok(Kernel.commands['cert:status'], 'cert:status should be registered in Kernel.commands');
  });

  it('parses arguments correctly', () => {
    const cmd = new DeployCommand();
    const parsed = deployOps(cmd).parseArgs([
      '--domain=test.dstrn.xyz,admin.dstrn.xyz',
      '--port=9000',
      '--user=deployer',
      '--dir=/var/www/app',
      '--email=admin@dstrn.xyz',
      '--proxy',
      '--dry-run'
    ]);

    assert.deepStrictEqual(parsed.domain, ['test.dstrn.xyz', 'admin.dstrn.xyz']);
    assert.strictEqual(parsed.port, 9000);
    assert.strictEqual(parsed.user, 'deployer');
    assert.strictEqual(parsed.dir, '/var/www/app');
    assert.strictEqual(parsed.email, 'admin@dstrn.xyz');
    assert.strictEqual(parsed.proxy, true);
    assert.strictEqual(parsed.dryRun, true);
  });

  it('rejects invalid or partially numeric ports in _parseArgs', () => {
    const cmd = new DeployCommand();
    assert.throws(() => deployOps(cmd).parseArgs(['--port=80abc']), /invalid port "80abc"/);
    assert.throws(() => deployOps(cmd).parseArgs(['--port=0']), /invalid port "0"/);
    assert.throws(() => deployOps(cmd).parseArgs(['--port=70000']), /invalid port "70000"/);
  });

  it('returns exit code 1 on invalid arguments', async () => {
    const cmd = new DeployCommand();
    const errors = [];
    cmd.error = (msg) => { errors.push(msg); };
    const code = await cmd.handle(['--port=80abc']);
    assert.strictEqual(code, 1);
    assert.match(errors[0], /invalid port "80abc"/);
  });

  it('generates direct bare metal systemd service and renewal units locally in deploy/', async () => {
    const cmd = new DeployCommand();
    const appDir = path.join(tmpDir, 'my-test-app');
    fs.mkdirSync(appDir, { recursive: true });

    const certsDir = path.join(appDir, 'storage', 'certs', 'api.mytestapp.com');
    fs.mkdirSync(certsDir, { recursive: true });
    fs.writeFileSync(path.join(certsDir, 'cert.pem'), 'dummy-cert');
    fs.writeFileSync(path.join(certsDir, 'key.pem'), 'dummy-key');

    await cmd.handle([
      `--dir=${appDir}`,
      '--domain=api.mytestapp.com',
      '--user=testuser',
      '--email=admin@mytestapp.com'
    ]);

    const deployDir = path.join(appDir, 'deploy');
    assert.ok(fs.existsSync(deployDir), 'deploy directory should be created');

    const servicePath = path.join(deployDir, 'dframework-my-test-app.service');
    assert.ok(fs.existsSync(servicePath), 'systemd service file should exist');
    const serviceContent = fs.readFileSync(servicePath, 'utf8');
    assert.ok(serviceContent.includes('User=testuser'), 'Service file should set user');
    assert.ok(serviceContent.includes(`WorkingDirectory=${appDir}`), 'Service file should set working directory');
    const expectedCliPath = path.join(appDir, 'node_modules', 'dframework', 'bin', 'cli.js');
    assert.ok(serviceContent.includes(`${expectedCliPath} serve`), 'Service file should run cli.js serve');

    const timerPath = path.join(deployDir, 'dframework-my-test-app-renew.timer');
    assert.ok(fs.existsSync(timerPath), 'renewal timer should exist');

    const renewServicePath = path.join(deployDir, 'dframework-my-test-app-renew.service');
    assert.ok(fs.existsSync(renewServicePath), 'renewal service should exist');
    const renewContent = fs.readFileSync(renewServicePath, 'utf8');
    assert.ok(renewContent.includes(`${expectedCliPath} cert:renew`), 'renewal service should invoke cert:renew');

    const envPath = path.join(appDir, '.env');
    assert.ok(fs.existsSync(envPath), '.env file should be ensured');
    const envContent = fs.readFileSync(envPath, 'utf8');
    assert.ok(envContent.includes('APP_KEY='), '.env file should contain APP_KEY');
  });

  it('generates Caddyfile and systemd service file when --proxy is passed', async () => {
    const cmd = new DeployCommand();
    const appDir = path.join(tmpDir, 'proxy-test-app');
    fs.mkdirSync(appDir, { recursive: true });

    await cmd.handle([
      `--dir=${appDir}`,
      '--domain=api.mytestapp.com',
      '--port=8080',
      '--user=testuser',
      '--proxy'
    ]);

    const deployDir = path.join(appDir, 'deploy');
    const caddyPath = path.join(deployDir, 'Caddyfile');
    assert.ok(fs.existsSync(caddyPath), 'Caddyfile should exist in proxy mode');
    const caddyContent = fs.readFileSync(caddyPath, 'utf8');
    assert.ok(caddyContent.includes('api.mytestapp.com'), 'Caddyfile should contain domain');
    assert.ok(caddyContent.includes('reverse_proxy 127.0.0.1:8080'), 'Caddyfile should proxy to target port');
  });

  it('handles --dry-run without creating files on disk', async () => {
    const cmd = new DeployCommand();
    const appDir = path.join(tmpDir, 'dry-run-app');
    fs.mkdirSync(appDir, { recursive: true });

    const logs = [];
    const origLog = cmd.terminal.log;
    cmd.terminal.log = (msg) => logs.push(String(msg));

    try {
      await cmd.handle([
        `--dir=${appDir}`,
        '--domain=dryrun.dstrn.xyz',
        '--email=admin@dstrn.xyz',
        '--dry-run'
      ]);
    } finally {
      cmd.terminal.log = origLog;
    }

    const deployDir = path.join(appDir, 'deploy');
    assert.strictEqual(fs.existsSync(deployDir), false, 'deploy directory should not be created in dry-run mode');

    const output = logs.join('\n');
    assert.ok(output.includes('dframework-dry-run-app.service'), 'dry-run should print service header');
    assert.ok(output.includes('AmbientCapabilities=CAP_NET_BIND_SERVICE'), 'dry-run should show capability');
  });

  it('merges Caddyfile configuration safely without wiping existing sites', () => {
    const cmd = new DeployCommand();
    const caddyPath = path.join(tmpDir, 'Caddyfile');

    const existingContent = `otherapp.com {\n    reverse_proxy 127.0.0.1:3000\n}\n`;
    fs.writeFileSync(caddyPath, existingContent);

    deployOps(cmd).mergeCaddyfile(caddyPath, 'dframework-my-app', 'myapp.com {\n    reverse_proxy 127.0.0.1:8250\n}');

    let result = fs.readFileSync(caddyPath, 'utf8');
    assert.ok(result.includes('otherapp.com'), 'existing site configuration must be preserved');
    assert.ok(result.includes('# BEGIN dframework:dframework-my-app'), 'marker start must exist');
    assert.ok(result.includes('myapp.com'), 'new site configuration must exist');
    assert.ok(result.includes('# END dframework:dframework-my-app'), 'marker end must exist');

    deployOps(cmd).mergeCaddyfile(caddyPath, 'dframework-my-app', 'myapp.com {\n    reverse_proxy 127.0.0.1:9000\n}');

    result = fs.readFileSync(caddyPath, 'utf8');
    assert.ok(result.includes('otherapp.com'), 'existing site configuration must still be preserved');
    assert.ok(result.includes('127.0.0.1:9000'), 'updated port must exist');
    assert.ok(!result.includes('127.0.0.1:8250'), 'old port must be replaced');
    const matches = result.match(/# BEGIN dframework:dframework-my-app/g);
    assert.strictEqual(matches.length, 1, 'there must be only one block for the service');
  });

  it('sanitizes systemd unit parameters against directive injection', () => {
    const cmd = new DeployCommand();
    const maliciousUser = 'root\nExecStartPre=/bin/evil';
    const sanitizedUser = deployOps(cmd).sanitizeUser(maliciousUser);

    assert.equal(sanitizedUser.includes('\n'), false);
    assert.equal(sanitizedUser.includes('='), false);

    const service = deployOps(cmd).generateDirectService({
      appName: 'test-app\nEvil=1',
      user: maliciousUser,
      targetDir: '/var/www/app\nExecStartPre=/bin/evil',
      nodeBin: '/usr/bin/node'
    });

    assert.equal(service.includes('\nExecStartPre='), false);
    assert.equal(service.includes('\nEvil='), false);
  });

  it('resolves cli path for aliased and scoped framework installations', () => {
    const cmd = new DeployCommand();
    const appDir = path.join(tmpDir, 'cli-path-app');
    fs.mkdirSync(appDir, { recursive: true });

    assert.equal(
      deployOps(cmd).resolveCliPath(appDir, appDir),
      path.join(appDir, 'node_modules', 'dframework', 'bin', 'cli.js')
    );

    const aliasedCli = path.join(appDir, 'node_modules', 'dframework', 'bin', 'cli.js');
    fs.mkdirSync(path.dirname(aliasedCli), { recursive: true });
    fs.writeFileSync(aliasedCli, '');
    assert.equal(deployOps(cmd).resolveCliPath(appDir, appDir), aliasedCli);

    fs.rmSync(path.join(appDir, 'node_modules'), { recursive: true, force: true });
    const scopedCli = path.join(appDir, 'node_modules', '@dstrn', 'framework', 'bin', 'cli.js');
    fs.mkdirSync(path.dirname(scopedCli), { recursive: true });
    fs.writeFileSync(scopedCli, '');
    assert.equal(deployOps(cmd).resolveCliPath(appDir, appDir), scopedCli);

    fs.rmSync(path.join(appDir, 'node_modules'), { recursive: true, force: true });
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
      dependencies: { '@dstrn/framework': '^0.21.0' }
    }));
    assert.equal(
      deployOps(cmd).resolveCliPath(appDir, appDir),
      path.join(appDir, 'node_modules', '@dstrn', 'framework', 'bin', 'cli.js')
    );
  });
});