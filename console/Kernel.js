/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs';
import Config from '../core/support/Config.js';
import Env from '../core/support/Env.js';
import Terminal from './Terminal.js';

export default class Kernel {
  static commands = {
    'version': './commands/System/VersionCommand.js',
    '-v': './commands/System/VersionCommand.js',
    '--version': './commands/System/VersionCommand.js',
    'init': './commands/InitCommand.js',
    'serve': './commands/ServeCommand.js',
    'help': './commands/HelpCommand.js',
    '-h': './commands/HelpCommand.js',
    '--help': './commands/HelpCommand.js',
    'tinker': './commands/TinkerCommand.js',
    'key:generate': './commands/KeyGenerateCommand.js',
    'run': './commands/RunCommand.js',
    'test': './commands/TestCommand.js',
    'dispatch': './commands/DispatchJobCommand.js',
    'queue:work': './commands/QueueWorkCommand.js',
    'queue:status': './commands/QueueStatusCommand.js',
    'schedule:list': './commands/ScheduleListCommand.js',
    'advisor': './commands/Database/AdvisorCommand.js',
    'migrate': './commands/Database/MigrateCommand.js',
    'migrate:status': './commands/Database/MigrationStatusCommand.js',
    'migrate:rollback': './commands/Database/RollbackCommand.js',
    'migrate:squash': './commands/Database/MigrateSquashCommand.js',
    'seed': './commands/Database/SeedCommand.js',
    'drop': './commands/Database/DropCommand.js',
    'make:model': './commands/Generators/MakeModelCommand.js',
    'make:migration': './commands/Generators/MakeMigrationCommand.js',
    'make:seeder': './commands/Generators/MakeSeederCommand.js',
    'make:factory': './commands/Generators/MakeFactoryCommand.js',
    'make:controller': './commands/Generators/MakeControllerCommand.js',
    'make:middleware': './commands/Generators/MakeMiddlewareCommand.js',
    'make:command': './commands/Generators/MakeCommandCommand.js',
    'make:job': './commands/Generators/MakeJobCommand.js',
    'make:component': './commands/Generators/MakeComponentCommand.js',
    'make:plugin': './commands/Generators/MakePluginCommand.js',
    'make:test': './commands/Generators/MakeTestCommand.js',
    'logs:clear': './commands/System/LogsClearCommand.js',
    'docs:publish': './commands/System/DocsPublishCommand.js',
    'deploy': './commands/System/DeployCommand.js',
    'cert': './commands/System/CertCommand.js',
    'cert:obtain': './commands/System/CertObtainCommand.js',
    'cert:renew': './commands/System/CertRenewCommand.js',
    'cert:status': './commands/System/CertStatusCommand.js',
    'doctor': './commands/System/DoctorCommand.js',
    'simulate': './commands/Native/SimulateCommand.js',
    'build': './commands/Native/BuildCommand.js',
    'native:status': './commands/Native/StatusCommand.js',
    'native:doctor': './commands/Native/DoctorCommand.js',
    'native:clean': './commands/Native/CleanCommand.js',
    'native:update': './commands/Native/UpdateCommand.js',
    'graph': './commands/Architecture/GraphCommand.js',
    'lint': './commands/Architecture/LintCommand.js',
    'dead': './commands/Architecture/DeadCommand.js',
    'architecture': './commands/Architecture/ArchitectureCommand.js',
    'lang:lint': './commands/Architecture/LangLintCommand.js',
  };

  static ungatedCommands = new Set(['init', 'help', '-h', '--help', 'version', '-v', '--version']);

  static isProject(dir = process.cwd()) {
    const appConfig = path.join(dir, 'config', 'app.js');
    if (!fs.existsSync(appConfig)) return false;
    return true;
  }

  /**
   * boot and execute the cli
   * @param {string[]} argv - raw process.argv.slice(2)
   */
  async handle(argv) {
    let cmdName = argv[0] || 'help';
    let args = argv.slice(1);

    if (cmdName !== 'help' && cmdName !== '-h' && cmdName !== '--help') {
      // only a help flag before the first positional rewrites to help, after -- or after a payload positional it stays literal
      const terminatorIdx = args.indexOf('--');
      const scanArgs = terminatorIdx === -1 ? args : args.slice(0, terminatorIdx);
      const helpIdx = scanArgs.findIndex(a => a === '--help' || a === '-h');
      const firstPositionalIdx = scanArgs.findIndex(a => typeof a !== 'string' || !a.startsWith('-'));
      if (helpIdx !== -1 && (firstPositionalIdx === -1 || helpIdx < firstPositionalIdx)) {
        args = [cmdName];
        cmdName = 'help';
      }
    }

    const cmdPath = Object.hasOwn(Kernel.commands, cmdName) ? Kernel.commands[cmdName] : null;
    if (!cmdPath) {
      Terminal.error(`command "${cmdName}" not found (type "dstrn help" for usage)`);
      process.exit(1);
    }

    if (!Kernel.ungatedCommands.has(cmdName) && !Kernel.isProject()) {
      Terminal.error('this command can only be run inside a dframework project (run dstrn init to create a project or check for missing config/app.js)');
      process.exit(1);
    }

    try {
      await this.boot({ warnOnly: Kernel.ungatedCommands.has(cmdName) });
    } catch (err) {
      Terminal.error(`boot failed: ${err.message}`);
      process.exit(1);
      return;
    }

    let result;
    try {
      const { default: CommandClass } = await import(cmdPath);
      const command = new CommandClass();
      result = await command.handle(args);
    } catch (err) {
      Terminal.error(`execution failed: ${err.message}`);
      if (Config.get('app.debug')) console.error(err);
      process.exit(1);
    }

    if (typeof result === 'number') {
      process.exit(result);
    }
  }

  async boot(options = {}) {
    // a missing resolved file preserves keys from any earlier load instead of wiping them
    const envFile = Env.resolveEnvFile(process.cwd());
    if (fs.existsSync(envFile)) Env.reload(envFile);

    // config defines app.basePath so it can only be discovered from the cwd project
    const configDir = path.join(process.cwd(), 'config');
    // ungated commands boot partially by design while gated commands fail closed on broken config
    if (options.warnOnly) {
      try {
        await Config.loadDirectory(configDir, {
          error: (msg) => Terminal.warn(msg)
        });
      } catch (e) {
        Terminal.warn(`failed to read config directory: ${e.message}`);
      }
      return;
    }
    await Config.loadDirectory(configDir);
  }
}