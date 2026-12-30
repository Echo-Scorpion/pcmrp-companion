import { useUiText, useUiLanguage } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, CirclePlay, Film, X } from 'lucide-react';
import { timecode, type Recording } from './recordings';
import { chapterLinks, type ChapterLink, type CourseGuide } from './courseReader';
import { mediaUrl } from './mediaUrl';
import { captionTrack, cueAt, transcriptSteps } from './videoTimeline';
import './guideVideo.css';

type Props = {
  clip: Recording;
  guide: CourseGuide;
  autoStart: boolean;
  match?: Recording['chapters'][number];
  position?: number;
  remember: (id: string, cue: number) => void;
};

export function GuideVideo({ clip, guide, autoStart, match, position, remember }: Props) {
  const t = useUiText();
  const resume = position && clip.chapters[position];
  const links = chapterLinks(guide, clip);
  const [start, setStart] = useState(() =>
    autoStart ? (match?.start ?? (resume ? resume.start : 0)) : undefined,
  );
  const open = start !== undefined;
  const region = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  useEffect(() => {
    if (!open && !returning.current) return;
    returning.current = open;
    // A chapter button can disappear during loading. Leave focus on the
    // playback toggle, immediately before the video in the tab order.
    toggle.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView({ block: 'start' });
  }, [open]);
  const controls = (
    <>
      <button
        type="button"
        ref={toggle}
        aria-expanded={open}
        className={open ? 'guide-link' : 'guide-primary'}
        onClick={() => setStart(open ? undefined : 0)}
      >
        {open ? <X size={20} aria-hidden /> : <CirclePlay size={20} aria-hidden />}
        {t(open ? 'Close video' : 'Watch tutorial')} · {timecode(clip.duration)}
      </button>
      {!open && match && match.start > 0 && (
        <button type="button" className="guide-link" onClick={() => setStart(match.start)}>
          {formatUi(t('Watch from {time}'), { time: timecode(match.start) })}
        </button>
      )}
      {!open && !!resume && resume.start !== match?.start && (
        <button type="button" className="guide-link" onClick={() => setStart(resume.start)}>
          {formatUi(t('Resume at {time}'), { time: timecode(resume.start) })}
        </button>
      )}
      <span>
        <Film size={17} aria-hidden /> {t('Example data · No sound')}
      </span>
    </>
  );
  return (
    <section ref={region} className="guide-video" aria-label={t('Video tutorial')}>
      {open ? (
        <Player
          clip={clip}
          title={guide.title}
          start={start}
          links={links}
          onCue={(cue) => remember(guide.id, cue)}
          controls={controls}
        />
      ) : (
        <>
          <div className="guide-video-heading">{controls}</div>
          {links.length > 0 && (
            <Chapters links={links} onJump={(cue) => setStart(clip.chapters[cue].start)} />
          )}
          <Transcript clip={clip} links={links} />
        </>
      )}
    </section>
  );
}

function Chapters({
  links,
  current,
  onJump,
}: {
  links: ChapterLink[];
  current?: number;
  onJump: (cue: number) => void;
}) {
  const t = useUiText();
  return (
    <nav className="guide-chapters" aria-label={t('Course chapters')}>
      <h3>{t('Chapters')}</h3>
      {links.map(({ title, cue, start }, index) => (
        <button
          type="button"
          key={cue}
          aria-current={index === current ? 'step' : undefined}
          onClick={() => onJump(cue)}
        >
          <span dir="ltr">{timecode(start)}</span> <bdi lang="en">{title}</bdi>
        </button>
      ))}
    </nav>
  );
}

