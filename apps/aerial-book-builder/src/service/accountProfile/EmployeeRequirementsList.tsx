import { useUiText, type UiKey } from '../interfaceLanguage';

export function EmployeeRequirementsList({ id, reasons }: { id: string; reasons: UiKey[] }) {
  const t = useUiText();
  return (
    <div id={id} role="status" aria-atomic="true" className="text-sm">
      {reasons.length > 0 && (
        <div className="rounded border border-surface-3 p-3">
          <strong>{t('Before you continue')}</strong>
          <ul className="list-disc ps-5">
            {reasons.map((reason) => (
              <li key={reason}>{t(reason)}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
