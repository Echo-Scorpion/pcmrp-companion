import { revisionName } from './bomRevisionLabel';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { useVirtualizer, type VirtualItem } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  GripVertical,
  Pencil,
  Replace,
  Search,
  X,
} from 'lucide-react';
import { BomReplaceComponent } from './BomReplaceComponent';
import { useBomRowDrag } from './useBomRowDrag';
import {
  editorBranch,
  retainedBranches,
  withoutDescendants,
  type BranchView,
} from './bomEditorPaths';
import type { BomSearchOwner } from './bomPartSearch';
import { openBom, type EngineeringBom } from './engineeringBomClient';
import { BomPartType } from './BomPartTypes';
import { PartNumberLink } from './PartNumberLink';
import {
  visibleLines,
  componentMatches,
  branchChoices,
  type BomBranchChoice,
  lineQuantity,
  type Branch,
  type EditableLine,
  type VisibleLine,
} from './engineeringBomLines';

type Authority = Parameters<typeof openBom>[0];
export type FocusBomLine = (key: string, control?: 'quantity' | 'move') => void;
export type TableBookmark = BranchView & {
  focusKey?: string;
  top: number;
  left: number;
  measurements: VirtualItem[];
  atEnd: boolean;
};
type Props = {
  navigation: Ref<() => TableBookmark>;
  focusLine: Ref<FocusBomLine>;
  active: boolean;
  initial?: TableBookmark;
  selectedKey?: string;
  onInspect: (entry: VisibleLine) => void;
  onCloseBranch: (prefix: string) => void;
  onBranchChoices: (choices: BomBranchChoice[]) => void;
  bom: EngineeringBom;
  rows: EditableLine[];
  authority: Authority;
  editable: boolean;
  busy: boolean;
  onQuantity: (id: string, value: string) => void;
  onRemove: (id: string) => void;
  owner: BomSearchOwner;
  onReplace: (line: EditableLine) => void;
  onMoveTo: (id: string, index: number) => void;
  onOpen: (part: string) => void;
  onOpenPart?: (part: string) => void;
};
export default function EngineeringBomTable({
  bom,
  navigation,
  focusLine,
  active,
  initial,
  selectedKey,
  onInspect,
  onCloseBranch,
  onBranchChoices,
  rows,
  authority,
  editable,
  busy,
  owner,
  onReplace,
  onMoveTo,
  onQuantity,
  onRemove,
  onOpen,
  onOpenPart,
}: Props) {
  const [expanded, setExpanded] = useState(() => initial?.expanded ?? new Set<string>());
  const [draftBranches, setDraftBranches] = useState(
    () => initial?.draftBranches ?? new Set<string>(),
  );
  const [branches, setBranches] = useState(() => initial?.branches ?? new Map<string, Branch>());
  const tasks = useRef(new Map<string, AbortController>());
  const [replaceKey, setReplaceKey] = useState('');
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTrigger = useRef<HTMLButtonElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<{ key: string; control?: 'quantity' | 'move' } | undefined>(
    () => (initial?.focusKey ? { key: initial.focusKey } : undefined),
  );
  const focused = useRef<typeof focus>(undefined);
  useImperativeHandle(focusLine, () => (key, control) => setFocus({ key, control }), []);
  const drag = useBomRowDrag(rows, active && editable && !busy, onMoveTo);
  const [lastRows, setLastRows] = useState(rows);
  if (lastRows !== rows) {
    setLastRows(rows);
    setExpanded(retainedBranches(lastRows, rows, expanded));
    setDraftBranches(retainedBranches(lastRows, rows, draftBranches));
    if (replaceKey && !retainedBranches(lastRows, rows, new Set([replaceKey])).size)
      setReplaceKey('');
  }
  useEffect(() => {
    const pending = tasks.current;
    return () => {
      for (const task of pending.values()) task.abort();
    };
  }, []);
  const visible = visibleLines(bom.parent_part_number, rows, expanded, branches, draftBranches);
  const [query, setQuery] = useState('');
  const [matchKey, setMatchKey] = useState('');
  const matches = componentMatches(visible, query);
  const cursor = Math.max(
    0,
    matches.findIndex((index) => visible[index].key === matchKey),
  );
  const match = matches[cursor];
  function stepMatch(direction: number) {
    if (!matches.length) return;
    const next = matches[(cursor + direction + matches.length) % matches.length];
    setMatchKey(visible[next].key);
  }
  const chosenVersions = JSON.stringify(branchChoices(visible, expanded, branches, draftBranches));
  useLayoutEffect(
    () => onBranchChoices(JSON.parse(chosenVersions)),
    [chosenVersions, onBranchChoices],
  );
  const virtualized = visible.length > 80;
  // TanStack's virtualizer owns the scroll subscription and row measurements.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({
    count: virtualized ? visible.length : 0,
    getScrollElement: () => viewport.current,
    getItemKey: (index) => visible[index].key,
    estimateSize: () => 52,
    initialOffset: initial?.top ?? 0,
    initialMeasurementsCache: initial?.measurements,
    overscan: 10,
  });
  useLayoutEffect(() => {
    const grid = viewport.current;
    if (!active || !grid || match === undefined) return;
    if (virtualized) virtual.scrollToIndex(match, { align: 'center' });
    else
      grid
        .querySelector<HTMLElement>('tr[data-index="' + match + '"]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, query, match, matchKey, virtual, virtualized]);
  useLayoutEffect(() => {
    const field = replaceKey ? replaceInput.current : replaceTrigger.current;
    if (!field?.isConnected) return;
    field.focus({ preventScroll: true });
    if (!replaceKey) replaceTrigger.current = null;
    // An inline form changes the measured row height. Reveal the focused control
    // after the virtualizer has adjusted the scroll position for that change.
    const reveal = () => {
      const grid = viewport.current;
      if (!grid || document.activeElement !== field) return;
      const bounds = grid.getBoundingClientRect();
      const header = grid.querySelector('thead th')?.getBoundingClientRect();
      const control = field.getBoundingClientRect();
      if (
        control.top < (header?.bottom ?? bounds.top) ||
        control.bottom > Math.min(bounds.bottom, window.innerHeight) ||
        control.left < bounds.left ||
        control.right > bounds.right
      ) {
        field.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    };
    const row = field.closest('tr');
    if (!row) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(reveal);
    });
    observer.observe(row);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [replaceKey]);
  useLayoutEffect(() => {
    if (initial && viewport.current) {
      viewport.current.scrollTop = initial.atEnd ? viewport.current.scrollHeight : initial.top;
      viewport.current.scrollLeft = initial.left;
    }
  }, [initial]);
  // A long table can need a second layout after scrolling before the target
  // row exists. Consume the request once so typing and scrolling keep focus.
  useLayoutEffect(() => {
    const grid = viewport.current;
    if (!active || !grid || !focus || focus === focused.current) return;
    const index = visible.findIndex((row) => row.key === focus.key);
    if (index < 0) {
      focused.current = focus;
      return;
    }
    const row = grid.querySelector<HTMLElement>('tr[data-index="' + index + '"]');
    if (!row) {
      if (virtualized) virtual.scrollToIndex(index, { align: 'center' });
      return;
    }
    const control =
      focus.control === 'quantity' ? '.bom-quantity' : focus.control === 'move' ? '.bom-drag' : '';
    const target = control ? (row.querySelector<HTMLElement>(control) ?? row) : row;
    focused.current = focus;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  useImperativeHandle(
    navigation,
    () => () => ({
      expanded,
      draftBranches,
      branches: new Map(
        [...branches].map(([part, branch]) => [
          part,
          branch.status === 'loading'
            ? { status: 'error', message: 'Sub-BOM loading was interrupted.' }
            : branch,
        ]),
      ),
      // Restoring the measured heights avoids shifting rows after opening a child or its drawing.
      measurements: virtual.measurementsCache,
      atEnd:
        !!viewport.current &&
        viewport.current.scrollTop > 0 &&
        viewport.current.scrollHeight -
          viewport.current.clientHeight -
          viewport.current.scrollTop <=
          2,
      top: viewport.current?.scrollTop ?? 0,
      left: viewport.current?.scrollLeft ?? 0,
    }),
    [expanded, branches, draftBranches, virtual],
  );
  function updateBranch(part: string, value: Branch) {
    setBranches((prev) => new Map(prev).set(part, value));
  }
  function load(part: string) {
    if (tasks.current.has(part)) return;
    const task = new AbortController();
    tasks.current.set(part, task);
    updateBranch(part, { status: 'loading' });
    void openBom(authority, part, task.signal)
      .then((result) => {
        if (task.signal.aborted) return;
        updateBranch(part, editorBranch(result));
      })
      .catch((e) => {
        if (!task.signal.aborted)
          updateBranch(part, {
            status: 'error',
            message: e instanceof Error ? e.message : 'Could not open this sub-BOM.',
          });
      })
      .finally(() => {
        if (tasks.current.get(part) === task) tasks.current.delete(part);
      });
  }
  function toggle(entry: VisibleLine) {
    const next = new Set(expanded);
    if (next.has(entry.key)) {
      next.delete(entry.key);
      onCloseBranch(entry.key);
    } else {
      next.add(entry.key);
      if (branches.get(entry.line.part_number)?.status !== 'ready') load(entry.line.part_number);
    }
    setExpanded(next);
  }
  function render(entry: VisibleLine, index: number) {
    const { line, key, depth, ordinal, cyclic, note } = entry;
    const id = line.part_number;
    const open = expanded.has(key);
    const branch = branches.get(id);
    const editableRow = editable && depth === 0;
    const replacing = editableRow && !busy && replaceKey === key;
    const pendingPart = !!line.component_requirement && line.component_request?.kind === 'part';
    const action = pendingPart ? 'Open part ' + id : 'Open BOM for ' + id;
    return (
      <tr
        key={key}
        data-index={index}
        data-found={index === match || undefined}
        data-stripe={index % 2}
        ref={virtualized ? virtual.measureElement : undefined}
        aria-rowindex={index + 2}
        data-level={depth ? 'child' : 'root'}
        data-move-id={editableRow && !busy ? line.line_id : undefined}
        data-selected={key === selectedKey}
        aria-selected={key === selectedKey}
        data-drop={
          editableRow && drag.edge?.id === line.line_id
            ? drag.edge.after
              ? 'after'
              : 'before'
            : undefined
        }
        tabIndex={0}
        aria-label={'Line ' + ordinal + ', ' + id}
        aria-description={
          depth
            ? 'Line ' + entry.positions?.join('.') + ' in ' + entry.path.slice(0, -1).join(' then ')
            : undefined
        }
        onClick={(event) => {
          if (!(event.target as Element).closest('button,input,select,textarea,a'))
            onInspect(entry);
        }}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) {
            event.preventDefault();
            onInspect(entry);
          }
        }}
      >
        <td className="bom-item">
          <div className="bom-number-cell">
            {editableRow && (
              <button
                type="button"
                className="bom-drag"
                disabled={busy}
                aria-label={'Move ' + id + ' (line ' + ordinal + ')'}
                title="Drag to reorder, or press Alt + Up or Down"
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                onPointerDown={(e) => drag.start(e, line.line_id, viewport.current)}
                onKeyDown={(e) => {
                  if (
                    active &&
                    !busy &&
                    e.altKey &&
                    (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                  ) {
                    e.preventDefault();
                    const target = ordinal - 1 + (e.key === 'ArrowUp' ? -1 : 1);
                    if (target < 0 || target >= rows.length) return;
                    setFocus({ key, control: 'move' });
                    onMoveTo(line.line_id, target);
                  }
                }}
              >
                <GripVertical size={15} />
              </button>
            )}
            {line.item_number || '—'}
          </div>
        </td>
        <th scope="row" colSpan={replacing ? 7 : 1}>
          <div className="bom-component" style={{ paddingInlineStart: Math.min(depth, 12) * 18 }}>
            {(line.has_children || open) && !cyclic ? (
              <button
                type="button"
                className="bom-icon"
                aria-expanded={open}
                aria-label={(open ? 'Collapse ' : 'Expand ') + id}
                onClick={() => toggle(entry)}
              >
                {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </button>
            ) : (
              <span className="bom-indent" />
            )}
            <div>
              <div className="bom-component-identity">
                {line.component_requirement ? (
                  <span className="bom-part">{id}</span>
                ) : (
                  <PartNumberLink className="bom-part" partNumber={id} />
                )}
                {editableRow && (
                  <button
                    type="button"
                    disabled={busy}
                    className="bom-icon bom-inline-replace"
                    aria-label={'Replace part number ' + id + ' (line ' + ordinal + ')'}
                    title="Change part number"
                    aria-expanded={replaceKey === key}
                    onClick={(event) => {
                      replaceTrigger.current = event.currentTarget;
                      setReplaceKey(replaceKey === key ? '' : key);
                    }}
                  >
                    <Replace size={14} />
                  </button>
                )}
              </div>
              <small>{line.description}</small>
              {replacing && (
                <BomReplaceComponent
                  inputRef={replaceInput}
                  entry={entry}
                  owner={owner}
                  authority={authority}
                  onClose={() => setReplaceKey('')}
                  onChange={(replacement) => {
                    if (open) toggle(entry);
                    onReplace(replacement);
                  }}
                />
              )}
              {open && branch?.status === 'ready' && branch.alternative && (
                <select
                  aria-label={'Child BOM version for ' + id + ' (line ' + ordinal + ')'}
                  value={draftBranches.has(key) ? 'draft' : 'source'}
                  onChange={(e) => {
                    const next = withoutDescendants(draftBranches, key);
                    setExpanded(withoutDescendants(expanded, key));
                    if (e.target.value === 'draft') next.add(key);
                    else next.delete(key);
                    setDraftBranches(next);
                    onCloseBranch(key);
                  }}
                >
                  <option value="source">pc/MRP source {branch.alternative.sourceRevision}</option>
                  <option value="draft">
                    {revisionName(branch.alternative.revisionLabel)}
                    {branch.alternative.stale ? ' · older source' : ''}
                  </option>
                </select>
              )}
              {cyclic && <small>Already in this branch</small>}
              {note && (
                <small role="status">
                  {note}{' '}
                  {branch?.status === 'error' && (
                    <button className="bom-link" onClick={() => load(id)}>
                      Retry
                    </button>
                  )}
                </small>
              )}
            </div>
          </div>
        </th>
        {!replacing && (
          <>
            <td>
              {editableRow ? (
                <input
                  className="bom-quantity"
                  inputMode="decimal"
                  disabled={busy}
                  aria-label={'Quantity for ' + id + ' (line ' + ordinal + ')'}
                  aria-invalid={lineQuantity(line.quantity) === null}
                  value={line.quantity}
                  onChange={(e) => onQuantity(line.line_id, e.target.value)}
                />
              ) : (
                line.quantity
              )}
            </td>
            <td>{line.unit || '—'}</td>
            <td>
              <BomPartType
                part={id}
                type={line.part_category}
                inventoryPart={!line.component_requirement}
              />
            </td>
            <td className="bom-ref">{line.reference || '—'}</td>
            <td className="bom-validity">
              {line.effective_from || line.effective_to
                ? [line.effective_from, line.effective_to ? 'Through ' + line.effective_to : null]
                    .filter(Boolean)
                    .map((s, i) => <span key={i}>{s}</span>)
                : '—'}
            </td>
            <td>
              <div className="bom-actions">
                {!cyclic &&
                  (!pendingPart || (onOpenPart && line.component_requirement !== 'capture')) && (
                    <button
                      type="button"
                      className="bom-icon"
                      title={action}
                      aria-label={action}
                      onClick={() => (pendingPart ? onOpenPart?.(id) : onOpen(id))}
                    >
                      <Pencil size={15} />
                    </button>
                  )}
                {editableRow && (
                  <button
                    type="button"
                    className="bom-icon"
                    title="Remove component"
                    disabled={busy}
                    aria-label={'Remove ' + id + ' (line ' + ordinal + ')'}
                    onClick={() => onRemove(line.line_id)}
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </td>
          </>
        )}
      </tr>
    );
  }
  const items = virtualized ? virtual.getVirtualItems() : [];
  const spacer = (height: number) =>
    height > 0 && (
      <tr aria-hidden="true">
        <td colSpan={8} style={{ height, padding: 0, border: 0 }} />
      </tr>
    );
  return (
    <div className="bom-searchable-grid">
      {!!rows.length && (
        <div className="bom-line-search">
          <label className="bom-search">
            <Search size={15} aria-hidden />
            <input
              type="search"
              aria-label="Find in components"
              placeholder="Find part, description, item or reference"
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                setMatchKey('');
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape' && query) {
                  event.stopPropagation();
                  event.preventDefault();
                  setQuery('');
                  setMatchKey('');
                } else if (event.key === 'Enter' && matches.length) {
                  event.preventDefault();
                  stepMatch(event.shiftKey ? -1 : 1);
                }
              }}
            />
          </label>
          <span role="status">
            {!query.trim()
              ? 'Search this level and expanded assemblies'
              : !matches.length
                ? 'No matching components'
                : cursor +
                  1 +
                  ' of ' +
                  matches.length +
                  (matches.length === 1 ? ' match' : ' matches')}
          </span>
          {!!query.trim() && (
            <>
              <button
                type="button"
                className="bom-icon"
                aria-label="Previous component match"
                title="Previous match (Shift + Enter)"
                disabled={matches.length < 2}
                onClick={() => stepMatch(-1)}
              >
                <ChevronUp size={17} />
              </button>
              <button
                type="button"
                className="bom-icon"
                aria-label="Next component match"
                title="Next match (Enter)"
                disabled={matches.length < 2}
                onClick={() => stepMatch(1)}
              >
                <ChevronDown size={17} />
              </button>
              {match !== undefined && (
                <button
                  type="button"
                  className="settings-button"
                  onClick={() => setFocus({ key: visible[match].key })}
                >
                  Go to line {visible[match].positions?.join('.')}
                </button>
              )}
            </>
          )}
        </div>
      )}
      <div
        className="bom-grid"
        ref={viewport}
        tabIndex={0}
        role="region"
        aria-label="BOM components"
      >
        <span role="status" className="sr-only">
          {focus?.control === 'move' &&
            visible.find((row) => row.key === focus.key)?.ordinal &&
            'Selected line ' +
              visible.find((row) => row.key === focus.key)?.ordinal +
              ' of ' +
              rows.length}
        </span>
        <table aria-rowcount={visible.length + 1}>
          <thead>
            <tr>
              <th>Item</th>
              <th>Component</th>
              <th>Qty per parent</th>
              <th>Unit</th>
              <th>Part category</th>
              <th>Reference / instructions</th>
              <th>Effective dates</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {virtualized ? (
              <>
                {spacer(items[0]?.start ?? 0)}
                {items.map((item) => render(visible[item.index], item.index))}
                {spacer(virtual.getTotalSize() - (items.at(-1)?.end ?? 0))}
              </>
            ) : (
              visible.map(render)
            )}
          </tbody>
        </table>
        {!rows.length && (
          <p className="bom-empty">
            {editable
              ? 'No components yet. Search above to add the first one.'
              : 'This BOM has no components.'}
          </p>
        )}
      </div>
    </div>
  );
}
