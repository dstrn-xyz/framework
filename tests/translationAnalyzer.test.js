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
import TranslationAnalyzer from '../console/TranslationAnalyzer.js';
import LangLintCommand from '../console/commands/Architecture/LangLintCommand.js';
import Kernel from '../console/Kernel.js';

let tmpDir;
let originalCwd;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-lang-lint-'));
  originalCwd = process.cwd();
  process.chdir(tmpDir);
}

function teardown() {
  process.chdir(originalCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function write(relPath, content) {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function runCommand(cmd, args = []) {
  return cmd.handle(args).then((code) => (typeof code === 'number' ? code : 0));
}

describe('TranslationAnalyzer', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('handles project with no lang directory', async () => {
    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.locales.length, 0);
    assert.equal(result.totalKeys, 0);
    assert.equal(result.totalIssues, 0);
    assert.equal(result.unusedKeys.length, 0);
  });

  it('flattens nested translation keys correctly', async () => {
    write('lang/en/ui.json', JSON.stringify({
      brand: 'dframework',
      nav: {
        links: {
          home: 'Home',
          docs: 'Documentation'
        }
      }
    }));

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.deepEqual(result.locales, ['en']);
    assert.equal(result.totalKeys, 3);
    assert.equal(result.totalIssues, 0);
    assert.equal(result.unusedKeys.length, 3);
  });

  it('detects asymmetric keys across multiple locales', async () => {
    write('lang/en/ui.json', JSON.stringify({
      title: 'Title',
      tagline: 'Tagline'
    }));

    write('lang/ja/ui.json', JSON.stringify({
      title: 'タイトル'
    }));

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.locales.length, 2);
    assert.equal(result.asymmetricKeys.length, 1);
    assert.equal(result.asymmetricKeys[0].locale, 'ja');
    assert.equal(result.asymmetricKeys[0].key, 'ui.tagline');
    assert.deepEqual(result.asymmetricKeys[0].definedIn, ['en']);
    assert.equal(result.totalIssues, 1);
  });

  it('detects missing translation references in views', async () => {
    write('lang/en/ui.json', JSON.stringify({
      brand: 'dframework'
    }));

    write('views/index.d', `
      @extends('layouts.main')
      @section('title')
      @t('ui.brand') (@t('ui.missing_tagline'))
      @endsection
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.missingInReferences.length, 1);
    assert.equal(result.missingInReferences[0].key, 'ui.missing_tagline');
    assert.equal(result.missingInReferences[0].file, path.normalize('views/index.d'));
    assert.equal(result.missingInReferences[0].line, 4);
    assert.equal(result.missingInReferences[0].definedInAny, false);
    assert.equal(result.totalIssues, 1);
  });

  it('detects view keys defined in one locale but missing in another', async () => {
    write('lang/en/ui.json', JSON.stringify({
      brand: 'dframework',
      slogan: 'Fast and clean'
    }));

    write('lang/ja/ui.json', JSON.stringify({
      brand: 'dframework'
    }));

    write('views/home.d', `
      <p>{{ t('ui.slogan') }}</p>
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.missingInReferences.length, 1);
    assert.equal(result.missingInReferences[0].key, 'ui.slogan');
    assert.deepEqual(result.missingInReferences[0].missingLocales, ['ja']);
    assert.equal(result.missingInReferences[0].definedInAny, true);
  });

  it('detects translation references in controller code', async () => {
    write('lang/en/messages.json', JSON.stringify({
      success: 'Saved'
    }));

    write('controllers/PostController.js', `
      export default class PostController {
        async store(req) {
          return await t('messages.missing_msg');
        }
      }
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.missingInReferences.length, 1);
    assert.equal(result.missingInReferences[0].key, 'messages.missing_msg');
    assert.equal(result.missingInReferences[0].file, path.normalize('controllers/PostController.js'));
    assert.equal(result.missingInReferences[0].kind, 'code');
  });

  it('detects invalid json files in lang directory', async () => {
    write('lang/en/broken.json', '{ invalid json ');

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.fileErrors.length, 1);
    assert.equal(result.fileErrors[0].file, path.normalize('lang/en/broken.json'));
    assert.equal(result.totalIssues, 1);
  });

  it('returns clean pass when all translations and views match', async () => {
    write('lang/en/ui.json', JSON.stringify({
      title: 'Title',
      description: 'Desc'
    }));

    write('lang/ja/ui.json', JSON.stringify({
      title: 'タイトル',
      description: '説明'
    }));

    write('views/page.d', `
      <h1>@t('ui.title')</h1>
      <p>{{ t('ui.description') }}</p>
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.totalIssues, 0);
    assert.equal(result.missingInReferences.length, 0);
    assert.equal(result.asymmetricKeys.length, 0);
    assert.equal(result.unusedKeys.length, 0);
  });

  it('detects unused translation keys across locales', async () => {
    write('lang/en/ui.json', JSON.stringify({
      used: 'Used',
      unused_one: 'Unused 1',
      unused_two: 'Unused 2'
    }));

    write('lang/ja/ui.json', JSON.stringify({
      used: '使用中',
      unused_one: '未使用1',
      unused_two: '未使用2'
    }));

    write('views/index.d', `@t('ui.used')`);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.totalIssues, 0);
    assert.equal(result.unusedKeys.length, 2);
    assert.equal(result.unusedKeys[0].key, 'ui.unused_one');
    assert.deepEqual(result.unusedKeys[0].definedIn, ['en', 'ja']);
    assert.equal(result.unusedKeys[1].key, 'ui.unused_two');
    assert.deepEqual(result.unusedKeys[1].definedIn, ['en', 'ja']);
  });

  it('recognizes references in models, services, and other code directories', async () => {
    write('lang/en/validation.json', JSON.stringify({
      invalid_email: 'Invalid email address'
    }));

    write('models/User.js', `
      export default class User {
        validate() {
          throw new Error(Locale.t('validation.invalid_email'));
        }
      }
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.totalIssues, 0);
    assert.equal(result.unusedKeys.length, 0);
  });

  it('recognizes dynamic template literal prefixes as used keys', async () => {
    write('lang/en/status.json', JSON.stringify({
      active: 'Active',
      pending: 'Pending',
      cancelled: 'Cancelled'
    }));

    write('controllers/OrderController.js', `
      export default class OrderController {
        status(req) {
          const code = req.param('code');
          return t(\`status.\${code}\`);
        }
      }
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.totalIssues, 0);
    assert.equal(result.unusedKeys.length, 0);
  });

  it('recognizes unquoted translation keys in @t directives', async () => {
    write('lang/en/faq.json', JSON.stringify({
      search: {
        q5_header: 'Metadata aggregation',
        q6_header: 'Two stage loading'
      }
    }));

    write('views/search.d', `
      <d-dropdown header="@t(faq.search.q5_header, 'how is artist and album metadata aggregated?')">
        <p>@t(faq.search.q6_header)</p>
      </d-dropdown>
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.totalIssues, 0);
    assert.equal(result.unusedKeys.length, 0);
    assert.equal(result.referencesCount, 2);
  });

  it('handles multiline @t directives and t calls with exact line numbers', async () => {
    write('lang/en/ui.json', JSON.stringify({
      first: 'First',
      second: 'Second'
    }));

    write('views/multiline.d', `
      <div>
        @t(
          ui.first,
          'fallback'
        )
        {{ t(
          'ui.second'
        ) }}
      </div>
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.totalIssues, 0);
    assert.equal(result.unusedKeys.length, 0);
    assert.equal(result.referencesCount, 2);
  });

  it('recognizes dynamic string concatenation prefixes as used keys', async () => {
    write('lang/en/status.json', JSON.stringify({
      active: 'Active',
      pending: 'Pending'
    }));

    write('controllers/StatusController.js', `
      export default class StatusController {
        show() {
          const s = 'active';
          return t('status.' + s);
        }
      }
    `);

    const analyzer = new TranslationAnalyzer(tmpDir);
    const result = await analyzer.analyze();

    assert.equal(result.totalIssues, 0);
    assert.equal(result.unusedKeys.length, 0);
  });

  it('scans translation references in public/js/components and defaults cwd to app.basePath', async () => {
    const { default: Config } = await import('../core/support/Config.js');
    write('lang/en/ui.json', JSON.stringify({
      save_btn: 'Save'
    }));

    write('public/js/components/SaveButton.js', `
      export default class SaveButton {
        label() {
          return t('ui.save_btn') + t('ui.missing_btn');
        }
      }
    `);

    const prevBase = Config.get('app.basePath');
    Config.register('app', { basePath: tmpDir });
    try {
      const analyzer = new TranslationAnalyzer();
      const result = await analyzer.analyze();

      assert.equal(result.unusedKeys.length, 0);
      assert.equal(result.missingInReferences.length, 1);
      assert.equal(result.missingInReferences[0].key, 'ui.missing_btn');
      assert.equal(result.missingInReferences[0].file, path.normalize('public/js/components/SaveButton.js'));
    } finally {
      Config.register('app', prevBase ? { basePath: prevBase } : {});
    }
  });

  it('handles lang:lint command exit codes and strict flag', async () => {
    write('lang/en/ui.json', JSON.stringify({
      active: 'Active',
      dead: 'Dead'
    }));

    write('views/app.d', `@t('ui.active')`);

    const cmd = new LangLintCommand();
    const defaultExit = await runCommand(cmd, []);
    assert.equal(defaultExit, 0);

    const strictExit = await runCommand(cmd, ['--strict']);
    assert.equal(strictExit, 1);
  });

  it('registers lang:lint command in Kernel', () => {
    assert.ok(Kernel.commands['lang:lint']);
    assert.equal(Kernel.commands['lang:lint'], './commands/Architecture/LangLintCommand.js');
  });
});