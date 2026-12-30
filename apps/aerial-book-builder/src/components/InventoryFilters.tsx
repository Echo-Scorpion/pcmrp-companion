import { useId, useRef } from 'react';
import { Search, ListFilter, X } from 'lucide-react';
import type { QuickFilter, ColumnFilter } from '../pages/inventoryTypes';
import { COLUMNS } from '../pages/inventoryTypes';
import { useUiText } from '../service/interfaceLanguage';
import { formatUi } from '../service/interfaceLanguage/issue';

interface InventoryFiltersProps {
  searchText: string;
  onSearchChange: (value: string) => void;
  typeFilter: string;
  onTypeFilterChange: (value: string) => void;
  quickFilter: QuickFilter;
  onQuickFilterChange: (value: QuickFilter) => void;
  columnFilters: Record<string, ColumnFilter>;
  onColumnFilterClear: (field: string) => void;
  debouncedSearch: string;
  uniqueTypes: string[];
  onClearAll: () => void;
  clearAllLabel?: string;
  onAdvancedSearch?: () => void;
}

export function InventoryFilters({
  searchText,
  onSearchChange,
  typeFilter,
  onTypeFilterChange,
  quickFilter,
  onQuickFilterChange,
  columnFilters,
  onColumnFilterClear,
  debouncedSearch,
  uniqueTypes,
  onClearAll,
  clearAllLabel,
  onAdvancedSearch,
}: InventoryFiltersProps) {
  const t = useUiText();
  const invFilterId = useId();
  const search = useRef<HTMLInputElement>(null);
  const types = useRef<HTMLSelectElement>(null);
  const all = useRef<HTMLButtonElement>(null);
  const columnFilterCount = Object.keys(columnFilters).length;
  const hasActiveFilters =
    typeFilter !== 'ALL' ||
    debouncedSearch !== '' ||
    quickFilter !== 'all' ||
    columnFilterCount > 0;

  return (
    <div className="inventory-filters flex flex-wrap items-center gap-x-4 gap-y-2 px-6 pb-3">
      {/* Search */}
      <div className="inventory-search relative flex-1 max-w-md">
        <Search
          size={16}
          aria-hidden="true"
          className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-off"
        />
        <input
          ref={search}
          type="text"
          value={searchText}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={
            onAdvancedSearch
              ? t('Part number or description, like bracket')
              : t('Part number, description, or *UPR* & *CIS*')
          }
          aria-label={t('Search inventory')}
          data-search
          className="w-full ps-9 pe-3 py-2 rounded bg-rivet border border-surface-3
                     text-lift placeholder:text-off text-sm
                     focus:outline-none focus:border-sky
                     transition-colors duration-150"
        />
      </div>

      {onAdvancedSearch && (
        <button type="button" onClick={onAdvancedSearch} className="lookup-trigger">
          <ListFilter size={15} />
          {t('Advanced search')}
        </button>
      )}
      {/* Type filter */}
      <div className="inventory-type-filter flex items-center gap-2">
        <label htmlFor={`${invFilterId}-type`} className="text-xs text-steel">
          {t('Type:')}
        </label>
        <select
          ref={types}
          id={`${invFilterId}-type`}
          value={typeFilter}
          onChange={(e) => onTypeFilterChange(e.target.value)}
          className="bg-rivet border border-surface-3 text-lift text-sm rounded px-2 py-2
                     focus:outline-none focus:border-sky cursor-pointer"
        >
          <option value="ALL">{t('All')}</option>
          {uniqueTypes.map((partType) => (
            <option key={partType} value={partType}>
              {partType}
            </option>
          ))}
        </select>
      </div>

      {/* Quick filter presets */}
      <div
        className="inventory-presets flex items-center gap-1"
        role="group"
        aria-label={t('Stock filter')}
      >
        {(
          [
            { key: 'all', label: 'All' },
            { key: 'in_stock', label: 'In Stock' },
            { key: 'out_of_stock', label: 'Out of Stock' },
            { key: 'obsolete', label: 'Obsolete' },
          ] as const
        ).map((preset) => (
          <button
            key={preset.key}
            ref={preset.key === 'all' ? all : undefined}
            type="button"
            aria-pressed={quickFilter === preset.key}
            onClick={() => onQuickFilterChange(preset.key)}
            className={`px-2.5 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors duration-150
                       ${
                         quickFilter === preset.key
                           ? 'bg-sky/20 text-sky border border-sky'
                           : 'bg-rivet text-steel border border-surface-3 hover:text-lift hover:border-surface-4'
                       }`}
          >
            {t(preset.label)}
          </button>
        ))}
      </div>

      {/* Active filter pills */}
      {hasActiveFilters && (
        <div className="inventory-applied flex items-center gap-2 flex-wrap">
          {quickFilter !== 'all' && (
            <span className="inline-flex items-center gap-1 text-xs bg-sky/15 text-sky rounded px-2 py-1">
              {t(
                quickFilter === 'in_stock'
                  ? 'In Stock'
                  : quickFilter === 'out_of_stock'
                    ? 'Out of Stock'
                    : 'Obsolete',
              )}
              <button
                aria-label={t('Clear stock filter')}
                onClick={() => {
                  onQuickFilterChange('all');
                  all.current?.focus();
                }}
                className="ms-1 text-sky/60 hover:text-sky cursor-pointer"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </span>
          )}
          {typeFilter !== 'ALL' && (
            <span className="inline-flex items-center gap-1 text-xs bg-surface-3 text-lift rounded px-2 py-1">
              {t('Type:')} <bdi>{typeFilter}</bdi>
              <button
                aria-label={t('Clear part type filter')}
                onClick={() => {
                  onTypeFilterChange('ALL');
                  types.current?.focus();
                }}
                className="ms-1 text-off hover:text-lift cursor-pointer"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </span>
          )}
          {debouncedSearch && (
            <span className="inline-flex items-center gap-1 text-xs bg-surface-3 text-lift rounded px-2 py-1">
              {t('Search')}: <bdi>{debouncedSearch}</bdi>
              <button
                aria-label={t('Clear inventory search')}
                onClick={() => {
                  onSearchChange('');
                  search.current?.focus();
                }}
                className="ms-1 text-off hover:text-lift cursor-pointer"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </span>
          )}
          {Object.entries(columnFilters).map(([field, filter]) => {
            const col = COLUMNS.find((c) => c.key === field);
            let desc: string;
            if (filter instanceof Set) {
              const count = filter.size;
              desc = formatUi(t(count === 1 ? '{count} value' : '{count} values'), { count });
            } else if (filter.nonZero) {
              desc = '\u2260 0';
            } else if (filter.min !== undefined && filter.max !== undefined) {
              desc =
                filter.min === filter.max
                  ? `= ${filter.min}`
                  : `${filter.min} \u2013 ${filter.max}`;
            } else if (filter.min !== undefined) {
              desc = `\u2265 ${filter.min}`;
            } else if (filter.max !== undefined) {
              desc = `\u2264 ${filter.max}`;
            } else {
              desc = t('filtered');
            }
            return (
              <span
                key={field}
                className="inline-flex items-center gap-1 text-xs bg-surface-3 text-lift rounded px-2 py-1"
              >
                <ListFilter size={10} className="text-sky" />
                {col?.label}: {desc}
                <button
                  aria-label={formatUi(t('Clear {field} filter'), { field: col?.label ?? field })}
                  onClick={() => {
                    onColumnFilterClear(field);
                    search.current?.focus();
                  }}
                  className="ms-1 text-off hover:text-lift cursor-pointer"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            );
          })}
          {columnFilterCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold uppercase rounded bg-sky/20 text-sky">
              <ListFilter size={10} />
              Filters ({columnFilterCount})
            </span>
          )}
          <button
            onClick={() => {
              onClearAll();
              search.current?.focus();
            }}
            className="text-xs text-sky hover:underline cursor-pointer"
          >
            {clearAllLabel ?? t('Clear all')}
          </button>
        </div>
      )}
    </div>
  );
}
