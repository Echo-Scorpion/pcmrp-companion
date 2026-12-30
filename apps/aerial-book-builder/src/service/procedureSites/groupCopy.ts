import { counter } from '../../lib/remoteProtocol';
import type { ProcedureSummary, SopReviewers, SopRouteScope } from '../generated/types.gen';
import type { UiText } from '../interfaceLanguage';
import { issueText, UiFailure } from '../interfaceLanguage/issue';
import { LeanRejection } from '../leanCommands';
import { leanCode } from '../leanValues';
import { readerLabels } from '../procedureAccess/rules';
import { checkSelection } from '../procedureLibrary/batchDetails';
import { selectionKey } from '../procedureLibrary/catalog';
import { checkedTarget, copyApproval, targetScope, type Destination } from './copy';

export type CopyInput = {
  site: string;
  subfolder: string;
  prefix: string;
  overrides: Record<string, string>;
  two: boolean;
  fallback: string[];
};
type Checks = {
  sites: string[];
  author: string;
  reviewers: (scope: SopRouteScope) => Promise<SopReviewers>;
  t?: UiText;
};
export type CopyRow = {
  key: string;
  row: Pick<
    ProcedureSummary,
    'procedure_id' | 'revision' | 'folder' | 'title' | 'tags' | 'signoffs'
  >;
  target: Destination;
  message: string;
  review?: ReturnType<typeof describeCopy>;
};

export function copyTarget(row: ProcedureSummary, input: CopyInput): Destination {
  const { site, subfolder, prefix, overrides, two } = input;
  const code = Object.hasOwn(overrides, row.procedure_id)
    ? overrides[row.procedure_id]
    : prefix + row.procedure_id;
  return { site, subfolder, id: leanCode(code), signoffs: two || row.signoffs === 2 ? 2 : 1 };
}

// The signed digest binds the current source, audience, destination, actor and
// route. Retain the decision only. A roster or full procedure per row is costly.
function describeCopy(
  row: ProcedureSummary,
  scope: SopRouteScope,
  target: Destination,
  data: SopReviewers,
  author: string,
  fallback: string[],
) {
  const { source, route } = checkedTarget(row, scope, target, data);
  const { digest, readers, supervisors, attachments, policy_revision } = source;
  if (
    !counter(policy_revision, true) ||
    ![readers, supervisors, attachments].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !supervisors ||
    !Array.isArray(route.required) ||
    !Array.isArray(route.unavailable) ||
    !Array.isArray(data.people) ||
    data.people.some((person) => !person.sid) ||
    new Set(data.people.map((person) => person.sid)).size !== data.people.length
  )
    throw new UiFailure('Cannot verify the approval rules. Refresh before revising.');
  if (route.required.length === 2 && target.signoffs < 2)
    throw new UiFailure('Choose two independent signatures for this destination.');
  const assigned = route.pools?.length
    ? []
    : [...new Set([...route.required, ...fallback.filter(Boolean)])].slice(0, target.signoffs);
  const approval = copyApproval(target, data.people, route, author, assigned);
  const labels = readerLabels(data.people);
  const names = (approval.approvers ?? route.candidates ?? []).map((sid) => labels.get(sid)!);
  return { digest, readers, supervisors, attachments, policy_revision, names, ...approval };
}

export function declinedCopy(error: unknown, t?: UiText) {
  if (!(error instanceof LeanRejection && error.rulesOutPriorSave)) throw error;
  return error.localized && t ? t(error.localized.label) : error.message;
}

export async function inspectCopies(
  rows: ProcedureSummary[],
  input: CopyInput,
  checks: Checks,
  signal: AbortSignal,
  progress?: (done: number) => void,
) {
  checkSelection(rows);
  const targets = rows.map((row) => copyTarget(row, input));
  const counts = new Map<string, number>();
  for (const { id } of targets) counts.set(id, (counts.get(id) ?? 0) + 1);
  const originals = new Set(rows.map((row) => row.procedure_id));
  const { sites, author, t = (key) => key } = checks;
  const result: CopyRow[] = [];
  for (const [index, row] of rows.entries()) {
    signal.throwIfAborted();
    const target = targets[index];
    const { procedure_id, revision, folder, title, tags, signoffs } = row;
    const item: CopyRow = {
      key: selectionKey(row),
      row: { procedure_id, revision, folder, title, tags, signoffs },
      target,
      message: '',
    };
    const scope = targetScope(row, row.revision, sites, target);
    if (counts.get(target.id)! > 1 || originals.has(target.id))
      item.message = t('Give each copy a different new procedure ID.');
    else if (
      !scope ||
      !author ||
      row.status !== 'approved' ||
      !counter(row.revision) ||
      ![1, 2].includes(row.signoffs)
    )
      item.message = t('Check both sites, the destination folder and the new ID.');
    else {
      let data: SopReviewers | undefined;
      try {
        data = await checks.reviewers(scope);
      } catch (error) {
        signal.throwIfAborted();
        item.message = declinedCopy(error, t);
      }
      signal.throwIfAborted();
      if (data) {
        try {
          item.review = describeCopy(row, scope, target, data, author, input.fallback);
        } catch (error) {
          if (error instanceof UiFailure) item.message = issueText(error, t);
          else throw error;
        }
      }
    }
    result.push(item);
    progress?.(result.length);
  }
  signal.throwIfAborted();
  return result;
}
