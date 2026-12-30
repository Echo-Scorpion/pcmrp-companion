// Synthetic fixture only: the actual central sidecarCall invokes this substitute
// for Tauri's native edge. No browser networking or Windows credentials.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
let count = 0;
export async function invoke(command: string, args: unknown) {
  assert.equal(command, 'sidecar_call');
  assert.ok(++count <= 35);
  process.stdout.write(JSON.stringify({ kind: 'ipc', args }) + '\n');
  const line = await lines.next();
  assert.ok(!line.done);
  return JSON.parse(line.value);
}
export function finish() {
  process.stdout.write(JSON.stringify({ kind: 'passed', requests: count }) + '\n');
  input.close();
}
