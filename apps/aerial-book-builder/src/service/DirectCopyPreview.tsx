import { useState } from 'react';
import { PlacementPage } from './BomPlacementPage';
import type { BomLine } from './engineeringBomClient';
import './copyPlanPreview.css';

export type MarkedBranch = { id: string; part: string; position: number };
export type CopyStart = {
  source: string;
  revision: string;
  number: string;
  description: string;
  marked: MarkedBranch[];
};

type Link = { line: BomLine; position: number };
type Props = {
  lines: BomLine[];
  disabled: boolean;
  target: string;
} & (
  | {
      mode: 'duplicate';
      marked: MarkedBranch[];
      onMark: (branches: MarkedBranch[]) => void;
      onContinue?: () => void;
    }
  | { mode: 'lines'; omitted: Set<string>; onOmit: (lineId: string) => void }
);

export function DirectCopyPreview(props: Props) {
  const [open, setOpen] = useState(false);
  const rows: Link[] = props.lines.flatMap((line, i) =>
    props.mode === 'lines' && props.omitted.has(line.line_id) ? [] : [{ line, position: i + 1 }],
  );
  const parts = new Set(rows.map(({ line }) => line.part_number)).size;
  const separate = props.mode === 'duplicate' && !!props.onContinue;
  if (!rows.length) return null;
  function choose({ line, position }: Link) {
    if (props.mode === 'lines') return props.onOmit(line.line_id);
    const rest = props.marked.filter(({ id }) => id !== line.line_id);
    props.onMark(
      rest.length === props.marked.length
        ? [...rest, { id: line.line_id, part: line.part_number, position }]
        : rest,
    );
  }
  return (
    <div className="cp-plan cp-direct" role="region" aria-label="Shared components">
      <p>
        {props.mode === 'duplicate' ? (
          <>
            <strong>{props.target || 'New root'}</strong> gets a separate BOM.
          </>
        ) : (
          <>
            Only the selected lines are copied into <strong>{props.target}</strong>.
          </>
        )}{' '}
        The linked parts and their BOMs stay shared. Editing one affects every parent using it.
      </p>
      {props.mode === 'duplicate' && rows.some(({ line }) => line.has_children) && (
        <p>
          {separate
            ? 'To change one child independently, expand the list and choose Separate at that position.'
            : 'To change a child independently, open its captured source in Copy assembly.'}
        </p>
      )}
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          {parts} shared {parts === 1 ? 'part' : 'parts'} in {rows.length}{' '}
          {rows.length === 1 ? 'placement' : 'placements'}
        </summary>
        {open && (
          <div className="cp-body">
            <PlacementPage rows={rows}>
              {(entry) => {
                const { line, position } = entry;
                const active =
                  props.mode === 'duplicate' && props.marked.some(({ id }) => id === line.line_id);
                const action = props.mode === 'lines' ? 'Leave out' : 'Separate';
                return (
                  <div className="cp-link" key={line.line_id}>
                    <div>
                      <b>
                        {position} · {line.part_number}
                      </b>{' '}
                      · {line.quantity} {line.unit}
                      <small>
                        {line.description}
                        {line.reference && ' · ' + line.reference}
                      </small>
                    </div>
                    {line.has_children && (props.mode === 'lines' || separate) && (
                      <button
                        className="settings-button"
                        type="button"
                        aria-pressed={props.mode === 'duplicate' ? active : undefined}
                        aria-label={action + ' ' + line.part_number + ' at position ' + position}
                        disabled={props.disabled}
                        onClick={() => choose(entry)}
                      >
                        {active ? 'Marked' : action}
                      </button>
                    )}
                  </div>
                );
              }}
            </PlacementPage>
          </div>
        )}
      </details>
      {props.mode === 'duplicate' && !!props.marked.length && (
        <div className="cp-marked">
          <p>
            Separate copies needed ·{' '}
            {props.marked.map(({ part, position }) => part + ' at ' + position).join(', ')}
          </p>
          {props.onContinue && (
            <button
              type="button"
              disabled={props.disabled}
              className="workspace-primary"
              onClick={props.onContinue}
            >
              Continue in Copy assembly
            </button>
          )}
          <button
            type="button"
            disabled={props.disabled}
            className="settings-button"
            onClick={() => props.onMark([])}
          >
            Keep all children shared
          </button>
        </div>
      )}
    </div>
  );
}
