import type { UserPermissions } from '../generated/types.gen';
import { grantLabel, requiresPurchasing } from '../userAccess';
import { useUiText } from '../interfaceLanguage';

type Key = keyof UserPermissions;
export function PermissionChecks({
  disabled,
  hidden,
  grants,
  setGrants,
  permissions,
}: {
  disabled?: boolean;
  hidden?: boolean;
  grants: UserPermissions;
  setGrants: (value: UserPermissions) => void;
  permissions: Key[];
}) {
  const t = useUiText();
  return (
    <fieldset className="space-y-2" disabled={disabled} hidden={hidden}>
      <legend className="mb-2 text-sm font-semibold">{t('Permissions')}</legend>
      {permissions.map((key) => (
        <label key={key} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={!!grants[key] && (!requiresPurchasing(key) || !!grants.purchasing)}
            disabled={requiresPurchasing(key) && !grants.purchasing}
            onChange={(e) =>
              setGrants({
                ...grants,
                [key]: e.target.checked,
                ...(key === 'purchasing' &&
                  !e.target.checked && {
                    ...(permissions.includes('prepare_purchases') && {
                      prepare_purchases: false,
                    }),
                    approve_purchases: false,
                    receive_purchases: false,
                  }),
              })
            }
          />
          {t(grantLabel(key, permissions))}
        </label>
      ))}
    </fieldset>
  );
}

export function ApprovalLimit({
  limited,
  amount,
  currency,
  validLimit,
  setLimited,
  setAmount,
  setCurrency,
}: {
  limited: boolean;
  amount: string;
  currency: string;
  validLimit: boolean;
  setLimited: (x: boolean) => void;
  setAmount: (x: string) => void;
  setCurrency: (x: string) => void;
}) {
  const t = useUiText();
  return (
    <fieldset className="space-y-2">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={limited} onChange={(e) => setLimited(e.target.checked)} />
        {t('Limit purchase approvals')}
      </label>
      {limited && (
        <>
          <div className="flex flex-wrap gap-3">
            <label className="block text-sm flex-1">
              {t('Maximum approval')}
              <input
                className="employee-input block w-full"
                required
                inputMode="decimal"
                value={amount}
                maxLength={17}
                placeholder="e.g. 10000.00"
                onChange={(e) => setAmount(e.target.value.trim())}
              />
            </label>
            <label className="block text-sm">
              {t('Approval currency')}
              <input
                className="employee-input block w-full"
                required
                maxLength={3}
                size={3}
                value={currency}
                onChange={(e) => setCurrency(e.target.value.trim().toUpperCase())}
              />
            </label>
          </div>
          <p className="text-sm text-steel">
            {t(
              'Applies to each order and the full value of each blanket agreement, including freight and tax. Unknown totals and other currencies require another approver.',
            )}
          </p>
          {!validLimit && amount && (
            <p className="text-sm" role="status">
              {t(
                'Enter a positive amount with up to two decimal places and a three-letter currency code.',
              )}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}
