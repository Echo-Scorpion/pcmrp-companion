import type { SopApprovalPdfs, SopDocumentSource, SopMedia } from '../generated/types.gen';
import type { UiText } from '../interfaceLanguage';

type Entry = { key: string; step: number; label: string } & (
  | { type: 'media'; media: SopMedia }
  | { type: 'document'; source: SopDocumentSource }
);

export function choices(record: SopApprovalPdfs, language: string, documents: boolean, t: UiText) {
  const entries: Entry[] = [];
  for (const row of record.attachments ?? []) {
    const { step, document_source: source } = row;
    const prefix = t('Step') + ' ' + step + ' · ';
    if (documents && source) {
      const name = source.manual ? t('Approved manual') : t('Page') + ' ' + source.page;
      entries.push({
        key: 'original/' + step,
        type: 'document',
        step,
        source,
        label: prefix + source.code + ' · ' + t('Revision') + ' ' + source.revision + ' · ' + name,
      });
    }
    const captions = row.captions[language];
    row.media.forEach((file, index) => {
      const alt = Array.isArray(captions) ? captions[index] : file.alt;
      const kind = file.duration_ms
        ? t('Video')
        : file.role === 'good'
          ? t('Correct example')
          : file.role === 'bad'
            ? t('Incorrect example')
            : t('Photo');
      entries.push({
        key: 'media/' + step + '/' + (index + 1),
        type: 'media',
        step,
        media: { ...file, alt },
        label: prefix + kind + ' · ' + alt,
      });
    });
  }
  return entries;
}
