export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function counter(value: unknown, allowZero = false): value is string {
  return (
    typeof value === 'string' &&
    /^(0|[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value) <= 9223372036854775807n &&
    (allowZero || value !== '0')
  );
}

export function canonicalUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}

type RemoteContext = { instance_id: string; actor_sid: string };
export function isContext(value: unknown): value is RemoteContext {
  return (
    record(value) &&
    Object.keys(value).sort().join() === 'actor_sid,instance_id' &&
    canonicalUuid(value.instance_id) &&
    typeof value.actor_sid === 'string' &&
    /^S-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}$/.test(value.actor_sid) &&
    value.actor_sid
      .split('-')
      .slice(4)
      .every((part) => String(Number(part)) === part && Number(part) <= 4294967295)
  );
}

export function sameContext(
  left: RemoteContext | null | undefined,
  right: RemoteContext | null | undefined,
) {
  return (
    !!left &&
    !!right &&
    left.instance_id === right.instance_id &&
    left.actor_sid === right.actor_sid
  );
}

/** Own cancellation through opening, a queued next(), and early iterator exit. */
export function ownedEvents<T>(
  open: (signal: AbortSignal) => Promise<{ stream: AsyncIterable<unknown> }>,
  validate: (value: unknown) => T,
  signal?: AbortSignal | null,
) {
  const abort = new AbortController();
  async function* stream() {
    const forwardAbort = () => abort.abort();
    signal?.addEventListener('abort', forwardAbort, { once: true });
    if (signal?.aborted) abort.abort();
    try {
      const result = await open(abort.signal);
      for await (const value of result.stream) yield validate(value);
    } finally {
      abort.abort();
      signal?.removeEventListener('abort', forwardAbort);
    }
  }
  const iterator = stream();
  const returnIterator = iterator.return.bind(iterator);
  const throwIterator = iterator.throw.bind(iterator);
  // Generator return/throw queue behind next. Abort before entering that queue.
  iterator.return = (...args) => {
    abort.abort();
    return returnIterator(...args);
  };
  iterator.throw = (...args) => {
    abort.abort();
    return throwIterator(...args);
  };
  return { stream: iterator };
}
