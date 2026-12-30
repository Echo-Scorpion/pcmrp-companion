import type { SopLink, SopWord } from '../generated/types.gen';

type WordIdentity = Pick<SopWord, 'procedure_id' | 'revision' | 'language'>;

// Older services omitted the language on replies. An explicit mismatch,
// including null or a different locale, must never be filed under another name.
export function matchesWord(file: WordIdentity, source: SopLink, language: string) {
  return (
    file.procedure_id === source.procedure_id &&
    file.revision === source.revision &&
    (file.language === undefined || file.language === language)
  );
}
