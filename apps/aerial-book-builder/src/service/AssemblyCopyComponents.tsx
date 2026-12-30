import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, RotateCcw, Search } from 'lucide-react';
import { BomPartPicker } from './BomPartPicker';
import { EngineeringPartTypeSelect } from './EngineeringPartTypeSelect';
import type { LookupOwner } from './inventoryLookup';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import {
  choosePart,
  lineEdit,
  type CopyDraft,
  type CopyPlan,
  type CopyRow,
  type CopyTree,
  type LineEdit,
  type Placement,
} from './assemblyCopy';
import { CopyPath, Effectivity } from './AssemblyCopyReview';
import type { CopyBranch } from './generated/types.gen';
import type { MarkedBranch } from './DirectCopyPreview';
import { copyReferenceIssue } from './assemblyCopyIdentity';

type PickerProps = {
  owner: LookupOwner;
  authority: Parameters<typeof readBomWorkspace>[0];
  disabled: boolean;
  draft: CopyDraft;
  plan: CopyPlan;
  onEdit: (row: CopyRow, edit: LineEdit | null) => void;
  onChecking: (checking: boolean) => void;
};

function Inspector({
  row,
  owner,
  authority,
  disabled,
  draft,
  plan,
  onEdit,
  onChecking,
}: PickerProps & { row: CopyRow }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lookup = useRef<AbortController | null>(null);
  useEffect(() => () => lookup.current?.abort(), []);
  const edit = lineEdit(draft, row);
  const line = row.line;
  const referenceId = useId();
  const referenceIssue = edit.reference !== line.reference && copyReferenceIssue(edit.reference);
  const unit = edit.replacement?.unit ?? line.unit;
  const different = unit.toUpperCase() !== line.unit.toUpperCase();
  const usage = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (different && !disabled && !busy && !edit.quantity) usage.current?.focus();
  }, [different, disabled, busy, edit.quantity]);
  const nested = plan.affected.has(row.key);
  const parent = row.ancestors.at(-1)!;
  const selected = [...row.ancestors, ...(row.assembly ? [row.assembly] : [])];
  async function replace(number: string) {
    if (disabled || busy) return;
    setError('');
    if (!line.unit) {
      setError('The original stock unit is missing. Check Inventory before replacing this line.');
      return;
    }
    if (line.part_number === number || row.ancestors.some((item) => item.part_number === number)) {
      setError('Choose a different part outside this path.');
      return;
    }
    const read = new AbortController();
    lookup.current = read;
    setBusy(true);
    onChecking(true);
    try {
      const details = await readBomWorkspace(
        authority,
        { action: 'part_detail', part_number: number, for_copy: true },
        read.signal,
      );
      if (read.signal.aborted) return;
      const part = details.current;
      if (!part || !part.unit || details.part_number !== number)
        throw new Error('Choose a current Inventory part with a stock unit.');
      onEdit(
        row,
        choosePart(row, edit, {
          number,
          hasChildren: details.has_bom,
          description: part.description,
          unit: part.unit,
          part_type: part.part_type ?? '',
          part_kind: part.part_kind ?? 'P',
          fingerprint: details.source_fingerprint,
        }),
      );
    } catch (e) {
      if (!read.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not check this replacement.');
    } finally {
      if (!read.signal.aborted) {
        setBusy(false);
        onChecking(false);
      }
    }
  }
  return (
    <aside className="ac-inspector" aria-label="Selected occurrence">
      <CopyPath node={row} />
      <h3>
        {line.part_number} · {line.description}
      </h3>
      <p>
        Item {line.item_number || '—'} · {line.quantity} {line.unit} per {parent.part_number}
      </p>
      <Effectivity line={line} />
      {selected.map(
        (a) =>
          a.parents.length > 0 && (
            <div key={a.part_number} className="ac-shared">
              <b>{a.part_number}</b> used by {a.parents.slice(0, 4).join(', ')}
              {a.parents.length > 4 && (
                <details>
                  <summary>{a.parents.length - 4} more parents</summary>
                  {a.parents.slice(4).join(', ')}
                </details>
              )}
            </div>
          ),
      )}
      {nested ? (
        <p className="ac-status">
          A new assembly is needed for the changes inside this occurrence.
        </p>
      ) : (
        <BomPartPicker
          key={row.key}
          label="Replacement part"
          owner={owner}
          onAccessLost={authority.onAccessLost}
          disabled={disabled || busy}
          onPick={(part) => void replace(part.partno)}
        />
      )}
      {busy && <p role="status">Checking part…</p>}
      {error && <p role="alert">{error}</p>}
      {edit.replacement && (
        <div className="ac-choice">
          <strong>
            {line.part_number} <ArrowRight size={14} aria-label="to" /> {edit.replacement.number}
          </strong>
          <div>{edit.replacement.description}</div>
          <span>
            {edit.replacement.part_type} · {unit}
          </span>
        </div>
      )}
      {different && (
        <p className="ac-warning">
          Stock unit changed from {line.unit} to {unit}. Enter the quantity in {unit}.
        </p>
      )}
      <label>
        Usage per {parent.part_number} ({unit || 'unit unrecorded'})
        <input
          ref={usage}
          inputMode="decimal"
          value={edit.quantity}
          disabled={disabled || busy}
          onChange={(event) => onEdit(row, { ...edit, quantity: event.target.value })}
        />
      </label>
      <label>
        Component reference
        <textarea
          rows={2}
          maxLength={16384}
          disabled={disabled || busy}
          aria-invalid={!!referenceIssue}
          aria-describedby={referenceIssue ? referenceId : undefined}
          value={edit.reference}
          onChange={(event) => onEdit(row, { ...edit, reference: event.target.value })}
        />
      </label>
      {referenceIssue && <small id={referenceId}>{referenceIssue}.</small>}
      {draft.edits[row.key] && (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => {
            setError('');
            onEdit(row, null);
          }}
        >
          <RotateCcw size={14} /> Keep original line
        </button>
      )}
    </aside>
  );
}

