import { record } from '../lib/remoteProtocol';
import { COLUMNS } from '../pages/inventoryTypes';
import type { InventoryQuery, ServiceContext } from './generated/types.gen';

export type SavedSearch = { name: string; criteria: InventoryQuery };
type SearchStorage = Pick<Storage, 'getItem' | 'setItem'>;

const shortText = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length <= limit && !/\p{Cc}/u.test(value);

function validFilter([name, filter]: [string, unknown]) {
  const column = COLUMNS.find((field) => field.key === name);
  if (!column || !record(filter)) return false;
  if (filter.type === 'set')
    return (
      Object.keys(filter).length === 2 &&
      Array.isArray(filter.values) &&
      filter.values.length <= 500 &&
      filter.values.every((v) => (column.numeric ? Number.isFinite(v) : shortText(v, 256)))
    );
  const { min, max, nonZero } = filter;
  return (
    !!column.numeric &&
    filter.type === 'numeric' &&
    Object.keys(filter).every((k) => ['type', 'min', 'max', 'nonZero'].includes(k)) &&
    (min == null || (typeof min === 'number' && Number.isFinite(min))) &&
    (max == null || (typeof max === 'number' && Number.isFinite(max))) &&
    (min == null || max == null || min <= max) &&
    (nonZero === undefined || typeof nonZero === 'boolean')
  );
}

function criteriaOnly(query: InventoryQuery): InventoryQuery {
  const { search, type_filter, quick_filter, column_filters, sort_field, sort_dir } = query;
  return { search, type_filter, quick_filter, column_filters, sort_field, sort_dir };
}

function validCriteria(value: unknown): value is InventoryQuery {
  if (!record(value)) return false;
  const { search, type_filter, quick_filter, column_filters, sort_field, sort_dir } = value;
  return (
    Object.keys(value).every((k) => Object.hasOwn(criteriaOnly({}), k)) &&
    (search == null || shortText(search, 256)) &&
    (type_filter == null ||
      (shortText(type_filter, 64) && !!type_filter && type_filter === type_filter.trim())) &&
    (quick_filter == null ||
      quick_filter === 'in_stock' ||
      quick_filter === 'out_of_stock' ||
      quick_filter === 'obsolete') &&
    (sort_field === undefined || COLUMNS.some((c) => c.key === sort_field)) &&
    (sort_dir === undefined || sort_dir === 'asc' || sort_dir === 'desc') &&
    (column_filters === undefined ||
      (record(column_filters) && Object.entries(column_filters).every(validFilter)))
  );
}

const validName = (value: unknown): value is string =>
  shortText(value, 64) && !!value && value === value.trim();

export function inventorySearches(storage: SearchStorage, context: ServiceContext) {
  const key =
    'companion.inventory.searches.v1.' + JSON.stringify([context.instance_id, context.actor_sid]);
  function list(): SavedSearch[] {
    const raw = storage.getItem(key);
    if (raw === null) return [];
    const rows: unknown = JSON.parse(raw);
    const names = new Set<string>();
    if (
      !Array.isArray(rows) ||
      rows.some((row) => {
        if (
          !record(row) ||
          !validName(row.name) ||
          !validCriteria(row.criteria) ||
          Object.keys(row).length !== 2 ||
          names.has(row.name.toUpperCase())
        )
          return true;
        names.add(row.name.toUpperCase());
        return false;
      })
    )
      throw new Error('Saved searches could not be read safely.');
    return rows;
  }
  function store(rows: SavedSearch[]) {
    storage.setItem(key, JSON.stringify(rows));
    return rows;
  }
  return {
    list,
    save(input: string, query: InventoryQuery) {
      const name = input.trim();
      if (!validName(name)) throw new Error('Enter a name of up to 64 characters.');
      const rows = list();
      if (rows.some((row) => row.name.toUpperCase() === name.toUpperCase()))
        throw new Error('This name is already in use. Choose another name.');
      const criteria = criteriaOnly(query);
      if (!validCriteria(criteria)) throw new Error('Check the filters before saving this search.');
      return store([...rows, { name, criteria }]);
    },
    remove(name: string) {
      return store(list().filter((row) => row.name !== name));
    },
  };
}
