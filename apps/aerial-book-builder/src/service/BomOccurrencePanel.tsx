import { lazy, Suspense, useContext, useState } from 'react';
import { hasPermission, UserAccessContext } from './userAccess';
import { localDate, submitBomCommand, useBomOperation, type Authority } from './bomWorkflowShared';
import { useBomReviewRead } from './useBomReviewRead';
import { occurrenceScope, pathLabel } from './bomOccurrenceScope';
import { operationKey, operationLabel, routingLabel } from './bomOperationIdentity';
import type { BomSearchOwner } from './bomPartSearch';
import type { VisibleLine, BomBranchChoice } from './engineeringBomLines';
import type {
  EngineeringBom,
  OccurrenceReview,
  OccurrenceScope,
  OperationInstruction,
  WorkspaceCommand,
} from './generated/types.gen';
import { SubstituteDecisions } from './BomSubstituteDecisions';
import { CompanyNavigation } from './companyLinks';
import { LeanGate } from './LeanShared';
import './bomOccurrence.css';

const BomSopPicker = lazy(() => import('./procedureAuthoring/BomSopPicker'));

export type OccurrenceCommand = Extract<WorkspaceCommand['command'], { scope: OccurrenceScope }>;
export type DecisionProps = {
  review: OccurrenceReview;
  scope: OccurrenceScope;
  canEdit: boolean;
  busy: boolean;
  send: (command: OccurrenceCommand) => void;
};

type Props = {
  authority: Authority;
  owner: BomSearchOwner;
  bom: EngineeringBom;
  entry: VisibleLine;
  choices: BomBranchChoice[];
  dirty: boolean;
  canEdit: boolean;
};

export default function BomOccurrencePanel(props: Props) {
  const [date, setDate] = useState(localDate);
  const { authority, bom, entry, choices, dirty } = props;
  const scope = occurrenceScope(bom, entry, choices);
  const { data, error, loading, refresh } = useBomReviewRead(
    authority,
    scope && date && !dirty ? { action: 'occurrence_review', scope, as_of: date } : null,
  );
  if (dirty)
    return (
      <p role="status">
        Save this Preliminary before reviewing production instructions or substitutes. Links stay
        with that exact revision.
      </p>
    );
  if (!scope)
    return (
      <p role="status">Reopen this branch and choose a specific occurrence and child revision.</p>
    );
  return (
    <div className="bor-panel">
      <label>
        Check effective date
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      {loading && <p role="status">Checking this occurrence…</p>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" className="settings-button" onClick={refresh}>
            Retry
          </button>
        </p>
      )}
      {data && (
        <Decisions
          {...props}
          key={data.scope_hash}
          scope={scope}
          review={data}
          refresh={refresh}
          date={date}
        />
      )}
    </div>
  );
}

