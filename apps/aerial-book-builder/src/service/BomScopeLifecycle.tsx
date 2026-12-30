import { revisionName } from './bomRevisionLabel';
import { useContext, useEffect, useState } from 'react';
import { ChevronRight, GitBranch } from 'lucide-react';
import BomUsageResults, { UsageWarnings } from './BomUsageResults';
import './engineeringBomAnalysis.css';
import { BomPartPicker } from './BomPartPicker';
import BomNumberCheck from './BomNumberCheck';
import BomNumberSuggestion, { type NumberSelection } from './BomNumberSuggestion';
import { BomReplaceComponent } from './BomReplaceComponent';
import { editableLines, insertOccurrences } from './engineeringBomLines';
import { openBom, type EngineeringBom } from './engineeringBomClient';
import { readBomAnalysis } from './engineeringBomAnalysisClient';
import { hasPermission, UserAccessContext } from './userAccess';
import { ErrorLine } from './BomWorkflowFields';
import {
  revisionKey,
  statusName,
  submitBomCommand,
  useBomOperation,
  type Authority,
  type WorkflowProps,
} from './bomWorkflowShared';

export function WhereUsed({ authority, part }: { authority: Authority; part: string }) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<Awaited<ReturnType<typeof readBomAnalysis>> | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || report) return;
    const task = new AbortController();
    void readBomAnalysis(authority, { mode: 'where_used', parent_part_number: part }, task.signal)
      .then((value) => {
        if (!task.signal.aborted) {
          setError('');
          setReport(value);
        }
      })
      .catch((e) => {
        if (!task.signal.aborted) setError(e.message);
      });
    return () => task.abort();
  }, [authority, open, part, report, attempt]);
  return (
    <details className="ea-disclosure" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <ChevronRight size={16} aria-hidden />
        <GitBranch size={16} aria-hidden />
        <strong>Where {part} is used</strong>
        <span>
          {report
            ? new Set(report.parents?.map((p) => p.part_number)).size + ' direct parents'
            : 'Parents and open orders'}
        </span>
      </summary>
      {open && (
        <div className="ea-disclosure-body">
          {error ? (
            <p role="alert">
              {error}{' '}
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setAttempt((a) => a + 1);
                }}
              >
                Retry
              </button>
            </p>
          ) : report ? (
            <>
              <BomUsageResults data={report} />
              <UsageWarnings warnings={report.warnings} />
            </>
          ) : (
            <p role="status">Checking parent BOMs and open orders…</p>
          )}
        </div>
      )}
    </details>
  );
}

export function BomScope(props: WorkflowProps & { initialVariant?: string }) {
  const { bom } = props;
  const candidates = editableLines(bom.draft?.lines ?? bom.source_lines).filter(
    (line) => line.has_children,
  );
  const inspected = props.selected?.line.has_children ? props.selected : null;
  const nested = inspected && inspected.parentPart !== bom.parent_part_number ? inspected : null;
  const nestedKey = nested ? `nested:${nested.parentPart}:${nested.line.line_id}` : '';
  const [chosenId, setChosenId] = useState(nestedKey || inspected?.line.line_id || '');
  const chosen = candidates.find((line) => line.line_id === chosenId);
  const selected =
    nested && chosenId === nestedKey
      ? nested
      : chosen
        ? {
            line: chosen,
            path: [bom.parent_part_number, chosen.part_number],
            parentPart: bom.parent_part_number,
          }
        : null;
  return (
    <section aria-label="Copy a BOM branch" className="bom-workflow-panel">
      <h3>Copy a BOM branch</h3>
      {candidates.length || nested ? (
        <>
          <p>
            Copy components from one subassembly into an existing, unused inventory part. Companion
            saves the copy and the updated parent as Preliminary BOMs.
          </p>
          <label>
            Assembly occurrence in {bom.parent_part_number}
            <select value={selected ? chosenId : ''} onChange={(e) => setChosenId(e.target.value)}>
              <option value="">Choose a subassembly</option>
              {nested && <option value={nestedKey}>{nested.path.join(' → ')}</option>}
              {candidates.map((line) => (
                <option key={line.line_id} value={line.line_id}>
                  {line.item_number || '—'} · {line.part_number} · {line.description}
                </option>
              ))}
            </select>
          </label>
          {selected && <BranchCopy key={chosenId} {...props} selected={selected} />}
        </>
      ) : (
        <p>
          {bom.parent_part_number} has no subassemblies to copy. Open a BOM that contains a
          subassembly to use this task.
        </p>
      )}
    </section>
  );
}

