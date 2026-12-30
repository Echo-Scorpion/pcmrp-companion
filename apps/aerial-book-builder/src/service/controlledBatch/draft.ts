import { categoryProblem, organizationFor } from '../controlledLibrary';
import { cleanScope, scopeProblem, sourceProblem, unsafeDocumentText } from '../controlledModel';
import type {
  ControlledDocumentApproval,
  ControlledScope,
  DocumentType,
} from '../generated/types.gen';

export type Draft = {
  code: string;
  label: string;
  title: string;
  kind: ControlledDocumentApproval['kind'];
  documentType?: DocumentType;
  source: ControlledDocumentApproval['source'];
  reference: string;
  sourceVersion: string;
  folder: string;
  tags: string;
  reviewOn: string;
  scope: ControlledScope;
  instructions: string;
  reason: string;
};

const number = /^[A-Z0-9][A-Z0-9_.-]{0,39}$/;
const revision =
  /(?:^|[\s_-])rev(?:ision)?(?:[ ._-]+|(?=[a-z](?:$|[\s_-])|\d))([a-z0-9][a-z0-9.]{0,19})(?=$|[\s_-])/i;

// A revision marker is explicit. Also recognize a trailing single letter
// on a numbered drawing, without treating the number itself as a revision.
export function draftFor(name: string): Draft {
  const stem = name
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(pdf|png|jpe?g|docx|xlsx|csv|tsv|txt|srt|vtt|mp4|m4v|mov|webm)$/i, '')
    .trim();
  const marked = stem.match(revision);
  const base = stem
    .replace(revision, ' ')
    .trim()
    .replace(/[\s_-]+$/, '');
  const [head] = base.split(/\s|__/);
  const suffix = !marked && /\d/.test(head) && head.match(/[-_]([a-z])$/i);
  const candidate = (suffix ? head.slice(0, -2) : head).toUpperCase();
  const code = number.test(candidate) && /\d/.test(candidate) ? candidate : '';
  const title = (code ? base.slice(head.length) : base).replace(/^[\s_-]+/, '').replace(/_/g, ' ');
  return {
    code,
    label: (marked?.[1] ?? (suffix ? suffix[1] : 'A')).toUpperCase(),
    title: title || code || stem,
    kind:
      /\.docx$/i.test(name) || /^(SOP|WI)[-_.0-9]/.test(code)
        ? 'sop'
        : /^(CHK|CL|CHECK)[-_.0-9]/.test(code)
          ? 'checklist'
          : 'drawing',
    source: 'Engineering',
    reference: '',
    sourceVersion: '',
    folder: '',
    tags: '',
    reviewOn: '',
    scope: {},
    instructions: '',
    reason: '',
  };
}

export type Shared = Partial<
  Pick<Draft, 'kind' | 'documentType' | 'source' | 'folder' | 'tags' | 'reviewOn' | 'reason'>
>;

export function applyShared(draft: Draft, shared: Shared): Draft {
  const changes = Object.fromEntries(
    Object.entries(shared).filter(([, value]) => typeof value === 'string' && value.trim()),
  );
  return {
    ...draft,
    ...changes,
    ...(shared.kind && { documentType: shared.documentType }),
    ...(shared.source && shared.source !== draft.source && { reference: '', sourceVersion: '' }),
  };
}

export function publication(draft: Draft) {
  const organization = organizationFor(
    draft.folder,
    draft.tags,
    draft.reviewOn,
    draft.documentType,
  );
  return {
    code: draft.code.trim().toUpperCase(),
    label: draft.label.trim().toUpperCase(),
    title: draft.title.trim(),
    kind: draft.kind,
    source: draft.source,
    reference: draft.reference.trim() || null,
    source_version: draft.sourceVersion.trim() || null,
    instructions: draft.instructions.trim(),
    reason: draft.reason.trim(),
    scope: cleanScope(draft.scope),
    ...(organization && { organization }),
  };
}

export function numberProblem(code: string) {
  if (!number.test(code))
    return 'Enter a document number of up to 40 letters, numbers, dashes, underscores or periods.';
}

export function draftProblem(draft: Draft, editBom: boolean) {
  const entry = publication(draft);
  const { title, reason, instructions, scope } = entry;
  return (
    numberProblem(entry.code) ||
    (!/^[A-Z0-9][A-Z0-9_.-]{0,19}$/.test(entry.label) &&
      'Enter a revision label of up to 20 letters, numbers, dashes, underscores or periods.') ||
    ((!title || title.length > 120) && 'Enter a title of up to 120 characters.') ||
    sourceProblem(entry) ||
    categoryProblem(entry.organization) ||
    scopeProblem(scope, false, false) ||
    (scope.occurrence &&
      !editBom &&
      'BOM editing permission is required to reference an occurrence.') ||
    ((unsafeDocumentText(title) ||
      unsafeDocumentText(reason, true) ||
      unsafeDocumentText(instructions, true) ||
      Object.values(scope).some((value) => value && unsafeDocumentText(value))) &&
      'Use plain text without paths, links or credentials.') ||
    (instructions.length > 4000 && 'Keep instructions under 4,001 characters.') ||
    (((reason && !/[\p{L}\p{N}]/u.test(reason)) || reason.length > 1000) &&
      'Give a reason for approval in up to 1,000 characters.') ||
    undefined
  );
}
