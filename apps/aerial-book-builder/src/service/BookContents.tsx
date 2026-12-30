import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, Copy, Pencil } from 'lucide-react';
import { sameBookBasis } from './bookBasis';
import {
  bookAnchorReader,
  BookPageUnavailable,
  confirmedBookType,
  createPageReader,
  restoreBookAnchor,
  type BookTreeLayout,
  type ConfirmedBookType,
} from './bookTree';
import { PartNumberLink, PartNumberList } from './PartNumberLink';
import { PartTypeAssignmentBadge, type PartTypeColors } from './PartTypeBadge';
import type { BookComponentPage, BookEditSelection, BookWorkResponse } from './generated/types.gen';
import { PartTypeCheckbox, togglePartRow, type PartTypeSelection } from './partTypeSelection';
import { prepareRowRange } from '../lib/rowSelection';
import './bookContents.css';

export type { BookTreeLayout, ConfirmedBookType } from './bookTree';
type BookContentsProps = {
  book: BookWorkResponse;
  treeId?: string;
  confirmedTypes?: ReadonlyMap<string, ConfirmedBookType>;
  refreshingTypes?: boolean;
  initialPage?: BookComponentPage | null;
  disabled: boolean;
  typeControlsDisabled?: boolean;
  partTypes?: PartTypeColors;
  typeSelection?: PartTypeSelection;
  forcedDraft?: string[];
  initialLayout?: BookTreeLayout;
  onForce: (parts: string[], selection: BookEditSelection, layout: () => BookTreeLayout) => void;
  onFindInInventory: (partNumber: string) => void;
  onAccessLost: () => void;
  onEditPart?: (number: string, capturedInInventory: boolean) => void;
};

type Tree = Omit<BookContentsProps, 'book' | 'onForce'> & {
  revision: string;
  onForce: (
    parts: string[],
    selection: BookEditSelection,
    readAnchor: () => BookTreeLayout['anchor'],
  ) => void;
  restoreAnchor: (row: HTMLTableRowElement | null) => void;
  readPage: ReturnType<typeof createPageReader>;
  packet: number;
  goToPacket: (value: number) => void;
  pageOffset: (path: string) => number;
  goToOffset: (path: string, value: number) => void;
  isExpanded: (path: string, depth: number) => boolean;
  toggle: (path: string) => void;
  resetExpansion: (mode: BookTreeLayout['expansion']['mode']) => void;
  showDetails: boolean;
  toggleDetails: () => void;
  copyPart: (part: string) => Promise<void>;
};

export default function BookContents(props: BookContentsProps) {
  return (
    <BookTree
      key={JSON.stringify([
        props.treeId ?? props.book.job_id,
        props.book.generation_id,
        props.book.context.instance_id,
        props.book.context.actor_sid,
      ])}
      {...props}
    />
  );
}

function BookTree({ book, initialPage, initialLayout, ...props }: BookContentsProps) {
  const reviewed = !!book.reviewed;
  const [source, setSource] = useState(() => ({
    book,
    reviewed,
    readPage: createPageReader(book, initialPage, props.onAccessLost),
  }));
  if (!sameBookBasis(source.book, book) || source.reviewed !== reviewed)
    setSource({
      book,
      reviewed,
      readPage: createPageReader(
        book,
        initialPage,
        props.onAccessLost,
        source.book.job_id !== book.job_id,
      ),
    });
  const { readPage } = source;
  const [packet, goToPacket] = useState(initialLayout?.packet ?? 0);
  const [showDetails, setShowDetails] = useState(initialLayout?.showDetails ?? true);
  const [offsets, setOffsets] = useState(() => initialLayout?.offsets ?? new Map<string, number>());
  const [copyNotice, setCopyNotice] = useState('');
  const [expansion, setExpansion] = useState<BookTreeLayout['expansion']>(
    () => initialLayout?.expansion ?? { mode: 'top', toggled: new Set() },
  );
  const layout = useRef<BookTreeLayout>({ packet, showDetails, expansion, offsets });
  useLayoutEffect(() => {
    layout.current = { packet, showDetails, expansion, offsets };
  }, [packet, showDetails, expansion, offsets]);
  const pendingAnchor = useRef(initialLayout?.anchor);
  const tree: Tree = {
    ...props,
    revision: book.policy_revision,
    initialLayout,
    readPage,
    packet,
    goToPacket,
    pageOffset: (path) => offsets.get(`${packet}:${path}`) ?? 0,
    goToOffset: (path, value) =>
      setOffsets((previous) => new Map(previous).set(`${packet}:${path}`, value)),
    onForce: (parts, selected, readAnchor) =>
      props.onForce(parts, selected, () => ({ ...layout.current, anchor: readAnchor() })),
    restoreAnchor: (row) => {
      const anchor = pendingAnchor.current;
      if (!anchor || !row) return;
      pendingAnchor.current = undefined;
      restoreBookAnchor(row, anchor);
    },
    isExpanded: (path, depth) =>
      (expansion.mode === 'all' || (depth === 0 && expansion.mode === 'top')) !==
      expansion.toggled.has(`${packet}:${path}`),
    toggle: (path) =>
      setExpansion((previous) => {
        const key = `${packet}:${path}`;
        const toggled = new Set(previous.toggled);
        if (toggled.has(key)) toggled.delete(key);
        else toggled.add(key);
        return { ...previous, toggled };
      }),
    resetExpansion: (mode) => setExpansion({ mode, toggled: new Set() }),
    showDetails,
    toggleDetails: () => setShowDetails((current) => !current),
    copyPart: async (part) => {
      try {
        await navigator.clipboard.writeText(part);
        setCopyNotice(`Copied ${part}.`);
      } catch {
        setCopyNotice(`Clipboard unavailable. Select ${part} and press Ctrl+C to copy it.`);
      }
    },
  };
  return (
    <section aria-label="Book components" className="service-book-contents" data-part-type-list>
      <div className="bom-heading">
        <h3>Bill of materials</h3>
        <span role="status" className="bom-copy-status">
          {copyNotice}
        </span>
      </div>
      <ComponentBranch key={packet} tree={tree} />
    </section>
  );
}

