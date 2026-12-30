import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useId, useState } from 'react';
import { Check } from 'lucide-react';
import { placementPreview, type Progress } from './kanbanProgress';
import type { Signal } from './kanbanClient';

export function PlacementBalance({ progress }: { progress: Progress }) {
  const t = useUiText();
  const { placed, requested, remaining, unit } = progress;
  const summary = formatUi(t('{placed} of {requested} {unit} placed'), { placed, requested, unit });
  return (
    <div className="kb-balance lean-stack tight">
      <div className="lean-line">
        <b>
          {remaining === '0'
            ? t('Refill complete')
            : formatUi(t('{remaining} {unit} still needed'), { remaining, unit })}
        </b>
        <span>{summary}</span>
      </div>
      <progress
        aria-label={t('Bin placement')}
        aria-valuetext={summary}
        value={Number(placed)}
        max={Number(requested)}
      />
    </div>
  );
}

export function PlacementHistory({ refill }: { refill: Signal }) {
  const t = useUiText();
  if (
    !refill.stock_unit ||
    !refill.requested_quantity ||
    !refill.placed_total ||
    !refill.remaining_quantity
  )
    return <>—</>;
  return (
    <>
      {refill.placed_quantity && (
        <b>
          +{refill.placed_quantity} {refill.stock_unit}
        </b>
      )}
      <small>
        {refill.placed_total} {t('of')} {refill.requested_quantity} {refill.stock_unit}{' '}
        {t('placed')}
      </small>
      {refill.state !== 'refilled' && (
        <small>
          {refill.remaining_quantity} {refill.stock_unit}{' '}
          {refill.state === 'cancelled' ? t('unfilled at cancellation') : t('still needed')}
        </small>
      )}
    </>
  );
}

export function KanbanPlacement({
  progress,
  blocked,
  place,
  draft,
  staleEntryId,
}: {
  progress: Progress;
  blocked: boolean;
  place: (quantity?: string) => void;
  draft?: readonly [string, (value: string) => void];
  staleEntryId?: string;
}) {
  const t = useUiText();
  const local = useState('');
  const [amount, setAmount] = draft ?? local;
  const hint = useId();
  const fullHint = useId();
  const preview = placementPreview(progress, amount, t);
  const editing = amount.length > 0;
  const hasEntry = editing || !!staleEntryId;
  const invalid = editing && !preview.ok;
  return (
    <div className="kb-placement lean-stack tight">
      <form
        className="kb-put-away"
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked && preview.ok) place(preview.quantity);
        }}
      >
        <label>
          {t('Amount placed now (') + progress.unit + ')'}
          <input
            inputMode="decimal"
            autoComplete="off"
            disabled={blocked}
            value={amount}
            aria-describedby={hint}
            aria-invalid={invalid}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className={editing ? 'lean-primary' : undefined}
          disabled={blocked || !preview.ok}
        >
          {t('Record placement')}
        </button>
      </form>
      <small id={hint} aria-live="polite" className={invalid ? 'lean-alert' : undefined}>
        {!editing
          ? t('Enter only what you just put away.')
          : !preview.ok
            ? preview.message
            : preview.remaining === '0'
              ? t('This amount completes the refill.')
              : t('After placement ·') +
                ' ' +
                formatUi(t('{remaining} {unit} still needed'), {
                  remaining: preview.remaining,
                  unit: progress.unit,
                })}
      </small>
      <button
        type="button"
        aria-describedby={staleEntryId ?? fullHint}
        className={hasEntry ? undefined : 'lean-primary'}
        disabled={blocked || hasEntry}
        onClick={() => place()}
      >
        <Check size={17} />
        {t('Confirm bin refilled')}
      </button>
      <small id={fullHint} hidden={!!staleEntryId}>
        {editing
          ? t('Clear the amount to use the full refill button.')
          : t('Use this only if you put away all') +
            ' ' +
            progress.remaining +
            ' ' +
            progress.unit +
            '.'}
      </small>
    </div>
  );
}
