import { useLayoutEffect, useState } from 'react';
import { useUiText } from '../interfaceLanguage';
import { digest, type SopAttachment } from './attachments';
import Editor, { type EditorProps } from './Editor';
import { openPhoto, type Photo } from './render';
import { disposeVideo, openVideo } from './video';

export function StagedEditor({
  source,
  save,
}: {
  source: SopAttachment;
  save: EditorProps['save'];
}) {
  const t = useUiText();
  const {
    file,
    media: { sha256, size, mime },
  } = source;
  const [photo, show] = useState<Photo>();
  const [failed, fail] = useState(false);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let video: HTMLVideoElement | undefined;
    async function load() {
      if (file.type !== mime || file.size !== size || (await digest(file)) !== sha256)
        throw Error();
      signal.throwIfAborted();
      const copy = new File([file], 'draft', { type: mime });
      const image = mime.startsWith('video/')
        ? await openVideo(copy, signal)
        : await openPhoto(copy, signal);
      if ('duration' in image) {
        if (signal.aborted) return disposeVideo(image.frame);
        video = image.frame;
      }
      if (!signal.aborted) show(image);
    }
    void load().catch(() => {
      if (!signal.aborted) fail(true);
    });
    return () => {
      controller.abort();
      if (video) disposeVideo(video);
    };
  }, [file, sha256, mime, size]);
  if (failed) return <p role="alert">{t('Attach this file again before saving.')}</p>;
  if (!photo) return <p role="status">{t('Opening file…')}</p>;
  return (
    <>
      <small>
        {t(
          'Only this draft file changes. Other uses keep the original. Check the captions in each language after editing.',
        )}
      </small>
      <Editor photo={photo} save={save} replace />
    </>
  );
}
