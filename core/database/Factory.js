/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { snakeCase } from '../support/Inflector.js';
import { random } from '../support/Helpers.js';
import { walkDirSync, resolveCodeFile, stripCodeExtension } from '../support/InternalHelpers.js';
import app from '../facades/app.js';
import { getModelClassState } from './ModelState.js';

const FIRST_NAMES = [
  'akira', 'haruto', 'yuna', 'ren', 'sora', 'hana', 'kai', 'mei',
  'alex', 'claire', 'daniel', 'elena', 'felix', 'grace', 'henry', 'iris'
];

const LAST_NAMES = [
  'sato', 'suzuki', 'takahashi', 'tanaka', 'watanabe', 'ito', 'nakamura', 'kobayashi',
  'adams', 'baker', 'clark', 'davis', 'evans', 'foster', 'grant', 'hayes'
];

const WORDS = [
  'amber', 'beacon', 'cedar', 'delta', 'ember', 'frost', 'grove', 'harbor',
  'ivory', 'jade', 'kestrel', 'lantern', 'meadow', 'nebula', 'olive', 'prism',
  'quartz', 'ridge', 'solstice', 'timber', 'umbra', 'valley', 'willow', 'zenith'
];

const DOMAINS = ['example.com', 'example.org', 'example.net', 'mail.test'];

let uniqueSeq = 0;

function pickItem(list) {
  return list[random(0, list.length - 1)];
}

function deepCloneAttrs(val) {
  if (val === null || typeof val !== 'object') return val;
  if (val instanceof Date) return new Date(val.getTime());
  if (Buffer.isBuffer(val)) return Buffer.from(val);
  if (Array.isArray(val)) return val.map(deepCloneAttrs);
  const copy = {};
  for (const key of Object.keys(val)) {
    copy[key] = deepCloneAttrs(val[key]);
  }
  return copy;
}

