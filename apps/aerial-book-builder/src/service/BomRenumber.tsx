import { useMemo, useState } from 'react';
import { renumberItems, type EditableLine } from './engineeringBomLines';

export function BomRenumber({
  rows,
  onApply,
  onClose,
}: {
  rows: EditableLine[];
  onApply: (lines: EditableLine[]) => void;
  onClose: () => void;
}) {
  const [keepGroups, setKeepGroups] = useState(true);
  const proposed = useMemo(() => renumberItems(rows, keepGroups), [rows, keepGroups]);
  const old = new Map(rows.map((row, i) => [row.line_id, { item: row.item_number, index: i + 1 }]));
  const moved =
    proposed?.filter((row, index) => old.get(row.line_id)?.index !== index + 1).length ?? 0;
  const changed =
    proposed?.filter((row) => old.get(row.line_id)?.item !== row.item_number).length ?? 0;
  return (
    <section
      className="bom-renumber"
      aria-label="Preview item numbering"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <h3>Preview item numbering</h3>
      <label>
        <input
          type="checkbox"
          autoFocus
          checked={keepGroups}
          onChange={(e) => setKeepGroups(e.target.checked)}
        />
        Keep existing item groups together
      </label>
      {proposed ? (
        <>
          <p role="status" className="bom-line-help">
            {changed} item {changed === 1 ? 'number changes' : 'numbers change'} · {moved}{' '}
            {moved === 1 ? 'line moves' : 'lines move'}.
            {moved > 0
              ? ' Clear the checkbox to keep the current order and give each line its own number.'
              : ' The line order stays the same.'}
          </p>
          <div
            className="bom-grid"
            role="region"
            aria-label="Old and new line numbers"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th>Component</th>
                  <th>Old row</th>
                  <th>New row</th>
                  <th>Old item</th>
                  <th>New item</th>
                </tr>
              </thead>
              <tbody>
                {proposed.map((row, i) => (
                  <tr key={row.line_id}>
                    <th scope="row">{row.part_number}</th>
                    <td>{old.get(row.line_id)?.index}</td>
                    <td>{i + 1}</td>
                    <td>{old.get(row.line_id)?.item || '—'}</td>
                    <td>{row.item_number}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p role="alert">
          This numbering requires more than 10,000 item numbers. pc/MRP accepts 0 through 9999.
        </p>
      )}
      <div className="bom-actions">
        <button className="settings-button" onClick={onClose}>
          Cancel
        </button>
        <button
          className="workspace-primary"
          disabled={!proposed}
          onClick={() => {
            if (proposed) onApply(proposed);
          }}
        >
          Apply item numbers
        </button>
      </div>
    </section>
  );
}
