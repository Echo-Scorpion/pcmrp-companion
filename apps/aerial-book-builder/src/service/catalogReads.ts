import type { NativeDispatch } from '../lib/remoteFetch';

export const catalogPath =
  /^\/(inventory\/(query|detail|filters|where-used|assemblies|components|work-order-components|supply-preview|plan-review)|sales-orders\/search)$/;
type Flight = { reply: ReturnType<NativeDispatch>; readers: number; started: number };
type Owner = { source: () => object | null; observed?: (data: unknown) => void };

/** One window, one connected Inventory selection. Never retain finished results.
 * Native IPC is not cancellable. Each caller keeps its own abort signal, response
 * decoding and retry policy even when two panels request identical data. */
class CatalogReads {
  private readonly owners = new Set<Owner>();
  private source: object | null = null;
  private readonly active = new Map<string, Flight>();
  private writes = 0;

  attach(source: Owner['source'], observed?: Owner['observed']) {
    this.invalidate();
    const owner = { source, observed };
    this.owners.add(owner);
    return () => {
      this.owners.delete(owner);
      this.invalidate();
    };
  }

  // After the SDK has decoded a response, one active session can use its
  // publication cursor as a hint. Never retain data from another screen.
  observed = async (data: unknown) => {
    if (this.owners.size === 1 && !this.writes) {
      const [owner] = this.owners;
      if (owner.source()) owner.observed?.(data);
    }
    return data;
  };

  invalidate() {
    this.active.clear();
    this.source = null;
  }

  dispatch: NativeDispatch = async (params, signal, send) => {
    if (params.commandId) {
      this.invalidate();
      this.writes++;
      try {
        return await send();
      } finally {
        this.writes--;
        this.invalidate();
      }
    }
    if (
      this.owners.size !== 1 ||
      this.writes ||
      params.method !== 'POST' ||
      !catalogPath.test(params.path) ||
      params.body.length > 16_384
    )
      return send();

    const [owner] = this.owners;
    const scope = owner.source();
    if (this.source !== scope) {
      this.invalidate();
      this.source = scope;
    }
    if (!scope) return send();
    const key = JSON.stringify(params);
    let flight = this.active.get(key);
    if (!flight) {
      if (this.active.size >= 24) return send();
      flight = { reply: send(), readers: 0, started: performance.now() };
      this.active.set(key, flight);
    } else if (flight.readers >= 32 || performance.now() - flight.started > 200) return send();

    flight.readers++;
    const release = () => {
      if (--flight.readers === 0 && this.active.get(key) === flight) this.active.delete(key);
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      return await flight.reply;
    } finally {
      signal.removeEventListener('abort', release);
      if (!signal.aborted) release();
    }
  };
}

export const catalogReads = new CatalogReads();
