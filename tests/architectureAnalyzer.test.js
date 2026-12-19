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
import ArchitectureAnalyzer from '../console/ArchitectureAnalyzer.js';
import { lexJs } from '../core/support/Scanner.js';

let tmpDir;
let originalCwd;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-analyzer '));
  originalCwd = process.cwd();
  process.chdir(tmpDir);
}

function teardown() {
  process.chdir(originalCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

async function closeAppLogger() {
  const app = globalThis.__dframework_app;
  globalThis.__dframework_app = undefined;
  if (app && typeof app.logger?.close === 'function') {
    try { await app.logger.close(); } catch { }
  }
}

function write(relPath, content) {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

describe('ArchitectureAnalyzer', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('walks nested controller and model directories and produces node ids', async () => {
    write('controllers/UserController.js', `
      import User from '../models/User.js';
      export default class UserController {
        async index() { return User.all(); }
      }
    `);

    write('models/User.js', `
      import { Model } from 'dframework';
      export default class User extends Model {
        static table = 'users';
      }
    `);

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

  it('resolves table names for models without explicit static table using inflector', async () => {
    write('models/Category.js', `
      import { Model } from 'dframework';
      export default class Category extends Model {}
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const ids = new Set(graph.nodes.map(n => n.id));
    assert.ok(ids.has('Model:Category'));
    assert.ok(ids.has('DBTable:categories'));
  });

  it('handles project paths containing spaces', async () => {
    assert.ok(tmpDir.includes(' '), 'path should contain a space to exercise pathToFileURL');
    write('controllers/SampleController.js', `
      export default class SampleController {
        async index() { return null; }
      }
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const ids = new Set(graph.nodes.map(n => n.id));
    assert.ok(ids.has('Controller:SampleController'), `expected Controller:SampleController, got ${[...ids].join(', ')}`);
  });

  it('detects socket routes and builds handler edges', async () => {
    write('routes/wire.js', `
      Socket.on('chat:send', 'ChatController@send');
    `);

    write('controllers/ChatController.js', `
      export default class ChatController {
        async send() { return null; }
      }
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const ids = new Set(graph.nodes.map(n => n.id));
    assert.ok(ids.has('SocketWire:chat:send'), `expected SocketWire:chat:send, got ${[...ids].join(', ')}`);
    assert.ok(ids.has('Controller:ChatController'), `expected Controller:ChatController, got ${[...ids].join(', ')}`);

    const hasEdge = graph.edges.some(e => e.source === 'SocketWire:chat:send' && e.target === 'Controller:ChatController' && e.type === 'handles');
    assert.ok(hasEdge, `expected edge SocketWire:chat:send -> Controller:ChatController, got ${JSON.stringify(graph.edges)}`);
  });

  it('detects grouped socket routes and builds middleware and handler edges', async () => {
    write('routes/wire.js', `
      Socket.on('pair:status', 'auth.AuthController@wire_status').targets(['#qr-box']);

      Socket.group({ middleware: ['AuthMiddleware@requireAuth'] }, (auth) => {
        auth.on('follow:toggle', 'app.FriendsController@toggle').targets(['#leaderboard-list', '#friends-list-container']);
        auth.on('friends:tab', 'app.FriendsController@friends_tab').targets(['#friends-list-container']);
        auth.on('playback:heartbeat', 'app.PlaybackController@handleHeartbeat');
      });
    `);

    write('controllers/auth/AuthController.js', `
      export default class AuthController {
        async wire_status() { return null; }
      }
    `);

    write('controllers/app/FriendsController.js', `
      export default class FriendsController {
        async toggle() { return null; }
        async friends_tab() { return null; }
      }
    `);

    write('controllers/app/PlaybackController.js', `
      export default class PlaybackController {
        async handleHeartbeat() { return null; }
      }
    `);

    write('middlewares/AuthMiddleware.js', `
      export default class AuthMiddleware {
        async handle() { return null; }
      }
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const ids = new Set(graph.nodes.map(n => n.id));
    assert.ok(ids.has('SocketWire:pair:status'));
    assert.ok(ids.has('SocketWire:follow:toggle'));
    assert.ok(ids.has('SocketWire:friends:tab'));
    assert.ok(ids.has('SocketWire:playback:heartbeat'));
    assert.ok(ids.has('Controller:auth.AuthController'));
    assert.ok(ids.has('Controller:app.FriendsController'));
    assert.ok(ids.has('Controller:app.PlaybackController'));
    assert.ok(ids.has('Middleware:AuthMiddleware'));

    const followMwEdge = graph.edges.some(e => e.source === 'SocketWire:follow:toggle' && e.target === 'Middleware:AuthMiddleware' && e.type === 'uses');
    assert.ok(followMwEdge, `expected edge SocketWire:follow:toggle -> Middleware:AuthMiddleware`);

    const followHandlerEdge = graph.edges.some(e => e.source === 'SocketWire:follow:toggle' && e.target === 'Controller:app.FriendsController' && e.type === 'handles' && e.method === 'toggle');
    assert.ok(followHandlerEdge, `expected edge SocketWire:follow:toggle -> Controller:app.FriendsController`);
  });

  it('correctly handles regex literals containing quote characters', async () => {
    write('models/Product.js', `
      import { Model } from 'dframework';
      export default class Product extends Model {
        static table = 'products';
        sanitize(input) {
          const stripped = input.replace(/['"]/g, '');
          return stripped;
        }
      }
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const ids = new Set(graph.nodes.map(n => n.id));
    assert.ok(ids.has('Model:Product'));
    assert.ok(ids.has('DBTable:products'));
  });

  it('normalizes slash separated controller and middleware handlers to dot notation', async () => {
    write('routes/web.js', `
      Route.get('/admin/users', 'Admin/UserController@index');
    `);

    write('controllers/Admin/UserController.js', `
      export default class UserController {
        async index() { return null; }
      }
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const ids = new Set(graph.nodes.map(n => n.id));
    assert.ok(ids.has('Controller:Admin.UserController'), `expected Controller:Admin.UserController, got ${[...ids].join(', ')}`);

    const hasEdge = graph.edges.some(e => e.source.startsWith('Route:') && e.target === 'Controller:Admin.UserController' && e.type === 'handles');
    assert.ok(hasEdge, `expected route edge targeting Controller:Admin.UserController, got ${JSON.stringify(graph.edges)}`);

    const unreachable = ArchitectureAnalyzer.findUnreachableNodes(graph);
    const unreachableIds = unreachable.map(n => n.id);
    assert.equal(unreachableIds.includes('Controller:Admin.UserController'), false);
  });

  it('detects job dispatches and marks dispatched jobs and their models as reachable', async () => {
    write('sockets/wires/order.js', `
      Socket.on('order:create', 'OrderController@create');
    `);

    write('controllers/OrderController.js', `
      export default class OrderController {
        async create() {
          await Job.dispatch('ProcessOrderJob', { id: 1 });
        }
      }
    `);

    write('jobs/ProcessOrderJob.js', `
      import Order from '../models/Order.js';
      export default class ProcessOrderJob {
        async handle() {
          await Order.find(1);
        }
      }
    `);

    write('jobs/DeadJob.js', `
      export default class DeadJob {
        async handle() {}
      }
    `);

    write('models/Order.js', `
      import { Model } from 'dframework';
      export default class Order extends Model {
        static table = 'orders';
      }
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const dispatchEdge = graph.edges.find(e => e.source === 'Controller:OrderController' && e.target === 'Job:ProcessOrderJob' && e.type === 'dispatches');
    assert.ok(dispatchEdge, 'expected dispatches edge from controller to job');

    const unreachable = ArchitectureAnalyzer.findUnreachableNodes(graph);
    const unreachableIds = unreachable.map(n => n.id);
    assert.equal(unreachableIds.includes('Job:ProcessOrderJob'), false);
    assert.equal(unreachableIds.includes('Model:Order'), false);
    assert.equal(unreachableIds.includes('Job:DeadJob'), true);
  });

  it('recognizes scheduled tasks and nested jobs from console/Schedule.js as reachable', async () => {
    write('console/Schedule.js', `
      import InvoiceJob from '../jobs/billing/InvoiceJob.js';
      export default function(schedule) {
        schedule.job(InvoiceJob).daily();
      }
    `);

    write('jobs/billing/InvoiceJob.js', `
      export default class InvoiceJob {
        async handle() {}
      }
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const scheduleNode = graph.nodes.find(n => n.id === 'ScheduledTask:console.Schedule');
    assert.ok(scheduleNode);

    const edge = graph.edges.find(e => e.source === 'ScheduledTask:console.Schedule' && e.target === 'Job:billing.InvoiceJob');
    assert.ok(edge);

    const unreachable = ArchitectureAnalyzer.findUnreachableNodes(graph);
    const unreachableIds = unreachable.map(n => n.id);
    assert.equal(unreachableIds.includes('Job:billing.InvoiceJob'), false);
  });

  it('detects imported jobs as architecture violations in LintCommand', async () => {
    write('controllers/BadController.js', `
      import BadJob from '../jobs/BadJob.js';
      export default class BadController {
        async run() { new BadJob(); }
      }
    `);

    write('jobs/BadJob.js', `
      export default class BadJob {
        async handle() {}
      }
    `);

    const analyzer = new ArchitectureAnalyzer(tmpDir);
    const graph = await analyzer.analyze();
    await closeAppLogger();

    const dependsEdge = graph.edges.find(e => e.source === 'Controller:BadController' && e.target === 'Job:BadJob' && e.type === 'depends');
    assert.ok(dependsEdge, 'expected depends edge from controller to job');

    const { default: LintCommand } = await import('../console/commands/Architecture/LintCommand.js');
    const violation = LintCommand.isViolation('Controller', 'Job', 'depends');
    assert.equal(violation, 'jobs should not be imported');
    assert.equal(LintCommand.isViolation('Controller', 'Job', 'dispatches'), null);
  });

  it('does not falsely classify non import tokens preceded by from as imports', () => {
    const code = `
      import User from '../models/User.js';
      const config = { from: '../models/Fake.js' };
      function test() { const q = query.from('../models/AnotherFake.js'); }
    `;
    const lexed = lexJs(code);
    assert.equal(lexed.imports.length, 1);
    assert.equal(lexed.imports[0].source, '../models/User.js');
  });

  it('extracts named imports and re exports correctly', () => {
    const code = `
      import { User } from '../models/User.js';
      import Account, { Role as UserRole } from '../models/Account.js';
      export { Post } from '../models/Post.js';
      export * from '../models/Tag.js';
      const config = { from: '../models/Fake.js' };
    `;
    const lexed = lexJs(code);
    const sources = lexed.imports.map(i => i.source);
    assert.deepEqual(sources, [
      '../models/User.js',
      '../models/Account.js',
      '../models/Post.js',
      '../models/Tag.js'
    ]);
  });

  it('extracts imports with long specifier lists', () => {
    const code = `
      import { a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s, t, u, v, w, x, y, z } from '../models/User.js';
      const config = { from: '../models/Fake.js' };
    `;
    const lexed = lexJs(code);
    assert.equal(lexed.imports.length, 1);
    assert.equal(lexed.imports[0].source, '../models/User.js');
  });
});