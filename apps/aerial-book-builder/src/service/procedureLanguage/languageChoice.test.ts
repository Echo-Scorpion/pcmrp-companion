import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GuideModeContext } from '../guides/guideMode';
import { draftKey, LeanDraftContext } from '../leanDrafts';
import { startRun } from '../procedureRun';
import { LanguagePicker, ReadingLanguage } from './LanguagePicker';
import {
  draftLanguages,
  findLanguages,
  languagePreference,
  languageProblem,
  readingCopy,
  useReadingLanguage,
} from './languageChoice';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('offers familiar languages first and finds English, native and regional names offline', () => {
  expect(
    findLanguages('')
      .slice(0, 3)
      .map((item) => item.code),
  ).toEqual(['en', 'es', 'fr']);
  for (const term of ['Spanish', 'español', ' ESPANOL ', 'es']) {
    expect(findLanguages(term)[0]).toMatchObject({
      code: 'es',
      name: 'Spanish',
      native: 'Español',
    });
  }
  expect(findLanguages('francais canadien')[0].code).toBe('fr-CA');
  expect(findLanguages('中文').some((item) => item.code === 'zh')).toBe(true);
  expect(findLanguages('Tiếng Việt')[0].code).toBe('vi');
  expect(findLanguages('日本語')[0].code).toBe('ja');
  expect(findLanguages('xyz123')).toEqual([]);
});

it('ranks an exact language above a regional variant and accepts the region in either order', () => {
  for (const term of ['Portuguese', 'Português']) {
    expect(findLanguages(term)[0].code).toBe('pt');
  }
  expect(findLanguages('French Canada')[0].code).toBe('fr-CA');
  expect(findLanguages('Mexico Spanish')[0].code).toBe('es-MX');
  expect(findLanguages('Tagalog')[0].code).toBe('tl');
  expect(findLanguages('Filipino')[0].code).toBe('fil');
});

it('keeps exact codes outside the list and identifies invalid or duplicate draft languages', () => {
  expect(languageProblem('qaa-CA', ['en', 'fr-CA'])).toBeNull();
  expect(languageProblem('fr', ['en', 'fr-CA'])).toBeNull();
  expect(languageProblem('', ['en'])).toMatch(/choose/i);
  for (const code of ['FR', 'fr-ca', 'f', 'spaMX', 'fr_CA']) {
    expect(languageProblem(code, [])).toMatch(/fr-CA/);
  }
  expect(languageProblem('es', ['en', 'es'])).toMatch(/Spanish.*already/i);
});

it('points to the conflicting translation rather than relabeling a valid source or an earlier copy', () => {
  const choices = draftLanguages('en', ['es', 'es', 'en', 'fr-ca']);
  expect(choices[0].problem).toBeNull();
  expect(choices[1].problem).toBeNull();
  expect(choices[2].problem).toContain('Spanish');
  expect(choices[3].problem).toContain('English');
  expect(choices[4].problem).toContain('fr-CA');
  expect(choices[0].used).toContain('es');
});

const owner = {
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1000',
  },
  valid: () => true,
};

it('remembers just the code on this computer and separates company, account and connection', () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, code: string) => values.set(key, code),
    removeItem: (key: string) => values.delete(key),
  });
  const reader = languagePreference(owner, 'service');
  expect(reader.save('es-MX')).toBe(true);
  expect([...values.values()]).toEqual(['es-MX']);
  expect(languagePreference(owner, 'service').read()).toBe('es-MX');
  for (const mode of ['practice', 'preview'] as const)
    expect(languagePreference(owner, mode).read()).toBeUndefined();
  for (const change of [
    { instance_id: '22222222-2222-4222-8222-222222222222' },
    { actor_sid: 'S-1-5-21-1-2-3-1001' },
  ]) {
    const other = { ...owner, context: { ...owner.context, ...change } };
    expect(languagePreference(other, 'service').read()).toBeUndefined();
  }
  const revoked = languagePreference({ ...owner, valid: () => false }, 'service');
  expect(revoked.read()).toBeUndefined();
  expect(revoked.save('fr')).toBe(false);
  expect(reader.save('operator notes')).toBe(false);
  expect(reader.read()).toBe('es-MX');
  expect(reader.save(undefined)).toBe(true);
  expect(values.size).toBe(0);
});

