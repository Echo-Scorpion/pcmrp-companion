import { formatUi } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Crop, Highlighter, MoveUpRight, Redo2, Square, Type, Undo2 } from 'lucide-react';
import { draw, imageFile, viewport, type Photo, type Mark, type Tool, type Point } from './render';
import { clipFile } from './clip';
import { usePreview } from './usePreview';

export type EditorProps = {
  photo: Photo;
  replace?: boolean;
  save: (
    create: (signal: AbortSignal, progress: (message: string) => void) => Promise<File>,
  ) => void;
};

const tools = {
  Arrow: [MoveUpRight, 'Drag from the tail to the tip of the arrow.'],
  Highlight: [Highlighter, 'Drag a box around the area to highlight.'],
  Label: [Type, 'Enter the text, then click where the label should start.'],
  Redact: [Square, 'Drag over private details to permanently black them out in the attached copy.'],
  Crop: [Crop, 'Drag around the area to keep.'],
} as const;

function Placement({ tool, apply }: { tool: Tool; apply: (a: Point, b: Point) => void }) {
  const t = useUiText();
  const [values, setValues] = useState(['20', '20', '80', '80']);
  const names = (['Start across', 'Start down', 'End across', 'End down'] as const).slice(
    0,
    tool === 'Label' ? 2 : 4,
  );
  return (
    <details>
      <summary>{t('Place by coordinates')}</summary>
      <p>{t('Measure from the left and top edges of the current preview.')}</p>
      <div className="lean-toolbar" role="group" aria-label={t('Position in preview')}>
        {names.map((name, index) => (
          <label key={name}>
            {t(name)} (%)
            <input
              type="number"
              min="0"
              max="100"
              step="any"
              value={values[index]}
              onChange={(e) => setValues(values.map((v, i) => (index === i ? e.target.value : v)))}
            />
          </label>
        ))}
        <button
          type="button"
          disabled={values
            .slice(0, names.length)
            .some((v) => v === '' || Number(v) < 0 || Number(v) > 100)}
          onClick={() => {
            const [x, y, right, bottom] = values.map((v) => Number(v) / 100);
            apply({ x, y }, { x: right, y: bottom });
          }}
        >
          {t('Apply')} {t(tool).toLowerCase()}
        </button>
      </div>
    </details>
  );
}

