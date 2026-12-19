import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Inflector, { snakeCase, pluralize, inferTableName } from '../core/support/Inflector.js';

describe('Inflector', () => {
  describe('snakeCase', () => {
    it('converts PascalCase and camelCase to snake_case', () => {
      assert.equal(snakeCase('UserProfile'), 'user_profile');
      assert.equal(snakeCase('userProfile'), 'user_profile');
      assert.equal(snakeCase('Account'), 'account');
      assert.equal(snakeCase(''), '');
      assert.equal(snakeCase(null), '');
    });
  });

  describe('pluralize', () => {
    it('handles regular words and loanwords ending in o', () => {
      assert.equal(pluralize('user'), 'users');
      assert.equal(pluralize('post'), 'posts');
      assert.equal(pluralize('photo'), 'photos');
      assert.equal(pluralize('logo'), 'logos');
      assert.equal(pluralize('demo'), 'demos');
      assert.equal(pluralize('memo'), 'memos');
      assert.equal(pluralize('repo'), 'repos');
    });

    it('handles s, sh, ch, x, z and irregular o endings', () => {
      assert.equal(pluralize('box'), 'boxes');
      assert.equal(pluralize('hero'), 'heroes');
      assert.equal(pluralize('potato'), 'potatoes');
      assert.equal(pluralize('tomato'), 'tomatoes');
      assert.equal(pluralize('wish'), 'wishes');
      assert.equal(pluralize('church'), 'churches');
      assert.equal(pluralize('process'), 'processes');
      assert.equal(pluralize('class'), 'classes');
      assert.equal(pluralize('address'), 'addresses');
      assert.equal(pluralize('business'), 'businesses');
    });

    it('handles already plural words without double pluralization', () => {
      assert.equal(pluralize('users'), 'users');
      assert.equal(pluralize('posts'), 'posts');
      assert.equal(pluralize('categories'), 'categories');
      assert.equal(pluralize('boxes'), 'boxes');
      assert.equal(pluralize('classes'), 'classes');
      assert.equal(pluralize('heroes'), 'heroes');
      assert.equal(pluralize('profiles'), 'profiles');
      assert.equal(pluralize('games'), 'games');
      assert.equal(pluralize('roles'), 'roles');
      assert.equal(pluralize('rules'), 'rules');
      assert.equal(pluralize('pages'), 'pages');
      assert.equal(pluralize('notes'), 'notes');
      assert.equal(pluralize('files'), 'files');
    });

    it('handles y endings preceded by consonant', () => {
      assert.equal(pluralize('category'), 'categories');
      assert.equal(pluralize('city'), 'cities');
      assert.equal(pluralize('day'), 'days');
    });

    it('handles f and fe endings', () => {
      assert.equal(pluralize('knife'), 'knives');
      assert.equal(pluralize('leaf'), 'leaves');
      assert.equal(pluralize('half'), 'halves');
      assert.equal(pluralize('life'), 'lives');
    });

    it('handles double f endings with regular s pluralization', () => {
      assert.equal(pluralize('cliff'), 'cliffs');
      assert.equal(pluralize('staff'), 'staffs');
      assert.equal(pluralize('tariff'), 'tariffs');
      assert.equal(pluralize('sheriff'), 'sheriffs');
      assert.equal(pluralize('plaintiff'), 'plaintiffs');
      assert.equal(inferTableName('Cliff'), 'cliffs');
      assert.equal(inferTableName('StaffMember'), 'staff_members');
      assert.equal(inferTableName('Tariff'), 'tariffs');
    });

    it('handles irregular plurals', () => {
      assert.equal(pluralize('person'), 'people');
      assert.equal(pluralize('man'), 'men');
      assert.equal(pluralize('woman'), 'women');
      assert.equal(pluralize('child'), 'children');
      assert.equal(pluralize('ox'), 'oxen');
      assert.equal(pluralize('foot'), 'feet');
      assert.equal(pluralize('tooth'), 'teeth');
      assert.equal(pluralize('goose'), 'geese');
      assert.equal(pluralize('mouse'), 'mice');
      assert.equal(pluralize('quiz'), 'quizzes');
      assert.equal(pluralize('human'), 'humans');
      assert.equal(pluralize('german'), 'germans');
    });

    it('handles uncountable words', () => {
      assert.equal(pluralize('information'), 'information');
      assert.equal(pluralize('equipment'), 'equipment');
      assert.equal(pluralize('money'), 'money');
      assert.equal(pluralize('species'), 'species');
      assert.equal(pluralize('series'), 'series');
      assert.equal(pluralize('fish'), 'fish');
      assert.equal(pluralize('sheep'), 'sheep');
      assert.equal(pluralize('deer'), 'deer');
      assert.equal(pluralize('news'), 'news');
      assert.equal(pluralize('aircraft'), 'aircraft');
    });

    it('handles compound irregular words', () => {
      assert.equal(pluralize('salesperson'), 'salespeople');
      assert.equal(pluralize('superman'), 'supermen');
      assert.equal(pluralize('businesswoman'), 'businesswomen');
      assert.equal(pluralize('godchild'), 'godchildren');
    });
  });

  describe('inferTableName', () => {
    it('infers table name from model class name', () => {
      assert.equal(inferTableName('User'), 'users');
      assert.equal(inferTableName('BlogPost'), 'blog_posts');
      assert.equal(inferTableName('Category'), 'categories');
      assert.equal(inferTableName('SalesPerson'), 'sales_people');
      assert.equal(inferTableName('OrderItem'), 'order_items');
      assert.equal(inferTableName('Photo'), 'photos');
      assert.equal(inferTableName('Users'), 'users');
      assert.equal(inferTableName(''), '');
      assert.equal(inferTableName(null), '');
      assert.equal(inferTableName(123), '');
    });

    it('matches Inflector default export methods', () => {
      assert.equal(Inflector.inferTableName('User'), 'users');
      assert.equal(Inflector.pluralize('person'), 'people');
      assert.equal(Inflector.snakeCase('UserProfile'), 'user_profile');
    });
  });
});