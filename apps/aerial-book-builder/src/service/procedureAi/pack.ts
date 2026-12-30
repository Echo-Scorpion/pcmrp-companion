import { sidecarCall } from '../../hooks/useSidecar';
import type { LeanOwner } from '../leanClient';
import { languageCode } from '../procedureWork';
import { invalidDraft, type Availability, type Capability, type LocalModel } from './model';

type Owner = Pick<LeanOwner, 'context' | 'valid' | 'supervise'>;
const method = 'service.procedure.translate';
const extra = new Set(
  'en pt es ru pl hu ro bg id hi fr de sv nl it vi zh sk ht no uk km ja ar si fil th my'.split(' '),
);

export function extraLanguages(source: string, target: string) {
  const from = source.split('-')[0],
    to = target.split('-')[0];
  return (
    languageCode.test(source) &&
    languageCode.test(target) &&
    from !== to &&
    extra.has(from) &&
    extra.has(to) &&
    !(source === 'en' && target === 'es')
  );
}

export type LanguagePackStatus = {
  supported: boolean;
  available: boolean;
  completed: number;
  bytes: number;
};

export async function languagePackStatus(owner: Owner): Promise<LanguagePackStatus | undefined> {
  if (!owner.supervise || !owner.valid()) return;
  try {
    const result = await sidecarCall<LanguagePackStatus>(method, {
      expected_context: owner.context,
      command: { action: 'language_status' },
    });
    if (
      owner.valid() &&
      owner.supervise &&
      typeof result?.supported === 'boolean' &&
      typeof result.available === 'boolean' &&
      Number.isSafeInteger(result.completed) &&
      Number.isSafeInteger(result.bytes) &&
      result.bytes > 0 &&
      result.completed >= 0 &&
      result.completed <= result.bytes
    )
      return result;
  } catch {
    /* Older desktops have no optional model. Keep manual entry available. */
  }
}

async function cancellable<T>(owner: Owner, signal: AbortSignal, command: Record<string, unknown>) {
  signal.throwIfAborted();
  if (!owner.supervise || !owner.valid()) throw Error(invalidDraft);
  const id = crypto.randomUUID();
  const cancel = () => {
    void sidecarCall(method, {
      expected_context: owner.context,
      command: { action: 'cancel', id },
    }).catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await sidecarCall<T>(method, {
      expected_context: owner.context,
      command: { ...command, id },
    });
    signal.throwIfAborted();
    if (!owner.supervise || !owner.valid()) throw Error(invalidDraft);
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function downloadLanguages(owner: Owner, consent: boolean, signal: AbortSignal) {
  if (consent !== true) throw Error(invalidDraft);
  const result = await cancellable<{ available: boolean }>(owner, signal, {
    action: 'get_languages',
    consent: true,
  });
  if (result?.available !== true) throw Error(invalidDraft);
}

export function translationPack(owner: Owner): LocalModel {
  const call = <T>(command: Record<string, unknown>) =>
    sidecarCall<T>(method, { expected_context: owner.context, command });
  const permitted = () => owner.supervise && owner.valid();
  async function availability(input: Capability): Promise<Availability> {
    if (
      !permitted() ||
      input.kind !== 'translate' ||
      !languageCode.test(input.language) ||
      !languageCode.test(input.target) ||
      input.language === input.target
    )
      return 'unavailable';
    try {
      const result = await call<{ available: boolean }>({
        action: 'availability',
        source: input.language,
        target: input.target,
      });
      return permitted() && result?.available === true ? 'available' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }
  return {
    label: 'Approved offline CTranslate2 pack',
    availability,
    async generate(request, signal) {
      signal.throwIfAborted();
      if (request.kind !== 'translate' || (await availability(request)) !== 'available')
        throw Error(invalidDraft);
      const result = await cancellable<{ translations: string[] }>(owner, signal, {
        action: 'translate',
        source: request.language,
        target: request.target,
        texts: request.texts,
      });
      signal.throwIfAborted();
      if (
        !permitted() ||
        !Array.isArray(result?.translations) ||
        request.texts.length !== result.translations.length
      )
        throw Error(invalidDraft);
      return { kind: 'translate', translations: result.translations };
    },
  };
}
