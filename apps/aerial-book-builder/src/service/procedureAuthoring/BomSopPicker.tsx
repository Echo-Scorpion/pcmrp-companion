import { useState } from 'react';
import type { ProcedureSummary } from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LookupDialog } from '../LookupDialog';
import { ChoicePages, ChoiceSearch } from './FindChoice';
import { matchingInstructions } from './choices';

type Props = {
  owner: LeanOwner;
  parts: string[];
  operation: string;
  pick: (row: ProcedureSummary) => void;
  close: () => void;
};

export default function BomSopPicker({ owner, parts, operation, pick, close }: Props) {
  const [query, change] = useState({ search: '', offset: 0 });
  const result = useLeanData(owner, lean.procedures, { ...query, show: 'approved' });
  const choices = matchingInstructions(result.data?.items ?? [], parts, operation);
  return (
    <LookupDialog title="Choose an approved SOP" onClose={close}>
      <ChoiceSearch
        label="Procedure ID, title, part or station"
        initial=""
        search={(search) => change({ search, offset: 0 })}
      >
        <p>
          Showing current approvals for {parts.join(' / ')}
          {operation.trim() && ' · ' + operation} and procedures with no conflicting part or
          operation. Confirm the station before saving.
        </p>
        {result.error ? (
          <p role="alert">
            {result.error}{' '}
            <button type="button" onClick={result.reload}>
              Retry
            </button>
          </p>
        ) : !result.data ? (
          <p role="status">Searching Procedures…</p>
        ) : (
          choices.length === 0 && (
            <p role="status">No matching approvals on this page. Try another search or page.</p>
          )
        )}
        <div className="sop-choice-list">
          {choices.map((row) => (
            <button
              key={row.procedure_id}
              type="button"
              onClick={() => {
                if (owner.valid()) pick(row);
                else owner.lost();
              }}
            >
              <strong>
                {row.procedure_id} · Rev {row.revision} · {row.title}
              </strong>
              <span>
                {[row.station, row.operation, row.part_number].filter(Boolean).join(' · ')}
              </span>
            </button>
          ))}
        </div>
        <ChoicePages
          offset={query.offset}
          next={result.data?.next_offset}
          change={(offset) => change({ ...query, offset })}
        />
      </ChoiceSearch>
    </LookupDialog>
  );
}
