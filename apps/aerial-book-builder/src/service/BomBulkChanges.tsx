import { useEffect, useId, useMemo, useState } from 'react';
import { BomPartPicker } from './BomPartPicker';
import { openBom } from './engineeringBomClient';
import { lineQuantity } from './engineeringBomLines';
import { readBomAnalysis } from './engineeringBomAnalysisClient';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import type { CandidateLines, ImportReview, ProposalSummary } from './generated/types.gen';
import {
  importRows,
  parseTable,
  previewImport,
  importedLines,
  replaceOccurrences,
  type ComponentFacts,
} from './bomChangePreview';
import { ErrorLine, ReviewFields } from './BomWorkflowFields';
import { ImportAudit, ImportMatch, ReplacementAudit } from './BulkChangeAudit';
import { ChangeSetTimeline } from './ChangeSetTimeline';
import { checkedBulkReceipt, replacementLabels } from './bulkChangeReview';
import {
  localDate,
  statusName,
  submitBomCommand,
  useBomOperation,
  type WorkflowProps,
} from './bomWorkflowShared';

function candidate(bom: WorkflowProps['bom'], lines: CandidateLines['lines']): CandidateLines {
  return {
    parent_part_number: bom.parent_part_number,
    source_fingerprint: bom.source_fingerprint,
    expected_revision: bom.draft?.revision ?? 0,
    lines,
    header_comment: bom.draft?.header_comment ?? bom.source_comment ?? '',
  };
}
async function importSheet(file: File): Promise<{ name: string; cells: string[][] }[]> {
  if (/\.xlsx$/i.test(file.name)) {
    const { default: readWorkbook } = await import('read-excel-file/universal-single-thread');
    const sheets = await readWorkbook(file, { trim: false });
    return sheets.map((sheet) => ({
      name: sheet.sheet,
      cells: sheet.data.map((row) =>
        row.map((value) =>
          value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? ''),
        ),
      ),
    }));
  }
  if (!/\.(csv|tsv|txt)$/i.test(file.name))
    throw new Error('Use an XLSX, CSV or TSV file, or paste cells from Excel.');
  return [{ name: file.name, cells: parseTable(await file.text()) }];
}
async function inspectImport(
  cells: string[][],
  props: WorkflowProps,
  mode: ImportReview['mode'],
  signal: AbortSignal,
) {
  const rows = importRows(cells);
  const lines = importedLines(rows.map((row) => ({ row, warnings: [] })));
  const incoming = {
    ...candidate(props.bom, lines),
    declared_units: Object.fromEntries(
      lines.flatMap((l, i) => (rows[i].unit ? [[l.line_id, rows[i].unit]] : [])),
    ),
    declared_categories: Object.fromEntries(
      lines.flatMap((l, i) => (rows[i].category ? [[l.line_id, rows[i].category]] : [])),
    ),
  };
  const query = { action: 'import_preview' as const, mode, incoming };
  if (new TextEncoder().encode(JSON.stringify({ query })).length > 256 * 1024)
    throw new Error('Split the worksheet into smaller sets to meet the 256 KiB request limit.');
  const comparison = await readBomWorkspace(props.authority, query, signal);
  if (
    !comparison.comparison ||
    comparison.rows.length !== lines.length ||
    comparison.rows.some(
      (row, i) =>
        row.line_id !== lines[i].line_id ||
        row.part_number !== lines[i].part_number ||
        row.quantity !== lines[i].quantity ||
        row.row !== rows[i].row ||
        row.declared_unit !== rows[i].unit,
    )
  )
    throw new Error('The service could not compare every occurrence. Preview the worksheet again.');
  const facts = new Map<string, ComponentFacts>();
  for (const row of comparison.rows) {
    if (row.known)
      facts.set(row.part_number, { description: '', unit: row.unit, category: row.category });
  }
  const preview = previewImport(rows, facts, props.bom.parent_part_number).map((row, i) => ({
    ...row,
    comparison: comparison.rows[i],
  }));
  return { incoming, preview, mode, comparison: comparison.comparison };
}

