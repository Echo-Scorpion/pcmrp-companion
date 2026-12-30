import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { CaptureTools } from '../capture/CaptureTools';
import { useLabel, type Label } from '../capture/labels';
import type { ProcedureContent, ProcedureStep, SopMedia } from '../service/generated/types.gen';
import { useUiText } from '../service/interfaceLanguage';
import { issueText, UiFailure } from '../service/interfaceLanguage/issue';
import ProcedureMediaStudio from '../service/procedureMediaStudio';
import { readAttachments, type SopAttachment } from '../service/procedureMediaStudio/attachments';
import { DictateInstruction } from '../service/procedureMediaStudio/DictateInstruction';
import { planGallery, replaceStaged } from '../service/procedureMediaStudio/gallery';
import { room } from '../service/procedureMediaStudio/sequence';
import { addFiles } from '../service/procedureMediaStudio/stage';
import { moveStep } from '../service/procedureWork';
import { editSourceStep, insertStep } from '../service/sopAuthor';
import { useWords } from './labels';
import { removeDraftStep, type Work } from './draft';
import { editMarks } from '../service/procedureFormatting/format';
import { PriorStep, Translations } from './PairedStep';

export function Preview({ media, file }: { media: SopMedia; file: Blob }) {
  const image = useRef<HTMLImageElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const isVideo = !!media.duration_ms;
  useEffect(() => {
    const element = isVideo ? video.current : image.current;
    if (!element) return;
    const url = URL.createObjectURL(file);
    element.src = url;
    return () => {
      element.removeAttribute('src');
      if (element instanceof HTMLVideoElement) element.load();
      URL.revokeObjectURL(url);
    };
  }, [file, isVideo]);
  return isVideo ? (
    <video
      ref={video}
      aria-label={media.alt}
      preload="metadata"
      controls
      muted
      playsInline
      disablePictureInPicture
      disableRemotePlayback
      controlsList="nodownload noremoteplayback"
    />
  ) : (
    <img ref={image} alt={media.alt} loading="lazy" />
  );
}

type Props = Work & {
  paired: boolean;
  at: number;
  masked: boolean;
  change: (content: ProcedureContent, files?: Work['files'], go?: number) => void;
  video: () => void;
};

