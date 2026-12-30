import { useState, useEffect, useCallback, useRef } from 'react';
import { Plus, Pencil, Trash2, GripVertical } from 'lucide-react';
import { sidecarCall } from '../../hooks/useSidecar';
import { PartTypeForm } from './PartTypeForm';
import type { PartType } from '../../types';

export function PartTypesTab() {
  const [types, setTypes] = useState<PartType[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (message) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [message]);
  const [saving, setSaving] = useState(false);
  const [remove, setRemove] = useState<string | null>(null);
  const [editingType, setEditingType] = useState<PartType | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [drag, setDrag] = useState<{ from: number; over: number; pointer: number } | null>(null);
  const deleteOrigin = useRef<HTMLButtonElement | null>(null);
  const keepButton = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (remove) keepButton.current?.focus();
  }, [remove]);
  const listRef = useRef<HTMLUListElement>(null);
  const activeRequest = useRef<symbol | null>(null);
  const busy = loading || saving || failed;

  const loadTypes = useCallback(async () => {
    const request = Symbol('part type request');
    activeRequest.current = request;
    setLoading(true);
    try {
      const next = await sidecarCall<PartType[]>('list_part_types', {});
      if (request === activeRequest.current) {
        setTypes(next);
        setFailed(false);
      }
    } catch {
      if (request === activeRequest.current) setFailed(true);
    } finally {
      if (request === activeRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadTypes();
    });
    return () => {
      active = false;
      activeRequest.current = null;
    };
  }, [loadTypes]);

  async function handleDelete(name: string) {
    if (busy || remove !== name) return;
    setRemove(null);
    setMessage('');
    setSaving(true);
    try {
      await sidecarCall('delete_part_type', { name });
      window.dispatchEvent(new Event('part-types-changed'));
      await loadTypes();
    } catch (error) {
      setMessage(
        'Could not remove ' +
          name +
          '. ' +
          (error instanceof Error ? error.message : String(error)),
      );
    } finally {
      setSaving(false);
    }
  }

  async function move(from: number, to: number) {
    if (busy || from === to || !types[from] || !types[to]) return;
    setMessage('');
    setRemove(null);
    setSaving(true);
    const next = [...types];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setTypes(next.map((pt, index) => ({ ...pt, sort_order: index + 1 })));
    try {
      await sidecarCall('reorder_part_types', {
        expected: types.map((t) => t.name),
        ordered: next.map((t) => t.name),
      });
      window.dispatchEvent(new Event('part-types-changed'));
    } catch (error) {
      setMessage(
        'Could not confirm the new order. ' +
          (error instanceof Error ? error.message : String(error)),
      );
      setTypes(types);
      await loadTypes();
    } finally {
      setSaving(false);
    }
  }

  // Capture belongs to the grip. Leaving the panel or cancelling the pointer
  // cannot complete a later drag in a different part of the app.
  function targetAt(x: number, y: number) {
    if (!listRef.current) return -1;
    return Array.from(listRef.current.children).findIndex((row) => {
      const rect = row.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    });
  }

  if (loading && !types.length)
    return (
      <p role="status" className="text-sm text-steel">
        Loading part types…
      </p>
    );

  if (editingType || isAdding) {
    return (
      <PartTypeForm
        partType={editingType}
        existingCount={types.length}
        existingColors={types.map((t) => t.color)}
        onSave={async () => {
          setEditingType(null);
          setIsAdding(false);
          await loadTypes();
        }}
        onCancel={() => {
          setEditingType(null);
          setIsAdding(false);
        }}
      />
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-semibold text-lift uppercase tracking-wide">Part Types</h3>
        <button
          disabled={busy}
          onClick={() => setIsAdding(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs
                     font-medium bg-sky text-lift cursor-pointer
                     hover:brightness-110 transition-colors duration-150"
        >
          <Plus size={14} />
          New Type
        </button>
      </div>

      {failed && (
        <div role="alert" className="mb-3 flex items-center justify-between gap-3 text-sm">
          <p>Could not load part types.</p>
          <button
            type="button"
            className="rounded border border-sky px-3 py-1.5 text-xs text-sky font-semibold hover:bg-sky/10 focus-visible:outline-2 disabled:opacity-50"
            disabled={saving || loading}
            onClick={loadTypes}
          >
            Retry part types
          </button>
        </div>
      )}
      {message && (
        <p ref={errorRef} role="alert" className="mb-3 text-sm text-error">
          {message}
        </p>
      )}
      {!failed && (
        <p role="status" className="mb-3 text-xs text-steel">
          {saving
            ? 'Saving changes…'
            : types.length
              ? 'Drag a grip or focus it and use ↑ or ↓ to move a type.'
              : 'Choose New Type to add your first part type.'}
        </p>
      )}
      <ul
        aria-label="Part types"
        aria-busy={loading || saving}
        ref={listRef}
        className="flex flex-col gap-2"
      >
        {types.map((pt, idx) => (
          <li
            key={pt.name}
            aria-label={pt.name}
            className={`flex flex-wrap items-center gap-3 px-3 py-2.5 rounded bg-surface-3
                       transition-opacity duration-100
                       focus-visible:ring-1 focus-visible:ring-sky focus-visible:outline-none
                       ${drag?.from === idx ? 'opacity-40' : ''}
                       ${drag && drag.over === idx && drag.from !== idx ? 'ring-1 ring-sky' : ''}`}
          >
            <button
              type="button"
              aria-label={'Move ' + pt.name}
              aria-keyshortcuts="ArrowUp ArrowDown"
              title="Drag or use the up and down arrow keys"
              aria-disabled={busy}
              className="shrink-0 cursor-grab touch-none rounded p-1 text-steel hover:bg-surface-4 hover:text-lift focus-visible:outline-2 active:cursor-grabbing"
              onKeyDown={(e) => {
                if (e.key === 'Escape' && drag) {
                  e.preventDefault();
                  e.stopPropagation();
                  setDrag(null);
                }
                if (!drag && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault();
                  e.stopPropagation();
                  void move(idx, idx + (e.key === 'ArrowUp' ? -1 : 1));
                }
              }}
              onPointerDown={(e) => {
                if (busy || drag || !e.isPrimary || e.button !== 0) return;
                e.currentTarget.focus();
                e.currentTarget.setPointerCapture(e.pointerId);
                setDrag({ from: idx, over: idx, pointer: e.pointerId });
              }}
              onPointerMove={(e) => {
                if (!drag || drag.pointer !== e.pointerId) return;
                const over = targetAt(e.clientX, e.clientY);
                if (drag.over !== over) setDrag({ ...drag, over });
              }}
              onPointerUp={(e) => {
                if (!drag || drag.pointer !== e.pointerId) return;
                setDrag(null);
                void move(drag.from, targetAt(e.clientX, e.clientY));
              }}
              onPointerCancel={() => setDrag(null)}
              onLostPointerCapture={() => setDrag(null)}
            >
              <GripVertical size={16} />
            </button>

            {/* Color swatch */}
            <span className="w-4 h-4 rounded-sm shrink-0" style={{ backgroundColor: pt.color }} />

            {/* Info */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className="inline-block rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wide"
                  style={{
                    backgroundColor: `${pt.color}33`,
                    color: pt.color,
                  }}
                >
                  {pt.name}
                </span>
                {pt.is_work_order && (
                  <span className="text-[10px] text-steel" title="Generates Work Orders">
                    WO
                  </span>
                )}
                {pt.show_in_production_orders && (
                  <span className="text-[10px] text-steel" title="Shown in Production Orders">
                    PO
                  </span>
                )}
                {pt.show_in_shipout && (
                  <span className="text-[10px] text-steel" title="Shown in Shipout List">
                    S/O
                  </span>
                )}
                {pt.default_lead_time_days > 0 && (
                  <span className="text-[10px] text-steel">{pt.default_lead_time_days}d</span>
                )}
              </div>
              {pt.description && (
                <p className="text-xs text-steel mt-0.5 truncate">{pt.description}</p>
              )}
            </div>

            {/* Actions */}
            <button
              disabled={busy}
              onClick={() => {
                setMessage('');
                setRemove(null);
                setEditingType(pt);
              }}
              className="p-1 text-steel hover:text-lift cursor-pointer rounded
                         hover:bg-surface-4 transition-colors duration-150"
              title="Edit this part type's name, color, and flags"
              aria-label="Edit part type"
            >
              <Pencil size={14} />
            </button>
            <button
              disabled={busy}
              onClick={(e) => {
                deleteOrigin.current = e.currentTarget;
                setMessage('');
                setRemove(pt.name);
              }}
              className="p-1 text-steel hover:text-error cursor-pointer rounded
                         hover:bg-surface-4 transition-colors duration-150"
              title="Permanently delete this part type"
              aria-label="Delete part type"
            >
              <Trash2 size={14} />
            </button>
            {remove === pt.name && (
              <div className="basis-full rounded border border-error/50 p-3 text-sm">
                <p className="font-medium">Remove {remove}?</p>
                <p className="my-2 text-xs text-steel">
                  Check which parts use this type before removing it.
                </p>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    ref={keepButton}
                    className="rounded border border-sky px-3 py-1.5 text-xs text-sky font-semibold hover:bg-sky/10 focus-visible:outline-2 disabled:opacity-50"
                    onClick={() => {
                      setRemove(null);
                      deleteOrigin.current?.focus();
                    }}
                  >
                    Keep type
                  </button>
                  <button
                    type="button"
                    className="rounded border border-error px-3 py-1.5 text-xs text-error hover:bg-error/10 focus-visible:outline-2"
                    disabled={busy}
                    onClick={() => handleDelete(remove)}
                  >
                    {'Remove ' + remove}
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