it('ignores malformed data and reports unavailable storage without blocking the reader', () => {
  const reader = languagePreference(owner, 'service');
  vi.stubGlobal('localStorage', {
    getItem: () => 'FR-CA',
    setItem() {
      throw new Error('quota');
    },
  });
  expect(reader.read()).toBeUndefined();
  expect(reader.save('fr')).toBe(false);
  vi.stubGlobal('localStorage', undefined);
  expect(reader.read()).toBeUndefined();
  expect(reader.save(undefined)).toBe(false);
});

const step = { title: 'Look', instruction: 'Check', expected: 'Clean' };
const spanish = { title: 'Probar', language: 'es', steps: [{ ...step, title: 'Ver' }] };
const approved = {
  content: { procedure_id: 'TEST-1', language: 'en', steps: [step], translations: [spanish] },
  selected: { status: 'approved' as const, languages: ['en', 'es'], revision: '3' },
  current: { status: 'approved' as const, languages: ['en', 'es', 'es-MX'], revision: '4' },
};

it('prefers an exact approved copy on the selected revision and honors manual choices', () => {
  expect(readingCopy(approved, 'es').language).toBe('es');
  expect(readingCopy(approved, 'es', 'en').language).toBe('en');
  expect(readingCopy(approved, 'es-MX')).toMatchObject({
    language: 'en',
    missing: 'es-MX',
    languages: ['en', 'es'],
  });
  const draft = { ...approved, selected: { ...approved.selected, status: 'draft' as const } };
  expect(readingCopy(draft, 'es')).toMatchObject({ language: 'en', missing: undefined });
  expect(readingCopy(draft, 'es', 'es').language).toBe('es');
  for (const translations of [[], [spanish, spanish], [{ ...spanish, steps: [] }]]) {
    const detail = { ...approved, content: { ...approved.content, translations } };
    expect(readingCopy(detail, 'es', 'es')).toMatchObject({
      language: 'en',
      missing: 'es',
      languages: ['en'],
    });
  }
});

it('shows the source fallback and resumes an explicit choice only in its own work scope', () => {
  const detail = { ...approved, context: owner.context };
  const values = new Map<string, unknown>([[draftKey('job A', ['language', 'TEST-1', '3']), 'en']]);
  function Reader() {
    return createElement(ReadingLanguage, { choice: useReadingLanguage(owner, detail) });
  }
  function render(scope: string, preferred: string) {
    vi.stubGlobal('localStorage', { getItem: () => preferred });
    return renderToStaticMarkup(
      createElement(
        GuideModeContext.Provider,
        { value: 'service' },
        createElement(
          LeanDraftContext.Provider,
          { value: { values, scope } },
          createElement(Reader),
        ),
      ),
    );
  }
  expect(render('job A', 'es')).toMatch(/value="en" selected/);
  expect(render('job B', 'es')).toMatch(/value="es" selected/);
  const run = startRun({
    procedureId: 'TEST-1',
    revision: '3',
    job: 'C',
    operation: 'Finish',
    serial: '',
  });
  const slot = draftKey('job C', ['run', 'TEST-1', '3', 'en']);
  values.set(slot, { ...run, answers: { 0: 'pass' } });
  expect(render('job C', 'es')).toMatch(/value="en" selected/);
  values.set(slot, run);
  expect(render('job C', 'es')).toMatch(/value="es" selected/);
  expect(render('job B', 'es')).toContain('Forget preference');
  const fallback = render('job B', 'fr-CA');
  expect(fallback).toMatch(/Canadian French.*unavailable.*English source/);
  expect(fallback).toContain('Remember this language');
  expect(fallback).not.toContain('value="fr-CA"');
});

it('pairs a searchable name with the original editable code and inline validation', () => {
  function picker(kind: 'source' | 'translation', value: string) {
    return renderToStaticMarkup(
      createElement(LanguagePicker, {
        kind,
        field:
          kind === 'source'
            ? draftLanguages(value, ['es'])[0]
            : draftLanguages('en', ['es', value])[2],
        change: () => {},
      }),
    );
  }
  const source = picker('source', 'fr-CA');
  expect(source).toContain('role="combobox"');
  expect(source).toContain('Canadian French · Français canadien');
  expect(source).toContain('Source language code');
  expect(source).toContain('value="fr-CA"');
  expect(source).not.toContain('aria-invalid="true"');
  const duplicate = picker('translation', 'es');
  expect(duplicate).toContain('Translation code');
  expect(duplicate).toContain('aria-invalid="true"');
  expect(duplicate).toContain('Spanish is already in use');
  expect(picker('translation', 'qaa-CA')).toContain('value="qaa-CA"');
});
