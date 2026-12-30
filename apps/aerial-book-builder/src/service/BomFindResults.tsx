import { Fragment, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { matchBomLines, type Level } from './bomDesignHits';
import type { RevealBomLine } from './bomEditorPaths';
import type { StructuralLine } from './generated/types.gen';
import PartTypeBadge from './PartTypeBadge';

export default function BomFindResults({
  rows,
  parent,
  onOpen,
  onReveal,
  query,
  setQuery,
}: {
  rows: StructuralLine[];
  parent: string;
  onOpen?: (part: string) => void;
  onReveal?: RevealBomLine;
  query: string;
  setQuery: (query: string) => void;
}) {
  const [level, setLevel] = useState<Level>('all');
  const [locating, setLocating] = useState('');
  const [failure, setFailure] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [rows, parent]);
  const viewport = useRef<HTMLDivElement>(null);
  const matches = rows.filter(matchBomLines(query, level));
  const virtualized = matches.length > 80;
  const distinctCount = new Set(matches.map((r) => r.part_number)).size;
  const virtual = useVirtualizer({
    count: virtualized ? matches.length : 0,
    getScrollElement: () => viewport.current,
    estimateSize: () => 72,
    overscan: 8,
    getItemKey: (i) => JSON.stringify(matches[i].occurrence_path),
  });
  const visible = virtual.getVirtualItems();
  const indices = virtualized ? visible.map((r) => r.index) : matches.map((_, i) => i);
  function cancelReveal() {
    request.current?.abort();
    request.current = null;
    setLocating('');
    setFailure('');
  }
  async function showLine(hit: StructuralLine) {
    if (!onReveal) return;
    cancelReveal();
    const task = new AbortController();
    request.current = task;
    setLocating(hit.position_path.join('.'));
    try {
      await onReveal(rows, hit, task.signal);
    } catch (error) {
      if (!task.signal.aborted)
        setFailure(error instanceof Error ? error.message : 'Could not open that BOM line.');
    } finally {
      if (request.current === task && !task.signal.aborted) {
        setLocating('');
        request.current = null;
      }
    }
  }
  function resetScroll() {
    cancelReveal();
    if (viewport.current) viewport.current.scrollTop = 0;
  }
  return (
    <div className="ea-result-work">
      <div className="ea-search-tools">
        <label className="ea-search-field">
          <Search size={17} aria-hidden />
          <input
            type="search"
            aria-label="Find component, description or instructions"
            placeholder="Search part number, description, instructions or assembly path"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              resetScroll();
            }}
          />
        </label>
        <label className="ea-field">
          Assembly level
          <select
            value={level}
            onChange={(e) => {
              setLevel(e.target.value as Level);
              resetScroll();
            }}
          >
            <option value="all">All levels</option>
            <option value="direct">Direct components</option>
            <option value="nested">Nested components</option>
          </select>
        </label>
      </div>
      <p className="ea-caption" role="status">
        {matches.length} matching {matches.length === 1 ? 'occurrence' : 'occurrences'} ·{' '}
        {distinctCount} distinct {distinctCount === 1 ? 'part' : 'parts'} · All effective dates
        {onReveal &&
          matches.length > 0 &&
          ' · Choose Show line to inspect that occurrence in Components.'}
      </p>
      {locating && (
        <p className="ea-caption" role="status">
          Opening line {locating}…{' '}
          <button type="button" className="ea-link" onClick={cancelReveal}>
            Cancel
          </button>
        </p>
      )}
      {failure && (
        <p className="bom-error" role="alert">
          {failure}
        </p>
      )}
      {matches.length > 0 ? (
        <div
          className="ea-grid-scroll"
          ref={viewport}
          tabIndex={0}
          role="region"
          aria-label="Matching components"
        >
          <table
            className="ea-data-grid"
            aria-label="BOM search results"
            aria-rowcount={matches.length + 1}
          >
            <thead>
              <tr>
                <th>Component</th>
                <th>Assembly location</th>
                <th>Item</th>
                <th>Qty per parent</th>
                <th>Instructions</th>
              </tr>
            </thead>
            <tbody>
              {virtualized && visible.length > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={5} className="ea-spacer" style={{ height: visible[0].start }} />
                </tr>
              )}
              {indices.map((i) => {
                const r = matches[i],
                  owner = r.path.at(-2) ?? parent;
                return (
                  <tr
                    key={JSON.stringify(r.occurrence_path)}
                    data-index={i}
                    aria-rowindex={i + 2}
                    ref={virtualized ? virtual.measureElement : undefined}
                  >
                    <th scope="row">
                      <strong>{r.part_number}</strong>
                      <span className="ea-secondary">{r.description}</span>
                      {r.category && <PartTypeBadge typeName={r.category} />}
                      {onReveal ? (
                        <button
                          type="button"
                          className="ea-link ea-show-line"
                          disabled={!!locating}
                          aria-label={
                            'Show line ' + r.position_path.join('.') + ' for ' + r.part_number
                          }
                          onClick={() => void showLine(r)}
                        >
                          Show line {r.position_path.join('.')}
                        </button>
                      ) : (
                        <span className="ea-secondary">Line {r.position_path.join('.')}</span>
                      )}
                    </th>
                    <td>
                      {owner !== parent && onOpen ? (
                        <button
                          type="button"
                          className="ea-link"
                          aria-label={'Open parent BOM ' + owner}
                          onClick={() => onOpen(owner)}
                        >
                          {owner}
                          <ArrowUpRight size={13} />
                        </button>
                      ) : (
                        <strong>{owner}</strong>
                      )}
                      <span className="ea-secondary">
                        {r.path.length === 2
                          ? 'Direct component'
                          : r.path.slice(0, -1).map((part, n) => (
                              <Fragment key={n}>
                                {n > 0 && ' › '}
                                {part}
                              </Fragment>
                            ))}
                      </span>
                    </td>
                    <td>{r.item_number || '—'}</td>
                    <td className="ea-number">
                      {r.quantity} {r.unit || 'unit unknown'}
                    </td>
                    <td>
                      {r.reference || '—'}
                      {(r.effective_from || r.effective_to) && (
                        <span className="ea-secondary">
                          Effective {r.effective_from || 'start'} – {r.effective_to || 'ongoing'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {virtualized && visible.length > 0 && (
                <tr aria-hidden="true">
                  <td
                    colSpan={5}
                    className="ea-spacer"
                    style={{ height: virtual.getTotalSize() - visible[visible.length - 1].end }}
                  />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="ea-empty">
          {rows.length
            ? 'No components match this search and assembly level.'
            : 'This BOM has no component occurrences.'}
        </p>
      )}
    </div>
  );
}
