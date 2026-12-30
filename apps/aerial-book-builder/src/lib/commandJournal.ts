import { isContext } from './remoteProtocol';

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type BoundBody = { expected_context?: { instance_id: string; actor_sid: string } | null };
export type RetainedCommand<T> = { version: 2; id: string; body: T };

/** One key per intent preserves independent desktop instances. No automatic dispatch. */
export class CommandJournal<T extends BoundBody> {
  private readonly prefix: string;
  private readonly instanceId: string;
  private readonly storage: Storage;
  private readonly validBody: (value: unknown) => value is T;
  private readonly byteLimit: number;
  private readonly admitsIndex: boolean;
  constructor(
    instanceId: string,
    storage: Storage,
    scope:
      | 'command'
      | 'area-command'
      | 'report-command'
      | 'service-policy'
      | 'service-report'
      | 'service-individual'
      | 'service-book'
      | 'service-book-comparison'
      | 'service-work-order-print',
    validBody: (value: unknown) => value is T,
  ) {
    if (!uuid.test(instanceId)) throw new Error('Invalid instance');
    this.prefix = scope.startsWith('service-')
      ? `pcmrp-service:v1:${instanceId}:${scope.slice('service-'.length)}-command:`
      : `pcmrp-pilot:v1:${instanceId}:${scope}:`;
    this.byteLimit = scope.startsWith('service-') ? 256 * 1024 : 1024;
    // These callers need a recoverable slot before IPC. Existing Individual
    // generation owns its own admission and rollback.
    this.admitsIndex =
      scope === 'service-work-order-print' ||
      scope === 'service-book-comparison' ||
      scope === 'area-command';
    this.instanceId = instanceId;
    this.storage = storage;
    this.validBody = validBody;
  }

  ownsKey(key: string) {
    return key.startsWith(this.prefix);
  }

  load(): RetainedCommand<T>[] {
    if (this.storage.length > 1000) throw new Error('Recovery index exceeds limit');
    const retained: RetainedCommand<T>[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key === null || !this.ownsKey(key)) continue;
      const text = this.storage.getItem(key);
      if (!text || new TextEncoder().encode(text).length > this.byteLimit)
        throw new Error('Invalid recovery record');
      const value = JSON.parse(text);
      if (
        !value ||
        Object.keys(value).sort().join() !== 'body,id,version' ||
        value.version !== 2 ||
        typeof value.id !== 'string' ||
        !uuid.test(value.id) ||
        key !== this.prefix + value.id ||
        !this.validBody(value.body) ||
        !isContext(value.body.expected_context) ||
        value.body.expected_context.instance_id !== this.instanceId ||
        retained.length >= 16
      ) {
        throw new Error('Invalid recovery record');
      }
      retained.push(value);
    }
    return retained;
  }

  retain(body: T): RetainedCommand<T> {
    if (
      !this.validBody(body) ||
      (this.admitsIndex && this.storage.length >= 1000) ||
      !isContext(body.expected_context) ||
      body.expected_context.instance_id !== this.instanceId ||
      this.load().length >= 16
    ) {
      throw new Error('Cannot retain command');
    }
    const command: RetainedCommand<T> = { version: 2, id: crypto.randomUUID(), body };
    const encoded = JSON.stringify(command);
    if (new TextEncoder().encode(encoded).length > this.byteLimit)
      throw new Error('Command exceeds its limit');
    const key = this.prefix + command.id;
    this.storage.setItem(key, encoded);
    if (this.storage.getItem(key) !== encoded) throw new Error('Recovery write failed');
    if (this.admitsIndex && this.storage.length > 1000) {
      // Another window consumed the last slot between admission and write.
      // This command has not reached IPC; remove only its exact unsent key.
      if (this.storage.getItem(key) === encoded) this.storage.removeItem(key);
      if (this.storage.getItem(key) !== null) throw new Error('Unsent recovery rollback failed');
      throw new Error('Recovery index is full; existing commands are preserved');
    }
    return command;
  }

  acknowledge(id: string) {
    if (!uuid.test(id)) throw new Error('Invalid command identity');
    const key = this.prefix + id;
    this.storage.removeItem(key);
    if (this.storage.getItem(key) !== null) throw new Error('Could not clear the retained command');
  }
}