export default function Editor({ photo, save, replace }: EditorProps) {
  const t = useUiText();
  const board = useRef<HTMLCanvasElement>(null);
  const [history, setHistory] = useState<Mark[]>([]);
  const [position, setPosition] = useState(0);
  const [draft, setDraft] = useState<Mark>();
  const [tool, setTool] = useState<Tool>('Arrow');
  const [label, setLabel] = useState('');
  const [actual, setActual] = useState(false);
  const [error, setError] = useState('');
  const video = 'duration' in photo ? photo : null;
  const { time, state, select, pause } = usePreview(video);
  const playing = state === 'playing';
  const [from, setFrom] = useState('0');
  const [to, setTo] = useState(() =>
    String(Math.floor(Math.min(59, video?.duration ?? 0) * 100) / 100),
  );
  const start = Number(from),
    end = Number(to);
  const valid =
    !!video &&
    !!from &&
    !!to &&
    start >= 0 &&
    end <= video.duration &&
    end - start >= 0.01 &&
    end - start <= 59.99;
  const marks = useMemo(() => history.slice(0, position), [history, position]);
  const box = viewport(photo, marks);
  useLayoutEffect(() => {
    if (state === 'playing' || state === 'ready') draw(board.current!, photo, marks, draft);
  }, [photo, marks, draft, state, time]);

  function at({ x, y }: Point) {
    return {
      x: box.x + Math.max(0, Math.min(1, x)) * box.width,
      y: box.y + Math.max(0, Math.min(1, y)) * box.height,
    };
  }
  function point(event: PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return at({
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    });
  }
  function mark(start: Point, end: Point) {
    return { tool, start, end, text: tool === 'Label' ? label.trim() : '' };
  }
  function commit(edit: Mark) {
    setDraft(undefined);
    const w = Math.abs(edit.end.x - edit.start.x),
      h = Math.abs(edit.end.y - edit.start.y);
    if (edit.tool === 'Label' && !edit.text) return setError(t('Enter label text first.'));
    if (edit.tool === 'Arrow' ? Math.hypot(w, h) < 2 : edit.tool !== 'Label' && Math.min(w, h) < 2)
      return setError(t('Select a larger area.'));
    setError('');
    setHistory([...marks, edit]);
    setPosition(position + 1);
  }
  function jump(delta: number) {
    setDraft(undefined);
    setError('');
    setPosition(Math.max(0, Math.min(history.length, position + delta)));
  }

  return (
    <div
      className="studio-fields"
      onKeyDown={(event) => {
        if (!(event.ctrlKey || event.metaKey) || event.target instanceof HTMLInputElement) return;
        const key = event.key.toLowerCase();
        if (key === 'z' || key === 'y') {
          event.preventDefault();
          jump(event.shiftKey || key === 'y' ? 1 : -1);
        }
      }}
    >
      <div className="lean-actions" role="group" aria-label={t('Editing tools')}>
        {(Object.keys(tools) as Tool[]).map((name) => {
          const Icon = tools[name][0];
          return (
            <button
              key={name}
              type="button"
              aria-pressed={tool === name}
              onClick={() => {
                setTool(name);
                setError('');
              }}
            >
              <Icon aria-hidden size={16} /> {t(name)}
            </button>
          );
        })}
        <button
          type="button"
          aria-keyshortcuts="Control+z"
          disabled={!position}
          onClick={() => jump(-1)}
        >
          <Undo2 aria-hidden size={16} />
          {t('Undo')}
        </button>
        <button
          type="button"
          aria-keyshortcuts="Control+Shift+z Control+y"
          disabled={position === history.length}
          onClick={() => jump(1)}
        >
          <Redo2 aria-hidden size={16} />
          {t('Redo')}
        </button>
      </div>
      {tool === 'Label' && (
        <label>
          {t('Label text')}
          <input maxLength={48} value={label} onChange={(event) => setLabel(event.target.value)} />
        </label>
      )}
      <p>{t(tools[tool][1])}</p>
      <div
        className="studio-stage"
        data-actual={actual}
        role="region"
        aria-label={t('Editing area')}
        tabIndex={actual ? 0 : undefined}
      >
        <canvas
          ref={board}
          role="img"
          aria-label={t('Media preview')}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || state !== 'ready') return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const start = point(event);
            setDraft(mark(start, start));
          }}
          onPointerMove={(event) => {
            if (draft && event.isPrimary) setDraft({ ...draft, end: point(event) });
          }}
          onPointerUp={(event) => {
            if (draft && event.isPrimary) commit({ ...draft, end: point(event) });
          }}
          onLostPointerCapture={() => setDraft(undefined)}
        />
      </div>
      {video && (
        <label>
          {t('Frame time ·')} {time.toFixed(2)} / {video.duration.toFixed(2)} {t('seconds')}
          <input
            type="range"
            min="0"
            max={Math.max(0, video.duration - 0.001)}
            step="0.01"
            value={time}
            onChange={(event) => void select(Number(event.target.value))}
          />
        </label>
      )}
      <div className="lean-line">
        <span role="status">
          {box.width} × {box.height} {t('px ·')} {position}{' '}
          {position === 1 ? t('edit') : t('edits')}
        </span>
        <button type="button" onClick={() => setActual(!actual)}>
          {actual ? t('Fit preview') : t('Actual size')}
        </button>
      </div>
      <Placement tool={tool} apply={(a, b) => commit(mark(at(a), at(b)))} />
      {error && (
        <p className="lean-problem" role="alert">
          {error}
        </p>
      )}
      {state === 'failed' && (
        <p role="alert" className="lean-problem">
          {t('Could not show this frame. Try another position.')}
        </p>
      )}
      {video && (
        <>
          <div className="lean-toolbar">
            <label>
              {t('Start (seconds)')}
              <input
                type="number"
                min="0"
                max={video.duration}
                step=".01"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <button type="button" onClick={() => setFrom(time.toFixed(2))}>
              {t('Start here')}
            </button>
            <label>
              {t('End (seconds)')}
              <input
                type="number"
                min="0"
                max={video.duration}
                step=".01"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            <button type="button" onClick={() => setTo(time.toFixed(2))}>
              {t('End here')}
            </button>
            <button
              type="button"
              disabled={!playing && (!valid || state === 'seeking')}
              onClick={() => (playing ? pause() : void select(start, end))}
            >
              {playing ? t('Pause preview') : t('Play selection')}
            </button>
          </div>
          <p>
            {valid
              ? formatUi(
                  t(
                    '{seconds} seconds · No sound. Check the whole clip. Marks stay in place when objects move.',
                  ),
                  { seconds: (end - start).toFixed(2) },
                )
              : t('Choose an end after the start and keep the clip under one minute.')}
          </p>
        </>
      )}
      <div className="lean-actions">
        <button
          className="lean-primary"
          type="button"
          disabled={!!draft || state !== 'ready'}
          onClick={() => save((signal) => imageFile(photo, marks, signal))}
        >
          {replace
            ? video
              ? t('Replace with frame')
              : t('Replace with image')
            : video
              ? t('Attach frame')
              : t('Attach image')}
        </button>
        {video && (
          <button
            type="button"
            disabled={!valid || !!draft || state !== 'ready'}
            onClick={() =>
              save((signal, progress) => clipFile(video, marks, start, end, signal, progress, t))
            }
          >
            {replace ? t('Replace with silent clip') : t('Attach silent clip')}
          </button>
        )}
      </div>
    </div>
  );
}
