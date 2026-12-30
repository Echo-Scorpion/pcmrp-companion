// Runs only under the Python compatibility fixture. No sockets or credentials.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import * as previous from '../../../../contracts/pilot/previous-client/generated/sdk.gen';
import { client as previousClient } from '../../../../contracts/pilot/previous-client/generated/client.gen';
import * as current from '../../../../apps/aerial-book-builder/src/pilot/generated/sdk.gen';
import { client as currentClient } from '../../../../apps/aerial-book-builder/src/pilot/generated/client.gen';

type Reply = { status: number; headers: Record<string, string>; bodyBase64: string };
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
let count = 0;
async function call(message: object): Promise<Reply> {
  assert.ok(++count <= 80, 'Compatibility request bound');
  process.stdout.write(JSON.stringify(message) + '\n');
  const line = await lines.next();
  assert.equal(line.done, false, 'Compatibility owner closed its pipe');
  assert.ok(line.value.length <= 1_500_000);
  return JSON.parse(line.value) as Reply;
}
const fixtureFetch: typeof fetch = async (value, init) => {
  const request = new Request(value, init);
  const url = new URL(request.url);
  assert.equal(url.origin, 'https://pcmrp-pilot.invalid');
  assert.equal(url.search, '');
  const reply = await call({
    kind: 'http',
    method: request.method,
    path: url.pathname,
    headers: Object.fromEntries(request.headers),
    body: await request.text(),
  });
  return new Response(Buffer.from(reply.bodyBase64, 'base64'), {
    status: reply.status,
    headers: reply.headers,
  });
};
// If a future generated method misses the injected transport, fail locally.
globalThis.fetch = async () => {
  throw new Error('Network forbidden in compatibility fixture');
};
previousClient.setConfig({ fetch: fixtureFetch });
currentClient.setConfig({ fetch: fixtureFetch });
const v1 = { 'X-PCMRP-Contract': 'pilot-v1' } as const;
const v2 = { 'X-PCMRP-Contract': 'pilot-v2' } as const;

function status(
  value: { response?: Response; error?: unknown },
  expected: number,
): asserts value is { response: Response; error?: unknown } {
  assert.ok(value.response, JSON.stringify(value.error));
  assert.equal(value.response.status, expected);
}

