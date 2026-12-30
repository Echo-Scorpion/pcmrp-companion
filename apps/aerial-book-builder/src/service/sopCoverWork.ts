import type { UiText } from './interfaceLanguage';
import { formatUi, UiFailure } from './interfaceLanguage/issue';
import type {
  ProcedureContent,
  ProcedureResponse,
  SopCoverQuote,
  SopCoverSection,
  SopLink,
  SopPaper,
} from './generated/types.gen';
import { leanLabel } from './leanValues';

export const coverPresets = [
  {
    heading: 'Purpose' as const,
    hint: 'What should this work achieve?' as const,
    fields: ['Purpose', 'Why', 'Objective'],
  },
  {
    heading: 'Scope' as const,
    hint: 'Where and when does this procedure apply?' as const,
    fields: ['Scope', 'Applies to'],
  },
  {
    heading: 'Responsibilities' as const,
    hint: 'Who does the work and who checks it?' as const,
    fields: ['Responsibilities', 'Responsible', 'Role'],
  },
  {
    heading: 'Equipment' as const,
    hint: 'What tools or materials are needed?' as const,
    fields: ['Equipment', 'Equipment required', 'Tools', 'Materials'],
  },
  {
    heading: 'Safety' as const,
    hint: 'Keep the full warning in its numbered step.' as const,
    fields: ['Safety', 'Precautions', 'PPE'],
  },
  {
    heading: 'Quality checks' as const,
    hint: 'Which results should the operator verify?' as const,
    fields: ['Quality', 'Quality checks'],
  },
  {
    heading: 'Records' as const,
    hint: 'Where should results or exceptions be recorded?' as const,
    fields: ['Records', 'Evidence', 'Documentation'],
  },
];

type Suggestion = { text: string; quote: SopCoverQuote };

function excerpt(content: ProcedureContent, quote: SopCoverQuote) {
  const step = content.steps[quote.step - 1];
  if (!step) return;
  if (quote.field === 'detail')
    return step.fields?.find((field) => field.label.trim() === quote.label)?.text.trim();
  if (!quote.label) return step[quote.field]?.trim();
}

// Propose excerpts only. The author chooses one and can replace it with original wording.
export function coverSuggestions(content: ProcedureContent, position: number) {
  const suggestions: Suggestion[] = [];
  const preset = coverPresets[position - 1];
  function add(quote: SopCoverQuote) {
    const text = excerpt(content, quote);
    if (text && !suggestions.some((item) => item.text === text) && suggestions.length < 3)
      suggestions.push({ text, quote });
  }
  content.steps.forEach((value, index) => {
    const step = index + 1;
    for (const field of value.fields ?? []) {
      const label = field.label.trim();
      if (preset.fields.some((name) => name.toLowerCase() === label.toLowerCase()))
        add({ step, field: 'detail', label });
    }
    if (position === 5 && value.warning) add({ step, field: 'warning' });
    if (position === 6 && value.check) add({ step, field: 'expected' });
  });
  if (position === 1 && content.steps.length)
    add({ step: content.steps.length, field: 'expected' });
  return suggestions;
}

function printable(value: string) {
  return !/[\p{C}\p{Z}]/u.test(value.replace(/[ \t\n\r]/g, ''));
}

export function sectionProblem(
  content: ProcedureContent,
  section: SopCoverSection,
  t: UiText = (key) => key,
) {
  const { heading, text, quote } = section;
  if (!leanLabel(heading) || !printable(heading))
    return t('Use a heading of up to 96 printable characters.');
  if (!text.trim() || text.trim().length > 1200 || !printable(text))
    return t('Enter up to 1,200 printable characters or reset this section.');
  if (quote && excerpt(content, quote) !== text.trim())
    return t(
      'The source changed. Choose a fresh excerpt, write your own text or reset this section.',
    );
  return null;
}

export function checkCover(content: ProcedureContent, t: UiText = (key) => key) {
  const { brand, cards } = content.paper ?? {};
  if (brand?.logo && !leanLabel(brand.logo.alt))
    return t('Add the logo description in Print settings.');
  for (const [field, value, limit] of [
    ['company name', brand?.name, 48],
    ['logo description', brand?.logo?.alt, 96],
    ['pending label', cards?.pending_label, 16],
    ['passed label', cards?.passed_label, 16],
    ['pending message', cards?.pending_note, 96],
  ] as const) {
    if (value != null && (!leanLabel(value, limit) || !printable(value)))
      return formatUi(
        t('In Print settings, use up to {limit} printable characters for the {field}.'),
        { limit, field: t(field) },
      );
  }
  const notes = content.paper?.cover_notes;
  if (!notes) return null;
  if (!content.paper?.cover)
    return t('Enable the cover sheet or remove its notes in Print settings.');
  if (notes.language !== content.language)
    return t('The source language changed. Review the cover notes in Print settings.');
  const headings = new Set<string>();
  for (const item of notes.sections) {
    const problem = sectionProblem(content, item, t);
    if (problem)
      return (
        t('Print settings') +
        ' · ' +
        (item.heading || t('Cover section') + ' ' + item.position) +
        ' · ' +
        problem
      );
    const key = item.heading.trim().toLowerCase();
    if (headings.has(key))
      return t('In Print settings, use a different heading for each cover section.');
    headings.add(key);
  }
  return null;
}

export function coverEvidence(detail: ProcedureResponse) {
  const past = detail.history.filter(
    (row) =>
      row.status === 'approved' &&
      row.procedure_id === detail.content.procedure_id &&
      BigInt(row.revision) < BigInt(detail.selected.revision),
  );
  return {
    author: detail.author && (detail.author_name ?? detail.author),
    reviews: detail.reviews,
    past: past.slice(0, 3),
    more: past.length > 3 || detail.next_offset != null,
    grids: detail.link_grids,
  };
}

export function printLayout(paper?: SopPaper | null) {
  if (!paper) return undefined;
  const { cover_notes: _notes, brand: _brand, cards: _cards, ...layout } = paper;
  return layout;
}

export function verifyCover(preview: ProcedureResponse, fresh: ProcedureResponse) {
  if (JSON.stringify(coverEvidence(preview)) !== JSON.stringify(coverEvidence(fresh)))
    throw new UiFailure('The cover details changed. Refresh and preview this revision again.');
}

export function changedRevision(link?: SopLink | null, changed?: SopLink[]) {
  return changed?.find(
    (item) => item.procedure_id === link?.procedure_id && item.revision !== link.revision,
  );
}
