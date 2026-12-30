import { useUiText } from '../interfaceLanguage';
import { useId } from 'react';
import type { Action } from './useModel';

export function ModelAction({
  action,
  label,
  detail,
}: {
  action: Action;
  label: string;
  detail: string;
}) {
  const t = useUiText();
  const id = useId();
  return (
    <div className="lean-stack tight">
      <div className="lean-actions">
        <button
          type="button"
          aria-describedby={id}
          disabled={!!action.reason || action.busy}
          onClick={action.run}
        >
          {label}
        </button>
        {action.busy && (
          <button type="button" onClick={action.reset}>
            {t('Cancel generation')}
          </button>
        )}
      </div>
      <small id={id} role="status">
        {action.busy ? t('Preparing a draft on this device…') : action.reason || detail}
      </small>
      {action.error && (
        <p className="lean-problem" role="alert">
          {action.error}
        </p>
      )}
    </div>
  );
}
