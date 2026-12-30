import { useEffect, useRef, useState } from 'react';
import type { DesignComparison, StructuralLine } from './generated/types.gen';
import BomReportPreview from './BomReportPreview';
import {
  changeNames,
  designHits,
  designReport,
  selectedDesignPath,
  type DesignSide,
  type Level,
} from './bomDesignHits';

const pageSize = 80;

function Location({ line }: { line: StructuralLine | null }) {
  if (!line) return <span className="ea-secondary">No matching occurrence</span>;
  return (
    <>
      <strong>{line.part_number}</strong> · {line.quantity} {line.unit || 'unit unknown'} per parent
      <span className="ea-secondary">
        Extended {line.extended} {line.unit} · Item {line.item_number || '—'}
      </span>
      <span className="ea-secondary">
        {line.position_path.join('.')} · {line.path.join(' › ')}
      </span>
      {line.description && line.description !== line.part_number && (
        <span className="ea-secondary">{line.description}</span>
      )}
      {line.reference && <span className="ea-instructions">{line.reference}</span>}
      {(line.effective_from || line.effective_to) && (
        <span className="ea-secondary">
          {line.effective_from || 'start'} – {line.effective_to || 'ongoing'}
        </span>
      )}
      {line.revision && <span className="ea-secondary">Parent version · {line.revision}</span>}
    </>
  );
}

type Props = {
  data: DesignComparison;
  part: string;
  search: string;
  onSearch: (value: string) => void;
  onOpen?: (part: string) => void;
};

function SelectedPath({
  data,
  index,
  side,
  onSide,
  onOpen,
  onClose,
}: Pick<Props, 'data' | 'onOpen'> & {
  index: number;
  side: DesignSide;
  onSide: (side: DesignSide) => void;
  onClose: () => void;
}) {
  const region = useRef<HTMLElement>(null);
  useEffect(() => region.current?.focus(), [index]);
  const path = selectedDesignPath(data, index, side);
  const pair = data.rows[index];
  const owner = path.at(-1)?.path.at(-2);
  return (
    <section
      className="bdc-path"
      aria-label="Selected occurrence path"
      tabIndex={-1}
      ref={region}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {pair.before && pair.after && (
        <div className="ea-report-actions" role="group" aria-label="Path in each design">
          <button
            type="button"
            className="settings-button"
            aria-pressed={side === 'before'}
            onClick={() => onSide('before')}
          >
            Left design
          </button>
          <button
            type="button"
            className="settings-button"
            aria-pressed={side === 'after'}
            onClick={() => onSide('after')}
          >
            Right design
          </button>
        </div>
      )}
      <h4>{side === 'after' ? data.after_label : data.before_label}</h4>
      <ol>
        {path.map((line) => (
          <li key={line.position_path.join('.')}>
            <Location line={line} />
          </li>
        ))}
      </ol>
      <div className="ea-report-actions">
        {owner && onOpen && (
          <button type="button" className="settings-button" onClick={() => onOpen(owner)}>
            Open current parent BOM {owner}
          </button>
        )}
        <button type="button" className="settings-button" onClick={onClose}>
          Close path
        </button>
      </div>
    </section>
  );
}

