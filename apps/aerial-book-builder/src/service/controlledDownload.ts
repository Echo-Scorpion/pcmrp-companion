import type { Original } from './controlledClient';
import type { ControlledDetail } from './generated/types.gen';
import { fileTypes } from './controlledMedia/formats';

// Only call after verifyOutput confirms the same revision and current publication status.
export function download(original: Original, detail: ControlledDetail) {
  const { file, bytes } = original;
  const extension = fileTypes[file.media_type][0];
  const link = document.createElement('a');
  const url = URL.createObjectURL(original.blob ?? new Blob([bytes], { type: file.media_type }));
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
