import { issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { Film } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { readCapture } from '../../../../companion-capture/format.mjs';
import type { ProcedureContent } from '../generated/types.gen';
import type { SopAttachment } from '../sopFiles';
import { browserReview } from './browserHandoff';
import type { LeanOwner } from '../leanClient';
import { useNarrator } from './useNarrator';
import { checkSource, room } from './sequence';
import { disposeVideo, openVideo, seek, type Video } from './video';
import { VideoTimeline } from './VideoTimeline';
import SourcePicker from './SourcePicker';
import { BrowserRecorder } from './BrowserRecorder';
import '../lean.css';
import './studio.css';
import './timeline.css';

type Input = {
  owner: LeanOwner;
  draft: ProcedureContent;
  apply: (content: ProcedureContent, at: number, items: SopAttachment[]) => void;
};

export function StepsFromVideo({ disabled, ...props }: Input & { disabled?: boolean }) {
  const t = useUiText();
  if (disabled)
    return (
      <button type="button" disabled>
        <Film size={16} aria-hidden />
        {t('Steps from video')}
      </button>
    );
  return <Available {...props} />;
}

function Available({ draft, apply, owner }: Input) {
  const t = useUiText();
  const [source, open] = useState<ProcedureContent>();
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => open(draft)}>
        <Film size={16} aria-hidden />
        {t('Steps from video')}
      </button>
      {source &&
        createPortal(
          <Dialog close={() => open(undefined)}>
            {source !== draft ? (
              <p role="alert">
                {t('The draft changed. Cancel and reopen the video before adding steps.')}
              </p>
            ) : (
              <Demonstration
                draft={draft}
                owner={owner}
                apply={(content, at, items) => {
                  apply(content, at, items);
                  open(undefined);
                }}
              />
            )}
          </Dialog>,
          document.body,
        )}
    </>
  );
}

function Dialog({ close, children }: { close: () => void; children: React.ReactNode }) {
  const t = useUiText();
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="lean-area media-studio video-steps"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="lean-heading">
        <h2 id={title}>{t('Steps from video')}</h2>
        <button type="button" onClick={close}>
          {t('Cancel')}
        </button>
      </header>
      <div className="studio-body">{children}</div>
    </dialog>
  );
}

function Demonstration({ draft, apply, owner }: Input) {
  const transcribe = useNarrator(owner, draft.language ?? 'en');
  const t = useUiText();
  const [loaded, setLoaded] = useState<{ video: Video; original: File }>();
  const [initial, setInitial] = useState<Awaited<ReturnType<typeof browserReview>>>();
  const [name, setName] = useState('');
  const [busy, loading] = useState('');
  const [error, warn] = useState('');
  const pending = useRef<AbortController | null>(null);
  const resource = useRef<HTMLVideoElement | null>(null);
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      if (resource.current) disposeVideo(resource.current);
    },
    [],
  );
  async function open(file: File, packaged = false) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    loading(packaged ? t('Checking the recording and steps…') : t('Opening video…'));
    warn('');
    try {
      const capture = packaged ? await readCapture(file, signal) : undefined;
      const recording = capture?.video ?? file;
      checkSource(recording);
      const source = await openVideo(recording, signal);
      if (signal.aborted) return disposeVideo(source.frame);
      resource.current = source.frame;
      const review = capture
        ? await browserReview(draft, capture, source, signal, loading, t)
        : undefined;
      if (review) await seek(source.frame, 0, signal);
      signal.throwIfAborted();
      setInitial(review);
      setName(capture ? 'Companion Capture' : file.name);
      setLoaded({ video: source, original: recording });
    } catch (cause) {
      if (resource.current) disposeVideo(resource.current);
      resource.current = null;
      if (!signal.aborted)
        warn(
          cause instanceof Error && !(cause instanceof DOMException)
            ? issueText(cause, t)
            : t('Choose a playable local video.'),
        );
    } finally {
      if (!signal.aborted) loading('');
      pending.current = null;
    }
  }
  const { available } = room(draft);
  if (available < 1)
    return <p role="alert">{t('All 40 steps are in use. Make room or start a new procedure.')}</p>;
  if (loaded)
    return (
      <VideoTimeline
        video={loaded.video}
        name={name}
        draft={draft}
        apply={apply}
        initial={initial}
        readNarration={
          transcribe
            ? (signal) =>
                transcribe(loaded.original, {
                  signal,
                  available,
                  language: draft.language ?? 'en',
                  durationMs: Math.floor(loaded.video.duration * 1000),
                })
            : undefined
        }
      />
    );
  return (
    <div className="lean-stack">
      <p>
        {t(
          'Choose frames by hand or use Find stills to look for scene changes. Add short silent clips where motion matters. Review the sequence before adding it to this draft.',
        )}
      </p>
      {!busy && (
        <div className="studio-fields">
          <SourcePicker
            videoOnly
            open={(file) => void open(file)}
            openCapture={(file) => void open(file, true)}
          />
        </div>
      )}
      {!busy && <BrowserRecorder owner={owner} />}
      <small>
        {t(
          'Guided Companion captures can include suggested English actions. Check every action and the visible details. Only reviewed pictures and optional silent clips are attached.',
        )}
      </small>
      <small>
        {t(
          'MP4 or WebM up to 256 MiB. The original stays on this device. Only selected copies go into the draft. Cancel discards this review.',
        )}
      </small>
      {busy && <p role="status">{busy}</p>}
      {error && (
        <p role="alert" className="lean-problem">
          {error}
        </p>
      )}
    </div>
  );
}
