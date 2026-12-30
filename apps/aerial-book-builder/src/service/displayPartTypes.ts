import type { PartType, TypeRegistry } from './generated/types.gen';
import { partDestinationLabels } from './workspacePages';

/** Apply the same forward-compatible workflow destinations to full and compact Settings. */
export function displayPartTypes(
  types: PartType[],
  quoteDestinations?: string[] | null,
  bomDestinations?: string[] | null,
) {
  if (!quoteDestinations?.length && !bomDestinations?.length) return types;
  const names = new Set(quoteDestinations);
  const editors = new Set(bomDestinations);
  return types.map((type) =>
    editors.has(type.name)
      ? { ...type, shortage_destination: 'bom-editor' as const }
      : names.has(type.name)
        ? { ...type, shortage_destination: 'quotes' as const }
        : type,
  );
}

function validType(type: PartType) {
  if (
    !type ||
    typeof type.name !== 'string' ||
    !type.name.trim() ||
    Array.from(type.name).some((char) => char.charCodeAt(0) < 32)
  )
    return false;
  const target = type.shortage_destination;
  return (
    [type.color, type.description].every((value) => value === null || typeof value === 'string') &&
    [
      type.is_work_order,
      type.is_builtin,
      type.show_in_production_orders,
      type.show_in_shipout,
    ].every((value) => value === null || typeof value === 'boolean') &&
    [type.sort_order, type.default_lead_time_days].every(
      (value) => value === null || Number.isSafeInteger(value),
    ) &&
    [type.show_in_mrp, type.show_in_shortages].every(
      (value) => value === undefined || typeof value === 'boolean',
    ) &&
    (type.sourcing === undefined || ['auto', 'make', 'buy'].includes(type.sourcing)) &&
    (target === undefined ||
      target === 'auto' ||
      (typeof target === 'string' && Object.hasOwn(partDestinationLabels, target)))
  );
}

export function bundledTypes(registry: TypeRegistry | null | undefined) {
  if (
    !registry ||
    !Array.isArray(registry.part_types) ||
    !registry.part_types.length ||
    registry.part_types.length > 256 ||
    !registry.part_types.every(validType) ||
    new Set(registry.part_types.map((type) => type.name.trim().toUpperCase())).size !==
      registry.part_types.length ||
    ![registry.quote_destinations, registry.bom_destinations].every(
      (names) => Array.isArray(names) && names.every((name) => typeof name === 'string'),
    )
  )
    return null;
  const names = new Set(registry.part_types.map((type) => type.name));
  const destinations = [...registry.quote_destinations, ...registry.bom_destinations];
  if (
    new Set(destinations).size !== destinations.length ||
    destinations.some((name) => !names.has(name))
  )
    return null;
  return displayPartTypes(
    registry.part_types,
    registry.quote_destinations,
    registry.bom_destinations,
  );
}
