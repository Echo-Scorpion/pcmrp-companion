// Only intercepted synthetic requests. Run against the separately built capture site.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const root = new URL('../../../../tmp/capture-web/', import.meta.url);
const origin = 'https://fixture.invalid';
const base = origin + '/capture/';
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: 'c9438fcb-c513-49a4-ac11-241de7269ebb',
};
const envelope = { contract: 'companion-v1', context };
const headings = {
  trigger: 'When this many remain',
  refill: 'Replenish this many',
  source: 'From',
  purchase: 'Purchase',
};
const existing = {
  card_id: 'BIN-5',
  part_number: 'CLIP',
  refill: '30',
  trigger: '20',
  stock_unit: 'EA',
  area: 'Stores',
  bin: 'A',
  source_kind: 'move',
  source: 'Cell 1',
};
const label = [
  '111111100001101111111',
  '100000101011001000001',
  '101110100101001011101',
  '101110100111101011101',
  '101110101100101011101',
  '100000100010101000001',
  '111111101010101111111',
  '000000000101100000000',
  '101010100001000010010',
  '000101001010001100101',
  '110101110010100011010',
  '001111011100001101010',
  '110010100110101001000',
  '000000001111010000001',
  '111111100101011000101',
  '100000100011110010100',
  '101110101001011111111',
  '101110100010001001010',
  '101110101110100100101',
  '100000100010001000011',
  '111111101100101001001',
];
const button = (page, name) => page.getByRole('button', { name, exact: true });
const field = (page, name) =>
  page.getByRole(
    [
      'Method',
      'Template',
      'Pull QR',
      'Band color',
      'Barcode format',
      'Print language',
      'Header text color',
    ].includes(name)
      ? 'combobox'
      : 'textbox',
    {
      name,
      exact: true,
    },
  );

