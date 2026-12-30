import { sidecarCall } from '../hooks/useSidecar';
import { ipcWallTiming, observeResponseTiming } from './acceptanceTiming';

// A URL namespace for the generated client, never a network destination. The
// native owner selects the enrolled endpoint and Windows authentication.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const HEADERS = new Set([
  'x-pcmrp-contract',
  'x-pcmrp-command-id',
  'content-type',
  'last-event-id',
]);

type NativeReply = {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
  previewNativeHttpMs?: number;
  previewNativeCallMs?: number;
  previewNativeQueueMs?: number;
  previewNativeEnteredAt?: number;
  previewNativeFinishedAt?: number;
};
type NativeStream = { streamId: string };
type NativeChunk = { bodyBase64: string; done: boolean; status?: number };
export type NativeDispatch = (
  params: Record<string, string>,
  signal: AbortSignal,
  send: () => Promise<NativeReply>,
) => Promise<NativeReply>;

function observedDuration(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export class RemoteStreamRejection extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Event stream refused (${status}).`);
    this.status = status;
  }
}

type Profile = {
  namespace: 'pilot' | 'service';
  origin: string;
  read: RegExp;
  post: RegExp;
  bodyLimit: number;
  dispatch?: NativeDispatch;
  responseLimit: (path: string, status: number) => number;
};

function decode(value: string, limit: number, label: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length > Math.ceil(limit / 3) * 4) {
    throw new Error(`${label} response exceeds its limit`);
  }
  const decoded = atob(value);
  if (decoded.length > limit) throw new Error(`${label} response exceeds its limit`);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

async function eventStream(
  namespace: Profile['namespace'],
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Response> {
  const { streamId } = await sidecarCall<NativeStream>(`${namespace}.stream.open`, params);
  if (!new RegExp(`^${UUID}$`).test(streamId)) throw new Error(`Invalid ${namespace} stream`);
  let closed = false;
  let bytesRead = 0;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    // Native ownership has its own lifetime bound even if IPC is unavailable.
    void sidecarCall(`${namespace}.stream.close`, { streamId }).catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) {
    close();
    throw new DOMException('Service request aborted', 'AbortError');
  }
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      try {
        if (closed) {
          controller.close();
          return;
        }
        const chunk = await sidecarCall<NativeChunk>(`${namespace}.stream.read`, { streamId });
        if (closed) {
          controller.close();
          return;
        }
        if (chunk.status !== undefined) {
          if (
            !chunk.done ||
            chunk.bodyBase64 !== '' ||
            ![400, 401, 403, 404, 409, 426, 503].includes(chunk.status)
          )
            throw new Error(`Invalid ${namespace} stream refusal`);
          throw new RemoteStreamRejection(chunk.status);
        }
        const bytes = decode(chunk.bodyBase64, 8192, namespace);
        bytesRead += bytes.length;
        if (
          typeof chunk.done !== 'boolean' ||
          bytesRead > 65536 ||
          (!chunk.done && !bytes.length)
        ) {
          throw new Error(`Invalid ${namespace} event response`);
        }
        if (bytes.length) controller.enqueue(bytes);
        if (chunk.done) {
          close();
          controller.close();
        }
      } catch (error) {
        close();
        controller.error(error);
      }
    },
    cancel: close,
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

export function createRemoteFetch(profile: Profile): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const events = request.method === 'GET' && url.pathname === '/events';
    if (
      url.origin !== profile.origin ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      !(
        events ||
        (request.method === 'GET' && profile.read.test(url.pathname)) ||
        (request.method === 'POST' && profile.post.test(url.pathname))
      ) ||
      [...request.headers.keys()].some((name) => !HEADERS.has(name))
    )
      throw new Error(`Unsupported ${profile.namespace} request`);
    request.signal.throwIfAborted();
    const body = await request.text();
    if (
      new TextEncoder().encode(body).length > profile.bodyLimit ||
      (request.method === 'GET' && body)
    ) {
      throw new Error(`Invalid ${profile.namespace} request body`);
    }
    const params = {
      method: request.method,
      path: url.pathname,
      contract: request.headers.get('X-PCMRP-Contract') ?? '',
      commandId: request.headers.get('X-PCMRP-Command-Id') ?? '',
      cursor: request.headers.get('Last-Event-ID') ?? '',
      contentType: request.headers.get('Content-Type') ?? '',
      body,
    };
    if (events) return eventStream(profile.namespace, params, request.signal);
    const started = import.meta.env.VITE_SERVICE_ACCEPTANCE === 'true' ? performance.now() : 0;
    const sentAt = import.meta.env.VITE_SERVICE_ACCEPTANCE === 'true' ? Date.now() : 0;
    request.signal.throwIfAborted();
    const send = () => sidecarCall<NativeReply>(`${profile.namespace}.http`, params);
    const reply = await (profile.dispatch
      ? profile.dispatch(params, request.signal, send)
      : send());
    const received = import.meta.env.VITE_SERVICE_ACCEPTANCE === 'true' ? performance.now() : 0;
    const receivedAt = import.meta.env.VITE_SERVICE_ACCEPTANCE === 'true' ? Date.now() : 0;
    request.signal.throwIfAborted();
    if (!Number.isInteger(reply.status) || reply.status < 200 || reply.status > 599) {
      throw new Error(`Invalid ${profile.namespace} HTTP status`);
    }
    const limit = profile.responseLimit(url.pathname, reply.status);
    const response = new Response(decode(reply.bodyBase64, limit, profile.namespace), {
      status: reply.status,
      headers: reply.headers,
    });
    if (import.meta.env.VITE_SERVICE_ACCEPTANCE === 'true') {
      const now = performance.now();
      observeResponseTiming(response, {
        ipcMs: received - started,
        nativeHttpMs: observedDuration(reply.previewNativeHttpMs),
        nativeCallMs: observedDuration(reply.previewNativeCallMs),
        nativeQueueMs: observedDuration(reply.previewNativeQueueMs),
        wallClock: ipcWallTiming({
          browserSentAt: sentAt,
          browserReceivedAt: receivedAt,
          nativeEnteredAt: reply.previewNativeEnteredAt,
          nativeFinishedAt: reply.previewNativeFinishedAt,
          ipcMs: received - started,
          nativeCallMs: observedDuration(reply.previewNativeCallMs),
        }),
        decodeMs: now - received,
        responseReadyAt: now,
      });
    }
    return response;
  };
}
