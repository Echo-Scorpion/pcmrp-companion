import type { SopLink } from '../generated/types.gen';
import type { ProcedureLink } from '../leanHooks';
import { printedReference } from '../procedureLibrary/catalog';

export function feedbackCode(source: SopLink) {
  return 'FEEDBACK/' + source.procedure_id + '/' + source.revision;
}

export function feedbackLink(text: string): SopLink | undefined {
  const code = text.trim();
  if (!/^FEEDBACK\//i.test(code)) return;
  const source = printedReference('REV/' + code.slice('FEEDBACK/'.length));
  if (source) return { procedure_id: source.id, revision: source.revision };
}

// Scanning a sheet must never detach a job, operation or pinned reference.
export function standalone(link: ProcedureLink) {
  return !(
    link.procedureId ||
    link.revision ||
    link.job ||
    link.operation ||
    link.operationId !== undefined ||
    link.partNumber ||
    link.occurrence ||
    link.serial
  );
}