async function fixture(browser) {
  const page = await browser.newPage({
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    isMobile: true,
    locale: 'en-US',
    serviceWorkers: 'block',
  });
  const state = { calls: [], writes: [], errors: [], lost: false, revoked: false };
  const csp = (await readFile(new URL('web.config', root), 'utf8')).match(
    /Content-Security-Policy" value="([^"]+)"/,
  )[1];
  page.on('pageerror', (error) => state.errors.push(error.message));
  page.on('console', (item) => {
    if (item.type() === 'error' && /security policy|uncaught/i.test(item.text()))
      state.errors.push(item.text());
  });
  await page.addInitScript(() => {
    window.hiddenForTest = false;
    Object.defineProperty(document, 'hidden', { get: () => window.hiddenForTest });
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    if (!url.startsWith(base) || /[?#]/.test(url)) {
      state.errors.push('unexpected URL');
      return route.abort();
    }
    const path = url.slice(base.length);
    if (!path || /^assets\/[\w.-]+\.(css|js)$/.test(path))
      return route.fulfill({
        path: fileURLToPath(new URL(path || 'index.html', root)),
        headers: {
          'content-security-policy': csp,
          'cache-control': 'no-store',
          'referrer-policy': 'same-origin',
        },
      });
    if (!['api/session', 'api/card', 'api/save-card'].includes(path)) {
      state.errors.push(path);
      return route.abort();
    }
    const body = request.postDataJSON();
    const headers = await request.allHeaders();
    const id = headers['x-pcmrp-command-id'];
    state.calls.push({ path, body, id, headers, method: request.method() });
    if (state.revoked) return route.fulfill({ status: 403, json: { error: 'forbidden' } });
    if (path === 'api/session') return route.fulfill({ json: envelope });
    if (path === 'api/card') {
      const editing = body.intent === 'edit';
      return route.fulfill({
        json: {
          ...envelope,
          card_id: body.card_id,
          version: editing ? '9' : '0',
          card: editing ? existing : null,
          purchasing: !editing,
          procedures: !editing,
          policy_revision: '4',
          approval_required: !editing,
          headings,
          restricted_tags: ['Controlled'],
        },
      });
    }
    state.writes.push({ id, body: request.postData() });
    if (body.expected_review && !state.lost) {
      state.lost = true;
      return route.abort();
    }
    return route.fulfill({
      json: {
        ...envelope,
        reference: body.rows[0].card.card_id,
        outcome: body.expected_review ? 'kanban_submitted' : 'saved',
        revision: body.expected_review ? '77' : '10',
      },
    });
  });
  await page.goto(base + '#kanban');
  await expect(page).toHaveURL(base);
  await expect(button(page, 'New card')).toBeVisible();
  assert.deepEqual(state.calls, []);
  return { page, state };
}

async function photo(page, rows) {
  const data = await page.evaluate((rows) => {
    const canvas = document.createElement('canvas');
    canvas.height = canvas.width = rows ? (rows.length + 8) * 8 : 180;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'black';
    if (rows)
      rows.forEach((row, y) =>
        [...row].forEach((c, x) => {
          if (c === '1') ctx.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8);
        }),
      );
    else {
      ctx.fillStyle = '#32736c';
      ctx.fillRect(50, 40, 80, 100);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, rows);
  return { name: 'fixture.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') };
}
async function check(page, state) {
  assert.deepEqual(state.errors, []);
  for (const { method, path, headers, id, body } of state.calls) {
    assert.equal(method, 'POST');
    assert.equal(headers.origin, origin);
    assert.equal(headers.referer, base);
    assert.equal(headers['x-pcmrp-contract'], 'companion-v1');
    if (path === 'api/save-card') assert.match(id, /^[a-f0-9-]{36}$/);
    else assert.equal(id, undefined);
    if (path === 'api/session') assert.deepEqual(body, {});
    else assert.deepEqual(body.expected_context, context);
    assert.equal(body.ticket, undefined);
  }
  assert.deepEqual(
    await page.evaluate(() => [localStorage.length, sessionStorage.length, history.state]),
    [0, 0, null],
  );
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
}

test('Kanban phone · camera photo, buyer fields, approval and exact replay in a private tab', async () => {
  const browser = await chromium.launch();
  try {
    const { page, state } = await fixture(browser);
    const id = field(page, 'Card ID');
    await id.fill('BIN-ß');
    await id.press('Enter');
    await expect(id).toBeFocused();
    await expect(id).toHaveAttribute('aria-invalid', 'true');
    await expect(id).toHaveValue('BIN-ß');
    assert.deepEqual(state.calls, []);
    await field(page, 'Card ID').fill('BIN-12');
    await button(page, 'Check ID').click();
    await button(page, 'Review card').click();
    await expect(field(page, 'Part number')).toBeFocused();
    await field(page, 'Template').selectOption('write_on');
    await field(page, 'Part number').fill('WASHER-25');
    await field(page, 'Area').fill('Stores');
    await field(page, 'Bin').fill('L');
    await field(page, 'Second bin').fill('R');
    const camera = page.locator('input[type=file][capture=environment]');
    await camera.setInputFiles(await photo(page));
    await field(page, 'Photo description').fill('Green spacer');
    await field(page, 'Method').selectOption('buy');
    await field(page, 'Supplier').fill('Fixture supply');
    await field(page, 'Order when this many remain').fill('12');
    await field(page, 'Replenish this many').fill('48');
    await field(page, 'Purchase quantity').fill('2');
    await field(page, 'Purchase unit').fill('Box');
    await field(page, 'Lead days').fill('10');
    await page.locator('summary').filter({ hasText: 'Supplier details' }).click();
    await field(page, 'Email').fill('supply@example.invalid');
    await field(page, 'CC').fill('copy@example.invalid');
    await field(page, 'BCC').fill('office@example.invalid');
    await page.locator('summary').filter({ hasText: 'Email template' }).click();
    await field(page, 'Second email').fill('second@example.invalid,desk@example.invalid');
    await field(page, 'Second email subject').fill('Review package');
    await field(page, 'Second email message').fill('Include freight.');
    await field(page, 'Second BCC').fill('private@example.invalid');
    await field(page, 'Quoted price').fill('6.50');
    await field(page, 'Freight').fill('2.00');
    await field(page, 'Supplier link').fill('https://vendor.invalid/item');
    await field(page, 'Second link').fill('https://vendor.invalid/pack');
    await field(page, 'Band color').selectOption('violet');
    await field(page, 'Custom field 1').fill('West');
    await field(page, 'Custom field 2').fill('0012');
    await field(page, 'Print language').selectOption('es');
    await page.getByRole('checkbox', { name: 'Custom header color' }).check();
    await field(page, 'Header color · #').fill('#005E54');
    await field(page, 'Header text color').selectOption('white');
    await field(page, 'Supplier item').fill('W-25');
    await field(page, 'Code 39').fill('w25');
    await field(page, 'Barcode format').selectOption('128');
    await expect(field(page, 'Code 128')).toHaveValue('W25');
    await field(page, 'Barcode format').selectOption('39');
    await field(page, 'SOP').fill('ins-10');
    await field(page, 'Second SOP').fill('ins-14');
    await field(page, 'Pull QR').selectOption('procedure2');
    await expect(field(page, 'Pull QR')).toHaveValue('procedure2');
    await field(page, 'Pull QR').selectOption('procedure');
    await page.locator('summary').filter({ hasText: 'Printed labels' }).click();
    await field(page, 'Source label').fill('Vendor');
    await field(page, 'Printed labels · PO number').fill('Order ref');
    await field(page, 'Template').selectOption('standard');
    await expect(field(page, 'Pull QR')).toHaveValue('procedure');
    await expect(field(page, 'Second link')).toHaveValue('https://vendor.invalid/pack');
    await expect(field(page, 'Printed labels · PO number')).toHaveValue('Order ref');
    await field(page, 'Template').selectOption('write_on');
    await field(page, 'Pull QR').selectOption('supplier');
    await field(page, 'Tags').fill('Steel, Hardware');
    await button(page, 'Review card').click();
    await expect(field(page, 'Change note')).toBeFocused();
    assert.equal(state.writes.length, 0);
    await field(page, 'Change note').fill('Set up the new stock location.');
    await field(page, 'Change note').press('Enter');
    await expect(page.getByRole('table')).toContainText('Green spacer');
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(page.getByRole('table')).toContainText('0012');
    await check(page, state);
    assert.equal(state.writes.length, 0);
    const send = button(page, 'Send for review');
    await expect(send).toBeDisabled();
    await page.getByRole('checkbox').check();
    await send.click();
    await button(page, 'Verify original save').click();
    await expect(page.getByText('Review submission · 77')).toBeVisible();
    assert.equal(state.writes.length, 2);
    assert.deepEqual(state.writes[0], state.writes[1]);
    const saved = JSON.parse(state.writes[0].body);
    assert.equal(saved.expected_review, true);
    assert.equal(saved.expected_policy, '4');
    assert.equal(saved.rows[0].expected_version, '0');
    const card = saved.rows[0].card;
    assert.equal(card.photo.mime, 'image/jpeg');
    assert.equal(card.photo.alt, 'Green spacer');
    assert.equal(card.design.template, 'write_on');
    assert.equal(card.design.qr_target, 'supplier');
    assert.equal(card.design.color, 'violet');
    assert.equal(card.design.custom_field_1, 'West');
    assert.equal(card.design.custom_field_2, '0012');
    assert.equal(card.design.print_language, 'es');
    assert.equal(card.design.header_color, '#005E54');
    assert.equal(card.design.header_text_color, 'white');
    assert.equal(card.design.barcode, 'W25');
    assert.equal(card.design.item_code, 'W-25');
    assert.equal(card.procedure_id, 'INS-10');
    assert.equal(card.second_procedure_id, 'INS-14');
    assert.equal(card.supplier.second_email.email, 'second@example.invalid');
    assert.deepEqual(card.supplier.second_email.to_more, ['desk@example.invalid']);
    assert.deepEqual(card.supplier.second_email.bcc, ['private@example.invalid']);
    assert.equal(card.supplier.second_email.subject, 'Review package');
    assert.deepEqual(card.design.headings, {
      ...headings,
      source: 'Vendor',
      order_number: 'Order ref',
    });
    assert.deepEqual(card.supplier.links, [
      'https://vendor.invalid/item',
      'https://vendor.invalid/pack',
    ]);
    assert.deepEqual(card.supplier.cc, ['copy@example.invalid']);
    assert.deepEqual(card.supplier.bcc, ['office@example.invalid']);
    assert.equal(card.supplier.currency, 'USD');
    assert.equal(card.lead_days, 10);
    assert.equal(card.order_quantity, '2');
    await expect(page.getByText('office@example.invalid')).toHaveCount(0);
    await check(page, state);
  } finally {
    await browser.close();
  }
});

test('Kanban phone · exact printed lookup, bilingual revision and access loss after hiding', async () => {
  const browser = await chromium.launch();
  try {
    const { page, state } = await fixture(browser);
    await button(page, 'Edit card').click();
    await page.locator('input[type=file]').setInputFiles(await photo(page, label));
    await expect(field(page, 'Card ID')).toHaveValue('KB/BIN-5/9');
    assert.deepEqual(state.calls, []);
    await button(page, 'Open card').click();
    await expect(field(page, 'Part number')).toHaveValue('CLIP');
    await expect(field(page, 'SOP')).toHaveCount(0);
    await expect(field(page, 'Second SOP')).toHaveCount(0);
    await expect(field(page, 'Pull QR').locator('option[value="procedure"]')).toHaveCount(0);
    await expect(field(page, 'Pull QR').locator('option[value="supplier"]')).toHaveCount(0);
    assert.equal(state.calls[1].body.label_version, '9');
    await button(page, 'Español').click();
    await expect(field(page, 'Número de pieza')).toHaveValue('CLIP');
    await button(page, 'English').click();
    await field(page, 'Method').selectOption('buy');
    await expect(page.getByText('Supplier details', { exact: true })).toHaveCount(0);
    await field(page, 'Supplier item').fill('W-25');
    await field(page, 'Method').selectOption('move');
    await expect(field(page, 'Supplier item')).toHaveCount(0);
    await expect(field(page, 'Source')).toHaveValue('');
    await field(page, 'Source').fill('Cell 1');
    await field(page, 'Bin').fill('C');
    await field(page, 'Change note').fill('Moved to the next shelf');
    await button(page, 'Review card').click();
    await expect(page.getByRole('row', { name: 'Bin A C' })).toBeVisible();
    await page.getByRole('checkbox').check();
    await button(page, 'Save released card').click();
    await expect(page.getByText('Saved version · 10')).toBeVisible();
    await button(page, 'Open another card').click();
    await button(page, 'Edit card').click();
    await field(page, 'Card ID').fill('BIN-5');
    await button(page, 'Open card').click();
    await expect(field(page, 'Part number')).toBeVisible();
    await page.evaluate(() => {
      window.hiddenForTest = true;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(field(page, 'Part number')).toBeHidden();
    state.revoked = true;
    await page.evaluate(() => {
      window.hiddenForTest = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByText('Card closed')).toBeVisible();
    await expect(field(page, 'Part number')).toHaveCount(0);
    assert.equal(state.writes.length, 1);
    await check(page, state);
  } finally {
    await browser.close();
  }
});

// Hold one reply at a time and preserve the journal checked by check().
async function onePhoneReply({ page, state }, path, respond) {
  await page.route(
    base + path,
    async (route) => {
      const request = route.request();
      const headers = await request.allHeaders();
      const id = headers['x-pcmrp-command-id'];
      const body = request.postDataJSON();
      state.calls.push({ path, body, id, headers, method: request.method() });
      if (path === 'api/save-card') state.writes.push({ id, body: request.postData() });
      return respond(route);
    },
    { times: 1 },
  );
}

const moveNote = 'Move the clips to shelf C';
const changedMessage =
  'The ID, version or access rules changed. Check the current card at the workstation.';

async function reviewedMove(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const trial = await fixture(browser);
  const { page, state } = trial;
  await button(page, 'Edit card').click();
  await field(page, 'Card ID').fill('KB/BIN-5/9');
  await button(page, 'Open card').click();
  await expect(field(page, 'Bin')).toHaveValue('A');
  await field(page, 'Bin').fill('C');
  await field(page, 'Change note').fill(moveNote);
  await button(page, 'Review card').click();
  await expect(page.getByRole('row', { name: 'Bin A C' })).toBeVisible();
  await expect(page.getByText(moveNote, { exact: true })).toBeVisible();
  const save = button(page, 'Save released card');
  await expect(save).toBeDisabled();
  await page.getByRole('checkbox').check();
  await expect(save).toBeEnabled();
  assert.deepEqual(
    state.calls.map((call) => call.path),
    ['api/session', 'api/card', 'api/session', 'api/card'],
  );
  assert.equal(state.calls[1].body.label_version, '9');
  assert.deepEqual(state.calls[3].body, state.calls[1].body);
  assert.deepEqual(state.writes, []);
  await check(page, state);
  return trial;
}

async function phoneVisibility(page, hidden) {
  await page.evaluate((value) => {
    window.hiddenForTest = value;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  if (!hidden) return;
  await expect(page.getByRole('status')).toHaveText('Checking access…');
  await expect(page.locator('main h1')).toBeHidden();
  await expect(page.getByText(moveNote, { exact: true })).toBeHidden();
  await expect(page.locator('main table')).toBeHidden();
  await expect(button(page, 'Save released card')).toHaveCount(0);
  await expect(button(page, 'Verify original save')).toHaveCount(0);
}

async function expectPhoneClosed({ page, state }, message) {
  await expect(page.getByRole('heading', { name: 'Card closed', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(message);
  await expect(page.locator('main table, main input, main button')).toHaveCount(0);
  await expect(page.getByText(moveNote, { exact: true })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('BIN-5');
  await check(page, state);
}

function checkReviewedMove(write) {
  const body = JSON.parse(write.body);
  assert.equal(body.note, moveNote);
  assert.equal(body.expected_policy, '4');
  assert.equal(body.expected_review, false);
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].expected_version, '9');
  assert.equal(body.rows[0].card.card_id, 'BIN-5');
  assert.equal(body.rows[0].card.bin, 'C');
}

test('Kanban phone · hiding during save keeps only the original retry', async (t) => {
  const trial = await reviewedMove(t);
  const { page, state } = trial;
  const start = state.calls.length;
  let finish;
  let settled = false;
  const settle = (request) => {
    if (request.url() === base + 'api/save-card') settled = true;
  };
  page.on('requestfailed', settle);
  page.on('requestfinished', settle);
  await onePhoneReply(trial, 'api/save-card', (route) => {
    // The server could have recorded version 10 before the phone lost the reply.
    finish = () =>
      route.fulfill({
        json: { ...envelope, reference: 'BIN-5', outcome: 'saved', revision: '10' },
      });
  });
  await button(page, 'Save released card').click();
  await expect.poll(() => typeof finish).toBe('function');
  await expect(page.getByRole('status')).toHaveText('Saving…');
  assert.equal(state.writes.length, 1);
  checkReviewedMove(state.writes[0]);
  await phoneVisibility(page, true);
  await finish();
  await expect.poll(() => settled).toBe(true);
  await expect(page.getByRole('status')).toHaveText('Checking access…');

  // A failed account check must keep the card masked. Neither return nor Check
  // again may submit the command or look up the possibly superseded label.
  await onePhoneReply(trial, 'api/session', (route) =>
    route.fulfill({ status: 503, json: { error: 'unavailable' } }),
  );
  await phoneVisibility(page, false);
  await expect(page.getByRole('alert')).toHaveText('Check the staff network and try again.');
  await expect(page.locator('main h1')).toBeHidden();
  const verify = button(page, 'Verify original save');
  await expect(verify).toHaveCount(0);
  await button(page, 'Check again').click();
  await expect(verify).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('The reply is uncertain.');
  await expect(page.locator('main input, main table')).toHaveCount(0);
  await expect(button(page, 'Save released card')).toHaveCount(0);
  await expect(button(page, 'Edit details')).toHaveCount(0);
  assert.deepEqual(
    state.calls.slice(start).map((call) => call.path),
    ['api/save-card', 'api/session', 'api/session'],
  );
  assert.equal(state.writes.length, 1);
  await check(page, state);
  await verify.click();
  await expect(page.getByText('Saved version · 10', { exact: true })).toBeVisible();
  assert.equal(state.writes.length, 2);
  assert.deepEqual(state.writes[1], state.writes[0]);
  await check(page, state);
});

test('Kanban phone · another account cannot retry a lost save', async (t) => {
  const trial = await reviewedMove(t);
  const { page, state } = trial;
  await onePhoneReply(trial, 'api/save-card', (route) => route.abort());
  await button(page, 'Save released card').click();
  await expect(button(page, 'Verify original save')).toBeVisible();
  assert.equal(state.writes.length, 1);
  const start = state.calls.length;
  await phoneVisibility(page, true);
  await onePhoneReply(trial, 'api/session', (route) =>
    route.fulfill({
      json: {
        ...envelope,
        context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' },
      },
    }),
  );
  await phoneVisibility(page, false);
  await expectPhoneClosed(trial, 'The account or service changed. Open the staff code again.');
  assert.deepEqual(
    state.calls.slice(start).map((call) => call.path),
    ['api/session'],
  );
  assert.equal(state.writes.length, 1);
});

async function changedWhileReviewing(t, response) {
  const trial = await reviewedMove(t);
  const { page, state } = trial;
  const start = state.calls.length;
  await phoneVisibility(page, true);
  let respond;
  await onePhoneReply(trial, 'api/card', (route) => {
    respond = () => route.fulfill(response);
  });
  await phoneVisibility(page, false);
  await expect.poll(() => typeof respond).toBe('function');
  // A valid session alone must not uncover a previously confirmed preview.
  await expect(page.getByRole('status')).toHaveText('Checking access…');
  await expect(page.getByText(moveNote, { exact: true })).toBeHidden();
  await expect(page.locator('main table')).toBeHidden();
  await expect(button(page, 'Save released card')).toHaveCount(0);
  await respond();
  await expectPhoneClosed(trial, changedMessage);
  assert.deepEqual(
    state.calls.slice(start).map((call) => call.path),
    ['api/session', 'api/card'],
  );
  assert.deepEqual(state.calls.at(-1).body, {
    expected_context: context,
    card_id: 'BIN-5',
    intent: 'edit',
    label_version: '9',
  });
  assert.deepEqual(state.writes, []);
}

test('Kanban phone · a replaced label closes a confirmed preview', async (t) => {
  await changedWhileReviewing(t, { status: 409, json: { error: 'stale_lean' } });
});

test('Kanban phone · new approval rules close a confirmed preview', async (t) => {
  await changedWhileReviewing(t, {
    json: {
      ...envelope,
      card_id: existing.card_id,
      version: '9',
      card: existing,
      purchasing: false,
      procedures: false,
      policy_revision: '5',
      approval_required: true,
      headings,
      restricted_tags: ['Controlled'],
    },
  });
});

test('Kanban phone · approval changed at save closes the card without retry', async (t) => {
  const trial = await reviewedMove(t);
  const { page, state } = trial;
  const start = state.calls.length;
  await phoneVisibility(page, true);
  await phoneVisibility(page, false);
  await expect(page.getByRole('row', { name: 'Bin A C' })).toBeVisible();
  await expect(page.getByText(moveNote, { exact: true })).toBeVisible();
  assert.deepEqual(
    state.calls.slice(start).map((call) => call.path),
    ['api/session', 'api/card'],
  );
  assert.deepEqual(state.writes, []);
  await expect(button(page, 'Save released card')).toBeEnabled();
  await onePhoneReply(trial, 'api/save-card', (route) =>
    route.fulfill({ status: 409, json: { error: 'kanban_policy' } }),
  );
  await button(page, 'Save released card').click();
  await expectPhoneClosed(trial, changedMessage);
  assert.equal(state.writes.length, 1);
  checkReviewedMove(state.writes[0]);
});
