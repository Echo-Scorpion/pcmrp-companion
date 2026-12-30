import type { UiText } from './interfaceLanguage';
import { createContext, useContext, useLayoutEffect } from 'react';
import { isSystemPage, workflowLabels, type Workflow } from './workspacePages';
import type { UserAccessResponse } from './generated/types.gen';
import { systemIds, menuSystems, type SystemId } from './companySystems';

export const shortcutKey = (profile: string, mode: string) =>
  'companion.shortcuts.v1/' + mode + '/' + profile;
export const queueLabels = {
  approval: 'Review purchase orders',
  follow_up: 'Check posting results',
  receiving: 'Check delivery',
  ecn_review: 'Review ECNs',
  ecn_send: 'Check ECN delivery',
} as const;
export type QueueName = keyof typeof queueLabels;
export type Shortcut = { page: Workflow; types?: string[]; queue?: QueueName };
export const queueShortcut = (queue: QueueName): Shortcut => ({
  page: queue.startsWith('ecn_') ? 'ecns' : 'purchase-orders',
  queue,
});
export function displayShortcut(item: Shortcut, t: UiText = (label) => label) {
  if (item.queue) return t(queueLabels[item.queue]);
  return t(workflowLabels[item.page]) + (item.types?.length ? ' · ' + item.types.join(', ') : '');
}
export const maxPins = 6;
const maxTypes = 96;
const maxTypeLength = 128;
// A UTF-16 unit can use six JSON characters. Allow two quotes and a comma
// per type, 64 characters for the page/queue envelope and the outer brackets.
const maxSavedLength = 2 + maxPins * (64 + maxTypes * (3 + 6 * maxTypeLength));

function normalize(value: unknown): Shortcut | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.page !== 'string' || !Object.hasOwn(workflowLabels, row.page)) return null;
  const page = row.page as Workflow;
  if (Object.keys(row).some((k) => !['page', 'types', 'queue'].includes(k))) return null;
  if (row.queue !== undefined) {
    if (
      row.types !== undefined ||
      typeof row.queue !== 'string' ||
      !Object.hasOwn(queueLabels, row.queue)
    )
      return null;
    const choice = queueShortcut(row.queue as QueueName);
    return choice.page === page ? choice : null;
  }
  if (row.types !== undefined) {
    if (
      !['mrp', 'shortages'].includes(page) ||
      !Array.isArray(row.types) ||
      !row.types.length ||
      row.types.length > maxTypes ||
      row.types.some(
        (x) => typeof x !== 'string' || x.length > maxTypeLength || !x.trim() || x.trim() !== x,
      )
    )
      return null;
    return { page, types: [...new Set<string>(row.types)].sort() };
  }
  return { page };
}
export const shortcutId = (item: Shortcut) => JSON.stringify(normalize(item));
export function restoreShortcuts(raw: string | null): Shortcut[] {
  if (!raw || raw.length > maxSavedLength) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const unique = new Map<string, Shortcut>();
    for (const record of value) {
      const item = normalize(record);
      if (item) unique.set(shortcutId(item), item);
      if (unique.size === maxPins) break;
    }
    return [...unique.values()];
  } catch {
    return [];
  }
}
export function toggleShortcut(pins: Shortcut[], item: Shortcut) {
  const clean = normalize(item);
  if (!clean) return pins;
  const key = shortcutId(clean);
  const next = pins.filter((p) => shortcutId(p) !== key);
  return next.length !== pins.length ? next : pins.length >= maxPins ? pins : [...pins, clean];
}
export function systemAccessFor(access?: UserAccessResponse | null): SystemId[] {
  const enabled = menuSystems(access?.systems);
  return systemIds.filter((id) => enabled.has(id) && allowedShortcut({ page: id }, access));
}

export function allowedShortcut(item: Shortcut, access?: UserAccessResponse | null) {
  if (!access || typeof item.page !== 'string' || !Object.hasOwn(workflowLabels, item.page))
    return false;
  if (
    item.queue !== undefined &&
    (typeof item.queue !== 'string' ||
      !Object.hasOwn(queueLabels, item.queue) ||
      queueShortcut(item.queue).page !== item.page)
  )
    return false;
  const perm = access.permissions,
    admin = access.role === 'Administrator';
  if (isSystemPage(item.page) && !menuSystems(access.systems).has(item.page)) return false;
  if (
    (item.page === 'purchase-orders' || item.page === 'quotes' || item.page === 'lead-times') &&
    !admin &&
    perm.purchasing !== true
  )
    return false;
  if (item.queue === 'receiving') return admin || perm.receive_purchases === true;
  if (item.queue === 'approval') return admin || perm.approve_purchases === true;
  if (item.queue === 'follow_up')
    return admin || perm.receive_purchases === true || perm.approve_purchases === true;
  if (item.queue?.startsWith('ecn_')) return admin || perm.release_boms === true;
  return true;
}

// The open workflow offers just its filter or queue. Never persist document contents or recent identifiers.
export const ShortcutContext = createContext<{ current: Shortcut | null } | null>(null);
export function useCurrentShortcut(active: boolean, shortcut: Shortcut) {
  const targetRef = useContext(ShortcutContext);
  const signature = shortcutId(shortcut);
  useLayoutEffect(() => {
    if (!targetRef || !active) return;
    const value = normalize(JSON.parse(signature));
    targetRef.current = value;
    return () => {
      if (targetRef.current === value) targetRef.current = null;
    };
  }, [active, targetRef, signature]);
}
