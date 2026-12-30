import { useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, GripVertical, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { fieldKinds, numberPattern, numeric } from './controlledModel';
import type { ControlledField } from './generated/types.gen';

function newField(label = '', kind: ControlledField['kind'] = 'text'): ControlledField {
  return { key: 'f' + crypto.randomUUID().replaceAll('-', ''), label, kind, required: true };
}
function inspection() {
  return [
    { ...newField('Side', 'choice'), choices: ['Left', 'Right'] },
    { ...newField('Width', 'measurement'), unit: 'mm', hint: 'Measure across the flat faces.' },
    { ...newField('Surface finish', 'pass_fail'), hint: 'Look for scratches and dents.' },
    newField('Inspection complete', 'signoff'),
  ];
}

export function ControlledFieldDesigner({
  fields,
  change,
}: {
  fields: ControlledField[];
  change: (next: ControlledField[]) => void;
}) {
  const region = useRef<HTMLElement>(null);
  const helpId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const [drag, setDrag] = useState<number>();
  const [removed, setRemoved] = useState<{ field: ControlledField; index: number }>();
  const [message, setMessage] = useState('');
  const full = fields.length >= 60;
  const required = fields.filter((field) => field.required).length;
  function focus(key?: string, direction?: number) {
    requestAnimationFrame(() => {
      if (!key) return addButton.current?.focus();
      const group = region.current?.querySelector('[data-field="' + key + '"]');
      if (!group) return;
      // Keep keyboard reordering on the same check. At the first or last
      // position the pressed arrow is disabled, so focus the reverse arrow.
      const arrow =
        direction &&
        group.querySelector<HTMLButtonElement>('[data-shift="' + direction + '"]:enabled');
      const fallback = direction ? 'button[data-shift]:enabled' : 'input';
      (arrow || group.querySelector<HTMLElement>(fallback))?.focus();
    });
  }
  function insert(index: number, field: ControlledField) {
    if (full) return;
    const next = [...fields];
    next.splice(index, 0, field);
    change(next);
    setMessage('Field added at position ' + (Math.min(index, fields.length) + 1) + '.');
    focus(field.key);
  }
  function duplicate(index: number) {
    const original = fields[index];
    const labels = new Set(fields.map((field) => field.label.toLowerCase().trim()));
    const base = (Array.from(original.label.trim()).slice(0, 108).join('') || 'Field') + ' copy';
    let name = base;
    for (let i = 2; labels.has(name.toLowerCase()); i++) name = base + ' ' + i;
    insert(index + 1, { ...original, key: newField().key, label: name });
  }
  function move(index: number, step: number) {
    const next = [...fields];
    next.splice(index + step, 0, ...next.splice(index, 1));
    change(next);
    setMessage((fields[index].label || 'Field') + ' moved to position ' + (index + step + 1) + '.');
    focus(fields[index].key, Math.sign(step));
  }
  return (
    <section className="cd-stack" ref={region} aria-label="Field designer">
      <div className="cd-heading">
        <h3>Response fields</h3>
        {(!fields.length ||
          (fields.length === 1 &&
            !fields[0].label &&
            !fields[0].hint &&
            fields[0].kind === 'text')) && (
          <button
            type="button"
            className="workspace-button"
            onClick={() => {
              const starter = inspection();
              change(starter);
              setMessage(
                'Four example checks added. Set the limits from your instructions before approving.',
              );
              focus(starter[0].key);
            }}
          >
            Start with an inspection
          </button>
        )}
      </div>
      <p className="cd-muted">
        Give each check a different label. A required check must be answered before signing. Drag
        the handle or use the arrows to change the order.
      </p>
      {fields.some((field) => field.kind === 'choice') && (
        <p className="cd-muted" id={helpId + '-choices'}>
          Enter 2 to 20 distinct choices, one per line. Each choice can be up to 120 characters.
        </p>
      )}
      {fields.some(numeric) && (
        <p className="cd-muted" id={helpId + '-limits'}>
          Use the limits from the work instructions. Values at either limit are accepted. A reading
          outside the limits needs a note. Leave a limit blank if it does not apply.
        </p>
      )}
      {full && (
        <p className="cd-warning" role="status">
          Field limit reached. Remove a field before adding another.
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {removed && (
        <div className="cd-actions">
          Field removed · {removed.field.label || 'Untitled'}
          <button
            type="button"
            className="workspace-button"
            disabled={full}
            onClick={() => {
              insert(removed.index, removed.field);
              setRemoved(undefined);
            }}
          >
            <RotateCcw size={15} />
            Undo removal
          </button>
        </div>
      )}
      {fields.map((field, index) => {
        const update = (patch: Partial<ControlledField>) =>
          change(fields.map((f, i) => (i === index ? { ...f, ...patch } : f)));
        return (
          <fieldset
            key={field.key}
            className="cd-field"
            data-field={field.key}
            data-dragging={drag === index || undefined}
            onDragOver={(e) => {
              if (drag !== undefined) e.preventDefault();
            }}
            onDrop={(e) => {
              if (drag === undefined) return;
              e.preventDefault();
              if (drag !== index) move(drag, index - drag);
              setDrag(undefined);
            }}
          >
            <legend>Field {index + 1}</legend>
            <span
              className="cd-grip"
              title="Drag to reorder"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-companion-field', field.key);
                setDrag(index);
              }}
              onDragEnd={() => setDrag(undefined)}
            >
              <GripVertical size={20} />
            </span>
            <div className="cd-grid">
              <label>
                Field label *
                <input
                  value={field.label}
                  placeholder="For example, Plate width"
                  maxLength={120}
                  required
                  onChange={(e) => update({ label: e.target.value })}
                />
              </label>
              <label>
                Field type
                <select
                  value={field.kind}
                  onChange={(e) => update({ kind: e.target.value as ControlledField['kind'] })}
                >
                  {Object.entries(fieldKinds).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Operator hint
                <input
                  maxLength={120}
                  value={field.hint ?? ''}
                  placeholder="Where or how to check"
                  onChange={(e) => update({ hint: e.target.value })}
                />
              </label>
              {numeric(field) && (
                <>
                  <label>
                    Unit{field.kind === 'measurement' ? ' *' : ''}
                    <input
                      maxLength={30}
                      required={field.kind === 'measurement'}
                      value={field.unit ?? ''}
                      placeholder="For example, mm"
                      onChange={(e) => update({ unit: e.target.value })}
                    />
                  </label>
                  {(['minimum', 'maximum'] as const).map((bound) => (
                    <label key={bound}>
                      {bound === 'minimum' ? 'Minimum' : 'Maximum'}
                      <input
                        inputMode="decimal"
                        value={field[bound] ?? ''}
                        maxLength={25}
                        pattern={numberPattern(field.kind)}
                        aria-describedby={helpId + '-limits'}
                        title={
                          field.kind === 'integer'
                            ? 'Enter a whole number with up to 15 digits'
                            : 'Use up to 15 digits before the decimal point and 8 after it'
                        }
                        onChange={(e) => update({ [bound]: e.target.value })}
                      />
                    </label>
                  ))}
                </>
              )}
              {field.kind === 'choice' && (
                <label className="cd-span">
                  Choices, one per line *
                  <textarea
                    aria-describedby={helpId + '-choices'}
                    required
                    rows={3}
                    maxLength={2420}
                    value={(field.choices ?? []).join('\n')}
                    onChange={(e) => update({ choices: e.target.value.split('\n') })}
                  />
                </label>
              )}
            </div>
            <div className="cd-actions">
              <label className="cd-check">
                <input
                  type="checkbox"
                  checked={field.required}
                  onChange={(e) => update({ required: e.target.checked })}
                />
                Required
              </label>
              <button
                type="button"
                className="workspace-button"
                data-shift="-1"
                aria-label={'Move field ' + (index + 1) + ' up'}
                disabled={!index}
                onClick={() => move(index, -1)}
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                className="workspace-button"
                data-shift="1"
                aria-label={'Move field ' + (index + 1) + ' down'}
                disabled={index === fields.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                className="workspace-button"
                disabled={full}
                aria-label={'Insert after field ' + (index + 1)}
                onClick={() => insert(index + 1, newField())}
              >
                <Plus size={14} />
                Insert below
              </button>
              <button
                type="button"
                className="workspace-button"
                disabled={full}
                aria-label={'Duplicate field ' + (index + 1)}
                onClick={() => duplicate(index)}
              >
                <Copy size={14} />
                Duplicate
              </button>
              <button
                type="button"
                className="workspace-button"
                aria-label={'Remove field ' + (index + 1)}
                onClick={() => {
                  setRemoved({ field, index });
                  const next = fields.filter((f) => f.key !== field.key);
                  change(next);
                  setMessage('Field ' + (index + 1) + ' removed. Use Undo removal to restore it.');
                  focus((next[index] ?? next[index - 1])?.key);
                }}
              >
                <Trash2 size={14} />
                Remove
              </button>
            </div>
          </fieldset>
        );
      })}
      <div className="cd-actions">
        <button
          ref={addButton}
          type="button"
          className="workspace-button"
          disabled={full}
          onClick={() => insert(fields.length, newField())}
        >
          <Plus size={15} />
          Add field
        </button>
        <button
          type="button"
          className="workspace-button"
          disabled={full}
          onClick={() => insert(fields.length, newField('', 'measurement'))}
        >
          Add measurement
        </button>
        <button
          type="button"
          className="workspace-button"
          disabled={full}
          onClick={() => insert(fields.length, newField('', 'pass_fail'))}
        >
          Add pass or fail
        </button>
        <span className="cd-muted">
          {fields.length} of 60 fields · {required} required
        </span>
      </div>
    </section>
  );
}
