import { catalogSearchDelay } from './catalogSearchDelay';
import { useWorkConfirmation } from './sessionWork';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardList, ListFilter, Package, Plus, Search } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { InventoryLookupResults } from './InventoryLookupResults';
import { InventorySearchFields } from './InventorySearchFields';
import { invalidStockRange } from './inventoryLookup';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { hasPermission, UserAccessContext } from './userAccess';
import type { InventorySession } from './inventorySession';
import type { InventoryQuery, PartEcn } from './generated/types.gen';
import { useBomOwner } from './useBomOwner';
import EngineeringPartDialog, { type PartIntent } from './EngineeringPartDialog';
import PartTypeBadge from './PartTypeBadge';
import './engineeringBom.css';
import './engineeringParts.css';

type Props = {
  session: InventorySession;
  active: boolean;
  initialPart?: string;
  initialRequest?: number;
  initialWarnings?: string[];
  onOpenEcns: (number?: string, proposalId?: string) => void;
  refreshEpoch?: number;
};
type Authority = Parameters<typeof readBomWorkspace>[0];

function PreliminaryParts({
  authority,
  search,
  onOpen,
}: {
  authority: Authority;
  search: string;
  onOpen: (number: string) => void;
}) {
  const [rows, setRows] = useState<PartEcn[]>([]);
  const [total, setTotal] = useState<number>();
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const task = new AbortController();
    const timer = setTimeout(
      () => {
        setBusy(true);
        setError('');
        void readBomWorkspace(
          authority,
          { action: 'part_ecns', stage: 'preliminary', query: search, offset, limit: 100 },
          task.signal,
        )
          .then((result) => {
            if (task.signal.aborted) return;
            if (result.total > offset && !result.rows.length)
              throw new Error('The next preliminary parts could not be loaded.');
            setTotal(result.total);
            setRows((previous) =>
              offset ? [...previous.slice(0, offset), ...result.rows] : result.rows,
            );
          })
          .catch((e: unknown) => {
            if (!task.signal.aborted)
              setError(e instanceof Error ? e.message : 'Could not load preliminary parts.');
          })
          .finally(() => {
            if (!task.signal.aborted) setBusy(false);
          });
      },
      offset ? 0 : catalogSearchDelay(search),
    );
    return () => {
      clearTimeout(timer);
      task.abort();
    };
  }, [authority, search, offset, attempt]);
  function next() {
    if (!busy && !error && total !== undefined && rows.length < total) setOffset(rows.length);
  }
  useEffect(() => {
    const el = list.current;
    if (!el || busy || error || total === undefined || rows.length >= total) return;
    const observer = new ResizeObserver(() => {
      if (el.clientHeight >= el.scrollHeight) setOffset(rows.length);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [busy, error, total, rows.length]);
  return (
    <>
      <p role="status" className="lookup-status">
        {total !== undefined
          ? `${total.toLocaleString()} preliminary parts`
          : busy
            ? 'Loading preliminary parts…'
            : ''}
      </p>
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            className="settings-button"
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Retry
          </button>
        </p>
      )}
      <div
        className="engineering-part-drafts bom-grid"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 220) next();
        }}
      >
        {rows.length > 0 && (
          <table aria-label="Preliminary parts">
            <thead>
              <tr>
                <th>Part number</th>
                <th>Description</th>
                <th>Part type</th>
                <th>Change</th>
                <th>Saved by</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.part_number}>
                  <td>
                    <button
                      type="button"
                      className="bom-link"
                      onClick={() => onOpen(row.part_number)}
                    >
                      {row.part_number}
                    </button>
                  </td>
                  <td>{row.proposed.description}</td>
                  <td>
                    <PartTypeBadge typeName={row.proposed.part_type ?? ''} />
                  </td>
                  <td>{{ create: 'New part', duplicate: 'Duplicate', edit: 'Edit' }[row.mode]}</td>
                  <td>{row.actor_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {total === 0 && <p>No preliminary parts match this search.</p>}
      </div>
    </>
  );
}

export default function EngineeringParts(props: Props) {
  const owner = useBomOwner(props.session);
  if (!owner)
    return (
      <p role="status" className="p-6 text-steel">
        Connect to the shared Companion service to browse Engineering parts.
      </p>
    );
  return <PartsWorkspace key={JSON.stringify(owner)} {...props} owner={owner} />;
}

