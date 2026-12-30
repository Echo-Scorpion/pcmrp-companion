// No browser, database, child process or filesystem access. Run with node --test.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  checkReview,
  missingDrawing,
  PilotChecks,
  checkDesktopProbe,
} from './mrp-pilot-checks.mjs';
import { pilotWorker } from './mrp-pilot-worker.mjs';

const limits = {
  hello: 25,
  startup: 25,
  reply: 25,
  shutdown: 25,
  failure: 25,
  killed: 25,
  receipt: 25,
};
const run = 'mrp-aaaaaaaaaaaa';

function fixture({ hung = false, receipt = true } = {}) {
  const child = Object.assign(new EventEmitter(), {
    pid: 101, // A stream-only test double. No system process is queried or signalled.
    exitCode: null,
    signalCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kills: 0,
    checks: [],
    kill() {
      this.kills++;
      this.emit('exit', null);
    },
  });
  if (!hung) child.stdin.once('finish', () => child.emit('exit', 0));
  const worker = pilotWorker(child, limits, async (directory, forced) => {
    child.checks.push([directory, forced]);
    return receipt;
  });
  function start(respond = true) {
    const started = worker.start();
    if (respond) {
      child.stdin.once('data', () => {
        queueMicrotask(() => child.stdout.write('{"result":{"mode":"practice"}}\n'));
      });
    }
    queueMicrotask(() => child.stdout.write(JSON.stringify({ run }) + '\n'));
    return started;
  }
  return { child, worker, start };
}

test('the detached shell refuses local print history and file checks before reaching the worker', () => {
  for (const category of ['report', 'books', 'work-orders']) {
    for (const probe of ['status', 'print.history', 'print.printers']) {
      assert.throws(() => checkDesktopProbe('service.' + category + '.' + probe), {
        message: 'This operation requires the shared Companion workspace',
      });
    }
  }
  // Real service reads still reach the worker. Unknown operations and print
  // submissions must fail the run, never count as an expected shell refusal.
  for (const name of [
    'service.http',
    'service.drawing.status',
    'service.report.print.submit',
    'invalid',
  ]) {
    assert.doesNotThrow(() => checkDesktopProbe(name));
  }
});

test('silent startup ends stdin without starting a cluster or awaiting the request queue', async () => {
  const { child, worker } = fixture();
  await assert.rejects(worker.start(), /deadline/);
  assert.ok(child.stdin.writableEnded);
  await assert.rejects(worker.stop(), /deadline/);
  assert.equal(child.kills, 0);
  assert.deepEqual(child.checks, []);
});

test('a blocked first request closes input and only the stuck child receives termination', async () => {
  const { child, worker, start } = fixture({ hung: true });
  await assert.rejects(start(false), /deadline/);
  assert.ok(child.stdin.writableEnded);
  await assert.rejects(worker.stop(), /did not exit cleanly/);
  assert.equal(child.kills, 1);
  assert.deepEqual(child.checks, [[run, true]]);
});

test('a stalled reply rejects the queue and closes input before shutdown', async () => {
  const { child, worker, start } = fixture();
  await start();
  const calls = [worker.invoke('first', {}), worker.invoke('second', {})];
  await Promise.all(calls.map((reply) => assert.rejects(reply, /deadline/)));
  assert.ok(child.stdin.writableEnded);
  await assert.rejects(worker.stop(), /deadline/);
  assert.deepEqual(child.checks, [[run, false]]);
});

for (const [reason, line] of [
  [
    'Practice request refused',
    JSON.stringify({ error: { code: 401, message: 'private message' } }),
  ],
  ['Malformed practice response', 'private message'],
]) {
  test(reason + ' is distinct from a timeout and does not expose payloads', async () => {
    const { child, worker, start } = fixture();
    await start();
    child.stdin.once('data', () => queueMicrotask(() => child.stdout.write(line + '\n')));
    await assert.rejects(worker.invoke('test', {}), { message: reason });
    await assert.rejects(worker.stop(), { message: reason });
    assert.ok(child.stdin.writableEnded);
    assert.deepEqual(child.checks, [[run, false]]);
  });
}

test('a zero exit cannot replace the database stop receipt', async () => {
  const { child, worker, start } = fixture({ receipt: false });
  assert.equal((await start()).mode, 'practice');
  await assert.rejects(worker.stop(), /shutdown was not verified/);
  assert.deepEqual(child.checks, [[run, false]]);
});

