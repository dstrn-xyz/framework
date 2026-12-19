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
import Database from '../core/database/Database.js';
import Model from '../core/database/Model.js';
import Factory, { fake } from '../core/database/Factory.js';
import SeederRunner from '../core/database/SeederRunner.js';
import MakeFactoryCommand from '../console/commands/Generators/MakeFactoryCommand.js';
import Config from '../core/support/Config.js';
import { setActiveApp, clearActiveApp } from './_internals.js';

describe('Factory and Seeder integration', () => {
  let tmpDir;
  let originalCwd;
  let db;

  beforeEach(async () => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-factory-')));
    originalCwd = process.cwd();
    process.chdir(tmpDir);
    Config.clear();
    Config.register('database', { driver: 'sqlite', name: ':memory:' });

    db = new Database({ driver: 'sqlite', name: ':memory:' });
    setActiveApp({ db, models: {}, env: 'testing', basePath: tmpDir });

    await db.query(`CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      role TEXT DEFAULT 'member',
      active INTEGER DEFAULT 1
    )`);
    await db.query(`CREATE TABLE posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      published INTEGER DEFAULT 0
    )`);
  });

  afterEach(async () => {
    await db.close();
    clearActiveApp();
    Config.clear();
    process.chdir(originalCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('generates valid fake values across built in helpers', () => {
    assert.match(fake.uuid(), /^[0-9a-f-]{36}$/);
    assert.ok(fake.email().includes('@'));
    assert.ok(fake.name().includes(' '));
    assert.ok(fake.sentence(4).split(' ').length === 4);
    assert.ok(typeof fake.boolean() === 'boolean');
    const num = fake.number(5, 10);
    assert.ok(num >= 5 && num <= 10);
    assert.ok(['a', 'b'].includes(fake.pick(['a', 'b'])));
    assert.ok(fake.pastDate(5) instanceof Date);
    assert.ok(fake.futureDate(5) instanceof Date);
  });

  it('auto discovers factory from database/factories and supports make, create, count, state, and sequence', async () => {
    fs.mkdirSync(path.join(tmpDir, 'models'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'database', 'factories'), { recursive: true });

    class User extends Model {
      static table = 'users';
      static fillable = ['name', 'email'];
    }

    class UserFactory extends Factory {
      static model = User;

      definition(f) {
        return {
          name: f.name(),
          email: f.email(),
          role: 'member',
          active: 1
        };
      }

      admin() {
        return this.state({ role: 'admin' });
      }
    }

    User.factoryClass = UserFactory;

    const unsaved = await User.factory().make({ name: 'preview user' });
    assert.equal(unsaved.name, 'preview user');
    assert.equal(unsaved.id, undefined);
    assert.equal(await User.count(), 0);

    const admin = await User.factory().admin().create();
    assert.ok(admin.id > 0);
    assert.equal(admin.role, 'admin');

    const batch = await User.factory(3)
      .sequence({ role: 'editor' }, { role: 'viewer' })
      .create();
    assert.equal(batch.length, 3);
    assert.equal(batch[0].role, 'editor');
    assert.equal(batch[1].role, 'viewer');
    assert.equal(batch[2].role, 'editor');
    assert.equal(await User.count(), 4);

    const fromStaticTimes = await UserFactory.times(2).make();
    assert.equal(fromStaticTimes.length, 2);
  });

  it('auto discovers factory file by convention from database/factories', async () => {
    fs.mkdirSync(path.join(tmpDir, 'models'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'database', 'factories'), { recursive: true });

    fs.writeFileSync(path.join(tmpDir, 'models', 'Account.js'), `
      import Model from '${path.resolve(originalCwd, 'core/database/Model.js')}';
      export default class Account extends Model {
        static table = 'users';
      }
    `);

    fs.writeFileSync(path.join(tmpDir, 'database', 'factories', 'AccountFactory.js'), `
      import Factory from '${path.resolve(originalCwd, 'core/database/Factory.js')}';
      export default class AccountFactory extends Factory {
        definition(f) {
          return { name: f.name(), email: f.email(), role: 'member' };
        }
      }
    `);

    const { default: Account } = await import(path.join(tmpDir, 'models', 'Account.js'));
    const created = await Account.factory().create({ role: 'owner' });
    assert.equal(created.role, 'owner');
    assert.ok(created.id > 0);

    fs.mkdirSync(path.join(tmpDir, 'database', 'factories', 'Admin'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'models', 'AdminUser.js'), `
      import Model from '${path.resolve(originalCwd, 'core/database/Model.js')}';
      export default class AdminUser extends Model {
        static table = 'users';
      }
    `);
    fs.writeFileSync(path.join(tmpDir, 'database', 'factories', 'Admin', 'AdminUserFactory.js'), `
      import Factory from '${path.resolve(originalCwd, 'core/database/Factory.js')}';
      export default class AdminUserFactory extends Factory {
        definition(f) {
          return { name: f.name(), email: f.email(), role: 'superadmin' };
        }
      }
    `);
    const { default: AdminUser } = await import(path.join(tmpDir, 'models', 'AdminUser.js'));
    const adminCreated = await AdminUser.factory().create();
    assert.equal(adminCreated.role, 'superadmin');
    assert.ok(adminCreated.id > 0);
  });

  it('supports for() and has() relationships across factories', async () => {
    class User extends Model {
      static table = 'users';
    }
    class Post extends Model {
      static table = 'posts';
    }
    class UserFactory extends Factory {
      static model = User;
      definition(f) {
        return { name: f.name(), email: f.email(), role: 'member' };
      }
    }
    class PostFactory extends Factory {
      static model = Post;
      definition(f) {
        return { title: f.sentence(3), published: 1 };
      }
    }
    User.factoryClass = UserFactory;
    Post.factoryClass = PostFactory;

    const posts = await Post.factory(2).for(User.factory()).create();
    assert.equal(posts.length, 2);
    assert.ok(posts[0].user_id > 0);
    assert.equal(posts[0].user_id, posts[1].user_id);
    assert.equal(await User.count(), 1);

    const baseFactory = User.factory();
    const adminFactory = baseFactory.state({ role: 'admin' });
    const regularUser = await baseFactory.make();
    const adminUser = await adminFactory.make();
    assert.equal(regularUser.role, 'member');
    assert.equal(adminUser.role, 'admin');

    const author = await User.factory().has(Post.factory(3)).create();
    const authorPosts = await Post.where('user_id', author.id).get();
    assert.equal(authorPosts.length, 3);

    await assert.rejects(
      async () => Post.factory().for([regularUser]).create(),
      (err) => err.isDiagnostic && err.message.includes('cannot pass an array')
    );
    await assert.rejects(
      async () => Post.factory().for(User.factory(2)).create(),
      (err) => err.isDiagnostic && err.message.includes('multiple parent instances')
    );
    await assert.rejects(
      async () => User.factory().has([Post.factory()]).create(),
      (err) => err.isDiagnostic && err.message.includes('cannot pass an array')
    );
    await assert.rejects(
      async () => User.factory().has({}).create(),
      (err) => err.isDiagnostic && err.message.includes('invalid child factory')
    );
  });

  it('scaffolds a factory file with MakeFactoryCommand', async () => {
    const cmd = new MakeFactoryCommand();
    const origLog = console.log;
    console.log = () => {};
    let code;
    try {
      code = await cmd.handle(['Profile', '--model=User']);
    } finally {
      console.log = origLog;
    }
    assert.equal(code, 0);
    const outPath = path.join(tmpDir, 'database', 'factories', 'ProfileFactory.js');
    assert.ok(fs.existsSync(outPath));
    const content = fs.readFileSync(outPath, 'utf8');
    assert.ok(content.includes('class ProfileFactory extends Factory'));
    assert.ok(content.includes('static model = User;'));
    assert.ok(content.includes("import User from '../../models/User.js'"));
    assert.ok(!content.includes('import import'));

    let nestedCode;
    try {
      nestedCode = await cmd.handle(['Admin/Manager', '--model=Manager']);
    } finally {
      console.log = origLog;
    }
    assert.equal(nestedCode, 0);
    const nestedPath = path.join(tmpDir, 'database', 'factories', 'Admin', 'ManagerFactory.js');
    assert.ok(fs.existsSync(nestedPath));
    const nestedContent = fs.readFileSync(nestedPath, 'utf8');
    assert.ok(nestedContent.includes("import Manager from '../../../models/Manager.js'"));

    let nestedModelCode;
    try {
      nestedModelCode = await cmd.handle(['Admin/Employee', '--model=Admin/Employee.js']);
    } finally {
      console.log = origLog;
    }
    assert.equal(nestedModelCode, 0);
    const nestedModelPath = path.join(tmpDir, 'database', 'factories', 'Admin', 'EmployeeFactory.js');
    assert.ok(fs.existsSync(nestedModelPath));
    const nestedModelContent = fs.readFileSync(nestedModelPath, 'utf8');
    assert.ok(nestedModelContent.includes("import Employee from '../../../models/Admin/Employee.js'"));
    assert.ok(nestedModelContent.includes('static model = Employee;'));
  });

  it('supports call() between seeders inside SeederRunner', async () => {
    const seedsDir = path.join(tmpDir, 'database', 'seeders');
    fs.mkdirSync(seedsDir, { recursive: true });

    fs.writeFileSync(path.join(seedsDir, 'SubSeeder.js'), `
      export async function run({ table }) {
        await table('users').insert({ name: 'seeded', email: 'seeded@example.com', role: 'admin' });
      }
    `);
    fs.writeFileSync(path.join(seedsDir, 'MainSeeder.js'), `
      export async function run({ call }) {
        await call('SubSeeder');
      }
    `);

    const origLog = console.log;
    console.log = () => {};
    try {
      await SeederRunner.seed(seedsDir, db, 'MainSeeder');
    } finally {
      console.log = origLog;
    }

    const rows = await db.query('SELECT * FROM users WHERE email = ?', ['seeded@example.com']);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, 'admin');
  });

  it('deep clones definition and state attributes to prevent shared mutations across batch instances', async () => {
    class NestedUser extends Model {
      static table = 'users';
    }
    class NestedUserFactory extends Factory {
      static model = NestedUser;
      definition() {
        return {
          name: 'nested',
          email: fake.email(),
          role: 'user',
          metadata: { preferences: { theme: 'dark' } }
        };
      }
    }
    Factory.register(NestedUser, NestedUserFactory);

    const instances = await NestedUser.factory(2).make();
    assert.equal(instances.length, 2);
    instances[0].metadata.preferences.theme = 'light';
    assert.equal(instances[1].metadata.preferences.theme, 'dark');
  });

  it('deep clones Buffer attributes without mutating them into plain objects', async () => {
    class BinaryModel extends Model {
      static table = 'users';
    }
    const originalBuf = Buffer.from('binary-payload');
    class BinaryModelFactory extends Factory {
      static model = BinaryModel;
      definition() {
        return {
          name: 'binary',
          email: fake.email(),
          role: 'user',
          avatar: originalBuf
        };
      }
    }
    Factory.register(BinaryModel, BinaryModelFactory);

    const instances = await BinaryModel.factory(2).make();
    assert.equal(instances.length, 2);
    assert.ok(Buffer.isBuffer(instances[0].avatar));
    assert.ok(Buffer.isBuffer(instances[1].avatar));
    assert.equal(instances[0].avatar.toString(), 'binary-payload');
    assert.notEqual(instances[0].avatar, originalBuf);
  });

  it('exposes call() globally during seeder execution', async () => {
    const seedsDir = path.join(tmpDir, 'database', 'seeders');
    fs.mkdirSync(seedsDir, { recursive: true });

    fs.writeFileSync(path.join(seedsDir, 'SubSeederGlobal.js'), `
      export async function run() {
        await table('users').insert({ name: 'global-seeded', email: 'global@example.com', role: 'member' });
      }
    `);
    fs.writeFileSync(path.join(seedsDir, 'MainSeederGlobal.js'), `
      export async function run() {
        await call('SubSeederGlobal');
      }
    `);

    const origLog = console.log;
    console.log = () => {};
    try {
      await SeederRunner.seed(seedsDir, db, 'MainSeederGlobal');
    } finally {
      console.log = origLog;
    }

    const rows = await db.query('SELECT * FROM users WHERE email = ?', ['global@example.com']);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'global-seeded');
  });

  it('deep clones sequence object attributes across generated instances', async () => {
    class MetadataModel extends Model {
      static table = 'users';
    }
    class MetadataFactory extends Factory {
      static model = MetadataModel;
      definition() {
        return { name: 'test', email: 'test@example.com' };
      }
    }

    const items = await MetadataFactory.count(2)
      .sequence({ meta: { role: 'admin', tags: ['lead'] } }, { meta: { role: 'viewer', tags: ['guest'] } })
      .make();

    items[0].meta.tags.push('mutated');
    assert.deepEqual(items[0].meta.tags, ['lead', 'mutated']);
    assert.deepEqual(items[1].meta.tags, ['guest']);
  });

  it('exposes option, hasOption, and argument helpers on Command instances', () => {
    const cmd = new MakeFactoryCommand();
    cmd.options = { model: 'User', force: true };
    cmd.arguments = ['ProfileFactory'];

    assert.equal(cmd.option('model'), 'User');
    assert.equal(cmd.option('missing', 'fallback'), 'fallback');
    assert.equal(cmd.hasOption('force'), true);
    assert.equal(cmd.hasOption('missing'), false);
    assert.equal(cmd.argument(0), 'ProfileFactory');
    assert.equal(cmd.argument(1, 'fallback'), 'fallback');
  });
});