function PartsWorkspace({
  session,
  active,
  initialPart,
  initialRequest,
  initialWarnings,
  refreshEpoch = 0,
  onOpenEcns,
  owner,
}: Props & { owner: NonNullable<ReturnType<typeof useBomOwner>> }) {
  const authority = useMemo(
    () => ({ context: owner.context, onAccessLost: session.denyAccess }),
    [session, owner],
  );
  const access = useContext(UserAccessContext);
  const canEdit = hasPermission(owner, access, 'edit_bom_drafts');
  const canAssignType = hasPermission(owner, access, 'assign_part_types');
  const [tab, setTab] = useState<'inventory' | 'drafts'>('inventory');
  const [query, setQuery] = useState<InventoryQuery>({});
  const [search, setSearch] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [intent, setIntent] = useState<PartIntent>();
  const [epoch, setEpoch] = useState(0);
  const [saved, setSaved] = useState('');
  const confirmWork = useWorkConfirmation();
  const [handled, setHandled] = useState('');
  const request = JSON.stringify([initialPart, initialRequest]);
  if (active && initialPart && handled !== request) {
    setHandled(request);
    setIntent({ mode: 'edit', partNumber: initialPart, warnings: initialWarnings });
  }
  const criteria = { ...query, search: search.trim() };
  return (
    <section className="engineering-parts" aria-label="Engineering parts">
      <PageHeader
        title="Parts"
        icon={Package}
        actions={
          <>
            <button type="button" className="settings-button" onClick={() => onOpenEcns()}>
              <ClipboardList size={16} aria-hidden />
              ECNs
            </button>
            {canEdit && (
              <button
                type="button"
                className="workspace-primary"
                onClick={() => setIntent({ mode: 'create' })}
              >
                <Plus size={16} aria-hidden />
                New part
              </button>
            )}
          </>
        }
      />
      <div className="engineering-parts-content">
        <div className="engineering-part-tabs" aria-label="Browse parts" role="group">
          <button aria-pressed={tab === 'inventory'} onClick={() => setTab('inventory')}>
            Inventory
          </button>
          <button aria-pressed={tab === 'drafts'} onClick={() => setTab('drafts')}>
            Preliminary parts
          </button>
        </div>
        {saved && (
          <p role="status" className="engineering-part-notice">
            Saved preliminary part{' '}
            <button
              className="bom-link"
              onClick={() => setIntent({ mode: 'edit', partNumber: saved })}
            >
              {saved}
            </button>
            .
          </p>
        )}
        <div className="lookup-searchbar">
          <label>
            <span>{tab === 'inventory' ? 'Search inventory' : 'Find preliminary parts'}</span>
            <span className="bom-search">
              <Search size={16} aria-hidden />
              <input
                type="search"
                maxLength={256}
                value={search}
                placeholder="Part number or description"
                onChange={(e) => setSearch(e.target.value)}
              />
            </span>
          </label>
          {tab === 'inventory' && (
            <button
              type="button"
              className="settings-button"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              <ListFilter size={16} aria-hidden />
              Advanced search
            </button>
          )}
        </div>
        {tab === 'inventory' && advanced && (
          <InventorySearchFields query={query} onChange={setQuery} />
        )}
        {tab === 'inventory' &&
          (query.type_filter ||
            query.quick_filter ||
            Object.keys(query.column_filters ?? {}).length > 0) && (
            <button type="button" className="bom-link" onClick={() => setQuery({})}>
              Clear filters
            </button>
          )}
        {active &&
          (tab === 'drafts' ? (
            <PreliminaryParts
              key={JSON.stringify([epoch, refreshEpoch, search.trim()])}
              authority={authority}
              search={search.trim()}
              onOpen={(partNumber) => setIntent({ mode: 'edit', partNumber })}
            />
          ) : invalidStockRange(criteria) ? (
            <p role="alert">Enter a minimum that is less than or equal to the maximum.</p>
          ) : (
            <InventoryLookupResults
              key={JSON.stringify([criteria, refreshEpoch])}
              allowExport
              owner={owner}
              query={criteria}
              deny={session.denyAccess}
              onPick={(row) => setIntent({ mode: 'edit', partNumber: row.partno })}
            />
          ))}
      </div>
      {active && intent && (
        <EngineeringPartDialog
          canPurchase={hasPermission(owner, access, 'purchasing')}
          key={JSON.stringify(intent)}
          authority={authority}
          intent={intent}
          canEdit={canEdit}
          canAssignType={canAssignType}
          onClose={() => setIntent(undefined)}
          onDuplicate={(partNumber) => setIntent({ mode: 'duplicate', partNumber })}
          onSaved={(part) => {
            confirmWork?.('parts');
            setSaved(part);
            setEpoch((n) => n + 1);
            setIntent(undefined);
          }}
          onOpenEcns={(part, id) => {
            confirmWork?.('parts');
            setEpoch((n) => n + 1);
            setSaved('');
            setIntent(undefined);
            onOpenEcns(part, id);
          }}
        />
      )}
    </section>
  );
}
