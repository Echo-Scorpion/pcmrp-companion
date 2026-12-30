import { LockKeyhole } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useUiText } from '../interfaceLanguage';
import { passwordHint, validPdfPassword } from './download';

type Props = {
  label: string;
  disabled?: boolean;
  reference?: boolean;
  save: (password: string) => void;
};

export function ProtectedDownload({ disabled, ...props }: Props) {
  const t = useUiText();
  const [open, show] = useState(false);
  return (
    <>
      <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => show(true)}>
        <LockKeyhole size={16} aria-hidden />
        {t('Save with password')}
      </button>
      {open && !disabled && <PasswordDialog {...props} close={() => show(false)} />}
    </>
  );
}

function PasswordDialog({ label, reference, save, close }: Props & { close: () => void }) {
  const t = useUiText();
  const dialog = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const repeat = useRef<HTMLInputElement>(null);
  const hint = useId();
  const title = useId();
  const [problem, report] = useState<'format' | 'match'>();
  // Keep both entries in the inputs only. Clear them before opening the native
  // picker and on every exit, including a refresh or loss of access.
  useLayoutEffect(() => {
    const panel = dialog.current!;
    const password = first.current!;
    const confirmation = repeat.current!;
    panel.showModal();
    password.focus();
    return () => {
      password.value = confirmation.value = '';
      panel.close();
    };
  }, []);
  function submit() {
    const password = first.current!.value;
    if (!validPdfPassword(password)) {
      report('format');
      first.current!.focus();
      return;
    }
    if (password !== repeat.current!.value) {
      report('match');
      repeat.current!.select();
      return;
    }
    first.current!.value = repeat.current!.value = '';
    close();
    save(password);
  }
  return (
    <dialog
      ref={dialog}
      className="sop-protected-download"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="lean-stack">
        <div>
          <h3 id={title}>{t('Save with password')}</h3>
          <bdi>{label}</bdi>
        </div>
        {reference && (
          <p className="lean-caution">
            {t('Audit only. Use the current station instruction for work.')}
          </p>
        )}
        <p>
          {t(
            'This password opens only this copy, even offline. Companion cannot recover it. Send it separately.',
          )}
        </p>
        <label>
          {t('PDF password')}
          <input
            ref={first}
            type="password"
            autoComplete="new-password"
            dir="ltr"
            aria-invalid={problem === 'format'}
            aria-describedby={hint}
            onInput={() => report(undefined)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                repeat.current!.focus();
              }
            }}
          />
        </label>
        <small id={hint} role={problem === 'format' ? 'alert' : undefined}>
          {t(passwordHint)}
        </small>
        <label>
          {t('Repeat PDF password')}
          <input
            ref={repeat}
            type="password"
            autoComplete="new-password"
            dir="ltr"
            aria-invalid={problem === 'match'}
            onInput={() => report(undefined)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
        </label>
        {problem === 'match' && <p role="alert">{t('The PDF passwords do not match.')}</p>}
        <div className="lean-actions">
          <button type="button" className="lean-primary" onClick={submit}>
            <LockKeyhole size={16} aria-hidden />
            {t('Save protected PDF')}
          </button>
          <button type="button" onClick={close}>
            {t('Cancel')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
