import { UiFailure } from '../interfaceLanguage/issue';
import type { UiKey, UiText } from '../interfaceLanguage';
import type { ProcedureContent, ProcedureSummary, SopPaper } from '../generated/types.gen';
import { leanLabel } from '../leanValues';
import { printColours, pageColours } from '../instructionPaper';

export const revisionLimit = 500;
export type Palette = Pick<
  SopPaper,
  'colour' | 'border_colour' | 'header_colour' | 'footer_colour' | 'header_text' | 'footer_text'
>;
export type IndividualColours = Omit<Palette, 'colour'>;
export type BatchDetails = Pick<
  SopPaper,
  'cover' | 'orientation' | 'full_images' | 'steps_per_page'
> & {
  station?: string;
  rename?: { find: string; replace: string };
  titles?: Record<string, string>;
  palette?: Palette;
  colours?: IndividualColours;
};
export type DisplayChange = {
  label: UiKey;
  before: string;
  after: string;
  tones?: { before: ReturnType<typeof tones>; after: ReturnType<typeof tones> };
};

// Store canonical field names and values for the second check. Translate
// controlled choices only, never a title, tag, station or folder name.
export function displayChange(change: DisplayChange, side: 'before' | 'after', t: UiText) {
  const value = change[side];
  switch (change.label) {
    case 'Accountable owner':
      return value || t('No assigned owner');
    case 'Orientation':
      if (value === 'portrait' || value === 'landscape') return t(value);
      break;
    case 'Cover sheet':
      if (value === 'On' || value === 'Off') return t(value);
      break;
    case 'Photo size':
      if (value === 'Full width' || value === 'Standard') return t(value);
      break;
    case 'Header lettering':
    case 'Footer lettering':
      if (value === 'white' || value === 'black') return t(value);
      break;
    case 'Page colors':
      if (change.tones) return colors(change.tones[side], t);
      break;
  }
  return value;
}

export function checkSelection(rows: readonly ProcedureSummary[]) {
  if (rows.length > revisionLimit) throw new UiFailure('Choose up to 500 procedures per review.');
  if (new Set(rows.map((row) => row.procedure_id)).size !== rows.length)
    throw new UiFailure('Choose each procedure only once.');
}

const paletteKeys = [
  'colour',
  'border_colour',
  'header_colour',
  'footer_colour',
  'header_text',
  'footer_text',
] as const;
function tones(paper?: SopPaper | null) {
  return { ...pageColours(paper), colour: paper?.colour ?? 'navy' };
}

function colors(style: ReturnType<typeof tones>, t: UiText = (key) => key) {
  const { header, headerText, footer, footerText, border, colour } = style;
  return [
    colour,
    t('Header') + ' ' + header + ' ' + (headerText === 'white' ? t('white') : t('black')),
    t('Footer') + ' ' + footer + ' ' + (footerText === 'white' ? t('white') : t('black')),
    t('Border') + ' ' + border,
  ].join(' · ');
}

function validPalette(palette: Palette) {
  return (
    !!palette.colour &&
    Object.hasOwn(printColours, palette.colour) &&
    Object.keys(palette).every((key) => paletteKeys.some((name) => name === key)) &&
    [palette.header_colour, palette.footer_colour, palette.border_colour].every(
      (color) => color == null || /^#[a-fA-F0-9]{6}$/.test(color),
    ) &&
    [palette.header_text, palette.footer_text].every(
      (text) => text == null || text === 'white' || text === 'black',
    )
  );
}

function changeColours(paper: SopPaper, values: IndividualColours) {
  const changes: DisplayChange[] = [];
  if ('colour' in values || !validPalette({ ...values, colour: 'navy' })) return;
  const before = pageColours(paper);
  const replaced = { ...paper };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (!value) return;
    Object.assign(replaced, { [key]: value });
  }
  // Older sheets inherit both values from the header. Pin them only if the
  // new header would otherwise change an unselected field.
  if (values.header_colour && values.header_colour !== before.header) {
    replaced.footer_colour ??= before.footer;
    replaced.border_colour ??= before.border;
  }
  const after = pageColours(replaced);
  if (
    (values.header_text && values.header_text !== after.headerText) ||
    (values.footer_text && values.footer_text !== after.footerText)
  )
    return;
  for (const [field, label] of [
    ['header', 'Header background'],
    ['headerText', 'Header lettering'],
    ['footer', 'Footer background'],
    ['footerText', 'Footer lettering'],
    ['border', 'Page border'],
  ] as const) {
    if (before[field].toLowerCase() !== after[field].toLowerCase())
      changes.push({ label, before: before[field], after: after[field] });
  }
  if (changes.length) Object.assign(paper, replaced);
  return changes;
}

