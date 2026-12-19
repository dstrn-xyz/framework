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
import Config from '../core/support/Config.js';
import RouteAnalyzer from '../core/http/RouteAnalyzer.js';
import ArchitectureAnalyzer from '../console/ArchitectureAnalyzer.js';
import MakeModelCommand from '../console/commands/Generators/MakeModelCommand.js';
import MakeSeederCommand from '../console/commands/Generators/MakeSeederCommand.js';
import MakeMigrationCommand from '../console/commands/Generators/MakeMigrationCommand.js';
import MakeControllerCommand from '../console/commands/Generators/MakeControllerCommand.js';
import MakeFactoryCommand from '../console/commands/Generators/MakeFactoryCommand.js';
import MakeTestCommand from '../console/commands/Generators/MakeTestCommand.js';
import { isMigrationApplied } from '../core/database/MigrationRunner.js';
import { isCodeFile, stripCodeExtension, resolveCodeFile } from '../core/support/InternalHelpers.js';
import { describeTypedUser } from './typescript/entry.ts';

let tmpDir;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-typescript-'));
}

function teardown() {
  Config.clear();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function write(relPath, content) {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

async function closeAppLogger() {
  const app = globalThis.__dframework_app;
  globalThis.__dframework_app = undefined;
  if (app && typeof app.logger?.close === 'function') {
    try { await app.logger.close(); } catch { }
  }
}

describe('typescript support', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('loads a ts model through the framework package self reference', () => {
    const result = describeTypedUser();
    assert.equal(result.table, 'typed_users');
    assert.deepEqual(result.fillable, ['name']);
    assert.equal(result.label, 'user:ada');
    assert.equal(result.name, 'ada');
    assert.equal(result.snake, 'typed_user');
    assert.equal(result.modelBase, 'Model');
  });

  it('recognizes code files and strips only code extensions', () => {
    assert.equal(isCodeFile('controllers/UserController.js'), true);
    assert.equal(isCodeFile('controllers/UserController.ts'), true);
    assert.equal(isCodeFile('legacy/module.mjs'), true);
    assert.equal(isCodeFile('views/welcome.d'), false);
    assert.equal(isCodeFile('README.md'), false);
    assert.equal(isCodeFile('types/global.d.ts'), false);

    assert.equal(stripCodeExtension('app.ts'), 'app');
    assert.equal(stripCodeExtension('module.mjs'), 'module');
    assert.equal(stripCodeExtension('README.md'), 'README.md');
    assert.equal(stripCodeExtension('types/global.d.ts'), 'types/global.d.ts');
  });

  it('resolves a code file preferring js over ts', () => {
    write('resolvers/ProcessJob.ts', '');
    assert.equal(resolveCodeFile(path.join(tmpDir, 'resolvers', 'ProcessJob')), path.join(tmpDir, 'resolvers', 'ProcessJob.ts'));

    write('resolvers/ProcessJob.js', '');
    assert.equal(resolveCodeFile(path.join(tmpDir, 'resolvers', 'ProcessJob')), path.join(tmpDir, 'resolvers', 'ProcessJob.js'));

    assert.equal(resolveCodeFile(path.join(tmpDir, 'resolvers', 'Missing')), null);

    write('resolvers/global.d.ts', '');
    assert.equal(resolveCodeFile(path.join(tmpDir, 'resolvers', 'global.d')), null);
  });

  it('loads ts config files under their bare namespace', async () => {
    write('config/app.ts', "export default { name: 'typed-app' };\n");
    await Config.loadDirectory(path.join(tmpDir, 'config'));
    assert.equal(Config.get('app.name'), 'typed-app');
  });

  it('resolves a ts controller method from a handler path', () => {
    write('routes/index.ts', [
      "import UserController from '../controllers/UserController.ts';",
      'export default function routes(router: unknown) {',
      "  router.get('/users', 'UserController@index');",
      '}'
    ].join('\n'));
    write('controllers/UserController.ts', [
      'export default class UserController {',
      '  async index(req: unknown, res: unknown) {',
      "    return Session.get('user');",
      '  }',
      '}'
    ].join('\n'));

    const analyzer = new RouteAnalyzer(tmpDir);
    const state = analyzer.analyzeHandlerFunctions(
      ['UserController@index'],
      [path.join(tmpDir, 'controllers', 'UserController.ts')],
      [],
      false
    );

    assert.equal(state.isHandlerAsync, true);
    assert.equal(state.needsSession, true);
    assert.equal(state.needsBody, false);
  });

  it('uses ts route files as owner modules during call resolution', () => {
    // the handler text must appear in the route module for owner matching, and touchSession only
    // carries the session signal inside that module, so needsSession proves the ts route was scanned
    write('routes/index.ts', [
      'const touchSession = (req: unknown) => { Session.get(\'user\'); };',
      'export const handler = (req) => touchSession(req);'
    ].join('\n'));

    const analyzer = new RouteAnalyzer(tmpDir);
    const handler = (req) => touchSession(req);
    const state = analyzer.analyzeHandlerFunctions([handler], [], [], false);

    assert.equal(state.needsSession, true);
  });

  it('scans ts sources in the architecture graph', async () => {
    write('controllers/UserController.ts', [
      "import User from '../models/User.ts';",
      'export default class UserController {',
      '  async index() { return User.all(); }',
      '}'
    ].join('\n'));
    write('models/User.ts', [
      'export default class User {',
      "  static table = 'users';",
      '}'
    ].join('\n'));

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const ids = new Set(graph.nodes.map(n => n.id));
    assert.ok(ids.has('Controller:UserController'), `expected Controller:UserController, got ${[...ids].join(', ')}`);
    assert.ok(ids.has('Model:User'), `expected Model:User, got ${[...ids].join(', ')}`);
    assert.ok(ids.has('DBTable:users'));
    const hasEdge = graph.edges.some(e => e.source === 'Controller:UserController' && e.target === 'Model:User' && e.type === 'depends');
    assert.ok(hasEdge, `expected edge Controller:UserController -> Model:User, got ${JSON.stringify(graph.edges)}`);
  });

  it('generates a ts scaffold with the ts template variant', () => {
    const command = new MakeModelCommand();
    const { positional, extension } = command.parseScaffoldArgs(['User', '--ts']);
    assert.equal(extension, '.ts');

    const result = command.generateClassScaffold({
      rawName: positional[0],
      targetDir: tmpDir,
      templateFile: 'model.js.tpl',
      extension,
      extraPlaceholders: () => ({ tableName: 'users' }),
      successLabel: 'model'
    });

    assert.equal(result.code, 0);
    const content = fs.readFileSync(path.join(tmpDir, 'User.ts'), 'utf8');
    assert.match(content, /static fillable: string\[\] = \[\];/);
    assert.match(content, /static table = 'users';/);
  });

  it('keeps the js scaffold default when --ts is absent', () => {
    const command = new MakeModelCommand();
    const { positional, extension } = command.parseScaffoldArgs(['User']);
    assert.equal(extension, '.js');

    const result = command.generateClassScaffold({
      rawName: positional[0],
      targetDir: tmpDir,
      templateFile: 'model.js.tpl',
      extension,
      extraPlaceholders: () => ({ tableName: 'users' }),
      successLabel: 'model'
    });

    assert.equal(result.code, 0);
    const content = fs.readFileSync(path.join(tmpDir, 'User.js'), 'utf8');
    assert.doesNotMatch(content, /fillable/);
  });

  it('keeps stem identity when a migration is renamed across extensions', () => {
    assert.equal(isMigrationApplied(new Set(['2024_01_01_create_users.js']), '2024_01_01_create_users.ts'), true);
    assert.equal(isMigrationApplied(new Set(['2024_01_01_create_users.ts']), '2024_01_01_create_users.js'), true);
    assert.equal(isMigrationApplied(new Set(['2024_01_01_create_users.js']), '2024_01_01_create_posts.ts'), false);
  });

  it('analyzes a return-typed class method per method, not the whole module', () => {
    write('controllers/TypedController.ts', [
      'export default class TypedController {',
      '  async index(): Promise<void> {',
      '    return res.json({ ok: true });',
      '  }',
      '  other() {',
      "    Session.get('user');",
      '  }',
      '}'
    ].join('\n'));

    const analyzer = new RouteAnalyzer(tmpDir);
    const state = analyzer.analyzeHandlerFunctions(
      ['TypedController@index'],
      [path.join(tmpDir, 'controllers', 'TypedController.ts')],
      [],
      false
    );

    assert.equal(state.isHandlerAsync, true);
    // the fallback path would scan the whole module and see Session in other()
    assert.equal(state.needsSession, false);
  });

  it('analyzes a return-typed arrow class field per method', () => {
    write('controllers/ArrowController.ts', [
      'export default class ArrowController {',
      '  index = async (): Promise<void> => {',
      '    return res.json({ ok: true });',
      '  };',
      '  other() {',
      "    Session.get('user');",
      '  }',
      '}'
    ].join('\n'));

    const analyzer = new RouteAnalyzer(tmpDir);
    const state = analyzer.analyzeHandlerFunctions(
      ['ArrowController@index'],
      [path.join(tmpDir, 'controllers', 'ArrowController.ts')],
      [],
      false
    );

    assert.equal(state.isHandlerAsync, true);
    assert.equal(state.needsSession, false);
  });

  it('analyzes generic and optional param annotations without recursing', () => {
    write('controllers/GenericController.ts', [
      'export default class GenericController {',
      '  index(data: Record<string, unknown>) {',
      '    return data;',
      '  }',
      '}'
    ].join('\n'));
    write('controllers/OptionalController.ts', [
      'export default class OptionalController {',
      '  index(request?: Request, response?: Response) {',
      '    return request.json();',
      '  }',
      '}'
    ].join('\n'));

    const analyzer = new RouteAnalyzer(tmpDir);
    assert.doesNotThrow(() => analyzer.analyzeHandlerFunctions(
      ['GenericController@index'],
      [path.join(tmpDir, 'controllers', 'GenericController.ts')],
      [],
      false
    ));
    let state;
    assert.doesNotThrow(() => {
      state = analyzer.analyzeHandlerFunctions(
        ['OptionalController@index'],
        [path.join(tmpDir, 'controllers', 'OptionalController.ts')],
        [],
        false
      );
    });
    // request.json() is only recognized as async when the optional request param keeps its identity
    assert.equal(state.isHandlerAsync, true);
  });

  it('splits params after comparison and arrow defaults', () => {
    write('controllers/DefaultController.ts', [
      'export default class DefaultController {',
      '  index(n: number = a < b ? 1 : 2, cb = () => a < b, request: Request) {',
      "    return request.input('name');",
      '  }',
      '}'
    ].join('\n'));

    const analyzer = new RouteAnalyzer(tmpDir);
    const state = analyzer.analyzeHandlerFunctions(
      ['DefaultController@index'],
      [path.join(tmpDir, 'controllers', 'DefaultController.ts')],
      [],
      true
    );

    // request is lost when a comparison in an earlier default leaves the angle depth open
    assert.equal(state.needsBody, true);
  });

  it('registers custom typed request and response parameter names', () => {
    write('controllers/ParamController.ts', [
      'export default class ParamController {',
      '  index(request: Request, response: Response) {',
      '    return request.json();',
      '  }',
      '}'
    ].join('\n'));

    const analyzer = new RouteAnalyzer(tmpDir);
    const state = analyzer.analyzeHandlerFunctions(
      ['ParamController@index'],
      [path.join(tmpDir, 'controllers', 'ParamController.ts')],
      [],
      false
    );

    // request.json() is only recognized as async when the first param is named request
    assert.equal(state.isHandlerAsync, true);
  });

  it('strips input extensions in seeder and migration generators', async () => {
    Config.register('app', { basePath: tmpDir });

    const seeder = new MakeSeederCommand();
    assert.equal(await seeder.handle(['UserSeeder.ts', '--ts']), 0);
    assert.deepEqual(fs.readdirSync(path.join(tmpDir, 'database', 'seeders')), ['UserSeeder.ts']);

    const migration = new MakeMigrationCommand();
    assert.equal(await migration.handle(['create_users_table.ts', '--ts']), 0);
    const migrationFile = fs.readdirSync(path.join(tmpDir, 'database', 'migrations'))[0];
    assert.match(migrationFile, /_create_users_table\.ts$/);
    assert.doesNotMatch(migrationFile, /\.ts\.ts$/);

    const migrationContent = fs.readFileSync(path.join(tmpDir, 'database', 'migrations', migrationFile), 'utf8');
    assert.match(migrationContent, /Schema\.create\('users'/);
    assert.doesNotMatch(migrationContent, /\.ts/);
    assert.match(migrationContent, /export async function up\(\): Promise<void>/);
    assert.match(migrationContent, /export async function down\(\): Promise<void>/);

    const seederContent = fs.readFileSync(path.join(tmpDir, 'database', 'seeders', 'UserSeeder.ts'), 'utf8');
    assert.match(seederContent, /export async function run\(\): Promise<void>/);
  });

  it('generates typed ts scaffolds for controller, factory and every test type', async () => {
    Config.register('app', { basePath: tmpDir });

    const controller = new MakeControllerCommand();
    assert.equal(await controller.handle(['HomeController', '--ts']), 0);
    const controllerContent = fs.readFileSync(path.join(tmpDir, 'controllers', 'HomeController.ts'), 'utf8');
    assert.match(controllerContent, /index\(req: unknown, res: unknown\): unknown/);

    const factory = new MakeFactoryCommand();
    assert.equal(await factory.handle(['UserFactory', '--ts']), 0);
    const factoryContent = fs.readFileSync(path.join(tmpDir, 'database', 'factories', 'UserFactory.ts'), 'utf8');
    assert.match(factoryContent, /definition\(fake: unknown\): Record<string, unknown>/);

    const featureTest = new MakeTestCommand();
    assert.equal(await featureTest.handle(['ProfileTest', '--ts']), 0);
    const featureContent = fs.readFileSync(path.join(tmpDir, 'tests', 'feature', 'ProfileTest.test.ts'), 'utf8');
    assert.match(featureContent, /async \(\): Promise<void>/);

    const unitTest = new MakeTestCommand();
    assert.equal(await unitTest.handle(['MathTest', '--unit', '--ts']), 0);
    const unitContent = fs.readFileSync(path.join(tmpDir, 'tests', 'unit', 'MathTest.test.ts'), 'utf8');
    assert.match(unitContent, /test\('asserts basic math', \(\): void/);

    const browserTest = new MakeTestCommand();
    assert.equal(await browserTest.handle(['HomeTest', '--browser', '--ts']), 0);
    const browserContent = fs.readFileSync(path.join(tmpDir, 'tests', 'browser', 'HomeTest.test.ts'), 'utf8');
    assert.match(browserContent, /async \(\): Promise<void>/);
    assert.match(browserContent, /Tester\.browse\('\/'\)/);
  });
});