export const fake = {
  /** @returns {string} random uuid */
  uuid() {
    return crypto.randomUUID();
  },
  /** @returns {string} random first name from the built-in list */
  firstName() {
    return pickItem(FIRST_NAMES);
  },
  /** @returns {string} random last name from the built-in list */
  lastName() {
    return pickItem(LAST_NAMES);
  },
  /** @returns {string} random full name */
  name() {
    return `${fake.firstName()} ${fake.lastName()}`;
  },
  /** @returns {string} random username with a process-wide sequence suffix */
  username() {
    uniqueSeq += 1;
    return `${pickItem(FIRST_NAMES)}_${pickItem(WORDS)}_${uniqueSeq}`;
  },
  /**
   * @param {string} [domain=null] - email domain, a random built-in domain when omitted
   * @returns {string} random email address with a sequence suffix
   */
  email(domain = null) {
    uniqueSeq += 1;
    const host = domain || pickItem(DOMAINS);
    return `${pickItem(FIRST_NAMES)}.${pickItem(LAST_NAMES)}.${uniqueSeq}@${host}`;
  },
  /**
   * @param {number} [length=12] - password length
   * @returns {string} random lowercase alphanumeric password
   */
  password(length = 12) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    for (let i = 0; i < length; i++) {
      out += chars[random(0, chars.length - 1)];
    }
    return out;
  },
  /** @returns {string} random word from the built-in list */
  word() {
    return pickItem(WORDS);
  },
  /**
   * @param {number} [count=3] - number of words
   * @returns {string[]} random words
   */
  words(count = 3) {
    const out = [];
    for (let i = 0; i < count; i++) out.push(pickItem(WORDS));
    return out;
  },
  /**
   * @param {number} [wordCount=6] - number of words
   * @returns {string} random words joined with spaces
   */
  sentence(wordCount = 6) {
    return fake.words(wordCount).join(' ');
  },
  /**
   * @param {number} [sentenceCount=3] - number of sentences
   * @returns {string} random sentences joined with spaces
   */
  paragraph(sentenceCount = 3) {
    const out = [];
    for (let i = 0; i < sentenceCount; i++) out.push(fake.sentence(random(5, 9)));
    return out.join(' ');
  },
  /**
   * @param {number} [wordCount=3] - number of words
   * @returns {string} random words joined with underscores plus a sequence suffix
   */
  slug(wordCount = 3) {
    uniqueSeq += 1;
    return `${fake.words(wordCount).join('_')}_${uniqueSeq}`;
  },
  /** @returns {string} random https url on a built-in domain */
  url() {
    return `https://${pickItem(DOMAINS)}/${fake.slug(2)}`;
  },
  /**
   * @param {number} [probability=0.5] - chance of true, between 0 and 1
   * @returns {boolean} random boolean
   */
  boolean(probability = 0.5) {
    return Math.random() < probability;
  },
  /**
   * @param {number} [min=0] - minimum value
   * @param {number} [max=1000] - maximum value
   * @returns {number} random integer between min and max inclusive
   */
  number(min = 0, max = 1000) {
    return random(min, max);
  },
  /**
   * @param {number} [min=0] - minimum value
   * @param {number} [max=1000] - maximum value
   * @returns {number} random integer between min and max inclusive
   */
  integer(min = 0, max = 1000) {
    return random(min, max);
  },
  /**
   * @param {number} [min=0] - minimum value
   * @param {number} [max=1000] - maximum value
   * @param {number} [decimals=2] - decimal places kept
   * @returns {number} random float between min and max
   */
  float(min = 0, max = 1000, decimals = 2) {
    const val = Math.random() * (max - min) + min;
    return Number(val.toFixed(decimals));
  },
  /**
   * @param {Array} items - items to pick from
   * @returns {*} one random item, undefined for empty or non array input
   */
  pick(items) {
    if (!Array.isArray(items) || items.length === 0) return undefined;
    return pickItem(items);
  },
  /**
   * @param {Array} items - items to shuffle
   * @returns {Array} shuffled copy, empty array for non array input
   */
  shuffle(items) {
    const copy = Array.isArray(items) ? [...items] : [];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = random(0, i);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  },
  /**
   * @param {Date|string|number} [from] - range start, one year ago by default
   * @param {Date|string|number} [to] - range end, now by default
   * @returns {Date} random date between from and to inclusive
   */
  date(from = new Date(Date.now() - 365 * 86400000), to = new Date()) {
    const start = from instanceof Date ? from.getTime() : new Date(from).getTime();
    const end = to instanceof Date ? to.getTime() : new Date(to).getTime();
    return new Date(random(Math.min(start, end), Math.max(start, end)));
  },
  /**
   * @param {number} [days=30] - days back at most
   * @returns {Date} random date within the last days days
   */
  pastDate(days = 30) {
    const now = Date.now();
    return new Date(now - random(1, days * 86400000));
  },
  /**
   * @param {number} [days=30] - days ahead at most
   * @returns {Date} random date within the next days days
   */
  futureDate(days = 30) {
    const now = Date.now();
    return new Date(now + random(1, days * 86400000));
  },
  /** @returns {string} random phone number string starting with 090 */
  phone() {
    return `090${random(10000000, 99999999)}`;
  },
  /** @returns {string} random ipv4 address string */
  ip() {
    return `${random(10, 223)}.${random(0, 255)}.${random(0, 255)}.${random(1, 254)}`;
  }
};

