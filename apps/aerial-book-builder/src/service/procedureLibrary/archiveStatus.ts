import type { UiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';

export type ArchiveStatus =
  | {
      kind:
        | 'starting'
        | 'library'
        | 'choose'
        | 'finish'
        | 'saved'
        | 'private'
        | 'dismissed'
        | 'aborted';
    }
  | { kind: 'verify' | 'links'; current: number; total: number }
  | { kind: 'prepare'; current: number; total: number; procedure: string }
  | { kind: 'zip' | 'csv'; total: number };

// Windows owns the folder dialog. Once final publication begins the file
// may already exist, so an abort cannot promise to cancel the save.
export function canCancelArchive(status?: ArchiveStatus) {
  return (
    status?.kind === 'starting' ||
    status?.kind === 'prepare' ||
    status?.kind === 'verify' ||
    status?.kind === 'library' ||
    status?.kind === 'links'
  );
}

export function archiveMessage(status: ArchiveStatus, t: UiText): string {
  switch (status.kind) {
    case 'starting':
      return t('Starting the archive…');
    case 'prepare':
      return formatUi(t('Preparing {current} of {total}'), status) + ' · ' + status.procedure;
    case 'choose':
      return t('Choose where to save the ZIP in Windows.');
    case 'verify':
      return formatUi(t('Checking revisions and holds · {current} of {total}'), status);
    case 'library':
      return t('Checking the complete approved library…');
    case 'links':
      return t('Checking existing PDF links…') + ' ' + status.current + ' / ' + status.total;
    case 'finish':
      return t('Saving the checked ZIP…');
    case 'saved':
      return t('Saved the ZIP with the approved revisions and their attachments.');
    case 'private':
      return t('Private CSV requested. Keep the visitor links in an approved location.');
    case 'zip':
      return status.total === 1
        ? t('Saved the ZIP with 1 approved procedure.')
        : formatUi(t('Saved the ZIP with {count} approved procedures.'), { count: status.total });
    case 'csv':
      return status.total === 1
        ? t('CSV requested for 1 approved procedure. Check your downloads.')
        : formatUi(t('CSV requested for {count} approved procedures. Check your downloads.'), {
            count: status.total,
          });
    case 'dismissed':
      return t('Save cancelled.');
    case 'aborted':
      return t('Export cancelled.');
  }
}
