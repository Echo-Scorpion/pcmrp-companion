import { useId, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronRight, GitBranch, Layers, ReceiptText, Search } from 'lucide-react';
import { compileSearch } from '../lib/search';
import type { BomAnalysis, UsedByPath } from './generated/types.gen';

type View = 'parents' | 'paths' | 'orders';
export function UsageWarnings({ warnings }: { warnings?: string[] }) {
  if (!warnings?.length) return null;
  if (warnings.length === 1)
    return (
      <p role="alert" className="ea-warning">
        {warnings[0]}
      </p>
    );
  return (
    <details className="ea-disclosure">
      <summary>
        <ChevronRight size={14} aria-hidden />
        {warnings.length} BOM warnings
      </summary>
      <ul className="ea-routes ea-grid-scroll">
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    </details>
  );
}
export default function BomUsageResults({
  data,
  onOpen,
}: {
  data: BomAnalysis;
  onOpen?: (part: string) => void;
}) {
  const [view, setView] = useState<View>('parents');
  const [query, setQuery] = useState('');
  const panelId = useId();
  const parents = data.parents ?? [];
  const descriptions = data.part_descriptions ?? {};
  const { branches, orders } = useMemo(() => {
    const branches = new Map<string, UsedByPath[]>();
    const orders = new Map<string, Set<string>>();
    for (const path of data.paths ?? []) {
      const assembly = path.path[0];
      if (!assembly) continue;
      if (path.path.length > 1) {
        if (!branches.has(assembly)) branches.set(assembly, []);
        branches.get(assembly)!.push(path);
      }
      for (const order of path.sales_orders) {
        if (!orders.has(order)) orders.set(order, new Set());
        orders.get(order)!.add(assembly);
      }
    }
    return { branches, orders };
  }, [data.paths]);
  const choices = [
    {
      id: 'parents',
      label: 'Direct parents',
      count: new Set(parents.map((r) => r.part_number)).size,
      Icon: Layers,
    },
    {
      id: 'paths',
      label: 'Assembly paths',
      count: (data.paths ?? []).filter((p) => p.path.length > 1).length,
      Icon: GitBranch,
    },
    { id: 'orders', label: 'Open sales orders', count: orders.size, Icon: ReceiptText },
  ] as const;
  const test = compileSearch(query);
  const direct =
    view === 'parents'
      ? parents.filter((r) =>
          test(
            r.part_number,
            descriptions[r.part_number] ?? '',
            r.item_number,
            r.reference,
            r.unit,
          ),
        )
      : [];
  const foundBranches =
    view === 'paths'
      ? Array.from(branches, ([part, paths]) => ({
          part,
          paths: paths.filter((p) =>
            test(
              ...p.path,
              ...p.path.map((n) => descriptions[n] ?? ''),
              ...p.sales_orders,
              p.aerial ? 'Aerial' : 'Assembly',
            ),
          ),
        })).filter((g) => g.paths.length)
      : [];
  const foundOrders =
    view === 'orders'
      ? Array.from(orders)
          .filter(([order, parts]) =>
            test(
              order,
              'S/O ' + order,
              ...parts,
              ...Array.from(parts, (n) => descriptions[n] ?? ''),
            ),
          )
          .sort(([a], [b]) => a.localeCompare(b))
      : [];
  function partLink(part: string) {
    return onOpen && part !== data.parent_part_number ? (
      <button
        className="ea-link"
        type="button"
        aria-label={'Open BOM ' + part}
        onClick={() => onOpen(part)}
      >
        {part}
        <ArrowUpRight size={13} aria-hidden />
      </button>
    ) : (
      <strong>{part}</strong>
    );
  }
  const hint = {
    parents: 'Each row is a line on a BOM that directly includes this part.',
    paths: 'Expand an assembly to trace its routes to this part.',
    orders: 'Open orders for this part or an assembly that contains it.',
  }[view];
  return (
    <div className="ea-usage">
      <div className="ea-view-choices" role="group" aria-label="Where-used views">
        {choices.map(({ id, label, count, Icon }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === view}
            aria-controls={panelId}
            onClick={() => {
              setView(id);
              setQuery('');
            }}
          >
            <Icon size={16} aria-hidden />
            <span>{label}</span>
            <b>{count}</b>
          </button>
        ))}
      </div>
      <div id={panelId}>
        <div className="ea-view-tools">
          <p className="ea-caption">{hint}</p>
          <label className="ea-search-field">
            <Search size={15} aria-hidden />
            <input
              type="search"
              aria-label="Filter usage results"
              placeholder="Filter these results"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
        {view === 'parents' &&
          (direct.length > 0 ? (
            <div
              className="ea-grid-scroll"
              tabIndex={0}
              role="region"
              aria-label="Direct parent list"
            >
              <table className="ea-data-grid" aria-label="Immediate parent occurrences">
                <thead>
                  <tr>
                    <th>Parent BOM</th>
                    <th>Item number</th>
                    <th>Qty per parent</th>
                    <th>Reference / instructions</th>
                  </tr>
                </thead>
                <tbody>
                  {direct.map((r) => (
                    <tr key={JSON.stringify([r.part_number, r.line_id])}>
                      <th scope="row">
                        {partLink(r.part_number)}
                        <span className="ea-secondary">{descriptions[r.part_number]}</span>
                      </th>
                      <td>{r.item_number || '—'}</td>
                      <td className="ea-number">
                        {r.quantity} {r.unit}
                      </td>
                      <td>{r.reference || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ea-empty">
              {query
                ? 'No direct parents match this filter.'
                : 'No parent BOM uses this part on the selected date.'}
            </p>
          ))}
        {view === 'paths' &&
          (foundBranches.length > 0 ? (
            <div
              className="ea-grid-scroll ea-branch-list"
              tabIndex={0}
              role="region"
              aria-label="Assembly routes"
            >
              {foundBranches.map(({ part, paths }) => (
                <UsageBranch
                  key={part}
                  part={part}
                  description={descriptions[part]}
                  paths={paths}
                  onOpen={onOpen}
                />
              ))}
            </div>
          ) : (
            <p className="ea-empty">
              {query
                ? 'No assembly paths match this filter.'
                : 'No assembly paths on the selected date.'}
            </p>
          ))}
        {view === 'orders' &&
          (foundOrders.length > 0 ? (
            <div
              className="ea-grid-scroll"
              tabIndex={0}
              role="region"
              aria-label="Sales orders affected"
            >
              <table className="ea-data-grid">
                <thead>
                  <tr>
                    <th>Open sales order</th>
                    <th>Ordered parts</th>
                  </tr>
                </thead>
                <tbody>
                  {foundOrders.map(([order, parts]) => (
                    <tr key={order}>
                      <th scope="row">S/O {order}</th>
                      <td>
                        <div className="ea-part-links">
                          {Array.from(parts).map((p) => (
                            <span key={p}>
                              {partLink(p)}
                              <span className="ea-secondary">{descriptions[p]}</span>
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ea-empty">
              {query
                ? 'No open sales orders match this filter.'
                : 'No open sales orders for this part or its parent assemblies.'}
            </p>
          ))}
      </div>
    </div>
  );
}

function UsageBranch({
  part,
  description,
  paths,
  onOpen,
}: {
  part: string;
  description?: string;
  paths: UsedByPath[];
  onOpen?: (part: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <ChevronRight size={15} aria-hidden />
        <strong>{part}</strong>
        {description && <span>{description}</span>}
        <span>{paths[0].aerial ? 'Aerial' : 'Assembly'}</span>
        <span>
          {paths.length} {paths.length === 1 ? 'path' : 'paths'}
        </span>
      </summary>
      {open && (
        <div className="ea-routes">
          {onOpen && (
            <button type="button" className="ea-link" onClick={() => onOpen(part)}>
              Open BOM {part}
              <ArrowUpRight size={13} />
            </button>
          )}
          {paths.map((p) => (
            <p key={JSON.stringify(p.path)}>{p.path.join(' › ')}</p>
          ))}
        </div>
      )}
    </details>
  );
}
