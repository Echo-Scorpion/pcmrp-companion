import { useState } from 'react';
import type { ServiceContext, ServiceUser } from '../generated/types.gen';
import { emailAddress, type Request } from './profile';
import { useProfile } from './useProfile';
import { useUiText, type UiKey } from '../interfaceLanguage';
import { AccessDesk } from './AccessDesk';

type Props = { context: ServiceContext; users: ServiceUser[] };

function Invitation({ context, users, close }: Props & { close: () => void }) {
  const t = useUiText();
  const { profile, reading, saving, problem, retry, run, refresh, clear } = useProfile(
    context,
    'users',
  );
  const [target, choose] = useState('');
  const [email, edit] = useState('');
  const [review, setReview] = useState<Extract<Request, { action: 'invite' }>>();
  const [notice, setNotice] = useState<UiKey | ''>('');
  const eligible = users.filter(
    (user) => user.enabled && !user.removed && user.sid !== context.actor_sid,
  );
  const employee = eligible.find((user) => user.sid === target);
  async function queue(input: Request) {
    if (!profile?.can_invite || input.action !== 'invite') return;
    const response = await run(input);
    if (response?.status === 'queued') {
      setReview(undefined);
      edit('');
      choose('');
      setNotice(
        'Invitation queued for private delivery. The employee has 48 hours to sign in normally and verify the address in Account profile.',
      );
    }
  }
  return (
    <fieldset className="settings-type-form max-w-xl space-y-3 text-sm" disabled={saving}>
      <legend className="font-semibold">{t('Invite an employee by email')}</legend>
      <p>
        {t(
          'Add the employee and review their access first. An invitation contains setup directions only. It cannot create an account, change permissions or replace a verified address.',
        )}
      </p>
      {reading && <p role="status">{t('Checking private delivery…')}</p>}
      {profile && !profile.can_invite && (
        <p>
          {profile.mail_ready
            ? t('Only an active administrator can invite employees.')
            : t(
                'Email invitations are unavailable until private delivery is set up on this service.',
              )}
        </p>
      )}
      {!!profile?.can_invite && !eligible.length && (
        <p>{t('Add or enable an employee before inviting them.')}</p>
      )}
      {notice && <p role="status">{t(notice)}</p>}
      {review ? (
        <div className="space-y-2">
          <p>
            {t('Queue an invitation for')}{' '}
            <strong>{employee?.account_name ?? t('the selected employee')}</strong>{' '}
            {t('at this address')} <bdi>{review.email}</bdi>?
          </p>
          <p>
            {t(
              'This replaces any unverified invitation and previous verification codes for that account.',
            )}
          </p>
          {(!employee || employee.revision !== review.employee.revision) && (
            <p role="alert">{t('This employee’s access changed. Reopen the invitation.')}</p>
          )}
        </div>
      ) : (
        <fieldset disabled={!profile?.can_invite || !eligible.length} className="space-y-2">
          <label className="block">
            {t('Employee to invite')}
            <select
              className="employee-input block w-full"
              value={target}
              onChange={(event) => {
                choose(event.target.value);
                edit('');
                setNotice('');
                clear();
              }}
            >
              <option value="">{t('Choose an active employee')}</option>
              {eligible.map((user) => (
                <option key={user.sid} value={user.sid}>
                  {user.display_name ? user.display_name + ' · ' : ''}
                  {user.account_name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            {t('Invitation email')}
            <input
              className="employee-input block w-full"
              type="email"
              autoComplete="off"
              maxLength={254}
              value={email}
              onChange={(event) => edit(event.target.value)}
              disabled={!employee}
            />
          </label>
          {email && !emailAddress(email) && <small>{t('Enter one work email address.')}</small>}
        </fieldset>
      )}
      {problem && (
        <p className="settings-notice" role="alert">
          {t(problem)}
        </p>
      )}
      <div className="settings-form-actions flex-wrap">
        {!profile?.can_invite && !reading && (
          <button type="button" className="settings-button" onClick={refresh}>
            {t('Refresh delivery')}
          </button>
        )}
        <button type="button" className="settings-button" onClick={close}>
          {t('Close invitation')}
        </button>
        {review ? (
          <>
            {!retry && (
              <button
                type="button"
                className="settings-button"
                onClick={() => {
                  setReview(undefined);
                  clear();
                }}
              >
                {t('Edit invitation')}
              </button>
            )}
            <button
              type="button"
              className="settings-button workspace-primary"
              disabled={
                !profile?.can_invite || !employee || employee.revision !== review.employee.revision
              }
              onClick={() => void queue(retry ?? review)}
            >
              {saving
                ? t('Checking request…')
                : retry
                  ? t('Retry original invitation')
                  : t('Queue email invitation')}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="settings-button workspace-primary"
            disabled={!profile?.can_invite || !employee || !emailAddress(email)}
            onClick={() => {
              if (employee) setReview({ action: 'invite', employee, email });
            }}
          >
            {t('Review invitation')}
          </button>
        )}
      </div>
    </fieldset>
  );
}

export function InviteUsers(props: Props) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  return open ? (
    <AccessDesk
      key={props.context.instance_id + '/' + props.context.actor_sid}
      context={props.context}
      close={() => setOpen(false)}
      existing={
        props.users.some(
          (u) =>
            u.sid === props.context.actor_sid &&
            u.enabled &&
            !u.removed &&
            u.role === 'Administrator',
        ) ? (
          <Invitation {...props} close={() => setOpen(false)} />
        ) : null
      }
    />
  ) : (
    <button type="button" className="settings-button mb-3" onClick={() => setOpen(true)}>
      {t('Invite by email')}
    </button>
  );
}
