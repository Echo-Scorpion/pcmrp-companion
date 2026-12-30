import { counter } from '../../lib/remoteProtocol';
import type { ProcedureResponse, SopLink } from '../generated/types.gen';
import { leanId } from '../leanValues';
import { displayedProcedure } from '../procedureWork';

export function linkProblem(link: SopLink, trail: readonly SopLink[]) {
  if (!leanId.test(link.procedure_id) || !counter(link.revision)) return 'unavailable';
  if (
    trail.some((item) => item.procedure_id === link.procedure_id && item.revision === link.revision)
  )
    return 'cycle';
}

export function approvedReading(link: SopLink, detail: ProcedureResponse, requested: string) {
  const { selected, content, current } = detail;
  if (
    linkProblem(link, []) ||
    selected.status !== 'approved' ||
    selected.procedure_id !== link.procedure_id ||
    selected.revision !== link.revision ||
    content.procedure_id !== link.procedure_id ||
    current?.status !== 'approved' ||
    current.procedure_id !== link.procedure_id ||
    !counter(current.revision) ||
    BigInt(current.revision) < BigInt(link.revision)
  )
    return null;
  const languages = [
    content.language,
    ...(content.translations ?? [])
      .filter(
        (item) =>
          selected.languages.includes(item.language) && item.steps.length === content.steps.length,
      )
      .map((item) => item.language),
  ];
  const language = languages.includes(requested) ? requested : content.language;
  return {
    ...displayedProcedure(content, language),
    language,
    languages,
    missing: language !== requested,
    newer: current.revision !== link.revision ? current.revision : undefined,
  };
}
