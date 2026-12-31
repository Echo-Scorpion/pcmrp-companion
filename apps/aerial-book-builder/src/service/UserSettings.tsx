import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, UserPlus } from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import { listServiceUsers, saveServiceUser } from './client';
import { useSessionWork, useWorkConfirmation } from './sessionWork';
import { createManagedEmployee, resetEmployeePassword } from './generated/sdk.gen';
import type {
  PurchaseLimit,
  ServiceContext,
  ServiceUser,
  UserPermissions,
} from './generated/types.gen';
import {
  grantLabel,
  granted,
  isQualifiedAccount,
  permissionLabels,
  requiresPurchasing,
} from './userAccess';
import { AccessPreview } from './AccessPreview';
import { WindowsAccountPicker } from './WindowsAccountPicker';
import { EmployeeRequirementsList } from './accountProfile/EmployeeRequirementsList';
import { employeeRequirements } from './accountProfile/employeeRequirements';
import { InviteUsers } from './accountProfile/InviteUsers';
import { PermissionChecks, ApprovalLimit } from './accountProfile/PermissionChecks';
import { useUiText } from './interfaceLanguage';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const permissionKeys = Object.keys(permissionLabels) as (keyof UserPermissions)[];
function signInName(user: ServiceUser) {
  return user.account_kind === 'managed'
    ? user.account_name.replace(/^Companion\\/i, '')
    : user.account_name;
}
const purchasePermission = (key: keyof UserPermissions) =>
  key === 'purchasing' || requiresPurchasing(key);

const defaultPermissions: UserPermissions = {
  assign_part_types: false,
  manage_part_types: false,
  manage_users: false,
  submit_suggestions: false,
  edit_bom_drafts: false,
  release_boms: false,
};
const reasons = {
  duplicate_username:
    'This username is already in use. Choose another username or edit the existing employee.',
  stale_user:
    'Another change was saved for this employee. Review the current access before saving again.',
  unknown_account:
    'The server could not find this Windows user. Check the name and the domain or server.',
  protected_user: 'This account is protected. Choose a different employee.',
  changed_command:
    'This request conflicts with an earlier save. Review the current access and try again.',
};