// Merge only the settings chosen here. In particular, never copy one
// procedure's cover text, source, brand or step data onto another procedure.
export function applyDetails(
  row: ProcedureSummary,
  content: ProcedureContent,
  input: BatchDetails = {},
  t: UiText = (key) => key,
) {
  const next = { ...content };
  const changes: DisplayChange[] = [];
  const fail = (problem: string) => ({ next, changes, problem, training: false });
  const {
    station,
    rename,
    titles,
    palette,
    colours,
    orientation,
    cover,
    full_images,
    steps_per_page,
    ...unknown
  } = input;
  if (Object.keys(unknown).length || (rename && titles) || (palette && colours))
    return fail(t('Check the selected fields.'));
  if (rename && !rename.find.trim()) return fail(t('Enter the exact text to find in each title.'));
  const title = (
    titles?.[row.procedure_id] ??
    (rename ? row.title.split(rename.find).join(rename.replace) : row.title)
  ).trim();
  if (title !== row.title) {
    if (row.title !== content.title) return fail(t('The title changed. Refresh before revising.'));
    if (!leanLabel(title)) return fail(t('Use a nonempty title of up to 96 characters.'));
    if (content.translations?.length || row.languages.length > 1)
      return fail(t('Review the translated titles in the individual procedure.'));
    changes.push({ label: 'Title', before: row.title, after: title });
    next.title = title;
  }
  if (station?.trim() && station.trim() !== row.station) {
    if (row.station !== content.station)
      return fail(t('The station changed. Refresh before revising.'));
    if (!leanLabel(station)) return fail(t('Use a station of up to 96 characters.'));
    next.station = station.trim();
    changes.push({ label: 'Station', before: row.station, after: next.station });
  }
  const training = !!changes.length;
  const paper = { ...content.paper };
  if (cover === false && paper.cover_notes)
    return fail(t('Review the cover notes in the individual procedure before removing its cover.'));
  if (
    (orientation !== undefined && !['portrait', 'landscape'].includes(orientation)) ||
    (steps_per_page !== undefined && ![1, 2, 4, 6].includes(steps_per_page)) ||
    [cover, full_images].some((v) => v !== undefined && typeof v !== 'boolean')
  )
    return fail(t('Check the proposed paper settings.'));
  if (orientation !== undefined && orientation !== (paper.orientation ?? 'portrait')) {
    changes.push({
      label: 'Orientation',
      before: paper.orientation ?? 'portrait',
      after: orientation,
    });
    paper.orientation = orientation;
  }
  if (steps_per_page !== undefined && steps_per_page !== (paper.steps_per_page ?? 4)) {
    changes.push({
      label: 'Steps per page',
      before: String(paper.steps_per_page ?? 4),
      after: String(steps_per_page),
    });
    paper.steps_per_page = steps_per_page;
  }
  if (cover !== undefined && cover !== !!paper.cover) {
    changes.push({
      label: 'Cover sheet',
      before: paper.cover ? 'On' : 'Off',
      after: cover ? 'On' : 'Off',
    });
    paper.cover = cover;
  }
  if (full_images !== undefined && full_images !== !!paper.full_images) {
    changes.push({
      label: 'Photo size',
      before: paper.full_images ? 'Full width' : 'Standard',
      after: full_images ? 'Full width' : 'Standard',
    });
    paper.full_images = full_images;
  }
  if (colours) {
    const changed = changeColours(paper, colours);
    if (!changed) return fail(t('Choose valid colors and legible text for this page.'));
    changes.push(...changed);
  }
  if (palette) {
    if (!validPalette(palette)) return fail(t('Check the header, footer and border colors.'));
    const replacement: Palette = {
      colour: palette.colour,
      header_colour: palette.header_colour ?? null,
      footer_colour: palette.footer_colour ?? null,
      border_colour: palette.border_colour ?? null,
      header_text: palette.header_text ?? null,
      footer_text: palette.footer_text ?? null,
    };
    if (
      paletteKeys.some(
        (key) => (paper[key] ?? (key === 'colour' ? 'navy' : null)) !== replacement[key],
      )
    ) {
      const values = { before: tones(paper), after: tones(replacement) };
      changes.push({
        label: 'Page colors',
        before: colors(values.before),
        after: colors(values.after),
        tones: values,
      });
      Object.assign(paper, replacement);
    }
  }
  if (changes.some((change) => change.label !== 'Title' && change.label !== 'Station'))
    next.paper = paper;
  return { next, changes, training, problem: '' };
}