async function exercise() {
  const oldRead = await previous.readPolicy({ headers: v1 });
  status(oldRead, 200);
  assert.deepEqual(oldRead.data?.policy, {
    classification: 'PILOT_FAB',
    days: 15,
    revision: '1',
    cursor: '0',
  });
  assert.ok(!('context' in oldRead.data!));
  const newRead = await current.readPolicy({ headers: v2 });
  status(newRead, 200);
  const context = newRead.data?.context;
  assert.ok(context);
  assert.equal(context.actor_sid, 'S-1-5-21-1-2-3-1001');

  const firstCommand = randomUUID();
  const first = await previous.changePolicy({
    headers: { ...v1, 'X-PCMRP-Command-Id': firstCommand },
    body: { expected_revision: '1', days: 16 },
  });
  status(first, 200);
  assert.equal(first.data?.policy.revision, '2');
  const replay = await current.changePolicy({
    headers: { ...v2, 'X-PCMRP-Command-Id': firstCommand },
    body: { expected_revision: '1', days: 16, expected_context: context },
  });
  status(replay, 200);
  assert.deepEqual(replay.data?.policy, first.data?.policy);
  assert.deepEqual(replay.data?.context, context);

  const prepareCommand = randomUUID();
  const prepared = await previous.prepareReport({
    headers: { ...v1, 'X-PCMRP-Command-Id': prepareCommand },
    body: { policy_revision: '2' },
  });
  status(prepared, 202);
  assert.equal(prepared.data?.report.state, 'queued');
  assert.equal(prepared.data?.report.error, null);
  const reportId = prepared.data!.report.report_id;
  const prepareReplay = await current.prepareReport({
    headers: { ...v2, 'X-PCMRP-Command-Id': prepareCommand },
    body: { policy_revision: '2', expected_context: context },
  });
  status(prepareReplay, 202);
  assert.deepEqual(prepareReplay.data?.report, prepared.data?.report);
  const changed = await current.changePolicy({
    headers: { ...v2, 'X-PCMRP-Command-Id': randomUUID() },
    body: { expected_revision: '2', days: 17, expected_context: context },
  });
  status(changed, 200);
  assert.equal(changed.data?.policy.revision, '3');
  const lostReply = await previous.changePolicy({
    headers: { ...v1, 'X-PCMRP-Command-Id': firstCommand },
    body: { expected_revision: '1', days: 16 },
  });
  status(lostReply, 200);
  assert.deepEqual(lostReply.data, first.data);
  const stale = await previous.changePolicy({
    headers: { ...v1, 'X-PCMRP-Command-Id': randomUUID() },
    body: { expected_revision: '1', days: 18 },
  });
  status(stale, 409);
  assert.ok(stale.error && 'status' in stale.error);
  assert.equal(stale.error.status, 'stale_revision');
  const altered = await current.changePolicy({
    headers: { ...v2, 'X-PCMRP-Command-Id': firstCommand },
    body: { expected_revision: '1', days: 19, expected_context: context },
  });
  status(altered, 409);
  assert.ok(altered.error && 'status' in altered.error);
  assert.equal(altered.error.status, 'changed_command');

  // Test-owner controls are not HTTP routes and cannot be called by the app.
  await call({ kind: 'fail_report' });
  const failed = await current.readReport({ headers: v2, path: { report_id: reportId } });
  status(failed, 200);
  assert.equal(failed.data?.report.state, 'failed');
  assert.equal(failed.data?.report.policy_revision, '2');
  const retryCommand = randomUUID();
  const retry = await previous.retryReport({
    headers: { ...v1, 'X-PCMRP-Command-Id': retryCommand },
    path: { report_id: reportId },
    body: { expected_revision: failed.data!.report.state_revision },
  });
  status(retry, 202);
  const retryReplay = await current.retryReport({
    headers: { ...v2, 'X-PCMRP-Command-Id': retryCommand },
    path: { report_id: reportId },
    body: { expected_revision: failed.data!.report.state_revision, expected_context: context },
  });
  status(retryReplay, 202);
  assert.deepEqual(retryReplay.data?.report, retry.data?.report);
  await call({ kind: 'complete_report' });
  let retainedHash = '';
  for (const [sdk, headers] of [
    [previous, v1],
    [current, v2],
  ] as const) {
    const report = await sdk.readReport({ headers, path: { report_id: reportId } });
    status(report, 200);
    assert.equal(report.data?.report.state, 'completed');
    assert.equal(report.data?.report.policy_revision, '2');
    const download = await sdk.downloadReport({
      headers,
      path: { report_id: reportId },
      parseAs: 'blob',
    });
    status(download, 200);
    assert.ok(download.data instanceof Blob);
    const bytes = Buffer.from(await download.data.arrayBuffer());
    assert.ok(bytes.subarray(0, 5).equals(Buffer.from('%PDF-')));
    const hash = createHash('sha256').update(bytes).digest('hex');
    assert.equal(hash, download.response.headers.get('x-pcmrp-artifact-sha256'));
    assert.equal(bytes.length, Number(download.response.headers.get('content-length')));
    assert.equal(download.response.headers.get('x-pcmrp-artifact-pages'), '1');
    if (retainedHash) assert.equal(hash, retainedHash);
    retainedHash = hash;
    // Only finite frame compatibility: the pipe buffers the response.
    const stream = await sdk.subscribePolicy({
      headers: { ...headers, 'Last-Event-ID': '0' },
      sseMaxRetryAttempts: 1,
    });
    try {
      const frame = await stream.stream.next();
      assert.equal(frame.done, false);
      assert.deepEqual(frame.value, { cursor: '1', revision: '2' });
    } finally {
      await stream.stream.return();
    }
  }
  await call({ kind: 'revoke_role' });
  for (const [sdk, headers] of [
    [previous, v1],
    [current, v2],
  ] as const) {
    const revoked = await sdk.changePolicy({
      headers: { ...headers, 'X-PCMRP-Command-Id': randomUUID() },
      body: { expected_revision: '3', days: 20 },
    });
    status(revoked, 403);
    assert.deepEqual(revoked.error, { error: 'forbidden' });
    const allowedRead = await sdk.readPolicy({ headers });
    status(allowedRead, 200);
    assert.equal(allowedRead.data?.policy.days, 17);
    assert.equal(allowedRead.data?.policy.revision, '3');
    const unsupported = await sdk.readPolicy({
      // Deliberately exercise a version rejected at runtime.
      // @ts-expect-error unsupported contract is outside the generated union
      headers: { 'X-PCMRP-Contract': 'pilot-v0' },
    });
    status(unsupported, 426);
    assert.deepEqual(unsupported.error, { error: 'incompatible_contract' });
  }
  process.stdout.write(JSON.stringify({ kind: 'passed', requests: count, retainedHash }) + '\n');
}
try {
  await exercise();
} finally {
  input.close();
  process.stdin.destroy();
}
