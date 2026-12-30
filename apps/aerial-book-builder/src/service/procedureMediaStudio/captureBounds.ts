import type { SopCaptureScope, SopCaptureRow, SopMedia } from '../generated/types.gen';

export type Problem = 'limit' | 'empty' | 'title' | 'words' | 'file' | 'caption';
type Bounds = Pick<SopCaptureScope, 'step' | 'word_space' | 'spaces' | 'max_bytes'>;
export const inRange = (value: number, low: number, high: number) =>
  Number.isInteger(value) && value >= low && value <= high;
const label = (value: string) =>
  !!value.trim() && value.length <= 96 && !/[\p{C}\p{Z}]/u.test(value.replaceAll(' ', ''));

export function checkRows(view: Bounds, rows: SopCaptureRow[]): Problem | null {
  if (!Array.isArray(rows) || !rows.length || rows.length > (view.step ? 1 : view.spaces))
    return 'limit';
  let bytes = 0,
    count = 0;
  const unique = new Map<string, SopMedia>();
  for (const row of rows) {
    const words = row.words ?? '',
      files = row.media ?? [];
    if (view.step ? !!row.title : !label(row.title ?? '')) return 'title';
    if (!words.trim() && !files.length) return 'empty';
    if (
      words.length > (view.word_space ?? 1200) ||
      /[\p{C}\p{Z}]/u.test(words.replace(/[ \t\r\n]/g, ''))
    )
      return 'words';
    if (!Array.isArray(files) || files.length > (view.step ? view.spaces : 6)) return 'limit';
    for (const media of files) {
      if (!label(media.alt)) return 'caption';
      if (!inRange(media.size, 1, 8388608) || !/^[0-9a-f]{64}$/.test(media.sha256)) return 'file';
      if (media.mime === 'image/jpeg' || media.mime === 'image/png') {
        if (
          media.duration_ms != null ||
          media.size > 120_000 ||
          !['show', 'good', 'bad'].includes(media.role)
        )
          return 'file';
      } else if (
        (media.mime !== 'video/webm' && media.mime !== 'video/mp4') ||
        !inRange(media.duration_ms ?? 0, 1, 59999) ||
        media.role !== 'show'
      )
        return 'file';
      const before = unique.get(media.sha256);
      if (
        before &&
        (before.size !== media.size ||
          before.mime !== media.mime ||
          before.duration_ms !== media.duration_ms)
      )
        return 'file';
      unique.set(media.sha256, media);
      bytes += media.size;
      if (bytes > view.max_bytes || ++count > 40) return 'limit';
    }
  }
  return null;
}
