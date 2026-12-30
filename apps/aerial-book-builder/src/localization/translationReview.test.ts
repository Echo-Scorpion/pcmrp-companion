import { describe, expect, it } from 'vitest';
import { uiText } from '../service/interfaceLanguage';
import { translationReview } from '../service/interfaceLanguage/translationReview';
import { localeCodes } from './locales';

describe('review translations before saving', () => {
  it.each(localeCodes)(
    'offers all actions and keeps removal separate from retention in %s',
    (locale) => {
      const t = uiText(locale);
      const phrases = Object.keys(translationReview) as (keyof typeof translationReview)[];
      expect(phrases).toHaveLength(12);
      expect(t('Remove translated warning')).not.toBe(t('Keep this translation'));
      for (const phrase of phrases) {
        expect(t(phrase).trim()).toBeTruthy();
        if (locale !== 'en') expect(t(phrase)).not.toBe(phrase);
      }
    },
  );
});
