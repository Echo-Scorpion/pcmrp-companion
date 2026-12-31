import { useId, useState, type FormEvent } from 'react';
import { Mail } from 'lucide-react';
import type { UserPermissions, WorkRequest } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { permissionLabels } from '../userAccess';
import { useSessionWork } from '../sessionWork';
import { permittedSelection, suggestedUsername } from './entry';
import { emailAddress } from './profile';
import { EmployeeRequirementsList } from './EmployeeRequirementsList';
import { employeeRequirements } from './employeeRequirements';
import { ApprovalLimit, PermissionChecks } from './PermissionChecks';
import type { Decision } from './useAccessDesk';
import { ProcedureGrant } from './ProcedureGrant';
import type { WorkProcedureOption, WorkProcedureAccess } from '../generated/types.gen';

const permissions = Object.keys(permissionLabels) as (keyof UserPermissions)[];
const initial: Required<UserPermissions> = {
  assign_part_types: false,
  manage_part_types: false,
  manage_users: false,
  submit_suggestions: false,
  edit_bom_drafts: false,
  release_boms: false,
  purchasing: false,
  prepare_purchases: false,
  approve_purchases: false,
  receive_purchases: false,
};

export function InviteEmployee({
  request,
  domains,
  options,
  onSend,
  cancel,
}: {
  request?: WorkRequest;
  domains: string[];
  options: WorkProcedureOption[];
  onSend: (command: Decision) => void;
  cancel: () => void;
}) {
  const t = useUiText();
  const [email, change] = useState(request?.email ?? '');
  const [name, rename] = useState(request?.display_name ?? '');
  const [chosen, choose] = useState<string>();
  const [review, confirm] = useState(false);
  const [scope, setScope] = useState<WorkProcedureAccess>();
  const [grants, setGrants] = useState<UserPermissions>(initial);
  const [limited, setLimited] = useState(false);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('USD');
  const username = chosen ?? suggestedUsername(email);
  const checkLimit = !!grants.purchasing && !!grants.approve_purchases;
  const activeLimit = checkLimit && limited;
  const validLimit =
    !activeLimit ||
    (/^[A-Z]{3}$/u.test(currency) &&
      /^(0|[1-9][0-9]{0,13})(\.[0-9]{1,2})?$/u.test(amount) &&
      /[1-9]/u.test(amount));
  const address = email.trim();
  const requirementsId = useId();
  const requirements = employeeRequirements({
    name,
    username,
    validLimit,
    selection: permittedSelection(options, scope),
    email: !emailAddress(address)
      ? 'invalid'
      : domains.includes(address.split('@')[1].toLowerCase())
        ? 'allowed'
        : 'domain',
  });
  const valid = requirements.length === 0;
  const extra = permissions.filter((key) => grants[key]);
  useSessionWork(
    'users',
    review || email || name || chosen || scope || extra.length ? 'draft' : null,
  );
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    if (!review) {
      confirm(true);
      return;
    }
    onSend({
      ...(request
        ? { action: 'approve', request_id: request.request_id }
        : { action: 'invite', email: address }),
      username: username.trim(),
      display_name: name.trim(),
      permissions: grants,
      ...(scope && { procedure_access: scope }),
      ...(activeLimit && { purchase_limit: { amount, currency } }),
    });
  }
  return (
    <form className="settings-type-form" onSubmit={submit}>
      <h3 className="text-base font-semibold">
        {t(review ? 'Review invitation' : request ? 'Review access' : 'Invite a new employee')}
      </h3>
      {review ? (
        <div className="space-y-2">
          <p className="break-words">
            <strong>
              <bdi>{name}</bdi>
            </strong>{' '}
            · <bdi>{address}</bdi>
          </p>
          <p>
            {t('Companion username')} · <bdi>{username}</bdi>
          </p>
          <ProcedureGrant options={options} value={scope} change={setScope} reviewing />
          {extra.length ? (
            <ul className="list-disc ps-6">
              {extra.map((key) => (
                <li key={key}>{t(permissionLabels[key])}</li>
              ))}
            </ul>
          ) : (
            !scope && <p>{t('No extra permissions')}</p>
          )}
          {activeLimit && (
            <p>
              {t('Maximum approval')} ·{' '}
              <bdi>
                {amount} {currency}
              </bdi>
            </p>
          )}
          {grants.manage_users && (
            <p className="text-warning">{t('The employee will be able to manage other users.')}</p>
          )}
          <p>{t('The employee has 24 hours to confirm their email and create a password.')}</p>
        </div>
      ) : (
        <>
          <label>
            {t('Work email')}
            <input
              className="employee-input"
              required
              maxLength={254}
              type="email"
              autoComplete="off"
              readOnly={!!request}
              value={email}
              onChange={(e) => change(e.target.value)}
            />
          </label>
          <p className="break-words text-sm text-steel">
            <bdi>{domains.map((d) => '@' + d).join(' · ')}</bdi>
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              {t('Employee name')}
              <input
                className="employee-input"
                autoComplete="off"
                required
                maxLength={128}
                value={name}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <label>
              {t('Companion username')}
              <input
                className="employee-input"
                dir="ltr"
                autoComplete="off"
                required
                maxLength={64}
                value={username}
                onChange={(e) => choose(e.target.value)}
              />
            </label>
          </div>
          <p>{t('New employees start with basic access. Choose any extra permissions below.')}</p>
          <ProcedureGrant options={options} value={scope} change={setScope} reviewing={false} />
          <PermissionChecks {...{ grants, setGrants, permissions }} />
          {checkLimit && (
            <ApprovalLimit
              {...{ limited, setLimited, amount, setAmount, currency, setCurrency, validLimit }}
            />
          )}
        </>
      )}
      <EmployeeRequirementsList id={requirementsId} reasons={requirements} />
      <div className="settings-form-actions flex-wrap">
        <button
          type="button"
          className="settings-button"
          onClick={() => (review ? confirm(false) : cancel())}
        >
          {t(review ? 'Edit invitation' : 'Cancel')}
        </button>
        <button
          className="settings-button workspace-primary"
          aria-describedby={valid ? undefined : requirementsId}
          disabled={!valid}
        >
          <Mail size={16} aria-hidden />
          {t(!review ? 'Review invitation' : request ? 'Approve and invite' : 'Send invitation')}
        </button>
      </div>
    </form>
  );
}