function Decisions({
  authority,
  owner,
  canEdit,
  scope,
  review,
  refresh,
  date,
}: Props & {
  scope: OccurrenceScope;
  review: OccurrenceReview;
  refresh: () => void;
  date: string;
}) {
  const access = useContext(UserAccessContext);
  const canReview = hasPermission(owner, access, 'release_boms');
  const { busy, run, error } = useBomOperation();
  function send(command: OccurrenceCommand) {
    void run(
      (signal) => submitBomCommand(authority, command, signal),
      (receipt) => {
        if (
          receipt.status !== 'recorded' ||
          receipt.parents[0] !== scope.parent_part_number ||
          receipt.revision !== scope.revision
        )
          throw new Error('Reopen the line to verify the saved decision.');
        refresh();
      },
    );
  }
  const props = { scope, review, canEdit, busy, send };
  return (
    <>
      <p className="bor-path">{pathLabel(review.path, review.positions, review.versions)}</p>
      <p>
        {review.line.quantity} {review.unit || 'unknown stock unit'} per parent · Item{' '}
        {review.line.item_number || 'unspecified'}
      </p>
      {!review.active && <p role="status">This occurrence is outside its effective dates.</p>}
      {!!(scope.revision || scope.branch_revisions?.some(Boolean)) && (
        <p>Saved design only. This link does not apply to the captured production BOM.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Recording decision…</p>}
      <InstructionLinks {...props} />
      <SubstituteDecisions
        {...props}
        canReview={canReview}
        authority={authority}
        owner={owner}
        date={date}
      />
      {review.history.length > 0 && (
        <details>
          <summary>Decision history ({review.history.length})</summary>
          <ol>
            {review.history.map((row, i) => (
              <li key={i}>
                <strong>{row.description}</strong>
                <p>
                  {row.actor} · {new Date(row.at).toLocaleString()}
                </p>
                <p>{row.reason}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

function InstructionLinks({ review, scope, canEdit, busy, send }: DecisionProps) {
  const company = useContext(CompanyNavigation);
  const authorized =
    company !== null &&
    company.enabled.includes('procedures') &&
    (company.current === 'bom-editor' || company.current === 'bom-bulk');
  const [choosing, choose] = useState(false);
  const [pinned, pin] = useState(false);
  const [approvedOperation, constrain] = useState('');
  const [editing, setEditing] = useState<OperationInstruction | null>();
  const [operation, setOperation] = useState('');
  const [routeKey, setRouteKey] = useState('');
  const routes = new Map(
    (review.routing_options ?? []).map(
      (routing) => [operationKey({ operation: routing.name, routing }), routing] as const,
    ),
  );
  const routing = routes.get(routeKey);
  const missingRoute = !!routeKey && !routing;
  const name = routing?.name ?? operation;
  const [identity, setIdentity] = useState('');
  const [version, setVersion] = useState('');
  const [fallback, setFallback] = useState('');
  const [reason, setReason] = useState('');
  function start(existing: OperationInstruction | null) {
    pin(!!existing?.procedure);
    constrain('');
    setEditing(existing);
    setRouteKey(existing?.routing ? operationKey(existing) : '');
    setOperation(existing?.operation ?? '');
    setIdentity(existing?.instruction_id ?? '');
    setVersion(existing?.instruction_version ?? '');
    setFallback(existing?.fallback ?? review.line.reference);
    setReason('');
  }
  const problem =
    pinned &&
    (!authorized ||
      (!!approvedOperation &&
        approvedOperation.trim().toLowerCase() !== name.trim().toLowerCase()));
  const command = { scope, expected_scope: review.scope_hash, reason };
  const conflict =
    !editing &&
    review.instructions.some(
      (row) => operationKey(row) === operationKey({ operation: name, routing }),
    );
  return (
    <section aria-label="Operation instructions">
      <h4>Operation instructions</h4>
      <p>Companion links only. Original line instructions and BOM comments stay intact.</p>
      {review.instructions.map((row) => (
        <div key={row.link_id} className="bor-record">
          <strong>
            {row.operation} · {row.instruction_id} · version {row.instruction_version}
          </strong>
          <p>
            {row.routing ? routingLabel(row.routing) : 'Named preview only · no verified routing'}
          </p>
          {row.procedure && authorized && (
            <button
              className="settings-button"
              type="button"
              disabled={busy}
              onClick={() =>
                company.open({
                  page: 'procedures',
                  procedureId: row.instruction_id,
                  revision: row.instruction_version,
                })
              }
            >
              Open {row.instruction_id} · Rev {row.instruction_version}
            </button>
          )}
          <p className="bor-text">{row.fallback}</p>
          <p>
            {row.recorded_by} · {new Date(row.recorded_at).toLocaleString()}
          </p>
          {canEdit && (
            <button
              className="settings-button"
              type="button"
              disabled={busy}
              onClick={() => start(row)}
            >
              Edit link for {operationLabel(row)}
            </button>
          )}
        </div>
      ))}
      {!review.instructions.length && <p>No operation links for this occurrence.</p>}
      {canEdit && authorized && (
        <button
          type="button"
          className="settings-button"
          disabled={busy}
          onClick={() => choose(true)}
        >
          {editing === undefined
            ? 'Assign SOP'
            : pinned
              ? 'Choose a different SOP'
              : 'Choose an approved SOP'}
        </button>
      )}
      {canEdit && authorized && choosing && (
        <LeanGate
          session={company.session}
          system="procedures"
          scope={'bom-sop/' + review.scope_hash}
          active
        >
          {(owner) => (
            <Suspense fallback={<p role="status">Opening Procedures…</p>}>
              <BomSopPicker
                owner={owner}
                parts={review.path}
                operation={editing === undefined ? '' : name}
                close={() => choose(false)}
                pick={(row) => {
                  if (editing === undefined) start(null);
                  setIdentity(row.procedure_id);
                  setVersion(row.revision);
                  pin(true);
                  constrain(row.operation ?? '');
                  if (!editing && row.operation) setOperation(row.operation);
                  choose(false);
                }}
              />
            </Suspense>
          )}
        </LeanGate>
      )}
      {canEdit && editing === undefined && (
        <button
          type="button"
          className="settings-button"
          disabled={busy}
          onClick={() => start(null)}
        >
          Link instruction
        </button>
      )}
      {canEdit && editing !== undefined && (
        <fieldset disabled={busy}>
          <legend>{editing ? 'Update instruction link' : 'New instruction link'}</legend>
          {routes.size > 0 && (
            <label>
              Released operation
              <select
                value={routeKey}
                disabled={!!editing}
                onChange={(e) => setRouteKey(e.target.value)}
              >
                <option value="">Named preview only</option>
                {Array.from(routes, ([key, step]) => (
                  <option key={key} value={key}>
                    {routingLabel(step)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {missingRoute ? (
            <p role="alert">The selected routing is unavailable. Reopen the operation link.</p>
          ) : routing ? (
            <p className="bor-path">{routingLabel(routing)}</p>
          ) : (
            <>
              <label>
                Operation name
                <input
                  value={operation}
                  maxLength={128}
                  readOnly={!!editing}
                  onChange={(e) => setOperation(e.target.value)}
                />
              </label>
              <p>Named preview only. No job or station is verified.</p>
            </>
          )}
          {conflict && <p role="alert">Edit the existing link for this operation.</p>}
          {pinned && (
            <>
              <p>
                The BOM will show this SOP number, version and fallback to people who can read the
                operation sheet. Procedure access still controls the instructions.
              </p>
              {problem && <p role="alert">Choose an available SOP that matches this operation.</p>}
              <button
                type="button"
                className="settings-button"
                onClick={() => {
                  pin(false);
                  constrain('');
                  setIdentity('');
                  setVersion('');
                }}
              >
                Enter a manual reference
              </button>
            </>
          )}
          <label>
            Controlled instruction ID
            <input
              maxLength={128}
              readOnly={pinned}
              value={identity}
              onChange={(e) => setIdentity(e.target.value)}
            />
          </label>
          <label>
            Instruction version
            <input
              maxLength={128}
              readOnly={pinned}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
            />
          </label>
          <label>
            Readable fallback
            <textarea
              rows={3}
              maxLength={16384}
              value={fallback}
              onChange={(e) => setFallback(e.target.value)}
            />
          </label>
          <label>
            Link reason
            <textarea
              rows={2}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <p>
            Check the ID and version against the controlled document. Saving a link leaves the
            released routing and existing packets intact.
          </p>
          <div className="bor-actions">
            <button
              type="button"
              className="settings-button"
              disabled={
                missingRoute ||
                problem ||
                conflict ||
                ![name, identity, version, fallback, reason].every((s) => s.trim())
              }
              onClick={() =>
                send({
                  ...command,
                  action: 'link_instruction',
                  ...(pinned && { procedure: true as const }),
                  operation: name,
                  routing,
                  instruction_id: identity,
                  instruction_version: version,
                  fallback,
                  previous_id: editing?.link_id,
                })
              }
            >
              Save link
            </button>
            {editing && (
              <button
                type="button"
                className="settings-button"
                disabled={missingRoute || !reason.trim()}
                onClick={() =>
                  send({ ...command, action: 'unlink_instruction', previous_id: editing.link_id })
                }
              >
                Remove link
              </button>
            )}
            <button type="button" className="settings-button" onClick={() => setEditing(undefined)}>
              Cancel
            </button>
          </div>
        </fieldset>
      )}
    </section>
  );
}