function Transcript({
  clip,
  links,
  onJump,
  index,
}: {
  clip: Recording;
  links: ChapterLink[];
  onJump?: (target: number) => void;
  index?: number;
}) {
  const t = useUiText();
  const english = useUiLanguage() === 'en';
  const [search, setSearch] = useState('');
  const lines = transcriptSteps(clip, links, search);
  function follow(control: HTMLElement, cue: number) {
    const list = control.closest('details');
    if (list) list.open = false;
    onJump?.(cue);
  }
  return (
    <details className="guide-transcript">
      <summary>{t(onJump ? 'Jump to a step' : 'Read video steps')}</summary>
      <input
        type="search"
        aria-label={t('Find a video step')}
        placeholder={t('Find words, a step or a time')}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape' && search) {
            event.preventDefault();
            event.stopPropagation();
            setSearch('');
          }
          if (event.key === 'Enter' && onJump && lines.length === 1) {
            event.preventDefault();
            follow(event.currentTarget, lines[0].cue);
          }
        }}
      />
      <p role="status">
        {!lines.length
          ? t('No step found. Try fewer words or press Escape to clear the search.')
          : !search.trim()
            ? t('Search the captions or type a step number like Step 2 or a time like 0:05.')
            : lines.length === 1
              ? t('One step found.') + (onJump ? ' ' + t('Press Enter to jump to it.') : '')
              : english
                ? lines.length + ' steps found.'
                : t('Steps found') + ' · ' + lines.length}
      </p>
      <ol lang="en" dir="ltr">
        {lines.map(({ start, text, cue, title }) => (
          <li key={start} value={cue + 1}>
            {title && <h4>{title}</h4>}
            {onJump ? (
              <button
                type="button"
                className="guide-link"
                aria-current={index === cue ? 'step' : undefined}
                onClick={(event) => follow(event.currentTarget, cue)}
              >
                <span>{timecode(start)}</span> {text}
              </button>
            ) : (
              <div className="guide-cue">
                <span>{timecode(start)}</span> {text}
              </div>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

function Player({
  clip,
  title,
  start,
  links,
  onCue,
  controls,
}: {
  clip: Recording;
  title: string;
  start: number;
  links: ChapterLink[];
  onCue: (cue: number) => void;
  controls: ReactNode;
}) {
  const t = useUiText();
  const [index, setIndex] = useState(() => cueAt(clip, start));
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const video = useRef<HTMLVideoElement>(null);
  const subtitles = useRef<HTMLTrackElement>(null);
  const chapter = clip.chapters[index];
  const current = links.filter(({ cue }) => cue <= index).length - 1;
  const failed = status === 'failed';

  useEffect(() => {
    const player = video.current;
    const track = subtitles.current;
    if (!player || failed || !track) return;
    let media: string | undefined;
    let vtt: string | undefined;
    const controller = new AbortController();
    // The step under the video disappears in the native full-screen player.
    // Show that same cue there without leaving a second caption on the page.
    let inlineMode: TextTrackMode | undefined;
    const owner = player.ownerDocument;
    const captions = track.track;
    function restoreCaptions() {
      if (inlineMode === undefined) return;
      if (captions.mode === 'showing') captions.mode = inlineMode;
      inlineMode = undefined;
    }
    owner.addEventListener(
      'fullscreenchange',
      () => {
        if (owner.fullscreenElement === player) {
          inlineMode ??= captions.mode;
          captions.mode = 'showing';
        } else if (inlineMode !== undefined) {
          restoreCaptions();
          if (!owner.fullscreenElement) player.focus({ preventScroll: true });
        }
      },
      { signal: controller.signal },
    );
    // Local app assets do not always support byte ranges. Use one local blob
    // so exact cue seeks work in both the preview and the installed webview.
    async function load() {
      const response = await fetch(mediaUrl(clip.url), {
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response.ok) throw new Error('Unavailable recording');
      const bytes = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      if (bytes.byteLength < 4 || new DataView(bytes).getUint32(0) !== 0x1a45dfa3) {
        throw new Error('Invalid recording');
      }
      media = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
      vtt = URL.createObjectURL(new Blob([captionTrack(clip)], { type: 'text/vtt' }));
      track!.src = vtt;
      player!.src = media;
    }
    load().catch(() => {
      if (!controller.signal.aborted) setStatus('failed');
    });
    return () => {
      controller.abort();
      restoreCaptions();
      track.removeAttribute('src');
      player.pause();
      player.removeAttribute('src');
      player.load();
      if (media) URL.revokeObjectURL(media);
      if (vtt) URL.revokeObjectURL(vtt);
    };
  }, [clip, attempt, failed]);

  function select(target: number) {
    if (target === index) return;
    setIndex(target);
    if (links.length) onCue(target);
  }

  function jump(target: number, focus = true) {
    const node = video.current;
    if (!node || !clip.chapters[target]) return;
    node.currentTime = clip.chapters[target].start;
    select(target);
    if (focus) {
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: 'center' });
    }
  }

  const heading = (
    <div className="guide-video-heading">
      {controls}
      {links.length > 0 && status === 'ready' && (
        <label className="guide-choice">
          <select
            aria-label={t('Jump to a chapter')}
            value=""
            onChange={(event) => jump(Number(event.target.value))}
          >
            <option value="" disabled>
              {current < 0
                ? t('Jump to a chapter')
                : formatUi(t('Chapter {number} of {total}'), {
                    number: current + 1,
                    total: links.length,
                  })}
            </option>
            {links.map(({ title, cue, start }) => (
              <option value={cue} key={cue}>
                {timecode(start)} · {title}
              </option>
            ))}
          </select>
          <ChevronDown size={16} aria-hidden />
        </label>
      )}
    </div>
  );
  if (failed)
    return (
      <>
        {heading}
        <div className="guide-video-error">
          <p role="status">{t('The video could not open. Follow the written steps below.')}</p>
          <button
            type="button"
            className="guide-link"
            onClick={() => {
              setAttempt(attempt + 1);
              setStatus('loading');
            }}
          >
            {t('Try video again')}
          </button>
          <Transcript clip={clip} links={links} />
        </div>
      </>
    );

  return (
    <>
      {heading}
      {status === 'loading' && <p role="status">{t('Opening video…')}</p>}
      <video
        ref={video}
        aria-label={title}
        muted
        playsInline
        controls
        controlsList="nodownload noremoteplayback"
        disableRemotePlayback
        disablePictureInPicture
        hidden={status !== 'ready'}
        onLoadedData={(event) => {
          const node = event.currentTarget;
          const from = attempt ? chapter.start : start;
          if (from) node.currentTime = from;
          setStatus('ready');
          if (links.length) onCue(cueAt(clip, from));
          // Native controls remain available when autoplay needs a second gesture.
          void node.play().catch(() => {});
        }}
        onError={() => setStatus('failed')}
        onTimeUpdate={(event) => {
          if (status === 'ready') select(cueAt(clip, event.currentTarget.currentTime));
        }}
      >
        <track ref={subtitles} kind="captions" srcLang="en" label={t('Tutorial steps')} />
      </video>
      {status === 'ready' && (
        <>
          <div className="guide-caption">
            <button
              type="button"
              title={t('Previous step')}
              aria-label={t('Previous video step')}
              disabled={index === 0}
              onClick={() => jump(index - 1, false)}
            >
              <ChevronLeft size={21} aria-hidden />
            </button>
            <p>
              <strong>
                {formatUi(t('Step {number} of {total}'), {
                  number: index + 1,
                  total: clip.chapters.length,
                })}
              </strong>{' '}
              <bdi lang="en">{chapter.text}</bdi>
            </p>
            <button
              type="button"
              title={t('Next step')}
              aria-label={t('Next video step')}
              disabled={index === clip.chapters.length - 1}
              onClick={() => jump(index + 1, false)}
            >
              <ChevronRight size={21} aria-hidden />
            </button>
          </div>
          {links.length > 0 && <Chapters links={links} current={current} onJump={jump} />}
          <Transcript clip={clip} links={links} index={index} onJump={jump} />
        </>
      )}
    </>
  );
}
