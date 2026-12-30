import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { savePersonalLanguage } from '../generated/sdk.gen';
import { LocaleChoice } from '../../localization/LocaleChoice';
import { languageDirection } from '../../localization/locales';
import type { UserAccessResponse } from '../generated/types.gen';
import type { MenuMode } from '../menuDefault';
import { useSessionWork } from '../sessionWork';
import { usePreferenceFocus } from '../usePreferenceFocus';
import { UiLanguageContext, useUiText, type UiLanguage, type UiKey } from './index';
import {
  confirmLanguage,
  isLanguage,
  languageProfile,
  languageRequest,
  needsExpandedProfile,
  readChoice,
  writeChoice,
} from './preference';

type Command = ReturnType<typeof languageRequest>;
type Selection = {
  identity: string;
  language: UiLanguage;
  revision: string | null;
  message?: UiKey;
  pending?: Command;
  busy?: boolean;
};
type Control = {
  identity: string;
  language: UiLanguage;
  locked: boolean;
  message?: UiKey;
  choose: (language: UiLanguage) => void;
  retry?: () => void;
};
const Controls = createContext<Control | null>(null);

export function InterfaceLanguageFrame({
  profile,
  mode,
  access,
  refresh,
  children,
}: {
  profile?: string;
  mode: MenuMode;
  access: UserAccessResponse | null;
  refresh: () => Promise<void>;
  children: ReactNode;
}) {
  const target = languageProfile(profile, mode, access);
  const identity =
    (target.key ?? '') + (target.expanded ? '/expanded' : target.signed ? '/signed' : '/local');
  const initial = (): Selection => ({
    identity,
    language: readChoice(target),
    revision: target.revision,
    message: target.signed && target.revision ? 'Saved for your account.' : undefined,
  });
  const [state, set] = useState<Selection>(initial);
  // Changing the signed-in employee must not show the previous user's language or retry.
  // Keep the workspace mounted so a language change never clears drafts.
  let current = state;
  if (
    state.identity !== identity ||
    (!state.pending && target.signed && BigInt(target.revision ?? 0) > BigInt(state.revision ?? 0))
  ) {
    current = initial();
    if (
      state.identity === identity &&
      state.message === 'Your saved language changed. Check your selection again.'
    )
      current.message = state.message;
    set(current);
  }
  const running = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      running.current?.abort();
      running.current = null;
    },
    [identity],
  );
  const confirmed = useSessionWork('navigation', current.pending ? 'pending' : null);
  async function persist(command: Command) {
    if (running.current || !target.signed) return;
    const controller = new AbortController();
    running.current = controller;
    const planned = { identity, revision: current.revision, language: command.body.language };
    set({ ...planned, pending: command, busy: true, message: 'Saving language…' });
    try {
      const { data, response } = await savePersonalLanguage({
        headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': command.id },
        body: command.body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if ([401, 403, 409].includes(response?.status ?? 0)) {
        // Keep this choice locked until access has been refreshed. Otherwise a
        // second click can submit the same stale revision with a different ID.
        await refresh();
        if (!controller.signal.aborted)
          set({
            ...initial(),
            message: 'Your saved language changed. Check your selection again.',
          });
        return;
      }
      if (response?.status !== 200 || !data || !confirmLanguage(command, data)) throw Error();
      set({ ...planned, revision: data.revision, message: 'Saved for your account.' });
      confirmed?.('navigation');
      void refresh();
    } catch {
      if (!controller.signal.aborted)
        set({
          ...planned,
          pending: command,
          message: 'Could not confirm the saved language. Retry the same request.',
        });
    } finally {
      if (running.current === controller) running.current = null;
    }
  }
  const control: Control = {
    identity,
    language: current.language,
    locked: !target.key || !!current.pending,
    message: !target.key ? 'Choose a language after signing in.' : current.message,
    choose(language) {
      if (!target.key || current.pending || !isLanguage(language) || language === current.language)
        return;
      if (target.signed && !target.expanded && needsExpandedProfile(language)) {
        // A legacy server understands English and Spanish only. Do not replace
        // the employee's signed selection or send an unsupported value.
        set({
          identity,
          language,
          revision: current.revision,
          message: 'This choice applies only to this window.',
        });
      } else if (target.signed) {
        void persist(languageRequest({ ...target, revision: current.revision }, language));
      } else {
        const saved = writeChoice(target, language);
        set({
          identity,
          language,
          revision: null,
          message: saved
            ? 'Saved on this computer for your sign-in.'
            : 'This choice applies only to this window.',
        });
      }
    },
    retry: current.pending && !current.busy ? () => void persist(current.pending!) : undefined,
  };
  return (
    <UiLanguageContext.Provider value={current.language}>
      <Controls.Provider value={control}>
        <div
          className="workspace-shell"
          lang={current.language}
          dir={languageDirection(current.language)}
        >
          {children}
        </div>
      </Controls.Provider>
    </UiLanguageContext.Provider>
  );
}

export function InterfaceLanguageChoice({ compact = false }: { compact?: boolean }) {
  const control = useContext(Controls);
  const t = useUiText();
  const note = useId();
  const { group, remember } = usePreferenceFocus(
    control?.identity,
    !!control?.locked && !control.retry,
  );
  if (!control) return null;
  const label = t('Interface language');
  const choice = (
    <LocaleChoice
      compact={compact}
      label={compact ? t('Change interface language') : label}
      disabled={control.locked}
      language={control.language}
      choose={(language) => {
        remember();
        control.choose(language);
      }}
    />
  );
  if (compact)
    return (
      <div className="workspace-language" ref={group}>
        {control.retry ? (
          <button
            type="button"
            className="workspace-nav-button"
            onClickCapture={remember}
            onClick={control.retry}
          >
            {t('Retry saving')}
          </button>
        ) : (
          choice
        )}
      </div>
    );
  return (
    <section
      className="settings-type-form settings-language-choice max-w-xl"
      aria-label={label}
      aria-describedby={note}
      ref={group}
    >
      <label className="flex w-fit flex-wrap items-center gap-3 font-semibold">
        {label} {choice}
      </label>
      {needsExpandedProfile(control.language) && (
        <p>{t('Additional controls may appear in English.')}</p>
      )}
      <p id={note} className="mt-1 text-sm text-steel">
        {t(
          'Menus and controls change immediately. Procedure text and print languages stay as selected.',
        )}
      </p>
      {control.message && <p role="status">{t(control.message)}</p>}
      {control.retry && (
        <button
          type="button"
          className="settings-button"
          onClickCapture={remember}
          onClick={control.retry}
        >
          {t('Retry saving')}
        </button>
      )}
    </section>
  );
}
