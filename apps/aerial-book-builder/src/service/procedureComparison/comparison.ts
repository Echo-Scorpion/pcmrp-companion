import type { UiKey, UiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import type {
  ProcedureContent,
  ProcedureStep,
  ProcedureTranslation,
  SopPerson,
  StepText,
} from '../generated/types.gen';
import { languageName } from '../procedureWork';
import { align, signature } from './alignment';

export type Difference = {
  before?: number;
  after?: number;
  kind: 'added' | 'removed' | 'edited' | 'same' | 'moved' | 'uncertain';
  fields: UiKey[];
  technical: boolean;
  translations: { language: string; fields: UiKey[] }[];
};

const different = (a: unknown, b: unknown) => signature(a) !== signature(b);

function textChanges(a: StepText, b: StepText) {
  const changes: UiKey[] = [];
  if (a.title !== b.title) changes.push('Title');
  if (a.instruction !== b.instruction) changes.push('Instruction');
  if (a.expected !== b.expected) changes.push('Expected result');
  if ((a.warning ?? null) !== (b.warning ?? null)) changes.push('Warning');
  if (different(a.instruction_marks, b.instruction_marks)) changes.push('Instruction formatting');
  if (different(a.expected_marks, b.expected_marks)) changes.push('Expected result formatting');
  const copy = (step: StepText) => step.fields?.map((field) => [field.label, field.text]);
  const marks = (step: StepText) =>
    step.fields?.flatMap((field, i) => (field.marks?.length ? [[i, field.marks]] : []));
  if (different(copy(a), copy(b))) changes.push('Key points and details');
  if (different(marks(a), marks(b))) changes.push('Detail formatting');
  if (different(a.captions, b.captions)) changes.push('Captions');
  if (different(a.choices, b.choices)) changes.push('Choices');
  return changes;
}

function stepChanges(a: ProcedureStep, b: ProcedureStep) {
  const changes: UiKey[] = [];
  if (a.check?.kind !== b.check?.kind)
    changes.push(!a.check ? 'Check added' : !b.check ? 'Check removed' : 'Check type');
  if (a.check?.kind === 'measure' && b.check?.kind === 'measure') {
    if (a.check.minimum !== b.check.minimum || a.check.maximum !== b.check.maximum)
      changes.push('Measurement limits');
    if (a.check.unit !== b.check.unit) changes.push('Unit');
  }
  if (
    a.check?.kind === 'choice' &&
    b.check?.kind === 'choice' &&
    different(a.check.options, b.check.options)
  )
    changes.push('Check options');
  if (a.photo?.data !== b.photo?.data || a.photo?.mime !== b.photo?.mime) changes.push('Photo');
  if (a.photo && b.photo && a.photo.alt !== b.photo.alt) changes.push('Photo description');
  const files = (step: ProcedureStep) =>
    step.media?.map((m) => [m.sha256, m.mime, m.size, m.duration_ms]);
  if (different(files(a), files(b))) changes.push('Media files');
  const sameCount = (a.media?.length ?? 0) === (b.media?.length ?? 0);
  if (sameCount && a.media?.some((m, n) => m.alt !== b.media?.[n].alt))
    changes.push('Media descriptions');
  if (
    (a.photo && b.photo && (a.photo_role ?? null) !== (b.photo_role ?? null)) ||
    (sameCount && a.media?.some((m, n) => m.role !== b.media?.[n].role))
  )
    changes.push('Example type');
  for (const [key, label] of [
    ['critical', 'Critical step'],
    ['require_photo', 'Photo required'],
    ['planned_seconds', 'Planned time'],
    ['seconds_per_part', 'Time per part'],
    ['link', 'Linked procedure'],
    ['document_source', 'Controlled document source'],
  ] as const)
    if (different(a[key], b[key])) changes.push(label);
  return changes;
}

function copies(content: ProcedureContent) {
  return new Map<string, ProcedureTranslation>(
    (content.translations ?? []).map((t) => [t.language, t]),
  );
}

function settings(
  a: ProcedureContent,
  b: ProcedureContent,
  reviewers: SopPerson[],
  next: SopPerson[],
  t: UiText,
) {
  const details: { field: string; before: string; after: string }[] = [];
  function compare(
    field: UiKey | { language: string; title: boolean },
    before?: string | number | boolean | null,
    after?: string | number | boolean | null,
  ) {
    const display = (value: typeof before) =>
      typeof value === 'boolean' ? (value ? t('Yes') : 'No') : String(value ?? t('None'));
    if ((before ?? null) !== (after ?? null))
      details.push({
        field:
          typeof field === 'string'
            ? t(field)
            : formatUi(field.title ? t('{language} title') : t('{language} copy'), {
                language: field.language,
              }),
        before: display(before),
        after: display(after),
      });
  }
  for (const [key, field] of [
    ['title', 'Title'],
    ['station', 'Station'],
    ['part_number', 'Part'],
    ['operation', 'Operation'],
    ['occurrence', 'Occurrence'],
    ['folder', 'Folder'],
    ['review_on', 'Review date'],
    ['requires_reverification', 'Re-verification rule'],
  ] as const)
    compare(field, a[key], b[key]);
  if ((a.thumbnail_sha256 ?? null) !== (b.thumbnail_sha256 ?? null)) {
    const picture = (content: ProcedureContent) => {
      if (!content.thumbnail_sha256) return t('Automatic');
      for (const [i, step] of content.steps.entries()) {
        const image = step.media?.find(
          (m) => m.sha256 === content.thumbnail_sha256 && m.role !== 'bad',
        );
        if (image) return t('Step') + ' ' + (i + 1) + ' · ' + image.alt;
      }
      return t('Selected step photo');
    };
    const before = picture(a),
      after = picture(b);
    compare(
      'Catalog picture',
      before,
      before === after ? t('Different photo ·') + ' ' + after : after,
    );
  }
  compare('Signatures required', a.signoffs ?? 1, b.signoffs ?? 1);
  // A tag can contain the separator and Intl can assign several codes the
  // same language name. Keep a reviewable difference in those cases.
  const tags = (content: ProcedureContent) => content.tags?.join(' · ') || null;
  if (tags(a) === tags(b) && different(a.tags, b.tags))
    compare('Tags', JSON.stringify(a.tags), JSON.stringify(b.tags));
  else compare('Tags', tags(a), tags(b));
  const source = languageName(a.language),
    nextSource = languageName(b.language);
  if (source === nextSource && a.language !== b.language)
    compare(
      'Source language',
      source + ' (' + a.language + ')',
      nextSource + ' (' + b.language + ')',
    );
  else compare('Source language', source, nextSource);
  const left = copies(a),
    right = copies(b);
  for (const code of new Set([...left.keys(), ...right.keys()])) {
    compare(
      { language: languageName(code), title: left.has(code) && right.has(code) },
      left.get(code)?.title,
      right.get(code)?.title,
    );
  }
  const ids = (people: SopPerson[]) => people.map((p) => p.sid).sort();
  if (different(ids(reviewers), ids(next))) {
    const list = (people: SopPerson[]) =>
      people.map((p) => p.name ?? p.sid).join(', ') || t('Any supervisor');
    const unique = list(reviewers) !== list(next);
    const label = (people: SopPerson[]) =>
      unique
        ? list(people)
        : people.map((p) => [p.name, p.sid].filter(Boolean).join(' · ')).join(', ');
    compare('Assigned reviewers', label(reviewers), label(next));
  }
  compare(
    'Orientation',
    t(a.paper?.orientation ?? 'portrait'),
    t(b.paper?.orientation ?? 'portrait'),
  );
  compare('Steps per page', a.paper?.steps_per_page ?? 4, b.paper?.steps_per_page ?? 4);
  compare('Cover page', !!a.paper?.cover, !!b.paper?.cover);
  compare('Header color', t(a.paper?.colour ?? 'navy'), t(b.paper?.colour ?? 'navy'));
  for (const [key, field] of [
    ['border_colour', 'Border color'],
    ['header_colour', 'Header background'],
    ['footer_colour', 'Footer background'],
    ['header_text', 'Header text'],
    ['footer_text', 'Footer text'],
  ] as const)
    if (key === 'header_text' || key === 'footer_text') {
      const before = a.paper?.[key],
        after = b.paper?.[key];
      compare(field, before ? t(before) : before, after ? t(after) : after);
    } else compare(field, a.paper?.[key], b.paper?.[key]);
  compare('UTEM badge', !a.paper?.brand, !b.paper?.brand);
  compare('Company name', a.paper?.brand?.name, b.paper?.brand?.name);
  const logo = a.paper?.brand?.logo,
    updatedLogo = b.paper?.brand?.logo;
  if (different(logo ?? null, updatedLogo ?? null)) {
    compare(
      'Company logo',
      logo?.alt,
      updatedLogo && logo?.alt === updatedLogo.alt
        ? t('Replacement ·') + ' ' + updatedLogo.alt
        : updatedLogo?.alt,
    );
  }
  const cards = a.paper?.cards,
    updatedCards = b.paper?.cards;
  compare('Custom QR cards', !!cards, !!updatedCards);
  for (const [key, field] of [
    ['pending_colour', 'Pending background'],
    ['pending_text', 'Pending text color'],
    ['pending_label', 'Pending label'],
    ['pending_note', 'Pending message'],
    ['passed_colour', 'Passed background'],
    ['passed_text', 'Passed text color'],
    ['passed_label', 'Passed label'],
  ] as const)
    compare(field, cards?.[key], updatedCards?.[key]);
  compare('Passed side first', !!cards?.passed_first, !!updatedCards?.passed_first);
  compare('Watermark', a.paper?.watermark, b.paper?.watermark);
  compare('Full images', !!a.paper?.full_images, !!b.paper?.full_images);
  return details;
}

export function compareContent(
  earlier: ProcedureContent,
  later: ProcedureContent,
  reviewers: SopPerson[] = [],
  next: SopPerson[] = [],
  t: UiText = (key) => key,
) {
  const oldCopies = copies(earlier),
    newCopies = copies(later);
  const rows = align(earlier.steps, later.steps).map<Difference>(
    ({ before, after, uncertain, moved, repeated }) => {
      const row: Difference = {
        before,
        after,
        kind: 'same',
        fields: [],
        technical: false,
        translations: [],
      };
      if (before === undefined || after === undefined) {
        row.kind =
          uncertain || earlier.language !== later.language
            ? 'uncertain'
            : before === undefined
              ? 'added'
              : 'removed';
        return row;
      }
      const a = earlier.steps[before],
        b = later.steps[after];
      const rules = stepChanges(a, b);
      row.technical = rules.length > 0;
      row.fields = [...textChanges(a, b), ...rules];
      for (const [language, previous] of oldCopies) {
        const current = newCopies.get(language);
        if (!current) continue;
        const fields = textChanges(previous.steps[before], current.steps[after]);
        if (fields.length) row.translations.push({ language, fields });
      }
      if (moved) row.kind = 'moved';
      else if (row.fields.length || row.translations.length)
        row.kind = repeated ? 'uncertain' : 'edited';
      return row;
    },
  );
  return {
    rows,
    details: settings(earlier, later, reviewers, next, t),
    coverChanged: different(earlier.paper?.cover_notes, later.paper?.cover_notes),
  };
}
