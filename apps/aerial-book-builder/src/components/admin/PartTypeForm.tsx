import { useState, useId } from 'react';
import { ArrowLeft } from 'lucide-react';
import { sidecarCall } from '../../hooks/useSidecar';
import { generateAutoColor } from './colorUtils';
import type { PartType } from '../../types';

export interface PartTypeFormProps {
  partType: PartType | null;
  existingCount: number;
  existingColors: string[];
  onSave: () => void;
  onCancel: () => void;
}

export function PartTypeForm({
  partType,
  existingCount,
  existingColors,
  onSave,
  onCancel,
}: PartTypeFormProps) {
  const isEdit = partType !== null;
  const [name, setName] = useState(partType?.name ?? '');
  const [color, setColor] = useState(partType?.color ?? '#17AEEB');
  const [description, setDescription] = useState(partType?.description ?? '');
  const [sortOrder, setSortOrder] = useState(partType?.sort_order ?? existingCount + 1);
  const [isWorkOrder, setIsWorkOrder] = useState(partType?.is_work_order ?? false);
  const [showInProdOrders, setShowInProdOrders] = useState(
    partType?.show_in_production_orders ?? true,
  );
  const [showInShipout, setShowInShipout] = useState(partType?.show_in_shipout ?? false);
  const [leadTimeDays, setLeadTimeDays] = useState(partType?.default_lead_time_days ?? 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formId = useId();

  async function handleSubmit() {
    if (saving) return;
    const trimmedName = name.trim().toUpperCase();
    if (!trimmedName) {
      setError('Name is required.');
      return;
    }
    if (!color.trim()) {
      setError('Color is required.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      if (isEdit) {
        // A colleague may have reordered the types or changed a flag while
        // this form was open. Send only the fields this editor touched.
        const changes = {
          color,
          description,
          sort_order: sortOrder,
          is_work_order: isWorkOrder,
          show_in_production_orders: showInProdOrders,
          show_in_shipout: showInShipout,
          default_lead_time_days: leadTimeDays,
        };
        const updateParams: Record<string, unknown> = {};
        for (const field of Object.keys(changes) as Array<keyof typeof changes>) {
          if (changes[field] !== partType[field]) updateParams[field] = changes[field];
        }
        if (trimmedName !== partType.name) updateParams.new_name = trimmedName;
        if (Object.keys(updateParams).length) {
          await sidecarCall('update_part_type', { name: partType.name, ...updateParams });
        }
      } else {
        await sidecarCall('add_part_type', {
          name: trimmedName,
          color,
          description,
          sort_order: sortOrder,
          is_work_order: isWorkOrder,
          show_in_production_orders: showInProdOrders,
          show_in_shipout: showInShipout,
          default_lead_time_days: leadTimeDays,
        });
      }
      window.dispatchEvent(new Event('part-types-changed'));
      onSave();
    } catch (e) {
      setError(String(e));
    }
    setSaving(false);
  }

  return (
    <fieldset
      disabled={saving}
      aria-busy={saving}
      className="min-w-0 border-0 p-0 disabled:cursor-wait"
    >
      <button
        onClick={onCancel}
        className="flex items-center gap-1 text-sm text-steel hover:text-lift cursor-pointer mb-4"
        aria-label="Back to Part Types"
      >
        <ArrowLeft size={14} />
        Back to Part Types
      </button>
      <h3 className="text-sm font-semibold text-lift mb-4">
        {isEdit ? `Edit ${partType!.name}` : 'New Part Type'}
      </h3>

      <div className="flex flex-col gap-3">
        {/* Name */}
        <div>
          <label htmlFor={`${formId}-name`} className="block text-xs font-medium text-steel mb-1">
            Name
          </label>
          <input
            id={`${formId}-name`}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. CNC PLASMA"
            className="w-full px-3 py-2 bg-rivet border border-surface-3 text-lift
                       placeholder:text-off rounded text-sm"
          />
        </div>

        {/* Color */}
        <div>
          <label htmlFor={`${formId}-color`} className="block text-xs font-medium text-steel mb-1">
            Color
          </label>
          <div className="flex items-center gap-2">
            <input
              id={`${formId}-color`}
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              className="w-10 h-10 rounded cursor-pointer border border-surface-3 bg-transparent"
            />
            <input
              type="text"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              placeholder="#FF6600"
              className="flex-1 px-3 py-2 bg-rivet border border-surface-3 text-lift
                         placeholder:text-off rounded text-sm font-mono"
            />
            <button
              type="button"
              onClick={() => setColor(generateAutoColor(existingColors))}
              className="px-3 py-2 rounded text-xs font-medium bg-surface-3 text-steel
                         hover:text-lift hover:bg-surface-4 cursor-pointer
                         transition-colors duration-150"
            >
              Auto
            </button>
            {/* Preview badge */}
            <span
              className="inline-block rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wide"
              style={{
                backgroundColor: `${color}33`,
                color: color,
              }}
            >
              {name || 'SAMPLE'}
            </span>
          </div>
        </div>

        {/* Description */}
        <div>
          <label htmlFor={`${formId}-desc`} className="block text-xs font-medium text-steel mb-1">
            Description
          </label>
          <input
            id={`${formId}-desc`}
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional description"
            className="w-full px-3 py-2 bg-rivet border border-surface-3 text-lift
                       placeholder:text-off rounded text-sm"
          />
        </div>

        {/* Sort Order */}
        <div>
          <label htmlFor={`${formId}-sort`} className="block text-xs font-medium text-steel mb-1">
            Sort Order
          </label>
          <input
            id={`${formId}-sort`}
            type="number"
            value={sortOrder}
            onChange={(e) => setSortOrder(Number(e.target.value))}
            min={0}
            className="w-24 px-3 py-2 bg-rivet border border-surface-3 text-lift rounded text-sm"
          />
        </div>

        {/* Lead Time */}
        <div>
          <label htmlFor={`${formId}-lead`} className="block text-xs font-medium text-steel mb-1">
            Default Lead Time (days)
          </label>
          <input
            id={`${formId}-lead`}
            type="number"
            value={leadTimeDays}
            onChange={(e) => setLeadTimeDays(Number(e.target.value))}
            min={0}
            className="w-24 px-3 py-2 bg-rivet border border-surface-3 text-lift rounded text-sm"
          />
          <p className="text-[10px] text-steel/60 mt-0.5">
            Used for production planning when PCMRP lead time is missing.
          </p>
        </div>

        {/* Checkboxes */}
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={isWorkOrder}
            onChange={() => setIsWorkOrder(!isWorkOrder)}
            className="accent-sky h-4 w-4"
          />
          <span className="text-sm text-steel">Generates Work Orders</span>
        </label>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={showInProdOrders}
            onChange={() => setShowInProdOrders(!showInProdOrders)}
            className="accent-sky h-4 w-4"
          />
          <span className="text-sm text-steel">Show in Production Orders</span>
        </label>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={showInShipout}
            onChange={() => setShowInShipout(!showInShipout)}
            className="accent-sky h-4 w-4"
          />
          <span className="text-sm text-steel">Show in Shipout List</span>
        </label>

        {error && (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        )}

        {/* Actions */}
        <div className="flex items-center gap-2 pt-2">
          <button
            onClick={handleSubmit}
            disabled={saving}
            className="px-4 py-2 rounded text-sm font-medium bg-bucket text-lift
                       cursor-pointer hover:brightness-110
                       transition-colors duration-150
                       disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Create Type'}
          </button>
          <button
            onClick={onCancel}
            className="px-4 py-2 rounded text-sm text-steel bg-transparent
                       border border-surface-3 cursor-pointer
                       hover:text-lift hover:border-surface-4
                       transition-colors duration-150"
          >
            Cancel
          </button>
        </div>
      </div>
    </fieldset>
  );
}