const id = 'a'.repeat(32);
const source = { is_stale: false, offline: false };
const warning = id + ':drawings';
const problem = { part_number: missingDrawing, reason: 'no_association', filename: '' };

test('only the exact missing component and warning for this preparation can be accepted', () => {
  const review = {
    preparation_id: id,
    source,
    warning_ids: [warning],
    missing_drawings: [missingDrawing],
    drawing_problems: [problem],
  };
  assert.deepEqual(checkReview(review, id, [missingDrawing]), [warning]);
  for (const changed of [
    { warning_ids: [] },
    { warning_ids: ['b'.repeat(32) + ':drawings'] },
    { warning_ids: [warning, id + ':source'] },
    { source: { ...source, offline: true } },
    { missing_drawings: [] },
    { missing_drawings: [missingDrawing + '-OTHER'] },
    { missing_drawings: [missingDrawing, 'COMP'] },
    { drawing_problems: [problem, problem] },
    { drawing_problems: [{ ...problem, reason: 'unreadable_file' }] },
  ]) {
    assert.throws(
      () => checkReview({ ...review, ...changed }, id, [missingDrawing]),
      /Unexpected warnings/,
    );
  }
});

const context = { instance_id: 'synthetic', actor_sid: 'operator' };
const basis = { generation_id: 'a'.repeat(64), policy_revision: '1', business_date: '2026-12-17' };
const queued = {
  ...basis,
  context,
  contract: 'companion-v1',
  state: 'queued',
  error: null,
  job_id: id,
  operation: 'table',
};

function replies(...responses) {
  const checks = new PilotChecks(context.instance_id, async () => {
    const result = responses.shift();
    if (!result) throw new Error('redacted payload');
    return { status: 200, bodyBase64: Buffer.from(JSON.stringify(result)).toString('base64') };
  });
  const call = (path, body) => checks.call('service.http', { path, body: JSON.stringify(body) });
  const submit = () =>
    call('/reports/table', { ...basis, expected_context: context, sales_order: ['SO1'] });
  return { checks, call, submit };
}

test('an invocation that never returned stays failed even if a later request succeeds', async () => {
  const { checks, submit } = replies(null, queued);
  await assert.rejects(submit(), {
    message: 'Practice invocation rejected or returned invalid data',
  });
  await submit();
  await assert.rejects(checks.verify(), /Rejected or pending/);
});

test('Report preparation IDs must match the job, review and subsequent PDF request', async () => {
  const tableId = 'b'.repeat(64);
  const preparation = 'c'.repeat(32);
  const table = {
    table_id: tableId,
    aerial_parts: ['UTLN-TEST'],
    items: [{ part_number: 'COMP', qty_required: 10, net_needed: 7 }],
  };
  const reviewed = {
    preparation_id: preparation,
    source,
    warning_ids: [],
    missing_drawings: [],
    drawing_problems: [],
  };
  const { call, submit } = replies(
    queued,
    { ...queued, table, state: 'completed' },
    { ...queued, job_id: undefined, operation: undefined, preparation_id: preparation },
    { ...queued, operation: 'prepare', job_id: preparation, state: 'completed', reviewed },
    { ...queued, operation: 'generate', job_id: 'd'.repeat(32) },
  );
  await submit();
  await call('/reports/job-status', { job_id: id });
  await call('/reports/prepare', {
    ...basis,
    expected_context: context,
    sales_order: ['SO1'],
    table_id: tableId,
    visible_parts: ['COMP'],
  });
  await call('/reports/job-status', { job_id: preparation });
  await assert.rejects(
    call('/reports/generate', { expected_context: context, preparation_id: id }),
    /completed, reviewed preparation/,
  );
});

test('queued, failed, wrong-document and unrelated successful HTTP responses do not count', async () => {
  for (const altered of [
    { state: 'failed', error: 'invalid_result' },
    { state: 'uncertain' },
    { state: 'cancelled' },
    { job_id: 'b'.repeat(32) },
    { operation: 'prepare' },
    { state: 'completed', table: { table_id: 'a'.repeat(64), aerial_parts: ['OTHER'], items: [] } },
  ]) {
    const { checks, call, submit } = replies(queued, { ...queued, ...altered });
    await submit();
    await assert.rejects(checks.verify(), /never completed/);
    await assert.rejects(call('/reports/job-status', { job_id: id }));
  }
});
