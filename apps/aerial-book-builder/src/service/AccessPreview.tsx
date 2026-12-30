import type { ServiceUser, UserPermissions } from './generated/types.gen';
import { previewAccess } from './effectiveAccess';
import { permissionLabels } from './userAccess';

type Props = {
  current: ServiceUser | null;
  proposed: Pick<ServiceUser, 'enabled' | 'role' | 'permissions' | 'purchase_limit'>;
  permissions: (keyof UserPermissions)[];
  showLimits: boolean;
  validLimit: boolean;
};

export function AccessPreview({ current, proposed, permissions, showLimits, validLimit }: Props) {
  const rows = previewAccess(current, proposed, permissions, showLimits, validLimit);
  const changed = rows.filter((row) => row.change !== 'Unchanged');
  return (
    <section className="mt-4 space-y-2 text-sm" aria-label="Access preview">
      <h4 className="font-semibold">Effective access</h4>
      <p aria-live="polite" className="text-steel">
        {changed.length === 0
          ? 'No change to available actions.'
          : changed.length === 1
            ? 'One action affected.'
            : changed.length + ' actions affected.'}{' '}
        The service checks access again when you save.
      </p>
      {current?.enabled && current.permissions.purchasing && !proposed.permissions.purchasing && (
        <p className="settings-notice">
          Removing purchasing visibility also removes preparation, approval and receiving access.
        </p>
      )}
      <div className="settings-table-wrap" role="region" aria-label="Compare access" tabIndex={0}>
        <table className="workspace-data settings-table" aria-label="Effective access">
          <thead>
            <tr>
              <th scope="col">Action</th>
              <th scope="col">Current</th>
              <th scope="col">After save</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, before, after, change }) => (
              <tr key={key}>
                <th scope="row" className="whitespace-normal">
                  {key === 'sign_in'
                    ? 'Use Companion'
                    : key === 'purchasing' && !permissions.includes('prepare_purchases')
                      ? 'View prices, request quotes and prepare orders'
                      : permissionLabels[key]}
                </th>
                <td>{before}</td>
                <td>{after}</td>
                <td className={change === 'Unchanged' ? 'text-steel' : 'font-semibold'}>
                  {change}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