export function StageImport(props: WorkflowProps & { onStaged: () => void }) {
  const [text, setText] = useState(''),
    [sheets, setSheets] = useState<Awaited<ReturnType<typeof importSheet>>>([]),
    [sheet, setSheet] = useState(0);
  const [review, setReview] = useState<Awaited<ReturnType<typeof inspectImport>>>(),
    [choices, setChoices] = useState<ImportReview['choices']>({}),
    [append, setAppend] = useState(true),
    [reason, setReason] = useState(''),
    [date, setDate] = useState(localDate),
    [accepted, setAccepted] = useState(false),
    [notice, setNotice] = useState('');
  const { run, busy, error } = useBomOperation();
  function reset() {
    setReview(undefined);
    setChoices({});
    setAccepted(false);
    setNotice('');
  }
  const preview = review?.preview ?? [];
  const adding = preview.filter(({ comparison }) => choices[comparison.line_id] !== 'skip').length;
  const sameDestination =
    review &&
    review.incoming.parent_part_number === props.bom.parent_part_number &&
    review.incoming.source_fingerprint === props.bom.source_fingerprint &&
    review.incoming.expected_revision === (props.bom.draft?.revision ?? 0);
  const warnings = preview.some((p) => p.warnings.length),
    invalid = preview.some((p) => p.error);
  return (
    <section className="bom-workflow-panel">
      <h3>Stage spreadsheet import</h3>
      <p>
        Include Part Number and Quantity headers. Optional columns are Item, Reference, Unit,
        Category, Effective From and Effective To.
      </p>
      <label>
        Spreadsheet
        <input
          type="file"
          accept=".xlsx,.csv,.tsv,.txt"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            reset();
            setSheets([]);
            setText('');
            void run(
              () => importSheet(file),
              (result) => {
                setSheets(result);
                setSheet(0);
              },
            );
          }}
        />
      </label>
      {!!sheets.length && (
        <label>
          Worksheet
          <select
            disabled={busy}
            value={sheet}
            onChange={(e) => {
              reset();
              setSheet(Number(e.target.value));
            }}
          >
            {sheets.map((s, i) => (
              <option key={i} value={i}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Paste cells from Excel
        <textarea
          value={text}
          rows={3}
          placeholder={'Part Number\\tQuantity'}
          disabled={busy}
          onChange={(e) => {
            reset();
            setText(e.target.value);
            setSheets([]);
          }}
        />
      </label>
      <div className="bom-workflow-fields">
        <label>
          Import into this Preliminary
          <select
            disabled={busy}
            value={append ? 'append' : 'replace'}
            onChange={(e) => {
              setAppend(e.target.value === 'append');
              reset();
            }}
          >
            <option value="append">Append components</option>
            <option value="replace">Replace all direct components</option>
          </select>
        </label>
        <button
          disabled={busy || (!text.trim() && !sheets.length)}
          onClick={() => {
            reset();
            void run(
              (signal) =>
                inspectImport(
                  sheets.length ? sheets[sheet].cells : parseTable(text),
                  props,
                  append ? 'append' : 'replace',
                  signal,
                ),
              (value) => {
                setReview(value);
                if (append)
                  setChoices(
                    Object.fromEntries(
                      value.preview
                        .filter(({ comparison }) => comparison.match !== 'new')
                        .map(({ comparison }) => [comparison.line_id, 'skip' as const]),
                    ),
                  );
              },
            );
          }}
        >
          Preview import
        </button>
      </div>
      {review && !sameDestination && (
        <p role="alert">The destination changed. Preview the worksheet again.</p>
      )}
      {review && sameDestination && (
        <>
          <p role="status">
            {props.bom.parent_part_number} ·{' '}
            {props.bom.draft
              ? 'Preliminary ' + (props.bom.draft.revision_label || props.bom.draft.revision)
              : 'pc/MRP ' + props.bom.source_revision}{' '}
            · {props.bom.draft?.lines.length ?? props.bom.source_lines.length} existing ·{' '}
            {preview.length} incoming · {adding} to {review.mode} · {preview.length - adding}{' '}
            skipped
          </p>
          {append && Object.keys(choices).length > 0 && (
            <p>
              Matching or changed rows are skipped unless you confirm a distinct position. Appending
              keeps the original usage. No unit conversion is applied.
            </p>
          )}
          <div
            className="bom-workflow-scroll"
            tabIndex={0}
            role="region"
            aria-label="Worksheet preview"
          >
            <table aria-label="Import decisions by worksheet row">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Part</th>
                  <th>Qty</th>
                  <th>Item and reference</th>
                  <th>Comparison</th>
                  <th>Decision</th>
                  <th>Review</th>
                </tr>
              </thead>
              <tbody>
                {preview.map((p) => (
                  <tr key={p.row.row}>
                    <td>{p.row.row}</td>
                    <td>{p.row.part}</td>
                    <td>
                      {p.row.qty} {p.row.unit}
                    </td>
                    <td>
                      {p.row.item && <strong>Item {p.row.item} </strong>}
                      {p.row.reference}
                      {(p.row.from || p.row.to) && (
                        <div>
                          {p.row.from || 'Any start'} – {p.row.to || 'No end'}
                        </div>
                      )}
                    </td>
                    <td>
                      <ImportMatch row={p.comparison} />
                    </td>
                    <td>
                      {!append ? (
                        'Replace'
                      ) : p.comparison.match === 'new' ? (
                        'Append'
                      ) : (
                        <label>
                          <input
                            type="checkbox"
                            disabled={busy || !!p.error}
                            checked={choices[p.comparison.line_id] === 'distinct'}
                            onChange={(e) => {
                              setAccepted(false);
                              setChoices({
                                ...choices,
                                [p.comparison.line_id]: e.target.checked ? 'distinct' : 'skip',
                              });
                            }}
                          />
                          Append row {p.row.row} as a distinct position
                        </label>
                      )}
                    </td>
                    <td>{p.error ?? p.warnings.join(' · ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(warnings || !append) && (
            <label>
              <input
                type="checkbox"
                checked={accepted}
                disabled={busy}
                onChange={(e) => setAccepted(e.target.checked)}
              />
              I reviewed{' '}
              {append ? 'the flagged occurrences' : 'replacement of every direct occurrence'}.
            </label>
          )}
          <ReviewFields
            reason={reason}
            date={date}
            onReason={setReason}
            onDate={setDate}
            disabled={busy}
          />
          <button
            disabled={
              !props.editable ||
              props.dirty ||
              busy ||
              invalid ||
              !adding ||
              !reason.trim() ||
              !date ||
              ((warnings || !append) && !accepted)
            }
            onClick={() =>
              void run(
                (signal) => {
                  return submitBomCommand(
                    props.authority,
                    {
                      action: 'stage',
                      kind: 'import',
                      reason,
                      effective_date: date,
                      parents: [review.incoming],
                      import_review: { mode: review.mode, comparison: review.comparison, choices },
                    },
                    signal,
                  );
                },
                (r) => {
                  const id = checkedBulkReceipt(r, [review.incoming.parent_part_number]);
                  setNotice('Import staged · ' + id);
                  setReview(undefined);
                  props.onStaged();
                },
              )
            }
          >
            Stage import for approval
          </button>
        </>
      )}
      <ErrorLine error={error} />
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}

type Usage = NonNullable<Awaited<ReturnType<typeof readBomAnalysis>>['parents']>[number];
const occurrenceKey = (row: Usage) => JSON.stringify([row.part_number, row.line_id]);

export function StageReplacement(
  props: Pick<WorkflowProps, 'owner' | 'authority' | 'editable' | 'dirty'> & {
    initialPart?: string;
    onStaged: () => void;
  },
) {
  const [from, setFrom] = useState(props.initialPart ?? ''),
    [to, setTo] = useState(''),
    [rows, setRows] = useState<Usage[]>([]),
    [quantities, setQuantities] = useState(new Map<string, string>()),
    [comparison, setComparison] = useState(''),
    [skipReason, setSkipReason] = useState(''),
    [unit, setUnit] = useState('');
  const [reason, setReason] = useState(''),
    [date, setDate] = useState(localDate),
    [notice, setNotice] = useState('');
  const { run, busy, error } = useBomOperation();
  function reset() {
    setComparison('');
    setSkipReason('');
    setQuantities(new Map());
    setRows([]);
    setNotice('');
  }
  function preview() {
    reset();
    void run(
      async (signal) => {
        const [usage, part] = await Promise.all([
          readBomAnalysis(
            props.authority,
            { mode: 'where_used', parent_part_number: from, replacement_part: to, as_of: date },
            signal,
          ),
          openBom(props.authority, to, signal),
        ]);
        if (
          !usage.comparison ||
          (usage.replacement_unit !== undefined && usage.replacement_unit !== part.unit)
        )
          throw new Error(
            'The replacement comparison is unavailable or changed. Refresh and try again.',
          );
        return {
          usage: usage.parents ?? [],
          comparison: usage.comparison,
          unit: part.unit?.trim() ?? '',
        };
      },
      (r) => {
        setRows(r.usage);
        setUnit(r.unit);
        setComparison(r.comparison);
        setQuantities(new Map());
      },
    );
  }
  const chosen = rows.filter((row) => quantities.has(occurrenceKey(row)));
  const descriptions = useId();
  const labels = useMemo(() => replacementLabels(rows), [rows]);
  const held = rows.filter((row) => row.stale_reason).length;
  const skipped = rows.length - held - chosen.length;
  const missingUnit = chosen.some((row) => Boolean(row.unit.trim()) !== Boolean(unit));
  const invalidQuantity = chosen.some(
    (row) => lineQuantity(quantities.get(occurrenceKey(row)) ?? '') === null,
  );
  async function stage(signal: AbortSignal) {
    const picked = new Map<string, Usage[]>();
    for (const row of chosen) {
      const selected = picked.get(row.part_number) ?? [];
      selected.push(row);
      picked.set(row.part_number, selected);
    }
    const parents: CandidateLines[] = [];
    for (const [parent, selected] of picked) {
      const current = await openBom(props.authority, parent, signal);
      const original = current.draft?.lines ?? current.source_lines;
      const linesById = new Map(original.map((line) => [line.line_id, line]));
      const replacements = new Map<string, number>();
      const confirmations: NonNullable<CandidateLines['unit_confirmations']> = {};
      for (const previous of selected) {
        const line = linesById.get(previous.line_id);
        if (
          !line ||
          line.part_number !== from ||
          line.quantity !== previous.quantity ||
          line.unit.trim().toUpperCase() !== previous.unit.trim().toUpperCase() ||
          line.item_number !== previous.item_number ||
          line.reference !== previous.reference
        ) {
          throw new Error(
            'The selected occurrence in ' +
              parent +
              ' changed. Preview that BOM before staging the replacement.',
          );
        }
        const quantity = lineQuantity(quantities.get(occurrenceKey(previous)) ?? '');
        if (quantity === null) throw new Error('Enter a usage for each selected item.');
        replacements.set(line.line_id, quantity);
        const fromUnit = previous.unit.trim();
        if (fromUnit.toUpperCase() !== unit.toUpperCase()) {
          if (!fromUnit || !unit)
            throw new Error('A stock unit is missing. Check the selected parts in Inventory.');
          confirmations[line.line_id] = { from_unit: fromUnit, to_unit: unit, quantity };
        }
      }
      parents.push({
        ...candidate(current, replaceOccurrences(original, replacements, from, to)),
        unit_confirmations: confirmations,
      });
    }
    const receipt = await submitBomCommand(
      props.authority,
      {
        action: 'stage',
        kind: 'replacement',
        reason,
        effective_date: date,
        parents,
        replacement_review: {
          from_part: from,
          to_part: to,
          comparison,
          skip_reason: skipped ? skipReason.trim() : '',
        },
      },
      signal,
    );
    return checkedBulkReceipt(
      receipt,
      parents.map((parent) => parent.parent_part_number),
    );
  }
  return (
    <section className="bom-workflow-panel">
      <h3>Replace across BOMs</h3>
      <div className="bom-workflow-fields">
        <BomPartPicker
          owner={props.owner}
          onAccessLost={props.authority.onAccessLost}
          label="Component to replace"
          onPick={(p) => {
            reset();
            setFrom(p.partno);
          }}
          disabled={busy}
        />
        <BomPartPicker
          owner={props.owner}
          onAccessLost={props.authority.onAccessLost}
          label="Replacement component"
          onPick={(p) => {
            reset();
            setTo(p.partno);
          }}
          disabled={busy}
        />
      </div>
      <p>
        {from} → {to || 'Select replacement'}
      </p>
      <ReviewFields
        reason={reason}
        date={date}
        onReason={setReason}
        onDate={(value) => {
          reset();
          setDate(value);
        }}
        disabled={busy}
      />
      <button disabled={busy || !from || !to || from === to || !date} onClick={preview}>
        Find affected occurrences
      </button>
      {!!comparison && (
        <>
          <p role="status">
            {rows.length} direct occurrences on {date} · {chosen.length} selected · {skipped}{' '}
            skipped · {held} stale
          </p>
          <p id={descriptions}>
            {!rows.length ? (
              'No direct occurrences were found. Check the component and effective date.'
            ) : held === rows.length ? (
              'Every occurrence has changed. Check the listed reasons and compare again.'
            ) : (
              <>
                Select each position to replace. Enter the usage per parent
                {unit ? ` in ${unit}` : ''} for each selected row. No unit conversion is applied.
                {!!held && ' Stale occurrences stay out of this change.'}
              </>
            )}
          </p>
          <div
            className="bom-workflow-scroll"
            tabIndex={0}
            role="region"
            aria-label="Affected occurrences"
          >
            <table aria-label="Replacement decisions by BOM occurrence">
              <thead>
                <tr>
                  <th>Select</th>
                  <th>Parent BOM</th>
                  <th>Item</th>
                  <th>Current usage · {from}</th>
                  <th>Replacement usage · {to}</th>
                  <th>Reference</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const key = occurrenceKey(row);
                  const entered = quantities.get(key);
                  const context = descriptions + '-row-' + index;
                  const invalid = entered !== undefined && lineQuantity(entered) === null;
                  return (
                    <tr key={key}>
                      <td>
                        <input
                          aria-label={'Replace ' + labels[index]}
                          aria-describedby={context}
                          type="checkbox"
                          disabled={busy || !!row.stale_reason}
                          checked={quantities.has(key)}
                          onChange={(e) => {
                            const changed = new Map(quantities);
                            if (e.target.checked) changed.set(key, '');
                            else changed.delete(key);
                            setQuantities(changed);
                          }}
                        />
                      </td>
                      <td>{row.part_number}</td>
                      <td>{row.item_number || 'Unassigned'}</td>
                      <td id={context}>
                        {row.quantity} {row.unit}
                      </td>
                      <td>
                        {entered !== undefined ? (
                          <label>
                            <input
                              className="bom-quantity"
                              aria-label={'Replacement usage for ' + labels[index]}
                              aria-describedby={descriptions + ' ' + context}
                              required
                              inputMode="decimal"
                              disabled={busy}
                              value={entered}
                              aria-invalid={entered !== '' && invalid}
                              onChange={(e) =>
                                setQuantities(new Map(quantities).set(key, e.target.value))
                              }
                            />{' '}
                            {unit}
                          </label>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>{row.reference}</td>
                      <td>
                        {row.stale_reason
                          ? 'Stale · ' + row.stale_reason
                          : invalid
                            ? entered
                              ? 'Check the usage'
                              : 'Enter usage'
                            : entered !== undefined
                              ? 'Stage'
                              : 'Skip'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {missingUnit && (
            <p role="alert">
              A stock unit is missing. Check the selected parts in Inventory before staging this
              replacement.
            </p>
          )}
          {skipped > 0 && (
            <label>
              Reason for skipped occurrences
              <input
                disabled={busy}
                required
                maxLength={2000}
                value={skipReason}
                onChange={(e) => setSkipReason(e.target.value)}
              />
            </label>
          )}
          <button
            disabled={
              !props.editable ||
              props.dirty ||
              busy ||
              !chosen.length ||
              (skipped > 0 && !skipReason.trim()) ||
              !date ||
              !reason.trim() ||
              missingUnit ||
              invalidQuantity
            }
            onClick={() =>
              void run(stage, (id) => {
                setNotice('Replacement staged · ' + id);
                setComparison('');
                props.onStaged();
              })
            }
          >
            Stage selected replacements
          </button>
        </>
      )}
      <ErrorLine error={error} />
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}

export function ChangeSets(
  props: Pick<WorkflowProps, 'authority' | 'dirty' | 'onRefresh' | 'onOpenProposals'> & {
    parent?: string;
    epoch: number;
    canApprove: boolean;
    onChanged: () => void;
  },
) {
  const [rows, setRows] = useState<ProposalSummary[]>([]),
    [page, setPage] = useState(0),
    [total, setTotal] = useState(0),
    [problem, setProblem] = useState(''),
    [reasons, setReasons] = useState<Record<string, string>>({}),
    [reviewed, setReviewed] = useState<string[]>([]);
  const { run, busy, error } = useBomOperation();
  useEffect(() => {
    const task = new AbortController();
    void readBomWorkspace(
      props.authority,
      {
        action: 'proposals',
        parent_part_number: props.parent,
        limit: 10,
        offset: page * 10,
      },
      task.signal,
    )
      .then((r) => {
        if (!task.signal.aborted && r.action === 'proposals') {
          setRows(r.rows);
          setTotal(r.total);
          setProblem('');
        }
      })
      .catch((e) => {
        if (!task.signal.aborted) setProblem(e.message);
      });
    return () => task.abort();
  }, [props.authority, props.parent, props.epoch, page]);
  return (
    <section className="bom-workflow-panel">
      <h3>{props.parent ? 'Change sets for ' + props.parent : 'Change sets for all BOMs'}</h3>
      {!rows.length && <p>No change sets on this page.</p>}
      {rows.map((p) => (
        <details key={p.proposal_id}>
          <summary>
            {p.kind} · {statusName(p.state)} · {p.effective_date} · {p.parents.length} BOMs
          </summary>
          <p>{p.reason}</p>
          <ChangeSetTimeline proposal={p} onOpen={props.onOpenProposals} />
          <ReplacementAudit rows={p.dispositions ?? []} />
          <ImportAudit rows={p.import_rows ?? []} />
          {p.parents.map((parent) => (
            <details key={parent.parent_part_number}>
              <summary>
                {parent.parent_part_number} · {parent.lines.length} proposed occurrences
              </summary>
              <div className="bom-workflow-scroll">
                <table aria-label={'Change set for ' + parent.parent_part_number}>
                  <thead>
                    <tr>
                      <th>Occurrence</th>
                      <th>Before</th>
                      <th>Proposed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {proposalChanges(
                      (p.before ?? {})[parent.parent_part_number] ?? [],
                      parent.lines,
                    ).map((row) => (
                      <tr key={row.id}>
                        <td>{row.label}</td>
                        <td>{row.before}</td>
                        <td>{row.after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          ))}
          {p.warnings.map((msg, i) => (
            <p key={i}>{msg}</p>
          ))}
          {p.state === 'applied' && !canReverse(p) && (
            <p>
              Reversal unavailable. Review the later save or ECN for each parent before making a new
              change.
            </p>
          )}
          {(p.state === 'staged' || canReverse(p)) && props.canApprove && (
            <>
              {p.state === 'applied' && (
                <p>
                  Reversal saves a new Preliminary for each parent. Verified releases and prior
                  decisions stay in history.
                </p>
              )}
              <label>
                Decision reason
                <input
                  maxLength={2000}
                  disabled={busy}
                  value={reasons[p.proposal_id] ?? ''}
                  onChange={(e) => setReasons({ ...reasons, [p.proposal_id]: e.target.value })}
                />
              </label>
              {!!p.warnings.length && (
                <label>
                  <input
                    type="checkbox"
                    checked={reviewed.includes(p.proposal_id)}
                    onChange={(e) =>
                      setReviewed(
                        e.target.checked
                          ? [...reviewed, p.proposal_id]
                          : reviewed.filter((id) => id !== p.proposal_id),
                      )
                    }
                  />
                  I reviewed the listed warnings.
                </label>
              )}
              <button
                disabled={
                  busy ||
                  props.dirty ||
                  !reasons[p.proposal_id]?.trim() ||
                  (!!p.warnings.length && !reviewed.includes(p.proposal_id))
                }
                onClick={() =>
                  void run(
                    (signal) =>
                      submitBomCommand(
                        props.authority,
                        {
                          action: p.state === 'staged' ? 'apply' : 'reverse',
                          proposal_id: p.proposal_id,
                          reason: reasons[p.proposal_id].trim(),
                          accept_warnings: reviewed.includes(p.proposal_id),
                        },
                        signal,
                      ),
                    (receipt) => {
                      checkedBulkReceipt(
                        receipt,
                        p.parents.map((parent) => parent.parent_part_number),
                        {
                          id: p.proposal_id,
                          action: p.state === 'staged' ? 'apply' : 'reverse',
                        },
                      );
                      setReasons({ ...reasons, [p.proposal_id]: '' });
                      setReviewed(reviewed.filter((id) => id !== p.proposal_id));
                      props.onChanged();
                      props.onRefresh();
                    },
                  )
                }
              >
                {p.state === 'staged' ? 'Approve and apply to Preliminary' : 'Reverse change set'}
              </button>
            </>
          )}
        </details>
      ))}
      {total > 10 && (
        <div>
          <button disabled={!page} onClick={() => setPage(page - 1)}>
            Previous sets
          </button>
          <button disabled={(page + 1) * 10 >= total} onClick={() => setPage(page + 1)}>
            Next sets
          </button>
        </div>
      )}
      <ErrorLine error={error || problem} />
    </section>
  );
}

function canReverse(proposal: ProposalSummary) {
  return (
    proposal.state === 'applied' &&
    (proposal.parent_progress ?? []).every(
      (row) => row.status === 'preliminary' && !row.later_revision && !row.verified_at,
    )
  );
}

function proposalChanges(before: CandidateLines['lines'], after: CandidateLines['lines']) {
  const saved = new Map(before.map((row, index) => [row.line_id, { row, index }]));
  const incoming = new Map(after.map((row, index) => [row.line_id, { row, index }]));
  function describe(item: { row: CandidateLines['lines'][number]; index: number } | undefined) {
    if (!item) return '—';
    const { row, index } = item;
    return [
      String(index + 1) + '. ' + row.part_number,
      'Qty ' + row.quantity,
      row.item_number && 'Item ' + row.item_number,
      row.reference,
      row.effective_from && 'From ' + row.effective_from,
      row.effective_to && 'Through ' + row.effective_to,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return [...new Set([...incoming.keys(), ...saved.keys()])].flatMap((id) => {
    const old = saved.get(id),
      next = incoming.get(id),
      left = describe(old),
      right = describe(next);
    return left === right
      ? []
      : [{ id, label: !old ? 'Add' : !next ? 'Remove' : 'Change', before: left, after: right }];
  });
}
