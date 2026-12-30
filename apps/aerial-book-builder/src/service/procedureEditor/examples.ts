import type { ProcedureContent, ProcedureStep, StepText } from '../generated/types.gen';

// The marker survives a duplicate title, translation and movement to a different row.
// This deliberately uses no scanned files, service fixtures or employee information.
export const codes = ['es', 'fr-CA', 'pt', 'es-MX', 'zh', 'tr', 'ar', 'de'];

function words(language: string, n: number): StepText {
  return {
    title: language + ' action ' + n,
    instruction: language + ' align ' + n,
    expected: language + ' aligned ' + n,
    warning: language + ' stop ' + n,
    fields: [{ label: language + ' datum', text: language + ' mark ' + n }],
  };
}

export function exampleDraft(count: number, languages = 2): ProcedureContent {
  const steps = Array.from(
    { length: count },
    (_, n): ProcedureStep => ({
      ...words('en', n),
      critical: true,
      check: { kind: 'measure', unit: 'mm', minimum: String(n), maximum: String(n + 1) },
      planned_seconds: n + 1,
      seconds_per_part: 2 * n + 1,
      require_photo: n % 2 === 0,
    }),
  );
  return {
    procedure_id: 'PRACTICE-1',
    title: 'Align the fixture',
    language: 'en',
    station: 'Bench',
    revision_note: 'First inspection',
    requires_reverification: true,
    steps,
    translations: codes.slice(0, languages).map((language) => ({
      language,
      title: language + ' fixture',
      steps: steps.map((_, n) => words(language, n)),
    })),
  };
}

export function* orders(count: number): Generator<number[]> {
  if (count === 0) yield [];
  else
    for (const shorter of orders(count - 1)) {
      for (let at = 0; at < count; at++)
        yield [...shorter.slice(0, at), count - 1, ...shorter.slice(at)];
    }
}
