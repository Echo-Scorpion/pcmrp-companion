import type { UiText } from './interfaceLanguage';
import { UiFailure } from './interfaceLanguage/issue';
import type {
  ControlledDetail,
  ProcedureResponse,
  SopDocumentSource,
  SopSourceStatus,
} from './generated/types.gen';

type Document = Pick<ControlledDetail, 'publication' | 'definition'>;

export function sourceAt(document: Document, page: number, detail: string): SopDocumentSource {
  const { publication, definition } = document;
  const file = definition.file;
  if (
    publication.kind === 'form' ||
    publication.status !== 'current' ||
    publication.withdrawn ||
    publication.revision !== publication.latest_revision ||
    !file ||
    !/^[a-f0-9]{64}$/.test(file.sha256) ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > (definition.pages ?? 0) ||
    page > 64 ||
    Array.from(detail.trim()).length > 120
  )
    throw new UiFailure('Choose a page of the current approved original.');
  return {
    code: publication.code,
    revision: publication.revision,
    page,
    sha256: file.sha256,
    ...(detail.trim() ? { detail: detail.trim() } : {}),
  };
}

export function matchesSource(source: SopDocumentSource, document: Document) {
  return (
    document.publication.code === source.code &&
    document.publication.revision === source.revision &&
    document.definition.file?.sha256 === source.sha256 &&
    Number.isInteger(source.page) &&
    source.page >= 1 &&
    source.page <= (document.definition.pages ?? 0)
  );
}

// A step can move in a draft. Keep warnings with the original document.
export function savedSourceStatus(
  previous:
    | Pick<ProcedureResponse, 'content' | 'source_status' | 'source_review_required'>
    | undefined,
  source?: SopDocumentSource | null,
) {
  if (!source || previous?.source_review_required) return;
  return previous?.source_status?.find(({ step }) => {
    const saved = previous.content.steps[step - 1]?.document_source;
    return (
      saved?.code === source.code &&
      saved.revision === source.revision &&
      saved.page === source.page &&
      Boolean(saved.manual) === Boolean(source.manual) &&
      saved.sha256 === source.sha256
    );
  });
}

export function sourceWarning(status: SopSourceStatus, t: UiText = (key) => key) {
  if (status.state === 'current') return '';
  const problem =
    status.state === 'withdrawn'
      ? t('The original was withdrawn.')
      : status.state === 'superseded'
        ? t('A later revision replaced this original.')
        : t('The original could not be verified.');
  return (
    problem +
    (status.current_revision
      ? ' ' + t('Current revision') + ' ' + status.current_revision + '.'
      : '')
  );
}

export function needsSourceReview(detail: ProcedureResponse) {
  return (
    !!detail.source_review_required ||
    detail.content.steps.some(
      (step, index) =>
        step.document_source &&
        detail.source_status?.find((row) => row.step === index + 1)?.state !== 'current',
    )
  );
}