const quantityHeaders = ['Qty per', 'Required', 'Recorded on hand', 'Net need'];
const pageSize = 100;

function ComponentBranch({
  tree,
  path = '',
  depth = 0,
  parentPart,
  focusParent,
}: {
  tree: Tree;
  path?: string;
  depth?: number;
  parentPart?: string;
  focusParent?: () => void;
}) {
  const offset = tree.pageOffset(path);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{
    offset: number;
    attempt: number;
    reader: Tree['readPage'];
    revision?: string;
    page?: BookComponentPage;
    failed?: boolean;
  }>();
  const { readPage, packet, revision } = tree;
  useEffect(() => {
    const stop = new AbortController();
    void readPage(packet, path, offset, stop.signal).then(
      (page) => {
        if (!stop.signal.aborted) setResult({ offset, attempt, reader: readPage, revision, page });
      },
      (error: unknown) => {
        if (!stop.signal.aborted)
          setResult((previous) =>
            error instanceof BookPageUnavailable &&
            previous?.offset === offset &&
            previous.page &&
            previous.reader !== readPage
              ? { ...previous, attempt, failed: true }
              : { offset, attempt, reader: readPage, failed: true },
          );
      },
    );
    return () => stop.abort();
  }, [readPage, packet, path, offset, attempt, revision]);

  const current = result?.offset === offset ? result : undefined;
  const page = current?.page;
  const retryNotice = current?.failed && current.attempt === attempt && (
    <div role="alert">
      Unable to load components{parentPart && ` of ${parentPart}`}.
      {page && ' Showing the previous quantities.'}{' '}
      <button type="button" className="bom-control" onClick={() => retry(attempt + 1)}>
        Try again
      </button>
    </div>
  );
  const headers = [
    'Part number',
    'Description',
    'Part type',
    ...(tree.showDetails ? quantityHeaders : []),
    'Lead time',
    'Work Order',
    ...(tree.onEditPart ? ['Shared policy'] : []),
  ];
  const columns = headers.length;
  if (!page) {
    const notice = retryNotice || (
      <p role="status">Loading components{parentPart && ` of ${parentPart}`}…</p>
    );
    return depth ? (
      <tr>
        <td className="bom-branch-message" colSpan={columns}>
          {notice}
        </td>
      </tr>
    ) : (
      notice
    );
  }

  const currentPage = current?.reader === readPage;
  const rowTree = {
    ...tree,
    disabled: tree.disabled || !currentPage,
    typeControlsDisabled: (tree.typeControlsDisabled ?? tree.disabled) || !currentPage,
  };
  // Descendant pages refresh independently. Apply the receipt to this page only
  // while its rows are stale, and keep it available to slower child branches.
  const rows = page.rows.map((row, i) => {
    const rowPath = path ? `${path}/${offset + i}` : String(offset + i);
    const receipt = tree.confirmedTypes?.get(row.part_number.trim().toUpperCase());
    const confirmedType = confirmedBookType(receipt, current.revision);
    return (
      <ComponentRow
        key={rowPath + ':' + row.part_number}
        row={row}
        path={rowPath}
        depth={depth}
        tree={rowTree}
        confirmedType={confirmedType}
        selection={page.selection}
        focusParent={focusParent}
      />
    );
  });
  const pager = page.total > page.rows.length && (
    <div className="bom-controls">
      <button
        type="button"
        className="bom-control"
        disabled={!offset}
        aria-label={parentPart ? `Previous components of ${parentPart}` : undefined}
        onClick={() => tree.goToOffset(path, Math.max(0, offset - pageSize))}
      >
        Previous components
      </button>
      <span>
        {offset + 1}–{offset + page.rows.length} of {page.total}
      </span>
      <button
        type="button"
        className="bom-control"
        disabled={offset + page.rows.length >= page.total}
        aria-label={parentPart ? `Next components of ${parentPart}` : undefined}
        onClick={() => tree.goToOffset(path, offset + page.rows.length)}
      >
        Next components
      </button>
    </div>
  );
  if (depth)
    return (
      <>
        {rows}
        {retryNotice && (
          <tr>
            <td className="bom-branch-message" colSpan={columns}>
              {retryNotice}
            </td>
          </tr>
        )}
        {pager && (
          <tr>
            <td colSpan={columns}>{pager}</td>
          </tr>
        )}
      </>
    );

  return (
    <>
      <div className="book-caption">
        <div>
          <strong>
            <PartNumberLink partNumber={page.first_unit} />
            {page.unit_count > 1 && ` + ${page.unit_count - 1} more`}
          </strong>
          <p>
            {page.component_count} component rows in this Book · {page.shortage_count} short
            {page.work_order_count != null && (
              <>
                {' '}
                · {page.work_order_count} Work {page.work_order_count === 1 ? 'Order' : 'Orders'}
              </>
            )}
            {page.comment_count != null && <> · {page.comment_count} with part comments</>}
          </p>
        </div>
        {page.packet_count > 1 && (
          <div className="bom-controls">
            <button
              className="bom-control"
              disabled={packet === 0}
              onClick={() => tree.goToPacket(packet - 1)}
            >
              Previous packet
            </button>
            <span>
              Packet {packet + 1} of {page.packet_count}
            </span>
            <button
              className="bom-control"
              disabled={packet + 1 >= page.packet_count}
              onClick={() => tree.goToPacket(packet + 1)}
            >
              Next packet
            </button>
          </div>
        )}
      </div>
      {page.unit_parts && (
        <p className="bom-units">
          {page.sales_order && `Sales Order ${page.sales_order} · `}One of each:{' '}
          <PartNumberList parts={page.unit_parts} />
        </p>
      )}
      <div className="bom-controls">
        <button
          type="button"
          className="bom-control"
          aria-pressed={tree.showDetails}
          onClick={tree.toggleDetails}
        >
          {tree.showDetails ? 'Hide Details' : 'Show Details'}
        </button>
        {page.rows.some((row) => row.has_children) && (
          <>
            <button className="bom-control" onClick={() => tree.resetExpansion('top')}>
              Expand top level
            </button>
            <button
              className="bom-control"
              onClick={() => tree.resetExpansion('all')}
              title="Expand every branch on the displayed component pages. Use Next components to see other pages."
            >
              Expand all
            </button>
            <button className="bom-control" onClick={() => tree.resetExpansion('none')}>
              Collapse all
            </button>
          </>
        )}
      </div>
      <div className="bom-overflow">
        <table aria-label="Book bill of materials" className="bom-table">
          <thead>
            <tr>
              {headers.map((title) => (
                <th
                  scope="col"
                  className={quantityHeaders.includes(title) ? 'bom-number' : undefined}
                  key={title}
                >
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows
            ) : (
              <tr>
                <td colSpan={columns}>No components in this packet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {retryNotice}
      {pager}
    </>
  );
}

function ComponentRow({
  tree,
  confirmedType,
  row,
  path,
  depth,
  selection,
  focusParent,
}: {
  tree: Tree;
  confirmedType?: string | null;
  row: BookComponentPage['rows'][number];
  path: string;
  depth: number;
  selection: BookEditSelection;
  focusParent?: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const open = row.has_children && tree.isExpanded(path, depth);
  const parts = tree.forcedDraft ?? selection?.forced_work_order_part_numbers ?? [];
  const partNumber = row.part_number.trim().toUpperCase();
  const forced = parts.some((part) => part.trim().toUpperCase() === partNumber);
  return (
    <>
      <tr
        ref={
          tree.initialLayout?.anchor?.path === path &&
          tree.initialLayout.anchor.part === partNumber &&
          tree.initialLayout.packet === tree.packet
            ? tree.restoreAnchor
            : undefined
        }
        className="bom-part-row"
        data-row-checked={(selection && tree.typeSelection?.has(partNumber)) || undefined}
        onMouseDown={tree.typeSelection ? prepareRowRange : undefined}
        onClick={(event) => togglePartRow(event, tree.typeSelection)}
        data-depth={depth}
        aria-description={`Component level ${depth + 1}`}
      >
        <th scope="row">
          <div
            className="book-component"
            style={{ '--bom-depth': Math.min(depth, 14) } as CSSProperties}
          >
            {selection && tree.typeSelection && (
              <PartTypeCheckbox
                part={partNumber}
                selection={tree.typeSelection}
                disabled={tree.typeControlsDisabled}
              />
            )}
            {row.has_children ? (
              <button
                type="button"
                ref={button}
                className="bom-disclosure"
                aria-expanded={open}
                aria-label={`${open ? 'Hide' : 'View'} components of ${row.part_number}`}
                title={open ? 'Hide components' : 'View components'}
                onClick={() => tree.toggle(path)}
                onKeyDown={(event) => {
                  if (
                    (event.key === 'ArrowRight' && !open) ||
                    (event.key === 'ArrowLeft' && open)
                  ) {
                    event.preventDefault();
                    tree.toggle(path);
                  } else if (event.key === 'ArrowLeft' && focusParent) {
                    event.preventDefault();
                    focusParent();
                  }
                }}
              >
                {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
              </button>
            ) : (
              <span className="bom-disclosure-space" aria-hidden="true" />
            )}
            <button
              type="button"
              className="bom-inventory-part"
              aria-label={`Find ${row.part_number} in Inventory`}
              title={`Find ${row.part_number} in Inventory`}
              onClick={() => tree.onFindInInventory(row.part_number)}
            >
              {row.part_number}
            </button>
            <button
              type="button"
              className="bom-copy-part"
              aria-label={`Copy part number ${row.part_number}`}
              title="Copy part number"
              onClick={() => void tree.copyPart(row.part_number)}
            >
              <Copy aria-hidden="true" />
            </button>
          </div>
        </th>
        <td className="bom-description">{row.description}</td>
        <td>
          {confirmedType === null ? (
            <span role="status">Loading PCMRP type…</span>
          ) : (
            <PartTypeAssignmentBadge
              partNumber={row.part_number}
              typeName={confirmedType ?? row.ticket_type}
              partTypes={tree.partTypes}
              disabled={tree.typeControlsDisabled}
              onEdit={
                selection && tree.onEditPart
                  ? () => tree.onEditPart?.(row.part_number, row.lead_days != null)
                  : undefined
              }
            />
          )}
        </td>
        {tree.showDetails && (
          <>
            <td className="bom-number">{row.qty_per}</td>
            <td className="bom-number">{row.qty_required}</td>
            <td className="bom-number">{row.on_hand}</td>
            <td className={row.net_needed > 0 ? 'bom-number bom-short' : 'bom-number'}>
              {row.net_needed}
            </td>
          </>
        )}
        <td className="bom-lead">
          {row.lead_days == null ? 'Not captured' : `${row.lead_days} days`}
        </td>
        <td>
          {row.can_force_work_order && selection && (
            <label
              className="bom-include"
              title="Include this work order in this book even when net need is zero."
            >
              <input
                type="checkbox"
                disabled={tree.disabled || tree.refreshingTypes}
                aria-label={`Force WO for ${row.part_number}`}
                checked={forced}
                onChange={(event) => {
                  const row = event.currentTarget.closest('tr')!;
                  tree.onForce(
                    event.target.checked
                      ? [...parts, partNumber]
                      : parts.filter((part) => part.trim().toUpperCase() !== partNumber),
                    selection,
                    bookAnchorReader(row, path, partNumber),
                  );
                }}
              />
              Force WO
            </label>
          )}
        </td>
        {tree.onEditPart && (
          <td>
            {selection && (
              <button
                type="button"
                className="bom-control bom-edit"
                disabled={tree.typeControlsDisabled}
                aria-label={`Edit type or lead time for ${row.part_number}`}
                title="Edit type or lead time"
                onClick={() => tree.onEditPart?.(row.part_number, row.lead_days != null)}
              >
                <Pencil aria-hidden="true" />
              </button>
            )}
          </td>
        )}
      </tr>
      {open && (
        <ComponentBranch
          tree={tree}
          path={path}
          depth={depth + 1}
          parentPart={row.part_number}
          focusParent={() => button.current?.focus()}
        />
      )}
    </>
  );
}
