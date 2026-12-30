import { useState, type FormEvent } from 'react';
import type { ProfileStatus, ServiceContext } from '../generated/types.gen';
import { emailAddress, type Action, type Request } from './profile';
import { useProfile } from './useProfile';
import { SignInCheck } from './SignInCheck';
import { PersonalProfile } from './PersonalProfile';
import { useUiText, type UiKey } from '../interfaceLanguage';

type Props = { context: ServiceContext; onRemoved: () => void | Promise<void> };
type Challenge = { id: string; removal: boolean; recipient: string };
const unavailable =
  'Email is unavailable. Ask your administrator to set up private delivery for this service.';
const protection = {
  last_admin: 'Another active administrator is required before you can remove your account.',
  verification_required: 'Verify your contact email before requesting removal.',
  mail_unavailable: unavailable,
} as const;

function ProofInput({ label, name }: { label: string; name: string }) {
  return (
    <label className="block">
      {label}
      <input
        className="employee-input block w-full"
        type="password"
        name={name}
        required
        minLength={32}
        maxLength={32}
        pattern="[a-f0-9]{32}"
        autoCapitalize="none"
        spellCheck={false}
        autoComplete="one-time-code"
      />
    </label>
  );
}

function Confirm({
  challenge,
  profile,
  confirm,
  cancel,
}: {
  challenge: Challenge;
  profile: ProfileStatus;
  confirm: (input: Action) => Promise<void>;
  cancel: () => void;
}) {
  const t = useUiText();
  const { id, removal, recipient } = challenge;
  const replacing = !removal && !!profile.contact;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const code = String(data.get('code') ?? '');
    event.currentTarget.reset();
    void confirm(
      removal
        ? {
            action: 'confirm_removal',
            challenge_id: id,
            code,
            confirmation: String(data.get('confirmation') ?? ''),
          }
        : {
            action: 'confirm_contact',
            challenge_id: id,
            code,
            ...(replacing && { previous_code: String(data.get('previous') ?? '') }),
          },
    );
  }
  return (
    <form method="post" className="space-y-3" onSubmit={submit} autoComplete="off">
      <p role="status">
        {replacing
          ? t('Verification emails queued for your current address and')
          : t('Verification email queued for')}{' '}
        <bdi>{recipient}</bdi>. {t('Codes expire in 15 minutes. Paste all 32 characters.')}
      </p>
      {replacing && <ProofInput name="previous" label={t('Code from your current address')} />}
      <ProofInput
        name="code"
        label={
          removal
            ? t('Removal code')
            : replacing
              ? t('Code from your new address')
              : t('Verification code')
        }
      />
      {removal && (
        <label className="block">
          {t('Type REMOVE to confirm permanent removal')}
          <input
            className="employee-input block w-full"
            name="confirmation"
            autoComplete="off"
            pattern="REMOVE"
            required
            maxLength={6}
          />
        </label>
      )}
      <div className="settings-form-actions flex-wrap">
        <button className="settings-button" type="button" onClick={cancel}>
          {t('Close review')}
        </button>
        <button className="settings-button" type="submit">
          {removal ? t('Permanently remove my Companion account') : t('Verify contact email')}
        </button>
      </div>
    </form>
  );
}

function RemovalNotice({ profile }: { profile: ProfileStatus }) {
  const t = useUiText();
  return (
    <>
      <h4 className="font-semibold">{t('Remove my Companion account')}</h4>
      <p>
        {t(
          'Removal is permanent. It ends all Companion sessions and removes your contact email and access. Historical approvals, actions and the account identity stay in the audit history.',
        )}{' '}
        {profile.account_kind === 'windows'
          ? t('Your Windows account and Windows sign-in stay unchanged.')
          : t('Your Companion password will stop working.')}
      </p>
      {profile.removal_reason && <p>{t(protection[profile.removal_reason])}</p>}
    </>
  );
}