export function Step({ at, content, files, change, video, masked, paired }: Props) {
  const t = useWords(),
    capture = useLabel(),
    ui = useUiText();
  const [notice, tell] = useState<Label | null>(null);
  const [error, warn] = useState('');
  const [removing, confirm] = useState(false);
  const current = useRef<ProcedureContent | null>(content);
  useEffect(() => {
    current.current = content;
    return () => {
      current.current = null;
    };
  }, [content]);
  const step = content.steps[at];
  const pinned = (n: number) => !!(content.steps[n]?.link || content.steps[n]?.document_source);
  const afterLink = content.steps.slice(at + 1).some((s) => s.link || s.document_source);
  const fixed = pinned(at);
  const media = step.media ?? [];
  function edit(fields: Partial<ProcedureStep>) {
    change(editSourceStep(content, at, fields));
  }
  function fileEdit(n: number, fields: Partial<SopMedia>) {
    edit({ media: media.map((item, i) => (i === n ? { ...item, ...fields } : item)) });
  }
  async function add(items: SopAttachment[]) {
    warn('');
    try {
      const updated = await planGallery(content, items, at);
      if (current.current !== content) return warn(t('media'));
      change(updated.content, addFiles(files, items));
    } catch (reason) {
      warn(reason instanceof UiFailure ? issueText(reason, ui) : t('media'));
    }
  }
  async function replace(index: number, file: File, signal: AbortSignal) {
    const [copy] = await readAttachments([file], signal, 1);
    const result = await replaceStaged(
      content,
      files,
      { step: at, index, sha256: media[index].sha256 },
      copy,
    );
    signal.throwIfAborted();
    if (current.current !== content) throw new UiFailure('Attach this file again before saving.');
    change(result.content, result.files);
  }
  const full = content.steps.length === 40;
  return (
    <>
      <section className="mobile-panel">
        <label>
          {t('stepTitle')}
          <input
            value={step.title}
            maxLength={96}
            onChange={(e) => edit({ title: e.target.value })}
          />
        </label>
        <label>
          {t('instruction')}
          <textarea
            value={step.instruction}
            rows={4}
            maxLength={1200}
            onChange={(e) =>
              edit({
                instruction: e.target.value,
                ...(step.instruction_marks?.length && {
                  instruction_marks: editMarks(
                    step.instruction,
                    e.target.value,
                    step.instruction_marks,
                    e.target.selectionStart,
                  ),
                }),
              })
            }
          />
        </label>
        {!masked && (
          <DictateInstruction
            handheld
            value={step.instruction}
            language={content.language}
            change={(instruction) =>
              edit({
                instruction,
                ...(step.instruction_marks?.length && {
                  instruction_marks: editMarks(
                    step.instruction,
                    instruction,
                    step.instruction_marks,
                    instruction.length,
                  ),
                }),
              })
            }
          />
        )}
        <label>
          {t('expected')}
          <textarea
            value={step.expected}
            rows={2}
            maxLength={1200}
            onChange={(e) =>
              edit({
                expected: e.target.value,
                ...(step.expected_marks?.length && {
                  expected_marks: editMarks(
                    step.expected,
                    e.target.value,
                    step.expected_marks,
                    e.target.selectionStart,
                  ),
                }),
              })
            }
          />
        </label>
        <label>
          {t('warning')}
          <textarea
            value={step.warning ?? ''}
            rows={2}
            maxLength={1200}
            onChange={(e) => edit({ warning: e.target.value || null })}
          />
        </label>
        {paired && <PriorStep step={step} />}
        {(!step.check || step.check.kind === 'pass') && (
          <label className="mobile-check">
            <input
              type="checkbox"
              checked={!!step.check}
              onChange={(e) =>
                edit(
                  e.target.checked ? { check: { kind: 'pass' } } : { check: null, critical: false },
                )
              }
            />
            {t('pass')}
          </label>
        )}
        {step.check?.kind === 'pass' && (
          <label className="mobile-check">
            <input
              type="checkbox"
              checked={!!step.critical}
              onChange={(e) => edit({ critical: e.target.checked })}
            />
            {t('critical')}
          </label>
        )}
      </section>
      {paired && <Translations content={content} at={at} change={change} />}
      <section className="mobile-panel">
        <h2>
          {t('attachments')} · {media.length + Number(!!step.photo)}/
          {step.photo && media.length === 6 ? 7 : 6}
        </h2>
        {media.map((item, i) => (
          <div key={item.sha256 + i} className="mobile-file">
            <Preview media={item} file={files[item.sha256]} />
            <label>
              {t('caption')} {i + 1}
              <input
                maxLength={96}
                value={item.alt}
                onChange={(e) => fileEdit(i, { alt: e.target.value })}
              />
            </label>
            <label>
              {t('fileRole')}
              <select
                value={item.role}
                onChange={(e) => fileEdit(i, { role: e.target.value as SopMedia['role'] })}
              >
                {(['show', 'good', 'bad'] as const).map((role) => (
                  <option key={role} value={role}>
                    {t(role)}
                  </option>
                ))}
              </select>
            </label>
            {!item.duration_ms && item.role !== 'bad' && (
              <label className="mobile-check">
                <input
                  type="checkbox"
                  checked={content.thumbnail_sha256 === item.sha256}
                  onChange={(e) =>
                    change({
                      ...content,
                      thumbnail_sha256: e.target.checked ? item.sha256 : undefined,
                    })
                  }
                />
                {t('thumbnail')}
              </label>
            )}
            <div className="mobile-actions">
              {!masked && (
                <ProcedureMediaStudio
                  source={{ media: item, file: files[item.sha256] }}
                  onAttach={(file, signal) => replace(i, file, signal)}
                />
              )}
              <button
                type="button"
                onClick={() => edit({ media: media.filter((_, j) => i !== j) })}
              >
                <Trash2 />
                {t('removeFile')}
              </button>
            </div>
          </div>
        ))}
        <CaptureTools
          spaces={Math.max(0, 6 - media.length - Number(!!step.photo))}
          language={content.language}
          canDictate={false}
          onWords={() => {}}
          photosOnly
          warn={tell}
          onFiles={(items) => void add(items)}
        />
        <small>{t('mark')}</small>
        {room(content).available > 0 && (
          <button type="button" onClick={video}>
            {t('video')}
          </button>
        )}
        {notice && <p role="alert">{capture(notice)}</p>}
        {error && <p role="alert">{error}</p>}
      </section>
      <details className="mobile-panel">
        <summary>{t('tools')}</summary>
        {(fixed || afterLink || pinned(at - 1)) && <small>{t('pinnedStep')}</small>}
        <div className="mobile-actions">
          <button
            type="button"
            disabled={at === 0 || fixed || pinned(at - 1)}
            onClick={() => change(moveStep(content, at, at - 1), files, at - 1)}
          >
            <ArrowUp />
            {t('moveUp')}
          </button>
          <button
            type="button"
            disabled={at === content.steps.length - 1 || fixed || pinned(at + 1)}
            onClick={() => change(moveStep(content, at, at + 1), files, at + 1)}
          >
            <ArrowDown />
            {t('moveDown')}
          </button>
          <button
            type="button"
            disabled={full || afterLink}
            onClick={() => change(insertStep(content, at + 1), files, at + 1)}
          >
            {t('insert')}
          </button>
          <button
            type="button"
            disabled={content.steps.length === 1 || fixed || afterLink}
            onClick={() => confirm(true)}
          >
            {t('remove')}
          </button>
        </div>
        {removing && (
          <div role="group" className="mobile-stack">
            <strong>{t('removeConfirm')}</strong>
            <button
              type="button"
              onClick={() => change(removeDraftStep(content, at), files, Math.max(0, at - 1))}
            >
              {t('remove')}
            </button>
            <button type="button" onClick={() => confirm(false)}>
              {t('cancel')}
            </button>
          </div>
        )}
      </details>
      <button
        type="button"
        disabled={full}
        onClick={() =>
          change(insertStep(content, content.steps.length), files, content.steps.length)
        }
      >
        <Plus />
        {t('add')}
      </button>
    </>
  );
}
