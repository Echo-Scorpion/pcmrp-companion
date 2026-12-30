import { issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { ImagePlus } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import '../lean.css';
import Editor, { type EditorProps } from './Editor';
import { StagedEditor } from './StagedEditor';
import type { SopAttachment } from './attachments';
import NarrationReview from './NarrationReview';
import { finalizeNarration } from './narration';
import SourcePicker from './SourcePicker';
import { openPhoto, type Photo } from './render';
import { openVideo, disposeVideo } from './video';
import './studio.css';

type Props = {
  source?: SopAttachment;
  onAttach: (file: File, signal: AbortSignal) => void | Promise<void>;
  disabled?: boolean;
};

export default function ProcedureMediaStudio({ disabled, onAttach, source }: Props) {
  return disabled ? (
    <Launch disabled copy={!!source} />
  ) : (
    <Available onAttach={onAttach} source={source} />
  );
}

function Launch({
  disabled,
  open,
  copy,
}: {
  disabled?: boolean;
  open?: () => void;
  copy: boolean;
}) {
  const t = useUiText();
  return (
    <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={open}>
      <ImagePlus size={16} aria-hidden /> {copy ? t('Edit copy') : t('Edit photo or video')}
    </button>
  );
}

function Available({ onAttach, source }: Props) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Launch copy={!!source} open={() => setEditing(true)} />
      {editing &&
        createPortal(
          <Studio onAttach={onAttach} source={source} close={() => setEditing(false)} />,
          document.body,
        )}
    </>
  );
}

function Studio({ close, onAttach, source }: Props & { close: () => void }) {
  const [attempt, restart] = useState(0);
  const t = useUiText();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [photo, setPhoto] = useState<Photo>();
  const [narration, setNarration] = useState<File>();
  const video = useRef<HTMLVideoElement | null>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      pending.current?.abort();
      if (video.current) disposeVideo(video.current);
      el.close();
    };
  }, []);
  async function run(message: string, task: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(message);
    setError('');
    try {
      await task(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error && !(cause instanceof DOMException)
            ? issueText(cause, t)
            : t('Could not prepare the copy. Try another file.'),
        );
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy('');
    }
  }
  function startOver() {
    if (source) restart((n) => n + 1);
    if (video.current) disposeVideo(video.current);
    video.current = null;
    setError('');
    setNarration(undefined);
    setPhoto(undefined);
  }
  async function attach(file: File, signal: AbortSignal) {
    signal.throwIfAborted();
    setBusy(t('Attaching copy…'));
    await onAttach(file, signal);
    if (!signal.aborted) close();
  }
  const save: EditorProps['save'] = (create) =>
    void run(t('Preparing copy…'), async (signal) => {
      const file = await create(signal, setBusy);
      await attach(file, signal);
    });
  return (
    <dialog
      ref={dialog}
      className="lean-area media-studio"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="lean-heading">
        <h2 id={title}>{source ? t('Edit copy') : t('Edit photo or video')}</h2>
        {(source || photo) && !narration && (
          <button type="button" disabled={!!busy} onClick={startOver}>
            {t('Start over')}
          </button>
        )}
        <button type="button" onClick={close}>
          {t('Cancel')}
        </button>
      </header>
      <div className="studio-body">
        <fieldset disabled={!!busy} inert={!!busy} className="studio-fields">
          {source ? (
            <StagedEditor key={attempt} source={source} save={save} />
          ) : narration ? (
            <NarrationReview
              file={narration}
              attach={() => void run(t('Attaching copy…'), (signal) => attach(narration, signal))}
              edit={() => {
                setError('');
                setNarration(undefined);
              }}
              discard={startOver}
            />
          ) : photo ? (
            <Editor photo={photo} save={save} />
          ) : (
            <SourcePicker
              onPhoto={setPhoto}
              open={(file, narrated) => {
                void run(t('Opening file…'), async (signal) => {
                  const media = file.type.startsWith('video/')
                    ? await openVideo(file, signal)
                    : await openPhoto(file, signal);
                  if ('duration' in media) {
                    if (signal.aborted) return disposeVideo(media.frame);
                    if (narrated) {
                      try {
                        const copy = await finalizeNarration(
                          file,
                          Math.round(media.duration * 1000),
                          signal,
                        );
                        signal.throwIfAborted();
                        setNarration(copy);
                      } catch (cause) {
                        disposeVideo(media.frame);
                        throw cause;
                      }
                    }
                    video.current = media.frame;
                  }
                  if (!signal.aborted) setPhoto(media);
                });
              }}
            />
          )}
        </fieldset>
        {busy && <p role="status">{busy}</p>}
        {error && (
          <p role="alert" className="lean-problem">
            {error}
          </p>
        )}
      </div>
    </dialog>
  );
}