async function resolveFactoryClass(modelClass) {
  if (modelClass.factoryClass) return modelClass.factoryClass;
  const classState = getModelClassState(modelClass);
  if (classState?.resolvedFactory) return classState.resolvedFactory;

  const base = resolveBasePath([app()?.basePath, Config.get('app.basePath')]);
  const factoryName = `${modelClass.name}Factory`;
  const factoriesDir = path.join(base, 'database', 'factories');
  let factoryPath = resolveCodeFile(path.join(factoriesDir, factoryName));

  if (!factoryPath && fs.existsSync(factoriesDir)) {
    const matches = walkDirSync(factoriesDir).filter(f => stripCodeExtension(path.basename(f)) === factoryName);
    factoryPath = matches.find(f => f.endsWith('.js')) || matches.find(f => f.endsWith('.ts')) || matches[0] || null;
  }

  if (!factoryPath) {
    throw new DiagnosticError(
      `factory "${factoryName}" not found for model "${modelClass.name}"`,
      {
        for: `${modelClass.name}.factory()`,
        received: path.join(factoriesDir, `${factoryName}.js`),
        expected: `factory class file at database/factories/${factoryName}.js or ${factoryName}.ts`,
        tip: `run "dstrn make:factory ${factoryName} --model=${modelClass.name}"`
      }
    );
  }

  const mod = await import(pathToFileURL(factoryPath).href);
  const FactoryClass = mod.default;
  if (typeof FactoryClass !== 'function') {
    throw new DiagnosticError(
      `factory file "${path.basename(factoryPath)}" has no default export`,
      {
        for: `${modelClass.name}.factory()`,
        received: typeof FactoryClass,
        expected: 'a Factory subclass exported as default',
        tip: `export default class ${factoryName} extends Factory`
      }
    );
  }
  if (classState) classState.resolvedFactory = FactoryClass;
  return FactoryClass;
}

function applyQueuedOperations(factory, ops) {
  let current = factory;
  for (const op of ops) {
    if (typeof current[op.method] !== 'function') {
      throw new DiagnosticError(
        `factory "${current.constructor.name}" has no method "${op.method}"`,
        {
          for: op.method,
          received: 'undefined',
          expected: `method ${op.method}() on ${current.constructor.name}`,
          tip: `define ${op.method}() on ${current.constructor.name} or use .state()`
        }
      );
    }
    current = current[op.method](...op.args);
  }
  return current;
}

/**
 * create a lazy factory proxy that queues chained calls until make or create runs
 * @param {Function} modelClass - model class the factory builds
 * @param {number} [initialCount=null] - queued count applied on resolution
 * @param {Array} [initialOps=null] - queued method calls to replay on the resolved factory
 * @returns {object} proxy resolving the model factory file on make or create
 */
export function createPendingFactory(modelClass, initialCount = null, initialOps = null) {
  const ops = initialOps ? [...initialOps] : [];
  if (initialOps === null && initialCount !== null && initialCount !== undefined) {
    ops.push({ method: 'count', args: [initialCount] });
  }

  const target = {
    async make(overrides = {}) {
      const FactoryClass = await resolveFactoryClass(modelClass);
      const instance = applyQueuedOperations(new FactoryClass(modelClass), ops);
      return instance.make(overrides);
    },
    async create(overrides = {}) {
      const FactoryClass = await resolveFactoryClass(modelClass);
      const instance = applyQueuedOperations(new FactoryClass(modelClass), ops);
      return instance.create(overrides);
    }
  };

  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj || typeof prop === 'symbol') return obj[prop];
      if (prop === 'then' || prop === 'getKey' || prop === 'toJSON') return undefined;
      return (...args) => {
        return createPendingFactory(modelClass, null, [...ops, { method: prop, args }]);
      };
    }
  });
}

export default class Factory {
  static model = null;

  #modelClass;
  #count;
  #states;
  #sequences;
  #forRelations;
  #hasRelations;
  #afterMaking;
  #afterCreating;

  /**
   * register the factory class resolved for a model class
   * @param {Function} modelClass - model class
   * @param {Function} factoryClass - factory class to resolve for the model
   */
  static register(modelClass, factoryClass) {
    const classState = getModelClassState(modelClass);
    if (classState) classState.resolvedFactory = factoryClass;
  }

  /** @returns {Factory} a new instance of the called factory class */
  static new() {
    return new this();
  }

  /**
   * @param {number} n - number of instances to build
   * @returns {Factory} factory clone with the count set
   */
  static count(n) {
    return new this().count(n);
  }

  /**
   * @param {number} n - number of instances to build
   * @returns {Factory} factory clone with the count set
   */
  static times(n) {
    return new this().times(n);
  }

