import { newProcedure, newStep } from '../procedureWork';
import { reviewStep } from '../procedureWriting/writing';

export { appendDictation, dictate, hasLocalSpeech, speechLanguage } from './localSpeech';

export function dictationOptions(words: string, language: string) {
  if (!words.trim() || words.length > 1200) return [];
  const step = { ...newStep(), instruction: words.trim() };
  return reviewStep({ ...newProcedure({}), language, steps: [step] }, 0).rows[0].options;
}
