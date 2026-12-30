import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { labelFor } from '../capture/labels';
import { HandheldContext, useHandheld } from '../handheld/language';
import { useWords as useCardWords } from '../kanbanPhone/labels';
import { useWords as useProcedureWords } from '../procedureMobile/labels';
import { UiLanguageContext, useUiText } from '../service/interfaceLanguage';
import { localeCodes } from './locales';

// Check instructions against the labels users actually see. Spanish is authored
// in the individual screens. Other languages go through the shared dictionaries.
function CheckHints() {
  const { language, t } = useHandheld();
  const page = useUiText();
  const procedure = useProcedureWords();
  const card = useCardWords();
  expect(t('For accessible text and video, choose Step by step.')).toContain(t('Step by step'));
  expect(
    t(
      'Your answer might already be saved. Use Check my answer to verify it without a second attempt.',
    ),
  ).toContain(t('Check my answer'));
  const route = t(
    'In Companion, go to Skills → Assignments → Shared training station. Scan the station code or enter it here.',
  );
  for (const command of ['Skills', 'Assignments', 'Shared training station'] as const)
    expect(route).toContain(page(command));
  expect(labelFor(language, 'finish')).toContain(page('Check phone'));
  expect(procedure('mark')).toContain(procedure('video'));
  expect(procedure('timing')).toContain(page('Draft from narration'));
  expect(
    card.t(
      'Switching from Buy removes purchase quantities, supplier terms and supplier QR actions. Check the changes before saving.',
    ),
  ).toContain(card.t('Buy'));
  return null;
}

it.each(localeCodes)('phone hints name the visible controls in %s', (language) => {
  renderToStaticMarkup(
    createElement(
      HandheldContext.Provider,
      { value: { language, choose: () => {} } },
      createElement(UiLanguageContext.Provider, { value: language }, createElement(CheckHints)),
    ),
  );
});
