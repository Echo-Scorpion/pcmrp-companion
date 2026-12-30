import { useUiText } from '../interfaceLanguage';
import { UiFailure, issueText } from '../interfaceLanguage/issue';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { browserModel } from './browser';
import {
  chooseModel,
  invalidDraft,
  type Capability,
  type ModelBlock,
  type LocalModel,
  type Selection,
} from './model';

// Only app-owned code can provide an additional approved local implementation.
export const LocalModels = createContext<readonly LocalModel[]>([browserModel]);

export type Action = {
  reason: string;
  error?: string;
  busy: boolean;
  run: () => void;
  reset: () => void;
};

export function useModel<T>(
  capability: Capability,
  source: unknown,
  blocked: ModelBlock,
  generate: (model: LocalModel, signal: AbortSignal) => Promise<T>,
) {
  const t = useUiText();
  const models = useContext(LocalModels);
  const { kind, language } = capability;
  const target = capability.kind === 'translate' ? capability.target : '';
  const metadata = useMemo<Capability>(
    () => (kind === 'translate' ? { kind, language, target } : { kind, language }),
    [kind, language, target],
  );
  const scope = useMemo(
    () => ({ source, metadata, blocked, models }),
    [source, metadata, blocked, models],
  );
  const [choice, select] = useState<{
    metadata: Capability;
    models: readonly LocalModel[];
    selection: Selection;
  }>();
  const [job, setJob] = useState<{
    scope: typeof scope;
    busy: boolean;
    error?: UiFailure;
    result?: T;
  }>();
  const pending = useRef<AbortController | undefined>(undefined);
  const eligible = !blocked;

  useEffect(() => {
    if (!eligible) return;
    let current = true;
    void chooseModel(models, metadata).then((selection) => {
      if (current) select({ metadata, models, selection });
    });
    return () => {
      current = false;
    };
  }, [metadata, models, eligible]);

  useLayoutEffect(() => {
    function hidden() {
      if (document.hidden && pending.current) {
        pending.current.abort();
        pending.current = undefined;
        setJob(undefined);
      }
    }
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      pending.current?.abort();
      pending.current = undefined;
    };
  }, [scope]);

  const selected =
    choice?.metadata === metadata && choice.models === models ? choice.selection : undefined;
  const reason = blocked
    ? t(blocked)
    : !selected
      ? t('Checking this device for a ready model…')
      : selected.issue
        ? issueText(selected.issue, t)
        : '';
  const state = job?.scope === scope ? job : undefined;

  function reset() {
    pending.current?.abort();
    pending.current = undefined;
    setJob(undefined);
  }

  async function run() {
    if (reason || !selected?.model || pending.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setJob({ scope, busy: true });
    const timer = window.setTimeout(
      () => {
        if (signal.aborted) return;
        controller.abort();
        pending.current = undefined;
        setJob({
          scope,
          busy: false,
          error: new UiFailure('The local model timed out. Try again or enter the text by hand.'),
        });
      },
      kind === 'translate' && (language !== 'en' || target !== 'es') ? 330_000 : 90_000,
    );
    signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    try {
      const fresh = await chooseModel([selected.model], metadata);
      signal.throwIfAborted();
      if (!fresh.model) {
        setJob({ scope, busy: false, error: fresh.issue });
        return;
      }
      const result = await generate(fresh.model, signal);
      if (!signal.aborted) setJob({ scope, busy: false, result });
    } catch {
      if (!signal.aborted) setJob({ scope, busy: false, error: new UiFailure(invalidDraft) });
    } finally {
      window.clearTimeout(timer);
      if (pending.current === controller) pending.current = undefined;
    }
  }

  const action: Action = {
    reason,
    busy: !!state?.busy,
    error: state?.error ? issueText(state.error, t) : undefined,
    run,
    reset,
  };
  const provider = selected?.model?.label;
  return {
    action,
    result: state?.result,
    provider:
      provider === 'Built-in browser model' || provider === 'Approved offline CTranslate2 pack'
        ? t(provider)
        : provider,
  };
}
