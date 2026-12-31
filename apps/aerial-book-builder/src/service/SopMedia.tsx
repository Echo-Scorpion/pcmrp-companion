import { DocumentInput } from './controlledMedia/DocumentInput';
import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { instructionLabels } from './instructionLabels';
import ProcedureMediaStudio from './procedureMediaStudio';
import { useEffect, useRef, useState } from 'react';
import { FileVideo, ImagePlus, Maximize, Trash2, X } from 'lucide-react';
import type { ProcedureStep, SopLink, SopMedia } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { useLeanData, useLeanTask } from './leanHooks';
import { LeanLoading, LeanPhotoInput, LeanProblem } from './LeanShared';
import { loadAttachment, readAttachments, type SopFiles, type SopAttachment } from './sopFiles';

type Source = { owner: LeanOwner; link?: SopLink; recordId?: string };
type Attach = (items: SopAttachment[], signal: AbortSignal) => Promise<void>;
type MediaProps = Source & { media: SopMedia; file?: Blob; zoom?: boolean; language?: string };

function Playable({
  file,
  media,
  zoom,
  language,
}: Pick<MediaProps, 'media' | 'zoom' | 'language'> & { file: Blob }) {
  const t = useUiText();
  const labels = instructionLabels(language ?? 'en');
  const imageRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const expanded = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const element = imageRef.current ?? videoRef.current;
    if (!element) return;
    const src = URL.createObjectURL(file);
    element.src = src;
    return () => {
      if (element instanceof HTMLVideoElement) element.pause();
      element.removeAttribute('src');
      URL.revokeObjectURL(src);
    };
  }, [file]);
  if (error)
    return (
      <LeanProblem
        message={t(
          'This device cannot display the file. Check the original with the author before continuing.',
        )}
      />
    );
  if (media.duration_ms)
    return (
      <video
        ref={videoRef}
        controls
        playsInline
        disableRemotePlayback
        preload="metadata"
        aria-label={media.alt}
        onError={() => setError(true)}
      />
    );
  return (
    <>
      <img ref={imageRef} alt={media.alt} onError={() => setError(true)} />
      {zoom && (
        <button
          type="button"
          className="sop-zoom"
          aria-label={labels.enlarge + ' ' + media.alt}
          onClick={() => expanded.current?.showModal()}
        >
          <Maximize size={16} />
        </button>
      )}
      {zoom && (
        <dialog className="sop-enlarged" ref={expanded} aria-label={media.alt}>
          <div className="lean-line">
            <b>{media.alt}</b>
            <button type="button" onClick={() => expanded.current?.close()}>
              <X size={16} />
              {labels.close}
            </button>
          </div>
          <img
            alt={media.alt}
            ref={(image) => {
              if (!image) return;
              const url = URL.createObjectURL(file);
              image.src = url;
              return () => URL.revokeObjectURL(url);
            }}
          />
        </dialog>
      )}
    </>
  );
}

export function Attachment({
  owner,
  link,
  media,
  recordId,
  file,
  zoom = true,
  language,
}: MediaProps) {
  const t = useUiText();
  const [watch, setWatch] = useState(!media.duration_ms);
  const query = {
    procedure_id: link?.procedure_id ?? '',
    revision: link?.revision ?? '',
    media,
    record_id: recordId,
  };
  const view = useLeanData(owner, loadAttachment, query, !file && !!link && watch);
  if (!watch && !file)
    return (
      <button type="button" onClick={() => setWatch(true)}>
        <FileVideo size={16} />
        {instructionLabels(language ?? 'en').loadVideo} ·{' '}
        {Math.ceil((media.duration_ms ?? 0) / 1000)} s
      </button>
    );
  const chosen = file ?? view.data?.file;
  if (!chosen)
    return link ? (
      <LeanLoading {...view} />
    ) : (
      <LeanProblem message={t('Attach this file again before saving.')} />
    );
  return <Playable file={chosen} media={media} zoom={zoom} language={language} />;
}

