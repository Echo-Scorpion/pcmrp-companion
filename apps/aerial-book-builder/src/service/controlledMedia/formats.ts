import type { ControlledFile } from '../generated/types.gen';
import { wordMime } from '../procedureManuals/manual';

export const sheetMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const inlineLimit = 8 * 1024 * 1024;
export const documentLimit = 32 * 1024 * 1024;
export const chunkBytes = 180 * 1024;
export const fileTypes = {
  'application/pdf': ['pdf'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  [wordMime]: ['docx'],
  [sheetMime]: ['xlsx'],
  'text/csv': ['csv'],
  'text/tab-separated-values': ['tsv'],
  'text/plain': ['txt'],
  'text/vtt': ['vtt'],
  'application/x-subrip': ['srt'],
  'video/mp4': ['mp4', 'm4v'],
  'video/webm': ['webm'],
  'video/quicktime': ['mov'],
} satisfies Record<ControlledFile['media_type'], string[]>;

export type FileType = keyof typeof fileTypes;
export const types = Object.keys(fileTypes) as FileType[];
export const acceptDocuments = types
  .flatMap((type) => [type, ...fileTypes[type].map((ext) => '.' + ext)])
  .join(',');
export const isVideo = (type: string) => type.startsWith('video/');
export const printable = (type: string) =>
  ['application/pdf', 'image/jpeg', 'image/png'].includes(type);
export const extended = (type: string) => !printable(type) && type !== wordMime;
export const streamed = (file: ControlledFile) =>
  extended(file.media_type) || file.byte_length > inlineLimit;

export function documentType(file: File) {
  const extension = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  const mime = types.find((type) => fileTypes[type].includes(extension));
  const supplied = file.type.toLowerCase().split(';')[0];
  if (
    mime &&
    (!supplied ||
      supplied === 'application/octet-stream' ||
      mime === supplied ||
      (mime === 'text/csv' && supplied === 'application/vnd.ms-excel') ||
      (['text/csv', 'text/tab-separated-values', 'text/vtt', 'application/x-subrip'].includes(
        mime,
      ) &&
        supplied === 'text/plain') ||
      (mime === 'video/mp4' && supplied === 'video/x-m4v') ||
      (mime === 'application/x-subrip' && supplied === 'text/srt'))
  )
    return mime;
  if (!file.name.includes('.') && printable(supplied)) return supplied as FileType;
  return undefined;
}

export function acceptedTypes(accept?: string) {
  if (!accept) return types;
  const allowed = accept
    .toLowerCase()
    .split(',')
    .map((s) => s.trim());
  return types.filter((mime) =>
    allowed.some(
      (value) =>
        value === mime ||
        value === '*/*' ||
        (value.endsWith('/*') && mime.startsWith(value.slice(0, -1))) ||
        (value.startsWith('.') && fileTypes[mime].includes(value.slice(1))),
    ),
  );
}

export function fileSize(bytes: number) {
  const units = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return bytes.toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + units[index];
}
