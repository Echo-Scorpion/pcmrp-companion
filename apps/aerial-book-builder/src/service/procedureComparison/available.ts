import { sameContext } from '../../lib/remoteProtocol';
import type { ProcedureResponse, ProcedureSummary } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';

function complete(owner: LeanOwner, data: ProcedureResponse) {
  const { selected, content } = data;
  const translations = content.translations ?? [];
  const languages = new Set([content.language, ...translations.map((item) => item.language)]);
  return (
    data.contract === 'companion-v1' &&
    sameContext(data.context, owner.context) &&
    content.procedure_id === selected.procedure_id &&
    content.steps.length > 0 &&
    content.steps.length <= 40 &&
    (selected.step_count == null || selected.step_count === content.steps.length) &&
    translations.every((item) => item.steps.length === content.steps.length) &&
    languages.size === translations.length + 1 &&
    selected.languages.length === languages.size &&
    new Set(selected.languages).size === languages.size &&
    selected.languages.every((code) => languages.has(code))
  );
}

export function comparisonAvailable(
  owner: LeanOwner,
  detail: ProcedureResponse,
  other: ProcedureSummary,
  response?: ProcedureResponse,
) {
  const selected = detail.selected;
  return (
    owner.procedures &&
    owner.valid() &&
    complete(owner, detail) &&
    other.procedure_id === selected.procedure_id &&
    selected.revision !== other.revision &&
    [selected, other].every(
      (item) =>
        /^[1-9][0-9]{0,18}$/.test(item.revision) && (owner.supervise || item.status === 'approved'),
    ) &&
    (!response ||
      (complete(owner, response) &&
        response.selected.procedure_id === other.procedure_id &&
        response.selected.revision === other.revision &&
        response.selected.status === other.status))
  );
}
