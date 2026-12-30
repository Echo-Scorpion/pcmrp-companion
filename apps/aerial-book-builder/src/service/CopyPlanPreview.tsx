import { useEffect, useState, type ReactNode } from 'react';
import { copyImpact, type SharedPlacement } from './assemblyCopyImpact';
import { readReplacementTree, type CopyAuthority } from './assemblyCopyReplacement';
import { copyOccurrenceLimit, type CopyDraft, type CopyPlan, type CopyTree } from './assemblyCopy';
import { PlacementPage } from './BomPlacementPage';
import './copyPlanPreview.css';

type Props = {
  tree: CopyTree;
  draft: CopyDraft;
  plan: CopyPlan;
  compact?: boolean;
  authority?: CopyAuthority;
};

function Expand({
  summary,
  children,
  className,
}: {
  summary: string;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className={className} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{summary}</summary>
      {open && children}
    </details>
  );
}

export function CopyPlanPreview({ tree, draft, plan, compact, authority }: Props) {
  const [trees, setTrees] = useState(() => new Map<string, CopyTree | null>());
  const impact = copyImpact(tree, draft, plan, authority ? trees : undefined);
  const {
    copies,
    shared,
    sharedParts,
    sharedCount,
    substitutions,
    retained,
    retainedCount,
    route,
    missing,
  } = impact;
  // Resolve one distinct external assembly at a time. Cancel removed selections
  // and keep failed reads partial until the user explicitly asks to retry.
  const pending = missing.find((item) => !trees.has(item.fingerprint));
  const number = pending?.number;
  const stamp = pending?.fingerprint;
  const selected = [
    ...new Set(substitutions.map(({ replacement }) => replacement.fingerprint)),
  ].join(',');
  useEffect(() => {
    if (!authority || !number || !stamp) return;
    const task = new AbortController();
    void readReplacementTree(authority, number, stamp, task.signal)
      .catch(() => null)
      .then((loaded) => {
        if (task.signal.aborted) return;
        setTrees((previous) => {
          const active = new Set(selected.split(','));
          const current = new Map([...previous].filter(([id]) => active.has(id)));
          // Bound the extra trees kept in memory before the service checks
          // the combined source limit on save.
          let remaining = copyOccurrenceLimit;
          for (const cached of current.values()) remaining -= cached?.rows.length ?? 0;
          return current.set(stamp, loaded && loaded.rows.length <= remaining ? loaded : null);
        });
      });
    return () => task.abort();
  }, [authority, number, stamp, selected]);
  const usageEdits = plan.changed.filter((row) => !draft.edits[row.key].replacement);
  const count = copies.length;
  const sharedText =
    (missing.length ? 'Partial count · ' : '') +
    sharedParts +
    (sharedParts === 1 ? ' shared part' : ' shared parts') +
    ' in ' +
    sharedCount +
    (sharedCount === 1 ? ' placement' : ' placements');
  const summary = count + (count === 1 ? ' new BOM' : ' new BOMs') + ' · ' + sharedText;
  const placement = ({ positions, target, detail }: SharedPlacement) => (
    <div key={positions.join('.')}>
      {positions.join('.')} · {target.join(' › ')}
      {detail && <small>{detail}</small>}
    </div>
  );
  const contents = (
    <>
      <div className="cp-branches">
        {copies.map(({ node, number, otherParents }) => (
          <div key={node.key}>
            <b>
              {node.positions.length ? 'Position ' + node.positions.join('.') : 'Root'} ·{' '}
              {node.assembly!.part_number} → {number || 'Number needed'}
            </b>
            {otherParents.length > 8 ? (
              <Expand
                summary={
                  otherParents.length + ' other parents keeping ' + node.assembly!.part_number
                }
              >
                <PlacementPage rows={otherParents}>
                  {(parent) => <div key={parent}>{parent}</div>}
                </PlacementPage>
              </Expand>
            ) : (
              otherParents.length > 0 && (
                <small>
                  Other parents keeping {node.assembly!.part_number} · {otherParents.join(', ')}
                </small>
              )
            )}
          </div>
        ))}
      </div>
      {!!shared.length && (
        <Expand summary={sharedText}>
          {substitutions.length > 0 && (
            <p>Shared placements include substitutions and their existing components.</p>
          )}
          {sharedCount > shared.length && <p>Showing the first {shared.length} placements.</p>}
          <PlacementPage rows={shared}>{placement}</PlacementPage>
        </Expand>
      )}
      {missing.length > 0 && (
        <p role="status">
          The count excludes unconfirmed components inside{' '}
          {missing.map((item) => item.number).join(', ')}.{' '}
          {authority &&
            (pending ? (
              'Checking components…'
            ) : (
              <button
                type="button"
                className="settings-button"
                onClick={() =>
                  setTrees((current) => new Map([...current].filter(([, value]) => value)))
                }
              >
                Check components again
              </button>
            ))}
        </p>
      )}
      {!!usageEdits.length && (
        <Expand summary={'Edited usage or references (' + usageEdits.length + ')'}>
          <PlacementPage rows={usageEdits}>
            {(row) => {
              const path = route(row);
              const edit = draft.edits[row.key];
              return (
                <div key={row.key} className="cp-change">
                  <span>Position {row.positions.join('.')}</span>
                  <div>
                    <small>Original</small>
                    {path.source.join(' › ')}
                    <small>
                      {row.line.quantity} {row.line.unit} · {row.line.reference || 'No reference'}
                    </small>
                  </div>
                  <div>
                    <small>New design</small>
                    <strong>{path.target.join(' › ')}</strong>
                    <small>
                      {edit.quantity || 'Usage needed'} {row.line.unit} ·{' '}
                      {edit.reference || 'No reference'}
                    </small>
                  </div>
                </div>
              );
            }}
          </PlacementPage>
        </Expand>
      )}
      {!!substitutions.length && (
        <>
          <h4>Selected substitutions ({substitutions.length})</h4>
          <PlacementPage rows={substitutions}>
            {({ row, replacement }) => {
              const path = route(row);
              const edit = draft.edits[row.key];
              const usageChanged =
                row.line.unit !== replacement.unit || Number(edit.quantity) !== row.line.quantity;
              return (
                <div className="cp-change" key={row.key}>
                  <span>
                    Position {row.positions.join('.')} · {row.line.reference || 'No reference'} ·{' '}
                    {row.line.quantity} {row.line.unit}
                    {usageChanged && (
                      <>
                        {' '}
                        → {edit.quantity || 'Usage needed'} {replacement.unit}
                      </>
                    )}
                  </span>
                  <div>
                    <small>Original</small>
                    <span>{path.source.join(' › ')}</span>
                  </div>
                  <div>
                    <small>New design</small>
                    <strong>{path.target.join(' › ')}</strong>
                  </div>
                </div>
              );
            }}
          </PlacementPage>
          {retained.length > 0 && (
            <Expand
              className="cp-retained"
              summary={
                (missing.length ? 'At least ' : '') +
                retainedCount +
                (retainedCount === 1 ? ' placement still uses' : ' placements still use') +
                ' the original part'
              }
            >
              {retainedCount > retained.length && (
                <p>Showing the first {retained.length} placements.</p>
              )}
              <PlacementPage rows={retained}>{placement}</PlacementPage>
            </Expand>
          )}
        </>
      )}
    </>
  );
  return compact ? (
    <Expand className="cp-plan cp-compact" summary={summary}>
      <div className="cp-body">{contents}</div>
    </Expand>
  ) : (
    <div className="cp-plan" role="region" aria-label="Copy plan">
      {contents}
    </div>
  );
}