export function CopyComponents({
  tree,
  marked,
  ...props
}: PickerProps & { tree: CopyTree; marked: MarkedBranch[] }) {
  const [onlyMarked, setOnlyMarked] = useState(!!marked.length);
  const markedIds = new Set(marked.map(({ id }) => id));
  const [selected, setSelected] = useState('');
  const [filter, setFilter] = useState('');
  const [changedOnly, setChangedOnly] = useState(false);
  const [page, setPage] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const rowId = useId();
  useEffect(() => {
    search.current?.focus();
  }, []);
  function showAll() {
    setOnlyMarked(false);
    setChangedOnly(false);
    setFilter('');
    setPage(0);
    search.current?.focus();
  }
  const words = filter.toUpperCase().trim().split(/\s+/);
  const rows = tree.rows.filter((row) => {
    if (onlyMarked && marked.length && (row.path.length < 2 || !markedIds.has(row.path[0])))
      return false;
    if (changedOnly && !props.plan.changedKeys.has(row.key)) return false;
    for (let n = 1; n < row.path.length; n++) {
      if (props.draft.edits[JSON.stringify(row.path.slice(0, n))]?.replacement) return false;
    }
    const replacement = props.draft.edits[row.key]?.replacement;
    const text = [
      row.line.part_number,
      row.line.description,
      row.line.reference,
      props.draft.edits[row.key]?.reference,
      row.positions.join('.'),
      ...row.ancestors.map((parent) => parent.part_number),
      replacement?.number,
      replacement?.description,
    ]
      .join(' ')
      .toUpperCase();
    return words.every((term) => text.includes(term));
  });
  const size = 40;
  const index = Math.min(page, Math.max(0, Math.ceil(rows.length / size) - 1));
  const visible = rows.slice(index * size, (index + 1) * size);
  const current = visible.find((row) => row.key === selected) ?? visible[0];
  return (
    <div className="ac-components">
      <section className="ac-search">
        <div className="ac-filter">
          <label>
            <Search size={15} aria-hidden />
            <input
              ref={search}
              type="search"
              disabled={props.disabled}
              aria-label="Find a component"
              placeholder="Part, description, position or reference"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setPage(0);
              }}
            />
          </label>
          <button
            type="button"
            disabled={props.disabled}
            aria-pressed={changedOnly}
            onClick={() => {
              setChangedOnly(!changedOnly);
              setPage(0);
            }}
          >
            Edited ({props.plan.changed.length})
          </button>
          {!!marked.length && (
            <button
              type="button"
              aria-pressed={onlyMarked}
              disabled={props.disabled}
              onClick={() => {
                setOnlyMarked(!onlyMarked);
                setPage(0);
              }}
            >
              Marked branches
            </button>
          )}
        </div>
        <div className="ac-rows" key={index + '-' + filter} aria-label="Component occurrences">
          {visible.map((row, i) => {
            const edit = props.plan.changedKeys.has(row.key)
              ? props.draft.edits[row.key]
              : undefined;
            const line = row.line;
            const descriptionId = rowId + '-' + (index * size + i);
            const reference = edit?.reference ?? line.reference;
            const change = edit
              ? edit.replacement?.number || 'Edited'
              : props.plan.affected.has(row.key)
                ? 'Copy'
                : '';
            return (
              <button
                type="button"
                disabled={props.disabled}
                key={row.key}
                onClick={() => setSelected(row.key)}
                aria-pressed={current?.key === row.key}
                aria-label={'Edit position ' + row.positions.join('.') + ' ' + line.part_number}
                aria-describedby={
                  change ? descriptionId + ' ' + descriptionId + '-change' : descriptionId
                }
              >
                <span className="ac-position">{row.positions.join('.')}</span>
                <span id={descriptionId}>
                  <b>{line.part_number}</b> · {line.description}
                  <small>
                    Item {line.item_number || '—'} in {row.ancestors.at(-1)!.part_number} ·{' '}
                    {line.quantity} {line.unit}
                  </small>
                  {reference && (
                    <small className="ac-reference" title={reference}>
                      {reference}
                    </small>
                  )}
                </span>
                {change && <em id={descriptionId + '-change'}>{change}</em>}
              </button>
            );
          })}
          {!visible.length && (
            <div className="ac-no-results">
              <p role="status">No matching positions. Your edits are still here.</p>
              <button type="button" disabled={props.disabled} onClick={showAll}>
                Show all positions
              </button>
            </div>
          )}
        </div>
        <div className="ac-paging">
          <span role="status">
            {rows.length > size && (
              <>
                {index * size + 1}–{index * size + visible.length} of{' '}
              </>
            )}
            {rows.length} {rows.length === 1 ? 'occurrence' : 'occurrences'} · All dates
          </span>
          {rows.length > size && (
            <>
              <button
                type="button"
                disabled={props.disabled || index === 0}
                onClick={() => setPage(index - 1)}
              >
                Previous
              </button>
              {index + 1} / {Math.ceil(rows.length / size)}
              <button
                type="button"
                disabled={props.disabled || (index + 1) * size >= rows.length}
                onClick={() => setPage(index + 1)}
              >
                Next
              </button>
            </>
          )}
        </div>
      </section>
      {current && <Inspector key={current.key} row={current} {...props} />}
    </div>
  );
}

