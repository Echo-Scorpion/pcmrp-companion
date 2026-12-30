import { useContext, useId } from 'react';
import { PartTypePaletteContext } from './partTypePalette';
import type { InventoryQuery } from './generated/types.gen';

export function InventorySearchFields({
  query,
  onChange,
}: {
  query: InventoryQuery;
  onChange: (value: InventoryQuery) => void;
}) {
  const types = useContext(PartTypePaletteContext);
  const id = useId();
  const columns = query.column_filters ?? {};
  const loc = columns.locate;
  function updateColumn(name: string, filter?: (typeof columns)[string]) {
    const next = { ...columns };
    if (filter) next[name] = filter;
    else delete next[name];
    onChange({ ...query, column_filters: next });
  }
  return (
    <div className="lookup-criteria">
      <label>
        Part type
        <input
          list={id}
          maxLength={64}
          value={query.type_filter ?? ''}
          placeholder="All types"
          onChange={(e) => onChange({ ...query, type_filter: e.target.value || null })}
        />
      </label>
      <datalist id={id}>
        {types?.map((t) => (
          <option key={t.name} value={t.name} />
        ))}
      </datalist>
      <label>
        Location code
        <input
          maxLength={256}
          value={loc?.type === 'set' ? loc.values.join(', ') : ''}
          placeholder="All locations"
          onChange={(e) => {
            const values = e.target.value
              .toUpperCase()
              .split(',')
              .map((s) => s.trimStart());
            updateColumn('locate', e.target.value ? { type: 'set', values } : undefined);
          }}
        />
      </label>
      <label>
        Stock status
        <select
          value={query.quick_filter ?? ''}
          onChange={(e) =>
            onChange({
              ...query,
              quick_filter: (e.target.value || null) as InventoryQuery['quick_filter'],
            })
          }
        >
          <option value="">Any status</option>
          <option value="in_stock">In stock</option>
          <option value="out_of_stock">Zero on hand</option>
          <option value="obsolete">Obsolete</option>
        </select>
      </label>
      {(['onhand', 'onorder'] as const).map((field) => {
        const current = columns[field];
        const range = current?.type === 'numeric' ? current : undefined;
        return (
          <fieldset key={field}>
            <legend>{field === 'onhand' ? 'On hand' : 'On order'}</legend>
            {(['min', 'max'] as const).map((bound) => (
              <label key={bound}>
                {bound === 'min' ? 'Minimum' : 'Maximum'}
                <input
                  type="number"
                  step="any"
                  value={range?.[bound] ?? ''}
                  onChange={(e) => {
                    const changed = {
                      ...range,
                      type: 'numeric' as const,
                      [bound]: e.target.value === '' ? undefined : e.target.valueAsNumber,
                    };
                    updateColumn(
                      field,
                      changed.min == null && changed.max == null && !changed.nonZero
                        ? undefined
                        : changed,
                    );
                  }}
                />
              </label>
            ))}
          </fieldset>
        );
      })}
    </div>
  );
}
