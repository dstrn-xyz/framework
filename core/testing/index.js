/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'node:path';
import fs from 'node:fs';
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import App from '../App.js';
import Env from '../support/Env.js';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import TestClient from './TestClient.js';
import TestResponse from './TestResponse.js';
import BrowserClient from './BrowserClient.js';
import DatabaseAssertions from './DatabaseAssertions.js';
import TestReporter from './TestReporter.js';
import JobFake from './JobFake.js';
import SocketFake from './SocketFake.js';
import MailFake from './MailFake.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';
import { isAppClosed, ensureAppRoutesLoaded } from '../support/AppState.js';

import {
  test,
  it,
  describe,
  Tester,
  setActiveClient
} from './TestContext.js';
import { registerClientFactory } from './Tester.js';

export {
  test,
  it,
  describe,
  Tester
};

export default test;

export const {
  before,
  after,
  beforeEach,
  afterEach,
  only,
  skip,
  todo
} = nodeTest;

export { assert };

async function prepareTestEnvironment(options = {}) {
  const basePath = resolveBasePath([options.basePath, Config.get('app.basePath')]);
  process.env.APP_ENV = 'testing';
  process.env.NODE_ENV = 'testing';
  // deterministic env file by APP_ENV: testing loads only .env.testing, anything else only .env
  const envTestingFile = Env.resolveEnvFile(basePath);
  if (!fs.existsSync(envTestingFile)) {
    throw new Error('.env.testing file not found; please create a .env.testing file for your test environment');
  }
  Env.reload(envTestingFile);

  await Config.loadDirectory(path.join(basePath, 'config'), {
    error: (msg) => {
      throw new Error(`[testing] ${msg}`);
    }
  });

  let app = getActiveApp();
  if (!app || isAppClosed(app)) {
    app = new App({
      basePath,
      enableQueue: false,
      enableWatcher: false,
      ...options
    });
  }

  await app.boot();
  await ensureAppRoutesLoaded(app);

  return app;
}

/**
 * get a test client for an app instance, an options object carrying one, or a prepared testing environment
 * @param {object} [options={}] - app instance, { app } wrapper, or prepareTestEnvironment options
 * @returns {Promise<TestClient>} the activated test client
 */
export async function testApp(options = {}) {
  let client;
  if (options instanceof App || (options && typeof options.boot === 'function')) {
    client = new TestClient(options);
  } else if (options && (options.app instanceof App || typeof options.app?.boot === 'function')) {
    client = new TestClient(options.app);
  } else {
    const app = await prepareTestEnvironment(options);
    client = new TestClient(app);
  }
  setActiveClient(client);
  return client;
}

registerClientFactory(testApp);

/**
 * open a browser client through the tester client
 * @param {string} [uri=/] - uri to visit
 * @param {object} [options={}] - browser options
 * @returns {Promise<object>} browser client from Tester.browse
 */
export async function browse(uri = '/', options = {}) {
  return Tester.browse(uri, options);
}

export {
  TestClient,
  TestResponse,
  BrowserClient,
  DatabaseAssertions,
  TestReporter,
  JobFake,
  SocketFake,
  MailFake
};