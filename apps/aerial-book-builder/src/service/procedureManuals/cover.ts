import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import type { ProcedureContent, SopCoverNotes, SopCoverSection } from '../generated/types.gen';
import { checkCover, coverPresets, coverSuggestions } from '../sopCoverWork';

const format =
  'Use one to seven heading and note pairs, in separate paragraphs or two table columns.';

export function fromWord(lines: string[]): SopCoverSection[] {
  const rows = lines.filter((line) => line.trim() || line.includes('\t'));
  const table = rows.some((line) => line.includes('\t'));
  if (!rows.length || rows.length > (table ? 7 : 14) || (!table && rows.length % 2))
    throw new UiFailure(format);
  const result: SopCoverSection[] = [];
  for (let i = 0; i < rows.length; i += table ? 1 : 2) {
    const pair = (table ? rows[i].split('\t') : [rows[i], rows[i + 1]]).map((value) =>
      value.trim(),
    );
    const [heading, text] = pair;
    if (
      pair.length !== 2 ||
      !heading ||
      !text ||
      heading.length > 96 ||
      text.length > 1200 ||
      /[\p{C}\p{Z}]/u.test(heading.replaceAll(' ', '')) ||
      /[\p{C}\p{Z}]/u.test(text.replace(/[ \r\n]/g, ''))
    )
      throw new UiFailure(
        'Check section {section}. Use a printable heading up to 96 characters and a note up to 1,200. Use one to seven heading and note pairs, in separate paragraphs or two table columns.',
        { section: result.length + 1 },
      );
    result.push({ heading, text, position: result.length + 1 });
  }
  return result;
}

export function fromSteps(draft: ProcedureContent): SopCoverSection[] {
  return coverPresets.flatMap((preset, index) => {
    const position = index + 1;
    const option = coverSuggestions(draft, position)[0];
    const previous = draft.paper?.cover_notes?.sections.find((item) => item.position === position);
    return option ? [{ position, heading: previous?.heading ?? preset.heading, ...option }] : [];
  });
}

export function mergeNotes(
  draft: ProcedureContent,
  picks: SopCoverSection[],
  t?: UiText,
): SopCoverNotes {
  const saved = draft.paper?.cover_notes;
  if (!draft.paper?.cover || (saved && saved.language !== draft.language))
    throw new UiFailure('Check the source language and enable the cover first.');
  const chosen = new Set(picks.map((section) => section.position));
  if (
    !picks.length ||
    chosen.size !== picks.length ||
    picks.some((item) => !Number.isInteger(item.position) || item.position < 1 || item.position > 7)
  )
    throw new UiFailure('Choose at least one section.');
  const sections = [
    ...(saved?.sections ?? []).filter((item) => !chosen.has(item.position)),
    ...picks,
  ].sort((a, b) => a.position - b.position);
  const notes = { language: draft.language, sections };
  const error = checkCover({ ...draft, paper: { ...draft.paper, cover_notes: notes } }, t);
  if (error) throw Error(error);
  return notes;
}
