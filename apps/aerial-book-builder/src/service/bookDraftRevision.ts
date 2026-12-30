import { record } from '../lib/remoteProtocol';
import { readLocal, updateLocal } from './bookPreferences';
import type { BookUnit } from './generated/types.gen';

type Target = { family: string; source: string | null; audit: string | null };
export type ChecklistDraft = { revision: string; checks: string[]; targets: Target[] };
export const checksPerPage = 4;
const digest = (value: unknown) =>
  value === null || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
const text = (value: unknown, limit: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= limit;

function validDrafts(value: unknown): value is ChecklistDraft[] {
  return (
    Array.isArray(value) &&
    value.length <= 50 &&
    value.every(
      (item) =>
        record(item) &&
        text(item.revision, 32) &&
        Array.isArray(item.checks) &&
        item.checks.length > 0 &&
        item.checks.length <= 24 &&
        item.checks.every((check: unknown) => text(check, 130)) &&
        Array.isArray(item.targets) &&
        item.targets.length > 0 &&
        item.targets.length <= 500 &&
        item.targets.every(
          (target: unknown) =>
            record(target) &&
            text(target.family, 256) &&
            digest(target.source) &&
            digest(target.audit),
        ),
    ) &&
    new Set(value.map((item) => item.revision.toUpperCase())).size === value.length
  );
}

export function readDrafts(key: string) {
  return readLocal<ChecklistDraft[]>(key, validDrafts, []);
}

export function addDraft(key: string, draft: ChecklistDraft) {
  return updateLocal<ChecklistDraft[]>(key, validDrafts, [], (current) => [...current, draft]);
}

// A shared source file does not imply a shared assignment. Conversely, a later
// capture for the same family may already have replaced its checklist or audit.
export function targetFor(unit: BookUnit): Target {
  return {
    family: unit.family,
    source: unit.checklist?.sha256 ?? null,
    audit: unit.checklist?.audit_sha256 ?? null,
  };
}

export function assigned(targets: Target[], unit: BookUnit) {
  if (unit.unit_type !== 'aerial' || !unit.family) return false;
  const current = targetFor(unit);
  return targets.some(
    (target) =>
      target.family === current.family &&
      target.source === current.source &&
      target.audit === current.audit,
  );
}

export function draftIssue(revision: string, checks: string[], drafts: ChecklistDraft[]) {
  if (!revision.trim()) return 'Enter a revision to save this draft.';
  if (drafts.some((row) => row.revision.toUpperCase() === revision.trim().toUpperCase()))
    return 'Choose a new revision. Saved revisions stay unchanged.';
  if (!checks.length) return 'Enter at least one proposed check.';
  if (checks.length > 24 || checks.some((step) => step.length > 130))
    return 'Use up to 24 checks with 130 characters per line.';
  return '';
}
