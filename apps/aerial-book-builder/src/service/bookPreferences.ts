import { record } from '../lib/remoteProtocol';
import { documentIdentity } from './documentOriginal';
import type { BookUnit, BookUnits, ServiceContext } from './generated/types.gen';

export const sectionLabels: Record<string, string> = {
  cover: 'Cover',
  shortage: 'Shortage list',
  shipout: 'Shipout',
  checklist: 'Production checklist',
  top_level_bom: 'Top-level BOM',
  expanded_boms: 'Expanded BOMs',
  bom_comments: 'BOM comments',
  production_orders_report: 'Production Orders Report',
};

type Choices = { sections: string[]; work: string[]; ship: string[] | null };
type Usual = Choices & { family: string; preparation: string };
type Exception = { unit: string; reason: string };
export type Notes = { usual: Usual[]; exceptions: Exception[] };

export function notesKey(actor: ServiceContext, feature: 'sections' | 'checklists') {
  return `pcmrp-service:v1:${actor.instance_id}:${actor.actor_sid}:book-${feature}:1`;
}

function texts(value: unknown) {
  return (
    Array.isArray(value) &&
    value.length <= 500 &&
    value.every((s) => typeof s === 'string' && s.length <= 256)
  );
}

function validNotes(value: unknown): value is Notes {
  return (
    record(value) &&
    Array.isArray(value.usual) &&
    value.usual.length <= 100 &&
    value.usual.every(
      (row) =>
        record(row) &&
        typeof row.family === 'string' &&
        typeof row.preparation === 'string' &&
        documentIdentity.test(row.preparation) &&
        texts(row.sections) &&
        texts(row.work) &&
        (row.ship === null || texts(row.ship)),
    ) &&
    Array.isArray(value.exceptions) &&
    value.exceptions.length <= 300 &&
    value.exceptions.every(
      (row) =>
        record(row) &&
        typeof row.unit === 'string' &&
        typeof row.reason === 'string' &&
        row.reason.length <= 300,
    )
  );
}

// Use one bounded record per operator and feature, outside the admission journal.
// Malformed settings must not be silently replaced or prevent Book operations.
export function readLocal<T>(
  key: string,
  valid: (value: unknown) => value is T,
  empty: T,
): T | null {
  try {
    const stored = localStorage.getItem(key);
    if (stored === null) return empty;
    if (stored.length > 256 * 1024) return null;
    const value: unknown = JSON.parse(stored);
    return valid(value) ? value : null;
  } catch {
    return null;
  }
}

export function updateLocal<T>(
  key: string,
  valid: (value: unknown) => value is T,
  empty: T,
  change: (value: T) => T,
) {
  return navigator.locks.request(key, () => {
    const value = readLocal(key, valid, empty);
    if (!value || (localStorage.length >= 1000 && localStorage.getItem(key) === null))
      throw new Error('Local settings unavailable.');
    const next = change(value);
    const text = JSON.stringify(next);
    if (!valid(next) || text.length > 256 * 1024) throw new Error('Local settings full.');
    localStorage.setItem(key, text);
    if (localStorage.getItem(key) !== text) throw new Error('Local settings could not be saved.');
    return next;
  });
}

const empty: Notes = { usual: [], exceptions: [] };
export const readNotes = (key: string) => readLocal(key, validNotes, empty);
export const updateNotes = (key: string, edit: (current: Notes) => Notes) =>
  updateLocal(key, validNotes, empty, edit);

export function sectionName(name: string) {
  return Object.hasOwn(sectionLabels, name) ? sectionLabels[name] : name;
}
function differences(expected: string[], actual: string[], label: string) {
  return [
    ...expected
      .filter((item) => !actual.includes(item))
      .map((item) => 'Missing ' + label + (label ? item : sectionName(item))),
    ...actual
      .filter((item) => !expected.includes(item))
      .map((item) => 'Added ' + label + (label ? item : sectionName(item))),
  ];
}

export function reviewUnit(
  unit: BookUnit,
  details: BookUnits,
  preparation: string,
  notes: Notes | null,
) {
  const family = JSON.stringify([unit.unit_type, unit.family]);
  const reference = unit.family ? notes?.usual.find((item) => item.family === family) : undefined;
  const usual: Choices = reference ?? {
    sections: unit.defaults,
    work: details.default_work_orders,
    ship: details.default_shipout_types,
  };
  const selected: Usual = {
    family,
    preparation,
    sections: unit.sections,
    work: details.work_orders,
    ship: details.shipout_types,
  };
  const changes = [
    ...differences(usual.sections, selected.sections, ''),
    ...differences(usual.work, selected.work, 'Work Order type '),
  ];
  if (usual.sections.includes('shipout') && selected.sections.includes('shipout')) {
    if (usual.ship !== null && selected.ship !== null)
      changes.push(...differences(usual.ship, selected.ship, 'Shipout type '));
    else if (usual.ship !== selected.ship)
      changes.push(
        selected.ship === null ? 'Shipout uses descriptions' : 'Shipout uses type filters',
      );
  }
  const key = JSON.stringify([
    preparation,
    unit.packet,
    unit.part_number,
    reference?.preparation ?? null,
  ]);
  const saved = notes?.exceptions.find((item) => item.unit === key)?.reason;
  return { unit, reference, usual, selected, changes, key, saved };
}
