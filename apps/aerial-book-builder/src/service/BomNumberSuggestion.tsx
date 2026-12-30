import { useState } from 'react';
import type { BomNumberOffer, NumberRuleResult, OfferBomNumber } from './generated/types.gen';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { submitBomCommand, useBomOperation, type Authority } from './bomWorkflowShared';

type Scope = Omit<OfferBomNumber, 'action' | 'rule_reference'>;
export type NumberSelection = BomNumberOffer & Scope;

export default function BomNumberSuggestion({
  authority,
  scope,
  disabled,
  accepted,
  onSelect,
}: {
  authority: Authority;
  scope: Scope;
  disabled: boolean;
  accepted: NumberSelection | null;
  onSelect: (value: NumberSelection | null) => void;
}) {
  const { busy, error, run } = useBomOperation();
  const [policy, setPolicy] = useState<NumberRuleResult | null>(null);
  const [pending, setPending] = useState<BomNumberOffer | null>(null);
  const offer = accepted ?? pending;
  const reference = policy?.reference;
  const needsLine = scope.origin_role === 'variant' && !scope.origin_line_id;

  function inspect() {
    void run(
      (signal) =>
        readBomWorkspace(
          authority,
          { action: 'number_rule', origin_role: scope.origin_role },
          signal,
        ),
      setPolicy,
    );
  }

  function reserve(rule: string) {
    void run(async (signal) => {
      const result = await submitBomCommand(
        authority,
        { action: 'offer_number', rule_reference: rule, ...scope },
        signal,
      );
      const value = result.number_offer;
      if (
        result.status !== 'reserved' ||
        !value?.offer_id ||
        value.rule_reference !== rule ||
        value.part_number !== result.parents[0] ||
        !Number.isFinite(Date.parse(value.expires_at))
      )
        throw new Error('The service could not confirm the reservation.');
      return value;
    }, setPending);
  }

  return (
    <div>
      {!offer && !policy && (
        <button type="button" disabled={busy || disabled} onClick={inspect}>
          View numbering policy
        </button>
      )}
      {!offer && policy && (
        <>
          <p role="status">
            {reference
              ? `Approved rule ${reference} holds a suggestion for ${policy.reservation_seconds} seconds.`
              : 'Manual entry only. No numbering rule is approved for this request.'}
          </p>
          {reference && (
            <>
              {needsLine && <p>Select a branch in the current assembly first.</p>}
              <button
                type="button"
                disabled={busy || disabled || needsLine}
                onClick={() => reserve(reference)}
              >
                Reserve a suggestion
              </button>
            </>
          )}
        </>
      )}
      {offer && (
        <>
          <p role="status">
            {accepted ? 'Selected' : 'Suggested'} <strong>{offer.part_number}</strong> under{' '}
            {offer.rule_reference}. The reservation expires{' '}
            <time dateTime={offer.expires_at}>{new Date(offer.expires_at).toLocaleString()}</time>.
            Submit the request before then or enter a different number.
          </p>
          {!accepted && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setPending(null);
                onSelect({ ...scope, ...offer });
              }}
            >
              Use {offer.part_number}
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setPending(null);
              if (accepted) onSelect(null);
            }}
          >
            Use manual entry
          </button>
        </>
      )}
      {busy && <p role="status">Checking with the shared service…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