export default function BomDesignResults({ data, part, search, onSearch, onOpen }: Props) {
  const [expanded, setExpanded] = useState(new Set<number>());
  const [changesOnly, setChangesOnly] = useState(false);
  const [level, setLevel] = useState<Level>('all');
  const [path, setPath] = useState<{ index: number; side: DesignSide }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(0);
  const [report, setReport] = useState(false);
  const { hits, outline } = designHits(data, search, level, changesOnly, expanded);
  const current = Math.max(0, Math.min(page, Math.ceil(hits.length / pageSize) - 1));
  const totals = new Map<string, number>();
  for (const { change } of hits)
    totals.set(changeNames[change], (totals.get(changeNames[change]) ?? 0) + 1);
  function reset() {
    setPage(0);
    setPath(undefined);
  }
  return (
    <>
      <div className="ea-search-tools">
        <label className="ea-search-field">
          <input
            type="search"
            aria-label="Search compared designs"
            placeholder="Search both designs"
            value={search}
            onChange={(e) => {
              reset();
              onSearch(e.target.value);
            }}
          />
        </label>
        <label className="ea-field">
          Assembly level
          <select
            value={level}
            onChange={(e) => {
              reset();
              setLevel(e.target.value as Level);
            }}
          >
            <option value="all">All levels</option>
            <option value="direct">Direct components</option>
            <option value="nested">Nested components</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={changesOnly}
            onChange={(e) => {
              reset();
              setChangesOnly(e.target.checked);
            }}
          />
          Changes only
        </label>
      </div>
      <p className="ea-caption" role="status">
        {hits.length} {outline ? 'visible rows' : 'matches'} ·{' '}
        {Array.from(totals, ([key, count]) => key + ' ' + count).join(' · ')}
        {outline && ' · Expand a parent to compare its children.'}
        {search.trim() && ' · Added and removed refer to matches for this search.'}
      </p>
      {path !== undefined && (
        <SelectedPath
          data={data}
          index={path.index}
          side={path.side}
          onSide={(side) => setPath({ ...path, side })}
          onOpen={onOpen}
          onClose={() => {
            setPath(undefined);
            trigger.current?.focus();
          }}
        />
      )}
      {hits.length > 0 ? (
        <div
          className="ea-grid-scroll"
          role="region"
          aria-label="Compared occurrences"
          tabIndex={0}
          key={current}
        >
          <table className="ea-data-grid bdc-table" aria-label="Design comparison">
            <thead>
              <tr>
                <th scope="col">Result</th>
                <th scope="col">{data.before_label}</th>
                <th scope="col">{data.after_label}</th>
              </tr>
            </thead>
            <tbody>
              {hits
                .slice(current * pageSize, (current + 1) * pageSize)
                .map(({ pair, change, index, note, side }) => {
                  const line = pair[side]!;
                  const open = expanded.has(index);
                  return (
                    <tr key={index}>
                      <th scope="row">
                        <strong>{changeNames[change]}</strong>
                        <span className="ea-secondary">{note}</span>
                        {pair.fields.length > 0 && (
                          <span className="ea-secondary">
                            {pair.fields.map((f) => f.replaceAll('_', ' ')).join(', ')}
                          </span>
                        )}
                        {outline && data.rows[index + 1]?.parent_index === index && (
                          <button
                            className="ea-link"
                            type="button"
                            aria-expanded={open}
                            onClick={() => {
                              setPath(undefined);
                              const next = new Set(expanded);
                              if (open) next.delete(index);
                              else next.add(index);
                              setExpanded(next);
                            }}
                          >
                            {open ? 'Collapse' : 'Expand'} {line.part_number}
                          </button>
                        )}
                        <button
                          type="button"
                          className="ea-link"
                          aria-label={
                            'Show path to ' +
                            line.part_number +
                            ' at ' +
                            line.position_path.join('.')
                          }
                          onClick={(e) => {
                            trigger.current = e.currentTarget;
                            setPath({ index, side });
                          }}
                        >
                          Show path
                        </button>
                      </th>
                      <td>
                        <Location line={pair.before} />
                      </td>
                      <td>
                        <Location line={pair.after} />
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="ea-empty">No occurrences match this selection.</p>
      )}
      {hits.length > pageSize && (
        <div className="ea-report-actions">
          <button
            className="settings-button"
            type="button"
            disabled={!current}
            onClick={() => {
              setPath(undefined);
              setPage(current - 1);
            }}
          >
            Previous rows
          </button>
          <span>
            Page {current + 1} of {Math.ceil(hits.length / pageSize)}
          </span>
          <button
            className="settings-button"
            type="button"
            disabled={(current + 1) * pageSize >= hits.length}
            onClick={() => {
              setPath(undefined);
              setPage(current + 1);
            }}
          >
            Next rows
          </button>
        </div>
      )}
      <div>
        <button
          className="settings-button"
          type="button"
          onClick={() => setReport(!report)}
          aria-expanded={report}
        >
          {report ? 'Close comparison report' : 'Prepare full comparison report'}
        </button>
      </div>
      {report && (
        <BomReportPreview
          part={part}
          report={designReport(data)}
          form="comparison"
          setForm={() => {}}
          independent
        />
      )}
    </>
  );
}