function BranchCopy(
  props: WorkflowProps & {
    selected: NonNullable<WorkflowProps['selected']>;
    initialVariant?: string;
  },
) {
  const { authority, bom, selected } = props;
  const [component, setComponent] = useState<EngineeringBom | null>(null),
    [variant, setVariant] = useState(props.initialVariant ?? ''),
    [source, setSource] = useState('0'),
    [ids, setIds] = useState<string[]>([]),
    [reason, setReason] = useState(''),
    [notice, setNotice] = useState('');
  const { busy, error, run } = useBomOperation();
  const child = selected.line.part_number;
  const direct = selected.parentPart === bom.parent_part_number;
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const task = new AbortController();
    void openBom(authority, child, task.signal)
      .then((value) => {
        if (!task.signal.aborted) {
          setComponent(value);
          setSource('0');
          setIds(value.source_lines.map((l) => l.line_id));
          setProblem('');
        }
      })
      .catch((e) => {
        if (!task.signal.aborted) setProblem(e.message);
      });
    return () => task.abort();
  }, [authority, child]);
  const revision = source === '0' ? component?.source_lines : component?.draft?.lines;
  async function clone() {
    if (!component || !direct) return;
    await run(
      (signal) =>
        submitBomCommand(
          authority,
          {
            action: 'clone',
            ...revisionKey(bom),
            line_id: selected.line.line_id,
            variant_part_number: variant,
            component_fingerprint: component.source_fingerprint,
            component_revision: Number(source),
            selected_line_ids: ids,
            reason,
          },
          signal,
        ),
      () => {
        setNotice(
          `Saved Preliminary BOMs for ${variant} and ${bom.parent_part_number}. The selected occurrence now uses ${variant}.`,
        );
        props.onRefresh();
      },
    );
  }
  return (
    <div className="bom-workflow-panel">
      <h4>Selected component path</h4>
      <p>{selected.path.join(' → ') || bom.parent_part_number + ' → ' + child}</p>
      <WhereUsed key={child} authority={authority} part={child} />
      <button onClick={() => props.onOpen(child)}>Open shared BOM {child}</button>
      <h4>Destination part</h4>
      <p>
        Choose a part number that already exists in Inventory, has no BOM or Preliminary, and is
        unused in other BOMs. Releasing the updated parent changes this occurrence for every
        assembly that uses <b>{bom.parent_part_number}</b>.
      </p>
      {!direct ? (
        <p>
          This occurrence belongs to {selected.parentPart}. Open that parent BOM to copy the
          occurrence, or choose a direct subassembly of {bom.parent_part_number} above.
        </p>
      ) : (
        <>
          <BomPartPicker
            owner={props.owner}
            onAccessLost={authority.onAccessLost}
            label="Destination part number"
            onPick={(p) => setVariant(p.partno)}
            disabled={busy || !props.editable}
          />
          {variant && (
            <p>
              Copy to <b>{variant}</b>
            </p>
          )}
          {component?.parent_part_number === child && (
            <>
              <label>
                Copy components from
                <select
                  value={source}
                  onChange={(e) => {
                    setSource(e.target.value);
                    setIds(
                      (e.target.value === '0'
                        ? component.source_lines
                        : (component.draft?.lines ?? [])
                      ).map((l) => l.line_id),
                    );
                  }}
                >
                  <option value="0">
                    Official pc/MRP · {component.source_revision || 'current'}
                  </option>
                  {component.draft && (
                    <option value={component.draft.revision}>
                      {revisionName(component.draft.revision_label)}
                    </option>
                  )}
                </select>
              </label>
              <fieldset className="bom-change-list">
                <legend>Occurrences to copy</legend>
                {revision?.map((l, i) => (
                  <label key={l.line_id}>
                    <input
                      type="checkbox"
                      checked={ids.includes(l.line_id)}
                      onChange={(e) =>
                        setIds(
                          e.target.checked
                            ? [...ids, l.line_id]
                            : ids.filter((id) => id !== l.line_id),
                        )
                      }
                    />
                    {i + 1}. {l.part_number} · {l.quantity} {l.unit} {l.reference}
                  </label>
                ))}
              </fieldset>
            </>
          )}
          <label>
            Reason for copying
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button
            disabled={
              !props.editable ||
              busy ||
              props.dirty ||
              !variant ||
              variant === child ||
              variant === bom.parent_part_number ||
              !reason.trim() ||
              !ids.length ||
              component?.parent_part_number !== child
            }
            onClick={() => void clone()}
          >
            Copy branch and update parent
          </button>
          {props.dirty && <p>Save the current Preliminary before copying a branch.</p>}
        </>
      )}
      <ErrorLine error={error || problem} />
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}

