import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { ClipboardList, Eye, X } from 'lucide-react';
import type { BookDeliveryView } from './generated/types.gen';
import type { ReportSelection } from './reportFiles';
import { checklistRows, type OpenChecklist } from './bookChecklistSections';
import BookPreview from './BookPreview';
import './bookChecklists.css';

type Props = {
  ref?: Ref<OpenChecklist>;
  selection: ReportSelection;
  delivery: BookDeliveryView;
  sectionPages?: number[] | null;
  online: boolean;
  onAccessLost: () => void;
};

export default function BookChecklists({
  ref,
  selection,
  delivery,
  sectionPages,
  online,
  onAccessLost,
}: Props) {
  const rows = checklistRows(delivery, sectionPages);
  const [selected, select] = useState<number | null>(null);
  const [zoom, setZoom] = useState('width');
  const current = selected === null ? undefined : rows[selected];
  const grouped = delivery.delivery_mode === 'print';
  useImperativeHandle(
    ref,
    (): OpenChecklist =>
      ({ serial, index }) => {
        if (online && rows[index]?.serial === serial) select(index);
      },
    [rows, online],
  );
  if (!rows.length)
    return <p className="book-checklist-empty">No production checklist is listed in this Book.</p>;

  return (
    <section className="book-checklists" aria-label="Production checklists">
      <h2>
        <ClipboardList size={19} aria-hidden="true" />
        Production checklists ({rows.length})
      </h2>
      <p>
        {grouped
          ? 'Review each print group with any attached audit pages.'
          : 'Review the original Book PDF by serial number.'}
        {!online && ' Reconnect to preview pages.'}
      </p>
      <ul aria-label="Checklist serials" data-grouped={grouped || !!rows[0].range}>
        {rows.map(({ label, group, artifact, range, index }) => (
          <li key={index}>
            <strong>{label}</strong>
            {range && (
              <span>
                {range.start === range.end
                  ? `Page ${range.start}`
                  : `Pages ${range.start}–${range.end}`}
              </span>
            )}
            {group && (
              <span>
                Group {group} · {artifact.page_count} {artifact.page_count === 1 ? 'page' : 'pages'}
              </span>
            )}
            <button
              type="button"
              className="book-btn"
              disabled={!online}
              aria-label={`Preview checklist for ${label}${group ? ', group ' + group : ''}`}
              aria-haspopup="dialog"
              onClick={() => select(index)}
            >
              <Eye size={16} aria-hidden="true" />
              Preview
            </button>
          </li>
        ))}
      </ul>
      {selected !== null && current && (
        <ChecklistDialog onClose={() => select(null)}>
          <label className="book-checklist-serial">
            Checklist serial
            <select
              className="book-input"
              value={selected}
              onChange={(event) => select(Number(event.target.value))}
            >
              {rows.map(({ label, group, index }) => (
                <option value={index} key={index}>
                  {group ? `${label} · Group ${group}` : label}
                </option>
              ))}
            </select>
          </label>
          <BookPreview
            key={current.artifact.artifact_id}
            selection={{ ...selection, artifact: current.artifact }}
            group={current.group}
            range={current.range}
            serial={current.serial}
            repeated={current.repeated}
            zoom={zoom}
            onZoom={setZoom}
            onAccessLost={onAccessLost}
          />
        </ChecklistDialog>
      )}
    </section>
  );
}

function ChecklistDialog({
  children,
  onClose,
}: {
  children: React.ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="book-checklist-preview"
      aria-labelledby="book-checklist-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id="book-checklist-title">Production checklist preview</h2>
        <button type="button" className="book-btn book-btn-quiet" onClick={onClose}>
          <X size={16} aria-hidden="true" />
          Close
        </button>
      </header>
      {children}
    </dialog>
  );
}
