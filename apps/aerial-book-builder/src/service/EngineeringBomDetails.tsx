import { lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Copy, X } from 'lucide-react';
import { BomReplaceComponent } from './BomReplaceComponent';
import { openBom } from './engineeringBomClient';
import { PartNumberLink } from './PartNumberLink';
import { BomPartType } from './BomPartTypes';
import {
  lineQuantity,
  sourceKind,
  type EditableLine,
  type VisibleLine,
} from './engineeringBomLines';
import type { BomSearchOwner } from './bomPartSearch';

const BomDrawing = lazy(() =>
  import('./DrawingLibrary').then((module) => ({ default: module.BomDrawing })),
);
type Props = {
  production: ReactNode;
  entry: VisibleLine;
  owner: BomSearchOwner;
  authority: Parameters<typeof openBom>[0];
  editable: boolean;
  active: boolean;
  index: number;
  count: number;
  onClose: () => void;
  onChange: (line: EditableLine) => void;
  onDuplicate: () => void;
  onMove: (direction: -1 | 1) => void;
  onInsert: (after: boolean) => void;
  onOpen: (part: string) => void;
  onOpenPart?: (part: string) => void;
};
export default function EngineeringBomDetails({
  production,
  entry,
  owner,
  authority,
  editable,
  active,
  index,
  count,
  onClose,
  onChange,
  onDuplicate,
  onMove,
  onInsert,
  onOpen,
  onOpenPart,
}: Props) {
  const { line, path, parentPart } = entry;
  const openComponent =
    line.component_request?.kind !== 'part'
      ? onOpen
      : line.component_requirement === 'capture'
        ? undefined
        : onOpenPart;
  const [tab, setTab] = useState<'Component' | 'Drawing' | 'Production'>('Component');
  const [replace, setReplace] = useState(false);
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTrigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (replace) replaceInput.current?.focus();
  }, [replace]);
  return (
    <aside className="bom-detail" aria-label="BOM line details">
      <header>
        <div>
          <small>
            Line {entry.positions?.join('.') ?? entry.ordinal} · Component in {parentPart}
          </small>
          <h3>
            {line.component_requirement ? (
              openComponent ? (
                <button className="bom-link" onClick={() => openComponent(line.part_number)}>
                  {line.part_number}
                </button>
              ) : (
                line.part_number
              )
            ) : (
              <PartNumberLink partNumber={line.part_number} />
            )}
          </h3>
          <p>{line.description}</p>
        </div>
        <button className="bom-icon" onClick={onClose} aria-label="Close line details">
          <X size={17} />
        </button>
      </header>
      <p className="bom-path" aria-label="BOM path">
        {path.join(' › ')}
      </p>
      <div className="bom-caption">
        <BomPartType
          part={line.part_number}
          type={line.part_category}
          inventoryPart={!line.component_requirement}
        />
        {line.part_kind && <span>{sourceKind(line.part_kind)}</span>}
      </div>
      <div className="inventory-detail-tabs" role="group" aria-label="Line information">
        {(['Component', 'Drawing', 'Production'] as const).map((t) => (
          <button
            key={t}
            type="button"
            className={t === 'Production' ? 'bor-tab' : undefined}
            title={t === 'Production' ? 'Operation instructions and substitutes' : undefined}
            aria-pressed={t === tab}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === 'Production' ? (
        production
      ) : tab === 'Drawing' ? (
        <Suspense fallback={<p>Opening drawing…</p>}>
          {active && (
            <BomDrawing
              key={line.part_number}
              context={owner.context}
              part={line.part_number}
              pendingComponent={!!line.component_requirement}
              onAccessLost={authority.onAccessLost}
            />
          )}
        </Suspense>
      ) : (
        <>
          {entry.depth > 0 && (
            <p className="bom-line-help">
              This line belongs to {parentPart}. Open its BOM to edit the line.
            </p>
          )}
          <div className="bom-detail-fields">
            <label>
              Item number
              <input
                readOnly={!editable}
                value={line.item_number}
                onChange={(e) => onChange({ ...line, item_number: e.target.value })}
              />
            </label>
            <label>
              Quantity per parent ({line.unit || 'unit unknown'})
              <input
                readOnly={!editable}
                inputMode="decimal"
                aria-invalid={lineQuantity(line.quantity) === null}
                value={line.quantity}
                onChange={(e) => onChange({ ...line, quantity: e.target.value })}
              />
            </label>
            <label className="bom-wide">
              Line instructions
              <textarea
                readOnly={!editable}
                rows={3}
                value={line.reference}
                onChange={(e) => onChange({ ...line, reference: e.target.value })}
              />
            </label>
            {(['effective_from', 'effective_to'] as const).map((field) => (
              <label key={field}>
                {field === 'effective_from' ? 'Effective from' : 'Effective through'}
                <input
                  type="date"
                  readOnly={!editable}
                  value={line[field] ?? ''}
                  onChange={(e) => onChange({ ...line, [field]: e.target.value || null })}
                />
              </label>
            ))}
          </div>
          {editable && (
            <div className="bom-line-commands">
              <button className="settings-button" onClick={() => onInsert(false)}>
                Insert above
              </button>
              <button className="settings-button" onClick={() => onInsert(true)}>
                Insert below
              </button>
              <button className="settings-button" onClick={onDuplicate}>
                <Copy size={14} /> Duplicate
              </button>
              <button
                className="settings-button"
                aria-expanded={replace}
                ref={replaceTrigger}
                onClick={() => {
                  setReplace(!replace);
                }}
              >
                Replace component
              </button>
              <button className="settings-button" disabled={index <= 0} onClick={() => onMove(-1)}>
                <ArrowUp size={14} /> Move up
              </button>
              <button
                className="settings-button"
                disabled={index < 0 || index >= count - 1}
                onClick={() => onMove(1)}
              >
                <ArrowDown size={14} /> Move down
              </button>
            </div>
          )}
          {replace && editable && (
            <BomReplaceComponent
              inputRef={replaceInput}
              entry={entry}
              owner={owner}
              authority={authority}
              onChange={onChange}
              onClose={() => {
                setReplace(false);
                replaceTrigger.current?.focus();
              }}
            />
          )}
          {entry.depth > 0 && (
            <button className="settings-button" onClick={() => onOpen(parentPart)}>
              Edit containing BOM
            </button>
          )}
        </>
      )}
    </aside>
  );
}
