import { useUiText } from '../interfaceLanguage';
import type { useApprovalRoute } from './useApprovalRoute';
import { recommend } from './approval';

export function RouteHint({
  view,
  count,
  assigned,
  accept,
}: {
  view: ReturnType<typeof useApprovalRoute>;
  count: number;
  assigned: string[];
  accept: (signoffs: 1 | 2, approvers: string[]) => void;
}) {
  const t = useUiText();
  const { plan, waiting, problem, names } = view;
  if (waiting) return <small>{t('Checking approval rules…')}</small>;
  if (view.error)
    return (
      <div className="lean-actions">
        <small>
          {t('Could not preview approval rules. The service checks again when you save.')}
        </small>
        <button type="button" onClick={view.reload}>
          {t('Retry approval check')}
        </button>
      </div>
    );
  if (!plan) return problem ? <p className="lean-caution">{problem}</p> : null;
  const suggested = recommend(plan, assigned, count);
  const missing = !view.poolPreview && plan.required.some((id) => !assigned.includes(id));
  const alternatives = plan.pools ?? [];
  return (
    <div className="lean-stack tight" aria-label={t('Company approval rules')} role="group">
      <strong>
        {t('Approval rules')}
        {plan.rules.length ? ' · ' + plan.rules.join(', ') : ''}
      </strong>
      {!!plan.required.length && (
        <span>
          {t('Required reviewers ·')}{' '}
          {plan.required.map((id) => names.get(id) ?? t('Unavailable reviewer')).join(', ')}
        </span>
      )}
      {alternatives.map((group) => (
        <span key={group.name}>
          {group.name} {t('· One of')}{' '}
          {group.members.map((id) => names.get(id) ?? t('Unavailable supervisor')).join(', ')}
        </span>
      ))}
      {view.poolPreview && (
        <p className="lean-note">
          {count === 2 ? t('Two different reviewers must sign.') : t('One signature is needed.')}{' '}
          {t('Saving sends this draft for review to')}{' '}
          {plan.candidates?.map((id) => names.get(id) ?? t('Unavailable supervisor')).join(', ')}.{' '}
          {t('Choose who must sign below to limit the review to specific people.')}
        </p>
      )}
      {!!alternatives.length && assigned.length > 0 && !!plan.pool_preview && (
        <div className="lean-actions">
          <button type="button" onClick={() => accept(count === 2 ? 2 : 1, [])}>
            {t('Use alternate reviewers')}
          </button>
        </div>
      )}
      {plan.hold_unassigned && !problem && !assigned.length && !alternatives.length && !missing && (
        <p className="lean-caution">
          {t(
            'Saving without reviewers puts this draft on hold. Choose who must sign below to send it for review.',
          )}
        </p>
      )}
      {plan.independent && <span>{t('The author cannot approve this draft.')}</span>}
      {!!problem && <p className="lean-caution">{problem}</p>}
      {missing && suggested && !plan.unavailable.length ? (
        <div className="lean-actions">
          <button type="button" onClick={() => accept(suggested.signoffs, suggested.approvers)}>
            {t('Use required reviewers')}
          </button>
        </div>
      ) : missing && !suggested ? (
        <small>
          {t('Remove a conflicting reviewer or ask an administrator to adjust the rule.')}
        </small>
      ) : null}
      <div className="lean-actions">
        <button type="button" onClick={view.reload}>
          {t('Recheck rules')}
        </button>
      </div>
    </div>
  );
}
