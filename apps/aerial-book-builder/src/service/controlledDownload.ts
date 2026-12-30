import type { Original } from './controlledClient';
import type { ControlledDetail } from './generated/types.gen';
import { wordMime } from './procedureManuals/manual';

// Only call after verifyOutput confirms the same revision and current publication status.
export function download(original: Original, detail: ControlledDetail) {
  const { file, bytes } = original;
  const extension =
    file.media_type === wordMime
      ? 'docx'
      : file.media_type === 'application/pdf'
        ? 'pdf'
        : file.media_type === 'image/png'
          ? 'png'
          : 'jpg';
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([bytes], { type: file.media_type }));
  link.href = url;
  const { code, label, status } = detail.publication;
  const suffix = status === 'current' ? '' : '_' + status.toUpperCase();
  link.download = 'Companion_' + code + '_Rev-' + label + suffix + '.' + extension;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
