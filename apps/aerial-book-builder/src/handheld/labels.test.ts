import { describe, expect, it } from 'vitest';
import { localeCodes } from '../localization/locales';
import { noAccess, changed } from '../posted/reader';
import { states, unavailable } from '../posted/boardReader';
import { handheldText, spanish } from './labels';

describe('handheld controls', () => {
  it('keeps the English key and translates only the requested control', () => {
    expect(handheldText('en').t('Trainer sign-off')).toBe('Trainer sign-off');
    expect(handheldText('es').t('Trainer sign-off')).toBe('Firma del instructor');
    expect(handheldText('en').t('Open guide')).toBe('Open guide');
    expect(handheldText('es').t('Open guide')).toBe('Abrir guía');
    expect(handheldText('en').t('Open guide')).toBe('Open guide');
  });
  it('keeps the lesson retry and review controls visible in every staff language', () => {
    for (const [label, translated] of [
      ['Unlimited tries', 'Intentos ilimitados'],
      ['I reviewed this lesson again.', 'Volví a revisar esta lección.'],
    ] as const) {
      expect(handheldText('es').t(label)).toBe(translated);
      expect(handheldText('en').t(label)).toBe(label);
      for (const lang of localeCodes) {
        const shown = handheldText(lang).t(label);
        expect(shown?.trim(), lang).toBeTruthy();
        if (lang !== 'en') expect(shown, lang).not.toBe(label);
      }
    }
  });

  it('translates local access, scanner and station notices, excluding raw failures', () => {
    for (const key of [
      noAccess,
      changed,
      unavailable,
      ...Object.values(states),
      'Camera stopped. Start it again or choose a photo.',
      'Your answer might already be saved. Use Check my answer to verify it without a second attempt.',
      'This pass is unavailable. Ask the trainer to check the station and slip.',
    ]) {
      expect(handheldText('es').notice(key)).toBe(spanish[key as keyof typeof spanish]);
      expect(handheldText('en').notice(key)).toBe(key);
    }
    for (const input of ['untrusted service details', 'constructor', '__proto__']) {
      expect(handheldText('en').notice(input)).toBe(
        'Check with your supervisor before continuing.',
      );
      expect(handheldText('es').notice(input)).toBe('Consulte a su supervisor antes de continuar.');
    }
  });
  it('has a nonempty Spanish control for each English source', () => {
    for (const [en, es] of Object.entries(spanish)) {
      expect(es.trim(), en).not.toBe('');
      expect(es.trim(), en).not.toBe(en.trim());
    }
  });
});
