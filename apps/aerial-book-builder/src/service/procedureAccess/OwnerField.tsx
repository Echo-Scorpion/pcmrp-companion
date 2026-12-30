import { useState } from 'react';
import type { ProcedureResponse, SopOwnerChange, SopPerson } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanLoading } from '../LeanShared';
import { readerLabels } from './rules';

type Choice = {
  value?: SopOwnerChange | null;
  choose: (value: SopOwnerChange | null) => void;
};

export function OwnerField({
  value,
  choose,
  names,
  current,
}: Choice & { names: Map<string, string>; current?: SopPerson | null }) {
  const t = useUiText();
  return (
    <div className="lean-stack tight">
      <label>
        {t('Accountable owner')}
        <select
          value={value ? (value.sid ?? 'clear') : ''}
          onChange={(e) => {
            const next = e.target.value;
            choose(next ? { sid: next === 'clear' ? null : next } : null);
          }}
        >
          <option value="">
            {t('Keep current owner')}
            {current ? ' · ' + (current.name || current.sid) : ''}
          </option>
          <option value="clear">{t('Clear owner')}</option>
          {!!value?.sid && !names.has(value.sid) && (
            <option value={value.sid} disabled>
              {t('Unavailable supervisor')}
            </option>
          )}
          {Array.from(names, ([sid, name]) => (
            <option key={sid} value={sid}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <small>
        {t(
          'The owner receives review reminders when enabled. Ownership grants no access or signature.',
        )}
      </small>
    </div>
  );
}

export function BatchOwner({ owner, value, choose }: Choice & { owner: LeanOwner }) {
  const t = useUiText();
  const [open, show] = useState(!!value);
  const roster = useLeanData(owner, lean.sopReviewers, {}, open && owner.supervise);
  if (!open)
    return (
      <div>
        <button type="button" onClick={() => show(true)}>
          {t('Change accountable owner')}
        </button>
      </div>
    );
  if (!roster.data) return <LeanLoading {...roster} />;
  return (
    <>
      <OwnerField value={value} choose={choose} names={readerLabels(roster.data.people)} />
      <small>
        {t('Only eligible procedures will change. Check each owner and site in the preview.')}
      </small>
    </>
  );
}

export function OwnerReview({ detail }: { detail: ProcedureResponse }) {
  const t = useUiText();
  const { accountable_owner: person, owner_action: action } = detail;
  if (!action) return null;
  return (
    <div className="lean-stack tight">
      <b>
        {t('Accountable owner')} · {person ? person.name || person.sid : t('No assigned owner')}
      </b>
      <span>
        {action === 'set'
          ? t('Assigned on this revision')
          : action === 'clear'
            ? t('Removed on this revision')
            : t('Kept from the previous revision')}
      </span>
    </div>
  );
}
