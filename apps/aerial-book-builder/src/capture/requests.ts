// Standard capture never reads or saves a procedure. A separate edit scope,
// explicitly enabled on a saved revision, uses the staff draft endpoints.
import type {
  LeanReceipt,
  ServiceContext,
  SopPhoneView,
  SopSend,
} from '../service/generated/types.gen';

type Envelope = { contract: 'companion-v1'; context: ServiceContext };
type Payload = Omit<SopSend, 'expected_context' | 'ticket'>;
export class PhoneProblem extends Error {
  readonly locked: boolean;
  constructor(reason: 'pair' | 'file' | 'retry') {
    super(reason);
    this.locked = reason !== 'retry';
  }
}

export function pairingTicket(fragment: string) {
  return /^#pair=[0-9A-F]{32}$/.test(fragment) ? fragment.slice(6) : null;
}

export function witnessTicket(fragment: string) {
  return /^#witness=[0-9A-F]{32}$/.test(fragment) ? fragment.slice(9) : null;
}

import { inRange } from '../service/procedureMediaStudio/captureBounds';
function validView(view: SopPhoneView) {
  return (
    ['waiting', 'sending', 'ready'].includes(view?.state) &&
    (view.edit_revision == null
      ? !view.saved_revision
      : view.edit_revision === true &&
        view.step === null &&
        view.spaces === 1 &&
        view.word_space === 0 &&
        view.max_bytes === 0 &&
        ((view.state === 'waiting' && !view.saved_revision) ||
          (view.state === 'ready' && /^[1-9][0-9]{0,18}$/.test(view.saved_revision ?? '')))) &&
    /^[A-F0-9]{4}$/.test(view.code) &&
    /^[a-z]{2,3}(-[A-Z]{2})?$/.test(view.language) &&
    inRange(view.remaining_seconds, 1, 900) &&
    Number.isFinite(Date.parse(view.expires_at)) &&
    (view.step === null
      ? inRange(view.spaces, 1, 40)
      : inRange(view.step, 1, 40) && inRange(view.spaces, 0, 6)) &&
    inRange(view.max_bytes, 0, 24 * 1024 * 1024) &&
    inRange(view.word_space, 0, 1200)
  );
}

export async function captureSession(signal: AbortSignal, send: typeof fetch) {
  async function post<T extends Envelope>(
    path: 'session' | 'check' | 'send' | 'witness' | 'sign',
    body: object,
    signal: AbortSignal,
    account?: ServiceContext,
    id?: string,
  ) {
    const headers = new Headers({
      'Content-Type': 'application/json',
      'X-PCMRP-Contract': 'companion-v1',
    });
    if (id) headers.set('X-PCMRP-Command-Id', id);
    const encoded = JSON.stringify(account ? { ...body, expected_context: account } : body);
    if (new TextEncoder().encode(encoded).length > 256 * 1024) throw new PhoneProblem('file');
    try {
      signal.throwIfAborted();
      const response = await send('/capture/api/' + path, {
        method: 'POST',
        headers,
        body: encoded,
        mode: 'same-origin',
        credentials: 'same-origin',
        referrerPolicy: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) {
        if ([401, 403, 404, 410].includes(response.status)) throw new PhoneProblem('pair');
        if (response.status === 409) {
          const reason = await response.json().catch(() => null);
          throw new PhoneProblem(reason?.error === 'sop_media' ? 'file' : 'pair');
        }
        if ([400, 413, 422].includes(response.status))
          throw new PhoneProblem(path === 'send' ? 'file' : 'pair');
        throw new PhoneProblem('retry');
      }
      if (!response.headers.get('content-type')?.startsWith('application/json'))
        throw new PhoneProblem('retry');
      const value = (await response.json()) as T;
      signal.throwIfAborted();
      const who = value?.context;
      if (
        value?.contract !== 'companion-v1' ||
        !who?.actor_sid ||
        !who?.instance_id ||
        (account &&
          (account.actor_sid !== who.actor_sid || account.instance_id !== who.instance_id))
      )
        throw new PhoneProblem('pair');
      return value;
    } catch (reason) {
      signal.throwIfAborted();
      throw reason instanceof PhoneProblem ? reason : new PhoneProblem('retry');
    }
  }
  const { context } = await post<Envelope>('session', {}, signal);
  const account = { actor_sid: context.actor_sid, instance_id: context.instance_id };
  return { account, post };
}

export async function openPhone(ticket: string, signal: AbortSignal, send: typeof fetch = fetch) {
  if (!pairingTicket('#pair=' + ticket)) throw new PhoneProblem('pair');
  const { account, post } = await captureSession(signal, send);
  async function check(signal: AbortSignal) {
    const current = await post<SopPhoneView>('check', { ticket }, signal, account);
    if (!validView(current)) throw new PhoneProblem('pair');
    return current;
  }
  const view = await check(signal);
  return {
    view,
    async refresh(signal: AbortSignal) {
      const current = await check(signal);
      if (
        current.code !== view.code ||
        current.edit_revision !== view.edit_revision ||
        current.step !== view.step ||
        current.language !== view.language ||
        current.expires_at !== view.expires_at ||
        current.spaces !== view.spaces ||
        current.word_space !== view.word_space ||
        current.max_bytes !== view.max_bytes
      )
        throw new PhoneProblem('pair');
      return current;
    },
    async send(packet: Payload, id: string, signal: AbortSignal) {
      if (view.edit_revision) throw new PhoneProblem('pair');
      const receipt = await post<LeanReceipt>('send', { ...packet, ticket }, signal, account, id);
      if (
        receipt.outcome !== 'saved' ||
        receipt.reference !== packet.transfer_id ||
        receipt.revision !== String(packet.sequence)
      )
        throw new PhoneProblem('retry');
    },
  };
}

export type Phone = Awaited<ReturnType<typeof openPhone>>;
