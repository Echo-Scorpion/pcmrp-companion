// This process owns exactly one Python child. Its independent PostgreSQL owner
// verifies pg_ctl status and writes database/stopped, including on pipe EOF.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const limits = {
  hello: 90_000,
  startup: 420_000, // Framework compile, initdb, owned cluster and enrollment
  reply: 90_000,
  shutdown: 300_000, // includes the owner's 240-second join
  failure: 15_000,
  killed: 10_000,
  receipt: 240_000,
};

class Deadline extends Error {}
class Refusal extends Error {}

export async function bounded(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Deadline(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function confirmStop(run, forced, ms) {
  // Python validates the local TEMP root and exclusively creates this directory
  // before sending the handshake. The child never supplies a path.
  const database = join(
    process.env.TEMP,
    run,
    'p',
    'PCMRPCompanion',
    'Rehearsals',
    'engineering-bom-970p',
    'walkthrough',
    'database',
  );
  const marker = join(database, 'stopped');
  // No pg_ctl control file means setup never reached the owner. Fail closed
  // without waiting out a checkpoint budget for a database that did not start.
  if (forced && !(await lstat(join(database, 'control.log')).catch(() => null))?.isFile())
    return false;
  const deadline = performance.now() + ms;
  do {
    try {
      const file = await lstat(marker);
      return file.isFile() && file.nlink === 1 && file.size === 0;
    } catch (error) {
      if (!forced || error.code !== 'ENOENT') return false;
    }
    // The exact Python child has exited. Its independent owner may still be
    // completing the checkpoint. Never signal PostgreSQL or any process tree.
    await delay(250);
  } while (performance.now() < deadline);
  return false;
}

export function pilotWorker(child, times = limits, verify = confirmStop) {
  const reader = createInterface({ input: child.stdout });
  const lines = reader[Symbol.asyncIterator]();
  const exited = Promise.withResolvers();
  const failure = Promise.withResolvers();
  // There may be a failure before the browser is ready to race this promise.
  failure.promise.catch(() => {});
  let tail = Promise.resolve();
  let closing = false;
  let ended = false;
  let fault;
  let run;

  function endInput() {
    if (closing) return;
    closing = true;
    if (child.stdin.writable) child.stdin.end();
  }

  function abort(message) {
    if (!fault) {
      fault = new Error(message);
      failure.reject(fault);
    }
    endInput();
    return fault;
  }

  child.on('error', () => {
    if (!child.pid) {
      ended = true;
      exited.resolve(null);
    }
    abort('Practice child process failed');
  });
  child.once('exit', (code) => {
    ended = true;
    exited.resolve(code);
    if (!closing) abort('Practice child exited unexpectedly');
  });
  child.stdin.on('error', () => abort('Practice input disconnected'));
  reader.on('error', () => abort('Practice output disconnected'));

  function exchange(input, ms) {
    const io = tail.then(async () => {
      if (closing) throw new Error('Practice input closed');
      const write =
        input === null
          ? Promise.resolve()
          : new Promise((resolve, reject) => {
              child.stdin.write(input, (err) => (err ? reject(err) : resolve()));
            });
      const [, line] = await Promise.all([write, lines.next()]);
      if (line.done) throw new Error('Practice output closed');
      const reply = JSON.parse(line.value);
      if (reply.error) throw new Refusal();
      return reply;
    });
    // Include time in the queue. One failed exchange invalidates the whole
    // unnumbered stdio stream, so a delayed answer can never serve a retry.
    const reply = bounded(Promise.race([io, failure.promise]), ms, 'Practice reply deadline').catch(
      (error) => {
        // Give the operator a useful failure category without logging
        // request bodies, child messages or the contents of malformed JSON.
        if (error instanceof Deadline) throw abort('Practice reply deadline');
        if (error instanceof Refusal) throw abort('Practice request refused');
        if (error instanceof SyntaxError) throw abort('Malformed practice response');
        throw abort('Practice transport failed');
      },
    );
    tail = reply.catch(() => {});
    return reply;
  }

  async function invoke(method, params, first = false) {
    const input = (first ? 'start\n' : '') + JSON.stringify({ method, params }) + '\n';
    const reply = await exchange(input, first ? times.startup : times.reply);
    if (!Object.hasOwn(reply, 'result')) throw abort('Invalid practice response');
    return reply.result;
  }

  async function start() {
    const hello = await exchange(null, times.hello);
    if (typeof hello.run !== 'string' || !/^mrp-[0-9a-f]{12}$/.test(hello.run)) {
      throw abort('Invalid fixture handshake');
    }
    run = hello.run;
    return invoke('runtime.context', {}, true);
  }

  async function stop() {
    // Never drain the queue before EOF. Even a stuck write has a bounded exit.
    const limit = closing || fault ? times.failure : times.shutdown;
    endInput();
    let forced = false;
    try {
      let code;
      try {
        code = await bounded(exited.promise, limit, 'Practice stop deadline');
      } catch {
        forced = true;
        if (!ended && child.pid && child.exitCode === null && child.signalCode === null)
          child.kill();
        code = await bounded(exited.promise, times.killed, 'Practice child exit unverified');
      }
      if (
        run &&
        !(await bounded(
          verify(run, forced, times.receipt),
          times.receipt + 500,
          'Database stop deadline',
        ))
      ) {
        throw new Error('Owned database shutdown was not verified');
      }
      if (forced || code !== 0) throw new Error('Practice child did not exit cleanly');
      if (fault) throw fault;
    } finally {
      reader.close();
      child.stdout.destroy();
      child.stdin.destroy();
      if (!ended) child.unref();
    }
  }

  return { start, invoke, stop, abort, endInput, failure: failure.promise };
}