export function FilePicker({
  limit,
  reading,
  attach,
  batch = false,
}: {
  limit: number;
  reading: (busy: boolean) => void;
  attach: Attach;
  batch?: boolean;
}) {
  const t = useUiText();
  const task = useLeanTask();
  function read(files: File[]) {
    if (!files.length || task.busy) return;
    reading(true);
    void task
      .run(async (signal) => {
        const items = await readAttachments(files, signal, limit);
        signal.throwIfAborted();
        await attach(items, signal);
      })
      .finally(() => reading(false));
  }
  return (
    <div
      className="sop-drop"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.currentTarget.querySelector('input:disabled'))
          read(Array.from(e.dataTransfer.files));
      }}
    >
      <DocumentInput
        label={
          <span>
            <ImagePlus size={17} />{' '}
            {batch ? t('Create steps from files') : t('Add photos or videos')}
          </span>
        }
        multiple
        accept="image/jpeg,image/png,video/mp4,video/webm"
        disabled={!limit || task.busy}
        onChange={(e) => {
          read(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <small>
        {batch
          ? t('One step per file, in selection order. Add the instructions after import.')
          : t('Add several photos and videos together to this step.')}{' '}
        {limit > 0
          ? formatUi(t('Choose up to {limit} from your camera roll or drop files here.'), { limit })
          : t('All 40 steps are in use.')}{' '}
        {t(
          'JPEG or PNG up to 10 MB. MP4 or WebM under 60 s, up to 8 MiB. Videos keep their sound.',
        )}
      </small>
      {task.busy && <span role="status">{t('Checking files…')}</span>}
      <LeanProblem message={task.error} />
    </div>
  );
}

function Role({
  role,
  change,
}: {
  role?: SopMedia['role'] | null;
  change: (value: SopMedia['role']) => void;
}) {
  const t = useUiText();
  return (
    <label>
      {t('Example label')}
      <select value={role ?? 'show'} onChange={(e) => change(e.target.value as SopMedia['role'])}>
        <option value="show">{t('How to do it')}</option>
        <option value="good">{t('Good example')}</option>
        <option value="bad">{t('Bad example')}</option>
      </select>
    </label>
  );
}

export function StepMedia({
  owner,
  link,
  step,
  change,
  files,
  attach,
  replace,
  disabled,
  reading,
}: Source & {
  step: ProcedureStep;
  change: (step: Partial<ProcedureStep>) => void;
  files: SopFiles;
  attach: Attach;
  replace: (
    index: number,
    sha256: string,
    item: SopAttachment,
    signal: AbortSignal,
  ) => Promise<void>;
  disabled?: boolean;
  reading: (busy: boolean) => void;
}) {
  const t = useUiText();
  const list = step.media ?? [];
  const limit = 6 - list.length - Number(!!step.photo);
  async function attachCopy(file: File, signal: AbortSignal, index?: number) {
    reading(true);
    try {
      const items = await readAttachments([file], signal, index === undefined ? limit : 1);
      signal.throwIfAborted();
      if (!owner.valid()) throw new Error(t('Reopen the procedure to check your access.'));
      if (index === undefined) await attach(items, signal);
      else await replace(index, list[index].sha256, items[0], signal);
    } finally {
      reading(false);
    }
  }
  const update = (index: number, patch: Partial<SopMedia>) =>
    change({ media: list.map((m, n) => (n === index ? { ...m, ...patch } : m)) });
  return (
    <div className="lean-stack tight">
      <div className="lean-line">
        <h4>{t('Show the result')}</h4>
        <small>
          {list.length || step.photo ? t('Up to six files') : t('Text only until you add a file')}
        </small>
      </div>
      {(step.photo || !list.length) && (
        <LeanPhotoInput
          reading={reading}
          photo={step.photo}
          change={(photo) => change({ photo, photo_role: photo ? step.photo_role : null })}
        />
      )}
      {step.photo && (
        <Role role={step.photo_role} change={(photo_role) => change({ photo_role })} />
      )}
      {list.map((media, index) => (
        <div key={media.sha256 + ':' + index} className="sop-edit-asset">
          <div className="sop-media-box">
            <Attachment
              owner={owner}
              link={link}
              media={media}
              file={files[media.sha256]}
              zoom={false}
            />
          </div>
          <div className="lean-stack tight">
            <label>
              {media.duration_ms ? t('Video description') : t('Photo description')} {index + 1}
              <input
                required
                maxLength={96}
                value={media.alt}
                onChange={(e) => update(index, { alt: e.target.value })}
              />
            </label>
            {!media.duration_ms && (
              <Role role={media.role} change={(role) => update(index, { role })} />
            )}
            <div className="lean-actions">
              {files[media.sha256] && (
                <ProcedureMediaStudio
                  source={{ media, file: files[media.sha256] }}
                  disabled={disabled}
                  onAttach={(file, signal) => attachCopy(file, signal, index)}
                />
              )}
              {index > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const next = [...list];
                    next.splice(index, 1);
                    next.splice(index - 1, 0, media);
                    change({ media: next });
                  }}
                >
                  {t('Move earlier')}
                </button>
              )}
              <button
                type="button"
                aria-label={formatUi(t('Remove file {number}'), { number: index + 1 })}
                onClick={() => change({ media: list.filter((_, n) => n !== index) })}
              >
                <Trash2 size={15} /> {t('Remove')}
              </button>
            </div>
          </div>
        </div>
      ))}
      {limit > 0 && (
        <div className="lean-actions">
          <FilePicker limit={limit} reading={reading} attach={attach} />
          <ProcedureMediaStudio onAttach={attachCopy} disabled={disabled} />
          <small>
            {t('Open the editor to take a photo, record a clip or hide private details.')}
          </small>
        </div>
      )}
    </div>
  );
}
