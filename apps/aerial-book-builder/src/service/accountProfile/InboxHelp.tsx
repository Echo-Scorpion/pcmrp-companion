import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, CheckCircle2, MailCheck } from 'lucide-react';
import { sidecarCall } from '../../hooks/useSidecar';
import { useUiText, type UiKey } from '../interfaceLanguage';
import { accountProblem } from '../startupSupport';
import { emailAddress } from './profile';
import { titles, verifiedRequest, type HelpMode } from './entry';

const complete = {
  activate: ['ready', 'Sign in with the username in your invitation.'],
  join: ['waiting', 'Your request is waiting for a manager. Check your email for an invitation.'],
  recover: ['updated', 'Password changed. Sign in again on each device.'],
} as const;
const steps = {
  activate: 'Paste the code from your invitation and choose a password.',
  recover: 'Use the verified email for your Companion account.',
  join: 'Confirm your email to ask a manager for access.',
} as const;

export function InboxHelp({
  mode,
  busy,
  working,
  back,
}: {
  mode: HelpMode;
  busy: boolean;
  working: (value: boolean) => void;
  back: () => void;
}) {
  const t = useUiText();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [step, setStep] = useState<'start' | 'requested' | 'proof' | 'done'>(
    mode === 'activate' ? 'proof' : 'start',
  );
  const [problem, warn] = useState<UiKey>();
  const sending = useRef(false);
  const prove = step === 'requested' || step === 'proof';
  const [outcome, message] = complete[mode];
  const codeField = useRef<HTMLInputElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const focusCode = useRef(false);
  useEffect(() => {
    if (busy) return;
    if (step === 'done') returnButton.current?.focus();
    else if (focusCode.current) codeField.current?.focus();
    focusCode.current = false;
  }, [busy, step, problem]);

  async function submit(event: FormEvent, confirming = prove) {
    event.preventDefault();
    if (busy || sending.current || step === 'done') return;
    warn(undefined);
    if (!emailAddress(email.trim())) {
      warn('Enter one work email address.');
      return;
    }
    if (confirming && next !== confirm) {
      warn('The new passwords do not match.');
      return;
    }
    let params;
    try {
      params = verifiedRequest(
        mode,
        email,
        name,
        confirming ? code : undefined,
        confirming ? next : undefined,
      );
    } catch {
      warn('Check the email address, account and required confirmation details.');
      return;
    }
    sending.current = true;
    working(true);
    try {
      const reply = await sidecarCall<{ status: string }>('service.employee.account', params);
      if (!confirming && reply.status === 'requested') {
        focusCode.current = true;
        setStep('requested');
      } else if (confirming && reply.status === outcome) {
        setStep('done');
        setEmail('');
        setName('');
      } else {
        focusCode.current = confirming;
        warn('Check the address and code. If the code expired, ask for a new one.');
      }
    } catch (e) {
      warn(accountProblem(e));
    } finally {
      sending.current = false;
      working(false);
      setNext('');
      setConfirm('');
      setCode('');
    }
  }
  return (
    <form
      className="settings-type-form"
      onSubmit={(event) => void submit(event)}
      autoComplete="off"
    >
      <h2 className="text-lg font-semibold">{t(titles[mode])}</h2>
      {step === 'done' ? (
        <p role="status" className="flex gap-2">
          <CheckCircle2 aria-hidden="true" className="shrink-0 text-success" />
          {t(message)}
        </p>
      ) : (
        <>
          {step === 'requested' ? (
            <p className="flex gap-2" role="status">
              <MailCheck className="shrink-0" aria-hidden="true" />
              {t(
                'Check your email. If the address is eligible, a private code will arrive shortly.',
              )}
            </p>
          ) : (
            <p>{t(steps[mode])}</p>
          )}
          <fieldset className="space-y-3" disabled={busy}>
            <label>
              {t('Work email')}
              <input
                autoFocus
                dir="ltr"
                autoComplete="email"
                type="email"
                maxLength={254}
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {step === 'start' && mode === 'join' && (
              <label>
                {t('Your name')}
                <input
                  required
                  maxLength={128}
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            {prove && (
              <>
                <label>
                  {t('Verification code')}
                  <input
                    dir="ltr"
                    type="password"
                    autoComplete="one-time-code"
                    ref={codeField}
                    required
                    minLength={32}
                    maxLength={32}
                    value={code}
                    onChange={(e) => setCode(e.target.value.trim())}
                  />
                </label>
                {mode !== 'activate' && (
                  <p className="text-xs">
                    {t('Codes expire in 15 minutes. Paste all 32 characters.')}
                  </p>
                )}
                {mode !== 'join' && (
                  <>
                    <p>
                      {t(
                        'Choose a new password between 15 and 128 characters. Spaces are allowed.',
                      )}
                    </p>
                    <label>
                      {t('New password')}
                      <input
                        type="password"
                        required
                        autoComplete="new-password"
                        value={next}
                        minLength={15}
                        maxLength={128}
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
                        maxLength={128}
                        onChange={(e) => setConfirm(e.target.value)}
                      />
                    </label>
                  </>
                )}
              </>
            )}
          </fieldset>
        </>
      )}
      {problem && (
        <p role="alert" className="settings-notice">
          {t(problem)}
        </p>
      )}
      <div className="settings-form-actions flex-wrap">
        <button
          ref={returnButton}
          className="settings-button"
          type="button"
          disabled={busy}
          onClick={back}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          {t('Back to sign-in')}
        </button>
        {step === 'start' && (
          <button
            type="button"
            className="settings-button"
            disabled={busy}
            onClick={() => {
              warn(undefined);
              focusCode.current = Boolean(email.trim());
              setStep('proof');
            }}
          >
            {t('I have a code')}
          </button>
        )}
        {mode === 'recover' && prove && (
          <button
            type="button"
            className="settings-button"
            disabled={busy}
            onClick={(event) => void submit(event, false)}
          >
            {t('Request verification code')}
          </button>
        )}
        {step !== 'done' && (
          <button className="settings-button workspace-primary" disabled={busy}>
            {busy
              ? t('Please wait…')
              : !prove
                ? t('Request verification code')
                : mode === 'join'
                  ? t('Verify contact email')
                  : t('Save password')}
          </button>
        )}
      </div>
    </form>
  );
}
