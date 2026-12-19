/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, before, after, assert, browse, Tester, TestClient, BrowserClient } from '../core/testing/index.js';
import App from '../core/App.js';
import Config from '../core/support/Config.js';

describe('browser testing harness', () => {
  let app;

  before(async () => {
    Config.register('app', {
      env: 'testing',
      debug: false,
      url: 'http://localhost',
      key: 'test-app-key-32-chars-long-abc'
    });

    app = new App({ sessionDriver: 'memory' });

    app.router.get('/form', (req, res) => {
      res.send(`
        <html>
          <body>
            <h1>test form</h1>
            <a href="/about" id="about-link">about us</a>
            <a href="/about" id="nested-link"><span id="link-span">about nested</span></a>
            <form action="/submit" method="POST">
              <input type="text" name="username" value="" />
              <input type="text" name="bio" value="default bio" placeholder="search users" />
              <input type="checkbox" name="agree" value="yes" />
              <select name="role">
                <option value="user" selected>user</option>
                <option value="admin">admin</option>
              </select>
              <button type="button" id="cancel-btn">cancel</button>
              <button type="submit" id="submit-btn">save</button>
              <button type="submit" id="nested-btn"><span id="nested-span">nested save</span></button>
            </form>
          </body>
        </html>
      `);
    });

    app.router.get('/multi-form', (req, res) => {
      res.send(`
        <html>
          <body>
            <h1>multi input form</h1>
            <form action="/multi-submit" method="POST">
              <input type="checkbox" name="tags[]" value="php" />
              <input type="checkbox" name="tags[]" value="js" />
              <input type="checkbox" name="categories" value="tech" />
              <input type="checkbox" name="categories" value="science" />
              <select name="skills[]" multiple>
                <option value="node" selected>node</option>
                <option value="python">python</option>
                <option value="ruby">ruby</option>
              </select>
              <input type="text" name="secret" value="disabled-val" disabled />
              <button type="submit" id="multi-submit-btn">submit</button>
            </form>
          </body>
        </html>
      `);
    });

    app.router.post('/multi-submit', (req, res) => {
      const { tags, categories, skills, secret } = req.body;
      res.send(`
        <html>
          <body>
            <h1>multi submitted</h1>
            <p id="tags">${JSON.stringify(tags || [])}</p>
            <p id="categories">${JSON.stringify(categories || [])}</p>
            <p id="skills">${JSON.stringify(skills || [])}</p>
            <p id="secret">${secret ? 'present' : 'missing'}</p>
          </body>
        </html>
      `);
    });

    app.router.post('/submit', (req, res) => {
      const { username, agree, role } = req.body;
      res.send(`
        <html>
          <body>
            <h1>submitted successfully</h1>
            <p>user: ${username}</p>
            <p>agree: ${agree || 'no'}</p>
            <p>role: ${role}</p>
          </body>
        </html>
      `);
    });

    app.router.get('/about', (req, res) => {
      res.send('<html><body><h1>about page</h1></body></html>');
    });

    app.router.get('/redirect-test', (req, res) => {
      res.redirect('/about');
    });

    app.router.get('/dcomponent-form', (req, res) => {
      res.send(`
        <html>
          <body>
            <d-form action="/dcomponent-submit" method="POST">
              <d-text-input name="email" value=""></d-text-input>
              <d-checkbox name="newsletter" value="1"></d-checkbox>
              <d-toggle name="dark_mode" value="on"></d-toggle>
              <d-toggle name="billing_period" value="1"></d-toggle>
              <button type="submit" id="dcomp-submit">save</button>
            </d-form>
          </body>
        </html>
      `);
    });

    app.router.post('/dcomponent-submit', (req, res) => {
      const { email, newsletter, dark_mode, billing_period } = req.body;
      res.send(`<html><body><p>email: ${email}</p><p>news: ${newsletter || '0'}</p><p>dark: ${dark_mode || '0'}</p><p>plan: ${billing_period || '0'}</p></body></html>`);
    });

    app.router.get('/auth-check', (req, res) => {
      const authUser = req.user?.name || 'guest';
      const theme = req.cookies?.theme || 'light';
      res.send(`<html><body><p id="user">${authUser}</p><p id="theme">${theme}</p></body></html>`);
    });

    app.router.get('/custom-inputs-form', (req, res) => {
      res.send(`
        <html>
          <body>
            <d-form action="/custom-inputs-submit" method="POST">
              <d-key name="shortcut" value="cmd+k"></d-key>
              <d-datepicker name="dob"></d-datepicker>
              <d-color-picker name="theme"></d-color-picker>
              <d-questionnaire name="survey"></d-questionnaire>
              <d-toggle name="billing_mode"><span>a</span><span>b</span></d-toggle>
              <d-slider name="level"></d-slider>
              <button type="submit" id="custom-submit">send</button>
            </d-form>
          </body>
        </html>
      `);
    });

    app.router.post('/custom-inputs-submit', (req, res) => {
      res.send(JSON.stringify(req.body));
    });
  });

  after(async () => {
    if (app) await app.close();
  });

  it('navigates and asserts page contents and elements', async () => {
    const page = await browse('/form', { app });

    page.assertPath('/form');
    page.assertSee('test form');
    page.assertDontSee('nonexistent text');
    page.assertElement('h1');
    page.assertElement('#about-link');
    page.assertMissing('.not-here');
  });

  it('clicks link to navigate to new page', async () => {
    const page = await browse('/form', { app });
    await page.click('#about-link');

    page.assertPath('/about');
    page.assertSee('about page');
  });

  it('clicks nested element inside link to navigate', async () => {
    const page = await browse('/form', { app });
    await page.click('#link-span');

    page.assertPath('/about');
    page.assertSee('about page');
  });

  it('fills inputs and submits form via button click', async () => {
    const page = await browse('/form', { app });

    page.type('input[name="username"]', 'charlie');
    page.assertValue('input[name="username"]', 'charlie');

    page.check('input[name="agree"]');
    page.assertChecked('input[name="agree"]');

    page.select('select[name="role"]', 'admin');
    page.assertValue('select[name="role"]', 'admin');

    await page.click('#submit-btn');

    page.assertPath('/submit');
    page.assertSee('submitted successfully');
    page.assertSee('user: charlie');
    page.assertSee('agree: yes');
    page.assertSee('role: admin');
  });

  it('does not submit form when clicking button with type button', async () => {
    const page = await browse('/form', { app });
    await page.click('#cancel-btn');

    page.assertPath('/form');
    page.assertSee('test form');
  });

  it('clears input with default attribute value to empty string', async () => {
    const page = await browse('/form', { app });
    page.assertValue('input[name="bio"]', 'default bio');

    page.type('input[name="bio"]', '');
    page.assertValue('input[name="bio"]', '');
  });

  it('submits form when clicking nested element inside submit button', async () => {
    const page = await browse('/form', { app });
    page.type('input[name="username"]', 'nested-user');

    await page.click('#nested-span');

    page.assertPath('/submit');
    page.assertSee('submitted successfully');
    page.assertSee('user: nested-user');
  });

  it('follows redirects during direct navigation', async () => {
    const page = await browse('/redirect-test', { app });
    page.assertPath('/about');
    page.assertSee('about page');
  });

  it('matches compound selector with spaces inside attribute quotes', async () => {
    const page = await browse('/form', { app });
    page.assertElement('input[placeholder="search users"]');
  });

  it('collects multi value inputs including arrays, repeated names and select multiple', async () => {
    const page = await browse('/multi-form', { app });

    page.check('input[value="php"]');
    page.check('input[value="js"]');
    page.check('input[value="tech"]');
    page.check('input[value="science"]');
    page.select('select[name="skills[]"]', ['node', 'python']);

    await page.click('#multi-submit-btn');

    page.assertPath('/multi-submit');
    page.assertSee('multi submitted');
    page.assertSee('["php","js"]');
    page.assertSee('["tech","science"]');
    page.assertSee('["node","python"]');
    page.assertSee('missing');
  });

  it('collects dframework custom component inputs in form', async () => {
    const page = await browse('/dcomponent-form', { app });

    page.type('d-text-input[name="email"]', 'dstrn@example.com');
    page.check('d-checkbox[name="newsletter"]');
    page.check('d-toggle[name="dark_mode"]');

    await page.click('#dcomp-submit');

    page.assertPath('/dcomponent-submit');
    page.assertSee('email: dstrn@example.com');
    page.assertSee('news: 1');
    page.assertSee('dark: on');
    page.assertSee('plan: 1');
  });

  it('navigates via Tester.browse facade and TestClient.browse', async () => {
    const page = await Tester.browse('/form', { app });
    page.assertSee('test form');
    page.assertElement('button#submit-btn');

    const client = new TestClient(app);
    const clientPage = await client.browse('/form');
    clientPage.assertSee('test form');
    clientPage.assertElement('button#submit-btn');
  });

  it('forwards cookies and user authentication to browser client', async () => {
    const client = new TestClient(app);
    client.actingAs({ id: 1, name: 'admin_user' });
    client.withCookies({ theme: 'dark' });

    const page = await client.browse('/auth-check');
    page.assertSee('admin_user');
    page.assertSee('dark');
  });

  it('unchecks a checkbox and asserts the unchecked state', async () => {
    const page = await browse('/form', { app });

    page.assertNotChecked('input[name="agree"]');
    page.check('input[name="agree"]');
    page.assertChecked('input[name="agree"]');
    assert.throws(() => page.assertNotChecked('input[name="agree"]'), /expected element .* to not be checked/);

    page.uncheck('input[name="agree"]');
    page.assertNotChecked('input[name="agree"]');
    assert.throws(() => page.assertChecked('input[name="agree"]'), /expected element .* to be checked/);
  });

  it('delegates migrate rollback seed and useTransaction through BrowserClient', async () => {
    let rolledBack = false;
    const fakeApp = {
      boot: async () => {},
      db: {
        driver: {},
        async transaction(fn) {
          try {
            await fn({});
          } catch (err) {
            if (err.message === '__test_rollback__') {
              rolledBack = true;
              return;
            }
            throw err;
          }
        }
      }
    };
    const page = new BrowserClient(fakeApp);

    await page.migrate();
    await page.rollback();
    await page.seed();

    let ran = false;
    const result = await page.useTransaction(async () => {
      ran = true;
      return 42;
    });
    assert.equal(ran, true);
    assert.equal(result, 42);
    assert.equal(rolledBack, true);
  });

  it('collects custom key, color picker, questionnaire, and omits empty datepicker values', async () => {
    const page = await browse('/custom-inputs-form', { app });
    await page.click('#custom-submit');

    page.assertPath('/custom-inputs-submit');
    page.assertSee('"shortcut":"cmd+k"');
    page.assertSee('"theme":"#d3ac5f"');
    page.assertSee('"survey":"{}"');
    page.assertSee('"billing_mode":"0"');
    page.assertSee('"level":"0.5"');
    page.assertDontSee('"dob"');
  });
});
