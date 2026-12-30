import { CommandJournal } from '../lib/commandJournal';
import { isContext, record, sameContext } from '../lib/remoteProtocol';
import type { ServiceContext } from './generated/types.gen';
import {
  groupRequestKey,
  validGroupRequest,
  type PrintGroupRequest,
} from './individualPrintProtocol';
import { selectionKey } from './reportPrintProtocol';
import type { ReportSelection } from './reportFiles';

export type GroupIntent = { expected_context: ServiceContext; request: PrintGroupRequest } & (
  | { kind: 'submit' }
  | { kind: 'resume'; expected_revision: number; remaining_risk_confirmed: boolean }
);
export function validGroupIntent(value: unknown): value is GroupIntent {
  if (
    !record(value) ||
    !validGroupRequest(value.request) ||
    !isContext(value.expected_context) ||
    !sameContext(value.expected_context, value.request.selection.context)
  )
    return false;
  const keys = Object.keys(value).sort().join();
  return value.kind === 'submit'
    ? keys === 'expected_context,kind,request'
    : value.kind === 'resume' &&
        keys === 'expected_context,expected_revision,kind,remaining_risk_confirmed,request' &&
        typeof value.expected_revision === 'number' &&
        Number.isSafeInteger(value.expected_revision) &&
        value.expected_revision >= 1 &&
        value.expected_revision <= 33066 &&
        typeof value.remaining_risk_confirmed === 'boolean';
}
/** Separate namespace, same bounded write/readback owner. Never auto-dispatch. */
export function groupIntentJournal(instance: string, storage: Storage) {
  return new CommandJournal(instance, storage, 'service-work-order-print', validGroupIntent);
}

/** Inactive print history is independent of the generation listing and Forget. */
export class GroupReferenceJournal {
  private readonly prefix: string;
  constructor(instance: string, storage: Storage) {
    this.instance = instance;
    this.storage = storage;
    this.prefix = `pcmrp-service:v1:${instance}:work-order-print-ref:`;
    // Reuse the established enrolled-instance validation without any dispatch.
    groupIntentJournal(instance, storage);
  }
  private readonly instance: string;
  private readonly storage: Storage;
  load(): PrintGroupRequest[] {
    if (this.storage.length > 1000) throw new Error('Print history index exceeds its bound');
    const references: PrintGroupRequest[] = [];
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (!key?.startsWith(this.prefix)) continue;
      const raw = this.storage.getItem(key);
      if (!raw || new TextEncoder().encode(raw).length > 128 * 1024)
        throw new Error('Invalid saved print history');
      const value: unknown = JSON.parse(raw);
      if (
        !record(value) ||
        Object.keys(value).sort().join() !== 'request,version' ||
        value.version !== 1 ||
        !validGroupRequest(value.request) ||
        value.request.selection.context.instance_id !== this.instance ||
        key !== this.prefix + value.request.group_id ||
        references.length >= 64
      )
        throw new Error('Invalid saved print history ownership');
      references.push(value.request);
    }
    return references;
  }
  retain(request: PrintGroupRequest) {
    if (!validGroupRequest(request) || request.selection.context.instance_id !== this.instance)
      throw new Error('Invalid saved print group');
    const references = this.load(),
      previous = references.find((row) => row.group_id === request.group_id);
    if (previous) {
      if (groupRequestKey(previous) !== groupRequestKey(request))
        throw new Error('Saved print history changed');
      return;
    }
    if (references.length >= 64 || this.storage.length >= 1000)
      throw new Error('Print history index is full; saved intents are preserved');
    const raw = JSON.stringify({ version: 1, request }),
      key = this.prefix + request.group_id;
    if (new TextEncoder().encode(raw).length > 128 * 1024)
      throw new Error('Saved print history exceeds its bound');
    this.storage.setItem(key, raw);
    if (this.storage.getItem(key) !== raw) throw new Error('Could not retain saved print history');
    if (this.storage.length > 1000) {
      if (this.storage.getItem(key) === raw) this.storage.removeItem(key);
      if (this.storage.getItem(key) !== null)
        throw new Error('Unsent print history rollback failed');
      throw new Error('Print history index filled concurrently; saved intents are preserved');
    }
  }
}

export function savedPrintRoots(instance: string, context: ServiceContext, storage: Storage) {
  const requests = [
    ...new GroupReferenceJournal(instance, storage).load(),
    ...groupIntentJournal(instance, storage)
      .load()
      .map((row) => row.body.request),
  ];
  const roots = new Map<string, ReportSelection>();
  for (const request of requests) {
    if (sameContext(request.selection.context, context))
      roots.set(selectionKey(request.selection), request.selection);
  }
  return [...roots.values()];
}