  /**
   * @param {object|Function} stateOrFn - attributes or a function returning attributes to merge
   * @returns {Factory} factory clone with the state queued
   */
  static state(stateOrFn) {
    return new this().state(stateOrFn);
  }

  /**
   * @param {...object|Function} items - attribute sets cycled per instance index
   * @returns {Factory} factory clone with the sequence queued
   */
  static sequence(...items) {
    return new this().sequence(...items);
  }

  /**
   * @param {object|Function} [overrides={}] - attributes or a function of current attributes and index
   * @returns {Promise<object|object[]>} one model instance, or an array when a count was set
   */
  static make(overrides = {}) {
    return new this().make(overrides);
  }

  /**
   * @param {object|Function} [overrides={}] - attributes or a function of current attributes and index
   * @returns {Promise<object|object[]>} one persisted model instance, or an array when a count was set
   */
  static create(overrides = {}) {
    return new this().create(overrides);
  }

  /**
   * @param {Function} [modelClass=null] - model class to build, falls back to the static model property
   */
  constructor(modelClass = null) {
    this.#modelClass = modelClass || this.constructor.model;
    this.#count = null;
    this.#states = [];
    this.#sequences = [];
    this.#forRelations = [];
    this.#hasRelations = [];
    this.#afterMaking = [];
    this.#afterCreating = [];
  }

  #clone() {
    const copy = new this.constructor(this.#modelClass);
    copy.#count = this.#count;
    copy.#states = [...this.#states];
    copy.#sequences = [...this.#sequences];
    copy.#forRelations = [...this.#forRelations];
    copy.#hasRelations = [...this.#hasRelations];
    copy.#afterMaking = [...this.#afterMaking];
    copy.#afterCreating = [...this.#afterCreating];
    return copy;
  }

