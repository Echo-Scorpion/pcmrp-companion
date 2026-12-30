// Private sign-in rehearsal. No provider URL, password or OTP on the command line.
import { createRequire } from 'node:module';
import { request } from 'node:https';
import { createInterface } from 'node:readline';
import { strict as assert } from 'node:assert';

const require = createRequire(
  new URL('../../../apps/aerial-book-builder/package.json', import.meta.url),
);
const { chromium } = require('playwright');
const host = 'login.example.invalid';
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const messages = input[Symbol.asyncIterator]();

function checkPort(port) {
  assert(Number.isInteger(port) && port >= 1024 && port <= 65535);
}

// Forward the two enrollment forms and authorization page over real TLS.
// Scope the certificate to this request. Chromium's trust store is untouched.
async function providerPage(job, original) {
  const url = new URL(original.url());
  const body = original.postDataBuffer();
  assert.equal(url.origin, 'https://' + host);
  assert.equal(original.resourceType(), 'document');
  assert.equal(url.username + url.password + url.hash, '');
  if (url.pathname === '/organization/authorize') {
    assert.equal(original.url(), job.url);
    assert.equal(original.method(), 'GET');
    assert.equal(body, null);
  } else {
    assert(['/organization/login', '/organization/factor'].includes(url.pathname));
    assert.equal(url.search, '');
    assert.equal(original.method(), 'POST');
    assert.equal(original.headers()['content-type'], 'application/x-www-form-urlencoded');
    assert(body && body.length < 8192);
  }
  const headers = { Host: host };
  if (body) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    headers['Content-Length'] = String(body.length);
  }
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: job.port,
        servername: host,
        ca: job.certificate,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        agent: false,
        method: original.method(),
        headers,
        path: url.pathname + url.search,
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          !res.socket.authorized ||
          res.headers['cache-control'] !== 'no-store'
        ) {
          res.resume();
          return reject(new Error('provider unavailable'));
        }
        const parts = [];
        res.on('data', (part) => parts.push(part));
        res.on('error', reject);
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: Buffer.concat(parts),
            headers: {
              'content-type': res.headers['content-type'],
              'cache-control': res.headers['cache-control'],
              'referrer-policy': res.headers['referrer-policy'],
            },
          });
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy());
    req.end(body || undefined);
  });
}

let browser;
let stage = 'start';
try {
  if (process.stdin.isTTY || process.stdout.isTTY) throw new Error();
  const job = JSON.parse((await messages.next()).value);
  checkPort(job.port);
  checkPort(job.callbackPort);
  const callback = 'http://127.0.0.1:' + job.callbackPort + '/companion/callback';
  const auth = new URL(job.url);
  assert.equal(auth.origin, 'https://' + host);
  assert.equal(auth.pathname, '/organization/authorize');
  assert.equal(auth.searchParams.get('redirect_uri'), callback);
  assert.equal(auth.searchParams.get('response_mode'), 'form_post');
  assert.equal(auth.searchParams.get('prompt'), 'login');
  let callbacks = 0;
  browser = await chromium.launch({
    headless: true,
    timeout: 5500,
    args: [
      '--disable-background-networking',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
  context.setDefaultTimeout(4000);
  let routeError = false;
  await context.route('**/*', async (route) => {
    try {
      const original = route.request();
      if (original.url() === callback) {
        assert.equal(original.method(), 'POST');
        assert.equal(original.resourceType(), 'document');
        assert.equal(original.headers()['content-type'], 'application/x-www-form-urlencoded');
        assert.equal(++callbacks, 1);
        await route.continue();
        return;
      }
      if (original.resourceType() !== 'document') {
        await route.abort();
        return;
      }
      await route.fulfill(await providerPage(job, original));
    } catch {
      routeError = true;
      await route.abort().catch(() => {});
    }
  });
  stage = 'provider';
  const page = await context.newPage();
  await page.goto(job.url);
  stage = 'password';
  await page.getByLabel('Test user').fill('person-1');
  await page.getByLabel('Test password').fill(job.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  stage = 'setup';
  const seed = await page.locator('#setup').textContent();
  assert(/^[A-Z2-7]{52}={4}$/.test(seed));
  process.stdout.write(JSON.stringify({ seed }) + '\n');
  const { otp } = JSON.parse((await messages.next()).value);
  assert(/^\d{6}$/.test(otp));
  await page.getByLabel('Authenticator code').fill(otp);
  stage = 'callback';
  const response = page.waitForResponse((res) => res.url() === callback);
  const [, reply] = await Promise.all([
    page.getByRole('button', { name: 'Confirm setup' }).click(),
    response,
  ]);
  assert.equal(reply.status(), 200);
  assert.equal(reply.headers()['cache-control'], 'no-store');
  await page.waitForURL(callback);
  assert.equal(
    (await page.locator('body').innerText()).trim(),
    'Return to Companion. You can close this tab.',
  );
  assert(!routeError && callbacks === 1 && (await context.cookies()).length === 0);
  await context.close();
  process.stdout.write('ok\n');
} catch {
  // Keep even synthetic identifiers out of pytest output and saved logs.
  process.stdout.write('failure-' + stage + '\n');
  process.exitCode = 1;
} finally {
  input.close();
  if (browser) await browser.close();
}