export function BomIdentities(
  props: WorkflowProps & {
    resumeVariant: (part: string, selection: NonNullable<WorkflowProps['selected']>) => void;
  },
) {
  const release = hasPermission(props.owner, useContext(UserAccessContext), 'release_boms');
  const origin = props.bom.parent_part_number;
  const storageKey =
    'pcmrp:bom-identity-return:' + JSON.stringify([props.authority.context, origin]);
  type Pending = { part: string; line: string | null; role: 'component' | 'variant' | 'parent' };
  const [pending, setPending] = useState<Pending | null>(() => {
    try {
      const item = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      return item &&
        typeof item.part === 'string' &&
        ['component', 'parent', 'variant'].includes(item.role) &&
        (item.line === null || typeof item.line === 'string')
        ? item
        : null;
    } catch {
      return null;
    }
  });
  const [role, setRole] = useState<Pending['role']>('component');
  const [offer, setOffer] = useState<NumberSelection | null>(null);
  const originLine = props.selected?.parentPart === origin ? props.selected.line.line_id : null;
  const accepted =
    offer?.origin_role === role &&
    offer.origin_parent === origin &&
    offer.origin_line_id === originLine
      ? offer
      : null;
  const [resumingReplacement, setResumingReplacement] = useState(false);
  const savedRows = resumingReplacement
    ? editableLines(props.bom.draft?.lines ?? props.bom.source_lines)
    : [];
  const requestedLine = savedRows.find((row) => row.line_id === pending?.line);
  function finishRequest() {
    localStorage.removeItem(storageKey);
    setPending(null);
    setResumingReplacement(false);
  }
  const [part, setPart] = useState(''),
    [action, setAction] = useState<'request_part' | 'retire_part' | 'recall_part'>('request_part'),
    [reason, setReason] = useState(''),
    [description, setDescription] = useState(''),
    [receipt, setReceipt] = useState('');
  const { run, busy, error } = useBomOperation();
  return (
    <section className="bom-workflow-panel">
      <h3>Part identity requests</h3>
      <label>
        Action
        <select
          value={action}
          onChange={(e) => {
            setAction(e.target.value as typeof action);
            setOffer(null);
            setPart(
              e.target.value === 'request_part' ? '' : (props.selected?.line.part_number ?? origin),
            );
            setReceipt('');
          }}
        >
          <option value="request_part">Request a new part or variant</option>
          {release && <option value="retire_part">Request part retirement</option>}
          {release && <option value="recall_part">Request part recall</option>}
        </select>
      </label>
      {action === 'request_part' && (
        <label>
          Requested identity
          <select
            value={role}
            onChange={(e) => {
              setRole(e.target.value as Pending['role']);
              if (offer) setPart('');
              setOffer(null);
              setReceipt('');
            }}
          >
            <option value="component">Component</option>
            <option value="parent">Parent assembly</option>
            <option value="variant">Branch-copy destination</option>
          </select>
        </label>
      )}
      <div className="bom-workflow-fields">
        <label>
          Part number
          <input
            value={part}
            onChange={(e) => {
              setPart(e.target.value.toUpperCase());
              setOffer(null);
              setReceipt('');
            }}
          />
        </label>
        <label>
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label>
          Reason
          <input value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
      {action === 'request_part' && !receipt && !accepted && (
        <BomNumberCheck
          key={'BomNumberCheck:' + part}
          authority={props.authority}
          number={part}
          disabled={busy || !props.editable}
        />
      )}
      {action === 'request_part' && !receipt && offer && !accepted && (
        <p role="alert">
          The selected branch changed. Enter a manual number or request another suggestion.
        </p>
      )}
      {action === 'request_part' && !receipt && (
        <BomNumberSuggestion
          key={JSON.stringify([origin, role, originLine])}
          authority={props.authority}
          scope={{ origin_role: role, origin_parent: origin, origin_line_id: originLine }}
          disabled={busy || !props.editable}
          accepted={accepted}
          onSelect={(value) => {
            setOffer(value);
            setPart(value?.part_number ?? '');
          }}
        />
      )}
      {action !== 'request_part' && part.trim() && (
        <WhereUsed key={'WhereUsed:' + part} authority={props.authority} part={part} />
      )}
      <button
        disabled={
          !(action === 'request_part' ? props.editable : release) ||
          busy ||
          !part.trim() ||
          !reason.trim() ||
          (action === 'request_part' &&
            (!description.trim() ||
              Boolean(offer && !accepted) ||
              (role === 'variant' && props.selected?.parentPart !== origin)))
        }
        onClick={() =>
          void run(
            (signal) =>
              submitBomCommand(
                props.authority,
                {
                  action,
                  part_number: part.trim(),
                  reason,
                  description,
                  origin_parent: origin,
                  origin_role: role,
                  origin_line_id: originLine,
                  number_offer_id: accepted?.offer_id,
                },
                signal,
              ),
            (r) => {
              setReceipt(statusName(r.status));
              if (action === 'request_part') {
                const next = {
                  part: part.trim(),
                  line: props.selected?.parentPart === origin ? props.selected.line.line_id : null,
                  role,
                };
                localStorage.setItem(storageKey, JSON.stringify(next));
                setResumingReplacement(false);
                setPending(next);
              }
            },
          )
        }
      >
        Submit part request
      </button>
      {receipt && (
        <div role="status">
          {receipt} · {part}. After the part is available in pc/MRP, return to the current BOM to
          pick it.
        </div>
      )}
      {pending && (
        <div className="bom-workflow-panel">
          <b>
            Resume {pending.part} in {origin}
          </b>
          <p>
            {pending.role === 'component'
              ? pending.line
                ? 'Replace the originally selected occurrence after the part is available.'
                : 'Add the new component to this Preliminary after the part is available.'
              : pending.role === 'variant'
                ? 'Resume the variant on its original parent occurrence after the part is available.'
                : 'Open the requested parent after it is available in Inventory.'}
          </p>
          {resumingReplacement && requestedLine && props.editable && !props.dirty ? (
            <BomReplaceComponent
              key={JSON.stringify([pending.line, pending.part, props.bom.draft?.revision])}
              entry={{ line: requestedLine, path: [origin, requestedLine.part_number] }}
              requestedPartNumber={pending.part}
              authority={props.authority}
              owner={props.owner}
              onChange={(replacement) => {
                props.onStageLines(
                  savedRows.map((row) => (row.line_id === replacement.line_id ? replacement : row)),
                );
                finishRequest();
              }}
              onClose={() => setResumingReplacement(false)}
            />
          ) : resumingReplacement && !requestedLine ? (
            <p role="alert">
              The originally selected BOM line is no longer present. Select a current line to
              replace.
            </p>
          ) : (
            <button
              disabled={busy || props.dirty || !props.editable}
              onClick={() => {
                if (pending.role === 'component' && pending.line) {
                  setResumingReplacement(true);
                  return;
                }
                void run(
                  async (signal) => {
                    const found = await openBom(props.authority, pending.part, signal);
                    if (pending.role === 'variant') {
                      const line = editableLines(
                        props.bom.draft?.lines ?? props.bom.source_lines,
                      ).find((row) => row.line_id === pending.line);
                      if (!line)
                        throw new Error(
                          'The originating occurrence is no longer present. Select the current branch before creating a variant.',
                        );
                      return () =>
                        props.resumeVariant(found.parent_part_number, {
                          line,
                          parentPart: origin,
                          path: [origin, line.part_number],
                        });
                    }
                    if (pending.role === 'component') {
                      const rows = editableLines(props.bom.draft?.lines ?? props.bom.source_lines);
                      const addition = {
                        line_id: crypto.randomUUID(),
                        quantity: '1',
                        item_number: '',
                        reference: '',
                        effective_from: null,
                        effective_to: null,
                        part_number: found.parent_part_number,
                        description: found.description,
                        unit: found.unit ?? '',
                        part_category: found.part_category ?? '',
                        part_kind: found.part_kind ?? '',
                        has_children: !!(found.source_lines.length || found.draft?.lines.length),
                      };
                      return () =>
                        props.onStageLines(insertOccurrences(rows, rows.length, [addition]));
                    }
                    return () => props.onOpen(found.parent_part_number);
                  },
                  (apply) => {
                    apply();
                    finishRequest();
                  },
                );
              }}
            >
              Check Inventory and resume
            </button>
          )}
        </div>
      )}
      <ErrorLine error={error} />
    </section>
  );
}