export function UserSettings({
  context,
  active,
  onAccessChanged,
  supportsSuggestions,
  supportsBomDrafts,
  supportsBomRelease,
  supportsEmployeeAccounts = false,
  supportsPurchasing = false,
  supportsPurchasePreparation = false,
  supportsPurchaseLimits = false,
}: {
  context: ServiceContext;
  active: boolean;
  onAccessChanged: () => Promise<void>;
  supportsSuggestions: boolean;
  supportsBomDrafts: boolean;
  supportsBomRelease: boolean;
  supportsEmployeeAccounts?: boolean;
  supportsPurchasing?: boolean;
  supportsPurchasePreparation?: boolean;
  supportsPurchaseLimits?: boolean;
}) {
  const t = useUiText();
  const { instance_id, actor_sid } = context;
  const permissions = permissionKeys.filter(
    (key) =>
      (!purchasePermission(key) || supportsPurchasing) &&
      (key !== 'prepare_purchases' || supportsPurchasePreparation) &&
      (key !== 'submit_suggestions' || supportsSuggestions) &&
      (key !== 'edit_bom_drafts' || supportsBomDrafts) &&
      (key !== 'release_boms' || supportsBomRelease),
  );
  const [users, setUsers] = useState<ServiceUser[] | null>(null);
  // undefined shows the list; null starts an employee with no delegated permissions.
  const [selected, select] = useState<ServiceUser | null | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const confirmed = useWorkConfirmation();
  const liveRequest = useRef<AbortController | null>(null);
  const saveRequest = useRef<AbortController | null>(null);

  const read = useCallback(async () => {
    liveRequest.current?.abort();
    const controller = new AbortController();
    liveRequest.current = controller;
    setLoading(true);
    try {
      const reply = await listServiceUsers({
        headers,
        body: {
          ...(supportsEmployeeAccounts && { include_managed_details: true }),
          ...(supportsPurchasing && { include_purchasing: true }),
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;
      if (reply.response?.status === 403 || reply.response?.status === 401) {
        setUsers(null);
        select(undefined);
        await onAccessChanged();
        throw new Error('User management is unavailable for this sign-in.');
      }
      const data = reply.data;
      if (
        reply.response?.status !== 200 ||
        data?.contract !== 'companion-v1' ||
        !sameContext(data.context, { instance_id, actor_sid }) ||
        !Array.isArray(data.users)
      ) {
        throw new Error('Could not load users. Check the service connection and try again.');
      }
      setUsers(data.users);
      return data.users;
    } catch (e) {
      if (!controller.signal.aborted) {
        setUsers(null);
        setError(e instanceof Error ? e.message : 'Could not load users.');
      }
      return null;
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [instance_id, actor_sid, onAccessChanged, supportsEmployeeAccounts, supportsPurchasing]);

  useEffect(() => {
    void read();
    return () => {
      liveRequest.current?.abort();
      saveRequest.current?.abort();
    };
  }, [read]);

  function open(user: ServiceUser | null | undefined) {
    setNotice('');
    setError('');
    select(user);
  }

  const onDirectoryAccessLost = useCallback(() => {
    setUsers(null);
    select(undefined);
    setError('User management is unavailable for this sign-in.');
    void onAccessChanged();
  }, [onAccessChanged]);

  async function save(
    account: string,
    enabled: boolean,
    grants: UserPermissions,
    selectedSid?: string,
    employee?: { displayName: string; temporaryPassword: string } | { temporaryPassword: string },
    purchaseLimit?: PurchaseLimit | null,
  ) {
    if (saveRequest.current || selected === undefined) return;
    const controller = new AbortController();
    saveRequest.current = controller;
    setSaving(true);
    setNotice('');
    setError('');
    let outcomeKnown = false;
    try {
      const options = {
        headers: { ...headers, 'X-PCMRP-Command-Id': crypto.randomUUID() },
        signal: controller.signal,
      };
      const reply =
        employee && !selected && 'displayName' in employee
          ? await createManagedEmployee({
              ...options,
              body: {
                expected_context: context,
                username: account.trim(),
                display_name: employee.displayName.trim(),
                temporary_password: employee.temporaryPassword,
                permissions: grants,
                purchase_limit: purchaseLimit,
              },
            })
          : employee && selected
            ? await resetEmployeePassword({
                ...options,
                body: {
                  expected_context: context,
                  expected_sid: selected.sid,
                  expected_revision: selected.revision,
                  temporary_password: employee.temporaryPassword,
                },
              })
            : await saveServiceUser({
                ...options,
                body: {
                  expected_context: context,
                  account_name: account.trim(),
                  selected_sid: selected ? undefined : selectedSid,
                  expected_sid: selected?.sid ?? null,
                  expected_revision: selected?.revision ?? null,
                  enabled,
                  purchase_limit: purchaseLimit,
                  permissions: {
                    ...grants,
                    submit_suggestions: supportsSuggestions ? grants.submit_suggestions : undefined,
                    release_boms: supportsBomRelease ? grants.release_boms : undefined,
                    edit_bom_drafts: supportsBomDrafts ? grants.edit_bom_drafts : undefined,
                  },
                },
              });
      if (controller.signal.aborted) return;
      if (reply.response?.status === 403 || reply.response?.status === 401) {
        outcomeKnown = true;
        await onAccessChanged();
        throw new Error('Your permission to manage this account is unavailable.');
      }
      const result = reply.data ?? reply.error;
      if (
        !result ||
        typeof result !== 'object' ||
        !('context' in result) ||
        !('status' in result) ||
        result.contract !== 'companion-v1' ||
        !sameContext(result.context, context)
      ) {
        throw new Error(
          'The save could not be confirmed. Review the current access before trying again.',
        );
      }
      if (reply.response?.status === 200 && result.status === 'applied') {
        outcomeKnown = true;
        confirmed?.('users');
        select(undefined);
        const latest = await read();
        if (!controller.signal.aborted && latest)
          setNotice(
            employee
              ? selected
                ? 'Temporary password issued. The employee can now choose a new password.'
                : 'Employee created. Give them their username and temporary password to use after running Setup.exe.'
              : 'User access saved.',
          );
        return;
      }
      if (reply.response?.status === 409 && result.status in reasons) {
        outcomeKnown = true;
        if (result.status === 'stale_user') {
          const latest = await read();
          if (!controller.signal.aborted && latest) select(undefined);
        }
        throw new Error(
          result.status === 'stale_user' && !selected
            ? 'The Windows account or its access changed. Review the user list and choose the employee again.'
            : reasons[result.status as keyof typeof reasons],
        );
      }
      throw new Error(
        'The save could not be confirmed. Review the current access before trying again.',
      );
    } catch (e) {
      if (controller.signal.aborted) return;
      if (!outcomeKnown) {
        // A lost reply can follow a commit. Fetch authoritative rows before another save.
        select(undefined);
        const latest = await read();
        if (!controller.signal.aborted && latest)
          setError(
            'The save could not be confirmed. Review the current access shown here before saving again.',
          );
      } else setError(e instanceof Error ? e.message : 'Could not confirm the change.');
    } finally {
      if (!controller.signal.aborted) {
        saveRequest.current = null;
        setSaving(false);
      }
    }
  }
  return (
    <section className="settings-types" aria-labelledby="settings-users-title">
      <div className="settings-title">
        <div>
          <h2 id="settings-users-title">Users</h2>
          <p>Choose who can use Companion and which changes each person can make.</p>
        </div>
        {selected === undefined && users && (
          <button className="settings-button workspace-primary" onClick={() => open(null)}>
            <UserPlus size={16} aria-hidden="true" /> Add employee
          </button>
        )}
      </div>
      {error && (
        <p className="settings-notice" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="mb-3 text-sm text-success" role="status">
          {notice}
        </p>
      )}
      {loading && <p role="status">Loading users…</p>}
      {active && selected === undefined && users && <InviteUsers context={context} users={users} />}
      {!users && !loading && (
        <button
          className="settings-button"
          onClick={() => {
            setError('');
            void read();
          }}
        >
          Retry loading users
        </button>
      )}
      {users && selected === undefined && (
        <div className="settings-table-wrap">
          <table className="workspace-data settings-table">
            <thead>
              <tr>
                <th scope="col">Employee account</th>
                <th scope="col">Access</th>
                {permissions.map((key) => (
                  <th key={key} scope="col">
                    {t(grantLabel(key, permissions))}
                  </th>
                ))}
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.sid}>
                  <th scope="row">
                    {user.display_name || signInName(user) || user.sid}
                    {user.display_name && <small> {signInName(user)}</small>}
                    {user.sid === actor_sid && <small> Your account</small>}
                  </th>
                  <td>
                    {user.removed
                      ? 'Removed'
                      : !user.enabled
                        ? 'Disabled'
                        : user.role === 'Administrator'
                          ? 'Administrator'
                          : 'Employee'}
                  </td>
                  {permissions.map((key) => (
                    <td key={key}>
                      {user.enabled &&
                      (user.role === 'Administrator' || granted(user.permissions, key)) ? (
                        <>
                          <Check aria-hidden="true" size={15} />
                          <span className="sr-only">Yes</span>
                          {key === 'approve_purchases' && user.purchase_limit && (
                            <span className="block text-xs tabular-nums">
                              {user.purchase_limit.amount} {user.purchase_limit.currency}
                            </span>
                          )}
                        </>
                      ) : (
                        <span aria-label="No">—</span>
                      )}
                    </td>
                  ))}
                  <td>
                    {!user.removed && user.sid !== actor_sid && user.role !== 'Administrator' && (
                      <button
                        className="settings-edit"
                        aria-label={`Edit access for ${signInName(user) || user.sid}`}
                        onClick={() => open(user)}
                      >
                        Edit <ChevronRight size={15} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {users && selected !== undefined && (
        <UserForm
          active={active}
          key={selected?.sid ?? 'new'}
          user={selected}
          supportsEmployeeAccounts={supportsEmployeeAccounts}
          supportsPurchaseLimits={supportsPurchaseLimits}
          directoryContext={supportsSuggestions ? context : null}
          onDirectoryAccessLost={onDirectoryAccessLost}
          permissions={permissions}
          busy={saving || loading}
          onCancel={() => open(undefined)}
          onSave={save}
        />
      )}
    </section>
  );
}

function UserForm({
  user,
  active,
  supportsEmployeeAccounts,
  supportsPurchaseLimits,
  directoryContext,
  onDirectoryAccessLost,
  permissions,
  busy,
  onSave,
  onCancel,
}: {
  user: ServiceUser | null;
  active: boolean;
  supportsEmployeeAccounts: boolean;
  supportsPurchaseLimits: boolean;
  directoryContext: ServiceContext | null;
  onDirectoryAccessLost: () => void;
  permissions: (keyof UserPermissions)[];
  busy: boolean;
  onCancel: () => void;
  onSave: (
    name: string,
    enabled: boolean,
    permissions: UserPermissions,
    selectedSid?: string,
    employee?: { displayName: string; temporaryPassword: string } | { temporaryPassword: string },
    purchaseLimit?: PurchaseLimit | null,
  ) => Promise<void>;
}) {
  const [account, setAccount] = useState(user?.account_name ?? '');
  const [managed, setManaged] = useState(!user && supportsEmployeeAccounts);
  const [resetting, setResetting] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  useEffect(() => {
    // Keep non-sensitive access edits available, never a hidden temporary credential.
    if (!active) {
      setTemporaryPassword('');
      setShowPassword(false);
    }
  }, [active]);
  const [selectedSid, setSelectedSid] = useState<string>();
  const [enabled, setEnabled] = useState(user?.enabled ?? true);
  const [grants, setGrants] = useState<UserPermissions>({
    ...defaultPermissions,
    ...(permissions.includes('purchasing') && {
      purchasing: true,
      ...(permissions.includes('prepare_purchases') && { prepare_purchases: true }),
      approve_purchases: true,
      receive_purchases: true,
    }),
    ...user?.permissions,
  });
  const [limited, setLimited] = useState(!!user?.purchase_limit);
  const [amount, setAmount] = useState(user?.purchase_limit?.amount ?? '');
  const [currency, setCurrency] = useState(user?.purchase_limit?.currency ?? 'USD');
  const offerLimit =
    supportsPurchaseLimits &&
    !resetting &&
    enabled &&
    grants.purchasing &&
    grants.approve_purchases;
  const changeLimit =
    offerLimit &&
    (limited !== !!user?.purchase_limit ||
      (limited &&
        (currency !== user?.purchase_limit?.currency || amount !== user?.purchase_limit?.amount)));
  const validLimit =
    !offerLimit ||
    !limited ||
    (/^[A-Z]{3}$/u.test(currency) &&
      /^(0|[1-9][0-9]{0,13})(\.[0-9]{1,2})?$/u.test(amount) &&
      /[1-9]/u.test(amount));
  const requirementsId = useId();
  const requirements = employeeRequirements({
    ...(managed && { name: displayName, username: account }),
    ...((managed || resetting) && { temporaryLength: Array.from(temporaryPassword).length }),
    ...(!user && !managed && { windows: isQualifiedAccount(account) }),
    validLimit,
  });
  const changed =
    user && !resetting
      ? changeLimit ||
        enabled !== user.enabled ||
        permissions.some((key) => grants[key] !== user.permissions[key])
      : requirements.length === 0;
  const edited =
    changed ||
    resetting ||
    (!user && (!!account.trim() || !!displayName.trim() || !!temporaryPassword));
  useSessionWork('users', busy && edited ? 'pending' : edited ? 'draft' : null);
  return (
    <div className="settings-type-detail">
      <button disabled={busy} className="settings-back" onClick={onCancel}>
        <ArrowLeft size={15} /> All users
      </button>
      <h3 className="mb-3 text-base font-semibold">{user ? 'Edit access' : 'Add employee'}</h3>
      <form
        className="settings-type-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !busy && validLimit)
            void onSave(
              account,
              enabled,
              grants,
              selectedSid,
              resetting
                ? { temporaryPassword }
                : managed
                  ? { displayName, temporaryPassword }
                  : undefined,
              changeLimit ? (limited ? { amount, currency } : null) : undefined,
            );
        }}
      >
        <fieldset disabled={busy} className="space-y-4">
          {!user && supportsEmployeeAccounts && (
            <label className="block text-sm">
              Sign-in method
              <select
                className="employee-input block w-full"
                value={managed ? 'companion' : 'windows'}
                onChange={(e) => {
                  setManaged(e.target.value === 'companion');
                  setAccount('');
                  setSelectedSid(undefined);
                  setTemporaryPassword('');
                  setShowPassword(false);
                }}
              >
                <option value="companion">Companion username and password</option>
                <option value="windows">Link an existing Windows account</option>
              </select>
            </label>
          )}
          {managed ? (
            <>
              <label className="block text-sm">
                Employee name
                <input
                  className="employee-input block w-full"
                  autoFocus
                  required
                  maxLength={128}
                  autoComplete="off"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </label>
              <label className="block text-sm">
                Companion username
                <input
                  className="employee-input block w-full"
                  required
                  maxLength={64}
                  autoComplete="off"
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                />
              </label>
            </>
          ) : !user && directoryContext ? (
            <WindowsAccountPicker
              account={account}
              selected={!!selectedSid}
              context={directoryContext}
              onAccessLost={onDirectoryAccessLost}
              onChange={(name, sid) => {
                setAccount(name);
                setSelectedSid(sid);
              }}
            />
          ) : (
            <label className="block text-sm">
              {user?.account_kind === 'managed' ? 'Companion account' : 'Windows account'}
              <input
                className="mt-1 block w-full rounded border border-surface-3 bg-rivet p-2 text-lift"
                value={user ? signInName(user) : account}
                onChange={(e) => setAccount(e.target.value)}
                required
                pattern={user ? undefined : String.raw`[^\\]+\\[^\\]+`}
                title={
                  user
                    ? undefined
                    : 'Enter the domain or server name, a backslash, and the Windows username.'
                }
                maxLength={256}
                autoFocus={!user}
                readOnly={!!user}
                placeholder="SERVER\name"
                autoComplete="off"
                aria-describedby={user ? undefined : 'account-help'}
              />
            </label>
          )}
          {!user && !managed && !directoryContext && (
            <p className="text-sm text-steel" id="account-help">
              Enter the domain or server name followed by a backslash and the employee’s Windows
              username.
            </p>
          )}
          {user?.account_kind === 'managed' && (
            <button
              className="settings-button"
              type="button"
              onClick={() => {
                setResetting(!resetting);
                setTemporaryPassword('');
                setShowPassword(false);
              }}
            >
              {resetting ? 'Cancel password reset' : 'Issue a temporary password'}
            </button>
          )}
          {(managed || resetting) && (
            <>
              <label className="block text-sm">
                Temporary password
                <input
                  className="employee-input block w-full"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  minLength={15}
                  maxLength={128}
                  required
                  value={temporaryPassword}
                  onChange={(e) => setTemporaryPassword(e.target.value)}
                />
              </label>
              <div className="flex gap-2">
                <button
                  className="settings-button"
                  type="button"
                  onClick={() => {
                    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
                    setTemporaryPassword(
                      Array.from(
                        crypto.getRandomValues(new Uint8Array(20)),
                        (byte) => alphabet[byte % alphabet.length],
                      ).join(''),
                    );
                    setShowPassword(true);
                  }}
                >
                  Generate password
                </button>
                <button
                  className="settings-button"
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? 'Hide' : 'Show'} password
                </button>
              </div>
              <p className="text-sm text-steel">
                Give this password to the employee. It expires in 24 hours. They will choose their
                own when they sign in.
              </p>
            </>
          )}
          {user && !resetting && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />{' '}
              Allow this employee to use Companion
            </label>
          )}
          <PermissionChecks
            disabled={!enabled || resetting}
            hidden={resetting}
            grants={grants}
            setGrants={setGrants}
            permissions={permissions}
          />
          {offerLimit && (
            <ApprovalLimit
              {...{ limited, setLimited, amount, setAmount, currency, setCurrency, validLimit }}
            />
          )}
        </fieldset>
        {!resetting && (
          <AccessPreview
            current={user}
            proposed={{
              role: 'Operator',
              enabled,
              permissions: grants,
              purchase_limit: limited ? { amount, currency } : null,
            }}
            permissions={permissions}
            showLimits={supportsPurchaseLimits}
            validLimit={validLimit}
          />
        )}
        <EmployeeRequirementsList id={requirementsId} reasons={requirements} />
        <div className="settings-form-actions">
          <button type="button" className="settings-button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button
            className="settings-button workspace-primary"
            aria-describedby={requirements.length ? requirementsId : undefined}
            disabled={busy || !changed || !validLimit}
          >
            {busy
              ? 'Saving…'
              : resetting
                ? 'Reset password'
                : managed
                  ? 'Create employee'
                  : 'Save access'}
          </button>
        </div>
      </form>
    </div>
  );
}
