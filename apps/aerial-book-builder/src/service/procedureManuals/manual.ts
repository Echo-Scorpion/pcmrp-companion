import type {
  ControlledDetail,
  ProcedureResponse,
  SopDocumentSource,
} from '../generated/types.gen';
import { matchesSource } from '../instructionSourceTools';
import { counter } from '../../lib/remoteProtocol';
import { UiFailure } from '../interfaceLanguage/issue';

export const wordMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export type ManualType = 'application/pdf' | typeof wordMime;
export type ManualReference = SopDocumentSource & { manual: true };
export const changedManual =
  'The published manual or your access changed. Check the original and try again.';

export function sameManual(a?: SopDocumentSource | null, b?: SopDocumentSource | null) {
  return (
    a?.manual === true &&
    b?.manual === true &&
    a.page === 1 &&
    b.page === 1 &&
    a.code === b.code &&
    a.revision === b.revision &&
    a.sha256 === b.sha256
  );
}

export function approvedManual(copy: ProcedureResponse) {
  const { selected, current, content, manual } = copy;
  if (
    manual?.manual !== true ||
    manual.page !== 1 ||
    !/^[a-f0-9]{64}$/.test(manual.sha256) ||
    copy.held ||
    copy.source_review_required ||
    !/^[A-Z0-9][A-Z0-9_.-]{0,39}$/.test(manual.code) ||
    !counter(manual.revision) ||
    !counter(selected.revision) ||
    selected.status !== 'approved' ||
    current?.status !== 'approved' ||
    selected.procedure_id !== current.procedure_id ||
    selected.revision !== current.revision ||
    content.procedure_id !== selected.procedure_id ||
    content.steps.length !== 1 ||
    (content.steps[0].document_source && !sameManual(content.steps[0].document_source, manual))
  )
    return;
  return { ...manual, manual: true as const };
}

export function checkOriginal(source: ManualReference, detail: ControlledDetail) {
  const { publication, definition } = detail;
  const type = definition.file?.media_type;
  if (
    !source.manual ||
    source.page !== 1 ||
    publication.kind !== 'sop' ||
    publication.status !== 'current' ||
    publication.withdrawn ||
    publication.latest_revision !== source.revision ||
    !matchesSource(source, detail) ||
    (type !== 'application/pdf' && type !== wordMime)
  )
    throw new UiFailure(changedManual);
  return type;
}
