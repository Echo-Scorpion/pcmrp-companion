// The sign-in page, the source realm and the broker are private test fixtures.
// No saved settings, traces, screenshots, persistent profile or system trust.
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { strict as assert } from 'node:assert';

const require = createRequire(
  new URL('../../../apps/aerial-book-builder/package.json', import.meta.url),
);
const { chromium } = require('playwright');
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
const origin = 'https://login.example.invalid';
let browser;
let page;
let stage = 'setup';
let screen = '';
let handoff = '';
let sentRequest = false;
let gotReply = false;

try {
  assert(!process.stdin.isTTY && !process.stdout.isTTY);
  const job = JSON.parse((await lines.next()).value);
  process.stdout.write('loaded\n');
  for (const port of [job.port, job.callbackPort])
    assert(Number.isInteger(port) && port >= 1024 && port <= 65535);
  assert(/^[A-Za-z0-9+/]{43}=$/.test(job.pin));
  const callback = 'http://127.0.0.1:' + job.callbackPort + '/companion/callback';
  const auth = new URL(job.url);
  assert.equal(auth.origin + auth.pathname, origin + '/realms/bridge/protocol/openid-connect/auth');
  assert.equal(auth.searchParams.get('redirect_uri'), callback);
  assert.equal(auth.searchParams.get('response_mode'), 'form_post');
  assert.equal(auth.searchParams.get('prompt'), 'login');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  stage = 'launch';
  browser = await chromium.launch({
    headless: true,
    timeout: 13000,
    args: [
      '--disable-background-networking',
      '--disable-quic',
      '--no-proxy-server',
      '--host-resolver-rules=MAP login.example.invalid:443 127.0.0.1:' +
        job.port +
        ',MAP * ~NOTFOUND,EXCLUDE 127.0.0.1',
      // Scope the extra trust to the TLS key generated for this private process.
      '--ignore-certificate-errors-spki-list=' + job.pin,
    ],
  });
  process.stdout.write('browser\n');
  stage = 'context';
  const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
  context.setDefaultTimeout(11000);
  let callbacks = 0;
  let refused = false;
  await context.route('**/*', async (route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      assert.equal(url.username + url.password + url.hash, '');
      if (request.url() === callback) {
        assert.equal(request.method(), 'POST');
        assert.equal(request.resourceType(), 'document');
        assert.equal(request.headers()['content-type'], 'application/x-www-form-urlencoded');
        const completion = new URLSearchParams(request.postData());
        if (completion.has('error')) {
          const reason = completion.get('error');
          handoff =
            reason === 'invalid_request'
              ? 'invalidauth'
              : reason === 'access_denied'
                ? 'denied'
                : reason === 'login_required'
                  ? 'loginrequired'
                  : 'authorization';
          throw new Error();
        }
        assert.equal(completion.get('state'), auth.searchParams.get('state'));
        assert(completion.has('code') && sentRequest && gotReply && stage === 'factor');
        assert.equal(++callbacks, 1);
      } else {
        assert.equal(url.origin, origin);
        if (!/^(\/realms\/(source|bridge)\/|\/resources\/)/.test(url.pathname)) {
          await route.abort();
          return;
        }
        if (request.method() === 'POST') {
          assert.equal(request.resourceType(), 'document');
          const form = new URLSearchParams(request.postData());
          if (url.pathname === '/realms/source/protocol/saml' && form.has('SAMLRequest')) {
            assert(!sentRequest);
            sentRequest = true;
          }
          if (
            url.pathname === '/realms/bridge/broker/office/endpoint' &&
            form.has('SAMLResponse')
          ) {
            assert(sentRequest && !gotReply);
            gotReply = true;
          }
        } else assert.equal(request.method(), 'GET');
      }
      await route.continue();
    } catch {
      refused = true;
      await route.abort().catch(() => {});
    }
  });
  stage = 'issuer';
  page = await context.newPage();
  page.on('response', (reply) => {
    if (reply.request().resourceType() !== 'document') return;
    const url = new URL(reply.url());
    const path = url.pathname;
    screen = path.startsWith('/realms/source/')
      ? 'source'
      : path.includes('/broker/office/endpoint')
        ? 'assertion'
        : path.includes('/broker/office/')
          ? 'broker'
          : path.includes('/login-actions/')
            ? 'actions'
            : path.endsWith('/auth')
              ? 'auth'
              : 'other';
    if (path.includes('/login-actions/required-action')) {
      const action = url.searchParams.get('execution');
      screen +=
        action === 'VERIFY_PROFILE' || action === 'UPDATE_PROFILE'
          ? 'profile'
          : action === 'CONFIGURE_TOTP'
            ? 'configure'
            : 'required';
    }
    if (reply.status() >= 400) screen += reply.status() >= 500 ? 'server' : 'refused';
  });
  process.stdout.write('open\n');
  await page.goto(job.url, { waitUntil: 'domcontentloaded' });
  stage = 'source';
  const login = page.locator('#kc-form-login');
  const action = new URL(await login.getAttribute('action'), page.url());
  stage = 'sourceform';
  assert(sentRequest && !gotReply);
  assert.equal(action.origin, origin);
  assert(action.pathname.startsWith('/realms/source/login-actions/'));
  await login.locator('#username').fill(job.name);
  await page.locator('#password').fill(job.password);
  process.stdout.write('login\n');
  await page.locator('#kc-login').click();
  process.stdout.write('submitted\n');
  stage = 'challenge';
  await page.locator('#otp').waitFor({ state: 'visible' });
  const form = new URL(await page.locator('form:has(#otp)').getAttribute('action'), page.url());
  assert.equal(form.origin, origin);
  assert(form.pathname.startsWith('/realms/bridge/login-actions/'));
  assert(sentRequest && gotReply);
  process.stdout.write('factor\n');
  const otp = (await lines.next()).value;
  assert(/^\d{6}$/.test(otp));
  stage = 'factor';
  await page.locator('#otp').fill(otp);
  const response = page.waitForResponse((result) => result.url() === callback);
  const [, reply] = await Promise.all([page.locator('#kc-login').click(), response]);
  stage = 'callback';
  assert.equal(reply.status(), 200);
  assert.equal(reply.headers()['cache-control'], 'no-store');
  await page.waitForURL(callback);
  assert.equal(
    (await page.locator('body').innerText()).trim(),
    'Return to Companion. You can close this tab.',
  );
  assert(!refused && callbacks === 1);
  await context.close();
  process.stdout.write('ok\n');
} catch (error) {
  // The test runner receives only a fixed stage, never a URL, form or error text.
  if (error?.name === 'TimeoutError') stage += 'timeout';
  if (error?.name === 'AssertionError') stage += 'mismatch';
  stage += handoff;
  const text = await page
    ?.locator('body')
    .innerText({ timeout: 500 })
    .catch(() => '');
  for (const [word, diagnostic] of [
    ['Invalid parameter', 'parameter'],
    ['Invalid requester', 'requester'],
    ['Invalid username', 'username'],
    ['Invalid authenticator', 'authenticator'],
    ['Invalid code', 'code'],
    ['Account is not fully set up', 'profile'],
    ['access is not allowed', 'access'],
    ['Review profile', 'review'],
    ['Update Account Information', 'update'],
    ['Update Profile', 'profile'],
    ['Mobile Authenticator Setup', 'enroll'],
    ['Username or email', 'login'],
    ['Confirm linking', 'link'],
    ['Unexpected login', 'unexpected'],
    ['You are already authenticated', 'duplicate'],
    ['Invalid sign-in', 'invalid'],
    ['Sign in to', 'signin'],
    ['unexpected error', 'unexpected'],
    ['Unknown login requester', 'requester'],
    ['Access denied', 'denied'],
    ['Invalid request', 'invalid'],
    ['An error occurred', 'invalid'],
    ['We are sorry', 'providererror'],
    ['Cookie not found', 'cookie'],
    ['Restart login', 'restart'],
    ['Cookies are required', 'cookie'],
    ['SAML', 'saml'],
  ])
    if (text?.toLowerCase().includes(word.toLowerCase())) stage += diagnostic;
  if (page)
    for (const [locator, reason] of [
      ['#kc-update-profile-form', 'profile'],
      ['#kc-form-login', 'login'],
      ['form[name="saml-post-binding"]', 'post'],
      ['#kc-otp-login-form', 'otp'],
      ['#kc-error-message', 'error'],
    ])
      if (
        await page
          .locator(locator)
          .count()
          .catch(() => 0)
      )
        stage += reason;
  process.stdout.write(
    'failure-' + stage + screen + (sentRequest ? 'sent' : '') + (gotReply ? 'received' : '') + '\n',
  );
  process.exitCode = 1;
} finally {
  input.close();
  if (browser) await browser.close();
}
