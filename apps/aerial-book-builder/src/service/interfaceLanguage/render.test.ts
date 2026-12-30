import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SkillsTargets } from '../SkillsAssign';
import { SkillsNav } from '../SkillsTraining';
import { UiLanguageContext, uiText, type UiKey } from './index';
import { issueText, UiFailure } from './issue';
import { checkSelection } from '../procedureLibrary/batchDetails';
import { CaptureError } from '../procedureMediaStudio/capture';
import { MatrixLabel } from '../skillsMatrices/MatrixLabel';
import { SkillsQr } from '../SkillsQr';
import { BrandSettings, CardSettings, PageSettings } from '../procedurePaper/PrintSettings';
import { localeCodes } from '../../localization/locales';

function spanishView(content: ReactNode) {
  return renderToStaticMarkup(createElement(UiLanguageContext.Provider, { value: 'es' }, content));
}

describe('owned interface text', () => {
  it('translates expanded paper settings without changing published labels, the logo or ink choices', () => {
    const paper = {
      header_colour: '#ffffff',
      header_text: 'white' as const,
      footer_colour: '#000000',
      footer_text: 'black' as const,
      cards: {
        passed_label: 'DONE/GA-1',
        pending_label: 'PENDING/GA-2',
        passed_colour: '#000000',
        passed_text: '#222222',
      },
      brand: {
        name: 'Header & Footer',
        logo: { mime: 'image/png' as const, alt: 'Logo/SITE-28', data: 'UE5H' },
      },
    };
    const saved = structuredClone(paper);
    const props = {
      paper,
      update: () => {
        throw new Error('Only viewing print settings');
      },
    };
    const labels = [
      'Header background',
      'Footer background',
      'Header text',
      'Footer text',
      'Border color',
      'Pending background',
      'Passed background',
      'Pending text color',
      'Passed text color',
      'Pending label',
      'Passed label',
      'Company logo (optional)',
      'Logo description',
      'Remove logo',
    ] as const;
    for (const locale of localeCodes) {
      const t = uiText(locale);
      const view = renderToStaticMarkup(
        createElement(
          UiLanguageContext.Provider,
          { value: locale },
          createElement(PageSettings, props),
          createElement(CardSettings, props),
          createElement(BrandSettings, { ...props, reading: () => {} }),
        ),
      );
      for (const key of labels) {
        const label = t(key);
        if (locale !== 'en') expect(label, locale + ' ' + key).not.toBe(key);
        expect(view, locale + ' ' + key).toContain(
          renderToStaticMarkup(createElement('b', null, label)).slice(3, -4),
        );
      }
      for (const literal of [
        'DONE/GA-1',
        'PENDING/GA-2',
        'Logo/SITE-28',
        'Header &amp; Footer',
        'data:image/png;base64,UE5H',
        'value="white" selected',
        'value="black" selected',
      ]) {
        expect(view, locale + ' ' + literal).toContain(literal);
      }
      expect((view.match(/role="status"/g) ?? []).length).toBe(3);
      if (locale !== 'en') {
        expect(view).not.toContain('for readability.');
        expect(view).not.toContain('Using ');
      }
      expect(paper).toEqual(saved);
    }
  });
  it('announces each training code in the interface language and keeps the printed code and grid unchanged', () => {
    const label = createElement(MatrixLabel, {
      edition: {
        matrix_id: 'BAY-7',
        version: '2',
        latest_version: '2',
        qr: ['110', '011', '101'],
        recorded_at: '2026-05-01T08:00:00Z',
        recorded_by: 'Lead',
        recorded_by_name: 'Lead',
        supervisor_active: true,
        supervisor_name: 'Lead',
        definition: {
          name: 'Safety & Skills',
          matrix_id: 'BAY-7',
          employees: [],
          skills: [],
          levels: ['Start', 'Learn', 'Do', 'Teach'],
          supervisor_sid: 'Lead',
        },
      },
    });
    const english = renderToStaticMarkup(label);
    for (const locale of localeCodes) {
      const t = uiText(locale);
      const view = renderToStaticMarkup(
        createElement(UiLanguageContext.Provider, { value: locale }, label),
      );
      expect(view).toContain('aria-label="' + t('Skills matrix') + ' MATRIX/BAY-7"');
      expect(view).toMatch(new RegExp('<svg[^>]+lang="' + locale + '"'));
      expect(view.replace(/ (?:lang|aria-label)="[^"]*"/g, '')).toBe(
        english.replace(/ (?:lang|aria-label)="[^"]*"/g, ''),
      );
      expect(t('Private training pass for {employee}').match(/\{employee\}/g)).toHaveLength(1);
      const grid = ['011', '101'];
      const picture = (node: ReactNode) =>
        renderToStaticMarkup(createElement(UiLanguageContext.Provider, { value: locale }, node));
      const name = 'Bay $& <A>';
      const privateLabel = t('Private training pass for {employee}').replace(
        '{employee}',
        () => 'Bay $&amp; &lt;A&gt;',
      );
      expect(picture(createElement(SkillsQr, { grid, employee: name }))).toContain(
        'aria-label="' + privateLabel + '"',
      );
      expect(picture(createElement(SkillsQr, { grid, slip: 'GAUGE-4' }))).toContain(
        'aria-label="' + t('Training slip') + ' TR/GAUGE-4"',
      );
      expect(picture(createElement(SkillsQr, { grid, live: true }))).toContain(
        'aria-label="' + t('Live matrix QR code') + '"',
      );
      if (locale !== 'en') {
        for (const key of [
          'Skills matrix',
          'Training slip',
          'Private training pass for {employee}',
          'Live matrix QR code',
        ] as const) {
          expect(t(key), locale + ' · ' + key).not.toBe(key);
        }
      }
    }
  });
  it('translates only marked errors and preserves coincidentally matching raw data', () => {
    const es = uiText('es');
    const key = 'Choose each procedure only once.';
    expect(issueText(new UiFailure(key), es)).toBe('Elija cada procedimiento una sola vez.');
    expect(issueText(new Error(key), es)).toBe(key);
    expect(issueText(key, es)).toBe(key);
    expect(
      issueText(new CaptureError('This recording exceeds 8 MiB. Try a shorter take.'), es),
    ).toContain('8 MiB');
    expect(() => checkSelection(Array(501))).toThrow(UiFailure);
  });
  it('uses English as a fallback and leaves unknown labels and prototype names intact', () => {
    expect(uiText('en')('Skills')).toBe('Skills');
    expect(uiText('es')('Skills')).toBe('Competencias');
    for (const key of ['A future label', 'constructor', '__proto__']) {
      expect(uiText('es')(key as UiKey)).toBe(key);
    }
  });

  it('renders the same selected training tab in both languages', () => {
    const tabs = createElement(SkillsNav, { view: 'matrices', go: () => {} });
    expect(renderToStaticMarkup(tabs)).toContain('Named matrices');
    const spanish = spanishView(tabs);
    expect(spanish).toContain('Matrices con nombre');
    expect(spanish.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it('keeps matching employee, station, skill and procedure strings literal in a reassignment', () => {
    const view = spanishView(
      createElement(SkillsTargets, {
        plan: {
          course_id: 'GAUGE',
          revision: '1',
          employees: ['E-01'],
          targets_only: false,
          due_on: null,
        },
        preview: {
          today: '2026-12-25',
          problems: [],
          preview: 'confirmation',
          targets: [
            {
              target: {
                employee: 'People',
                employee_id: 'E-01',
                station: 'Skills',
                shift: 'Active',
                skill: 'Procedure',
                skill_id: 'GAUGE',
                procedure_id: 'SOP-001',
                level: 2,
                due_on: null,
              },
              version: '2',
              previous_level: 3,
              previous_due_on: '2026-12-31',
              expires_on: '2027-02-01',
              achieved_level: 4,
            },
          ],
        },
      }),
    );
    for (const content of [
      'People',
      'E-01',
      'Skills / Active',
      'Procedure',
      'GAUGE',
      'SOP-001',
      '2026-12-31',
      '2027-02-01',
      '3 → 2',
    ]) {
      expect(view).toContain(content);
    }
    expect(view).toContain('Objetivos pendientes de guardar');
    expect(view).toContain('Al completar el curso se registrará un nivel inferior.');
  });
});