  #resolveModelClass() {
    const ModelClass = this.#modelClass || this.constructor.model;
    if (!ModelClass) {
      throw new DiagnosticError(
        `factory "${this.constructor.name}" has no associated model`,
        {
          for: `${this.constructor.name}.model`,
          received: 'null',
          expected: 'static model = ModelClass on factory subclass',
          tip: `set static model = YourModel on ${this.constructor.name}`
        }
      );
    }
    return ModelClass;
  }

  /**
   * base attributes for built instances, override on factory subclasses
   * @param {object} [fake] - the fake data helper, passed by make and create
   * @param {number} [index] - zero-based instance index, passed by make and create
   * @returns {object} base attributes, empty object in the base class
   */
  definition() {
    return {};
  }

  /**
   * set how many instances make or create build
   * @param {number} n - positive integer count
   * @returns {Factory} factory clone with the count set
   * @throws {DiagnosticError} when n is not a positive integer
   */
  count(n) {
    if (!Number.isInteger(n) || n < 1) {
      throw new DiagnosticError(
        'factory count must be a positive integer',
        {
          for: 'count',
          received: String(n),
          expected: 'integer >= 1',
          tip: 'pass a positive integer to factory.count(n)'
        }
      );
    }
    const copy = this.#clone();
    copy.#count = n;
    return copy;
  }

  /**
   * set how many instances make or create build
   * @param {number} n - positive integer count
   * @returns {Factory} factory clone with the count set
   * @throws {DiagnosticError} when n is not a positive integer
   */
  times(n) {
    return this.count(n);
  }

  /**
   * queue a state merged over the definition attributes
   * @param {object|Function} stateOrFn - attributes, or a function of current attributes and index returning attributes
   * @returns {Factory} factory clone with the state queued
   */
  state(stateOrFn) {
    const copy = this.#clone();
    copy.#states.push(stateOrFn);
    return copy;
  }

  /**
   * queue attribute sets cycled by instance index
   * @param {...object|Function} items - attribute sets or functions of index returning attributes
   * @returns {Factory} factory clone with the sequence queued
   */
  sequence(...items) {
    const copy = this.#clone();
    copy.#sequences.push(items);
    return copy;
  }

  /**
   * attach a parent model or factory whose key fills a foreign key on built instances
   * @param {object|Factory} parentOrFactory - persisted model instance or single-instance factory
   * @param {string} [foreignKey=null] - foreign key column, inferred from the parent model name when omitted
   * @returns {Factory} factory clone with the parent queued
   * @throws {DiagnosticError} when the parent cannot produce a single instance
   */
  for(parentOrFactory, foreignKey = null) {
    const copy = this.#clone();
    copy.#forRelations.push({ target: parentOrFactory, foreignKey });
    return copy;
  }

  /**
   * queue child instances created with this factory foreign key after each create
   * @param {Factory} childFactory - single child factory instance
   * @param {string} [foreignKey=null] - foreign key column, inferred from this model name when omitted
   * @returns {Factory} factory clone with the child relation queued
   * @throws {DiagnosticError} when childFactory is an array or not a factory
   */
  has(childFactory, foreignKey = null) {
    if (Array.isArray(childFactory)) {
      throw new DiagnosticError(
        'cannot pass an array to factory.has()',
        {
          for: 'has',
          received: 'Array',
          expected: 'a single Factory instance',
          tip: 'pass a child factory like Post.factory(3) to .has()'
        }
      );
    }
    if (!childFactory || typeof childFactory.create !== 'function') {
      throw new DiagnosticError(
        'invalid child factory passed to factory.has()',
        {
          for: 'has',
          received: typeof childFactory,
          expected: 'a Factory instance',
          tip: 'pass a child factory like Post.factory(3) to .has()'
        }
      );
    }
    const copy = this.#clone();
    copy.#hasRelations.push({ target: childFactory, foreignKey });
    return copy;
  }

  /**
   * queue a hook run with each instance after it is built by make or create
   * @param {Function} fn - hook receiving the model instance
   * @returns {Factory} factory clone with the hook queued
   */
  afterMaking(fn) {
    const copy = this.#clone();
    copy.#afterMaking.push(fn);
    return copy;
  }

  /**
   * queue a hook run with each instance after it is saved by create
   * @param {Function} fn - hook receiving the persisted model instance
   * @returns {Factory} factory clone with the hook queued
   */
  afterCreating(fn) {
    const copy = this.#clone();
    copy.#afterCreating.push(fn);
    return copy;
  }

  async #buildAttributes(index, overrides, resolvedParents = []) {
    const base = await this.definition(fake, index);
    let attrs = deepCloneAttrs(base || {});

    attrs = await this.#applyStates(attrs, index);
    attrs = this.#applySequences(attrs, index);
    attrs = this.#applyForRelations(attrs, resolvedParents);

    if (typeof overrides === 'function') {
      Object.assign(attrs, await overrides(attrs, index));
    } else if (overrides && typeof overrides === 'object') {
      Object.assign(attrs, overrides);
    }
    return attrs;
  }

  async #applyStates(attrs, index) {
    let current = { ...attrs };
    for (const entry of this.#states) {
      if (typeof entry === 'function') {
        Object.assign(current, deepCloneAttrs(await entry(current, index)));
      } else if (entry && typeof entry === 'object') {
        Object.assign(current, deepCloneAttrs(entry));
      }
    }
    return current;
  }

  #applySequences(attrs, index) {
    const current = { ...attrs };
    for (const items of this.#sequences) {
      if (items.length === 0) continue;
      if (items.length === 1 && typeof items[0] === 'function') {
        Object.assign(current, deepCloneAttrs(items[0](index)));
        continue;
      }
      const chosen = items[index % items.length];
      const resolved = typeof chosen === 'function' ? chosen(index) : chosen;
      if (resolved && typeof resolved === 'object') {
        Object.assign(current, deepCloneAttrs(resolved));
      }
    }
    return current;
  }

  async #resolveForParents(persist) {
    if (this.#forRelations.length === 0) return [];
    const resolved = [];
    for (const rel of this.#forRelations) {
      const parent = await this.#resolveParent(rel.target, persist);
      const fk = rel.foreignKey || `${snakeCase(parent.constructor.name)}_id`;
      resolved.push({ parent, fk });
    }
    return resolved;
  }

  #applyForRelations(attrs, resolvedParents) {
    if (!resolvedParents || resolvedParents.length === 0) return attrs;
    const current = { ...attrs };
    for (const rel of resolvedParents) {
      current[rel.fk] = rel.parent.getKey();
    }
    return current;
  }

  async #resolveParent(target, persist) {
    if (Array.isArray(target)) {
      throw new DiagnosticError(
        'cannot pass an array to factory.for()',
        {
          for: 'for',
          received: 'Array',
          expected: 'a single Model instance or single Factory',
          tip: 'pass a single model instance or a single factory without count'
        }
      );
    }
    if (target && typeof target.create === 'function' && typeof target.make === 'function') {
      const resolved = persist ? await target.create() : await target.make();
      if (Array.isArray(resolved)) {
        throw new DiagnosticError(
          'factory passed to .for() produced multiple parent instances',
          {
            for: 'for',
            received: `Array of ${resolved.length} instances`,
            expected: 'a single parent model instance',
            tip: 'pass a single factory without count to .for()'
          }
        );
      }
      return resolved;
    }
    if (target && typeof target.getKey === 'function') {
      return target;
    }
    throw new DiagnosticError(
      'invalid parent passed to factory.for()',
      {
        for: 'for',
        received: typeof target,
        expected: 'a Model instance or Factory',
        tip: 'pass a persisted model instance or another factory to .for()'
      }
    );
  }

  async #runHooks(hooks, instance) {
    for (const hook of hooks) {
      await hook(instance);
    }
  }

  async #createHasChildren(parentInstance, ModelClass) {
    if (this.#hasRelations.length === 0) return;
    const defaultFk = `${snakeCase(ModelClass.name)}_id`;
    const parentKey = parentInstance.getKey();
    for (const rel of this.#hasRelations) {
      const fk = rel.foreignKey || defaultFk;
      await rel.target.create({ [fk]: parentKey });
    }
  }

  /**
   * build model instances without persisting them
   * @param {object|Function} [overrides={}] - attributes, or a function of current attributes and index returning attributes
   * @returns {Promise<object|object[]>} one unsaved instance when no count was set, otherwise an array of count instances
   * @throws {DiagnosticError} when no model class is associated with the factory
   */
  async make(overrides = {}) {
    const ModelClass = this.#resolveModelClass();
    const total = this.#count ?? 1;
    const instances = [];
    const resolvedParents = await this.#resolveForParents(false);

    for (let i = 0; i < total; i++) {
      const attrs = await this.#buildAttributes(i, overrides, resolvedParents);
      const instance = new ModelClass(attrs);
      await this.#runHooks(this.#afterMaking, instance);
      instances.push(instance);
    }

    return this.#count === null ? instances[0] : instances;
  }

  /**
   * build and persist model instances inside a transaction when the database supports one
   * @param {object|Function} [overrides={}] - attributes, or a function of current attributes and index returning attributes
   * @returns {Promise<object|object[]>} one persisted instance when no count was set, otherwise an array of count instances
   * @throws {DiagnosticError} when no model class is associated with the factory
   */
  async create(overrides = {}) {
    const ModelClass = this.#resolveModelClass();
    const db = ModelClass.db();
    const run = async () => {
      const total = this.#count ?? 1;
      const instances = [];
      const resolvedParents = await this.#resolveForParents(true);

      for (let i = 0; i < total; i++) {
        const attrs = await this.#buildAttributes(i, overrides, resolvedParents);
        const instance = new ModelClass(attrs);
        await this.#runHooks(this.#afterMaking, instance);
        await instance.save();
        await this.#createHasChildren(instance, ModelClass);
        await this.#runHooks(this.#afterCreating, instance);
        instances.push(instance);
      }

      return this.#count === null ? instances[0] : instances;
    };

    if (typeof db?.transaction === 'function') {
      return db.transaction(run);
    }
    return run();
  }
}