export function CopyNumbers({
  plan,
  canAssignType,
  disabled,
  onChange,
  conflicts,
}: {
  plan: CopyPlan;
  canAssignType: boolean;
  disabled: boolean;
  conflicts: string[];
  onChange: (node: Placement, change: Partial<CopyBranch>) => void;
}) {
  const fields = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (disabled) return;
    const first =
      fields.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]') ??
      fields.current?.querySelector('input');
    first?.focus();
  }, [disabled]);
  return (
    <div className="ac-numbers" ref={fields}>
      <p>
        Give each position below its own unused part number. Other components keep their numbers.
      </p>
      {plan.placements.map((node, i) => {
        const branch = plan.branches[i],
          original = node.assembly!;
        const source = original.part_number + ' at ' + node.positions.join('.');
        const issues = plan.identityIssues[i];
        const numberIssue = conflicts.includes(branch.new_part_number.trim().toUpperCase())
          ? 'This number is in use. Enter another.'
          : issues.number;
        const numberId = id + '-number-' + i;
        const descriptionId = id + '-description-' + i;
        return (
          <fieldset key={node.key} disabled={disabled}>
            <legend>
              <CopyPath node={node} />
            </legend>
            <div className="ac-identity">
              <div>
                <label htmlFor={numberId}>
                  {i === 0 ? 'New root number' : 'New number for ' + source}
                </label>
                <input
                  id={numberId}
                  required
                  autoComplete="off"
                  maxLength={31}
                  value={branch.new_part_number}
                  aria-invalid={!!numberIssue}
                  aria-describedby={numberIssue ? numberId + '-issue' : undefined}
                  onChange={(e) =>
                    onChange(node, { new_part_number: e.target.value.toUpperCase() })
                  }
                />
                {numberIssue && <small id={numberId + '-issue'}>{numberIssue}</small>}
              </div>
              <div>
                <label htmlFor={descriptionId}>
                  {i === 0 ? 'Root description' : 'Description for ' + source}
                </label>
                <input
                  id={descriptionId}
                  required
                  maxLength={90}
                  value={branch.description}
                  aria-invalid={!!issues.description}
                  aria-describedby={issues.description ? descriptionId + '-issue' : undefined}
                  onChange={(e) => onChange(node, { description: e.target.value })}
                />
                {issues.description && (
                  <small id={descriptionId + '-issue'}>{issues.description}</small>
                )}
              </div>
              <EngineeringPartTypeSelect
                value={branch.part_type ?? ''}
                disabled={disabled || !canAssignType}
                onChange={(value) => onChange(node, { part_type: value || null })}
              />
            </div>
            <p>
              Original · {original.description} · {original.part_type || 'Automatic'} ·{' '}
              {original.unit || 'Unit unrecorded'} · Revision {original.revision || 'unrecorded'}
            </p>
          </fieldset>
        );
      })}
    </div>
  );
}