function Panel({ context, onRemoved, close }: Props & { close: () => void }) {
  const t = useUiText();
  const { profile, reading, saving, problem, retry, run, refresh, clear } = useProfile(
    context,
    'navigation',
  );
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState<Challenge>();
  const [notice, setNotice] = useState<UiKey | ''>('');
  const [removed, setRemoved] = useState(false);
  function reset() {
    clear();
    setNotice('');
    setEmail('');
    setChallenge(undefined);
  }
  async function request(input: Request) {
    if (!profile || input.action === 'invite') return;
    setNotice('');
    const response = await run(input);
    if (response?.status === 'queued' && response.challenge_id) {
      const removal = input.action === 'request_removal';
      const recipient = removal ? profile.contact : (input.email ?? profile.pending_contact);
      if (recipient) setChallenge({ id: response.challenge_id, removal, recipient });
    }
  }
  async function confirm(input: Action) {
    const response = await run(input);
    if (response?.status === 'verified') {
      reset();
      setNotice('Contact email verified. Your sign-in stays the same.');
      refresh();
    } else if (response?.status === 'removed') {
      reset();
      setRemoved(true);
      try {
        await onRemoved();
      } catch {
        setNotice('Close and reopen Companion before signing in again.');
      }
    }
  }
  if (removed)
    return (
      <p role="status">
        {t('Companion account removed.')} {notice && t(notice)}
      </p>
    );
  const changed = emailAddress(email) && email.toLowerCase() !== profile?.contact?.toLowerCase();
  return (
    <fieldset className="space-y-3 text-sm" disabled={saving}>
      {reading && <p role="status">{t('Checking your account…')}</p>}
      {notice && <p role="status">{t(notice)}</p>}
      {profile && (
        <>
          <p>
            {t('Verified contact')} · <bdi>{profile.contact ?? t('None')}</bdi>
          </p>
          {(!challenge || challenge.removal) && (
            <p>
              {t(
                'Use your work email for verification. Your existing sign-in method stays the same.',
              )}
            </p>
          )}
          {!challenge && !retry && (
            <>
              {profile.contact ? (
                <label className="block">
                  {t('New contact email')}
                  <input
                    type="email"
                    className="employee-input block w-full"
                    autoComplete="off"
                    disabled={!profile.mail_ready}
                    maxLength={254}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                  <small>
                    {t(
                      'You need access to both mailboxes. Your current contact stays in place until both codes are verified.',
                    )}
                  </small>
                </label>
              ) : profile.pending_contact ? (
                <p>
                  {t('Administrator invitation')} · <bdi>{profile.pending_contact}</bdi>.{' '}
                  {t('If this address is wrong, ask your administrator for a new invitation.')}
                </p>
              ) : (
                <p>
                  {t(
                    'Ask an administrator to invite your existing account before verifying an address.',
                  )}
                </p>
              )}
              <button
                type="button"
                className="settings-button"
                disabled={
                  !profile.mail_ready || (profile.contact ? !changed : !profile.pending_contact)
                }
                onClick={() =>
                  void request(
                    profile.contact
                      ? { action: 'verify_contact', email }
                      : { action: 'verify_contact' },
                  )
                }
              >
                {profile.contact
                  ? t('Request both verification codes')
                  : t('Request verification code')}
              </button>
            </>
          )}
          {!profile.mail_ready && profile.removal_reason !== 'mail_unavailable' && (
            <p>{t(unavailable)}</p>
          )}
          {(!challenge || challenge.removal) && <RemovalNotice profile={profile} />}
          {!challenge && !retry && (
            <button
              type="button"
              className="settings-button"
              disabled={!profile.can_remove}
              onClick={() => void request({ action: 'request_removal' })}
            >
              {t('Request removal code')}
            </button>
          )}
          {challenge && (
            <Confirm profile={profile} challenge={challenge} confirm={confirm} cancel={reset} />
          )}
        </>
      )}
      {saving && <p role="status">{t('Checking your request…')}</p>}
      {problem && (
        <p className="settings-notice" role="alert">
          {t(problem)}
        </p>
      )}
      <div className="settings-form-actions flex-wrap">
        {retry && (
          <button type="button" className="settings-button" onClick={() => void request(retry)}>
            {t('Retry original request')}
          </button>
        )}
        <button
          type="button"
          className="settings-button"
          disabled={reading}
          onClick={() => {
            reset();
            refresh();
          }}
        >
          {t('Refresh profile')}
        </button>
        <button type="button" className="settings-button" onClick={close}>
          {t('Close profile')}
        </button>
      </div>
    </fieldset>
  );
}

export function AccountProfile({ administrator, ...props }: Props & { administrator: boolean }) {
  const [open, setOpen] = useState<'contact' | 'personal'>();
  const [activating, setActivating] = useState(false);
  const t = useUiText();
  return (
    <section
      className="settings-type-form mt-3 max-w-xl space-y-3"
      aria-label={t('Account profile')}
    >
      <h3 className="font-semibold">{t('Account profile')}</h3>
      {open === 'personal' ? (
        <PersonalProfile
          key={props.context.instance_id + '/' + props.context.actor_sid}
          context={props.context}
          close={() => setOpen(undefined)}
        />
      ) : open === 'contact' ? (
        <Panel
          {...props}
          key={props.context.instance_id + '/' + props.context.actor_sid}
          close={() => setOpen(undefined)}
        />
      ) : (
        <>
          <SignInCheck
            key={
              props.context.instance_id +
              '/' +
              props.context.actor_sid +
              '/' +
              String(administrator)
            }
            context={props.context}
            administrator={administrator}
            saving={activating}
            setSaving={setActivating}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={activating}
              className="settings-button"
              onClick={() => setOpen('personal')}
            >
              {t('Edit my name and photo')}
            </button>
            <button
              type="button"
              disabled={activating}
              className="settings-button"
              onClick={() => setOpen('contact')}
            >
              {t('Review contact email and account removal')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
