import { canonicalUuid, isContext, sameContext } from '../lib/remoteProtocol';
import type { BinderFinding, BinderResponse, BinderTarget } from './generated/types.gen';
import type { ReportSelection } from './reportFiles';

export type PacketPages = { name: string; pages: number };
export const findings = {
  present: 'In binder',
  missing: 'Whole packet missing',
  partial: 'Some pages missing',
  unknown: 'Unaccounted for',
};
export const reprintReasons = {
  jam: 'Paper jam',
  damage: 'Damaged pages',
  missing: 'Missing pages or copy',
  illegible: 'Unreadable output',
  additional_copy: 'Another copy needed',
};

export function binderTarget(
  kind: BinderTarget['kind'],
  selection: ReportSelection,
  device_id: string,
  group_id: string,
): BinderTarget {
  const { artifact_id, sha256 } = selection.artifact;
  return {
    kind,
    expected_context: selection.context,
    job_id: selection.job_id,
    artifact_id,
    sha256,
    device_id,
    group_id,
  };
}

export function findingProblem(check: BinderFinding, pages: PacketPages[]) {
  if (!check || typeof check.checker !== 'string' || !/^[A-Z]{1,6}$/.test(check.checker))
    return 'Enter the checker’s initials using up to six letters.';
  if (
    typeof check.finding !== 'string' ||
    !Object.hasOwn(findings, check.finding) ||
    (check.reprint_reason !== null &&
      (typeof check.reprint_reason !== 'string' ||
        !Object.hasOwn(reprintReasons, check.reprint_reason))) ||
    !Number.isInteger(check.packet) ||
    !pages[check.packet - 1] ||
    typeof check.missing_pages !== 'string'
  )
    return 'Review the selected packet and result.';
  if (check.finding !== 'partial')
    return check.missing_pages ? 'Clear page numbers for a whole packet.' : '';
  const max = pages[check.packet - 1].pages;
  const prompt = 'List missing pages in order, from 1 to ' + max + ', without spaces or repeats.';
  if (check.missing_pages.length > 160) return prompt;
  let previous = 0,
    count = 0;
  for (const span of check.missing_pages.split(',')) {
    const parts = /^([1-9][0-9]{0,3})(?:-([1-9][0-9]{0,3}))?$/.exec(span);
    if (!parts) return prompt;
    const first = Number(parts[1]),
      last = Number(parts[2] ?? parts[1]);
    if (first <= previous || last < first || last > max) return prompt;
    count += last - first + 1;
    previous = last;
  }
  return count === max ? 'Choose Whole packet missing for all pages.' : '';
}

type Expectation = { command: string; expected: number; check: BinderFinding };
export function checkedHistory(
  reply: BinderResponse | undefined,
  target: BinderTarget,
  pages: PacketPages[],
  before: number | null,
  saved?: Expectation,
) {
  const history = reply?.history,
    selected = history?.target;
  if (
    reply?.contract !== 'companion-v1' ||
    !isContext(reply.context) ||
    !sameContext(reply.context, target.expected_context) ||
    !history ||
    !selected ||
    !isContext(selected.expected_context) ||
    !sameContext(selected.expected_context, target.expected_context) ||
    selected.job_id !== target.job_id ||
    selected.kind !== target.kind ||
    selected.device_id !== target.device_id ||
    selected.group_id !== target.group_id ||
    selected.artifact_id !== target.artifact_id ||
    selected.sha256 !== target.sha256 ||
    !Number.isInteger(history.revision) ||
    history.revision < 0 ||
    history.revision > 1024 ||
    (before !== null && (before < 2 || before > history.revision))
  )
    throw new Error('Different history');
  const last = before === null ? history.revision : before - 1;
  if (
    !Array.isArray(history.checks) ||
    history.checks.length !== Math.min(last, 20) ||
    history.before !== (last > 20 ? last - 19 : null) ||
    history.checks.some(
      (row, i) =>
        !row ||
        row.revision !== last - i ||
        !canonicalUuid(row.command_id) ||
        typeof row.recorded_at !== 'string' ||
        !Number.isFinite(Date.parse(row.recorded_at)) ||
        findingProblem(row.check, pages),
    )
  )
    throw new Error('Invalid history');
  if (saved) {
    const entry = history.checks.find((row) => row.command_id === saved.command);
    if (
      !entry ||
      entry.revision !== saved.expected + 1 ||
      entry.check.packet !== saved.check.packet ||
      entry.check.checker !== saved.check.checker ||
      entry.check.finding !== saved.check.finding ||
      entry.check.missing_pages !== saved.check.missing_pages ||
      entry.check.reprint_reason !== saved.check.reprint_reason
    )
      throw new Error('Unconfirmed check');
  }
  return history;
}
