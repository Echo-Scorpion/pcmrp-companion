import { useEffect, useImperativeHandle, useRef, useState, type FormEvent, type Ref } from 'react';
import { sidecarCall } from '../hooks/useSidecar';
import { signInWithBusyRetry } from './employeeSignIn';
import { SessionSummary } from './SessionSummary';
import type { WorkArea } from './sessionWork';
import { accountProblem } from './startupSupport';
import { CompanyOptions } from './CompanyOptions';
import { useCompanyPolicy } from './useCompanyPolicy';
import { useUiText, type UiKey } from './interfaceLanguage';
import { InboxHelp } from './accountProfile/InboxHelp';
import { titles, type HelpMode } from './accountProfile/entry';

type Mode = 'sign-in' | 'activate' | 'change-password';
type Reply = { status: string };
const call = (params: Record<string, unknown>) =>
  sidecarCall<Reply>('service.employee.account', params);

export function EmployeeAccount({
  blocked,
  identified,
  trigger,
  onIdentityChanged,
  onReturn,
}: {
  blocked: boolean;
  identified: boolean;
  trigger: Ref<{ open: () => void }>;
  onIdentityChanged: () => void;
  onReturn: (area: WorkArea) => void;
}) {
  const t = useUiText();
  const [saved, setSaved] = useState('');
  const [mode, setMode] = useState<Mode>('sign-in');
  const [help, setHelp] = useState<HelpMode>();
  const [open, setOpen] = useState(false);
  const company = saved === 'company' && !blocked;
  const choose = open && mode === 'sign-in' && !company;
  const { policy, attempt: browser, reset, check } = useCompanyPolicy(choose);
  const [inBrowser, setInBrowser] = useState(false);
  const passwordAllowed =
    !company &&
    !inBrowser &&
    (mode !== 'sign-in' || (policy && policy !== 'failed' && policy.mode !== 'required_mfa'));
  const dialog = useRef<HTMLDialogElement>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [waitingForSignIn, setWaitingForSignIn] = useState(false);
  const signIn = useRef<AbortController | null>(null);
  const cancellable = useRef(false);
  const [error, setError] = useState<UiKey | ''>('');
  useImperativeHandle(
    trigger,
    () => ({
      open() {
        setMode(saved === 'employee' && !blocked ? 'change-password' : 'sign-in');
        setOpen(true);
      },
    }),
    [blocked, saved],
  );
  useEffect(() => {
    let active = true;
    void call({ action: 'status' })
      .then((r) => {
        if (active) {
          setSaved(r.status);
          if (r.status === 'signed_out') setOpen(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      signIn.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (blocked && saved) {
      setUsername('');
      setPassword('');
      setNext('');
      setConfirm('');
      setMode('sign-in');
      setOpen(true);
    }
  }, [blocked, saved]);
  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);

  function close() {
    // Closing before unmount lets the browser restore the previous focus target.
    dialog.current?.close();
    setHelp(undefined);
    reset();
    setOpen(false);
    setUsername('');
    setPassword('');
    setNext('');
    setConfirm('');
    setError('');
  }
  function dismiss() {
    if (help && !busy) {
      setHelp(undefined);
      return;
    }
    if (browser.current) {
      void call({ action: 'cancel-company', attempt: browser.current }).catch(() =>
        setError('Could not cancel. Return here after the request expires.'),
      );
      return;
    }
    if (busy && !cancellable.current) return;
    signIn.current?.abort();
    close();
  }
  async function companySignIn() {
    if (busy || !choose || !policy || policy === 'failed' || policy.mode === 'off') return;
    setError('');
    setUsername('');
    setPassword('');
    setConfirm('');
    setNext('');
    const attempt = crypto.randomUUID();
    browser.current = attempt;
    setInBrowser(true);
    setBusy(true);
    try {
      const reply = await call({ action: 'company-sign-in', attempt });
      if (reply.status !== 'signed_in')
        throw new Error('Could not verify the company sign-in. Please start again.');
      browser.current = '';
      close();
      onIdentityChanged();
    } catch (e) {
      setError(accountProblem(e));
    } finally {
      browser.current = '';
      setBusy(false);
      setInBrowser(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !passwordAllowed) return;
    setError('');
    if (mode !== 'sign-in' && next !== confirm) {
      setError('The new passwords do not match.');
      return;
    }
    setBusy(true);
    const attempt = mode === 'sign-in' ? new AbortController() : null;
    signIn.current = attempt;
    try {
      const reply = attempt
        ? await signInWithBusyRetry(
            () => call({ action: 'sign-in', username: username.trim(), password }),
            attempt.signal,
            (waiting) => {
              cancellable.current = waiting;
              setWaitingForSignIn(waiting);
            },
          )
        : await call(
            mode === 'activate'
              ? {
                  action: mode,
                  username: username.trim(),
                  temporary_password: password,
                  new_password: next,
                }
              : { action: mode, current_password: password, new_password: next },
          );
      if (reply.status === 'password_change_required') {
        setMode('activate');
        return;
      }
      if (reply.status !== 'signed_in') throw new Error('Could not confirm the sign-in.');
      close();
      onIdentityChanged();
    } catch (e) {
      if (attempt?.signal.aborted) return;
      setError(accountProblem(e));
    } finally {
      signIn.current = null;
      setBusy(false);
    }
  }
  async function signOut() {
    setBusy(true);
    setError('');
    try {
      const result = await call({ action: 'sign-out' });
      if (result.status !== 'signed_out') throw new Error('Could not confirm sign-out.');
      close();
      onIdentityChanged();
    } catch (e) {
      setError(accountProblem(e));
    } finally {
      setBusy(false);
    }
  }
  const title = help
    ? t(titles[help])
    : company
      ? t('Company account')
      : mode === 'activate'
        ? t('Choose your personal password')
        : mode === 'change-password'
          ? t('Change your password')
          : t('Sign in to Companion');
  return (
    <>
      {!open && (blocked || saved === 'signed_out') && (
        <div className="px-4 py-2">
          <button
            type="button"
            className="settings-button workspace-primary"
            onClick={() => {
              setMode('sign-in');
              setOpen(true);
            }}
          >
            {t('Sign in to Companion')}
          </button>
        </div>
      )}
      {open && (
        <dialog
          ref={dialog}
          className="employee-account-dialog"
          aria-label={title}
          onCancel={(e) => {
            e.preventDefault();
            dismiss();
          }}
        >
          {help ? (
            <InboxHelp
              key={help}
              mode={help}
              working={setBusy}
              busy={busy}
              back={() => setHelp(undefined)}
            />
          ) : (
            <form className="settings-type-form" onSubmit={submit}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">{title}</h2>
                {(saved === 'employee' || saved === 'company') && (
                  <button
                    className="settings-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void signOut()}
                  >
                    {t('Sign out')}
                  </button>
                )}
              </div>
              {identified &&
                !blocked &&
                (saved === 'employee' || saved === 'windows' || company) && (
                  <SessionSummary
                    employee={saved === 'employee'}
                    company={company}
                    busy={busy}
                    onReturn={(area) => {
                      close();
                      onReturn(area);
                    }}
                  />
                )}
              {(!identified || blocked || saved === 'signed_out') && (
                <p>
                  {t(
                    'Sign in only with your own Companion account. The service sets your access. On a shared computer, sign out from My account when finished.',
                  )}
                </p>
              )}
              {company && (
                <p>
                  {t(
                    'Manage your password with your company. Sign out here when you leave this workstation.',
                  )}
                </p>
              )}
              {choose && (
                <CompanyOptions
                  policy={policy}
                  busy={busy}
                  waiting={inBrowser}
                  start={() => void companySignIn()}
                  check={check}
                />
              )}
              {mode === 'sign-in' && passwordAllowed && (
                <p>
                  {saved === 'windows' && identified && !blocked
                    ? t(
                        'You are connected using your Windows account. Windows manages its password. To switch to a Companion employee account, sign in below.',
                      )
                    : t(
                        'Enter your Companion username and password. On your first sign-in, use the temporary password your administrator gave you.',
                      )}
                </p>
              )}
              {mode !== 'sign-in' && (
                <p>
                  {t('Choose a new password between 15 and 128 characters. Spaces are allowed.')}
                </p>
              )}
              {passwordAllowed && (
                <fieldset className="space-y-3" disabled={busy}>
                  {mode !== 'change-password' && (
                    <label>
                      {t('Companion username')}
                      <input
                        autoFocus={mode === 'sign-in'}
                        required
                        autoComplete="username"
                        maxLength={64}
                        value={username}
                        readOnly={mode === 'activate'}
                        onChange={(e) => setUsername(e.target.value)}
                      />
                    </label>
                  )}
                  {mode !== 'activate' && (
                    <label>
                      {mode === 'sign-in' ? t('Password') : t('Current password')}
                      <input
                        type="password"
                        required
                        autoComplete="current-password"
                        maxLength={128}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </label>
                  )}
                  {mode !== 'sign-in' && (
                    <>
                      <label>
                        {t('New password')}
                        <input
                          type="password"
                          required
                          minLength={15}
                          maxLength={128}
                          autoComplete="new-password"
                          value={next}
                          onChange={(e) => setNext(e.target.value)}
                        />
                      </label>
                      <label>
                        {t('Confirm new password')}
                        <input
                          type="password"
                          required
                          autoComplete="new-password"
                          value={confirm}
                          onChange={(e) => setConfirm(e.target.value)}
                        />
                      </label>
                    </>
                  )}
                </fieldset>
              )}
              {error && (
                <p role="alert" className="settings-notice">
                  {t(error)}
                </p>
              )}
              <div className="settings-form-actions">
                <button
                  className="settings-button"
                  type="button"
                  disabled={busy && !waitingForSignIn && !inBrowser}
                  onClick={dismiss}
                >
                  {waitingForSignIn || inBrowser ? t('Cancel sign-in') : t('Close')}
                </button>
                {passwordAllowed && (
                  <button className="settings-button workspace-primary" disabled={busy}>
                    {waitingForSignIn
                      ? t('Waiting to sign in…')
                      : busy
                        ? t('Please wait…')
                        : mode === 'sign-in'
                          ? t('Sign in')
                          : t('Save password')}
                  </button>
                )}
              </div>
              {mode === 'sign-in' && passwordAllowed && (
                <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-surface-3 pt-3">
                  {(['recover', 'activate', 'join'] as const).map((kind) => (
                    <button
                      type="button"
                      key={kind}
                      className="py-1 text-sm font-medium text-link hover:underline"
                      disabled={busy}
                      onClick={() => {
                        setPassword('');
                        setNext('');
                        setConfirm('');
                        setUsername('');
                        setError('');
                        setHelp(kind);
                      }}
                    >
                      {t(titles[kind])}
                    </button>
                  ))}
                </div>
              )}
            </form>
          )}
        </dialog>
      )}
    </>
  );
}
