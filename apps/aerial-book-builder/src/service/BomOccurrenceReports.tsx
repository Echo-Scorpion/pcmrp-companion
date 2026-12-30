import { OpenInstruction } from './CompanyWorkLinks';
import { useState } from 'react';
import type { BomBranchChoice, EngineeringBom, OperationSheet } from './generated/types.gen';
import { localDate, type Authority } from './bomWorkflowShared';
import { useBomReviewRead } from './useBomReviewRead';
import { operationSheetQuery, pathLabel } from './bomOccurrenceScope';
import { operationKey, operationLabel } from './bomOperationIdentity';
import { SubstituteEvidence } from './BomSubstituteDecisions';
import BomReportPreview from './BomReportPreview';
import './bomOccurrence.css';

type SheetProps = {
  authority: Authority;
  bom: EngineeringBom;
  choices: BomBranchChoice[];
  dirty: boolean;
};

export function BomOperationSheet(props: SheetProps) {
  const [open, setOpen] = useState(false);
  return (
    <details className="bor-review-block" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Operation instructions · traveler preview</summary>
      <p>
        Link a controlled document from Components → line details → Production. This preview does
        not release a job or change an existing packet.
      </p>
      {open &&
        (props.dirty ? (
          <p>Save edits before previewing the exact revision.</p>
        ) : (
          <LoadSheet {...props} />
        ))}
    </details>
  );
}

function LoadSheet({ authority, bom, choices }: SheetProps) {
  const [date, setDate] = useState(localDate);
  const { data, error, loading, refresh } = useBomReviewRead(
    authority,
    date ? operationSheetQuery(bom, choices, date) : null,
  );
  return (
    <div className="ea-work">
      <div className="ea-options">
        <label>
          Operation date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <button
          className="settings-button"
          type="button"
          disabled={loading || !date}
          onClick={refresh}
        >
          Refresh instructions
        </button>
      </div>
      {loading && <p role="status">Checking operation links…</p>}
      {error && <p role="alert">{error}</p>}
      {data && <Sheet data={data} date={date} parent={bom.parent_part_number} />}
    </div>
  );
}

function Sheet({ data, date, parent }: { data: OperationSheet; date: string; parent: string }) {
  const [operation, setOperation] = useState('');
  const names = new Map(
    data.rows.map((r) => [operationKey(r.instruction), operationLabel(r.instruction)]),
  );
  const selected = data.rows.filter((r) => operationKey(r.instruction) === operation);
  const route = selected[0]?.instruction.routing;
  const title = 'Operation instructions · Engineering preview';
  const purpose = route
    ? 'Matched to the retained job routing. Confirm the SOP and version before use. This preview does not change the release.'
    : 'Named preview only. Confirm the SOP, routing and release with Production before use.';
  const report = {
    metadata: [
      ['Engineering BOM', title],
      ['Parent', parent],
      ['Operation', route?.name ?? names.get(operation) ?? ''],
      ...(route
        ? [
            ['Released job', route.job_id],
            ['Routing revision', route.routing_revision],
            ['Operation number', String(route.operation_id)],
            ['Station', route.work_center],
            ['Build date', route.build_on],
          ]
        : []),
      ['Date', date],
      ['Status', purpose],
      ...(data.unresolved ? [['Unconfirmed links omitted', data.unresolved]] : []),
    ],
    headers: ['BOM occurrence', 'Controlled instruction', 'Version', 'Instruction', 'Linked by'],
    rows: selected.map(({ path, positions, versions, instruction }) => [
      pathLabel(path, positions, versions),
      instruction.instruction_id,
      instruction.instruction_version,
      instruction.fallback,
      instruction.recorded_by + ' · ' + new Date(instruction.recorded_at).toLocaleString(),
    ]),
  };
  return (
    <>
      {data.unresolved > 0 && (
        <p role="alert">
          {data.unresolved} links could not be confirmed for this revision. Review the affected
          occurrences.
        </p>
      )}
      {names.size ? (
        <label className="ea-field">
          Named operation
          <select value={operation} onChange={(e) => setOperation(e.target.value)}>
            <option value="">Choose an operation</option>
            {Array.from(names, ([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p>No linked instructions apply to this design and date.</p>
      )}
      {selected.map(({ instruction, path, positions, versions }) => (
        <OpenInstruction
          key={instruction.link_id}
          link={{
            procedureId: instruction.instruction_id,
            revision: instruction.instruction_version,
            operation: instruction.routing?.name ?? instruction.operation,
            operationId: instruction.routing?.operation_id,
            job: instruction.routing?.job_id,
            partNumber: parent,
            occurrence: pathLabel(path, positions, versions),
          }}
        />
      ))}
      {selected.length > 0 && (
        <BomReportPreview
          key={operation}
          report={report}
          part={parent}
          form="comparison"
          independent
          heading={title}
          purpose={purpose}
        />
      )}
    </>
  );
}

type AlternativesProps = {
  authority: Authority;
  part: string;
  date: string;
  generationId?: string;
};
export function BomApprovedAlternatives(props: AlternativesProps) {
  const [open, setOpen] = useState(false);
  return (
    <details className="bor-review-block" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Approved substitutes by occurrence</summary>
      {open && <ApplicableAlternatives {...props} />}
    </details>
  );
}

function ApplicableAlternatives({ authority, part, date, generationId }: AlternativesProps) {
  const { data, error, loading, refresh } = useBomReviewRead(authority, {
    action: 'component_substitutes',
    part_number: part,
    as_of: date,
    generation_id: generationId,
  });
  return (
    <div className="bor-panel">
      <p>
        Captured BOMs using {part} on {date}. Review the complete path before requesting a change.
        Planning still uses the original part.
      </p>
      {loading && <p role="status">Checking approved alternatives…</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          {data.unresolved > 0 && (
            <p role="alert">
              {data.unresolved} links have changed or could not be verified. Check with Engineering.
            </p>
          )}
          {!data.rows.length && <p>No verified alternative applies on this date.</p>}
          {data.rows.map((row) => (
            <div key={row.alternative.proposal_id} className="bor-record">
              <p className="bor-path">{pathLabel(row.path, row.positions, row.versions)}</p>
              <SubstituteEvidence item={row.alternative} />
            </div>
          ))}
        </>
      )}
      <button className="settings-button" type="button" disabled={loading} onClick={refresh}>
        Refresh substitutes
      </button>
    </div>
  );
}
